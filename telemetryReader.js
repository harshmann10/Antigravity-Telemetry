const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, execFileSync } = require('child_process');
const { fileURLToPath } = require('url');
const { retrieveUserQuotaSummary } = require('./lsClient');

// Load Node.js built-in node:sqlite (Tier 1) cleanly on Node >= 22.5 while suppressing ExperimentalWarning.
let NodeDatabaseSync = null;
(function loadNodeSqlite() {
  const origEmitWarning = process.emitWarning;
  const filterWarning = function (warning, ...args) {
    const msg = typeof warning === 'string' ? warning : (warning && warning.message) || '';
    if (/SQLite is an experimental feature/i.test(msg)) return;
    return origEmitWarning.call(this, warning, ...args);
  };
  try {
    process.emitWarning = filterWarning;
    const mod = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null;
    if (mod && mod.DatabaseSync) {
      NodeDatabaseSync = mod.DatabaseSync;
      return;
    }
  } catch {
    // fall through
  } finally {
    process.emitWarning = origEmitWarning;
  }
  try {
    process.emitWarning = filterWarning;
    const mod = require('node:sqlite');
    if (mod && mod.DatabaseSync) NodeDatabaseSync = mod.DatabaseSync;
  } catch {
    NodeDatabaseSync = null;
  } finally {
    process.emitWarning = origEmitWarning;
  }
})();

const CACHE_SCHEMA_VERSION = 3;
const MAX_SQLITE_POOL = 5;
let activeSqliteProcs = 0;
const sqliteProcQueue = [];

function execSqliteAsync(sqliteBin, args, options = {}) {
  return new Promise((resolve, reject) => {
    const run = () => {
      activeSqliteProcs++;
      execFile(
        sqliteBin,
        args,
        {
          encoding: 'utf8',
          maxBuffer: options.maxBuffer || 32 * 1024 * 1024,
          timeout: options.timeout || 15000,
          windowsHide: true
        },
        (err, stdout) => {
          activeSqliteProcs--;
          const next = sqliteProcQueue.shift();
          if (next) next();
          if (err) return reject(err);
          resolve(stdout || '');
        }
      );
    };
    if (activeSqliteProcs < MAX_SQLITE_POOL) {
      run();
    } else {
      sqliteProcQueue.push(run);
    }
  });
}

function yieldEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

function toBufferZeroCopy(val) {
  if (!val) return null;
  if (Buffer.isBuffer(val)) return val;
  if (ArrayBuffer.isView(val)) return Buffer.from(val.buffer, val.byteOffset, val.byteLength);
  if (typeof val === 'string') return Buffer.from(val, 'hex');
  return null;
}

// Lock-free 100-byte SQLite header + WAL readiness check before opening with node:sqlite.
function isSqliteDbReadyForRead(dbPath) {
  let fd = -1;
  try {
    fd = fs.openSync(dbPath, 'r');
    const hdr = Buffer.alloc(100);
    const bytesRead = fs.readSync(fd, hdr, 0, 100, 0);
    if (bytesRead < 100) return false;
    if (hdr.subarray(0, 16).toString('ascii') !== 'SQLite format 3\0') return false;
    const walPath = `${dbPath}-wal`;
    try {
      const wst = fs.statSync(walPath);
      if (wst.size > 0 && wst.size < 32) return false;
    } catch {
      // No -wal file is fine
    }
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== -1) {
      try { fs.closeSync(fd); } catch { }
    }
  }
}

function openNodeSqliteReadOnly(dbPath) {
  if (!NodeDatabaseSync || !isSqliteDbReadyForRead(dbPath)) return null;
  const db = new NodeDatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 1000;');
    return db;
  } catch (err) {
    try { db.close(); } catch { }
    throw err;
  }
}

function isNodeSqliteFallbackError(err) {
  if (!err) return false;
  const code = [err.code, err.errstr].filter(Boolean).join(' ');
  const msg = String(err.message || '');
  return /SQLITE_CANTOPEN|SQLITE_READONLY|SQLITE_BUSY|unable to open|readonly|locked/i.test(`${code} ${msg}`);
}

function withReadOnlySqlite(dbPath, fn) {
  if (!shouldUseNodeSqlite()) return { ok: false, fallback: true };
  let db = null;
  try {
    db = openNodeSqliteReadOnly(dbPath);
    if (!db) return { ok: false, fallback: true };
    return { ok: true, value: fn(db) };
  } catch (err) {
    return { ok: false, fallback: isNodeSqliteFallbackError(err), error: err };
  } finally {
    if (db) { try { db.close(); } catch { } }
  }
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

// Reject varints that cannot be represented exactly (e.g. the 2^64-1 sentinel found in
// some rows) so bogus values can never leak into the UI as numbers.
const MAX_SAFE_VARINT = BigInt(Number.MAX_SAFE_INTEGER);

// Real Antigravity conversation IDs are UUIDs. Enforced before any SQL/FS write.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Storage size: the brain/ walk costs ~300ms for the whole install, so only re-walk a chat
// when it actually changed (and at most every 5 min), or as a slow safety net every 30 min.
const STORAGE_TTL_MS = 5 * 60 * 1000;
const STORAGE_MAX_AGE_MS = 30 * 60 * 1000;

// Per-conversation analysis cache: id -> { mtimeMs, size, walSignature, stats, storageBytes, storageCheckedAt }
// Keyed on (mtimeMs, size, walSignature) so an unchanged DB costs zero sqlite3 spawns.
const analysisCache = new Map();

// Global catalog summaries caches: cached parsing of conversation_summaries.db keyed by normalized summariesDb path
// Map<string, { mtimeMs: number, size: number, walSignature: string, map: object }>
const summariesCaches = new Map();

let cacheIsDirty = false;

function clearAnalysisCache() {
  analysisCache.clear();
  summariesCaches.clear();
  cacheIsDirty = true;
}

function isCacheDirty() {
  return cacheIsDirty;
}

function resetCacheDirty() {
  cacheIsDirty = false;
}

function dumpAnalysisCache() {
  const conversations = {};
  for (const [id, entry] of analysisCache.entries()) {
    conversations[id] = entry;
  }
  const summariesObj = {};
  for (const [p, c] of summariesCaches.entries()) {
    if (c && c.map) {
      summariesObj[p] = {
        mtimeMs: c.mtimeMs,
        size: c.size,
        walSignature: c.walSignature,
        map: c.map
      };
    }
  }
  return {
    cacheSchemaVersion: CACHE_SCHEMA_VERSION,
    conversations,
    summaries: Object.keys(summariesObj).length > 0 ? summariesObj : null
  };
}

function loadAnalysisCache(cached) {
  if (!cached || typeof cached !== 'object') return;
  if (cached.cacheSchemaVersion !== CACHE_SCHEMA_VERSION) {
    analysisCache.clear();
    summariesCaches.clear();
    cacheIsDirty = true;
    return;
  }
  const convs = cached.conversations || (cached.summaries ? null : cached);
  if (convs && typeof convs === 'object') {
    analysisCache.clear();
    for (const [id, entry] of Object.entries(convs)) {
      if (entry && typeof entry === 'object' && typeof entry.mtimeMs === 'number' && entry.stats) {
        analysisCache.set(id, entry);
      }
    }
  }
  if (cached.summaries && typeof cached.summaries === 'object') {
    summariesCaches.clear();
    if (cached.summaries.map) {
      const defaultDb = path.normalize(path.join(os.homedir(), '.gemini', 'antigravity', 'conversation_summaries.db'));
      summariesCaches.set(defaultDb, {
        mtimeMs: cached.summaries.mtimeMs || 0,
        size: cached.summaries.size || 0,
        walSignature: cached.summaries.walSignature || '',
        map: cached.summaries.map
      });
    } else {
      for (const [dbPath, entry] of Object.entries(cached.summaries)) {
        if (entry && entry.map) {
          summariesCaches.set(path.normalize(dbPath), {
            mtimeMs: entry.mtimeMs || 0,
            size: entry.size || 0,
            walSignature: entry.walSignature || '',
            map: entry.map
          });
        }
      }
    }
  }
  cacheIsDirty = false;
}

// Prepares conversations payload for IPC transfer by stripping heavy arrays from inactive
// conversations. `selectedId` always retains its full timeline and file lists. When
// `options.timelineBudgetBytes > 0`, newest inactive conversations keep `contextTimeline`
// up to that byte budget while still stripping `filesRead`/`filesModified` arrays.
function prepareConversationsForWebview(conversations, selectedId, options = {}) {
  if (!Array.isArray(conversations)) return [];
  const budget = (options && typeof options.timelineBudgetBytes === 'number' && options.timelineBudgetBytes > 0)
    ? options.timelineBudgetBytes
    : 0;
  let remainingBudget = budget;

  return conversations.map(c => {
    if (c.id === selectedId) {
      return c;
    }
    const timeline = (c.stats && Array.isArray(c.stats.contextTimeline)) ? c.stats.contextTimeline : [];
    const hasTimeline = timeline.length > 0;
    const hasFilesList = c.stats && c.stats.activity && (
      (c.stats.activity.filesRead && c.stats.activity.filesRead.length > 0) ||
      (c.stats.activity.filesModified && c.stats.activity.filesModified.length > 0)
    );

    let keepTimeline = false;
    if (hasTimeline && remainingBudget > 0) {
      const tlBytes = Buffer.byteLength(JSON.stringify(timeline), 'utf8');
      if (tlBytes <= remainingBudget) {
        keepTimeline = true;
        remainingBudget -= tlBytes;
      }
    }

    if (!c || !c.stats) return c;
    const hasDetails = (Array.isArray(c.stats.cacheMissForensics) && c.stats.cacheMissForensics.length > 0) ||
      (Array.isArray(c.stats.contextBreakdown) && c.stats.contextBreakdown.length > 0);
    if ((!hasTimeline || keepTimeline) && !hasFilesList && !hasDetails) {
      return c;
    }
    return {
      ...c,
      stats: {
        ...c.stats,
        contextTimeline: keepTimeline ? timeline : [],
        cacheMissForensics: [],
        contextBreakdown: null,
        detailsStripped: true,
        activity: c.stats.activity ? {
          ...c.stats.activity,
          filesRead: [],
          filesModified: []
        } : null
      }
    };
  });
}

// ---------------------------------------------------------------------------
// Protobuf wire decoder
// ---------------------------------------------------------------------------

function safeVarintNumber(val) {
  if (typeof val !== 'bigint' || val > MAX_SAFE_VARINT) return null;
  return Number(val);
}

function asPrintableString(buf) {
  if (!buf || buf.length === 0 || buf.length > 512) return null;
  const text = buf.toString('utf8');
  // Must round-trip (no invalid UTF-8) and contain no control chars other than tab/LF/CR.
  if (!/^[\t\n\r\x20-\x7E]*$/.test(text)) return null;
  if (Buffer.byteLength(text, 'utf8') !== buf.length) return null;
  return text;
}

function parseProto(rawBuf) {
  const buf = toBufferZeroCopy(rawBuf);
  if (!buf) return [];
  let offset = 0;
  const result = [];
  while (offset < buf.length) {
    const key = readVarint(buf, offset);
    if (!key) break;
    offset = key.nextOffset;
    const tag = safeVarintNumber(key.val >> 3n);
    const wireType = Number(key.val & 7n);
    // Field number 0 is illegal in protobuf; treat it as a desync and stop rather than
    // inventing bogus tags from misaligned bytes.
    if (!tag) break;
    if (wireType === 0) {
      const v = readVarint(buf, offset);
      if (!v) break;
      offset = v.nextOffset;
      result.push({ tag, type: 'varint', val: safeVarintNumber(v.val) });
    } else if (wireType === 1) {
      if (offset + 8 > buf.length) break;
      const v = buf.readBigUInt64LE(offset);
      offset += 8;
      result.push({ tag, type: 'fixed64', val: v.toString() });
    } else if (wireType === 2) {
      const lenObj = readVarint(buf, offset);
      if (!lenObj) break;
      offset = lenObj.nextOffset;
      const len = safeVarintNumber(lenObj.val);
      if (len === null || offset + len > buf.length) break;
      const subBuf = buf.slice(offset, offset + len);
      offset += len;
      const text = asPrintableString(subBuf);
      if (text !== null) {
        result.push({ tag, type: 'string', val: text });
      } else {
        try {
          const subParsed = parseProto(subBuf);
          if (subParsed.length > 0) result.push({ tag, type: 'message', val: subParsed });
          else result.push({ tag, type: 'bytes' });
        } catch {
          result.push({ tag, type: 'bytes' });
        }
      }
    } else if (wireType === 5) {
      if (offset + 4 > buf.length) break;
      offset += 4;
    } else {
      break;
    }
  }
  return result;
}


function readVarint(buf, offset) {
  let res = 0n;
  let shift = 0n;
  let cur = offset;
  while (cur < buf.length) {
    const b = BigInt(buf[cur]);
    cur++;
    res |= (b & 0x7Fn) << shift;
    shift += 7n;
    if ((b & 0x80n) === 0n) return { val: res, nextOffset: cur };
  }
  return null;
}

let customSqlitePath = null;
let cachedSqlitePath = null;

// Override from the `antigravity.sqlitePath` setting. Clears the cached resolution only when the
// value actually changes, so a settings refresh does not re-spawn `--version` probes needlessly.
function setCustomSqlitePath(customPath) {
  const trimmed = typeof customPath === 'string' ? customPath.trim() : '';
  const next = trimmed || null;
  if (customSqlitePath !== next) {
    customSqlitePath = next;
    cachedSqlitePath = null;
  }
}

// Returns the resolved sqlite3 executable, or **null** when nothing works. Returning null (rather
// than the bare string 'sqlite3') is what lets callers surface a real error instead of silently
// failing every query and looking like "no chats".
function getSqliteBinary() {
  if (cachedSqlitePath) return cachedSqlitePath;
  const candidates = [];
  if (customSqlitePath) candidates.push(customSqlitePath);
  // 1. System PATH lookup (default on Windows, macOS, Linux)
  candidates.push('sqlite3', 'sqlite3.exe');

  // 2. OS-specific common binary locations
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const userProfile = process.env.USERPROFILE || '';
    if (localAppData) {
      candidates.push(
        path.join(localAppData, 'Programs', 'sqlite3', 'sqlite3.exe'),
        path.join(localAppData, 'Microsoft', 'WindowsApps', 'sqlite3.exe')
      );
    }
    if (userProfile) {
      candidates.push(path.join(userProfile, 'scoop', 'shims', 'sqlite3.exe'));
    }
    candidates.push(
      'C:\\ProgramData\\chocolatey\\bin\\sqlite3.exe',
      path.join(programFiles, 'sqlite', 'sqlite3.exe'),
      path.join(systemRoot, 'System32', 'sqlite3.exe')
    );
  } else {
    candidates.push(
      '/usr/bin/sqlite3',
      '/usr/local/bin/sqlite3',
      '/opt/homebrew/bin/sqlite3',
      '/usr/pkg/bin/sqlite3'
    );
  }
  for (const c of candidates) {
    try {
      const { execFileSync } = require('child_process');
      execFileSync(c, ['--version'], { stdio: 'ignore', windowsHide: true, timeout: 2000 });
      cachedSqlitePath = c;
      return c;
    } catch {
      // try next
    }
  }
  return null;
}

function shouldUseNodeSqlite() {
  return Boolean(NodeDatabaseSync && !(customSqlitePath && getSqliteBinary()));
}

function resolveEngineTier() {
  if (customSqlitePath) {
    const bin = getSqliteBinary();
    if (bin) return { tier: 'sqlite3-cli', sqliteBin: bin };
  }
  if (NodeDatabaseSync) {
    return { tier: 'node-sqlite', sqliteBin: getSqliteBinary() };
  }
  const bin = getSqliteBinary();
  if (bin) {
    return { tier: 'sqlite3-cli', sqliteBin: bin };
  }
  return { tier: 'jsonl-fallback', sqliteBin: null };
}

