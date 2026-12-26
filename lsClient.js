'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const { execFile, execFileSync } = require('child_process');

const SENTINEL_EPOCH_ISO = '1970-01-01T00:00:00.000Z';
const DEFAULT_TIMEOUT_MS = 2500;

let cachedEndpoint = null; // { host, port, protocol, csrfToken, pid, discoveredAt }

// Loopback-scoped HTTPS agent: Antigravity's local language_server uses a self-signed cert on 127.0.0.1.
// Never set NODE_TLS_REJECT_UNAUTHORIZED=0 globally.
const loopbackHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 4
});

function isLoopbackHost(host) {
  if (!host || typeof host !== 'string') return false;
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

function isPidAlive(pid) {
  if (!pid || !Number.isFinite(Number(pid)) || Number(pid) <= 0) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but is owned by another user/elevation
    return err && err.code === 'EPERM';
  }
}

const pidLsMemo = new Map();
function isPidLanguageServer(pid) {
  if (!pid || !Number.isFinite(Number(pid))) return true;
  const key = Number(pid);
  const memo = pidLsMemo.get(key);
  const ttlMs = (memo && !memo.isLs) ? 300000 : 30000;
  if (memo && (Date.now() - memo.at) < ttlMs) return memo.isLs;
  let isLs = true; // inconclusive (tool missing/error) keeps the candidate; RPC probing validates
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', `PID eq ${key}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 1500, encoding: 'utf8' });
      const s = String(out || '');
      if (/language_server/i.test(s)) isLs = true;
      else if (/INFO: No tasks/i.test(s)) isLs = false;
      else if (s.trim()) isLs = false; // a different process now owns this PID (reuse)
    } else {
      const out = execFileSync('ps', ['-p', String(key), '-o', 'comm='], { windowsHide: true, timeout: 1500, encoding: 'utf8' });
      const s = String(out || '').trim();
      isLs = s ? /language_server/i.test(s) : false;
    }
  } catch {
    isLs = true;
  }
  pidLsMemo.set(key, { at: Date.now(), isLs });
  return isLs;
}

function parseLsAddress(rawAddress, envCsrfToken) {
  if (!rawAddress || typeof rawAddress !== 'string') return null;
  let str = rawAddress.trim();
  if (!str) return null;
  if (!/^https?:\/\//i.test(str)) {
    str = `https://${str}`;
  }
  try {
    const parsed = new URL(str);
    const host = parsed.hostname;
    const port = Number(parsed.port || (parsed.protocol === 'http:' ? 80 : 443));
    if (!isLoopbackHost(host) || !Number.isFinite(port) || port <= 0) return null;
    return {
      host,
      port,
      protocol: parsed.protocol === 'http:' ? 'http' : 'https',
      csrfToken: envCsrfToken || '',
      pid: null,
      source: 'env'
    };
  } catch {
    return null;
  }
}

function discoverAllHubCandidates() {
  const geminiRoot = path.join(os.homedir(), '.gemini');
  let productDirs = [];
  try {
    productDirs = fs.readdirSync(geminiRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(geminiRoot, d.name, 'daemon'));
  } catch {
    return [];
  }

  const candidates = [];
  for (const daemonDir of productDirs) {
    let entries = [];
    try {
      entries = fs.readdirSync(daemonDir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!/^hub_.*\.json$/i.test(name)) continue;
      const fullPath = path.join(daemonDir, name);
      try {
        const stat = fs.statSync(fullPath);
        const data = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        const pid = Number(data.pid || data.processId || 0) || null;
        if (pid && !isPidAlive(pid)) continue;
        if (pid && !isPidLanguageServer(pid)) continue;
        const port = Number(data.httpsPort || data.port || data.httpPort || 0);
        if (!Number.isFinite(port) || port <= 0) continue;
        const protocol = data.httpsPort || (!data.httpPort && data.port) ? 'https' : 'http';
        const csrfToken = String(data.csrfToken || data.csrf_token || '');
        candidates.push({
          host: '127.0.0.1',
          port,
          protocol,
          csrfToken,
          pid,
          mtimeMs: stat.mtimeMs,
          source: 'hub-json'
        });
      } catch {
        // Ignore malformed or stale hub files
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates;
}

function execFileAsync(cmd, args, timeoutMs = 2000) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout) => {
        if (err || !stdout) return resolve('');
        resolve(String(stdout));
      });
    } catch {
      resolve('');
    }
  });
}

