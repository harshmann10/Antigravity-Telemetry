const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  readAllTelemetry,
  getInstallationRoots,
  setDataSource,
  deleteConversation,
  conversationMatchesWorkspace,
  selectActiveConversation,
  setCustomSqlitePath,
  dumpAnalysisCache,
  loadAnalysisCache,
  isCacheDirty,
  resetCacheDirty,
  prepareConversationsForWebview
} = require('./telemetryReader');
const { getDashboardHtml } = require('./dashboardHtml');
const { selectQuotaBuckets, computeQuotaSignature } = require('./lsClient');

let statusBarItem = null;
let currentPanel = null;
let telemetryState = { conversations: [], active: null };
let activeWatchers = [];
let refreshTimer = null;
let isRefreshing = false;      // re-entrancy guard: watcher + timer + manual refresh must not stack
let pendingRefresh = null;     // coalesced { forceScan, forcePost } while a refresh is in flight
let lastStatusText = '';
let logChannel = null;
let extensionUri = null;
let extensionContext = null;
let catalogWarningLogged = false;
let sqliteWarningLogged = false;

function ensureLogChannel() {
  if (!logChannel) logChannel = vscode.window.createOutputChannel('Antigravity Telemetry');
  return logChannel;
}

function log(message) {
  ensureLogChannel().appendLine(`[${new Date().toLocaleTimeString()}] ${message}`);
}

function getDetectedEditorEnvironment() {
  const appName = (vscode.env && vscode.env.appName) || '';
  const uriScheme = (vscode.env && vscode.env.uriScheme) || '';
  const execPath = process.execPath || '';
  if (/antigravity/i.test(appName) || /antigravity/i.test(uriScheme) || /antigravity/i.test(execPath)) {
    return 'ide';
  }
  return 'extension';
}

function getConfig() {
  const cfg = vscode.workspace.getConfiguration('antigravity');
  const rawDs = cfg.get('dataSource', 'auto');
  const dataSource = (rawDs === 'extension' || rawDs === 'both') ? (rawDs === 'both' ? 'all' : 'auto') : rawDs;
  return {
    deleteToRecycleBin: cfg.get('deleteToRecycleBin', true),
    workspaceFilter: cfg.get('workspaceFilter', 'current'),
    sqlitePath: cfg.get('sqlitePath', ''),
    dataSource,
    enableCache: cfg.get('enableCache', true)
  };
}

function getCurrentWorkspaceFolders() {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return [];
  return folders.map(f => path.normalize(f.uri.fsPath).toLowerCase());
}

function getCurrentWorkspaceName() {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return '';
  return folders[0].name || path.basename(folders[0].uri.fsPath);
}

function getVisibleConversations(scope) {
  const filter = scope || getConfig().workspaceFilter;
  const ds = getConfig().dataSource;
  if (filter === 'all' || ds === 'cli') {
    return telemetryState.conversations;
  }
  const currentFolders = getCurrentWorkspaceFolders();
  if (currentFolders.length === 0) {
    return telemetryState.conversations;
  }
  const matches = telemetryState.conversations.filter(c => conversationMatchesWorkspace(c, currentFolders));
  // If no chats matched current workspace, but we have CLI activity, surface them so status bar isn't empty
  if (matches.length === 0 && telemetryState.conversations.some(c => c.source === 'cli')) {
    return telemetryState.conversations.filter(c => c.source === 'cli');
  }
  return matches;
}

function getActiveConversation() {
  const visible = getVisibleConversations();
  return selectActiveConversation(visible);
}

function formatTokens(num) {
  if (!num || isNaN(num)) return '0';
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(1) + 'M';
  if (num >= 1_000) return (num / 1_000).toFixed(0) + 'k';
  return String(num);
}

let lastTelemetrySignature = '';
let activeWebviewConvId = null;
let cacheSaveTimer = null;
let partialScanRetries = 0;

function computeTelemetrySignature(state) {
  if (!state || !state.conversations) return '';
  const convs = state.conversations;
  const q = state.quota;
  const quotaSig = q ? computeQuotaSignature(q) : '';
  const parts = [
    String(convs.length),
    state.active ? state.active.id : '',
    state.engineTier || 'none',
    state.catalogAvailable ? '1' : '0',
    quotaSig
  ];
  for (const c of convs) {
    const s = c.stats;
    parts.push(`${c.id}:${c.mtimeMs}:${s ? s.calls : 0}:${s ? s.grandTotal : 0}:${c.isRunning ? 1 : 0}:${c.title}`);
  }
  return parts.join('|');
}

function getWebviewPayloadOptions() {
  const isRemote = Boolean(vscode.env && vscode.env.remoteName);
  return {
    timelineBudgetBytes: isRemote ? 128 * 1024 : 300 * 1024
  };
}

function getCacheFilePath() {
  if (extensionContext && extensionContext.globalStorageUri) {
    const storageDir = extensionContext.globalStorageUri.fsPath;
    if (!fs.existsSync(storageDir)) {
      try {
        fs.mkdirSync(storageDir, { recursive: true });
      } catch (err) {
        log(`Failed to create storage directory ${storageDir}: ${err.message}`);
      }
    }
    return path.join(storageDir, 'telemetry-cache.json');
  }
  return null;
}

function restoreCacheFromDisk() {
  if (!getConfig().enableCache) {
    // If user disabled persistent cache, remove any stale on-disk file
    const filePath = getCacheFilePath();
    if (filePath && fs.existsSync(filePath)) {
      try { fs.unlinkSync(filePath); } catch { }
    }
    return;
  }

  // 1. Migrate legacy cache from globalState if present from v1.1.0
  if (extensionContext && extensionContext.globalState) {
    try {
      const legacyStateCache = extensionContext.globalState.get('telemetryAnalysisCache');
      if (legacyStateCache) {
        // Clean up legacy key so it stops occupying RPC/database space over Remote SSH
        extensionContext.globalState.update('telemetryAnalysisCache', undefined);
        loadAnalysisCache(legacyStateCache);
        flushCacheToDisk();
        return;
      }
    } catch { }
  }

  // 2. Read from isolated local extension storage on disk (0 network bytes across Remote SSH)
  const filePath = getCacheFilePath();
  if (filePath && fs.existsSync(filePath)) {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const data = JSON.parse(raw);
      loadAnalysisCache(data);
    } catch (err) {
      log(`Failed to read telemetry cache from disk: ${err.message}`);
    }
  }
}