let currentDataSource = 'auto';
let customAntigravityRoot = null;

function setDataSource(source) {
  currentDataSource = source || 'auto';
}

function setCustomAntigravityRoot(rootDir) {
  customAntigravityRoot = (rootDir && typeof rootDir === 'string') ? path.resolve(rootDir) : null;
}

function getInstallationRoots(preference, hostEditor, overrideRoot) {
  const pref = preference || currentDataSource || 'auto';

  const userHome = os.homedir();
  const defaultAgDir = path.join(userHome, '.gemini', 'antigravity');
  const candidateRoot = overrideRoot || customAntigravityRoot;
  const antigravityDir = (candidateRoot && fs.existsSync(candidateRoot)) ? candidateRoot : defaultAgDir;
  const cliDir = path.join(userHome, '.gemini', 'antigravity-cli');

  const hasAntigravity = fs.existsSync(antigravityDir);
  const hasCli = fs.existsSync(cliDir);

  const ideRoot = {
    id: 'ide',
    name: 'Antigravity IDE',
    antigravityDir: antigravityDir,
    convDir: path.join(antigravityDir, 'conversations'),
    summariesDb: path.join(antigravityDir, 'conversation_summaries.db'),
  };

  const cliRoot = {
    id: 'cli',
    name: 'Antigravity CLI',
    antigravityDir: cliDir,
    convDir: path.join(cliDir, 'conversations'),
    summariesDb: path.join(cliDir, 'conversation_summaries.db'),
  };

  const roots = [];

  if (pref === 'ide' || pref === 'extension') {
    roots.push(ideRoot);
  } else if (pref === 'cli') {
    if (hasCli) roots.push(cliRoot);
  } else if (pref === 'all' || pref === 'both') {
    roots.push(ideRoot);
    if (hasCli) roots.push(cliRoot);
  } else {
    // pref === 'auto'
    roots.push(ideRoot);
  }

  // Fallback if roots is still empty
  if (roots.length === 0) {
    if (hasAntigravity) roots.push(ideRoot);
    else if (hasCli) roots.push(cliRoot);
  }

  return roots;
}

function parseWorkspaceInfo(rawUris) {
  if (!rawUris || typeof rawUris !== 'string') {
    return { workspacePaths: [], workspaceName: '' };
  }
  try {
    const list = JSON.parse(rawUris);
    if (!Array.isArray(list)) return { workspacePaths: [], workspaceName: '' };
    const paths = [];
    for (const u of list) {
      if (typeof u !== 'string') continue;
      try {
        if (u.startsWith('file://')) {
          paths.push(fileURLToPath(u));
        } else {
          paths.push(u);
        }
      } catch {
        paths.push(u);
      }
    }
    let name = '';
    if (paths.length > 0 && paths[0]) {
      name = path.basename(paths[0]) || paths[0];
    }
    return { workspacePaths: paths, workspaceName: name };
  } catch {
    return { workspacePaths: [], workspaceName: '' };
  }
}

function conversationMatchesWorkspace(conv, currentFolderPaths) {
  if (!currentFolderPaths || currentFolderPaths.length === 0) return true;

  let paths = conv && conv.workspacePaths;
  if (!paths || !Array.isArray(paths) || paths.length === 0) {
    if (conv && conv.workspaceUris) {
      const info = parseWorkspaceInfo(conv.workspaceUris);
      paths = info.workspacePaths;
    }
  }
  if (!paths || paths.length === 0) return false;

  for (const rawP of paths) {
    const normP = path.normalize(rawP).replace(/[\\/]+$/, '').toLowerCase();
    for (const cur of currentFolderPaths) {
      const curNorm = path.normalize(cur).replace(/[\\/]+$/, '').toLowerCase();
      if (normP === curNorm || curNorm.startsWith(normP + path.sep) || normP.startsWith(curNorm + path.sep)) {
        return true;
      }
    }
  }
  return false;
}

// Extracts the subagent role/task string from Antigravity's raw_summary protobuf blob.
// In the protobuf layout: Tag 17 (invocation metadata) -> Tag 8 (subagent spec) -> Tag 2 (role string).
function extractSubagentRole(rawInput) {
  const buf = toBufferZeroCopy(rawInput);
  if (!buf || buf.length === 0) return '';
  let offset = 0;

  function findTag(limit, targetTag) {
    while (offset < limit) {
      const v = readVarint(buf, offset);
      if (!v) break;
      offset = v.nextOffset;
      const tagWire = Number(v.val);
      const fNum = tagWire >> 3;
      const wType = tagWire & 7;
      if (wType === 0) {
        const v0 = readVarint(buf, offset);
        if (!v0) break;
        offset = v0.nextOffset;
      } else if (wType === 2) {
        const lenObj = readVarint(buf, offset);
        if (!lenObj) break;
        offset = lenObj.nextOffset;
        const len = Number(lenObj.val);
        const start = offset;
        const end = offset + len;
        if (fNum === targetTag) {
          return { start, end, len };
        }
        offset = end;
      } else if (wType === 1) {
        offset += 8;
      } else if (wType === 5) {
        offset += 4;
      } else {
        break;
      }
    }
    return null;
  }

  try {
    const t17 = findTag(buf.length, 17);
    if (!t17) return '';
    offset = t17.start;
    const t8 = findTag(t17.end, 8);
    if (!t8) return '';
    offset = t8.start;
    const t2 = findTag(t8.end, 2);
    if (!t2) return '';
    return buf.subarray(t2.start, t2.end).toString('utf8').trim();
  } catch {
    return '';
  }
}

// Returns a Map of conversationId -> { id, title, stepCount, lastModified, ... } from the global
// conversation_summaries.db. Three possible outcomes:
//   { <id>: ... }  → successful read
//   {}    → the catalog genuinely has no rows (or does not exist yet)
//   null  → the catalog could not be read (sqlite3 missing/locked/error)
// Callers MUST distinguish these: treating "unreadable" as "empty" makes every conversation
// look like an orphan, which is how a purge could be offered for healthy chats.
async function getConversationSummaries(summariesDb, sqliteBin, options = {}) {
  let stat = null;
  try {
    stat = fs.statSync(summariesDb);
  } catch {
    return {};
  }

  const normDb = path.normalize(summariesDb);
  const walSig = walSignatureOf(summariesDb);
  const cached = summariesCaches.get(normDb);
  if (cached && cached.map &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size &&
      cached.walSignature === walSig) {
    return cached.map;
  }

  const preferCli = Boolean(options.preferCli || (customSqlitePath && getSqliteBinary()));
  const buildMapFromRows = (rows, rawIsBuffer = false) => {
    const map = {};
    for (const r of rows) {
      if (!r.conversation_id) continue;
      const isSubagent = Boolean(r.parent_conversation_id || r.agent_name);
      const rawBlob = rawIsBuffer ? r.raw_summary : r.hex_raw;
      const subagentRole = (isSubagent && rawBlob) ? extractSubagentRole(rawBlob) : '';

      let title = r.title ? String(r.title).trim() : '';
      if (!title || title === 'Untitled Conversation' || title === '<original_task>') {
        if (isSubagent && subagentRole) {
          title = subagentRole;
        } else if (r.preview && String(r.preview).trim() && String(r.preview).trim() !== '<original_task>') {
          title = String(r.preview).trim();
        } else if (isSubagent && r.agent_name) {
          title = String(r.agent_name);
        } else {
          title = 'Untitled Conversation';
        }
      }

      const wsInfo = parseWorkspaceInfo(r.workspace_uris || '');
      const isRunning = r.status === 'CASCADE_RUN_STATUS_RUNNING' || Number(r.not_fully_idle) === 1 || r.not_fully_idle === 'true' || r.not_fully_idle === true;

      map[r.conversation_id] = {
        id: r.conversation_id,
        title,
        stepCount: Number(r.step_count) || 0,
        lastModified: r.last_modified_time || '',
        workspaceUris: r.workspace_uris || '',
        workspacePaths: wsInfo.workspacePaths,
        workspaceName: wsInfo.workspaceName,
        parentConversationId: r.parent_conversation_id || '',
        nestingDepth: Number(r.nesting_depth) || 0,
        agentName: r.agent_name || '',
        agentRole: subagentRole,
        isSubagent,
        killed: Boolean(r.killed),
        status: r.status || '',
        notFullyIdle: Boolean(Number(r.not_fully_idle) || r.not_fully_idle === 'true' || r.not_fully_idle === true),
        isRunning
      };
    }
    for (const id of Object.keys(map)) {
      const parentId = map[id].parentConversationId;
      if (parentId && map[parentId]) map[id].parentTitle = map[parentId].title;
    }
    summariesCaches.set(normDb, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      walSignature: walSig,
      map
    });
    cacheIsDirty = true;
    return map;
  };

  // Tier 1: node:sqlite
  if (!preferCli && NodeDatabaseSync) {
    let db = null;
    try {
      db = openNodeSqliteReadOnly(summariesDb);
      if (db) {
        let rows;
        try {
          rows = db.prepare(`SELECT conversation_id, ifnull(title,'') AS title, ifnull(preview,'') AS preview, ifnull(step_count,0) AS step_count, ifnull(last_modified_time,'') AS last_modified_time, ifnull(workspace_uris,'') AS workspace_uris, ifnull(parent_conversation_id,'') AS parent_conversation_id, ifnull(nesting_depth,0) AS nesting_depth, ifnull(agent_name,'') AS agent_name, ifnull(killed,0) AS killed, ifnull(status,'') AS status, ifnull(not_fully_idle,0) AS not_fully_idle, raw_summary FROM conversation_summaries ORDER BY last_modified_time DESC;`).all();
        } catch {
          rows = db.prepare(`SELECT conversation_id, ifnull(title,'') AS title, ifnull(preview,'') AS preview, ifnull(step_count,0) AS step_count, ifnull(last_modified_time,'') AS last_modified_time, ifnull(workspace_uris,'') AS workspace_uris, ifnull(parent_conversation_id,'') AS parent_conversation_id, ifnull(nesting_depth,0) AS nesting_depth, ifnull(agent_name,'') AS agent_name, ifnull(killed,0) AS killed, raw_summary FROM conversation_summaries ORDER BY last_modified_time DESC;`).all();
        }
        return buildMapFromRows(rows, true);
      }
    } catch (err) {
      if (!isNodeSqliteFallbackError(err) || !sqliteBin) {
        if (!sqliteBin) return null;
      }
    } finally {
      if (db) { try { db.close(); } catch { } }
    }
  }

  // Tier 2: async sqlite3 CLI
  if (!sqliteBin) return null;
  try {
    let rows = null;
    try {
      const sql = `SELECT conversation_id, ifnull(title,'') AS title, ifnull(preview,'') AS preview, ifnull(step_count,0) AS step_count, ifnull(last_modified_time,'') AS last_modified_time, ifnull(workspace_uris,'') AS workspace_uris, ifnull(parent_conversation_id,'') AS parent_conversation_id, ifnull(nesting_depth,0) AS nesting_depth, ifnull(agent_name,'') AS agent_name, ifnull(killed,0) AS killed, ifnull(status,'') AS status, ifnull(not_fully_idle,0) AS not_fully_idle, HEX(raw_summary) AS hex_raw FROM conversation_summaries ORDER BY last_modified_time DESC;`;
      const out = await execSqliteAsync(sqliteBin, [summariesDb, '-json', sql], { maxBuffer: 10 * 1024 * 1024 });
      rows = JSON.parse(out);
    } catch {
      const sqlBase = `SELECT conversation_id, ifnull(title,'') AS title, ifnull(preview,'') AS preview, ifnull(step_count,0) AS step_count, ifnull(last_modified_time,'') AS last_modified_time, ifnull(workspace_uris,'') AS workspace_uris, ifnull(parent_conversation_id,'') AS parent_conversation_id, ifnull(nesting_depth,0) AS nesting_depth, ifnull(agent_name,'') AS agent_name, ifnull(killed,0) AS killed, HEX(raw_summary) AS hex_raw FROM conversation_summaries ORDER BY last_modified_time DESC;`;
      const out = await execSqliteAsync(sqliteBin, [summariesDb, '-json', sqlBase], { maxBuffer: 10 * 1024 * 1024 });
      rows = JSON.parse(out);
    }
    return buildMapFromRows(rows, false);
  } catch {
    // Fallback if -json is unsupported in ancient sqlite3 versions
    try {
      const sep = '---AGSEP---';
      let out = '';
      try {
        const sql = `SELECT conversation_id || '${sep}' || replace(replace(ifnull(title,''),char(10),' '),char(13),'') || '${sep}' || replace(replace(ifnull(preview,''),char(10),' '),char(13),'') || '${sep}' || ifnull(step_count,0) || '${sep}' || ifnull(last_modified_time,'') || '${sep}' || ifnull(workspace_uris,'') || '${sep}' || ifnull(parent_conversation_id,'') || '${sep}' || ifnull(nesting_depth,0) || '${sep}' || ifnull(agent_name,'') || '${sep}' || ifnull(killed,0) || '${sep}' || ifnull(HEX(raw_summary),'') || '${sep}' || ifnull(status,'') || '${sep}' || ifnull(not_fully_idle,0) FROM conversation_summaries ORDER BY last_modified_time DESC;`;
        out = await execSqliteAsync(sqliteBin, [summariesDb, sql], { maxBuffer: 10 * 1024 * 1024 });
      } catch {
        const sqlBase = `SELECT conversation_id || '${sep}' || replace(replace(ifnull(title,''),char(10),' '),char(13),'') || '${sep}' || replace(replace(ifnull(preview,''),char(10),' '),char(13),'') || '${sep}' || ifnull(step_count,0) || '${sep}' || ifnull(last_modified_time,'') || '${sep}' || ifnull(workspace_uris,'') || '${sep}' || ifnull(parent_conversation_id,'') || '${sep}' || ifnull(nesting_depth,0) || '${sep}' || ifnull(agent_name,'') || '${sep}' || ifnull(killed,0) || '${sep}' || ifnull(HEX(raw_summary),'') FROM conversation_summaries ORDER BY last_modified_time DESC;`;
        out = await execSqliteAsync(sqliteBin, [summariesDb, sqlBase], { maxBuffer: 10 * 1024 * 1024 });
      }
      const rows = [];
      for (const line of out.split('\n')) {
        const clean = line.replace(/\r$/, '');
        if (!clean.trim()) continue;
        const parts = clean.split(sep);
        if (parts.length < 2) continue;
        rows.push({
          conversation_id: parts[0],
          title: parts[1] || '',
          preview: parts[2] || '',
          step_count: parseInt(parts[3], 10) || 0,
          last_modified_time: parts[4] || '',
          workspace_uris: parts[5] || '',
          parent_conversation_id: parts[6] || '',
          nesting_depth: parseInt(parts[7], 10) || 0,
          agent_name: parts[8] || '',
          killed: Boolean(parseInt(parts[9], 10) || 0),
          hex_raw: parts[10] || '',
          status: parts[11] || '',
          not_fully_idle: parseInt(parts[12], 10) || 0
        });
      }
      return buildMapFromRows(rows, false);
    } catch {
      return null;
    }
  }
}

