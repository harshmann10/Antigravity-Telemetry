import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { createRequire } from 'module';
import { execFile } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Resolve shared repo modules from import.meta.url (Antigravity sets cwd to sidecars/<id>/).
const pluginRoot = path.resolve(__dirname, '..', '..');
const require = createRequire(import.meta.url);

const telemetryReader = require(path.join(pluginRoot, 'telemetryReader.js'));
const { getDashboardHtml } = require(path.join(pluginRoot, 'dashboardHtml.js'));
const lsClient = require(path.join(pluginRoot, 'lsClient.js'));
const updateChecker = require(path.join(pluginRoot, 'updateChecker.js'));

/**
 * Walks up from ANTIGRAVITY_EXECUTABLE_DATA_DIR (~/.gemini/antigravity/sidecar_data/<id>/data/)
 * past `sidecar_data` to find the Antigravity data root, while keeping the sidecar's own
 * telemetry-cache.json inside ANTIGRAVITY_EXECUTABLE_DATA_DIR.
 */
export function resolveSidecarPaths(env = process.env, homeDir = os.homedir()) {
  const execDataDir = env.ANTIGRAVITY_EXECUTABLE_DATA_DIR
    ? path.resolve(env.ANTIGRAVITY_EXECUTABLE_DATA_DIR)
    : path.join(homeDir, '.gemini', 'antigravity', 'sidecar_data', 'antigravity-telemetry', 'data');

  let antigravityRoot = null;
  let cur = execDataDir;
  for (let i = 0; i < 6; i++) {
    const parent = path.dirname(cur);
    if (path.basename(cur) === 'sidecar_data') {
      if (
        fs.existsSync(path.join(parent, 'conversations')) ||
        fs.existsSync(path.join(parent, 'conversation_summaries.db'))
      ) {
        antigravityRoot = parent;
        break;
      }
    }
    if (!parent || parent === cur) break;
    cur = parent;
  }

  if (!antigravityRoot) {
    antigravityRoot = path.join(homeDir, '.gemini', 'antigravity');
  }

  return {
    execDataDir,
    antigravityRoot,
    cachePath: path.join(execDataDir, 'telemetry-cache.json')
  };
}

function loadSidecarCache(cachePath) {
  try {
    if (fs.existsSync(cachePath)) {
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      telemetryReader.loadAnalysisCache(parsed);
    }
  } catch {
    // Ignore corrupt cache
  }
}