function scheduleSaveCache() {
  if (!getConfig().enableCache) return;
  if (cacheSaveTimer) return;
  cacheSaveTimer = setTimeout(() => {
    cacheSaveTimer = null;
    flushCacheToDisk();
  }, 3000);
}

function flushCacheToDisk() {
  if (cacheSaveTimer) {
    clearTimeout(cacheSaveTimer);
    cacheSaveTimer = null;
  }
  if (!getConfig().enableCache) return;
  if (!isCacheDirty()) return;
  const filePath = getCacheFilePath();
  if (!filePath) return;
  try {
    const dump = dumpAnalysisCache();
    const json = JSON.stringify(dump);
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, json, 'utf8');
    fs.renameSync(tmpPath, filePath);
    resetCacheDirty();
  } catch (err) {
    log(`Failed to write telemetry cache to disk: ${err.message}`);
  }
}

async function updateTelemetry(options = {}) {
  const forceScan = Boolean(options && (options.forceScan || options.force));
  const forcePost = Boolean(options && (options.forcePost || options.force));
  if (isRefreshing) {
    pendingRefresh = {
      forceScan: Boolean((pendingRefresh && pendingRefresh.forceScan) || forceScan),
      forcePost: Boolean((pendingRefresh && pendingRefresh.forcePost) || forcePost)
    };
    return;
  }
  isRefreshing = true;
  try {
    const cfg = getConfig();
    const hostEditor = getDetectedEditorEnvironment();
    setCustomSqlitePath(cfg.sqlitePath);
    telemetryState = await readAllTelemetry({
      dataSource: cfg.dataSource,
      hostEditor,
      force: forceScan,
      budgetMs: forceScan ? 0 : 1500,
      currentWorkspaceFolders: getCurrentWorkspaceFolders()
    });

    if (telemetryState.engineTier === 'none') {
      if (!sqliteWarningLogged) {
        sqliteWarningLogged = true;
        log('No telemetry engine available (node:sqlite, sqlite3 CLI, and transcript fallback all unavailable).');
        vscode.window.showErrorMessage(
          'Antigravity Telemetry could not find a database reader (node:sqlite or sqlite3 CLI).',
          'Set Path',
          'Show Logs'
        ).then(choice => {
          if (choice === 'Set Path') promptSetSqlitePath();
          else if (choice === 'Show Logs') ensureLogChannel().show();
        });
      }
    } else if (telemetryState.engineTier === 'jsonl-fallback') {
      if (!sqliteWarningLogged) {
        sqliteWarningLogged = true;
        log('Running in limited transcript fallback mode (node:sqlite and sqlite3 CLI not found).');
        vscode.window.showWarningMessage(
          'Antigravity Telemetry is running in limited transcript fallback mode (node:sqlite and sqlite3 CLI not found). Some chats, titles, and deletion require SQLite.',
          'Set Path',
          'Show Logs'
        ).then(choice => {
          if (choice === 'Set Path') promptSetSqlitePath();
          else if (choice === 'Show Logs') ensureLogChannel().show();
        });
      }
    } else {
      sqliteWarningLogged = false;
    }

    if (telemetryState.catalogAvailable === false && !catalogWarningLogged) {
      catalogWarningLogged = true;
      log('The conversation catalog (conversation_summaries.db) could not be read. Chat titles are ' +
        'unavailable and orphan detection is disabled until it can be read again.');
    }

    const signature = computeTelemetrySignature(telemetryState);
    const hasChanged = signature !== lastTelemetrySignature;
    lastTelemetrySignature = signature;

    updateStatusBar();

    if (hasChanged || forcePost || forceScan) {
      // Only post to webview if panel exists AND is currently visible in the editor group
      if (currentPanel && currentPanel.visible) {
        const active = getActiveConversation();
        const activeId = active ? active.id : (telemetryState.active ? telemetryState.active.id : null);
        const targetId = activeWebviewConvId || activeId;
        const payloadData = prepareConversationsForWebview(telemetryState.conversations, targetId, getWebviewPayloadOptions());

        currentPanel.webview.postMessage({
          type: 'telemetryUpdate',
          data: payloadData,
          activeId: activeId || null,
          selectedId: targetId || null,
          dataSource: cfg.dataSource,
          currentWorkspaceName: getCurrentWorkspaceName(),
          currentWorkspacePaths: getCurrentWorkspaceFolders(),
          quota: telemetryState.quota || null,
          engineTier: telemetryState.engineTier || 'node-sqlite',
          catalogAvailable: telemetryState.catalogAvailable !== false
        });
      }
    }

    if (isCacheDirty()) {
      scheduleSaveCache();
    }
    if (!telemetryState || !telemetryState.partialScan) {
      partialScanRetries = 0;
    }
  } catch (err) {
    if (telemetryState) telemetryState.partialScan = false;
    partialScanRetries = 0;
    log(`Refresh failed: ${err && err.stack ? err.stack : err}`);
  } finally {
    isRefreshing = false;
    if (pendingRefresh) {
      const next = pendingRefresh;
      pendingRefresh = null;
      updateTelemetry(next);
    } else if (telemetryState && telemetryState.partialScan && partialScanRetries < 8) {
      partialScanRetries++;
      setTimeout(() => updateTelemetry(), 50);
    }
  }
}

function formatQuotaResetSecs(resetVal, updatedAt) {
  if (resetVal === null || resetVal === undefined || resetVal === '') return '';
  let seconds = 0;
  if (typeof resetVal === 'number') {
    if (resetVal <= 0) return 'now';
    if (resetVal > 1000000000000) seconds = Math.max(0, Math.floor((resetVal - Date.now()) / 1000));
    else if (resetVal > 1000000000) seconds = Math.max(0, Math.floor(resetVal - Date.now() / 1000));
    else {
      const elapsed = updatedAt ? Math.max(0, Math.floor((Date.now() - updatedAt) / 1000)) : 0;
      seconds = Math.max(0, Math.floor(resetVal) - elapsed);
    }
  } else if (typeof resetVal === 'string') {
    const trimmed = resetVal.trim();
    if (/^\d+$/.test(trimmed)) {
      const num = parseInt(trimmed, 10);
      if (num <= 0) return 'now';
      if (num > 1000000000000) seconds = Math.max(0, Math.floor((num - Date.now()) / 1000));
      else if (num > 1000000000) seconds = Math.max(0, Math.floor(num - Date.now() / 1000));
      else {
        const elapsed = updatedAt ? Math.max(0, Math.floor((Date.now() - updatedAt) / 1000)) : 0;
        seconds = Math.max(0, num - elapsed);
      }
    } else {
      if (/^1970-01-01T00:00:00/i.test(trimmed)) return '';
      const parsed = Date.parse(trimmed);
      if (isNaN(parsed) || parsed <= 0) return '';
      seconds = Math.max(0, Math.floor((parsed - Date.now()) / 1000));
    }
  }
  if (seconds <= 0) return 'now';
  const mins = Math.floor(seconds / 60);
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
  }
  if (hours > 0) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  return `${mins}m`;
}