function parseInnerSummary(buf) {
  let offset = 0;
  let title = '';
  let stepCount = 0;
  let lastModified = '';
  const wsUris = [];
  while (offset < buf.length) {
    const k = readVarint(buf, offset);
    if (!k) break;
    offset = k.nextOffset;
    const tag = Number(k.val >> 3n);
    const wire = Number(k.val & 7n);
    if (wire === 2) {
      const l = readVarint(buf, offset);
      if (!l) break;
      offset = l.nextOffset;
      const len = safeVarintNumber(l.val);
      if (len === null || offset + len > buf.length) break;
      const slice = buf.slice(offset, offset + len);
      offset += len;
      if (tag === 1) {
        title = slice.toString('utf8').trim();
      } else if (tag === 3) {
        let to = 0;
        let sec = 0;
        while (to < slice.length) {
          const tk = readVarint(slice, to);
          if (!tk) break;
          to = tk.nextOffset;
          const ttag = Number(tk.val >> 3n);
          const twire = Number(tk.val & 7n);
          if (twire === 0) {
            const tv = readVarint(slice, to);
            if (!tv) break;
            to = tv.nextOffset;
            if (ttag === 1) sec = safeVarintNumber(tv.val) || 0;
          } else if (twire === 2) {
            const tl = readVarint(slice, to);
            if (!tl) break;
            to = tl.nextOffset + (safeVarintNumber(tl.val) || 0);
          }
        }
        if (sec > 0) {
          lastModified = new Date(sec * 1000).toISOString();
        }
      } else if (tag === 9) {
        let wso = 0;
        while (wso < slice.length) {
          const wsk = readVarint(slice, wso);
          if (!wsk) break;
          wso = wsk.nextOffset;
          const wstag = Number(wsk.val >> 3n);
          const wswire = Number(wsk.val & 7n);
          if (wswire === 2) {
            const wsl = readVarint(slice, wso);
            if (!wsl) break;
            wso = wsl.nextOffset;
            const wslen = safeVarintNumber(wsl.val) || 0;
            const wsslice = slice.slice(wso, wso + wslen);
            wso += wslen;
            if (wstag === 1) {
              const u = wsslice.toString('utf8');
              if (u.startsWith('file://')) wsUris.push(u);
            }
          } else if (wswire === 0) {
            const wv = readVarint(slice, wso);
            if (!wv) break;
            wso = wv.nextOffset;
          }
        }
      } else if (tag === 17 || tag === 21) {
        const uris = extractInDbWorkspaces(slice);
        for (const u of uris) wsUris.push(u);
      }
    } else if (wire === 0) {
      const v = readVarint(buf, offset);
      if (!v) break;
      offset = v.nextOffset;
      if (tag === 2) stepCount = safeVarintNumber(v.val) || 0;
    }
  }
  return {
    title,
    stepCount,
    lastModified,
    workspaceUris: JSON.stringify(Array.from(new Set(wsUris)))
  };
}

function parseVscdbTrajectorySummaries(buf) {
  const map = {};
  let offset = 0;
  while (offset < buf.length) {
    const k = readVarint(buf, offset);
    if (!k) break;
    offset = k.nextOffset;
    const tag = Number(k.val >> 3n);
    const wire = Number(k.val & 7n);
    if (wire === 2) {
      const lenObj = readVarint(buf, offset);
      if (!lenObj) break;
      offset = lenObj.nextOffset;
      const len = safeVarintNumber(lenObj.val);
      if (len === null || offset + len > buf.length) break;
      const itemSlice = buf.slice(offset, offset + len);
      offset += len;
      if (tag === 1) {
        let cId = '';
        let innerBase64 = '';
        let io = 0;
        while (io < itemSlice.length) {
          const ik = readVarint(itemSlice, io);
          if (!ik) break;
          io = ik.nextOffset;
          const itag = Number(ik.val >> 3n);
          const iwire = Number(ik.val & 7n);
          if (iwire === 2) {
            const ilenObj = readVarint(itemSlice, io);
            if (!ilenObj) break;
            io = ilenObj.nextOffset;
            const ilen = safeVarintNumber(ilenObj.val) || 0;
            const islice = itemSlice.slice(io, io + ilen);
            io += ilen;
            if (itag === 1) {
              cId = islice.toString('utf8');
            } else if (itag === 2) {
              let c2o = 0;
              while (c2o < islice.length) {
                const c2k = readVarint(islice, c2o);
                if (!c2k) break;
                c2o = c2k.nextOffset;
                const c2tag = Number(c2k.val >> 3n);
                const c2wire = Number(c2k.val & 7n);
                if (c2wire === 2) {
                  const c2lenObj = readVarint(islice, c2o);
                  if (!c2lenObj) break;
                  c2o = c2lenObj.nextOffset;
                  const c2len = safeVarintNumber(c2lenObj.val) || 0;
                  const c2slice = islice.slice(c2o, c2o + c2len);
                  c2o += c2len;
                  if (c2tag === 1) innerBase64 = c2slice.toString('utf8');
                } else if (c2wire === 0) {
                  const v = readVarint(islice, c2o);
                  if (!v) break;
                  c2o = v.nextOffset;
                }
              }
            }
          } else if (iwire === 0) {
            const v = readVarint(itemSlice, io);
            if (!v) break;
            io = v.nextOffset;
          }
        }
        if (cId && innerBase64) {
          try {
            const innerBuf = Buffer.from(innerBase64, 'base64');
            const summary = parseInnerSummary(innerBuf);
            if (summary) {
              map[cId] = { id: cId, ...summary };
            }
          } catch { }
        }
      }
    } else if (wire === 0) {
      const v = readVarint(buf, offset);
      if (!v) break;
      offset = v.nextOffset;
    }
  }
  return map;
}

function extractInDbWorkspaces(buf) {
  const wsUris = [];
  let offset = 0;
  while (offset < buf.length) {
    const k = readVarint(buf, offset);
    if (!k) break;
    offset = k.nextOffset;
    const tag = Number(k.val >> 3n);
    const wire = Number(k.val & 7n);
    if (wire === 2) {
      const l = readVarint(buf, offset);
      if (!l) break;
      offset = l.nextOffset;
      const len = safeVarintNumber(l.val);
      if (len === null || offset + len > buf.length) break;
      const slice = buf.slice(offset, offset + len);
      offset += len;
      if (tag === 1) {
        let io = 0;
        while (io < slice.length) {
          const ik = readVarint(slice, io);
          if (!ik) break;
          io = ik.nextOffset;
          const itag = Number(ik.val >> 3n);
          const iwire = Number(ik.val & 7n);
          if (iwire === 2) {
            const il = readVarint(slice, io);
            if (!il) break;
            io = il.nextOffset;
            const ilen = safeVarintNumber(il.val) || 0;
            const islice = slice.slice(io, io + ilen);
            io += ilen;
            if (itag === 1) {
              const u = islice.toString('utf8');
              if (u.startsWith('file://')) wsUris.push(u);
            }
          } else if (iwire === 0) {
            const iv = readVarint(slice, io);
            if (!iv) break;
            io = iv.nextOffset;
          }
        }
      } else if (tag === 7) {
        const u = slice.toString('utf8');
        if (u.startsWith('file://')) wsUris.push(u);
      }
    } else if (wire === 0) {
      const v = readVarint(buf, offset);
      if (!v) break;
      offset = v.nextOffset;
    }
  }
  return Array.from(new Set(wsUris));
}

function extractInDbPrompt(buf) {
  let offset = 0;
  while (offset < buf.length) {
    const k = readVarint(buf, offset);
    if (!k) break;
    offset = k.nextOffset;
    const tag = Number(k.val >> 3n);
    const wire = Number(k.val & 7n);
    if (wire === 2) {
      const l = readVarint(buf, offset);
      if (!l) break;
      offset = l.nextOffset;
      const len = safeVarintNumber(l.val);
      if (len === null || offset + len > buf.length) break;
      const slice = buf.slice(offset, offset + len);
      offset += len;
      if (tag === 19) {
        let io = 0;
        while (io < slice.length) {
          const ik = readVarint(slice, io);
          if (!ik) break;
          io = ik.nextOffset;
          const itag = Number(ik.val >> 3n);
          const iwire = Number(ik.val & 7n);
          if (iwire === 2) {
            const il = readVarint(slice, io);
            if (!il) break;
            io = il.nextOffset;
            const ilen = safeVarintNumber(il.val) || 0;
            const islice = slice.slice(io, io + ilen);
            io += ilen;
            if (itag === 2) {
              return islice.toString('utf8').trim();
            }
          } else if (iwire === 0) {
            const iv = readVarint(slice, io);
            if (!iv) break;
            io = iv.nextOffset;
          }
        }
      }
    } else if (wire === 0) {
      const v = readVarint(buf, offset);
      if (!v) break;
      offset = v.nextOffset;
    }
  }
  return '';
}

async function extractInDbMetadata(dbPath, sqliteBin) {
  let wsUris = [];
  let prompt = '';
  let usedTier1 = false;

  const t1 = withReadOnlySqlite(dbPath, (db) =>
    db.prepare("SELECT (SELECT data FROM trajectory_metadata_blob WHERE id='main') AS ws_blob, (SELECT step_payload FROM steps WHERE idx=0) AS step_blob;").get()
  );
  if (t1.ok && t1.value) {
    if (t1.value.ws_blob) wsUris = extractInDbWorkspaces(toBufferZeroCopy(t1.value.ws_blob));
    if (t1.value.step_blob) prompt = extractInDbPrompt(toBufferZeroCopy(t1.value.step_blob));
  }
  usedTier1 = t1.ok || !t1.fallback;

  if (!usedTier1 && sqliteBin) {
    try {
      const sql = "SELECT (SELECT hex(data) FROM trajectory_metadata_blob WHERE id='main') AS hex_ws, (SELECT hex(step_payload) FROM steps WHERE idx=0) AS hex_step;";
      const out = (await execSqliteAsync(sqliteBin, [dbPath, '-json', sql])).trim();
      if (out) {
        const rows = JSON.parse(out);
        if (rows && rows[0]) {
          if (rows[0].hex_ws) wsUris = extractInDbWorkspaces(Buffer.from(rows[0].hex_ws, 'hex'));
          if (rows[0].hex_step) prompt = extractInDbPrompt(Buffer.from(rows[0].hex_step, 'hex'));
        }
      }
    } catch { }
  }

  const wsRaw = JSON.stringify(wsUris);
  const wsInfo = parseWorkspaceInfo(wsRaw);
  let cleanTitle = prompt ? prompt.replace(/[\r\n]+/g, ' ').trim() : '';
  if (cleanTitle.length > 80) cleanTitle = cleanTitle.slice(0, 77) + '...';

  return {
    title: cleanTitle || 'Active Session',
    workspaceUris: wsRaw,
    workspacePaths: wsInfo.workspacePaths,
    workspaceName: wsInfo.workspaceName
  };
}


// Usage counters are varints; anything else (string/bytes/null from an over-large varint)
// must never be treated as a number.
function numField(fieldMap, tag) {
  const v = fieldMap[tag];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

// steps.metadata layout: Tag 1 (Timestamp message) -> Tag 1 (varint seconds).
function decodeStepTimestampMs(raw) {
  const buf = toBufferZeroCopy(raw);
  if (!buf || buf.length === 0) return null;
  const fields = parseProto(buf);
  const t1 = fields.find(f => f.tag === 1 && f.type === 'message');
  if (!t1) return null;
  const secF = t1.val.find(f => f.tag === 1 && typeof f.val === 'number');
  if (!secF || !Number.isFinite(secF.val)) return null;
  const ms = secF.val * 1000;
  return (ms > 946684800000 && ms < 4102444800000) ? ms : null;
}

// Map of steps.idx -> tsMs for planner (step_type 15) steps after `sinceIdx`.
// gen_metadata rows join via Tag 1 -> Tag 20 key "last_step_index" (+1 = step idx).
async function fetchTurnTimestamps(dbPath, sqliteBin, sinceIdx = -1) {
  const map = new Map();
  const since = Number.isFinite(Number(sinceIdx)) ? Math.trunc(Number(sinceIdx)) : -1;
  const t1 = withReadOnlySqlite(dbPath, (db) =>
    db.prepare('SELECT idx, metadata FROM steps WHERE step_type = 15 AND metadata IS NOT NULL AND idx > ? ORDER BY idx ASC;').all(since)
  );
  if (t1.ok) {
    for (const r of t1.value) {
      const ts = decodeStepTimestampMs(r.metadata);
      if (ts !== null) map.set(Number(r.idx), ts);
    }
    return map;
  }
  if (!sqliteBin) return map;
  try {
    const sql = `SELECT idx, hex(metadata) FROM steps WHERE step_type = 15 AND metadata IS NOT NULL AND idx > ${since} ORDER BY idx ASC;`;
    const out = await execSqliteAsync(sqliteBin, [dbPath, sql], { maxBuffer: 64 * 1024 * 1024 });
    for (const line of out.split('\n')) {
      const m = line.trim().match(/^(\d+)\|([0-9A-Fa-f]+)$/);
      if (!m) continue;
      const ts = decodeStepTimestampMs(Buffer.from(m[2], 'hex'));
      if (ts !== null) map.set(parseInt(m[1], 10), ts);
    }
  } catch { /* timestamps are best-effort; buckets fall back to mtime */ }
  return map;
}

// One sqlite3 spawn that returns the structural facts (row count / highest idx) plus only the
// rows added since `lastIdx`. The structural facts are what make it safe to trust the cache:
// a row count that went *down* means rows were deleted, and a lower max(idx) means the table
// was rewritten, in which case the running totals must be rebuilt from scratch.
async function queryNewRows(sqliteBin, dbPath, lastIdx) {
  const t1 = withReadOnlySqlite(dbPath, (db) => {
    const sRow = db.prepare('SELECT count(*) AS cnt, ifnull(max(idx), -1) AS max_idx FROM gen_metadata;').get();
    const structural = sRow ? { count: Number(sRow.cnt) || 0, maxIdx: Number(sRow.max_idx) } : null;
    const rows = db.prepare('SELECT idx, data FROM gen_metadata WHERE idx > ? ORDER BY idx ASC;').all(lastIdx);
    return { structural, rows, isRaw: true };
  });
  if (t1.ok) return t1.value;
  if (!sqliteBin) throw t1.error || new Error('No SQLite engine available');
  const sql = `SELECT count(*) || '#' || ifnull(max(idx),-1) FROM gen_metadata; SELECT idx, quote(data) FROM gen_metadata WHERE idx > ${lastIdx} ORDER BY idx ASC;`;
  const out = await execSqliteAsync(sqliteBin, [dbPath, sql], { maxBuffer: 128 * 1024 * 1024 });
  const lines = out.split('\n').filter(l => l.trim().length > 0);

  let structural = null;
  const rows = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (structural === null && /^\d+#-?\d+$/.test(trimmed)) {
      const [count, maxIdx] = trimmed.split('#');
      structural = { count: parseInt(count, 10), maxIdx: parseInt(maxIdx, 10) };
      continue;
    }
    rows.push(line);
  }
  return { structural, rows, isRaw: false };
}

function parseStepsFiles(chunks, readSet, modSet) {
  const pathRegex = /"(?:AbsolutePath|TargetFile|filePath|file_path|target_file|Path|path|File|file)":\s*"([^"]+)"/g;
  for (const chunk of chunks) {
    if (!chunk) continue;
    const isRead = chunk.includes('view_file') || chunk.includes('read_file');
    const isMod = chunk.includes('replace_file_content') || chunk.includes('write_to_file') || chunk.includes('edit_file') || chunk.includes('write_file');
    pathRegex.lastIndex = 0;
    let match;
    while ((match = pathRegex.exec(chunk)) !== null) {
      const raw = match[1].replace(/\\\\/g, '\\');
      if (!raw || raw.startsWith('http://') || raw.startsWith('https://')) continue;
      const p = path.normalize(raw);
      if (isRead) readSet.add(p);
      if (isMod) modSet.add(p);
    }
  }
}

