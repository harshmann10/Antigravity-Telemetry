#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

// Attempt to import the data engine
let telemetryReader = null;
try {
  telemetryReader = require('../telemetryReader.js');
} catch (e) {
  // Graceful fallback if relative path varies
}

/* ------------------------------------------------------------------ */
/*  ANSI Colors & Styling (Zero Dependencies)                         */
/* ------------------------------------------------------------------ */

const isColorSupported = !process.env.NO_COLOR && (process.stdout.isTTY || process.env.TERM);

const c = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  italic: '\x1b[3m',
  underline: '\x1b[4m',

  // Basic foregrounds
  black: '\x1b[30m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
  gray: '\x1b[90m',

  // Bright / true colors
  emerald: '\x1b[38;5;48m',
  sky: '\x1b[38;5;75m',
  amber: '\x1b[38;5;214m',
  purple: '\x1b[38;5;141m',
  zinc: '\x1b[38;5;244m'
};

function colorize(colorCode, text) {
  if (!isColorSupported) return String(text);
  return colorCode + text + c.reset;
}

const color = {
  bold: (t) => colorize(c.bold, t),
  dim: (t) => colorize(c.dim, t),
  green: (t) => colorize(c.green, t),
  emerald: (t) => colorize(c.emerald, t),
  cyan: (t) => colorize(c.cyan, t),
  sky: (t) => colorize(c.sky, t),
  yellow: (t) => colorize(c.yellow, t),
  amber: (t) => colorize(c.amber, t),
  red: (t) => colorize(c.red, t),
  blue: (t) => colorize(c.blue, t),
  purple: (t) => colorize(c.purple, t),
  magenta: (t) => colorize(c.magenta, t),
  gray: (t) => colorize(c.gray, t),
  zinc: (t) => colorize(c.zinc, t)
};

/**
 * Strips ANSI escape codes to accurately measure terminal visual string width.
 */
function stripAnsi(str) {
  if (typeof str !== 'string') return '';
  return str.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
}

/**
 * Formats a raw number of tokens into a readable string (e.g. 72.8k, 1.2M).
 */
function formatTok(num) {
  if (!num || isNaN(num)) return '0';
  const val = Number(num);
  if (val >= 1000000) {
    const m = (val / 1000000).toFixed(1);
    return (m.endsWith('.0') ? m.slice(0, -2) : m) + 'M';
  }
  if (val >= 1000) {
    const k = (val / 1000).toFixed(1);
    return (k.endsWith('.0') ? k.slice(0, -2) : k) + 'k';
  }
  return val.toLocaleString();
}

/**
 * Formats remaining quota time into a human-readable duration (e.g. 42m, 1h 15m).
 * When `updatedAt` (epoch ms) is provided, subtracts elapsed time ONLY for relative durations
 * (`<= 1e9` seconds), never for absolute timestamps (`> 1e9` or ISO date strings).
 */
function formatResetTime(val, updatedAt = 0) {
  if (val === null || val === undefined || val === '') return '';
  let seconds = 0;
  const elapsedSecs = (typeof updatedAt === 'number' && updatedAt > 0)
    ? Math.max(0, Math.floor((Date.now() - updatedAt) / 1000))
    : 0;

  if (typeof val === 'number') {
    if (val <= 0) return 'now';
    // If epoch timestamp in ms
    if (val > 1000000000000) {
      seconds = Math.max(0, Math.floor((val - Date.now()) / 1000));
    } else if (val > 1000000000) {
      // Epoch timestamp in seconds
      seconds = Math.max(0, Math.floor(val - Date.now() / 1000));
    } else {
      // Direct duration in seconds
      seconds = Math.max(0, Math.floor(val) - elapsedSecs);
    }
  } else if (typeof val === 'string') {
    const trimmed = val.trim();
    // Check if numeric string first (e.g. "2520" or "0") to avoid Date.parse('2520') matching year 2520
    if (/^\d+$/.test(trimmed)) {
      const num = parseInt(trimmed, 10);
      if (num <= 0) return 'now';
      if (num > 1000000000000) {
        seconds = Math.max(0, Math.floor((num - Date.now()) / 1000));
      } else if (num > 1000000000) {
        seconds = Math.max(0, Math.floor(num - Date.now() / 1000));
      } else {
        seconds = Math.max(0, num - elapsedSecs);
      }
    } else {
      const parsed = Date.parse(trimmed);
      if (!isNaN(parsed)) {
        seconds = Math.max(0, Math.floor((parsed - Date.now()) / 1000));
      }
    }
  }

  if (seconds <= 0) return 'now';
  const mins = Math.floor(seconds / 60);
  const hours = Math.floor(mins / 60);
  const remainingMins = mins % 60;

  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
  }
  if (hours > 0) {
    return remainingMins > 0 ? `${hours}h ${remainingMins}m` : `${hours}h`;
  }
  return `${mins}m`;
}

/**
 * Extracts normalized quota percentage, reset countdown, and optional weekly % from
 * either flat quota objects or agy's bucketed schema (`gemini-5h`, `gemini-weekly`, `3p-5h`, `3p-weekly`).
 */
const { selectQuotaBuckets } = require('../lsClient');

function extractQuotaSnapshot(quotaObj, modelName = '') {
  if (!quotaObj || typeof quotaObj !== 'object') return null;
  const updatedAt = typeof quotaObj.updated_at === 'number' ? quotaObj.updated_at : 0;

  const { primary, weekly } = selectQuotaBuckets(quotaObj, modelName);
  if (!primary || (primary.remaining_fraction == null && primary.remaining_percentage == null)) {
    return null;
  }

  const pct = primary.remaining_fraction != null
    ? Math.round(Number(primary.remaining_fraction) * 100)
    : Math.round(Number(primary.remaining_percentage));
  const reset = formatResetTime(primary.reset_time || primary.reset_in_seconds || primary.reset_seconds, updatedAt);

  let weeklyPct = null;
  if (weekly && (weekly.remaining_fraction != null || weekly.remaining_percentage != null)) {
    const wk = weekly.remaining_fraction != null
      ? Math.round(Number(weekly.remaining_fraction) * 100)
      : Math.round(Number(weekly.remaining_percentage));
    if (wk < 100 && wk !== pct) {
      weeklyPct = wk;
    }
  }

  return { pct, reset, weeklyPct };
}

/**
 * Generates a Unicode progress bar.
 * @param {number} pct - 0 to 100
 * @param {number} width - character width
 * @param {'blocks'|'shaded'} style - 'blocks' (▰/▱) or 'shaded' (█/░)
 */
function formatProgressBar(pct, width = 10, style = 'blocks') {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  const filledCount = Math.round((p / 100) * width);
  const emptyCount = Math.max(0, width - filledCount);

  if (style === 'ascii') {
    const filled = '='.repeat(filledCount);
    const empty = '-'.repeat(emptyCount);
    return `[${filled}${empty}]`;
  }

  if (style === 'blocks') {
    const filled = '▰'.repeat(filledCount);
    const empty = '▱'.repeat(emptyCount);
    let barColor = color.emerald;
    if (p > 85) barColor = color.red;
    else if (p > 60) barColor = color.amber;
    return barColor(filled) + color.gray(empty);
  }

  // Shaded block style (████░░░░)
  const filled = '█'.repeat(filledCount);
  const empty = '░'.repeat(emptyCount);
  let barColor = color.emerald;
  if (p > 85) barColor = color.red;
  else if (p > 60) barColor = color.amber;
  return barColor(filled) + color.zinc(empty);
}

/* ------------------------------------------------------------------ */
/*  Quota Cache Storage (Zero-Network Invariant)                       */
/* ------------------------------------------------------------------ */

function getQuotaCachePath() {
  const home = os.homedir();
  const cliDir = path.join(home, '.gemini', 'antigravity-cli');
  return path.join(cliDir, 'quota_cache.json');
}