function formatSingleBucketSummary(bucket, updatedAt) {
  const pct = bucket.remaining_fraction != null
    ? Math.round(Number(bucket.remaining_fraction) * 100)
    : Math.round(Number(bucket.remaining_percentage));
  const reset = formatQuotaResetSecs(bucket.reset_time || bucket.reset_in_seconds || bucket.reset_seconds, updatedAt);
  return { pct, reset, label: reset ? `${pct}% (${reset})` : `${pct}%` };
}

function formatStatusQuotaSummary(quotaObj, modelName) {
  if (!quotaObj || typeof quotaObj !== 'object') return '';
  const { primary, weekly } = selectQuotaBuckets(quotaObj, modelName);
  if (!primary) return '';
  const main = formatSingleBucketSummary(primary, quotaObj.updated_at);
  let text = main.reset ? `5h: ${main.pct}% (${main.reset})` : `5h: ${main.pct}%`;
  if (weekly) {
    const wk = formatSingleBucketSummary(weekly, quotaObj.updated_at);
    text += ` · Wk: ${wk.label}`;
  }
  if (quotaObj.stale) text += ' · stale';
  return text;
}

function getCompactStatusQuotaText(quotaObj, modelName) {
  if (!quotaObj || typeof quotaObj !== 'object') return '';
  const { primary, weekly } = selectQuotaBuckets(quotaObj, modelName);
  if (!primary) return '';
  const main = formatSingleBucketSummary(primary, quotaObj.updated_at);
  let text = `Q:${main.pct}%`;
  if (weekly) {
    const wk = formatSingleBucketSummary(weekly, quotaObj.updated_at);
    if (wk.pct < 50 || wk.pct < main.pct) {
      text += `/${wk.pct}%w`;
    }
  }
  return text;
}
// Reports a deletion outcome honestly: nothing is announced as freed unless it really is gone,
// and anything Windows refused to delete is surfaced instead of being swallowed.
const TRASH_LABEL = process.platform === 'win32' ? 'Recycle Bin' : 'Trash';

async function reportDeleteResult(result, label, recycled) {
  const effectiveRecycled = typeof result.recycled === 'boolean' ? result.recycled : recycled;
  const mb = (result.freedBytes / (1024 * 1024)).toFixed(1);
  const name = label || result.conversationId;

  if (result.failures.length === 0) {
    if (result.deletedItems.length === 0) {
      vscode.window.showInformationMessage(`Nothing to delete for "${name}" — no local files were found.`);
    } else if (effectiveRecycled) {
      vscode.window.showInformationMessage(`Moved "${name}" to the ${TRASH_LABEL} (${mb} MB recoverable).`);
    } else {
      vscode.window.showInformationMessage(`Permanently deleted "${name}" (freed ${mb} MB).`);
    }
    return;
  }

  for (const f of result.failures) log(`Delete failure: ${f.path} — ${f.reason}`);
  const detail = result.databaseRemoved
    ? 'Its database was removed but other files are still locked, so the chat may no longer open in Antigravity.'
    : 'The catalog entry was kept, so the chat still appears as a ghost rather than a half-deleted chat.';
  const choice = await vscode.window.showWarningMessage(
    `Could not fully delete "${name}": ${result.failures.length} item(s) are locked or in use. ${detail}`,
    'Show Details'
  );
  if (choice === 'Show Details') ensureLogChannel().show();
}

// Writing identical text or tooltip makes VS Code re-layout the status bar and dismiss/flicker
// hover widgets, so only mutate properties when their actual values change.
let lastStatusTooltip = '';
let lastStatusBgColor = null;
let lastStatusCommand = '';
let isStatusBarShown = false;

function setStatusText(text) {
  if (text === lastStatusText) return;
  lastStatusText = text;
  statusBarItem.text = text;
}

function setStatusTooltip(md) {
  const value = md ? (typeof md === 'string' ? md : md.value) : '';
  if (value === lastStatusTooltip) return;
  lastStatusTooltip = value;
  statusBarItem.tooltip = md;
}

function setStatusBackgroundColor(color) {
  const prevId = lastStatusBgColor && typeof lastStatusBgColor === 'object' ? lastStatusBgColor.id : lastStatusBgColor;
  const nextId = color && typeof color === 'object' ? color.id : color;
  if (prevId === nextId) return;
  lastStatusBgColor = color;
  statusBarItem.backgroundColor = color;
}

function setStatusCommand(cmd) {
  if (cmd === lastStatusCommand) return;
  lastStatusCommand = cmd;
  statusBarItem.command = cmd;
}

function ensureStatusBarShown() {
  if (!isStatusBarShown) {
    statusBarItem.show();
    isStatusBarShown = true;
  }
}