// Extracts detailed session activity and tool usage metrics (CLI /context metrics).
// Inspects the steps table in <id>.db incrementally when `priorActivity` is valid,
// with a MAX(idx) rebuild guard and Set merge for filesRead / filesModified.
async function extractSessionActivity(dbPath, sqliteBin, antigravityDir, cId, priorActivity = null) {
  const canIncremental = Boolean(
    priorActivity &&
    priorActivity.activityVersion === 2 &&
    typeof priorActivity.lastStepIdx === 'number' &&
    priorActivity.lastStepIdx >= 0 &&
    Array.isArray(priorActivity.filesRead) &&
    Array.isArray(priorActivity.filesModified)
  );

  const result = {
    activityVersion: 2,
    lastStepIdx: -1,
    userPrompts: 0,
    assistantResponses: 0,
    executedCommands: 0,
    filesReadCount: 0,
    filesRead: [],
    filesModifiedCount: 0,
    filesModified: [],
    subagentsInvoked: 0,
    webRequests: 0,
    analyzedImages: 0,
    totalToolCalls: 0
  };

  if (!dbPath || !fs.existsSync(dbPath)) return result;

  const effectiveAntigravityDir = antigravityDir || path.dirname(path.dirname(dbPath));
  const effectiveCId = cId || path.basename(dbPath, '.db');

  const countSelect =
    "count(CASE WHEN step_type = 14 THEN 1 END) AS user_prompts, " +
    "count(CASE WHEN step_type = 15 THEN 1 END) AS assistant_responses, " +
    "count(CASE WHEN step_type = 132 THEN 1 END) AS total_tool_calls, " +
    "count(CASE WHEN step_type = 15 AND instr(cast(step_payload as text), 'run_command') > 0 THEN 1 END) AS executed_commands, " +
    "count(CASE WHEN step_type = 15 AND instr(cast(step_payload as text), 'invoke_subagent') > 0 THEN 1 END) AS subagents_invoked, " +
    "count(CASE WHEN step_type = 15 AND (instr(cast(step_payload as text), 'read_url_content') > 0 OR instr(cast(step_payload as text), 'search_web') > 0) THEN 1 END) AS web_requests, " +
    "count(CASE WHEN instr(cast(step_payload as text), 'image/') > 0 OR instr(cast(step_payload as text), 'browser_screenshot') > 0 THEN 1 END) AS analyzed_images";

  const filesWhere =
    "(step_type = 15 OR step_type = 132) AND (" +
    "instr(cast(step_payload as text), 'view_file') > 0 OR " +
    "instr(cast(step_payload as text), 'read_file') > 0 OR " +
    "instr(cast(step_payload as text), 'replace_file_content') > 0 OR " +
    "instr(cast(step_payload as text), 'write_to_file') > 0 OR " +
    "instr(cast(step_payload as text), 'edit_file') > 0 OR " +
    "instr(cast(step_payload as text), 'write_file') > 0)";

  const buildActivity = (maxStepIdx, useInc, counts, fileChunks) => {
    const readSet = new Set(useInc ? priorActivity.filesRead : []);
    const modSet = new Set(useInc ? priorActivity.filesModified : []);
    parseStepsFiles(fileChunks, readSet, modSet);
    const base = useInc ? priorActivity : {};
    return {
      activityVersion: 2,
      lastStepIdx: maxStepIdx,
      userPrompts: (base.userPrompts || 0) + (counts[0] || 0),
      assistantResponses: (base.assistantResponses || 0) + (counts[1] || 0),
      totalToolCalls: (base.totalToolCalls || 0) + (counts[2] || 0),
      executedCommands: (base.executedCommands || 0) + (counts[3] || 0),
      subagentsInvoked: (base.subagentsInvoked || 0) + (counts[4] || 0),
      webRequests: (base.webRequests || 0) + (counts[5] || 0),
      analyzedImages: (base.analyzedImages || 0) + (counts[6] || 0),
      filesRead: Array.from(readSet),
      filesReadCount: readSet.size,
      filesModified: Array.from(modSet),
      filesModifiedCount: modSet.size
    };
  };

  const applyStepQuery = async () => {
    // Tier 1: node:sqlite
    const t1 = withReadOnlySqlite(dbPath, (db) => {
      const stRow = db.prepare('SELECT ifnull(max(idx), -1) AS max_idx FROM steps;').get();
      const maxStepIdx = stRow ? Number(stRow.max_idx) : -1;
      const useInc = canIncremental && maxStepIdx >= priorActivity.lastStepIdx;
      if (useInc && maxStepIdx === priorActivity.lastStepIdx) {
        return { ...priorActivity, filesRead: [...priorActivity.filesRead], filesModified: [...priorActivity.filesModified] };
      }
      const whereClause = useInc ? `WHERE idx > ${priorActivity.lastStepIdx}` : '';
      const cRow = db.prepare(`SELECT ${countSelect} FROM steps ${whereClause};`).get() || {};
      const fRows = db.prepare(`SELECT cast(step_payload as text) AS txt FROM steps WHERE ${useInc ? `idx > ${priorActivity.lastStepIdx} AND ` : ''}${filesWhere};`).all();
      const counts = [
        Number(cRow.user_prompts) || 0,
        Number(cRow.assistant_responses) || 0,
        Number(cRow.total_tool_calls) || 0,
        Number(cRow.executed_commands) || 0,
        Number(cRow.subagents_invoked) || 0,
        Number(cRow.web_requests) || 0,
        Number(cRow.analyzed_images) || 0
      ];
      return buildActivity(maxStepIdx, useInc, counts, fRows.map((r) => r.txt));
    });
    if (t1.ok) return t1.value;
    if (!sqliteBin) return null;

    // Tier 2: async sqlite3 CLI
    const maxOut = (await execSqliteAsync(sqliteBin, [dbPath, "SELECT ifnull(max(idx), -1) FROM steps;"], { timeout: 5000 })).trim();
    const maxStepIdx = Number.isFinite(parseInt(maxOut, 10)) ? parseInt(maxOut, 10) : -1;
    const useInc = canIncremental && maxStepIdx >= priorActivity.lastStepIdx;
    if (useInc && maxStepIdx === priorActivity.lastStepIdx) {
      return { ...priorActivity, filesRead: [...priorActivity.filesRead], filesModified: [...priorActivity.filesModified] };
    }
    const whereClause = useInc ? `WHERE idx > ${priorActivity.lastStepIdx}` : '';
    const qCounts = `SELECT ${countSelect} FROM steps ${whereClause};`;
    const outCounts = (await execSqliteAsync(sqliteBin, [dbPath, qCounts], { timeout: 5000 })).trim();
    const parts = outCounts ? outCounts.split('|').map(n => parseInt(n, 10) || 0) : [];
    const qFiles = `SELECT cast(step_payload as text) FROM steps WHERE ${useInc ? `idx > ${priorActivity.lastStepIdx} AND ` : ''}${filesWhere};`;
    const outFiles = await execSqliteAsync(sqliteBin, [dbPath, qFiles], { maxBuffer: 50 * 1024 * 1024, timeout: 5000 });
    return buildActivity(maxStepIdx, useInc, parts, outFiles.split('\n'));
  };

  try {
    const computed = await applyStepQuery();
    if (computed) Object.assign(result, computed);

    let userUpImages = 0;
    if (effectiveAntigravityDir && effectiveCId) {
      const userUpDir = path.join(effectiveAntigravityDir, 'brain', effectiveCId, '.user_uploaded');
      if (fs.existsSync(userUpDir)) {
        try {
          userUpImages = fs.readdirSync(userUpDir).filter(f => !f.startsWith('.')).length;
        } catch { }
      }
    }
    if (userUpImages > result.analyzedImages) {
      result.analyzedImages = userUpImages;
    }

    if (result.totalToolCalls === 0) {
      result.totalToolCalls = result.executedCommands + result.subagentsInvoked + result.webRequests + result.filesRead.length + result.filesModified.length;
    }
  } catch {
    // Graceful fallback if table does not exist or database locked
  }

  return result;
}

function decodeDurationMs(field) {
  if (!field) return null;
  if (field.type === 'varint' && typeof field.val === 'number' && Number.isFinite(field.val)) {
    return field.val;
  }
  if (field.type === 'message' && Array.isArray(field.val)) {
    const m = {};
    field.val.forEach((f) => { m[f.tag] = f.val; });
    const sec = typeof m[1] === 'number' && Number.isFinite(m[1]) ? m[1] : 0;
    const ns = typeof m[2] === 'number' && Number.isFinite(m[2]) ? m[2] : 0;
    return Math.round(sec * 1000 + ns / 1e6);
  }
  return null;
}