function extractPortFromCommandLine(cmdLine) {
  const s = String(cmdLine || '');
  const primary = s.match(/--(?:https_server_port|http_server_port|server_port|http_port|port)[=\s]+(\d+)/i);
  if (primary) return Number(primary[1]);
  return 0;
}

async function resolvePidListeningPorts(pid) {
  if (!pid || !Number.isFinite(Number(pid))) return [];
  if (process.platform === 'win32') {
    const out = await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(Get-NetTCPConnection -OwningProcess ${Number(pid)} -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -in @('127.0.0.1','::1','0.0.0.0') } | Select-Object -ExpandProperty LocalPort)`
    ], 1800);
    return Array.from(new Set(String(out || '').split(/\s+/).map(v => parseInt(v, 10)).filter(n => Number.isFinite(n) && n > 0)));
  }
  const lsofOut = await execFileAsync('lsof', ['-Pan', '-p', String(Number(pid)), '-iTCP', '-sTCP:LISTEN'], 1500);
  if (lsofOut) {
    const ports = [];
    for (const line of lsofOut.split('\n')) {
      const m = line.match(/(?:127\.0\.0\.1|localhost|\[::1\]|\*):(\d+)\s+\(LISTEN\)/);
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > 0 && !ports.includes(n)) ports.push(n);
      }
    }
    return ports;
  }
  return [];
}

async function discoverAllProcessCandidates() {
  const out = [];
  if (process.platform === 'win32') {
    const psCmd = [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name LIKE 'language_server%'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"
    ];
    const raw = await execFileAsync('powershell.exe', psCmd, 2500);
    if (!raw.trim()) return out;
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const proc of list) {
        const cmdLine = String(proc && proc.CommandLine || '');
        const pid = Number(proc && proc.ProcessId || 0) || null;
        const csrfMatch = cmdLine.match(/--csrf_token[=\s]+([^\s"']+)/i);
        if (!csrfMatch) continue;
        const cmdPort = extractPortFromCommandLine(cmdLine);
        const ports = cmdPort > 0 ? [cmdPort] : (pid ? await resolvePidListeningPorts(pid) : []);
        for (const port of ports) {
          if (port > 0) {
            out.push({
              host: '127.0.0.1',
              port,
              protocol: 'https',
              csrfToken: csrfMatch[1],
              pid,
              source: 'process-scan'
            });
          }
        }
      }
    } catch {
      return out;
    }
    return out;
  }

  // POSIX fallback
  const psOut = await execFileAsync('ps', ['-eo', 'pid=,args='], 2000);
  if (!psOut) return out;
  for (const line of psOut.split('\n')) {
    if (!/language_server/i.test(line)) continue;
    const m = line.trim().match(/^(\d+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const cmdLine = m[2];
    const csrfMatch = cmdLine.match(/--csrf_token[=\s]+([^\s"']+)/i);
    if (!csrfMatch) continue;
    const cmdPort = extractPortFromCommandLine(cmdLine);
    const ports = cmdPort > 0 ? [cmdPort] : await resolvePidListeningPorts(pid);
    for (const port of ports) {
      if (port > 0) {
        out.push({
          host: '127.0.0.1',
          port,
          protocol: 'https',
          csrfToken: csrfMatch[1],
          pid,
          source: 'process-scan'
        });
      }
    }
  }
  return out;
}

async function discoverFromProcessScan() {
  const all = await discoverAllProcessCandidates();
  return all.length > 0 ? all[0] : null;
}

const NEGATIVE_DISCOVERY_COOLDOWN_MS = 30000;
let lastFailedDiscoveryAt = 0;

function endpointKey(ep) {
  return ep ? `${ep.protocol}://${ep.host}:${ep.port}:${ep.pid || 0}` : '';
}