function updateStatusBar() {
  if (!statusBarItem) return;

  if (telemetryState && telemetryState.engineTier === 'none') {
    setStatusCommand('antigravity.setSqlitePath');
    setStatusText('$(error) Antigravity: reader unavailable');
    setStatusTooltip('Database reader not found. Click to set sqlite3 path.');
    setStatusBackgroundColor(new vscode.ThemeColor('statusBarItem.errorBackground'));
    ensureStatusBarShown();
    return;
  }

  setStatusCommand('antigravity.showMenu');
  const active = getActiveConversation();
  if (!active || !active.stats) {
    setStatusText('Antigravity: Idle');
    const isFiltered = getConfig().workspaceFilter === 'current' && getCurrentWorkspaceFolders().length > 0;
    setStatusTooltip(isFiltered
      ? `No active conversation found for workspace "${getCurrentWorkspaceName()}". Click to open menu.`
      : 'No active conversation found. Click to open menu.');
    setStatusBackgroundColor(undefined);
    ensureStatusBarShown();
    return;
  }

  const s = active.stats;
  const rawTitle = (active.title || 'Chat').trim();
  const firstWord = rawTitle.split(/\s+/)[0] || 'Chat';
  const shortTitle = firstWord.length > 16 ? firstWord.substring(0, 14) + '..' : firstWord;

  const contextLimit = (s && s.contextLimit) || 256_000;
  const currentContext = (s && (s.currentContext != null ? s.currentContext : s.contextTokens)) || 0;
  const freeTokens = Math.max(0, contextLimit - currentContext);
  const contextPct = Math.min(100, Math.round((currentContext / contextLimit) * 100));
  const shortContext = formatTokens(currentContext);
  const limitStr = formatTokens(contextLimit);
  const warmPct = (s.warmCacheRate != null && s.warmCacheRate !== '') ? s.warmCacheRate : (s.cacheHitRate || '0.0');
  const isAnthropic = /claude|sonnet|opus/i.test((s && s.modelName) || '');
  const warmWindowMs = isAnthropic ? 300_000 : 1_800_000;
  const isLiveWarm = Boolean(active.mtimeMs && (Date.now() - active.mtimeMs) <= warmWindowMs);
  const statusCachePct = isLiveWarm ? warmPct : '0';
  const compactQuota = getCompactStatusQuotaText(telemetryState.quota, (s && s.modelName) || '');
  const quotaSuffix = compactQuota ? ` · ${compactQuota}` : '';

  // Status Bar Text: compact, actionable telemetry (Title | Context | Cache | Quota)
  setStatusText(`${shortTitle} | ${shortContext} (${contextPct}%) · ${statusCachePct}% cache${quotaSuffix}`);

  // Native status bar styling (no background coloring based on context)
  setStatusBackgroundColor(undefined);

  // Markdown Tooltip: compact, clutter-free layout
  const filledBlocks = Math.min(12, Math.round((currentContext / contextLimit) * 12));
  const emptyBlocks = 12 - filledBlocks;
  const progressBar = '█'.repeat(filledBlocks) + '─'.repeat(emptyBlocks);

  const md = new vscode.MarkdownString('', true);
  md.supportThemeIcons = true;
  // Only our own registered commands may be invoked from the tooltip.
  md.isTrusted = {
    enabledCommands: ['antigravity.showMenu', 'antigravity.openDashboard', 'antigravity.refresh']
  };

  const wsBadge = active.workspaceName ? ` \`[${active.workspaceName}]\`` : '';
  const agentPrefix = active.isSubagent ? `$(hubot) [${active.agentName || 'subagent'}] ` : '';
  const sourceName = active.source === 'cli' ? 'Antigravity CLI' : 'Antigravity IDE';
  const quotaSummary = formatStatusQuotaSummary(telemetryState.quota, (s && s.modelName) || '');

  md.appendMarkdown(`**${agentPrefix}${active.title}**\n\n`);
  if (sourceName) {
    md.appendMarkdown(`* **Source:** ${sourceName}${wsBadge}\n`);
  }
  md.appendMarkdown(`* **Context Usage:** \`${shortContext} / ${limitStr}\` (${contextPct}% · ${formatTokens(freeTokens)} left)\n`);
  md.appendMarkdown(`* **Window Meter:** \`[${progressBar}]\`\n`);
  if (quotaSummary) {
    md.appendMarkdown(`* **Quota:** ${quotaSummary}\n`);
  }
  const lastTurnNote = s.lastTurnCachePct != null ? ` · Last: ${s.lastTurnCachePct}%` : '';
  md.appendMarkdown(`* **Cache Read:** **${formatTokens(s.totalCached)}** (Warm: ${warmPct}%${lastTurnNote})\n`);
  md.appendMarkdown(`* **Uncached Input:** **${formatTokens(s.totalNonCached)}** (fresh prompt)\n`);
  md.appendMarkdown(`* **Model Output:** **${formatTokens(s.totalOutput)}** tokens\n\n`);
  md.appendMarkdown(`---\n`);
  md.appendMarkdown(`[$(graph) Dashboard](command:antigravity.openDashboard) &nbsp;•&nbsp; [$(sync) Refresh](command:antigravity.refresh) &nbsp;•&nbsp; [$(list-unordered) Menu](command:antigravity.showMenu) &nbsp;•&nbsp; [$(heart) Sponsor](https://github.com/sponsors/harshmann10)`);

  setStatusTooltip(md);
  ensureStatusBarShown();
}

async function promptSetSqlitePath() {
  const current = getConfig().sqlitePath;
  const input = await vscode.window.showInputBox({
    prompt: 'Enter the full path to the sqlite3 CLI executable (leave empty for auto-detect)',
    value: current || '',
    placeHolder: 'C:\\path\\to\\sqlite3.exe'
  });
  if (input !== undefined) {
    const trimmed = input.trim();
    await vscode.workspace.getConfiguration('antigravity').update('sqlitePath', trimmed, vscode.ConfigurationTarget.Global);
    log(`Updated antigravity.sqlitePath to: ${trimmed || '(auto-detect)'}`);
    setCustomSqlitePath(trimmed);
    vscode.window.showInformationMessage(`Antigravity sqlite3 path updated to: ${trimmed || '(auto-detect)'}`);
    updateTelemetry();
  }
}