// Reads only the turns that were added since `prior` (when supplied), so an unchanged or
// already-seen conversation costs a single bounded query instead of a full re-parse.
async function analyzeConversation(dbPath, sqliteBin, prior, antigravityDir, cId) {
  const incremental = Boolean(prior && typeof prior.lastIdx === 'number' && prior.lastIdx >= 0);
  const effectiveAntigravityDir = antigravityDir || (dbPath ? path.dirname(path.dirname(dbPath)) : null);
  const effectiveCId = cId || (dbPath ? path.basename(dbPath, '.db') : null);

  let rows = [];
  let isRaw = false;
  let tsMap = new Map();

  if (incremental) {
    let res;
    try {
      res = await queryNewRows(sqliteBin, dbPath, prior.lastIdx);
    } catch {
      return null;
    }
    const s = res.structural;
    if (s && (s.count < (prior.totalRows || 0) || s.maxIdx < prior.lastIdx)) {
      return analyzeConversation(dbPath, sqliteBin, null, effectiveAntigravityDir, effectiveCId);
    }
    rows = res.rows;
    isRaw = Boolean(res.isRaw);
    if (rows.length > 0) {
      const sinceStepIdx = (prior && typeof prior.lastTurnStepIdx === 'number' && prior.lastTurnStepIdx > 0) ? (prior.lastTurnStepIdx - 1) : -1;
      tsMap = await fetchTurnTimestamps(dbPath, sqliteBin, sinceStepIdx);
    }
  } else {
    const t1 = withReadOnlySqlite(dbPath, (db) => db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC;').all());
    let loaded = false;
    if (t1.ok) {
      rows = t1.value;
      isRaw = true;
      loaded = true;
    } else if (!t1.fallback) {
      return null;
    }

    if (!loaded) {
      if (!sqliteBin) return null;
      try {
        const rawOut = await execSqliteAsync(sqliteBin, [dbPath, 'SELECT idx, quote(data) FROM gen_metadata ORDER BY idx ASC;'], { maxBuffer: 128 * 1024 * 1024 });
        rows = rawOut.split('\n').filter(l => l.trim().length > 0);
        isRaw = false;
      } catch {
        return null;
      }
    }
    if (rows.length === 0) return null;
    tsMap = await fetchTurnTimestamps(dbPath, sqliteBin, -1);
  }

  if (rows.length === 0) {
    if (prior && (!prior.activity || prior.activity.assistantResponses === 0 || prior.activity.activityVersion !== 2)) {
      prior.activity = await extractSessionActivity(dbPath, sqliteBin, effectiveAntigravityDir, effectiveCId, prior.activity);
      if (prior.activity.assistantResponses === 0 && prior.calls > 0) {
        prior.activity.assistantResponses = prior.calls;
      }
    }
    return prior; // DB touched but nothing new to parse
  }

  // Running state, seeded from the previous analysis when we are only reading new turns.
  let totalNonCached = incremental ? prior.totalNonCached : 0;
  let totalCached = incremental ? prior.totalCached : 0;
  let totalOutput = incremental ? prior.totalOutput : 0;
  let totalThinking = incremental ? prior.totalThinking : 0;
  let totalResponse = incremental ? prior.totalResponse : 0;
  let cacheHits = incremental ? prior.cacheHits : 0;
  let cacheMisses = incremental ? prior.cacheMisses : 0;
  let modelName = (incremental && prior.modelName) || 'gemini-3.8-flash';
  let prevContext = incremental ? prior.prevContext : 0;
  let contextTokens = incremental && typeof prior.contextTokens === 'number' ? prior.contextTokens : null;
  let contextLimit = incremental && typeof prior.contextLimit === 'number' ? prior.contextLimit : 256000;
  let hasSeenCeiling = incremental ? Boolean(prior && prior.hasSeenCeiling) : false;
  let isCompacted = incremental ? prior.isCompacted : false;
  let compactionsCount = incremental ? prior.compactionsCount : 0;
  let compactedAmount = incremental ? prior.compactedAmount : 0;
  let peakOutput = incremental ? prior.peakOutput : 0;
  let peakThinking = incremental ? prior.peakThinking : 0;
  let lastTurn = incremental ? prior.lastTurn : null;
  let calls = incremental ? prior.calls : 0;
  let totalRows = (incremental ? prior.totalRows : 0) + rows.length;
  let lastIdx = incremental ? prior.lastIdx : -1;
  let lastKeptIdx = incremental ? prior.lastKeptIdx : -1;
  let lastTurnStepIdx = incremental && typeof prior.lastTurnStepIdx === 'number' ? prior.lastTurnStepIdx : -1;
  // Seed from the raw running peaks, not the derived values: the derived peak also folds in the
  // newest turn, which would make it "sticky" across an incremental pass but not across a full one.
  let peakContextSeen = incremental ? (prior.peakContextSeen || 0) : 0;
  let minContextSeen = incremental && typeof prior.minContextSeen === 'number' ? prior.minContextSeen : null;
  let firstContext = incremental ? prior.firstContext : null;
  let contextBreakdown = incremental && Array.isArray(prior.contextBreakdown) ? prior.contextBreakdown : null;

  const contextTimeline = incremental ? prior.contextTimeline.slice() : [];
  const orderedTs = [...tsMap.entries()].sort((a, b) => a[0] - b[0]);

  for (let rowNo = 0; rowNo < rows.length; rowNo++) {
    let idx;
    let parsed;
    if (isRaw) {
      const r = rows[rowNo];
      idx = Number(r && r.idx);
      const buf = toBufferZeroCopy(r && r.data);
      if (!Number.isFinite(idx) || !buf) continue;
      parsed = parseProto(buf);
    } else {
      const line = rows[rowNo];
      const pipeIdx = line.indexOf('|');
      if (pipeIdx === -1) continue;
      idx = parseInt(line.substring(0, pipeIdx), 10);
      if (!Number.isFinite(idx)) continue;
      const hexPart = line.substring(pipeIdx + 1).trim();
      const match = hexPart.match(/X'([0-9A-Fa-f]+)'/);
      if (!match) continue;
      parsed = parseProto(Buffer.from(match[1], 'hex'));
    }

    const t1 = parsed.find(f => f.tag === 1);
    if (!t1 || t1.type !== 'message') continue;

    const mLabel = t1.val.find(f => f.tag === 21);
    const m = t1.val.find(f => f.tag === 19);
    let rowModel = modelName;
    if (mLabel && mLabel.type === 'string' && mLabel.val) {
      rowModel = mLabel.val;
      modelName = mLabel.val;
    } else if (m && m.type === 'string' && m.val) {
      rowModel = m.val;
      modelName = m.val;
    }

    const ttftMs = decodeDurationMs(t1.val.find(f => f.tag === 11));
    const streamMs = decodeDurationMs(t1.val.find(f => f.tag === 12));
    const f14 = t1.val.find(f => f.tag === 14);
    const retryCount = (f14 && typeof f14.val === 'number' && Number.isFinite(f14.val)) ? f14.val : 0;

    // Turn timestamp: gen Tag 20 key "last_step_index" + 1 = planner step idx -> steps.metadata ts.
    let lastStepIdx = null;
    for (const f of t1.val) {
      if (f.tag === 20 && f.type === 'message' && Array.isArray(f.val)) {
        const kf = f.val.find(x => x.tag === 1 && x.type === 'string');
        const vf = f.val.find(x => x.tag === 2 && x.type === 'string');
        if (kf && vf && kf.val === 'last_step_index') {
          const n = parseInt(vf.val, 10);
          if (Number.isFinite(n)) lastStepIdx = n;
        }
      }
    }
    let rowTsMs = lastStepIdx !== null ? (tsMap.get(lastStepIdx + 1) || null) : null;
    if (rowTsMs !== null && lastStepIdx !== null && (lastStepIdx + 1) > lastTurnStepIdx) lastTurnStepIdx = lastStepIdx + 1;
    if (rowTsMs === null && !incremental && orderedTs[rowNo]) rowTsMs = orderedTs[rowNo][1];

    const t4 = t1.val.find(f => f.tag === 4);
    if (!t4 || t4.type !== 'message') continue;

    const fieldMap = {};
    t4.val.forEach(f => { fieldMap[f.tag] = f.val; });

    const nonCached = numField(fieldMap, 2);
    const cached = numField(fieldMap, 5);
    const output = numField(fieldMap, 3);
    const thinking = numField(fieldMap, 9);
    const resp = numField(fieldMap, 10);
    const totalInput = nonCached + cached;

    // Decode authoritative context from tag 1 -> tag 9 -> tag 10
    // tag 1 = live context tokens, tag 4 = context ceiling (256000)
    let rowContext = null;
    let rowLimit = null;
    let rowBreakdown = null;
    const t9 = t1.val.find(f => f.tag === 9);
    if (t9 && t9.type === 'message') {
      const t10 = t9.val.find(f => f.tag === 10);
      if (t10 && t10.type === 'message') {
        const ctxMap = {};
        const cats = [];
        for (const f of t10.val) {
          ctxMap[f.tag] = f.val;
          if (f.tag === 3 && f.type === 'message' && Array.isArray(f.val)) {
            for (const sub of f.val) {
              if (sub.tag === 1 && sub.type === 'message' && Array.isArray(sub.val)) {
                const nmField = sub.val.find(x => x.tag === 1 && x.type === 'string');
                const tkField = sub.val.find(x => x.tag === 4 && typeof x.val === 'number');
                if (nmField && nmField.val && tkField && tkField.val > 0) {
                  const item = { name: nmField.val, tokens: tkField.val };
                  if (/skill|plugin|mcp/i.test(nmField.val)) {
                    const kids = sub.val
                      .filter(x => x.tag === 5 && x.type === 'message' && Array.isArray(x.val))
                      .map(x => {
                        const kn = x.val.find(k => k.tag === 1 && k.type === 'string');
                        const kt = x.val.find(k => k.tag === 3 && typeof k.val === 'number');
                        return kn && kn.val ? { name: kn.val, tokens: kt ? kt.val : 0 } : null;
                      })
                      .filter(Boolean);
                    if (kids.length > 0) item.items = kids.slice(0, 10);
                  }
                  cats.push(item);
                }
              }
            }
          }
        }
        if (typeof ctxMap[1] === 'number' && Number.isFinite(ctxMap[1])) {
          rowContext = ctxMap[1];
        }
        if (typeof ctxMap[4] === 'number' && Number.isFinite(ctxMap[4])) {
          rowLimit = ctxMap[4];
        }
        if (cats.length > 0) rowBreakdown = cats;
      }
    }
    if (rowBreakdown) contextBreakdown = rowBreakdown;

    // Prefer actual API input tokens (fresh + cached) so UI matches Antigravity's status indicator
    // and respects the model ceiling cleanly; fall back to local estimator rowContext only when
    // totalInput is zero (e.g. interrupted/pre-billing rows). Always keep decoded contextTokens.
    const effectiveContext = totalInput > 0 ? totalInput : (rowContext !== null ? rowContext : 0);
    if (rowLimit !== null) {
      contextLimit = rowLimit;
      hasSeenCeiling = true;
    } else if (!hasSeenCeiling) {
      contextLimit = 255000;
    }
    if (rowContext !== null) contextTokens = rowContext;

    if (output > peakOutput) peakOutput = output;
    if (thinking > peakThinking) peakThinking = thinking;

    prevContext = effectiveContext;

    totalNonCached += nonCached;
    totalCached += cached;
    totalOutput += output;
    totalThinking += thinking;
    totalResponse += resp;

    if (cached > 0) cacheHits++;
    else cacheMisses++;

    calls++;
    lastIdx = idx;

    lastTurn = {
      turn: idx + 1,
      modelName: rowModel,
      tsMs: rowTsMs,
      totalInput,
      context: effectiveContext,
      cached,
      fresh: nonCached,
      output,
      thinking,
      response: resp,
      isCompacted: false,
      compactedAmount: 0
    };

    if (firstContext === null) firstContext = effectiveContext;
    if (effectiveContext > peakContextSeen) peakContextSeen = effectiveContext;
    if (minContextSeen === null || effectiveContext < minContextSeen) minContextSeen = effectiveContext;

    // Keep 1:1 timeline fidelity across all turns so chart tooltip and horizontal progression
    // reflect exact turns without downsampling distortion.
    const turnNumber = idx + 1;
    lastKeptIdx = idx;
    const tlItem = {
      idx,
      turn: turnNumber,
      modelName: rowModel,
      tsMs: rowTsMs,
      input: effectiveContext,
      totalInput,
      cached,
      fresh: nonCached,
      output,
      thinking,
      isCompacted: false,
      compactedAmount: 0
    };
    if (ttftMs !== null) tlItem.ttftMs = ttftMs;
    if (streamMs !== null) tlItem.streamMs = streamMs;
    if (retryCount > 0) tlItem.retryCount = retryCount;
    contextTimeline.push(tlItem);
  }

  // Reconcile true compactions across the full contextTimeline:
  // Antigravity IDE prunes tool output during intermediate planner steps between sub-trajectories,
  // creating transient single-turn V-dips (e.g. ~116k -> ~82k -> ~124k) that rebound on the next turn.
  // True session compactions are sustained drops (resetting context back to ~20k-40k at ceiling).
  compactionsCount = 0;
  compactedAmount = 0;
  isCompacted = false;
  const compactPeaks = [];

  for (let i = 0; i < contextTimeline.length; i++) {
    const curr = contextTimeline[i];
    const prev = i > 0 ? contextTimeline[i - 1] : null;
    let turnCompacted = false;
    let turnCompactedAmt = 0;

    if (prev && prev.input > 0 && curr.input < prev.input - 10000) {
      const drop = prev.input - curr.input;
      const next1 = i + 1 < contextTimeline.length ? contextTimeline[i + 1] : null;
      const next2 = i + 2 < contextTimeline.length ? contextTimeline[i + 2] : null;
      // If a subsequent turn within 2 turns rebounds back to >= 85% of pre-drop context,
      // it was a transient planner dip, NOT a true session compaction.
      const isTransient = Boolean(
        (next1 && next1.input >= prev.input * 0.85) ||
        (next2 && next2.input >= prev.input * 0.85)
      );
      if (!isTransient) {
        turnCompacted = true;
        turnCompactedAmt = drop;
        compactionsCount++;
        compactedAmount = drop;
        isCompacted = true;
        compactPeaks.push(prev.input);
      }
    }

    curr.isCompacted = turnCompacted;
    curr.compactedAmount = turnCompactedAmt;
  }

  // Rolling median observed compaction ceiling fallback when tag4 was absent
  if (!hasSeenCeiling && compactPeaks.length > 0) {
    const sortedPeaks = compactPeaks.slice().sort((a, b) => a - b);
    const medianPeak = sortedPeaks[Math.floor(sortedPeaks.length / 2)];
    if (medianPeak > 265000) {
      contextLimit = Math.max(512000, Math.round(medianPeak / 1000) * 1000);
    }
  }

  if (lastTurn && contextTimeline.length > 0) {
    const lastItem = contextTimeline[contextTimeline.length - 1];
    lastTurn.isCompacted = lastItem.isCompacted;
    lastTurn.compactedAmount = lastItem.compactedAmount;
  }

  const totalInput = totalNonCached + totalCached;
  const grandTotal = totalInput + totalOutput;
  const currentContext = calls > 0 ? prevContext : (contextTokens !== null ? contextTokens : 0);
  const peakContext = Math.max(peakContextSeen, currentContext);
  const minContext = minContextSeen === null ? currentContext : Math.min(minContextSeen, currentContext);

  const avgContext = calls > 0 ? Math.round(totalInput / calls) : 0;
  const avgOutput = calls > 0 ? Math.round(totalOutput / calls) : 0;
  const avgThinking = calls > 0 ? Math.round(totalThinking / calls) : 0;
  const avgCached = calls > 0 ? Math.round(totalCached / calls) : 0;

  const activity = await extractSessionActivity(dbPath, sqliteBin, effectiveAntigravityDir, effectiveCId, incremental ? prior.activity : null);
  if (activity.assistantResponses === 0 && calls > 0) {
    activity.assistantResponses = calls;
  }

  let effOutSum = 0;
  let effSecSum = 0;
  const ttftVals = [];
  for (const item of contextTimeline) {
    const tMs = typeof item.ttftMs === 'number' ? item.ttftMs : null;
    const sMs = typeof item.streamMs === 'number' ? item.streamMs : null;
    const retries = item.retryCount || 0;
    if (tMs !== null && tMs >= 0 && retries === 0 && !item.isCompacted) {
      ttftVals.push(tMs);
    }
    const totalMs = (tMs || 0) + (sMs || 0);
    if (tMs !== null && totalMs >= 500 && (item.output || 0) >= 50 && retries === 0 && !item.isCompacted) {
      effOutSum += item.output;
      effSecSum += totalMs / 1000;
    }
  }
  const effTps = effSecSum > 0 ? Number((effOutSum / effSecSum).toFixed(1)) : null;
  let p50TtftMs = null;
  if (ttftVals.length > 0) {
    ttftVals.sort((a, b) => a - b);
    p50TtftMs = ttftVals[Math.floor(ttftVals.length / 2)];
  }

  return {
    calls,
    modelName,
    effTps,
    p50TtftMs,
    // Incremental-analysis state: carried into the next refresh so only new turns are read.
    lastIdx,
    lastKeptIdx,
    lastTurnStepIdx,
    prevContext,
    firstContext,
    totalRows,
    peakContextSeen,
    minContextSeen,
    totalInput,
    totalCached,
    totalNonCached,
    totalOutput,
    totalThinking,
    totalResponse,
    grandTotal,
    currentContext,
    peakContext,
    minContext,
    contextTokens,
    contextLimit,
    hasSeenCeiling,
    contextBreakdown,
    isCompacted,
    compactionsCount,
    compactedAmount,
    cacheHits,
    cacheMisses,
    avgContext,
    avgOutput,
    avgThinking,
    avgCached,
    peakOutput,
    peakThinking,
    lastTurn,
    cacheHitRate: calls > 0 ? ((cacheHits / calls) * 100).toFixed(1) : '0.0',
    cacheVolumeRate: totalInput > 0 ? ((totalCached / totalInput) * 100).toFixed(1) : '0.0',
    thinkingRate: totalOutput > 0 ? ((totalThinking / totalOutput) * 100).toFixed(1) : '0.0',
    activity,
    contextTimeline
  };
}

function getDirSize(dir) {
  let size = 0;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        size += getDirSize(full);
      } else {
        try { size += fs.statSync(full).size; } catch { }
      }
    }
  } catch { }
  return size;
}

function findRootForConversation(id) {
  const roots = getInstallationRoots('all');
  for (const r of roots) {
    if (fs.existsSync(path.join(r.convDir, `${id}.db`))) {
      return r;
    }
  }
  return roots[0];
}

function getConversationStorageSize(id, customDir) {
  const root = customDir ? { antigravityDir: customDir, convDir: path.join(customDir, 'conversations') } : findRootForConversation(id);
  const antigravityDir = root.antigravityDir;
  const convDir = root.convDir;
  let total = 0;
  const dbPath = path.join(convDir, `${id}.db`);
  const walPath = path.join(convDir, `${id}.db-wal`);
  const shmPath = path.join(convDir, `${id}.db-shm`);
  const brainPath = path.join(antigravityDir, 'brain', id);
  const annPath = path.join(antigravityDir, 'annotations', `${id}.pbtxt`);
  const browserPath = path.join(antigravityDir, 'browser_recordings', id);
  const impPath = path.join(antigravityDir, 'implicit', `${id}.pb`);

  for (const p of [dbPath, walPath, shmPath, annPath, impPath]) {
    try { total += fs.statSync(p).size; } catch { }
  }
  total += getDirSize(brainPath);
  total += getDirSize(browserPath);
  return total;
}

function validateConversationId(conversationId) {
  if (!conversationId || typeof conversationId !== 'string') return null;
  const trimmed = conversationId.trim();
  return UUID_RE.test(trimmed) ? trimmed : null;
}

// Every on-disk layer a conversation owns. Mirrors the layout documented in AGENTS.md.
function collectConversationTargets(id, customDir) {
  const root = customDir ? { antigravityDir: customDir, convDir: path.join(customDir, 'conversations') } : findRootForConversation(id);
  const antigravityDir = root.antigravityDir;
  const convDir = root.convDir;
  const candidates = [
    { path: path.join(convDir, `${id}.db`), kind: 'file' },
    { path: path.join(convDir, `${id}.db-wal`), kind: 'file' },
    { path: path.join(convDir, `${id}.db-shm`), kind: 'file' },
    { path: path.join(antigravityDir, 'brain', id), kind: 'dir' },
    { path: path.join(antigravityDir, 'annotations', `${id}.pbtxt`), kind: 'file' },
    { path: path.join(antigravityDir, 'browser_recordings', id), kind: 'dir' },
    { path: path.join(antigravityDir, 'implicit', `${id}.pb`), kind: 'file' }
  ];
  const targets = [];
  for (const c of candidates) {
    if (!fs.existsSync(c.path)) continue;
    let bytes = 0;
    try {
      bytes = c.kind === 'dir' ? getDirSize(c.path) : fs.statSync(c.path).size;
    } catch { /* size unknown; still delete */ }
    targets.push({ ...c, bytes });
  }
  return targets;
}

// Moves the given paths to the OS Trash / Recycle Bin cleanly across Windows, macOS, and Linux.
// Returns [{ path, reason }] for anything that could not be processed; deleteConversation
// treats post-delete fs.existsSync() as the authoritative truth.
function recyclePaths(items) {
  if (items.length === 0) return [];
  if (process.platform === 'win32') {
    const script = [
      'Add-Type -AssemblyName Microsoft.VisualBasic',
      '$items = $env:AG_RECYCLE_ITEMS | ConvertFrom-Json',
      '$failed = @()',
      'foreach ($it in $items) {',
      '  try {',
      "    if ($it.kind -eq 'dir') {",
      '      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($it.path, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)',
      '    } else {',
      '      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($it.path, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)',
      '    }',
      '  } catch { $failed += [pscustomobject]@{ path = $it.path; reason = $_.Exception.Message } }',
      '}',
      'ConvertTo-Json -InputObject @($failed) -Compress'
    ].join('\n');

    let out = '';
    try {
      out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        env: { ...process.env, AG_RECYCLE_ITEMS: JSON.stringify(items) },
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true
      }).toString().trim();
    } catch (err) {
      return items.map(it => ({ path: it.path, reason: `Recycle Bin call failed: ${err.message}` }));
    }

    if (!out) return [];
    try {
      const parsed = JSON.parse(out);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      return list
        .filter(f => f && f.path)
        .map(f => ({ path: f.path, reason: String(f.reason || 'unknown error') }));
    } catch {
      return [];
    }
  }

  const paths = items.map(it => it.path);
  if (process.platform === 'darwin') {
    try {
      execFileSync('osascript', [
        '-e',
        'on run argv\nrepeat with p in argv\ntell application "Finder" to delete POSIX file p\nend repeat\nend run',
        ...paths
      ], { stdio: 'ignore', windowsHide: true });
      return [];
    } catch {
      const trashDir = path.join(os.homedir(), '.Trash');
      const failures = [];
      for (const it of items) {
        try {
          fs.mkdirSync(trashDir, { recursive: true });
          const dest = path.join(trashDir, `${Date.now()}-${path.basename(it.path)}`);
          fs.renameSync(it.path, dest);
        } catch (err) {
          failures.push({ path: it.path, reason: `macOS Trash move failed: ${err.message}` });
        }
      }
      return failures;
    }
  }

  // Linux / POSIX: prefer gio trash, fallback to trash-put
  for (const [bin, args] of [['gio', ['trash', ...paths]], ['trash-put', paths]]) {
    try {
      execFileSync(bin, args, { stdio: 'ignore', windowsHide: true });
      return [];
    } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      return items.map(it => ({ path: it.path, reason: `${bin} failed: ${err.message}` }));
    }
  }
  return items.map(it => ({
    path: it.path,
    reason: 'No trash CLI available (install gio or trash-cli, or disable deleteToRecycleBin).'
  }));
}

