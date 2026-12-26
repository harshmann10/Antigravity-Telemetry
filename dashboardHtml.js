'use strict';

const fs = require('fs');
const path = require('path');
const { buildDashboardMarkup } = require('./ui/markup');

const CLIENT_SCRIPT = fs.readFileSync(path.join(__dirname, 'ui', 'client.js'), 'utf8');

// HTML Webview generator combining sidebar-first Antigravity 2.0 ergonomics with wide-tab expansion,
// live message passing, dual-layer interactive context graph, Cache Forensics, Cost Economics & Analytics.
function getDashboardHtml(conversations, activeId, options = {}) {
  const {
    cssUri = '',
    iconUri = '',
    nonce = '',
    cspSource = '',
    deleteToRecycleBin = true,
    version = '',
    dataSource = 'auto',
    workspaceFilter = 'current',
    currentWorkspaceName = '',
    currentWorkspacePaths = [],
    quota = null,
    engineTier = null,
    catalogAvailable = null,
    isSidecar = false,
    updateInfo = null
  } = options;

  let pkgVersion = '';
  try {
    pkgVersion = require('./package.json').version || '';
  } catch (_) {}
  const extVersion = version || pkgVersion || '';

  const trashName = process.platform === 'win32' ? 'Recycle Bin' : 'Trash';
  const delButtonLabel = deleteToRecycleBin ? `Move to ${trashName}` : 'Delete Permanently';
  const delHeading = deleteToRecycleBin ? 'Remove Conversation' : 'Permanently Delete Conversation';
  const delQuestion = deleteToRecycleBin
    ? `The database, transcripts and artifacts are moved to the ${trashName}, so you can restore them if needed.`
    : 'This permanently erases the database, transcripts and artifacts. It cannot be undone.';
  const delFilesNote = deleteToRecycleBin
    ? `Storage to be moved to the ${trashName}:`
    : 'Storage to be permanently wiped:';
  const delTooltip = deleteToRecycleBin
    ? `Remove this conversation (files go to the ${trashName})`
    : 'Permanently delete this conversation and all stored files';
  const delSizeNote = deleteToRecycleBin ? 'Storage to be moved:' : 'Storage to be reclaimed:';

  const safeJson = value => JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  const safeConvs = Array.isArray(conversations) ? conversations : [];
  let globalInput = 0, globalCached = 0, globalOutput = 0;
  for (const c of safeConvs) {
    if (!c || !c.stats) continue;
    globalInput += c.stats.totalInput || 0;
    globalCached += c.stats.totalCached || 0;
    globalOutput += c.stats.totalOutput || 0;
  }
  const globalTokens = globalInput + globalOutput;
  const globalHitRate = globalInput > 0 ? ((globalCached / globalInput) * 100).toFixed(1) : '0.0';

  const markup = buildDashboardMarkup({
    conversations: safeConvs,
    iconUri,
    extVersion,
    globalTokens,
    globalHitRate,
    delTooltip,
    delHeading,
    delQuestion,
    delFilesNote,
    delSizeNote,
    delButtonLabel
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Antigravity Telemetry</title>
  <meta http-equiv="Content-Security-Policy" content="${isSidecar ? `default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'nonce-${nonce}'; img-src 'self' data:;` : `default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${cspSource} data:;`}">
  ${isSidecar ? '<script src="/preload.js"></script>' : ''}
  <link rel="stylesheet" href="${cssUri}">
  ${cssUri ? '' : `
  <style>
    body { background-color: var(--ag-bg, #18181b); color: var(--ag-fg, #f4f4f5); font-family: var(--ag-font, sans-serif); padding: 10px; }
    .card-bg { background-color: var(--ag-card, #202023); }
    .inner-bg { background-color: var(--ag-inner, #18181b); }
    .border-color { border-color: var(--ag-border, #3f3f46); }
    .muted-color { color: var(--ag-muted, #a1a1aa); }
    .hidden { display: none; }
  </style>`}
</head>
<body class="h-screen overflow-hidden p-2 sm:p-3 custom-scrollbar text-sm antialiased flex flex-col">
  ${markup}
  <script nonce="${nonce}">
    let CONVERSATIONS = ${safeJson(safeConvs)};
    let currentActiveId = ${safeJson(activeId || '')};
    let selectedId = currentActiveId || (CONVERSATIONS[0] ? CONVERSATIONS[0].id : '');
    let currentDataSource = ${safeJson(dataSource || 'auto')};
    let currentWorkspaceFilter = ${safeJson(workspaceFilter || 'current')};
    let currentWorkspaceName = ${safeJson(currentWorkspaceName || '')};
    let currentWorkspacePaths = ${safeJson(Array.isArray(currentWorkspacePaths) ? currentWorkspacePaths : [])};
    let currentQuota = ${safeJson(quota || null)};
    let currentEngineTier = ${safeJson(engineTier || null)};
    let currentCatalogAvailable = ${safeJson(catalogAvailable)};
    let currentUpdateInfo = ${safeJson(updateInfo || null)};
    const IS_SIDECAR = ${isSidecar ? 'true' : 'false'};

${CLIENT_SCRIPT}
  </script>
</body>
</html>`;
}

module.exports = { getDashboardHtml };