async function showMenu() {
  if (telemetryState && telemetryState.engineTier === 'none') {
    const choice = await vscode.window.showQuickPick([
      {
        label: '$(error) Database reader unavailable',
        description: 'Configure path to sqlite3.exe CLI',
        action: 'setSqlitePath'
      },
      {
        label: '$(output) Show Logs',
        description: 'Open Antigravity Telemetry OutputChannel',
        action: 'showLogs'
      }
    ], { placeHolder: 'No telemetry engine available — telemetry unavailable' });
    if (choice) {
      if (choice.action === 'setSqlitePath') promptSetSqlitePath();
      else if (choice.action === 'showLogs') ensureLogChannel().show();
    }
    return;
  }

  const cfg = getConfig();
  const visible = getVisibleConversations(cfg.workspaceFilter);
  const active = selectActiveConversation(visible);
  const activeTitle = active ? active.title : 'No active chat';
  const activeStats = active && active.stats ? active.stats : null;

  const currentContext = activeStats ? formatTokens(activeStats.currentContext) : '0';
  const readTok = activeStats ? formatTokens(activeStats.totalCached) : '0';
  const writeTok = activeStats ? formatTokens(activeStats.totalNonCached) : '0';
  const outTok = activeStats ? formatTokens(activeStats.totalOutput) : '0';
  const convCount = visible.length;
  const recycle = cfg.deleteToRecycleBin;
  const wsFilter = cfg.workspaceFilter;
  const wsName = getCurrentWorkspaceName();
  const filterDesc = wsFilter === 'current' && wsName ? ` (${wsName})` : '';

  const items = [
    {
      label: `$(pulse) Active: ${activeTitle}`,
      description: `Context: ${currentContext} · Read: ${readTok} · Write: ${writeTok} · Output: ${outTok}`,
      action: 'activeDetail'
    },
    {
      label: '$(graph) Open Full Visual Dashboard',
      description: 'Spacious editor tab with live SVG charts & context timeline',
      action: 'openDashboard'
    },
    {
      label: `$(history) Browse Past Conversations (${convCount} sessions${filterDesc})...`,
      description: `Search and inspect previous chat telemetry${filterDesc ? ` in ${wsName}` : ''}`,
      action: 'browseHistory'
    },
    {
      label: recycle ? '$(trash) Delete a Conversation (Move to Recycle Bin)...' : '$(trash) Delete a Conversation (Free Disk Space)...',
      description: recycle ? 'Remove a conversation — its files go to the Recycle Bin' : 'Permanently wipe a conversation and all its stored files',
      action: 'deleteConv'
    }
  ];

  const host = getDetectedEditorEnvironment();
  const currentSourceSetting = cfg.dataSource;
  const activeSourceName = currentSourceSetting === 'auto'
    ? `Auto (${host === 'ide' ? 'Antigravity IDE' : 'Antigravity Extension'})`
    : (currentSourceSetting === 'cli' ? 'Antigravity CLI' : (currentSourceSetting === 'ide' ? 'Antigravity IDE' : 'All Sources (Merged)'));

  items.push({
    label: `$(database) Data Source: ${activeSourceName}...`,
    description: 'Switch data source between Auto, CLI, IDE, or All Sources',
    action: 'switchDataSource'
  });

  items.push({
    label: '$(gear) Configure sqlite3 Path...',
    description: cfg.sqlitePath ? `Current: ${cfg.sqlitePath}` : 'Auto-detecting from system PATH and common locations',
    action: 'setSqlitePath'
  });

  const cacheActive = cfg.enableCache;
  items.push({
    label: `$(archive) Persistent Startup Cache: ${cacheActive ? 'Enabled' : 'Disabled'}`,
    description: cacheActive ? 'Sub-50ms instant startup cache is active. Click to disable.' : 'Persistent cache disabled (fresh scan on startup). Click to enable.',
    action: 'toggleCache'
  });

  items.push({
    label: '$(sync) Refresh Telemetry Now',
    description: 'Re-scan local databases for latest turn data',
    action: 'refresh'
  });

  const selected = await vscode.window.showQuickPick(items, {
    placeHolder: 'Antigravity Telemetry: Select an option'
  });

  if (!selected) return;

  if (selected.action === 'openDashboard') {
    openDashboard();
  } else if (selected.action === 'refresh') {
    updateTelemetry({ forceScan: true, forcePost: true });
    vscode.window.showInformationMessage('Antigravity Telemetry refreshed.');
  } else if (selected.action === 'activeDetail') {
    openDashboard(active ? active.id : null);
  } else if (selected.action === 'browseHistory') {
    showHistoryPicker();
  } else if (selected.action === 'deleteConv') {
    promptDeleteConversation();
  } else if (selected.action === 'switchDataSource') {
    promptSwitchDataSource();
  } else if (selected.action === 'setSqlitePath') {
    promptSetSqlitePath();
  } else if (selected.action === 'toggleCache') {
    const nextVal = !getConfig().enableCache;
    await vscode.workspace.getConfiguration('antigravity').update('enableCache', nextVal, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`Antigravity persistent cache ${nextVal ? 'enabled' : 'disabled'}.`);
  }
}

async function promptSwitchDataSource() {
  const current = getConfig().dataSource;
  const host = getDetectedEditorEnvironment();
  const options = [
    {
      label: `${current === 'auto' ? '$(check) ' : ''}Auto (Active Editor & Active CLI)`,
      description: 'Automatically loads Antigravity IDE and matching or running CLI sessions',
      value: 'auto'
    },
    {
      label: `${current === 'cli' ? '$(check) ' : ''}Antigravity CLI`,
      description: 'Show conversations from Antigravity CLI terminal sessions (~/.gemini/antigravity-cli)',
      value: 'cli'
    },
    {
      label: `${current === 'ide' ? '$(check) ' : ''}Antigravity IDE`,
      description: 'Show conversations from Antigravity IDE (~/.gemini/antigravity)',
      value: 'ide'
    },
    {
      label: `${current === 'all' ? '$(check) ' : ''}All Sources (Merged)`,
      description: 'Merge conversations from all sources (Antigravity IDE and CLI)',
      value: 'all'
    }
  ];

  const picked = await vscode.window.showQuickPick(options, {
    placeHolder: 'Select Antigravity Telemetry Data Source'
  });

  if (picked) {
    await vscode.workspace.getConfiguration('antigravity').update('dataSource', picked.value, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`Antigravity Telemetry data source set to: ${picked.label.replace('$(check) ', '')}`);
    updateTelemetry();
  }
}