async function discoverEndpoint(forceRefresh = false, options = {}) {
  const skipEnv = Boolean(options && options.skipEnv);
  const excludeKeys = options && options.excludeKeys instanceof Set ? options.excludeKeys : new Set();
  if (!forceRefresh && cachedEndpoint && !excludeKeys.has(endpointKey(cachedEndpoint))) {
    if (!cachedEndpoint.pid || isPidAlive(cachedEndpoint.pid)) {
      return cachedEndpoint;
    }
    cachedEndpoint = null;
  }

  if (!forceRefresh && excludeKeys.size === 0 && lastFailedDiscoveryAt > 0 && (Date.now() - lastFailedDiscoveryAt) < NEGATIVE_DISCOVERY_COOLDOWN_MS) {
    return null;
  }

  if (!skipEnv) {
    const fromEnv = parseLsAddress(process.env.ANTIGRAVITY_LS_ADDRESS, process.env.ANTIGRAVITY_CSRF_TOKEN);
    if (fromEnv && !excludeKeys.has(endpointKey(fromEnv))) {
      cachedEndpoint = { ...fromEnv, discoveredAt: Date.now() };
      lastFailedDiscoveryAt = 0;
      return cachedEndpoint;
    }
  }

  for (const fromHub of discoverAllHubCandidates()) {
    if (!excludeKeys.has(endpointKey(fromHub))) {
      cachedEndpoint = { ...fromHub, discoveredAt: Date.now() };
      lastFailedDiscoveryAt = 0;
      return cachedEndpoint;
    }
  }

  const fromProc = await discoverFromProcessScan();
  if (fromProc && !excludeKeys.has(endpointKey(fromProc))) {
    cachedEndpoint = { ...fromProc, discoveredAt: Date.now() };
    lastFailedDiscoveryAt = 0;
    return cachedEndpoint;
  }

  if (excludeKeys.size === 0) lastFailedDiscoveryAt = Date.now();
  return null;
}

function invalidateCachedEndpoint() {
  cachedEndpoint = null;
}

function getCachedEndpoint() {
  return cachedEndpoint;
}