/**
 * Deletes a conversation across all of its storage layers.
 *
 * Honest by construction: nothing is reported as freed unless the path is verified gone, and
 * the row in conversation_summaries.db is only removed when *every* file was deleted (a locked
 * DB otherwise leaves an orphaned "ghost" catalog entry behind).
 *
 * @param {string} conversationId  UUID of the conversation.
 * @param {{recycleBin?: boolean, rootDir?: string}} [options]  Defaults to the Recycle Bin for recoverability.
 */
async function deleteConversation(conversationId, options = {}) {
  const safeId = validateConversationId(conversationId);
  if (!safeId) {
    throw new Error('Invalid conversation ID: expected a UUID');
  }

  const { tier, sqliteBin } = resolveEngineTier();
  if (tier === 'jsonl-fallback' || tier === 'none') {
    throw new Error('Cannot delete conversation without SQLite support (node:sqlite or sqlite3) because the catalog database cannot be purged safely.');
  }

  const useRecycleBin = options.recycleBin !== false;
  const root = options.rootDir
    ? { antigravityDir: options.rootDir, convDir: path.join(options.rootDir, 'conversations'), summariesDb: path.join(options.rootDir, 'conversation_summaries.db') }
    : findRootForConversation(safeId);
  const targets = collectConversationTargets(safeId, root.antigravityDir);
  const deletedItems = [];
  const failures = [];
  let freedBytes = 0;
  let summaryRowDeleted = false;

  // 1. Remove the files (Recycle Bin by default, permanent when explicitly requested).
  //    PowerShell's own error messages are kept only as explanations; the truth about what
  //    happened comes from the existence check in step 2.
  const recycleReasons = new Map();
  if (targets.length > 0) {
    if (useRecycleBin) {
      for (const r of recyclePaths(targets)) recycleReasons.set(r.path, r.reason);
    } else {
      for (const t of targets) {
        try {
          if (t.kind === 'dir') fs.rmSync(t.path, { recursive: true, force: true });
          else fs.unlinkSync(t.path);
        } catch (err) {
          recycleReasons.set(t.path, `${err.code || 'ERROR'}: ${err.message}`);
        }
      }
    }
  }

  // 2. Verify: only count what is actually gone.
  for (const t of targets) {
    if (fs.existsSync(t.path)) {
      failures.push({ path: t.path, reason: recycleReasons.get(t.path) || 'Still present after deletion (file is locked?)' });
    } else {
      deletedItems.push(t.path);
      freedBytes += t.bytes;
    }
  }

  const dbTarget = targets.find(t => t.path === path.join(root.convDir, `${safeId}.db`));
  const databaseRemoved = Boolean(dbTarget) && !fs.existsSync(dbTarget.path);

  // 3. Only touch the catalog when the whole conversation was removed.
  const summariesDb = root.summariesDb || path.join(root.antigravityDir, 'conversation_summaries.db');
  if (failures.length === 0 && fs.existsSync(summariesDb)) {
    try {
      let removed = 0;
      let usedNodeSqlite = false;
      if (tier === 'node-sqlite' && NodeDatabaseSync) {
        let db = null;
        try {
          db = new NodeDatabaseSync(summariesDb);
          db.exec('PRAGMA busy_timeout = 1000;');
          const info = db.prepare('DELETE FROM conversation_summaries WHERE conversation_id = ?;').run(safeId);
          removed = Number(info && info.changes) || 0;
          usedNodeSqlite = true;
        } catch (err) {
          if (!sqliteBin) throw err;
        } finally {
          if (db) {
            try { db.close(); } catch { }
          }
        }
      }
      if (!usedNodeSqlite && sqliteBin) {
        const out = await execSqliteAsync(
          sqliteBin,
          [summariesDb, `DELETE FROM conversation_summaries WHERE conversation_id = '${safeId}'; SELECT changes();`],
          { maxBuffer: 1024 * 1024, timeout: 10000 }
        );
        removed = parseInt(out.split('\n').map(l => l.trim()).filter(Boolean).pop(), 10) || 0;
      }
      if (removed > 0) {
        deletedItems.push(`conversation_summaries entry: ${safeId}`);
        summaryRowDeleted = true;
      }
    } catch (err) {
      failures.push({ path: `${summariesDb} (row ${safeId})`, reason: `Could not remove catalog row: ${err.message}` });
    }
  }

  analysisCache.delete(safeId);
  cacheIsDirty = true;

  const deletedFileCount = deletedItems.filter((item) => !String(item).startsWith('conversation_summaries entry:')).length;

  return {
    success: failures.length === 0,
    conversationId: safeId,
    deletedItems,
    failures,
    freedBytes,
    recycled: useRecycleBin && failures.length === 0 && deletedFileCount > 0,
    summaryRowDeleted,
    databaseRemoved
  };
}

// The decimated timeline is deterministic per conversation, but the newest turn is not
// guaranteed to be one of the sampled points — add it for display without touching the cached
// array (the cache keeps the canonical sample that the next incremental pass builds on).
function withLatestTimeline(stats) {
  const timeline = stats.contextTimeline;
  const last = stats.lastTurn;
  if (!last) return stats;
  if (timeline.length > 0 && timeline[timeline.length - 1].turn === last.turn) return stats;
  const latest = {
    idx: stats.lastIdx,
    turn: last.turn,
    modelName: last.modelName || stats.modelName,
    tsMs: last.tsMs || null,
    input: last.context != null ? last.context : last.totalInput,
    totalInput: last.totalInput,
    cached: last.cached,
    fresh: last.fresh,
    output: last.output,
    thinking: last.thinking,
    isCompacted: last.isCompacted,
    compactedAmount: last.compactedAmount
  };
  return { ...stats, contextTimeline: timeline.concat([latest]) };
}