function saveQuotaCache(quotaObj) {
  if (!quotaObj || typeof quotaObj !== 'object') return;
  try {
    const targetPath = getQuotaCachePath();
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const payload = {
      ...quotaObj,
      updated_at: Date.now()
    };
    fs.writeFileSync(targetPath, JSON.stringify(payload, null, 2), 'utf8');
  } catch (err) {
    // Non-critical, fail silently to protect execution
  }
}

function loadQuotaCache() {
  try {
    const targetPath = getQuotaCachePath();
    if (fs.existsSync(targetPath)) {
      const raw = fs.readFileSync(targetPath, 'utf8');
      const data = JSON.parse(raw);
      // Valid for up to 2 hours
      if (data && data.updated_at && (Date.now() - data.updated_at) < 7200000) {
        return data;
      }
    }
  } catch (err) {
    // Return null on read error
  }
  return null;
}

function getCliTelemetryCachePath(homeDir = os.homedir()) {
  return path.join(homeDir, '.gemini', 'antigravity-cli', 'telemetry-cache.json');
}

function saveCliTelemetryCache(homeDir = os.homedir()) {
  if (!telemetryReader || !telemetryReader.dumpAnalysisCache) return false;
  if (telemetryReader.isCacheDirty && !telemetryReader.isCacheDirty()) return false;
  try {
    const targetPath = getCliTelemetryCachePath(homeDir);
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const dump = telemetryReader.dumpAnalysisCache();
    const tmpPath = path.join(dir, `telemetry-cache.${process.pid}.tmp`);
    fs.writeFileSync(tmpPath, JSON.stringify(dump), 'utf8');
    fs.renameSync(tmpPath, targetPath);
    if (telemetryReader.resetCacheDirty) telemetryReader.resetCacheDirty();
    return true;
  } catch (_) {
    return false;
  }
}

function readRawTelemetryCache(homeDir = os.homedir()) {
  try {
    const extId = 'harshmann.antigravity-telemetry';
    const editorApps = ['Code', 'Code - Insiders', 'Antigravity', 'Cursor', 'Windsurf', 'VSCodium'];
    const possiblePaths = [
      getCliTelemetryCachePath(homeDir),
      path.join(homeDir, '.vscode-server', 'data', 'User', 'globalStorage', extId, 'telemetry-cache.json'),
      path.join(homeDir, '.antigravity-server', 'data', 'User', 'globalStorage', extId, 'telemetry-cache.json')
    ];
    for (const app of editorApps) {
      possiblePaths.push(
        path.join(homeDir, 'AppData', 'Roaming', app, 'User', 'globalStorage', extId, 'telemetry-cache.json'),
        path.join(homeDir, '.config', app, 'User', 'globalStorage', extId, 'telemetry-cache.json'),
        path.join(homeDir, 'Library', 'Application Support', app, 'User', 'globalStorage', extId, 'telemetry-cache.json')
      );
    }

    let bestPath = null;
    let bestMtime = -1;
    for (const p of possiblePaths) {
      try {
        if (!fs.existsSync(p)) continue;
        const st = fs.statSync(p);
        if (st.mtimeMs > bestMtime) {
          bestMtime = st.mtimeMs;
          bestPath = p;
        }
      } catch (_) {}
    }

    if (bestPath) {
      const data = JSON.parse(fs.readFileSync(bestPath, 'utf8'));
      if (data && data.conversations) return data;
    }
  } catch (_) {}
  return null;
}

function countActiveSubagentsFromSummaries(summaries, parentId) {
  if (!summaries || typeof summaries !== 'object' || !parentId) return 0;
  const activeIds = new Set();
  const maps = summaries.map ? [summaries.map] : Object.values(summaries).map(e => e && e.map).filter(Boolean);
  for (const map of maps) {
    for (const [id, item] of Object.entries(map)) {
      if (!item || item.parentConversationId !== parentId) continue;
      const isActive = Boolean(
        item.isRunning ||
        item.notFullyIdle ||
        item.status === 'CASCADE_RUN_STATUS_RUNNING'
      );
      if (isActive) activeIds.add(id);
    }
  }
  return activeIds.size;
}

/**
 * Ultra-fast non-blocking telemetry cache reader for ambient statusline (< 15ms, 0 SQLite queries).
 * When conversationId is provided, strictly matches that session to avoid leaking another chat's metrics.
 */
function loadFastTelemetryCache(conversationId = null, rawDataOverride = null) {
  const data = rawDataOverride || readRawTelemetryCache();
  if (!data || !data.conversations) return null;
  const convList = Object.values(data.conversations);
  if (convList.length === 0) return null;

  if (conversationId) {
    const matched = data.conversations[conversationId];
    return {
      active: matched ? (matched.stats || matched) : null,
      activeEntry: matched || null,
      conversations: convList.map(c => c.stats || c),
      activeSubagentsCount: countActiveSubagentsFromSummaries(data.summaries, conversationId)
    };
  }

  convList.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
  const activeEntry = convList[0];
  const activeId = activeEntry && (activeEntry.id || (activeEntry.stats && activeEntry.stats.id));
  return {
    active: activeEntry.stats || activeEntry,
    activeEntry,
    conversations: convList.map(c => c.stats || c),
    activeSubagentsCount: activeId ? countActiveSubagentsFromSummaries(data.summaries, activeId) : 0
  };
}