function postConnectRpc(endpoint, servicePath, body = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    if (!endpoint || !isLoopbackHost(endpoint.host)) {
      return reject(Object.assign(new Error('Refusing non-loopback LS RPC host'), { code: 'ERR_NON_LOOPBACK' }));
    }

    const payload = JSON.stringify(body || {});
    const isHttps = endpoint.protocol === 'https';
    const transport = isHttps ? https : http;
    const headers = {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'Content-Length': Buffer.byteLength(payload)
    };
    if (endpoint.csrfToken) {
      headers['X-Codeium-Csrf-Token'] = endpoint.csrfToken;
    }

    const req = transport.request({
      hostname: endpoint.host,
      port: endpoint.port,
      path: servicePath,
      method: 'POST',
      headers,
      agent: isHttps ? loopbackHttpsAgent : undefined,
      timeout: timeoutMs
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const rawText = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode === 401 || res.statusCode === 403) {
          return reject(Object.assign(new Error(`LS RPC auth error (${res.statusCode})`), { statusCode: res.statusCode }));
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(Object.assign(new Error(`LS RPC HTTP ${res.statusCode}`), { statusCode: res.statusCode, body: rawText }));
        }
        try {
          resolve(rawText ? JSON.parse(rawText) : {});
        } catch (err) {
          reject(err);
        }
      });
    });

    req.on('timeout', () => {
      req.destroy(Object.assign(new Error('LS RPC timeout'), { code: 'ETIMEDOUT' }));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function isSchemeMismatchError(err) {
  const msg = String((err && err.message) || '');
  return Boolean(
    err && (
      err.code === 'EPROTO' ||
      err.code === 'ERR_SSL_WRONG_VERSION_NUMBER' ||
      err.code === 'ECONNRESET' ||
      /wrong version number|EPROTO/i.test(msg)
    )
  );
}

async function postWithSchemeFallback(endpoint, servicePath, body, timeoutMs) {
  try {
    return await postConnectRpc(endpoint, servicePath, body, timeoutMs);
  } catch (err) {
    if (isSchemeMismatchError(err)) {
      const flipped = { ...endpoint, protocol: endpoint.protocol === 'https' ? 'http' : 'https' };
      const res = await postConnectRpc(flipped, servicePath, body, timeoutMs);
      cachedEndpoint = flipped;
      return res;
    }
    throw err;
  }
}

async function callLsRpc(servicePath, body = {}, options = {}) {
  const timeoutMs = Number(options.timeoutMs || DEFAULT_TIMEOUT_MS);
  const triedKeys = new Set();
  let endpoint = await discoverEndpoint(false);
  if (!endpoint) return null;

  let lastErr = null;
  for (let attempt = 0; attempt < 12 && endpoint; attempt++) {
    triedKeys.add(endpointKey(endpoint));
    try {
      const res = await postWithSchemeFallback(endpoint, servicePath, body, timeoutMs);
      lastFailedDiscoveryAt = 0;
      return res;
    } catch (err) {
      lastErr = err;
      const shouldRetry = err && (
        err.code === 'ECONNREFUSED' ||
        err.code === 'ETIMEDOUT' ||
        err.code === 'ECONNRESET' ||
        isSchemeMismatchError(err) ||
        err.statusCode === 401 ||
        err.statusCode === 403
      );
      if (!shouldRetry) throw err;

      const wasEnv = endpoint.source === 'env';
      invalidateCachedEndpoint();
      const next = await discoverEndpoint(true, { skipEnv: wasEnv, excludeKeys: triedKeys });
      if (!next) {
        // Also try every process-scan candidate as a last resort if all hub files failed (e.g., stale PID reuse)
        const procEps = await discoverAllProcessCandidates();
        const procEp = procEps.find(ep => !triedKeys.has(endpointKey(ep)));
        if (procEp) {
          endpoint = procEp;
          cachedEndpoint = { ...procEp, discoveredAt: Date.now() };
          continue;
        }
        lastFailedDiscoveryAt = Date.now();
        return null;
      }
      endpoint = next;
    }
  }
  if (lastErr) throw lastErr;
  return null;
}

function isSentinelResetTime(resetTime) {
  if (!resetTime || typeof resetTime !== 'string') return false;
  return resetTime.trim() === SENTINEL_EPOCH_ISO || resetTime.startsWith('1970-01-01T00:00:00');
}

function sanitizeBucket(rawBucket) {
  if (!rawBucket || typeof rawBucket !== 'object') return null;
  if (rawBucket.disabled === true) return null;

  const rawFraction = rawBucket.remaining_fraction ?? rawBucket.remainingFraction ?? rawBucket.quotaInfo?.remainingFraction;
  if (rawFraction === undefined || rawFraction === null) return null;
  const remainingFraction = Math.max(0, Math.min(1, Number(rawFraction)));
  if (!Number.isFinite(remainingFraction)) return null;

  const rawResetTime = rawBucket.reset_time ?? rawBucket.resetTime ?? rawBucket.quotaInfo?.resetTime ?? null;
  const sentinel = isSentinelResetTime(rawResetTime);
  const resetTime = sentinel ? null : rawResetTime;

  let resetInSeconds = rawBucket.reset_in_seconds ?? rawBucket.resetInSeconds ?? null;
  if (sentinel) {
    resetInSeconds = null;
  } else if ((resetInSeconds === null || resetInSeconds === undefined) && resetTime) {
    const ms = Date.parse(resetTime) - Date.now();
    resetInSeconds = Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : null;
  }

  return {
    remaining_fraction: remainingFraction,
    reset_time: resetTime,
    reset_in_seconds: resetInSeconds,
    disabled: false
  };
}

function classifyModelGroup(labelOrId) {
  const s = String(labelOrId || '').toLowerCase();
  if (/gemini/.test(s)) return 'gemini';
  if (/argon/.test(s)) return 'argon';
  if (/carbon/.test(s)) return 'carbon';
  return '3p';
}

function normalizeQuotaResponse(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const normalized = {
    updated_at: Date.now(),
    source: 'ls-rpc'
  };
  let foundAny = false;

  // Case 0: Antigravity 2.0 nested response.groups[].buckets[] format
  const groups = Array.isArray(raw.response?.groups) ? raw.response.groups
    : Array.isArray(raw.groups) ? raw.groups
    : null;
  if (groups) {
    for (const grp of groups) {
      if (!grp || !Array.isArray(grp.buckets)) continue;
      for (const item of grp.buckets) {
        const clean = sanitizeBucket(item);
        if (!clean) continue;
        const key = item.bucketId || item.key || item.bucketKey || item.id;
        if (key && typeof key === 'string') {
          normalized[key] = clean;
          foundAny = true;
        } else {
          const group = classifyModelGroup(grp.displayName || grp.description || item.displayName || '');
          const windowName = /week/i.test(String(item.window || item.displayName || '')) ? 'weekly' : '5h';
          normalized[`${group}-${windowName}`] = clean;
          foundAny = true;
        }
      }
    }
  }

  // Case 1: Direct keyed buckets (e.g., { 'gemini-5h': {...}, '3p-weekly': {...} } or nested in raw.buckets)
  const directSource = (raw.buckets && !Array.isArray(raw.buckets) && typeof raw.buckets === 'object') ? raw.buckets : raw;
  const knownKeys = ['gemini-5h', 'gemini-weekly', '3p-5h', '3p-weekly', 'argon-5h', 'argon-weekly', 'carbon-5h', 'carbon-weekly'];
  for (const key of knownKeys) {
    if (directSource[key]) {
      const clean = sanitizeBucket(directSource[key]);
      if (clean) {
        normalized[key] = clean;
        foundAny = true;
      }
    }
  }

  // Case 2: Array of buckets (raw.buckets / raw.quotaBuckets / raw.quota_buckets)
  const bucketArr = Array.isArray(raw.buckets) ? raw.buckets
    : Array.isArray(raw.quotaBuckets) ? raw.quotaBuckets
    : Array.isArray(raw.quota_buckets) ? raw.quota_buckets
    : null;
  if (bucketArr) {
    for (const item of bucketArr) {
      const clean = sanitizeBucket(item);
      if (!clean) continue;
      const key = item.bucketId || item.key || item.bucketKey || item.id || item.name;
      if (key && typeof key === 'string') {
        normalized[key] = clean;
        foundAny = true;
      } else {
        const group = classifyModelGroup(item.label || item.model || item.pool);
        const windowName = /week/i.test(String(item.window || item.period || '')) ? 'weekly' : '5h';
        normalized[`${group}-${windowName}`] = clean;
        foundAny = true;
      }
    }
  }

  // Case 3: Antigravity language_server clientModelConfigs payload
  const modelConfigs = raw.userStatus?.cascadeModelConfigData?.clientModelConfigs
    || raw.cascadeModelConfigData?.clientModelConfigs
    || raw.clientModelConfigs
    || raw.modelConfigs;
  if (Array.isArray(modelConfigs)) {
    for (const cfg of modelConfigs) {
      if (!cfg || cfg.disabled === true) continue;
      const clean = sanitizeBucket(cfg);
      if (!clean) continue;
      const label = cfg.label || cfg.modelOrAlias?.model || cfg.modelOrAlias?.alias || '';
      const group = classifyModelGroup(label);
      const isWeekly = /week/i.test(String(cfg.quotaInfo?.windowType || cfg.window || ''))
        || (clean.reset_in_seconds !== null && clean.reset_in_seconds > 6 * 3600);
      const key = `${group}-${isWeekly ? 'weekly' : '5h'}`;
      // Keep the lowest remaining_fraction per pool so exhausted pools aren't masked
      if (!normalized[key] || clean.remaining_fraction < normalized[key].remaining_fraction) {
        normalized[key] = clean;
      }
      foundAny = true;
    }
  }

  return foundAny ? normalized : null;
}

let quotaCache = null; // { at, value }
const QUOTA_TTL_MS = 20000;

async function retrieveUserQuotaSummary(options = {}) {
  const bypass = Boolean(options && (options.forceRefresh || options.bypassCache));
  if (!bypass && quotaCache && (Date.now() - quotaCache.at) < QUOTA_TTL_MS) {
    return quotaCache.value;
  }
  try {
    const raw = await callLsRpc('/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary', {}, options);
    const normalized = normalizeQuotaResponse(raw);
    if (normalized) quotaCache = { at: Date.now(), value: normalized };
    return normalized;
  } catch {
    return quotaCache ? quotaCache.value : null;
  }
}

async function getAllCascadeTrajectories(options = {}) {
  try {
    return await callLsRpc('/exa.language_server_pb.LanguageServerService/GetAllCascadeTrajectories', {}, options);
  } catch {
    return null;
  }
}

async function listBackgroundTasks(options = {}) {
  try {
    return await callLsRpc('/exa.language_server_pb.LanguageServerService/ListBackgroundTasks', {}, options);
  } catch {
    return null;
  }
}

function isUsableQuotaBucket(b) {
  return Boolean(
    b &&
    typeof b === 'object' &&
    b.disabled !== true &&
    (b.remaining_fraction != null || b.remaining_percentage != null)
  );
}

/**
 * Selects the best matching 5-hour primary bucket and weekly bucket across any pool keys
 * (`gemini-*`, `3p-*`, `argon-*`, `carbon-*`, or custom `bucketId`s) plus flat schemas.
 */
function selectQuotaBuckets(quotaObj, modelName = '') {
  if (!quotaObj || typeof quotaObj !== 'object') {
    return { primary: null, primaryKey: null, weekly: null, weeklyKey: null, allBuckets: [] };
  }
  if (quotaObj.remaining_fraction != null || quotaObj.remaining_percentage != null) {
    const flat = isUsableQuotaBucket(quotaObj) ? quotaObj : null;
    return {
      primary: flat,
      primaryKey: flat ? 'default' : null,
      weekly: null,
      weeklyKey: null,
      allBuckets: flat ? [['default', flat]] : []
    };
  }

  const allBuckets = [];
  for (const [k, v] of Object.entries(quotaObj)) {
    if (isUsableQuotaBucket(v)) allBuckets.push([k, v]);
  }
  if (allBuckets.length === 0) {
    return { primary: null, primaryKey: null, weekly: null, weeklyKey: null, allBuckets: [] };
  }

  const m = String(modelName || '').trim().toLowerCase();
  let pool = 'gemini';
  if (/argon/i.test(m)) pool = 'argon';
  else if (/carbon/i.test(m)) pool = 'carbon';
  else if (m && m !== 'gemini' && !/gemini/i.test(m)) pool = '3p';

  const matchesPool = (key) => {
    const kl = key.toLowerCase();
    if (kl.includes(pool)) return true;
    if (pool === '3p' && /claude|sonnet|opus|gpt|o1|o3|o4/.test(kl)) return true;
    return false;
  };
  const is5h = (key) => /5h|five|hourly/i.test(key);
  const isWeekly = (key) => /week|7d/i.test(key);

  const findFirst = (pred) => allBuckets.find(([k]) => pred(k)) || null;
  const pickPrimary =
    findFirst((k) => k === `${pool}-5h`) ||
    findFirst((k) => matchesPool(k) && is5h(k)) ||
    findFirst((k) => k === `${pool}-weekly`) ||
    findFirst((k) => matchesPool(k)) ||
    findFirst((k) => is5h(k)) ||
    allBuckets[0];

  const primaryKey = pickPrimary ? pickPrimary[0] : null;
  const pickWeekly =
    findFirst((k) => k === `${pool}-weekly` && k !== primaryKey) ||
    findFirst((k) => matchesPool(k) && isWeekly(k) && k !== primaryKey) ||
    findFirst((k) => isWeekly(k) && k !== primaryKey);

  return {
    primary: pickPrimary ? pickPrimary[1] : null,
    primaryKey,
    weekly: pickWeekly ? pickWeekly[1] : null,
    weeklyKey: pickWeekly ? pickWeekly[0] : null,
    allBuckets
  };
}

function computeQuotaSignature(quotaObj) {
  if (!quotaObj || typeof quotaObj !== 'object') return '';
  if (quotaObj.remaining_fraction != null || quotaObj.remaining_percentage != null) {
    const pct = quotaObj.remaining_fraction != null
      ? Math.round(Number(quotaObj.remaining_fraction) * 1000)
      : Math.round(Number(quotaObj.remaining_percentage) * 10);
    return `${quotaObj.source || ''}:${pct}:${quotaObj.reset_time || quotaObj.resetTime || ''}`;
  }
  const entries = [];
  for (const [k, v] of Object.entries(quotaObj)) {
    if (!v || typeof v !== 'object' || v.disabled === true) continue;
    const f = v.remaining_fraction ?? v.remainingFraction;
    if (f == null) continue;
    entries.push(`${k}=${Math.round(Number(f) * 1000)}@${v.reset_time || v.resetTime || ''}`);
  }
  entries.sort();
  return `${quotaObj.source || ''}:${entries.join(',')}`;
}

module.exports = {
  SENTINEL_EPOCH_ISO,
  isLoopbackHost,
  discoverEndpoint,
  discoverAllHubCandidates,
  discoverAllProcessCandidates,
  invalidateCachedEndpoint,
  getCachedEndpoint,
  callLsRpc,
  normalizeQuotaResponse,
  selectQuotaBuckets,
  computeQuotaSignature,
  retrieveUserQuotaSummary,
  getAllCascadeTrajectories,
  listBackgroundTasks
};