function toLocalDateKey(tsMs) {
  const d = new Date(typeof tsMs === 'number' && tsMs > 0 ? tsMs : Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getModelPricingRates(modelName, contextTokens) {
  const m = String(modelName || '').toLowerCase();
  const over200k = (contextTokens || 0) > 200000;
  if (/opus/.test(m)) {
    return { freshPerM: 15.0, cachedPerM: 1.5, outputPerM: 75.0, writePerM: 18.75, ttlSec: 300, vendor: 'anthropic' };
  }
  if (/sonnet|claude/.test(m)) {
    return {
      freshPerM: over200k ? 6.0 : 3.0,
      cachedPerM: over200k ? 0.6 : 0.3,
      outputPerM: over200k ? 22.5 : 15.0,
      writePerM: over200k ? 7.5 : 3.75,
      ttlSec: 300,
      vendor: 'anthropic'
    };
  }
  if (/gpt|o1|o3|o4/.test(m)) {
    return { freshPerM: 2.5, cachedPerM: 1.25, outputPerM: 10.0, writePerM: 2.5, ttlSec: 0, vendor: 'openai' };
  }
  if (/flash|argon/.test(m)) {
    return { freshPerM: 0.15, cachedPerM: 0.0375, outputPerM: 0.6, writePerM: 0.15, ttlSec: 0, vendor: 'google' };
  }
  // Gemini Pro / Gemini 4 (Hydrogen, Carbon, Neon, etc.)
  return {
    freshPerM: over200k ? 2.5 : 1.25,
    cachedPerM: over200k ? 0.625 : 0.3125,
    outputPerM: over200k ? 15.0 : 10.0,
    writePerM: over200k ? 2.5 : 1.25,
    ttlSec: 0,
    vendor: 'google'
  };
}

function enrichSessionAnalytics(stats, mtimeMs) {
  if (!stats || typeof stats !== 'object') return stats;
  const tl = Array.isArray(stats.contextTimeline) ? stats.contextTimeline : [];
  const defaultDate = toLocalDateKey(mtimeMs);

  let warmCached = 0;
  let warmInput = 0;
  let estCost = 0;
  let readSavings = 0;
  let writePremium = 0;

  const dailyBuckets = {};
  const lineageMap = new Map();
  const misses = [];
  const turnTs = (x) => {
    if (!x) return null;
    if (typeof x.tsMs === 'number' && x.tsMs > 0) return x.tsMs;
    if (typeof x.ts === 'string') { const p = Date.parse(x.ts); return Number.isFinite(p) ? p : null; }
    return null;
  };

  for (let i = 0; i < tl.length; i++) {
    const t = tl[i];
    const prev = i > 0 ? tl[i - 1] : null;
    const fresh = t.fresh || 0;
    const cached = t.cached || 0;
    const output = t.output || 0;
    const input = fresh + cached;
    const ctx = t.input || input;
    const mName = t.modelName || stats.modelName || 'gemini-3.8-flash';
    const prevMName = prev ? (prev.modelName || stats.modelName || 'gemini-3.8-flash') : mName;
    const isModelSwitch = Boolean(prev && prevMName !== mName);
    const rates = getModelPricingRates(mName, ctx);

    // Cost Economics (per 1M tokens)
    const freshRate = (rates.writePerM > rates.freshPerM) ? rates.writePerM : rates.freshPerM;
    const turnCost = (fresh * freshRate + cached * rates.cachedPerM + output * rates.outputPerM) / 1e6;
    estCost += turnCost;
    readSavings += (cached * Math.max(0, rates.freshPerM - rates.cachedPerM)) / 1e6;
    if (fresh > 0 && rates.writePerM > rates.freshPerM) {
      writePremium += (fresh * (rates.writePerM - rates.freshPerM)) / 1e6;
    }

    // Daily Buckets (local calendar date of the turn; mtime fallback when ts unknown)
    const tTs = turnTs(t);
    const dayKey = tTs !== null ? toLocalDateKey(tTs) : defaultDate;
    if (!dailyBuckets[dayKey]) dailyBuckets[dayKey] = { fresh: 0, cached: 0, output: 0, calls: 0 };
    dailyBuckets[dayKey].fresh += fresh;
    dailyBuckets[dayKey].cached += cached;
    dailyBuckets[dayKey].output += output;
    dailyBuckets[dayKey].calls += 1;

    // Model Lineage aggregation
    if (!lineageMap.has(mName)) {
      lineageMap.set(mName, {
        modelName: mName,
        vendor: rates.vendor,
        ttlSec: rates.ttlSec || 0,
        calls: 0,
        totalInput: 0,
        totalCached: 0,
        totalOutput: 0,
        warmInput: 0,
        warmCached: 0,
        estCost: 0
      });
    }
    const lin = lineageMap.get(mName);
    lin.calls += 1;
    lin.totalInput += input;
    lin.totalCached += cached;
    lin.totalOutput += output;
    lin.estCost += turnCost;
    if (rates.ttlSec !== undefined) lin.ttlSec = rates.ttlSec;

    // Warm cache & forensics (exclude Turn 0 cold start, compactions, and cross-model switches)
    const isWarmTurn = i > 0 && !t.isCompacted && !isModelSwitch;
    if (isWarmTurn) {
      warmInput += input;
      warmCached += cached;
      lin.warmInput += input;
      lin.warmCached += cached;
    }

    const prevCached = prev ? (prev.cached || 0) : 0;
    const isFullMiss = i > 0 && !t.isCompacted && fresh > 2000 && (
      cached === 0 ||
      (isModelSwitch && cached < fresh) ||
      (cached < fresh && cached < prevCached)
    );
    const isPartialDip = i > 0 && !t.isCompacted && cached > 0 && prevCached > 10000 && cached < (prevCached - 10000) && fresh > 2000;
    if (isFullMiss || isPartialDip) {
      if (i > 0 && fresh > 2000) {
        const prevTs = turnTs(prev);
        const idleGapSec = (tTs !== null && prevTs !== null && tTs >= prevTs) ? Math.round((tTs - prevTs) / 1000) : null;
        // Empirical Gemini implicit cache drops sharply past ~15m (26% warm at 15-30m, 7% at 30m+);
        // 0.8 * 1200s = 16m flags clearly cold pauses as Likely TTL Expiry without over-calling 5-15m turns.
        const ttlThreshold = rates.ttlSec > 0 ? rates.ttlSec : 1200;
        const isIdleExpiry = idleGapSec !== null && idleGapSec >= ttlThreshold * 0.8;
        let reason;
        let confidence = 'n/a';
        if (isModelSwitch) {
          reason = 'Model Switch';
        } else if (isIdleExpiry) {
          reason = 'TTL / Cache Expiry';
          confidence = (idleGapSec >= ttlThreshold && rates.ttlSec > 0) ? 'expired' : 'likely';
        } else if (isPartialDip) {
          reason = 'Partial Cache Drop';
        } else if (prev && ctx > (prev.input || 0) + 8000) {
          reason = 'Context / Tool Injection';
        } else if (idleGapSec === null) {
          reason = 'TTL / Cache Expiry';
          confidence = 'unknown';
        } else if (cached === 0 && prevCached === 0) {
          reason = 'Still Cold';
        } else {
          reason = 'Upstream / Unknown';
          confidence = 'unknown';
        }
        const prevIn = prev ? (prev.fresh || 0) + (prev.cached || 0) : 0;
        const hitRateDrop = (prev && prevIn > 0 && input > 0) ? Number((((prev.cached || 0) / prevIn) * 100 - (cached / input) * 100).toFixed(1)) : null;
        const wastedCost = (fresh * Math.max(0, freshRate - rates.cachedPerM)) / 1e6;
        misses.push({ turn: t.turn || (i + 1), wastedTokens: fresh, wastedCost: Number(wastedCost.toFixed(4)), reason, tsMs: tTs, idleGapSec, ttlSec: rates.ttlSec || 0, confidence, hitRateDrop });
      }
    }
  }

  // Fallback if timeline was empty (e.g. stripped or 0-turn)
  if (tl.length === 0 && (stats.totalInput > 0 || stats.totalOutput > 0)) {
    const mName = stats.modelName || 'gemini-3.8-flash';
    const rates = getModelPricingRates(mName, stats.currentContext);
    const fresh = stats.totalNonCached || 0;
    const cached = stats.totalCached || 0;
    const output = stats.totalOutput || 0;
    const freshRate = (rates.writePerM > rates.freshPerM) ? rates.writePerM : rates.freshPerM;
    estCost = (fresh * freshRate + cached * rates.cachedPerM + output * rates.outputPerM) / 1e6;
    readSavings = (cached * Math.max(0, rates.freshPerM - rates.cachedPerM)) / 1e6;
    if (fresh > 0 && rates.writePerM > rates.freshPerM) {
      writePremium = (fresh * (rates.writePerM - rates.freshPerM)) / 1e6;
    }
    dailyBuckets[defaultDate] = { fresh, cached, output, calls: stats.calls || 0 };
    lineageMap.set(mName, {
      modelName: mName,
      vendor: rates.vendor,
      ttlSec: rates.ttlSec || 0,
      calls: stats.calls || 0,
      totalInput: stats.totalInput || 0,
      totalCached: cached,
      totalOutput: output,
      warmInput: stats.totalInput || 0,
      warmCached: cached,
      estCost
    });
  }

  // Last-turn cache % and trend vs previous turn
  let lastTurnCachePct = null;
  let lastTurnTrend = 'flat';
  if (tl.length > 0) {
    const last = tl[tl.length - 1];
    const lastIn = (last.fresh || 0) + (last.cached || 0);
    lastTurnCachePct = lastIn > 0 ? Number(((last.cached / lastIn) * 100).toFixed(1)) : 0;
    if (tl.length === 1) {
      lastTurnTrend = 'warming';
    } else {
      const prev = tl[tl.length - 2];
      const prevIn = (prev.fresh || 0) + (prev.cached || 0);
      const prevPct = prevIn > 0 ? (prev.cached / prevIn) * 100 : 0;
      const diff = lastTurnCachePct - prevPct;
      const lastMName = last.modelName || stats.modelName || 'gemini-3.8-flash';
      const prevMName = prev.modelName || stats.modelName || 'gemini-3.8-flash';
      if (last.isCompacted) lastTurnTrend = 'compacted';
      else if (lastMName !== prevMName) lastTurnTrend = 'switch';
      else if (diff >= 1.5) lastTurnTrend = 'up';
      else if (diff <= -1.5) lastTurnTrend = 'down';
      else lastTurnTrend = 'flat';
    }
  }

  misses.sort((a, b) => b.wastedTokens - a.wastedTokens);

  const modelLineages = Array.from(lineageMap.values()).map((l) => ({
    modelName: l.modelName,
    vendor: l.vendor,
    ttlSec: l.ttlSec || 0,
    calls: l.calls,
    totalInput: l.totalInput,
    totalCached: l.totalCached,
    totalOutput: l.totalOutput,
    estCost: Number((l.estCost || 0).toFixed(4)),
    warmCacheRate: l.warmInput > 0 ? ((l.warmCached / l.warmInput) * 100).toFixed(1) : (l.totalInput > 0 ? ((l.totalCached / l.totalInput) * 100).toFixed(1) : '0.0')
  }));

  // Steady-state Recent Active Window: evaluate turns after the latest compaction (capped at last 15 turns)
  // so Warm Cache diverges meaningfully from Lifetime Cache on long or multi-phase sessions.
  let lastCompactIdx = 0;
  for (let i = tl.length - 1; i >= 1; i--) {
    if (tl[i] && tl[i].isCompacted) {
      lastCompactIdx = i;
      break;
    }
  }
  const activeSlice = tl.slice(lastCompactIdx).slice(-15);
  let recentWarmIn = 0;
  let recentWarmCached = 0;
  let recentAnyIn = 0;
  let recentAnyCached = 0;
  for (let i = 0; i < activeSlice.length; i++) {
    const t = activeSlice[i];
    const absIdx = Math.max(0, tl.length - activeSlice.length + i);
    const prev = absIdx > 0 ? tl[absIdx - 1] : null;
    const mName = t.modelName || stats.modelName || 'gemini-3.8-flash';
    const prevMName = prev ? (prev.modelName || stats.modelName || 'gemini-3.8-flash') : mName;
    const isSwitch = Boolean(prev && prevMName !== mName);
    const tIn = (t.fresh || 0) + (t.cached || 0);
    const tCached = t.cached || 0;
    recentAnyIn += tIn;
    recentAnyCached += tCached;
    if (absIdx > 0 && !t.isCompacted && !isSwitch) {
      recentWarmIn += tIn;
      recentWarmCached += tCached;
    }
  }
  const effWarmIn = recentWarmIn > 0 ? recentWarmIn : recentAnyIn;
  const effWarmCached = recentWarmIn > 0 ? recentWarmCached : recentAnyCached;

  const netCacheSaved = Math.max(0, readSavings - writePremium);
  const warmCacheRate = effWarmIn > 0 ? ((effWarmCached / effWarmIn) * 100).toFixed(1) : (stats.cacheVolumeRate || '0.0');

  // Session totals over ALL misses (the capped row list below is only for display).
  const cacheMissTotals = { count: misses.length, wastedTokens: 0, wastedCost: 0, byReason: {} };
  for (const m of misses) {
    cacheMissTotals.wastedTokens += m.wastedTokens || 0;
    cacheMissTotals.wastedCost += m.wastedCost || 0;
    const r = m.reason || 'Other';
    if (!cacheMissTotals.byReason[r]) cacheMissTotals.byReason[r] = { tokens: 0, count: 0 };
    cacheMissTotals.byReason[r].tokens += m.wastedTokens || 0;
    cacheMissTotals.byReason[r].count += 1;
  }
  cacheMissTotals.wastedCost = Number(cacheMissTotals.wastedCost.toFixed(4));

  // Post-compaction summary (breaks strictly after the last compaction turn).
  let lastCompactTurn = null;
  for (let i = tl.length - 1; i >= 0; i--) {
    if (tl[i] && tl[i].isCompacted) { lastCompactTurn = tl[i].turn || (i + 1); break; }
  }
  const postMisses = lastCompactTurn === null ? misses : misses.filter(m => (m.turn || 0) > lastCompactTurn);
  const postByReason = {};
  let postWastedCost = 0;
  let postWastedTokens = 0;
  for (const m of postMisses) {
    postWastedCost += m.wastedCost || 0;
    postWastedTokens += m.wastedTokens || 0;
    postByReason[m.reason || 'Other'] = (postByReason[m.reason || 'Other'] || 0) + (m.wastedTokens || 0);
  }
  const postCompactionMisses = {
    count: postMisses.length,
    wastedTokens: postWastedTokens,
    wastedCost: Number(postWastedCost.toFixed(4)),
    topReason: Object.entries(postByReason).sort((a, b) => b[1] - a[1])[0]?.[0] || null,
    sinceTurn: lastCompactTurn
  };

  // Empirical cache-survival bins: hit% vs idle gap between consecutive turns.
  // Compactions and model switches are excluded (counted honestly in `excluded`).
  const binLabels = ['0-1m', '1-2m', '2-3m', '3-5m', '5-10m', '10-15m', '15-30m', '30m+'];
  const binEdges = [60, 120, 180, 300, 600, 900, 1800];
  const sBins = binLabels.map(label => ({ label, hits: 0, total: 0, hitPct: null }));
  let sExcluded = 0;
  for (let i = 1; i < tl.length; i++) {
    const cur = tl[i];
    const prev = tl[i - 1];
    const cTs = turnTs(cur);
    const pTs = turnTs(prev);
    if (cTs === null || pTs === null) continue;
    const cm = cur.modelName || stats.modelName || '';
    const pm = prev.modelName || stats.modelName || '';
    if (cur.isCompacted || cm !== pm) { sExcluded++; continue; }
    const gap = (cTs - pTs) / 1000;
    if (gap < 0) continue;
    let bi = binEdges.findIndex(e => gap < e);
    if (bi === -1) bi = binLabels.length - 1;
    const inp = (cur.fresh || 0) + (cur.cached || 0);
    const prevCached = prev.cached || 0;
    const curCached = cur.cached || 0;
    const hit = inp > 0 && ((curCached / inp) >= 0.5 || (prevCached > 0 && curCached >= prevCached * 0.9));
    sBins[bi].total++;
    if (hit) sBins[bi].hits++;
  }
  for (const b of sBins) b.hitPct = b.total > 0 ? Math.round((b.hits / b.total) * 100) : null;
  const lastTl = tl.length ? tl[tl.length - 1] : null;
  const lastTs = turnTs(lastTl);
  const lastIn = lastTl ? (lastTl.fresh || 0) + (lastTl.cached || 0) : 0;
  const cacheSurvivalCurve = (lastTs !== null || sBins.some(b => b.total > 0)) ? {
    bins: sBins,
    calls: sBins.reduce((a, b) => a + b.total, 0),
    excluded: sExcluded,
    lastTurnTsMs: lastTs,
    nowGapSec: lastTs !== null ? Math.max(0, Math.round((Date.now() - lastTs) / 1000)) : null,
    nowWarmPct: lastIn > 0 ? Math.round(((lastTl.cached || 0) / lastIn) * 100) : null
  } : null;

  // Keep the union of the 12 largest and 16 most recent breaks (deduped by turn)
  // so both the UI's "Recent" and "Largest" views are accurate on long chats.
  const recentMisses = misses.slice().sort((a, b) => (b.turn || 0) - (a.turn || 0)).slice(0, 16);
  const largestMisses = misses.slice().sort((a, b) => (b.wastedTokens || 0) - (a.wastedTokens || 0)).slice(0, 12);
  const missSeen = new Set();
  const keptMisses = [];
  for (const m of largestMisses.concat(recentMisses)) {
    if (!missSeen.has(m.turn)) {
      missSeen.add(m.turn);
      keptMisses.push(m);
    }
  }
  keptMisses.sort((a, b) => (b.wastedTokens || 0) - (a.wastedTokens || 0));

  return {
    ...stats,
    warmCacheRate,
    recentWindowTurns: activeSlice.length,
    lifetimeCacheRate: stats.cacheVolumeRate || '0.0',
    lastTurnCachePct,
    lastTurnTrend,
    estCost: Number(estCost.toFixed(4)),
    readSavings: Number(readSavings.toFixed(4)),
    writePremium: Number(writePremium.toFixed(4)),
    netCacheSaved: Number(netCacheSaved.toFixed(4)),
    dailyBuckets,
    modelLineages,
    cacheMissTotals,
    postCompactionMisses,
    cacheSurvivalCurve,
    cacheMissForensics: keptMisses
  };
}

// Picks the conversation the footer should describe.
// 1. Running editor/IDE chat always takes top priority
// 2. Running CLI agent comes second
// 3. Most recent idle editor/IDE chat
// 4. Any other non-subagent, then fallback to first
function selectActiveConversation(conversations) {
  if (!conversations || conversations.length === 0) return null;
  const runningHost = conversations.find(c => !c.isSubagent && c.isRunning && c.source !== 'cli');
  if (runningHost) return runningHost;
  const running = conversations.find(c => !c.isSubagent && c.isRunning);
  if (running) return running;

  const hostChat = conversations.find(c => !c.isSubagent && c.source !== 'cli');
  const cliChat = conversations.find(c => !c.isSubagent && c.source === 'cli');

  if (hostChat && cliChat) {
    const hostMtime = typeof hostChat.mtimeMs === 'number' ? hostChat.mtimeMs : 0;
    const cliMtime = typeof cliChat.mtimeMs === 'number' ? cliChat.mtimeMs : 0;
    // If CLI was modified strictly after host editor activity, surface the latest CLI activity
    if (cliMtime > hostMtime) {
      return cliChat;
    }
    return hostChat;
  }
  if (hostChat) return hostChat;
  if (cliChat) return cliChat;

  const anyNonSubagent = conversations.find(c => !c.isSubagent);
  if (anyNonSubagent) return anyNonSubagent;
  return conversations[0];
}

// WAL sidecar signature, ignoring 0-byte WAL files and -shm files so idle DBs never bust cache.
function walSignatureOf(dbPath) {
  const walPath = `${dbPath}-wal`;
  try {
    const st = fs.statSync(walPath);
    if (!st || st.size === 0) return '';
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return '';
  }
}

// Tier 3 zero-binary fallback: incremental byte-offset tail read on transcript.jsonl.
function analyzeTranscriptJsonl(transcriptPath, prior, antigravityDir, cId) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return null;
  let stat;
  try {
    stat = fs.statSync(transcriptPath);
  } catch {
    return null;
  }

  const incremental = Boolean(prior && typeof prior.lastLineOffset === 'number' && stat.size >= prior.lastLineOffset);
  const startOffset = incremental ? prior.lastLineOffset : 0;
  if (incremental && stat.size === startOffset) return prior;

  let chunkStr = '';
  let fd = -1;
  try {
    const bytesToRead = stat.size - startOffset;
    if (bytesToRead <= 0) return prior || null;
    const buf = Buffer.allocUnsafe(bytesToRead);
    fd = fs.openSync(transcriptPath, 'r');
    const actualRead = fs.readSync(fd, buf, 0, bytesToRead, startOffset);
    chunkStr = buf.subarray(0, actualRead).toString('utf8');
  } catch {
    return prior || null;
  } finally {
    if (fd !== -1) {
      try { fs.closeSync(fd); } catch { }
    }
  }

  const lastNewline = chunkStr.lastIndexOf('\n');
  if (lastNewline === -1) {
    return prior || null;
  }
  const completeText = chunkStr.slice(0, lastNewline + 1);
  const nextOffset = startOffset + Buffer.byteLength(completeText, 'utf8');

  let calls = incremental ? prior.calls : 0;
  let modelName = (incremental && prior.modelName) || 'gemini-3.8-flash';
  let totalNonCached = incremental ? prior.totalNonCached : 0;
  let totalCached = incremental ? prior.totalCached : 0;
  let totalOutput = incremental ? prior.totalOutput : 0;
  let totalThinking = incremental ? prior.totalThinking : 0;
  let cacheHits = incremental ? prior.cacheHits : 0;
  let cacheMisses = incremental ? prior.cacheMisses : 0;
  let peakOutput = incremental ? prior.peakOutput : 0;
  let peakThinking = incremental ? prior.peakThinking : 0;
  let peakContextSeen = incremental ? (prior.peakContextSeen || 0) : 0;
  let minContextSeen = incremental && typeof prior.minContextSeen === 'number' ? prior.minContextSeen : null;
  let firstContext = incremental ? prior.firstContext : null;
  let contextTokens = incremental && typeof prior.contextTokens === 'number' ? prior.contextTokens : null;
  let contextLimit = incremental && typeof prior.contextLimit === 'number' ? prior.contextLimit : 256000;
  let lastTurn = incremental ? prior.lastTurn : null;
  const contextTimeline = incremental ? prior.contextTimeline.slice() : [];

  const prevAct = (incremental && prior.activity) || {};
  const readSet = new Set(Array.isArray(prevAct.filesRead) ? prevAct.filesRead : []);
  const modSet = new Set(Array.isArray(prevAct.filesModified) ? prevAct.filesModified : []);
  let userPrompts = prevAct.userPrompts || 0;
  let assistantResponses = prevAct.assistantResponses || 0;
  let executedCommands = prevAct.executedCommands || 0;
  let subagentsInvoked = prevAct.subagentsInvoked || 0;
  let webRequests = prevAct.webRequests || 0;
  let analyzedImages = prevAct.analyzedImages || 0;
  let totalToolCalls = prevAct.totalToolCalls || 0;

  for (const line of completeText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Skip noisy GENERIC events before JSON.parse for throughput
    if (trimmed.includes('"type":"GENERIC"') || trimmed.includes('"type": "GENERIC"')) continue;
    let entry;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    if (entry.type === 'USER_INPUT' || entry.role === 'user') userPrompts++;
    if (entry.model || entry.modelName) modelName = entry.model || entry.modelName;

    const usage = entry.usage || entry.tokenUsage || entry.genMetadata?.usage || null;
    const tsRaw = entry.created_at || entry.createdAt || null;
    const parsedEntryTs = tsRaw ? Date.parse(tsRaw) : NaN;
    const entryTsMs = Number.isFinite(parsedEntryTs) ? parsedEntryTs : null;
    if (usage && typeof usage === 'object') {
      const fresh = Number(usage.inputTokens ?? usage.input_tokens ?? usage.nonCachedInputTokens ?? 0) || 0;
      const cached = Number(usage.cacheReadInputTokens ?? usage.cache_read_input_tokens ?? usage.cachedTokens ?? usage.cached ?? 0) || 0;
      const output = Number(usage.outputTokens ?? usage.output_tokens ?? 0) || 0;
      const thinking = Number(usage.thinkingTokens ?? usage.thinking_tokens ?? 0) || 0;
      const totalInput = fresh + cached;
      if (totalInput > 0 || output > 0) {
        calls++;
        assistantResponses++;
        totalNonCached += fresh;
        totalCached += cached;
        totalOutput += output;
        totalThinking += thinking;
        if (cached > 0) cacheHits++;
        else cacheMisses++;
        if (output > peakOutput) peakOutput = output;
        if (thinking > peakThinking) peakThinking = thinking;
        contextTokens = totalInput;
        if (firstContext === null) firstContext = totalInput;
        if (totalInput > peakContextSeen) peakContextSeen = totalInput;
        if (minContextSeen === null || totalInput < minContextSeen) minContextSeen = totalInput;
        lastTurn = {
          turn: calls,
          modelName,
          tsMs: entryTsMs,
          totalInput,
          context: totalInput,
          cached,
          fresh,
          output,
          thinking,
          response: Math.max(0, output - thinking),
          ttftMs: null,
          streamMs: null,
          retryCount: 0,
          isCompacted: false,
          compactedAmount: 0
        };
        contextTimeline.push({
          idx: calls - 1,
          turn: calls,
          modelName,
          tsMs: entryTsMs,
          input: totalInput,
          totalInput,
          cached,
          fresh,
          output,
          thinking,
          ttftMs: null,
          streamMs: null,
          retryCount: 0,
          isCompacted: false,
          compactedAmount: 0
        });
      }
    }
  }

  if (calls === 0) return null;
  const totalInput = totalNonCached + totalCached;
  const grandTotal = totalInput + totalOutput;
  const currentContext = contextTokens !== null ? contextTokens : 0;
  return {
    calls,
    modelName,
    lastLineOffset: nextOffset,
    lastIdx: calls - 1,
    lastKeptIdx: calls - 1,
    prevContext: currentContext,
    firstContext,
    totalRows: calls,
    peakContextSeen,
    minContextSeen,
    totalInput,
    totalCached,
    totalNonCached,
    totalOutput,
    totalThinking,
    totalResponse: Math.max(0, totalOutput - totalThinking),
    grandTotal,
    currentContext,
    peakContext: peakContextSeen,
    minContext: minContextSeen === null ? 0 : minContextSeen,
    contextTokens,
    contextLimit,
    hasSeenCeiling: false,
    isCompacted: false,
    compactionsCount: 0,
    compactedAmount: 0,
    cacheHits,
    cacheMisses,
    avgContext: Math.round(totalInput / calls),
    avgOutput: Math.round(totalOutput / calls),
    avgThinking: Math.round(totalThinking / calls),
    avgCached: Math.round(totalCached / calls),
    peakOutput,
    peakThinking,
    effTps: null,
    p50TtftMs: null,
    lastTurn,
    cacheHitRate: ((cacheHits / calls) * 100).toFixed(1),
    cacheVolumeRate: totalInput > 0 ? ((totalCached / totalInput) * 100).toFixed(1) : '0.0',
    thinkingRate: totalOutput > 0 ? ((totalThinking / totalOutput) * 100).toFixed(1) : '0.0',
    activity: {
      activityVersion: 2,
      lastStepIdx: -1,
      userPrompts,
      assistantResponses,
      executedCommands,
      filesReadCount: readSet.size,
      filesRead: Array.from(readSet),
      filesModifiedCount: modSet.size,
      filesModified: Array.from(modSet),
      subagentsInvoked,
      webRequests,
      analyzedImages,
      totalToolCalls
    },
    contextTimeline
  };
}

async function readAllTelemetry(options = {}) {
  const force = Boolean(options && options.force);
  const budgetMs = Number(options && options.budgetMs) || 0;
  const scanStart = Date.now();
  if (force) {
    summariesCaches.clear();
  }
  let dataSource = (options && options.dataSource) || currentDataSource;
  if (dataSource === 'extension') dataSource = 'auto';
  if (dataSource === 'both') dataSource = 'all';
  const hostEditor = options && options.hostEditor;
  const roots = getInstallationRoots(dataSource, hostEditor, options && options.antigravityRoot);
  const { tier: engineTier, sqliteBin } = resolveEngineTier();

  // In auto mode, include cliRoot if it exists and is not already part of roots
  const isAuto = dataSource === 'auto';
  if (isAuto) {
    const userHome = os.homedir();
    const cliDir = path.join(userHome, '.gemini', 'antigravity-cli');
    if (fs.existsSync(cliDir) && !roots.some(r => r.id === 'cli')) {
      roots.push({
        id: 'cli',
        name: 'Antigravity CLI',
        antigravityDir: cliDir,
        convDir: path.join(cliDir, 'conversations'),
        summariesDb: path.join(cliDir, 'conversation_summaries.db'),
      });
    }
  }

  let overallCatalogAvailable = false;
  const catalogsByRoot = new Map();
  const catalogAvailableByRoot = new Map();

  if (engineTier !== 'jsonl-fallback' && engineTier !== 'none') {
    for (const root of roots) {
      let rootCatalog = {};
      let rootAvailable = false;
      if (root.summariesDb && fs.existsSync(root.summariesDb)) {
        const summaries = await getConversationSummaries(root.summariesDb, sqliteBin);
        if (summaries !== null) {
          rootAvailable = true;
          overallCatalogAvailable = true;
          Object.assign(rootCatalog, summaries);
        }
      }
      catalogsByRoot.set(root.id, rootCatalog);
      catalogAvailableByRoot.set(root.id, rootAvailable);
    }
  }

  const catalogAvailable = overallCatalogAvailable;
  const now = Date.now();
  const fileEntries = [];

  for (const root of roots) {
    if (engineTier === 'jsonl-fallback') {
      const brainDir = path.join(root.antigravityDir, 'brain');
      if (fs.existsSync(brainDir)) {
        let dirs = [];
        try { dirs = fs.readdirSync(brainDir, { withFileTypes: true }).filter(d => d.isDirectory()); } catch { }
        for (const d of dirs) {
          const tPath = path.join(brainDir, d.name, '.system_generated', 'logs', 'transcript.jsonl');
          try {
            const stat = fs.statSync(tPath);
            if (stat.size === 0) continue;
            fileEntries.push({ f: `${d.name}.jsonl`, fullPath: tPath, cId: d.name, stat, mtimeMs: stat.mtimeMs, walSignature: '', root, isJsonl: true });
          } catch { }
        }
      }
      continue;
    }

    if (!fs.existsSync(root.convDir)) continue;
    let dbFiles = [];
    try {
      dbFiles = fs.readdirSync(root.convDir).filter(f => f.endsWith('.db'));
    } catch {
      continue;
    }
    for (const f of dbFiles) {
      const fullPath = path.join(root.convDir, f);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.size === 0) continue;
        let mtimeMs = stat.mtimeMs;
        const walSignature = walSignatureOf(fullPath);
        if (walSignature) {
          const walMtime = Number(walSignature.split(':')[0]) || 0;
          if (walMtime > mtimeMs) mtimeMs = walMtime;
        }
        fileEntries.push({ f, fullPath, cId: f.replace(/\.db$/, ''), stat, mtimeMs, walSignature, root, isJsonl: false });
      } catch { }
    }
  }

  if (fileEntries.length === 0) {
    const quota = await resolveQuotaData();
    return { conversations: [], active: null, catalogAvailable, engineTier, partialScan: false, quota };
  }

  // Deduplicate conversations present in multiple roots: prefer newer mtime
  const byId = new Map();
  for (const entry of fileEntries) {
    const existing = byId.get(entry.cId);
    if (!existing || entry.mtimeMs > existing.mtimeMs) {
      byId.set(entry.cId, entry);
    }
  }

  const dedupedEntries = Array.from(byId.values());
  dedupedEntries.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const convStatsList = [];
  const seen = new Set();
  let uncachedScanned = 0;
  let partialScan = false;

  for (let i = 0; i < dedupedEntries.length; i++) {
    const { fullPath, cId, stat, mtimeMs, walSignature, root, isJsonl } = dedupedEntries[i];
    const entry = analysisCache.get(cId);
    const changed = !entry
      || entry.mtimeMs !== stat.mtimeMs
      || entry.size !== stat.size
      || entry.walSignature !== walSignature;

    if (!entry && budgetMs > 0 && uncachedScanned > 0 && (Date.now() - scanStart) >= budgetMs) {
      partialScan = true;
      break;
    }

    seen.add(cId);

    let stats = null;
    if (entry && !changed && !force) {
      stats = entry.stats;
      if (!isJsonl && stats && (!stats.activity || stats.activity.activityVersion !== 2)) {
        stats.activity = await extractSessionActivity(fullPath, sqliteBin, root.antigravityDir, cId, stats.activity || null);
        if (stats.activity.assistantResponses === 0 && stats.calls > 0) {
          stats.activity.assistantResponses = stats.calls;
        }
        entry.stats = stats;
        cacheIsDirty = true;
      }
    } else {
      uncachedScanned++;
      const freshStats = isJsonl
        ? analyzeTranscriptJsonl(fullPath, force ? null : (entry ? entry.stats : null), root.antigravityDir, cId)
        : await analyzeConversation(fullPath, sqliteBin, force ? null : (entry ? entry.stats : null), root.antigravityDir, cId);
      if (freshStats) {
        stats = freshStats;
        analysisCache.set(cId, {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          walSignature,
          stats,
          storageBytes: entry ? entry.storageBytes : null,
          storageCheckedAt: entry ? entry.storageCheckedAt : 0,
          inDbMetadata: entry ? entry.inDbMetadata : null
        });
        cacheIsDirty = true;
      } else if (entry && entry.stats) {
        // Keep the old signature pinned to entry.stats so the next poll can retry the changed DB
        stats = entry.stats;
      } else {
        continue;
      }
      await yieldEventLoop();
    }

    if (!stats || stats.calls === 0) continue;

    // ---- storage size: expensive (walks brain/), so cached with a TTL ----
    const cacheEntry = analysisCache.get(cId);
    const storageAge = now - (cacheEntry.storageCheckedAt || 0);
    const needsStorageWalk = cacheEntry.storageBytes == null
      || storageAge > STORAGE_MAX_AGE_MS
      || (changed && storageAge > STORAGE_TTL_MS);

    if (needsStorageWalk) {
      cacheEntry.storageBytes = getConversationStorageSize(cId, root.antigravityDir);
      cacheEntry.storageCheckedAt = now;
      cacheIsDirty = true;
    }

    const storageBytes = cacheEntry.storageBytes || 0;
    const rootCatalog = catalogsByRoot.get(root.id) || {};
    const rootCatalogAvail = Boolean(catalogAvailableByRoot.get(root.id));
    const hasSummary = Boolean(rootCatalog[cId]);

    // Fallback: in-db metadata extraction for active or uncataloged chats
    let inDbMeta = cacheEntry.inDbMetadata;
    const hasActiveWal = Boolean(walSignature);
    const isRecentlyActive = hasActiveWal || (now - stat.mtimeMs < 24 * 60 * 60 * 1000);

    if (!hasSummary && !isJsonl) {
      if (!inDbMeta || changed) {
        inDbMeta = await extractInDbMetadata(fullPath, sqliteBin);
        cacheEntry.inDbMetadata = inDbMeta;
        cacheIsDirty = true;
      }
    }

    let summary;
    let isOrphan = false;

    if (hasSummary) {
      summary = rootCatalog[cId];
      isOrphan = false;
    } else if (isRecentlyActive || (inDbMeta && inDbMeta.workspacePaths && inDbMeta.workspacePaths.length > 0)) {
      summary = {
        id: cId,
        title: (inDbMeta && inDbMeta.title) ? inDbMeta.title : 'Active Session',
        stepCount: stats.calls || 0,
        lastModified: stat.mtime.toISOString(),
        workspaceUris: (inDbMeta && inDbMeta.workspaceUris) || '',
        workspacePaths: (inDbMeta && inDbMeta.workspacePaths) || [],
        workspaceName: (inDbMeta && inDbMeta.workspaceName) || '',
        parentConversationId: '',
        nestingDepth: 0,
        agentName: '',
        agentRole: '',
        isSubagent: false,
        killed: false,
        source: root.id,
        isRunning: hasActiveWal
      };
      isOrphan = false;
    } else {
      summary = {
        id: cId,
        title: rootCatalogAvail ? 'Dead Ghost Chat (Deleted in Antigravity)' : 'Untitled Conversation (catalog unreadable)',
        stepCount: 0,
        lastModified: stat.mtime.toISOString(),
        workspaceUris: (inDbMeta && inDbMeta.workspaceUris) || '',
        workspacePaths: (inDbMeta && inDbMeta.workspacePaths) || [],
        workspaceName: (inDbMeta && inDbMeta.workspaceName) || '',
        source: root.id
      };
      isOrphan = rootCatalogAvail;
    }

    const enrichedStats = enrichSessionAnalytics(withLatestTimeline(stats), mtimeMs);
    if (cacheEntry && cacheEntry.stats && enrichedStats && enrichedStats.warmCacheRate !== undefined) {
      cacheEntry.stats.warmCacheRate = enrichedStats.warmCacheRate;
    }
    const convItem = {
      ...summary,
      isOrphan,
      storageBytes,
      storageMB: (storageBytes / (1024 * 1024)).toFixed(1),
      mtimeMs,
      source: root.id,
      rootDir: root.antigravityDir,
      stats: enrichedStats
    };


    convStatsList.push(convItem);
  }

  // Drop cache entries for conversations that no longer exist (unless this was a partial budgeted scan).
  if (!partialScan) {
    for (const key of analysisCache.keys()) {
      if (!seen.has(key)) {
        analysisCache.delete(key);
        cacheIsDirty = true;
      }
    }
  }

  // Backfill parentTitle across merged catalogs if missing
  const allById = new Map(convStatsList.map(c => [c.id, c]));
  for (const c of convStatsList) {
    if (c.parentConversationId && !c.parentTitle) {
      const p = allById.get(c.parentConversationId);
      if (p) c.parentTitle = p.title;
    }
  }

  // Sort by most recently modified
  convStatsList.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const active = selectActiveConversation(convStatsList);
  const quota = await resolveQuotaData();

  return {
    conversations: convStatsList,
    active,
    catalogAvailable,
    engineTier,
    partialScan,
    quota
  };
}