function maybeTriggerBackgroundRefresh(conversationId, diskTelemetry, homeDir = os.homedir()) {
  if (!conversationId) return false;
  try {
    const cliDir = path.join(homeDir, '.gemini', 'antigravity-cli');
    const lockPath = path.join(cliDir, '.telemetry-refresh.lock');
    const now = Date.now();
    if (fs.existsSync(lockPath)) {
      const lockStat = fs.statSync(lockPath);
      const age = now - lockStat.mtimeMs;
      let state = '';
      try { state = fs.readFileSync(lockPath, 'utf8').trim(); } catch (_) {}
      if ((state === 'running' && age < 30000) || (state !== 'running' && age < 5000)) {
        return false;
      }
    }

    let needsRefresh = !diskTelemetry || !diskTelemetry.active;
    if (!needsRefresh && diskTelemetry.activeEntry) {
      const dbPath = path.join(cliDir, 'conversations', `${conversationId}.db`);
      const walPath = `${dbPath}-wal`;
      const entry = diskTelemetry.activeEntry;
      if (fs.existsSync(dbPath)) {
        const dbStat = fs.statSync(dbPath);
        if (dbStat.mtimeMs !== entry.mtimeMs || dbStat.size !== entry.size) {
          needsRefresh = true;
        } else if (fs.existsSync(walPath)) {
          const walStat = fs.statSync(walPath);
          const walSig = `${walStat.mtimeMs}:${walStat.size}`;
          if (walSig !== (entry.walSignature || '')) needsRefresh = true;
        }
      }
    }

    if (!needsRefresh) return false;
    if (!fs.existsSync(cliDir)) fs.mkdirSync(cliDir, { recursive: true });
    fs.writeFileSync(lockPath, 'running', 'utf8');
    const { spawn } = require('child_process');
    const child = spawn(process.execPath, [__filename, '--refresh-cache'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.unref();
    return true;
  } catch (_) {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/*  Standard Input Reader (Ultra-Fast for statusLine Hook)             */
/* ------------------------------------------------------------------ */

function parseStdin(timeoutMs = 40) {
  return new Promise((resolve) => {
    // If running in an interactive terminal with no piped data, exit immediately
    if (process.stdin.isTTY) {
      return resolve('');
    }

    let input = '';
    let settled = false;

    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { process.stdin.pause(); } catch (_) {}
      resolve(input.trim());
    };

    const timer = setTimeout(done, timeoutMs);
    if (timer.unref) timer.unref();

    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      input += chunk;
    });

    process.stdin.on('end', done);
    process.stdin.on('error', done);
  });
}

/**
 * Normalizes incoming stdin JSON state payload from agy.
 */
function parseStdinPayload(rawString) {
  if (!rawString || typeof rawString !== 'string') return null;
  try {
    const json = JSON.parse(rawString);
    if (json && typeof json === 'object') {
      return json;
    }
  } catch (e) {
    // Return null on malformed JSON
  }
  return null;
}

/* ------------------------------------------------------------------ */
/*  Mode 1: Ambient Statusline Formatter                              */
/* ------------------------------------------------------------------ */

/**
 * Parses agy v1.5.15+ `AGY_CLI_AUTO_COMPACT_OVERRIDE` env var:
 * supports raw tokens ("700000"), K/M shorthand ("800K", "0.5M"), or percentage ("80%").
 */
function parseCompactOverride(rawVal, modelWindowSize = 0) {
  if (!rawVal || typeof rawVal !== 'string') return null;
  const s = rawVal.trim();
  if (!s) return null;

  let tokens = null;
  const pctMatch = s.match(/^(\d+(?:\.\d+)?)\s*%$/);
  if (pctMatch) {
    const pct = parseFloat(pctMatch[1]);
    const base = modelWindowSize > 0 ? modelWindowSize : 1048576;
    if (pct > 0 && pct <= 100) {
      tokens = Math.round((pct / 100) * base);
    }
  } else {
    const unitMatch = s.match(/^(\d+(?:\.\d+)?)\s*([km])?$/i);
    if (unitMatch) {
      const num = parseFloat(unitMatch[1]);
      const unit = (unitMatch[2] || '').toLowerCase();
      if (num > 0) {
        if (unit === 'm') tokens = Math.round(num * 1000000);
        else if (unit === 'k') tokens = Math.round(num * 1000);
        else tokens = Math.round(num);
      }
    }
  }

  if (!tokens || !Number.isFinite(tokens) || tokens <= 0) return null;
  if (modelWindowSize > 0 && tokens > modelWindowSize) {
    return modelWindowSize;
  }
  return tokens;
}

/**
 * Resolves Antigravity's working compaction ceiling (e.g. 256k for Gemini 3.x, 512k for Gemini 4).
 * Priority: AGY_CLI_AUTO_COMPACT_OVERRIDE > protobuf `contextLimit` > calibrated rawLimit > model default.
 */
function resolveWorkingCeiling(modelName, rawLimit, activeChat = null) {
  const overrideTokens = parseCompactOverride(process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE, rawLimit || 0);
  if (overrideTokens) {
    return overrideTokens;
  }
  const cachedLimit = activeChat && (activeChat.contextLimit || activeChat.ceilingTokens);
  if (cachedLimit && cachedLimit > 0 && cachedLimit < 1000000) {
    const cachedModel = activeChat.modelName || activeChat.model || '';
    const isG4 = /gemini[- ]?4/i.test(modelName || '');
    const cachedIsG4 = /gemini[- ]?4/i.test(cachedModel);
    if (!modelName || !cachedModel || isG4 === cachedIsG4) {
      return cachedLimit;
    }
  }
  if (rawLimit && rawLimit > 0 && rawLimit < 1000000) {
    return rawLimit;
  }
  if (/gemini[- ]?4/i.test(modelName || '')) {
    return 512000;
  }
  return 256000;
}

/**
 * Formats a single-line Powerline-style ANSI string for agy statusLine hook.
 */
function formatStatusline(stdinData = null, diskTelemetry = null, options = {}) {
  try {
    const termWidth = Number((stdinData && stdinData.terminal_width) || (process.stdout && process.stdout.columns) || 0);
    const narrowPane = termWidth > 0 && termWidth < 72;
    const showModel = options.showModel === true; // Default false (avoids duplicating model when stacked)
    const showHeadroom = !narrowPane && options.showHeadroom !== false; // Default true (adds remaining tokens before compaction)
    const style = options.style || 'blocks';
    const separator = options.separator || '  ';

    const activeChat = diskTelemetry && diskTelemetry.activeChat
      ? diskTelemetry.activeChat
      : (diskTelemetry && diskTelemetry.active ? diskTelemetry.active : null);

    let modelName = 'Gemini';
    let usedPct = 0;
    let usedTokens = 0;
    let ceilingTokens = 256000;
    let cacheHitRate = null;
    let lastTurnFresh = 0;
    let compactionsCount = 0;
    let compactedAmount = 0;
    let subagentsCount = 0;
    let quotaPct = null;
    let quotaReset = '';
    let quotaWeeklyPct = null;

    // 1. Extract from stdin payload if available
    if (stdinData) {
      if (stdinData.model) {
        modelName = stdinData.model.display_name || stdinData.model.id || modelName;
      }
      if (stdinData.context_window) {
        const cw = stdinData.context_window;
        usedTokens = cw.total_input_tokens || cw.used_tokens || 0;
        const rawLimit = cw.auto_compact_threshold || cw.compaction_threshold || cw.context_window_size || cw.limit || 0;
        ceilingTokens = resolveWorkingCeiling(modelName, rawLimit, activeChat);
        // Only trust stdin's used_percentage if ceiling wasn't recalibrated or overridden
        usedPct = (cw.used_percentage != null && rawLimit > 0 && rawLimit < 1000000 && ceilingTokens === rawLimit)
          ? Number(cw.used_percentage)
          : Math.min(100, (usedTokens / ceilingTokens) * 100);
      }
      if (stdinData.quota) {
        saveQuotaCache(stdinData.quota);
        const snap = extractQuotaSnapshot(stdinData.quota, modelName);
        if (snap) {
          quotaPct = snap.pct;
          quotaReset = snap.reset;
          quotaWeeklyPct = snap.weeklyPct;
        }
      }
    }

    // 2. Check disk telemetry / cache for enrichment
    if (activeChat) {
      if (!stdinData || !stdinData.model) modelName = activeChat.model || activeChat.modelName || modelName;
      if (!stdinData || !stdinData.context_window) {
        usedTokens = activeChat.currentContext || activeChat.totalNonCached || usedTokens;
        ceilingTokens = resolveWorkingCeiling(modelName, null, activeChat);
        usedPct = Math.min(100, Math.round((usedTokens / ceilingTokens) * 1000) / 10);
      }
      if (cacheHitRate == null) {
        cacheHitRate = activeChat.warmCacheRate ?? activeChat.cacheHitRate ?? null;
      }
      if (Array.isArray(activeChat.contextTimeline) && activeChat.contextTimeline.length >= 2) {
        const tl = activeChat.contextTimeline;
        const prevPt = tl[tl.length - 2];
        const currPt = tl[tl.length - 1];
        const netDelta = (currPt.input || 0) - (prevPt.input || 0);
        lastTurnFresh = (!currPt.isCompacted && netDelta > 0) ? netDelta : 0;
      } else if (activeChat.lastTurn && (activeChat.lastTurn.delta != null || activeChat.lastTurn.contextDelta != null)) {
        const netDelta = activeChat.lastTurn.delta ?? activeChat.lastTurn.contextDelta ?? 0;
        lastTurnFresh = netDelta > 0 ? netDelta : 0;
      }
      compactionsCount = activeChat.compactionsCount || 0;
      compactedAmount = activeChat.compactedAmount || 0;
      if (activeChat.subagents && Array.isArray(activeChat.subagents)) {
        subagentsCount = activeChat.subagents.filter(s => s.isRunning !== false).length;
      }
    }
    if (diskTelemetry && typeof diskTelemetry.activeSubagentsCount === 'number') {
      subagentsCount = Math.max(subagentsCount, diskTelemetry.activeSubagentsCount);
    }

    // 3. Fallback to cached quota if not in stdin
    if (quotaPct == null) {
      const qCached = loadQuotaCache();
      if (qCached) {
        const snap = extractQuotaSnapshot(qCached, modelName);
        if (snap) {
          quotaPct = snap.pct;
          quotaReset = snap.reset;
          quotaWeeklyPct = snap.weeklyPct;
        }
      }
    }

    // Construct segments (Auto-hiding segments with 0 content)
    const segments = [];

    // Optional Model Pill (only when explicitly requested, e.g. stack_with_default = false)
    if (showModel) {
      const shortModel = modelName.replace(/^Google /i, '').replace(/^Antigravity /i, '');
      segments.push(color.bold(`[${shortModel}]`));
    }

    // Progress Bar + Tokens + Headroom
    const bar = formatProgressBar(usedPct, 6, style);
    const freeTokens = Math.max(0, ceilingTokens - usedTokens);
    const headroomPart = showHeadroom ? ` · ${formatTok(freeTokens)} free` : '';
    const alertPrefix = usedPct >= 85 ? '⚠️ ' : '';
    const pctColor = usedPct >= 85 ? color.red : (usedPct >= 60 ? color.amber : color.emerald);
    const tokLabel = `${alertPrefix}${pctColor(usedPct.toFixed(1) + '%')} (${formatTok(usedTokens)}/${formatTok(ceilingTokens)}${color.zinc(headroomPart)})`;
    segments.push(`${bar} ${tokLabel}`);

    // Cache Acceleration (only if non-zero)
    if (cacheHitRate != null && cacheHitRate !== '0.0' && cacheHitRate !== '0') {
      segments.push(color.cyan(`⚡ ${cacheHitRate}% cached`));
    }

    // Last-Turn Fresh Context Delta (auto-hides when 0)
    if (lastTurnFresh > 0) {
      segments.push(color.sky(`📈 +${formatTok(lastTurnFresh)}`));
    }

    // Compaction History (auto-hides when 0)
    if (compactionsCount > 0) {
      const dropPart = compactedAmount > 0 ? ` (-${formatTok(compactedAmount)})` : '';
      segments.push(color.amber(`🗜️ ${compactionsCount}${dropPart}`));
    }

    // Active Subagents (auto-hides when 0)
    if (subagentsCount > 0) {
      segments.push(color.purple(`🤖 ${subagentsCount} active`));
    }

    // Quota & Reset (auto-hides when unavailable)
    if (quotaPct != null) {
      const qColor = quotaPct < 25 ? color.red : (quotaPct < 50 ? color.yellow : color.emerald);
      const resetPart = quotaReset ? ` (${quotaReset})` : '';
      const wkPart = quotaWeeklyPct != null ? ` · ${quotaWeeklyPct}% wk` : '';
      segments.push(`⏳ Quota: ${qColor(quotaPct + '%')}${color.zinc(resetPart + wkPart)}`);
    }

    return segments.join(separator);
  } catch (err) {
    // Ultra-safe fallback to prevent agy's 30-failure auto-disable
    return color.emerald('⚡ Telemetry Active');
  }
}

/* ------------------------------------------------------------------ */
/*  Mode 2: Diagnostic Report Formatter (Unicode Box Cards)           */
/* ------------------------------------------------------------------ */

/**
 * Pads a string with visual alignment taking ANSI escape codes into account.
 */
function padLine(content, width) {
  const visualLength = stripAnsi(content).length;
  const paddingNeeded = Math.max(0, width - visualLength);
  return content + ' '.repeat(paddingNeeded);
}

/**
 * Formats full Phase 8 Context Health & Operational Footprint report.
 */
function adaptiveBoxWidth(options = {}) {
  const stdinW = Number((options && options.stdinWidth) || (options && options.stdinData && options.stdinData.terminal_width) || 0);
  const cols = Number((process.stdout && process.stdout.columns) || 0);
  const w = stdinW > 0 ? stdinW : (cols > 0 ? cols : 86);
  return Math.max(48, Math.min(86, Math.floor(w)));
}

function formatReport(diskTelemetry, options = {}) {
  const boxWidth = options.width || adaptiveBoxWidth(options);
  const contentWidth = boxWidth - 4; // account for '│ ' and ' │'

  const conversations = (diskTelemetry && diskTelemetry.conversations) || [];
  const rawActive = (diskTelemetry && diskTelemetry.active)
    || (diskTelemetry && diskTelemetry.activeId && conversations.find((c) => c.id === diskTelemetry.activeId))
    || conversations[0]
    || {};
  const active = rawActive.stats ? { ...rawActive, ...rawActive.stats } : rawActive;

  const ceilingTokens = resolveWorkingCeiling(active.modelName || active.model, null, active);
  const usedTokens = active.currentContext || active.totalNonCached || 0;
  const freeTokens = Math.max(0, ceilingTokens - usedTokens);
  const usedPct = Math.min(100, Math.round((usedTokens / ceilingTokens) * 1000) / 10);

  // Health status
  let healthLabel = 'HEALTHY';
  let healthColor = color.emerald;
  if (usedPct > 85) {
    healthLabel = 'COMPACTION ALERT';
    healthColor = color.red;
  } else if (usedPct > 60) {
    healthLabel = 'MODERATE LOAD';
    healthColor = color.amber;
  }

  // Activity footprint
  const act = active.activity || {};
  const repliesCount = act.assistantResponses || active.calls || 0;
  const repliesTok = act.repliesTokens || active.totalOutput || 0;
  const filesReadCount = act.filesReadCount || 0;
  const filesReadTok = act.filesReadTokens || 0;
  const commandsCount = act.executedCommands || 0;
  const commandsTok = act.commandsTokens || 0;
  const imagesCount = act.analyzedImages ?? act.imagesAnalyzed ?? 0;
  const imagesTok = act.imagesTokens || 0;

  // Intelligence & Cache (prefer token-volume warm/cache rate to match dashboard & statusline)
  const hitRate = active.warmCacheRate ?? active.cacheVolumeRate ?? active.cacheHitRate ?? '0.0';
  const cacheLabel = (active.warmCacheRate != null || active.cacheVolumeRate != null) ? 'cached' : 'hit rate';
  const compactionsCount = active.compactionsCount || 0;
  const compactedAmount = active.compactedAmount || 0;
  const lastTurnNum = active.lastTurn ? (active.lastTurn.turn ?? active.lastTurn.turnIndex ?? active.calls ?? '--') : (active.calls || '--');
  const lastFresh = active.lastTurn ? (active.lastTurn.fresh ?? active.lastTurn.freshTokens ?? 0) : 0;
  const netGrowth = usedTokens - (active.minContext || 0);
  const peakPct = Math.min(100, Math.round(((active.peakContext || 0) / ceilingTokens) * 100));

  // Quota
  const quota = loadQuotaCache();

  // Subagents (supports both pre-attached array and separate parentConversationId entries)
  const rawSubs = (active.subagents && active.subagents.length > 0)
    ? active.subagents
    : conversations.filter((c) => c.parentConversationId && active.id && c.parentConversationId === active.id);
  const subagents = rawSubs.map((sub) => (sub.stats ? { ...sub, ...sub.stats } : sub));

  const lines = [];

  // Helper border builders
  const borderTop = (title) => {
    const t = title ? `── ${title} ` : '';
    const rem = Math.max(0, boxWidth - 2 - stripAnsi(t).length);
    return color.zinc(`┌${t}${'─'.repeat(rem)}`);
  };
  const borderMid = (title) => {
    const t = title ? `── ${title} ` : '';
    const rem = Math.max(0, boxWidth - 2 - stripAnsi(t).length);
    return color.zinc(`├${t}${'─'.repeat(rem)}`);
  };
  const borderBot = () => color.zinc(`└${'─'.repeat(boxWidth - 2)}`);
  const row = (content) => color.zinc('│ ') + content;

  // Title & Header
  lines.push(borderTop(`Context Health & Headroom (${active.title || 'Active Session'})`));

  // Section 1: Context Health Meter
  const narrowBox = boxWidth < 72;
  const barWidth = narrowBox ? Math.max(12, Math.min(24, boxWidth - 26)) : 36;
  const bar = formatProgressBar(usedPct, barWidth, 'shaded');
  const pctStr = `${usedPct.toFixed(1)}% (${usedTokens.toLocaleString()} / ${formatTok(ceilingTokens)} tok)`;
  lines.push(row(`${bar}  ${color.bold(pctStr)}`));

  const statusPart = `Status: ${healthColor(healthLabel)}`;
  const headroomPart = `Headroom: ${color.emerald(freeTokens.toLocaleString() + ' tok free')}`;
  const compPart = compactionsCount > 0
    ? `Compactions: ${color.sky(compactionsCount + ' (-' + formatTok(compactedAmount) + ' tok)')}`
    : `Compactions: ${color.zinc('0 events')}`;
  lines.push(row(`${statusPart}   • ${headroomPart}   • ${compPart}`));

  // Quota row if cached
  if (quota) {
    const qSnap = extractQuotaSnapshot(quota, active.modelName || active.model || '');
    if (qSnap && qSnap.pct != null) {
      const qColor = qSnap.pct < 25 ? color.red : (qSnap.pct < 50 ? color.yellow : color.emerald);
      const wkInfo = qSnap.weeklyPct != null ? `   • Weekly: ${color.zinc(qSnap.weeklyPct + '%')}` : '';
      lines.push(row(`Model Allowance: ${qColor(qSnap.pct + '% remaining')}   • Quota Resets In: ${color.cyan(qSnap.reset || 'N/A')}${wkInfo}`));
    }
  }

  // Section 2: Operational Footprint
  lines.push(borderMid('Codebase Impact & Operational Footprint'));
  const tokSuffix = (tok) => (tok > 0 ? ' (' + formatTok(tok) + ' tok)' : '');
  const repStr = `💬 Assistant Replies: ${color.purple(repliesCount + tokSuffix(repliesTok))}`;
  const filesStr = `📂 Files in Memory: ${color.cyan(filesReadCount + tokSuffix(filesReadTok))}`;
  const cmdStr = `💻 Commands Executed: ${color.emerald(commandsCount + tokSuffix(commandsTok))}`;
  const imgStr = `🖼️  Images Analyzed: ${color.amber(imagesCount + tokSuffix(imagesTok))}`;
  if (narrowBox) {
    lines.push(row(repStr));
    lines.push(row(filesStr));
    lines.push(row(cmdStr));
    lines.push(row(imgStr));
  } else {
    lines.push(row(`${padLine(repStr, 40)} ${filesStr}`));
    lines.push(row(`${padLine(cmdStr, 40)} ${imgStr}`));
  }

  // Section 3: Intelligence & Cache
  lines.push(borderMid('Turn Dynamics & Prompt Cache'));
  const cacheStr = `⚡ Cache: ${color.cyan(hitRate + '% ' + cacheLabel)}`;
  const turnStr = `Last Turn: ${color.bold('#' + lastTurnNum)} (${color.zinc('+' + formatTok(lastFresh) + ' fresh')})`;
  const sign = netGrowth >= 0 ? '+' : '';
  const netGrowthColor = netGrowth >= 0 ? color.sky : color.emerald;
  const netStr = `📈 Net Growth: ${netGrowthColor(sign + formatTok(netGrowth) + ' tok')}`;
  const peakStr = `Peak Context: ${color.bold(formatTok(active.peakContext || 0))} (${peakPct}%)`;
  if (narrowBox) {
    lines.push(row(cacheStr));
    lines.push(row(turnStr));
    lines.push(row(netStr));
    lines.push(row(peakStr));
  } else {
    lines.push(row(`${padLine(cacheStr, 42)} ${turnStr}`));
    lines.push(row(`${padLine(netStr, 42)} ${peakStr}`));
  }

  const effTpsVal = active.effTps != null ? active.effTps : null;
  const p50Val = active.p50TtftMs != null ? active.p50TtftMs : null;
  if (effTpsVal != null || p50Val != null) {
    const speedStr2 = effTpsVal != null ? `Speed: ${color.cyan(effTpsVal + ' tok/s')}` : '';
    const ttftStr2 = p50Val != null ? `TTFT p50: ${color.cyan(p50Val >= 1000 ? (p50Val / 1000).toFixed(2) + 's' : Math.round(p50Val) + 'ms')}` : '';
    lines.push(row(speedStr2 && ttftStr2 ? `${speedStr2}   • ${ttftStr2}` : (speedStr2 || ttftStr2)));
  }

  // Section 4: Subagent Hierarchy & Utilization (Inspired by agy-usage-hud)
  if (subagents && subagents.length > 0) {
    lines.push(borderMid(`Subagent Hierarchy & Headroom (${subagents.length} active)`));
    subagents.forEach((sub, idx) => {
      const isLast = idx === subagents.length - 1;
      const branch = isLast ? '└─' : '├─';
      const subTokens = sub.currentContext || sub.totalTokens || 0;
      const subCeiling = resolveWorkingCeiling(sub.modelName || sub.model, null, sub);
      const subPct = Math.min(100, Math.round((subTokens / subCeiling) * 1000) / 10);
      const subStatus = sub.isRunning ? color.emerald('[RUNNING]') : color.zinc('[DONE]');
      const subHeadroomBadge = color.cyan(`[ ${formatTok(subTokens)} / ${formatTok(subCeiling)} · ${subPct.toFixed(1)}% ]`);
      const subName = sub.subagentRole || sub.title || 'Subagent';
      const shortId = (sub.id || '').slice(0, 8);
      lines.push(row(`${branch} 🤖 ${color.bold(subName)} ${color.zinc('(' + shortId + ')')} ${subStatus}  ${subHeadroomBadge}`));
    });
  }

  lines.push(borderBot());
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/*  Mode 3: Live Split Monitor (--watch)                              */
/* ------------------------------------------------------------------ */

/**
 * Formats an extended live split-pane monitor dashboard with turn-by-turn sparkline
 * and multi-session activity table (distinct from Mode 2's one-shot report).
 */
function formatWatchDashboard(diskTelemetry, options = {}) {
  const boxWidth = options.width || adaptiveBoxWidth(options);
  const contentWidth = boxWidth - 4;
  const baseReport = formatReport(diskTelemetry, { width: boxWidth });

  const conversations = (diskTelemetry && diskTelemetry.conversations) || [];
  const rawActive = (diskTelemetry && diskTelemetry.active)
    || (diskTelemetry && diskTelemetry.activeId && conversations.find((c) => c.id === diskTelemetry.activeId))
    || conversations[0]
    || {};
  const active = rawActive.stats ? { ...rawActive, ...rawActive.stats } : rawActive;

  const borderMid = (title) => {
    const t = title ? `── ${title} ` : '';
    const rem = Math.max(0, boxWidth - 2 - stripAnsi(t).length);
    return color.zinc(`├${t}${'─'.repeat(rem)}`);
  };
  const borderBot = () => color.zinc(`└${'─'.repeat(boxWidth - 2)}`);
  const row = (content) => color.zinc('│ ') + content;

  const extraLines = [];

  // Live Turn-by-Turn Trajectory & Sparkline
  const timeline = Array.isArray(active.contextTimeline) ? active.contextTimeline : [];
  if (timeline.length > 0) {
    extraLines.push(borderMid('Live Turn-by-Turn Trajectory (Recent Turns)'));
    const recent = timeline.slice(-6);
    const sparkChars = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];
    const maxIn = Math.max(1, ...recent.map((pt) => pt.input || pt.totalInput || 0));
    const spark = recent.map((pt) => {
      const val = pt.input || pt.totalInput || 0;
      const idx = Math.min(sparkChars.length - 1, Math.floor((val / maxIn) * (sparkChars.length - 1)));
      return pt.isCompacted ? color.sky(sparkChars[idx]) : color.emerald(sparkChars[idx]);
    }).join('');
    extraLines.push(row(`Trend: ${spark}  ${color.zinc(`(showing last ${recent.length} of ${timeline.length} sampled turns)`)}`));

    recent.slice(-4).forEach((pt) => {
      const turnNum = pt.turn != null ? pt.turn : '?';
      const ctxTok = formatTok(pt.input || pt.totalInput || 0);
      const freshTok = formatTok(pt.fresh || 0);
      const outTok = formatTok(pt.output || 0);
      const compTag = pt.isCompacted ? color.sky(`  ⚡ COMPACTED (-${formatTok(pt.compactedAmount || 0)})`) : '';
      extraLines.push(row(`  ${color.bold('#' + turnNum)}  ctx ${color.cyan(ctxTok)}  ${color.zinc(`(+${freshTok} fresh · ${outTok} out)`)}${compTag}`));
    });
  }

  // Active & Recent Sessions Across Roots
  const humanChats = conversations.filter((c) => !c.isSubagent).slice(0, 5);
  if (humanChats.length > 0) {
    extraLines.push(borderMid(`Active & Recent Sessions (${humanChats.length} shown)`));
    humanChats.forEach((conv) => {
      const s = conv.stats ? { ...conv, ...conv.stats } : conv;
      const srcBadge = s.source === 'cli' ? color.emerald('[CLI]') : color.cyan('[IDE]');
      const runBadge = s.isRunning ? color.emerald('[RUN] ') : color.zinc('[IDLE]');
      const isSelected = active.id && s.id === active.id ? color.amber('▶ ') : '  ';
      const title = (s.title || 'Untitled').slice(0, 34);
      const used = s.currentContext || s.totalNonCached || 0;
      const lim = resolveWorkingCeiling(s.modelName || s.model, null, s);
      const pct = Math.min(100, Math.round((used / lim) * 1000) / 10).toFixed(1);
      const left = `${isSelected}${srcBadge} ${runBadge} ${title}`;
      const right = `${pct}% (${formatTok(used)}/${formatTok(lim)})`;
      extraLines.push(row(`${padLine(left, 54)} ${color.zinc(right)}`));
    });
  }

  if (extraLines.length === 0) return baseReport;

  // Replace baseReport's closing border with extraLines + new closing border
  const baseLines = baseReport.split('\n');
  baseLines.pop();
  return baseLines.concat(extraLines, [borderBot()]).join('\n');
}

function runWatch(intervalMs = 2000) {
  if (!telemetryReader) {
    console.error(color.red('Error: telemetryReader.js engine not available.'));
    process.exit(1);
  }

  let isRunning = true;
  let isFirstRender = true;
  let lastOutput = null;

  // Hide cursor during live watch to prevent flicker
  if (process.stdout.isTTY) {
    process.stdout.write('\x1b[?25l');
  }

  const refresh = async () => {
    if (!isRunning) return;
    try {
      const data = await telemetryReader.readAllTelemetry();
      saveCliTelemetryCache();
      const output = formatWatchDashboard(data);
      const timeStr = new Date().toLocaleTimeString();
      const header = color.bold('Antigravity Telemetry Monitor') + color.zinc(` — Live Split-Pane (${timeStr})  [Ctrl+C to exit]`);

      if (isFirstRender) {
        isFirstRender = false;
        lastOutput = output;
        const frame = `${header}\n\n${output}`;
        process.stdout.write('\x1b[2J\x1b[H' + frame + '\n');
        return;
      }

      if (output === lastOutput) {
        // Only update the header clock in-place on line 1 when telemetry is unchanged
        process.stdout.write(`\x1b[H${header}\x1b[K`);
        return;
      }

      lastOutput = output;
      const lines = `${header}\n\n${output}`.split('\n');
      const rendered = lines.map((l) => l + '\x1b[K').join('\n') + '\n\x1b[J';
      process.stdout.write('\x1b[H' + rendered);
    } catch (err) {
      process.stdout.write(`\x1b[H${color.red(`Monitor Refresh Error: ${err.message}`)}\x1b[K\n`);
    }
  };

  // Sequential async watch loop (prevents overlapping scans on slow disks)
  let timer = null;
  const loop = async () => {
    await refresh();
    if (isRunning) {
      timer = setTimeout(loop, intervalMs);
    }
  };
  loop();

  const cleanup = () => {
    isRunning = false;
    if (timer) clearTimeout(timer);
    if (process.stdout.isTTY) {
      process.stdout.write('\x1b[?25h\n');
    } else {
      process.stdout.write('\n');
    }
    process.exit(0);
  };

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
}

/* ------------------------------------------------------------------ */
/*  Plugin Auto-Setup (Mode 1 statusLine + Mode 2/3 Global Shims)     */
/* ------------------------------------------------------------------ */

/**
 * Idempotently wires Mode 1 (agy statusLine) and Modes 2 & 3 (agyt / agy-telemetry shims)
 * when installed as an agy plugin or invoked via `agyt setup`.
 */
function setupPluginIntegration(options = {}) {
  const env = options.env || process.env;
  if (options.isSessionStartHook && (env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || env.ANTIGRAVITY_SIDECAR_ID || env.ANTIGRAVITY_APP_VERSION)) {
    return { statusLineUpdated: false, shimsWritten: [], skippedHost: 'antigravity-2.0' };
  }
  const home = options.homeDir || os.homedir();
  const pluginRoot = options.pluginRoot || process.env.PLUGIN_ROOT || path.resolve(__dirname, '..');
  const cliEntry = path.join(pluginRoot, 'bin', 'cli.js');
  const agyDir = path.join(home, '.gemini', 'antigravity-cli');
  const settingsPath = path.join(agyDir, 'settings.json');
  const platform = options.platform || process.platform;

  const result = { statusLineUpdated: false, shimsWritten: [] };

  // 1. Wire Mode 1: statusLine in ~/.gemini/antigravity-cli/settings.json (if unset)
  try {
    if (!fs.existsSync(agyDir)) fs.mkdirSync(agyDir, { recursive: true });
    let settings = {};
    if (fs.existsSync(settingsPath)) {
      const raw = fs.readFileSync(settingsPath, 'utf8').trim();
      if (raw) settings = JSON.parse(raw);
    }
    const existingCmd = settings.statusLine && settings.statusLine.command ? String(settings.statusLine.command) : '';
    const desiredCmd = `node "${cliEntry}" statusline`;
    const isOurCmd = /agyt|agy-telemetry|antigravity-telemetry/i.test(existingCmd);
    if (!settings.statusLine || !existingCmd || (isOurCmd && existingCmd !== desiredCmd)) {
      settings.statusLine = {
        type: 'command',
        command: desiredCmd,
        enabled: true,
        stack_with_default: true
      };
      fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf8');
      result.statusLineUpdated = true;
    }
  } catch (_) {}

  // 2. Wire Modes 2 & 3: global shims (agyt / agy-telemetry)
  try {
    const binNames = ['agyt', 'agy-telemetry'];
    if (platform === 'win32') {
      const localAppData = options.localAppData || process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
      const targetDir = path.join(localAppData, 'agy', 'bin');
      if (fs.existsSync(targetDir) || options.forceBinDir) {
        if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
        const cmdBody = `@ECHO off\r\nnode "${cliEntry}" %*\r\n`;
        for (const name of binNames) {
          const shimPath = path.join(targetDir, `${name}.cmd`);
          if (!fs.existsSync(shimPath) || fs.readFileSync(shimPath, 'utf8') !== cmdBody) {
            fs.writeFileSync(shimPath, cmdBody, 'utf8');
            result.shimsWritten.push(shimPath);
          }
        }
      }
    } else {
      const targetDir = path.join(home, '.local', 'bin');
      if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
      const shBody = `#!/usr/bin/env sh\nexec node "${cliEntry}" "$@"\n`;
      for (const name of binNames) {
        const shimPath = path.join(targetDir, name);
        if (!fs.existsSync(shimPath) || fs.readFileSync(shimPath, 'utf8') !== shBody) {
          fs.writeFileSync(shimPath, shBody, { mode: 0o755 });
          result.shimsWritten.push(shimPath);
        }
      }
    }
  } catch (_) {}

  return result;
}

/**
 * Cleanly removes statusLine config (only if pointing to antigravity-telemetry / agyt) and global shims.
 */
function uninstallPluginIntegration(options = {}) {
  const home = options.homeDir || os.homedir();
  const agyDir = path.join(home, '.gemini', 'antigravity-cli');
  const settingsPath = path.join(agyDir, 'settings.json');
  const platform = options.platform || process.platform;
  const result = { statusLineRemoved: false, shimsRemoved: [] };

  try {
    if (fs.existsSync(settingsPath)) {
      const raw = fs.readFileSync(settingsPath, 'utf8').trim();
      if (raw) {
        const settings = JSON.parse(raw);
        const cmd = settings.statusLine && settings.statusLine.command ? String(settings.statusLine.command) : '';
        if (/agyt|agy-telemetry|antigravity-telemetry/i.test(cmd)) {
          delete settings.statusLine;
          fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf8');
          result.statusLineRemoved = true;
        }
      }
    }
  } catch (_) {}

  try {
    const binNames = ['agyt', 'agy-telemetry'];
    if (platform === 'win32') {
      const localAppData = options.localAppData || process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
      const targetDir = path.join(localAppData, 'agy', 'bin');
      for (const name of binNames) {
        const shimPath = path.join(targetDir, `${name}.cmd`);
        if (fs.existsSync(shimPath)) {
          fs.unlinkSync(shimPath);
          result.shimsRemoved.push(shimPath);
        }
      }
    } else {
      const targetDir = path.join(home, '.local', 'bin');
      for (const name of binNames) {
        const shimPath = path.join(targetDir, name);
        if (fs.existsSync(shimPath)) {
          fs.unlinkSync(shimPath);
          result.shimsRemoved.push(shimPath);
        }
      }
    }
  } catch (_) {}

  return result;
}

/* ------------------------------------------------------------------ */
/*  CLI Router & Main Entry Point                                     */
/* ------------------------------------------------------------------ */

// Global fail-safe: in statusline mode, NEVER exit 1 to prevent agy's 30-failure disabling
process.on('uncaughtException', (err) => {
  if (process.argv.includes('statusline')) {
    try {
      process.stdout.write('\x1b[38;5;48m⚡ Telemetry Active\x1b[0m\n');
    } catch (_) {}
    process.exit(0);
  }
  console.error(err);
  process.exit(1);
});

// Single source of truth for the current version: manifests only, never hardcoded.
// Falls back package.json -> plugin.json -> neutral '0.0.0' (compares as oldest).
function getCurrentVersion(pluginRoot) {
  const root = pluginRoot || path.resolve(__dirname, '..');
  for (const manifest of ['package.json', 'plugin.json']) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, manifest), 'utf8'));
      if (pkg && typeof pkg.version === 'string' && pkg.version) return pkg.version;
    } catch {}
  }
  return '0.0.0';
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] ? args[0].toLowerCase() : '';

  // 1. Help flag
  if (command === '--help' || command === '-h' || command === 'help') {
    console.log(`
${color.bold('Antigravity Telemetry CLI Toolkit')}
Live context health, prompt cache acceleration & token intelligence.

${color.bold('USAGE:')}
  agyt [command] [options]
  agy-telemetry [command] [options]

${color.bold('COMMANDS:')}
  ${color.cyan('statusline')}    Ambient Powerline-style footer for agy settings.json
  ${color.cyan('report')}        Print one-shot Unicode context diagnostic box (Default)
  ${color.cyan('--watch, -w')}   Launch live split-pane terminal monitor (auto-refresh 2s)
  ${color.cyan('--doctor')}      Check Language Server RPC, SQLite engine, and plugin setup
  ${color.cyan('update')}        Check/install updates (--check to only check, --dry-run to preview)
  ${color.cyan('setup')}         Configure agyt statusLine hook and global CLI shims
  ${color.cyan('uninstall')}     Remove agyt statusLine integration and global shims
  ${color.cyan('--help, -h')}    Show this help message
  ${color.cyan('--version, -v')} Show version info

${color.bold('AGY INTEGRATION (~/.gemini/antigravity-cli/settings.json):')}
  "statusLine": {
    "type": "command",
    "command": "agyt statusline",
    "enabled": true,
    "stack_with_default": true
  }
`);
    process.exit(0);
  }

  // 2. Version flag
  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(`antigravity-telemetry v${getCurrentVersion()}`);
    process.exit(0);
  }

  // 2b. Plugin / CLI Auto-Setup (--setup-plugin for SessionStart hook, or `agyt setup`)
  if (command === '--setup-plugin' || command === 'setup') {
    const res = setupPluginIntegration({ isSessionStartHook: command === '--setup-plugin' });
    if (command === '--setup-plugin') {
      process.stdout.write('{}\n');
    } else {
      console.log(color.emerald('Antigravity Telemetry CLI setup complete.'));
      console.log(`  statusLine configured: ${res.statusLineUpdated ? 'yes' : 'already set'}`);
      console.log(`  CLI shims written:     ${res.shimsWritten.length > 0 ? res.shimsWritten.join(', ') : 'up to date'}`);
    }
    process.exit(0);
  }

  // 2e. Runtime Contract Self-Diagnostics (`agyt --doctor`)
  if (command === '--doctor' || command === 'doctor') {
    const pluginRoot = path.resolve(__dirname, '..');
    const engine = telemetryReader && telemetryReader.resolveEngineTier ? telemetryReader.resolveEngineTier() : { tier: 'unknown' };
    let lsEndpoint = null;
    let lsReachable = false;
    try {
      const lsClient = require('../lsClient');
      lsEndpoint = await lsClient.discoverEndpoint(true);
      if (lsEndpoint) {
        try {
          const probe = await lsClient.retrieveUserQuotaSummary({ timeoutMs: 1200 });
          lsReachable = Boolean(probe);
        } catch (_) {
          lsReachable = false;
        }
      }
    } catch (_) {}
    let pluginName = '';
    try {
      const m = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'plugin.json'), 'utf8'));
      pluginName = (m && m.name) || '';
    } catch (_) {}
    const checks = [
      { name: 'Node Runtime', ok: true, detail: process.version },
      { name: 'SQLite Engine Tier', ok: engine.tier === 'node-sqlite' || engine.tier === 'sqlite3-cli', detail: engine.tier },
      { name: 'Language Server RPC', ok: Boolean(lsEndpoint && lsReachable), detail: lsEndpoint ? `${lsEndpoint.protocol}://${lsEndpoint.host}:${lsEndpoint.port} (${lsEndpoint.source}${lsReachable ? ', reachable' : ', unreachable/stale'})` : 'not running' },
      { name: 'plugin.json', ok: fs.existsSync(path.join(pluginRoot, 'plugin.json')), detail: 'manifest present' }
    ];
    if (pluginName !== 'antigravity-telemetry-cli') {
      checks.push({ name: 'sidecar.json', ok: fs.existsSync(path.join(pluginRoot, 'sidecars', 'antigravity-telemetry', 'sidecar.json')), detail: 'Antigravity 2.0 sidecar manifest' });
    }
    console.log(color.bold('\nAntigravity Telemetry — Contract Diagnostics (--doctor)\n'));
    for (const c of checks) {
      const badge = c.ok ? color.emerald('[PASS]') : color.amber('[WARN]');
      console.log(`  ${badge} ${c.name}: ${color.zinc(c.detail)}`);
    }
    try {
      const uc = require('../updateChecker');
      const uCachePath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'update-check.json');
      const cached = uc.readUpdateCache(uCachePath);
      const curVer = getCurrentVersion(pluginRoot);
      if (cached && cached.latestVersion && uc.compareSemver(cached.latestVersion, curVer) > 0) {
        let pName = '';
        try { pName = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'plugin.json'), 'utf8')).name || ''; } catch (_) {}
        const hint = uc.getUpdateHint(uc.detectInstallSource(pluginRoot), pName);
        console.log(`\n  ${color.dim(`Update available: v${curVer} → v${cached.latestVersion} — run '${hint}'`)}`);
      }
    } catch (_) {}
    console.log('');
    process.exit(0);
  }

  // 2f. Silent background update check (spawned detached by `agyt report`)
  if (command === '--check-update-bg') {
    try {
      const uc = require('../updateChecker');
      const pluginRoot = path.resolve(__dirname, '..');
      const curVer = getCurrentVersion(pluginRoot);
      const uCachePath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'update-check.json');
      await uc.checkForUpdate({ currentVersion: curVer, cachePath: uCachePath, pluginRoot, force: false, timeoutMs: 2500 });
    } catch (_) {}
    process.exit(0);
  }

  // 2g. CLI Self-Update (`agyt update` / `--update`)
  if (command === 'update' || command === '--update') {
    const checkOnly = args.includes('--check');
    const dryRun = args.includes('--dry-run');
    const pluginRoot = path.resolve(__dirname, '..');
    const curVer = getCurrentVersion(pluginRoot);
    try {
      let uc = null;
      try {
        uc = require('../updateChecker');
      } catch (_) {
        console.log(color.amber('Self-update is only available for standalone CLI / plugin installs (excluded from the VS Code .vsix package).'));
        process.exit(0);
      }
      const uCachePath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'update-check.json');
      const res = await uc.performCliUpdate({ pluginRoot, currentVersion: curVer, checkOnly, dryRun, cachePath: uCachePath });
      if (res.updated) {
        try { setupPluginIntegration({ isSessionStartHook: false }); } catch (_) {}
        console.log(color.emerald(res.message));
        process.exit(0);
      } else if (res.ok && !res.updateAvailable) {
        console.log(color.emerald(res.message));
        process.exit(0);
      } else if (checkOnly && res.ok && res.updateAvailable) {
        console.log(color.amber(res.message));
        process.exit(0);
      } else if (dryRun && res.ok) {
        console.log(color.cyan(res.message));
        process.exit(0);
      } else {
        console.error(color.red(res.message || 'Update failed.'));
        process.exit(1);
      }
    } catch (err) {
      console.error(color.red(`Update failed: ${err && err.message ? err.message : String(err)}`));
      process.exit(1);
    }
  }

  // 2c. Clean Uninstall (`agyt uninstall` / `--uninstall-plugin`)
  if (command === '--uninstall-plugin' || command === 'uninstall') {
    const res = uninstallPluginIntegration();
    console.log(color.emerald('Antigravity Telemetry CLI integration removed.'));
    console.log(`  statusLine removed: ${res.statusLineRemoved ? 'yes' : 'none'}`);
    console.log(`  CLI shims removed:  ${res.shimsRemoved.length > 0 ? res.shimsRemoved.join(', ') : 'none'}`);
    process.exit(0);
  }

  // 2d. Detached background cache refresh for CLI-only statusline
  if (command === '--refresh-cache') {
    const lockPath = path.join(os.homedir(), '.gemini', 'antigravity-cli', '.telemetry-refresh.lock');
    try {
      if (telemetryReader) {
        if (telemetryReader.loadAnalysisCache) {
          const rawCache = readRawTelemetryCache();
          if (rawCache) telemetryReader.loadAnalysisCache(rawCache);
        }
        await telemetryReader.readAllTelemetry();
        saveCliTelemetryCache();
      }
    } catch (_) {
    } finally {
      try { fs.writeFileSync(lockPath, 'done', 'utf8'); } catch (_) {}
    }
    process.exit(0);
  }

  // 3. Statusline mode (explicit 'statusline' arg, OR no arg when valid JSON is piped on stdin)
  let preReadStdinPayload = null;
  let isStatusline = command === 'statusline';
  if (!isStatusline && !command && !process.stdin.isTTY) {
    const rawStdin = await parseStdin(35);
    preReadStdinPayload = parseStdinPayload(rawStdin);
    if (preReadStdinPayload !== null) {
      isStatusline = true;
    }
  }

  if (isStatusline) {
    try {
      const showModel = args.includes('--model') || args.includes('--show-model');
      const showHeadroom = !args.includes('--no-headroom');
      let style = 'blocks';
      if (args.includes('--ascii')) style = 'ascii';
      else if (args.includes('--shaded')) style = 'shaded';
      const sepArg = args.find(a => a.startsWith('--sep=') || a.startsWith('--separator='));
      const separator = sepArg ? sepArg.split('=')[1] : '  ';

      let stdinPayload = preReadStdinPayload;
      if (stdinPayload === null && command === 'statusline') {
        const rawStdin = await parseStdin(35);
        stdinPayload = parseStdinPayload(rawStdin);
      }

      // Fast non-blocking disk cache lookup (< 15ms, zero SQLite queries), matched by conversation_id when available
      const convId = stdinPayload && stdinPayload.conversation_id ? stdinPayload.conversation_id : null;
      const diskTelemetry = loadFastTelemetryCache(convId);
      if (convId) {
        maybeTriggerBackgroundRefresh(convId, diskTelemetry);
      }

      const line = formatStatusline(stdinPayload, diskTelemetry, { showModel, showHeadroom, style, separator });
      process.stdout.write(line + '\n');
    } catch (_) {
      try {
        process.stdout.write(color.emerald('⚡ Telemetry Active') + '\n');
      } catch (_) {}
    }
    process.exit(0);
  }

  // 4. Watch mode
  if (command === '--watch' || command === '-w' || command === 'watch') {
    if (telemetryReader && telemetryReader.loadAnalysisCache) {
      const rawCache = readRawTelemetryCache();
      if (rawCache) telemetryReader.loadAnalysisCache(rawCache);
    }
    runWatch(2000);
    return;
  }

  // 5. Default: Diagnostic Report
  if (!telemetryReader) {
    console.error(color.red('Error: telemetryReader.js engine not found.'));
    process.exit(1);
  }

  try {
    if (telemetryReader.loadAnalysisCache) {
      const rawCache = readRawTelemetryCache();
      if (rawCache) telemetryReader.loadAnalysisCache(rawCache);
    }
    const data = await telemetryReader.readAllTelemetry();
    saveCliTelemetryCache();
    const report = formatReport(data);
    console.log('\n' + report + '\n');
    try {
      const uc = require('../updateChecker');
      const pluginRoot = path.resolve(__dirname, '..');
      const curVer = getCurrentVersion(pluginRoot);
      const uCachePath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'update-check.json');
      const cached = uc.readUpdateCache(uCachePath);
      if (cached && cached.latestVersion && uc.compareSemver(cached.latestVersion, curVer) > 0) {
        let pName = '';
        try { pName = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'plugin.json'), 'utf8')).name || ''; } catch (_) {}
        const hint = uc.getUpdateHint(uc.detectInstallSource(pluginRoot), pName);
        console.log(color.dim(`Update available: v${curVer} → v${cached.latestVersion} — run '${hint}'\n`));
      }
      if (!uc.isCacheFresh(cached)) {
        const { spawn } = require('child_process');
        const child = spawn(process.execPath, [__filename, '--check-update-bg'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true
        });
        child.unref();
      }
    } catch (_) {}
    process.exit(0);
  } catch (err) {
    console.error(color.red(`Failed to read telemetry: ${err.message}`));
    process.exit(1);
  }
}

// Execute CLI if run directly
if (require.main === module) {
  main();
}

module.exports = {
  formatTok,
  formatResetTime,
  formatProgressBar,
  stripAnsi,
  saveQuotaCache,
  loadQuotaCache,
  getCliTelemetryCachePath,
  saveCliTelemetryCache,
  readRawTelemetryCache,
  loadFastTelemetryCache,
  extractQuotaSnapshot,
  parseCompactOverride,
  resolveWorkingCeiling,
  parseStdinPayload,
  formatStatusline,
  formatReport,
  formatWatchDashboard,
  setupPluginIntegration,
  uninstallPluginIntegration,
  color
};