async function showHistoryPicker() {
  const convs = getVisibleConversations();
  if (!convs || convs.length === 0) {
    const wsName = getCurrentWorkspaceName();
    vscode.window.showInformationMessage(
      wsName ? `No Antigravity conversations found for workspace "${wsName}".` : 'No Antigravity conversations found.'
    );
    return;
  }

  const active = getActiveConversation();
  const hasMultiple = new Set(convs.map(x => x.source).filter(Boolean)).size > 1;
  const items = convs.map(c => {
    const s = c.stats;
    const isAct = active && active.id === c.id;
    const badge = isAct ? ' (ACTIVE)' : '';
    const wsBadge = c.workspaceName ? ` [${c.workspaceName}]` : '';
    const dateStr = c.lastModified ? new Date(c.lastModified).toLocaleString() : '';
    const srcPrefix = hasMultiple && c.source ? (c.source === 'cli' ? '[CLI] ' : (c.source === 'ide' ? '[IDE] ' : '[Ext] ')) : '';

    const prefix = c.isSubagent ? `[${c.agentName || 'subagent'}] ` : '';
    const icon = c.isSubagent ? '$(hubot)' : (c.source === 'cli' ? '$(terminal)' : '$(comment-discussion)');

    return {
      label: `${icon} ${srcPrefix}${prefix}${c.title || 'Untitled'}${wsBadge}${badge}`,
      description: `${formatTokens(s ? s.grandTotal : 0)} tok · ${s ? s.cacheHitRate : 0}% cache · ${s ? s.calls : 0} calls`,
      detail: `Peak Context: ${formatTokens(s ? s.peakContext : 0)} | Last Active: ${dateStr}`,
      convId: c.id
    };
  });

  const selected = await vscode.window.showQuickPick(items, {
    placeHolder: 'Search conversation history by title, ID, or tokens...'
  });

  if (selected) {
    openDashboard(selected.convId);
  }
}

async function promptDeleteConversation() {
  const convs = getVisibleConversations();
  if (!convs || convs.length === 0) {
    const wsName = getCurrentWorkspaceName();
    vscode.window.showInformationMessage(
      wsName ? `No Antigravity conversations found for workspace "${wsName}".` : 'No Antigravity conversations found.'
    );
    return;
  }

  const active = getActiveConversation();
  const hasMultiple = new Set(convs.map(x => x.source).filter(Boolean)).size > 1;
  const items = convs.map(c => {
    const s = c.stats;
    const isAct = active && active.id === c.id;
    const badge = isAct ? ' (ACTIVE)' : '';
    const wsBadge = c.workspaceName ? ` [${c.workspaceName}]` : '';
    const dateStr = c.lastModified ? new Date(c.lastModified).toLocaleString() : '';
    const srcPrefix = hasMultiple && c.source ? (c.source === 'cli' ? '[CLI] ' : (c.source === 'ide' ? '[IDE] ' : '[Ext] ')) : '';
    const prefix = c.isSubagent ? `[${c.agentName || 'subagent'}] ` : '';

    return {
      label: `$(trash) ${srcPrefix}${prefix}${c.title || 'Untitled'}${wsBadge}${badge}`,
      description: `${c.storageMB} MB · ${formatTokens(s ? s.grandTotal : 0)} tok`,
      detail: `ID: ${c.id} | Last Active: ${dateStr}`,
      convId: c.id,
      convTitle: c.title
    };
  });

  const selected = await vscode.window.showQuickPick(items, {
    placeHolder: 'Select a conversation to permanently delete and free disk space...'
  });

  if (!selected) return;

  const recycle = getConfig().deleteToRecycleBin;
  const confirm = await vscode.window.showWarningMessage(
    `Delete "${selected.convTitle || selected.convId}"?\n` +
    `This removes its database, brain transcripts, artifacts and summary records.` +
    (recycle ? ` Files are moved to the ${TRASH_LABEL} so you can restore them.` : ' This cannot be undone.'),
    { modal: true },
    recycle ? `Move to ${TRASH_LABEL}` : 'Delete Permanently'
  );

  if (confirm) {
    try {
      const delConv = telemetryState.conversations.find(c => c.id === selected.convId);
      const res = await deleteConversation(selected.convId, { recycleBin: recycle, rootDir: delConv ? delConv.rootDir : undefined });
      await reportDeleteResult(res, selected.convTitle, recycle);
      updateTelemetry();
    } catch (err) {
      vscode.window.showErrorMessage(`Failed to delete conversation: ${err.message}`);
    }
  }
}