async function resolveQuotaData() {
  // 1. Primary: Live loopback ConnectRPC to running local language_server (independent of agy CLI)
  const liveQuota = await retrieveUserQuotaSummary().catch(() => null);
  if (liveQuota) return liveQuota;

  // 2. Secondary offline fallback: ~/.gemini/antigravity-cli/quota_cache.json (retain even if >2h, flagged stale)
  try {
    const quotaPath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'quota_cache.json');
    if (fs.existsSync(quotaPath)) {
      const raw = fs.readFileSync(quotaPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const ageMs = Date.now() - (parsed.updated_at || 0);
        return {
          ...parsed,
          source: parsed.source || 'cache',
          stale: ageMs >= 7200000,
          staleAgeMs: ageMs
        };
      }
    }
  } catch {
    // Non-critical, return null if unreadable
  }
  return null;
}

module.exports = {
  readAllTelemetry,
  getInstallationRoots,
  setDataSource,
  setCustomAntigravityRoot,
  getConversationStorageSize,
  deleteConversation,
  parseWorkspaceInfo,
  conversationMatchesWorkspace,
  selectActiveConversation,
  getSqliteBinary,
  setCustomSqlitePath,
  resolveEngineTier,
  isSqliteDbReadyForRead,
  analyzeTranscriptJsonl,
  dumpAnalysisCache,
  loadAnalysisCache,
  isCacheDirty,
  resetCacheDirty,
  prepareConversationsForWebview,
  // exposed for tooling / self-check scripts
  analyzeConversation,
  parseProto,
  decodeStepTimestampMs,
  fetchTurnTimestamps,
  validateConversationId,
  clearAnalysisCache,
  recyclePaths,
  extractSubagentRole,
  parseVscdbTrajectorySummaries,
  extractInDbWorkspaces,
  extractInDbPrompt,
  extractInDbMetadata,
  getConversationSummaries,
  findRootForConversation,
  extractSessionActivity,
  enrichSessionAnalytics
};