function saveSidecarCache(cachePath) {
  if (!telemetryReader.isCacheDirty()) return;
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const tmp = `${cachePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(telemetryReader.dumpAnalysisCache()), 'utf8');
    fs.renameSync(tmp, cachePath);
    telemetryReader.resetCacheDirty();
  } catch {
    // Non-critical
  }
}

async function startSidecar() {
  const paths = resolveSidecarPaths();
  if (paths.antigravityRoot) {
    telemetryReader.setCustomAntigravityRoot(paths.antigravityRoot);
  }
  loadSidecarCache(paths.cachePath);

  let pkgVersion = '0.0.0';
  for (const manifest of ['package.json', 'plugin.json']) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(pluginRoot, manifest), 'utf8'));
      if (m && typeof m.version === 'string' && m.version) { pkgVersion = m.version; break; }
    } catch {}
  }

  const updateCachePath = path.join(paths.execDataDir, 'update-check.json');
  const cachedUpdate = updateChecker.readUpdateCache(updateCachePath);
  let latestUpdateInfo = cachedUpdate
    ? {
        ...cachedUpdate,
        currentVersion: pkgVersion,
        updateAvailable: updateChecker.compareSemver(cachedUpdate.latestVersion || pkgVersion, pkgVersion) > 0
      }
    : null;
  const prefsPath = path.join(paths.execDataDir, 'sidecar-prefs.json');
  let activeDataSource = 'auto';
  try {
    if (fs.existsSync(prefsPath)) {
      const prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
      if (prefs && ['auto', 'all', 'ide', 'cli'].includes(prefs.dataSource)) {
        activeDataSource = prefs.dataSource;
      }
    }
  } catch { }
  telemetryReader.setDataSource(activeDataSource);
  const saveSidecarPrefs = () => {
    try {
      fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
      fs.writeFileSync(prefsPath, JSON.stringify({ dataSource: activeDataSource }, null, 2) + '\n', 'utf8');
    } catch { }
  };
  let activeSelectedId = null;
  const agentApiMetaCache = new Map();

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const fetchAgentApiMetadata = (convId) => new Promise((resolve) => {
    if (!convId || !UUID_RE.test(convId) || agentApiMetaCache.has(convId)) return resolve(agentApiMetaCache.get(convId) || null);
    try {
      const onDone = (err, stdout) => {
        if (err || !stdout) return resolve(null);
        try {
          const parsed = JSON.parse(stdout);
          const meta = parsed?.response?.conversationMetadata?.metadata || null;
          if (meta) agentApiMetaCache.set(convId, meta);
          resolve(meta);
        } catch {
          resolve(null);
        }
      };
      if (process.platform === 'win32') {
        const bin = path.join(os.homedir(), '.gemini', 'antigravity', 'bin', 'agentapi.bat');
        const cmdLine = `""${bin}" get-conversation-metadata ${convId}"`;
        execFile('cmd.exe', ['/d', '/s', '/c', cmdLine], { windowsHide: true, timeout: 1500, windowsVerbatimArguments: true }, onDone);
      } else {
        execFile('agentapi', ['get-conversation-metadata', convId], { windowsHide: true, timeout: 1500 }, onDone);
      }
    } catch {
      resolve(null);
    }
  });

  // Start listening from the disk cache immediately; the first full scan runs
  // in the background (see setImmediate after app.run()) instead of blocking.
  let latestTelemetry = { conversations: [], active: null, quota: null, engineTier: 'node-sqlite', catalogAvailable: true, partialScan: false };
  let snapshotInFlight = null;

  const computeSnapshot = async (force = false, selectedIdOverride = null) => {
    if (selectedIdOverride) activeSelectedId = selectedIdOverride;
    if (!force && snapshotInFlight) return snapshotInFlight;
    snapshotInFlight = (async () => {
    latestTelemetry = await telemetryReader.readAllTelemetry({
      dataSource: activeDataSource,
      force,
      budgetMs: force ? 0 : 1500,
      antigravityRoot: paths.antigravityRoot
    });
    saveSidecarCache(paths.cachePath);

    // Run live trajectory enrichment and agentapi workspace backfill concurrently with tight timeouts
    const topZeroWs = (latestTelemetry.conversations || []).slice(0, 3)
      .filter((c) => (!c.workspacePaths || c.workspacePaths.length === 0) && /^Active Session$|^Untitled/i.test(c.title || ''));
    const [liveTraj] = await Promise.all([
      lsClient.getAllCascadeTrajectories({ timeoutMs: force ? 1500 : 800 }).catch(() => null),
      Promise.all(topZeroWs.map(async (c) => {
        const meta = await fetchAgentApiMetadata(c.id);
        if (meta && Array.isArray(meta.workspaces) && meta.workspaces[0]?.workspaceFolderAbsoluteUri) {
          const uri = meta.workspaces[0].workspaceFolderAbsoluteUri;
          try {
            const p = fileURLToPath(uri);
            c.workspacePaths = [p];
            c.workspaceName = path.basename(p) || p;
          } catch { /* ignore invalid URI */ }
        }
      }))
    ]);
    if (liveTraj && typeof liveTraj === 'object') {
      const liveMap = new Map();
      if (liveTraj.trajectorySummaries && typeof liveTraj.trajectorySummaries === 'object' && !Array.isArray(liveTraj.trajectorySummaries)) {
        for (const [id, info] of Object.entries(liveTraj.trajectorySummaries)) {
          if (info && typeof info === 'object') liveMap.set(id, info);
        }
      } else if (Array.isArray(liveTraj.trajectories)) {
        for (const t of liveTraj.trajectories) {
          if (t && (t.cascadeId || t.id)) liveMap.set(t.cascadeId || t.id, t);
        }
      }
      for (const c of latestTelemetry.conversations || []) {
        const info = liveMap.get(c.id);
        if (!info) continue;
        if (info.status && /RUNNING|ACTIVE/i.test(String(info.status))) {
          c.isRunning = true;
        }
        if (info.summary && (!c.title || /^Active Session$|^Untitled/i.test(c.title))) {
          c.title = info.summary;
        }
      }
    }

    const activeId = latestTelemetry.active ? latestTelemetry.active.id : null;
    const focusId = activeSelectedId || activeId;
    const conversations = telemetryReader.prepareConversationsForWebview(
      latestTelemetry.conversations || [],
      focusId,
      { timelineBudgetBytes: 256 * 1024 }
    );
    const payload = {
      conversations,
      activeId,
      dataSource: activeDataSource,
      quota: latestTelemetry.quota || null,
      updateInfo: latestUpdateInfo,
      engineTier: latestTelemetry.engineTier || 'node-sqlite',
      catalogAvailable: latestTelemetry.catalogAvailable !== false,
      partialScan: Boolean(latestTelemetry.partialScan)
    };
    const convSig = conversations.map((c) =>
      `${c.id}:${c.mtimeMs || 0}:${c.stats?.calls || 0}:${c.isRunning ? 1 : 0}:${c.isOrphan ? 1 : 0}:${c.title || ''}`
    );
    const etag = crypto.createHash('sha1').update(JSON.stringify({
      activeId,
      focusId,
      dataSource: activeDataSource,
      engineTier: payload.engineTier,
      catalogAvailable: payload.catalogAvailable,
      convSig,
      quotaTs: lsClient.computeQuotaSignature(latestTelemetry.quota),
      updateVer: latestUpdateInfo?.latestVersion || ''
    })).digest('hex').slice(0, 24);

    return { payload, etag };
    })();
    try {
      return await snapshotInFlight;
    } finally {
      snapshotInFlight = null;
    }
  };

  // Dynamically import Antigravity's built-in sidecar_sdk (SidecarApp uses .page, .api, .run)
  const { SidecarApp, Response } = await import('sidecar_sdk');
  const app = new SidecarApp();

  app.page('/', async () => {
    try {
      const { payload } = await computeSnapshot(false);
      const nonce = crypto.randomBytes(16).toString('hex');
      return getDashboardHtml(
        payload.conversations,
        payload.activeId,
        {
          cssUri: '/media/dashboard.css',
          iconUri: '/media/icon.png',
          nonce,
          cspSource: "'self'",
          version: pkgVersion,
          dataSource: activeDataSource,
          quota: payload.quota || null,
          engineTier: payload.engineTier || null,
          catalogAvailable: payload.catalogAvailable !== false,
          updateInfo: latestUpdateInfo,
          workspaceFilter: 'all',
          isSidecar: true
        }
      );
    } catch (err) {
      try {
        const nonce = crypto.randomBytes(16).toString('hex');
        return getDashboardHtml([], '', {
          cssUri: '/media/dashboard.css',
          iconUri: '/media/icon.png',
          nonce,
          cspSource: "'self'",
          version: pkgVersion,
          dataSource: activeDataSource,
          quota: null,
          engineTier: latestTelemetry.engineTier || null,
          catalogAvailable: latestTelemetry.catalogAvailable !== false,
          updateInfo: latestUpdateInfo,
          workspaceFilter: 'all',
          isSidecar: true
        });
      } catch {
        return new Response('Antigravity Telemetry failed to load. Please retry.', { status: 500, contentType: 'text/plain; charset=utf-8' });
      }
    }
  });

  app.api('/media/dashboard.css', () => {
    const cssPath = path.join(pluginRoot, 'media', 'dashboard.css');
    const css = fs.existsSync(cssPath) ? fs.readFileSync(cssPath, 'utf8') : '';
    return new Response(css, { contentType: 'text/css; charset=utf-8' });
  }, 'GET');

  app.api('/media/icon.png', () => {
    const iconPath = path.join(pluginRoot, 'media', 'icon.png');
    if (!fs.existsSync(iconPath)) return new Response('', { status: 404, contentType: 'image/png' });
    return new Response(fs.readFileSync(iconPath), { contentType: 'image/png' });
  }, 'GET');

  app.api('/api/telemetry', async (data = {}) => {
    const reqSel = (data && data.selectedId) ? String(data.selectedId) : null;
    const { payload, etag } = await computeSnapshot(false, reqSel);
    if (data && data.etag && data.etag === etag) {
      return { unchanged: true, etag };
    }
    return { ...payload, etag };
  }, 'GET');

  app.api('/api/timeline', async (data = {}) => {
    const convId = (data && data.id) || '';
    const conv = (latestTelemetry.conversations || []).find((c) => c.id === convId);
    return {
      conversationId: convId,
      timeline: conv?.stats?.contextTimeline || [],
      activity: conv?.stats?.activity || null,
      cacheMissForensics: conv?.stats?.cacheMissForensics || [],
      contextBreakdown: conv?.stats?.contextBreakdown || null
    };
  }, 'GET');

  app.api('/api/action', async (data = {}) => {
    const body = data || {};
    const reqSel = body.selectedId ? String(body.selectedId) : null;
    if (body.command === 'refresh') {
      const { payload, etag } = await computeSnapshot(true, reqSel);
      return { ok: true, ...payload, etag };
    }
    if (body.command === 'deleteConversation' && body.conversationId) {
      try {
        const delConv = (latestTelemetry.conversations || []).find((c) => c.id === body.conversationId);
        const res = await telemetryReader.deleteConversation(body.conversationId, {
          recycleBin: body.recycleBin !== false,
          rootDir: delConv ? delConv.rootDir : undefined
        });
        const { payload, etag } = await computeSnapshot(false, reqSel);
        return { ok: Boolean(res && res.success), result: res, ...payload, etag };
      } catch (err) {
        return { ok: false, error: err && err.message ? err.message : String(err) };
      }
    }
    if (body.command === 'deleteConversations' && Array.isArray(body.conversationIds)) {
      const results = [];
      let freedBytes = 0;
      const failures = [];
      for (const id of body.conversationIds) {
        try {
          const delConvB = (latestTelemetry.conversations || []).find((c) => c.id === id);
          const res = await telemetryReader.deleteConversation(id, {
            recycleBin: body.recycleBin !== false,
            rootDir: delConvB ? delConvB.rootDir : undefined
          });
          results.push(res);
          freedBytes += (res && res.freedBytes) || 0;
          if (res && Array.isArray(res.failures)) failures.push(...res.failures);
        } catch (err) {
          failures.push({ path: id, reason: err && err.message ? err.message : String(err) });
        }
      }
      const { payload, etag } = await computeSnapshot(false, reqSel);
      return {
        ok: failures.length === 0,
        result: {
          success: failures.length === 0,
          freedBytes,
          failures,
          count: results.filter(r => r && r.success).length,
          recycled: body.recycleBin !== false && failures.length === 0 && results.some(r => r && r.recycled)
        },
        ...payload,
        etag
      };
    }
    if (body.command === 'setDataSource' && body.dataSource) {
      activeDataSource = body.dataSource;
      saveSidecarPrefs();
      telemetryReader.setDataSource(activeDataSource);
      const { payload, etag } = await computeSnapshot(false, reqSel);
      return { ok: true, ...payload, etag };
    }
    if (body.command === 'checkUpdate') {
      const info = await updateChecker.checkForUpdate({
        currentVersion: pkgVersion,
        cachePath: updateCachePath,
        pluginRoot,
        force: true,
        timeoutMs: 5000
      });
      latestUpdateInfo = info;
      return { ok: Boolean(info && info.ok), updateInfo: info, error: info && info.error ? info.error : null };
    }
    return { ok: false, error: 'Unsupported action' };
  }, 'POST');

  app.run();
  // Background warm scan routed through computeSnapshot so it shares snapshotInFlight
  // and never races with an incoming app.page('/') or /api/telemetry request.
  setImmediate(() => {
    computeSnapshot(false).catch(() => {});
  });
  // Non-blocking background update check (24h cached)
  setImmediate(() => {
    updateChecker.checkForUpdate({
      currentVersion: pkgVersion,
      cachePath: updateCachePath,
      pluginRoot,
      force: false,
      timeoutMs: 2500
    }).then((info) => {
      if (info) latestUpdateInfo = info;
    }).catch(() => {});
  });
  return app;
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  startSidecar().catch((err) => {
    console.error('[antigravity-telemetry sidecar] fatal:', err);
    process.exit(1);
  });
}