function openDashboard(selectedConvId) {
  const active = getActiveConversation();
  const targetId = selectedConvId || activeWebviewConvId || (active ? active.id : (telemetryState.conversations[0] ? telemetryState.conversations[0].id : ''));
  activeWebviewConvId = targetId;

  if (currentPanel) {
    currentPanel.reveal(vscode.ViewColumn.Active);
    currentPanel.webview.postMessage({
      type: 'telemetryUpdate',
      data: prepareConversationsForWebview(telemetryState.conversations, targetId, getWebviewPayloadOptions()),
      activeId: active ? active.id : null,
      selectedId: selectedConvId || targetId || null,
      dataSource: getConfig().dataSource,
      workspaceFilter: getConfig().workspaceFilter,
      currentWorkspaceName: getCurrentWorkspaceName(),
      currentWorkspacePaths: getCurrentWorkspaceFolders(),
      quota: telemetryState.quota || null,
      engineTier: telemetryState.engineTier || 'node-sqlite',
      catalogAvailable: telemetryState.catalogAvailable !== false
    });
    return;
  }

  const mediaRoot = extensionUri ? vscode.Uri.joinPath(extensionUri, 'media') : null;

  currentPanel = vscode.window.createWebviewPanel(
    'antigravityTelemetry',
    'Antigravity Token Intelligence',
    vscode.ViewColumn.Active,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: mediaRoot ? [mediaRoot] : []
    }
  );

  if (mediaRoot) {
    currentPanel.iconPath = vscode.Uri.joinPath(mediaRoot, 'icon.png');
  }

  currentPanel.onDidChangeViewState(e => {
    if (e.webviewPanel.visible) {
      updateTelemetry({ forcePost: true });
    }
  });

  const cssUri = mediaRoot ? currentPanel.webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, 'dashboard.css')).toString() : '';
  const iconUri = mediaRoot ? currentPanel.webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, 'icon.png')).toString() : '';
  const nonce = Date.now().toString(36) + Math.random().toString(36).slice(2);

  const pkgVersion = (extensionContext && extensionContext.extension && extensionContext.extension.packageJSON ? extensionContext.extension.packageJSON.version : '') || (() => { try { return require('./package.json').version; } catch (_) { return ''; } })();

  currentPanel.webview.html = getDashboardHtml(
    prepareConversationsForWebview(telemetryState.conversations, targetId, getWebviewPayloadOptions()),
    targetId,
    {
      cssUri,
      iconUri,
      nonce,
      version: pkgVersion,
      cspSource: currentPanel.webview.cspSource,
      deleteToRecycleBin: getConfig().deleteToRecycleBin,
      dataSource: getConfig().dataSource,
      workspaceFilter: getConfig().workspaceFilter,
      currentWorkspaceName: getCurrentWorkspaceName(),
      currentWorkspacePaths: getCurrentWorkspaceFolders(),
      quota: telemetryState.quota || null,
      engineTier: telemetryState.engineTier || 'node-sqlite',
      catalogAvailable: telemetryState.catalogAvailable !== false
    }
  );

  currentPanel.webview.onDidReceiveMessage(async message => {
    if (message.command === 'deleteConversation') {
      const { conversationId, title } = message;
      const recycle = getConfig().deleteToRecycleBin;
      try {
        const delConv = telemetryState.conversations.find(c => c.id === conversationId);
        const res = await deleteConversation(conversationId, { recycleBin: recycle, rootDir: delConv ? delConv.rootDir : undefined });
        await reportDeleteResult(res, title, recycle);
        updateTelemetry();
      } catch (err) {
        vscode.window.showErrorMessage(`Failed to delete conversation: ${err.message}`);
      }
    } else if (message.command === 'deleteConversations' && Array.isArray(message.conversationIds)) {
      const recycle = getConfig().deleteToRecycleBin;
      let totalFreed = 0;
      let deletedCount = 0;
      const failures = [];
      for (const id of message.conversationIds) {
        try {
          const delConvB = telemetryState.conversations.find(c => c.id === id);
          const res = await deleteConversation(id, { recycleBin: recycle, rootDir: delConvB ? delConvB.rootDir : undefined });
          totalFreed += (res && res.freedBytes) || 0;
          if (res && res.success && res.deletedItems && res.deletedItems.length > 0) deletedCount++;
          if (res && Array.isArray(res.failures)) failures.push(...res.failures);
        } catch (err) {
          failures.push({ path: id, reason: err.message });
        }
      }
      const mb = (totalFreed / (1024 * 1024)).toFixed(1);
      if (failures.length === 0) {
        vscode.window.showInformationMessage(
          recycle
            ? `Moved ${deletedCount} conversation(s) to the ${TRASH_LABEL} (${mb} MB recoverable).`
            : `Permanently deleted ${deletedCount} conversation(s) (freed ${mb} MB).`
        );
      } else {
        vscode.window.showWarningMessage(`Batch clean finished (${deletedCount} cleaned, ${mb} MB freed) with ${failures.length} error(s): ${failures[0].reason}`);
      }
      updateTelemetry();
    } else if (message.command === 'setSqlitePath') {
      promptSetSqlitePath();
    } else if (message.command === 'refresh') {
      updateTelemetry({ forceScan: true, forcePost: true });
    } else if (message.command === 'setDataSource') {
      const allowed = ['auto', 'ide', 'cli', 'all'];
      if (allowed.includes(message.dataSource)) {
        setDataSource(message.dataSource);
        await vscode.workspace.getConfiguration('antigravity').update('dataSource', message.dataSource, vscode.ConfigurationTarget.Global);
        updateTelemetry();
      }
    } else if (message.command === 'openFile') {
      const { filePath } = message;
      if (filePath && typeof filePath === 'string') {
        try {
          let uri;
          if (filePath.startsWith('file://')) {
            uri = vscode.Uri.parse(filePath);
          } else {
            let targetPath = filePath;
            if (!path.isAbsolute(targetPath) && vscode.workspace.workspaceFolders) {
              for (const folder of vscode.workspace.workspaceFolders) {
                const candidate = path.resolve(folder.uri.fsPath, targetPath);
                if (fs.existsSync(candidate)) {
                  targetPath = candidate;
                  break;
                }
              }
              if (!path.isAbsolute(targetPath) && vscode.workspace.workspaceFolders.length > 0) {
                targetPath = path.resolve(vscode.workspace.workspaceFolders[0].uri.fsPath, targetPath);
              }
            }
            uri = vscode.Uri.file(targetPath);
          }
          vscode.workspace.openTextDocument(uri).then(doc => {
            vscode.window.showTextDocument(doc);
          }, () => {
            return vscode.commands.executeCommand('vscode.open', uri);
          }).then(null, err => {
            const msg = err && err.message ? err.message : String(err || 'File could not be opened');
            vscode.window.showWarningMessage(`Could not open file "${filePath}": ${msg}`);
          });
        } catch (err) {
          vscode.window.showWarningMessage(`Invalid file path: ${filePath}`);
        }
      }
    } else if (message.command === 'selectConversation') {
      activeWebviewConvId = message.conversationId;
    } else if (message.command === 'getTimeline') {
      activeWebviewConvId = message.conversationId;
      const conv = telemetryState.conversations.find(c => c.id === message.conversationId);
      const timeline = (conv && conv.stats && conv.stats.contextTimeline) ? conv.stats.contextTimeline : [];
      const activity = (conv && conv.stats && conv.stats.activity) ? conv.stats.activity : null;
      const cacheMissForensics = (conv && conv.stats && conv.stats.cacheMissForensics) ? conv.stats.cacheMissForensics : [];
      const contextBreakdown = (conv && conv.stats && conv.stats.contextBreakdown) ? conv.stats.contextBreakdown : null;
      if (currentPanel) {
        currentPanel.webview.postMessage({
          type: 'timelineData',
          conversationId: message.conversationId,
          timeline,
          activity,
          cacheMissForensics,
          contextBreakdown
        });
      }
    }
  });

  currentPanel.onDidDispose(() => {
    currentPanel = null;
    activeWebviewConvId = null;
  });
}

function activate(context) {
  extensionUri = context.extensionUri;
  extensionContext = context;

  // Auto-migrate legacy dataSource settings ('extension' -> 'auto', 'both' -> 'all')
  try {
    const rawConfig = vscode.workspace.getConfiguration('antigravity');
    const inspected = rawConfig.inspect('dataSource');
    if (inspected) {
      if (inspected.globalValue === 'extension') {
        rawConfig.update('dataSource', 'auto', vscode.ConfigurationTarget.Global);
      } else if (inspected.globalValue === 'both') {
        rawConfig.update('dataSource', 'all', vscode.ConfigurationTarget.Global);
      }
      if (inspected.workspaceValue === 'extension') {
        rawConfig.update('dataSource', 'auto', vscode.ConfigurationTarget.Workspace);
      } else if (inspected.workspaceValue === 'both') {
        rawConfig.update('dataSource', 'all', vscode.ConfigurationTarget.Workspace);
      }
    }
  } catch { }

  // Restore persistent telemetry cache from local extension storage (< 50ms, 0 network bytes)
  try {
    restoreCacheFromDisk();
  } catch (err) {
    log(`Failed to load persistent telemetry cache: ${err.message}`);
  }

  // Create Status Bar Item
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = 'antigravity.showMenu';
  statusBarItem.name = 'Antigravity Telemetry';
  context.subscriptions.push(statusBarItem);

  // Register Commands
  context.subscriptions.push(
    vscode.commands.registerCommand('antigravity.showMenu', showMenu),
    vscode.commands.registerCommand('antigravity.openDashboard', () => openDashboard()),
    vscode.commands.registerCommand('antigravity.refresh', () => {
      updateTelemetry({ forceScan: true, forcePost: true });
      vscode.window.showInformationMessage('Antigravity Telemetry refreshed.');
    }),
    vscode.commands.registerCommand('antigravity.deleteConversation', promptDeleteConversation),
    vscode.commands.registerCommand('antigravity.setSqlitePath', promptSetSqlitePath),
    vscode.commands.registerCommand('antigravity.showLogs', () => ensureLogChannel().show())
  );

  // Initial read
  updateTelemetry();

  function setupWatchers() {
    for (const w of activeWatchers) {
      try { w.close(); } catch { }
    }
    activeWatchers = [];

    const roots = getInstallationRoots(getConfig().dataSource, getDetectedEditorEnvironment());
    const ds = getConfig().dataSource;
    if ((ds === 'auto' || ds === 'all' || ds === 'cli') && !roots.some(r => r.id === 'cli')) {
      const cliRoots = getInstallationRoots('cli');
      if (cliRoots.length > 0) {
        roots.push(cliRoots[0]);
      }
    }

    for (const root of roots) {
      // Conversation databases change on every turn. If Antigravity keeps a WAL open the write
      // lands in <id>.db-wal, so match the whole file family rather than only ".db".
      if (fs.existsSync(root.convDir)) {
        let dbDebounce = null;
        try {
          const w = fs.watch(root.convDir, (eventType, filename) => {
            if (filename && !/\.db(-wal|-shm|-journal)?$/.test(filename)) return;
            clearTimeout(dbDebounce);
            dbDebounce = setTimeout(() => updateTelemetry(), 400);
          });
          activeWatchers.push(w);
        } catch (err) {
          log(`Watcher error on ${root.convDir}: ${err.message}`);
        }
      }

      // The catalog db carries titles, step counts and the killed flag.
      if (root.summariesDb && fs.existsSync(root.antigravityDir)) {
        let summaryDebounce = null;
        try {
          const sw = fs.watch(root.antigravityDir, (eventType, filename) => {
            if (filename && path.basename(filename) !== path.basename(root.summariesDb)) return;
            clearTimeout(summaryDebounce);
            summaryDebounce = setTimeout(() => updateTelemetry(), 600);
          });
          activeWatchers.push(sw);
        } catch (err) {
          log(`Watcher error on ${root.antigravityDir}: ${err.message}`);
        }
      }

    }

    // Watch ~/.gemini/antigravity-cli for quota_cache.json updates when CLI is active
    const cliQuotaDir = path.join(os.homedir(), '.gemini', 'antigravity-cli');
    if (fs.existsSync(cliQuotaDir)) {
      let quotaDebounce = null;
      try {
        const qw = fs.watch(cliQuotaDir, (eventType, filename) => {
          if (filename && path.basename(filename) !== 'quota_cache.json') return;
          clearTimeout(quotaDebounce);
          quotaDebounce = setTimeout(() => updateTelemetry({ forcePost: true }), 400);
        });
        activeWatchers.push(qw);
      } catch (err) {
        log(`Watcher error on ${cliQuotaDir}: ${err.message}`);
      }
    }
  }

  setupWatchers();

  context.subscriptions.push({
    dispose: () => {
      for (const w of activeWatchers) {
        try { w.close(); } catch { }
      }
      activeWatchers = [];
    }
  });

  // Polling heartbeat: only while the window is focused (the watcher still covers changes
  // made from the Antigravity window), and refresh as soon as focus comes back.
  refreshTimer = setInterval(() => {
    if (!vscode.window.state.focused) return;
    updateTelemetry();
  }, 10000);

  context.subscriptions.push(
    { dispose: () => clearInterval(refreshTimer) },
    vscode.window.onDidChangeWindowState(state => {
      if (state.focused) updateTelemetry();
    }),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('antigravity.workspaceFilter') && currentPanel) {
        currentPanel.webview.postMessage({
          type: 'workspaceFilterConfigUpdate',
          workspaceFilter: getConfig().workspaceFilter
        });
      }
      if (e.affectsConfiguration('antigravity.deleteToRecycleBin') && currentPanel) {
        currentPanel.webview.postMessage({
          type: 'deleteConfigUpdate',
          deleteToRecycleBin: getConfig().deleteToRecycleBin
        });
      }
      if (e.affectsConfiguration('antigravity.sqlitePath')) {
        setCustomSqlitePath(getConfig().sqlitePath);
      }
      if (e.affectsConfiguration('antigravity.enableCache')) {
        const enabled = getConfig().enableCache;
        if (!enabled) {
          const filePath = getCacheFilePath();
          if (filePath && fs.existsSync(filePath)) {
            try { fs.unlinkSync(filePath); } catch { }
          }
        } else {
          scheduleSaveCache();
        }
      }
      if (e.affectsConfiguration('antigravity.dataSource')) {
        setupWatchers();
        updateTelemetry({ forcePost: true });
      } else if (e.affectsConfiguration('antigravity')) {
        updateTelemetry();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      updateTelemetry();
    })
  );
}

function deactivate() {
  flushCacheToDisk();
  for (const w of activeWatchers) {
    try { w.close(); } catch { }
  }
  activeWatchers = [];
  if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
  if (logChannel) { logChannel.dispose(); logChannel = null; }
}

module.exports = {
  activate,
  deactivate
};

