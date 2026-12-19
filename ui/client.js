    let sidecarEtag = '';
    const sidecarFetch = () => (typeof window !== 'undefined' && window.sidecar && typeof window.sidecar.fetch === 'function')
      ? window.sidecar.fetch.bind(window.sidecar)
      : (typeof fetch === 'function' ? fetch : null);

    const vscode = (typeof acquireVsCodeApi === 'function') ? acquireVsCodeApi() : {
      postMessage: async (msg) => {
        const f = sidecarFetch();
        if (!IS_SIDECAR || !f) return;
        try {
          if (msg && msg.command === 'openFile' && msg.filePath) {
            if (window.sidecar && window.sidecar.ui && typeof window.sidecar.ui.toggleAuxPane === 'function') {
              let fp = String(msg.filePath);
              if (!fp.startsWith('file://') && !/^[a-z]:[\\/]/i.test(fp) && !fp.startsWith('/') && Array.isArray(currentWorkspacePaths) && currentWorkspacePaths[0]) {
                fp = String(currentWorkspacePaths[0]).replace(/[\\/]+$/, '') + '/' + fp.replace(/^[\\/]+/, '');
              }
              const norm = fp.split('\\').join('/');
              const rawUri = norm.startsWith('file://') ? norm : ('file://' + (norm.startsWith('/') ? norm : '/' + norm));
              const uri = encodeURI(rawUri).replace(/#/g, '%23').replace(/\?/g, '%3F');
              window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri });
            }
            return;
          }
          if (msg && msg.command === 'getTimeline' && msg.conversationId) {
            try {
              const res = await f('/api/timeline?id=' + encodeURIComponent(msg.conversationId));
              const data = await res.json();
              window.dispatchEvent(new MessageEvent('message', { data: { type: 'timelineData', ...data } }));
            } catch {
              window.dispatchEvent(new MessageEvent('message', { data: { type: 'timelineData', conversationId: msg.conversationId, timeline: [] } }));
            }
            return;
          }
          if (msg && (msg.command === 'refresh' || msg.command === 'deleteConversation' || msg.command === 'deleteConversations' || msg.command === 'setDataSource' || msg.command === 'checkUpdate')) {
            const body = { ...msg, selectedId: typeof selectedId === 'string' ? selectedId : '' };
            const res = await f('/api/action', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body)
            });
            const data = await res.json();
            if (msg.command === 'checkUpdate') {
              window.dispatchEvent(new MessageEvent('message', {
                data: {
                  type: 'updateCheckResult',
                  ok: Boolean(data && data.ok),
                  error: data && data.error ? data.error : null,
                  updateInfo: (data && data.updateInfo) || null
                }
              }));
              return;
            }
            if (data && data.conversations) {
              if (data.etag) sidecarEtag = data.etag;
              window.dispatchEvent(new MessageEvent('message', { data: { type: 'telemetryUpdate', ...data } }));
            }
            if (msg.command === 'deleteConversation' || msg.command === 'deleteConversations') {
              window.dispatchEvent(new MessageEvent('message', {
                data: {
                  type: 'deleteResult',
                  ok: Boolean(data && data.ok),
                  error: data && data.error ? data.error : null,
                  result: (data && data.result) || data
                }
              }));
            }
          }
        } catch (err) {
          if (msg && msg.command === 'checkUpdate') {
            window.dispatchEvent(new MessageEvent('message', {
              data: { type: 'updateCheckResult', ok: false, error: (err && err.message) || 'Update check failed' }
            }));
          } else if (msg && (msg.command === 'deleteConversation' || msg.command === 'deleteConversations')) {
            window.dispatchEvent(new MessageEvent('message', {
              data: { type: 'deleteResult', ok: false, error: (err && err.message) || 'Delete request failed' }
            }));
          }
        }
      }
    };

    if (IS_SIDECAR && typeof window !== 'undefined' && typeof setInterval === 'function') {
      setInterval(async () => {
        if (typeof document !== 'undefined' && document.hidden) return;
        if (window.innerWidth === 0 || window.innerHeight === 0) return;
        const f = sidecarFetch();
        if (!f) return;
        try {
          const qp = [];
          if (sidecarEtag) qp.push('etag=' + encodeURIComponent(sidecarEtag));
          if (selectedId) qp.push('selectedId=' + encodeURIComponent(selectedId));
          const url = '/api/telemetry' + (qp.length > 0 ? ('?' + qp.join('&')) : '');
          const res = await f(url, { method: 'GET', headers: { 'X-Sidecar-Background-Poll': '1' } });
          const data = await res.json();
          if (!data || data.unchanged) return;
          if (data.etag) sidecarEtag = data.etag;
          window.dispatchEvent(new MessageEvent('message', { data: { type: 'telemetryUpdate', ...data } }));
        } catch {}
      }, 5000);

      const wsGet = (window.sidecar && typeof window.sidecar.getWorkspaceUris === 'function')
        ? window.sidecar.getWorkspaceUris.bind(window.sidecar)
        : (window.sidecar && window.sidecar.ui && typeof window.sidecar.ui.getWorkspaceUris === 'function' ? window.sidecar.ui.getWorkspaceUris.bind(window.sidecar.ui) : null);
      const wsOnChange = (window.sidecar && typeof window.sidecar.onWorkspaceChange === 'function')
        ? window.sidecar.onWorkspaceChange.bind(window.sidecar)
        : (window.sidecar && window.sidecar.ui && typeof window.sidecar.ui.onWorkspaceChange === 'function' ? window.sidecar.ui.onWorkspaceChange.bind(window.sidecar.ui) : null);
      if (wsGet) {
        try {
          Promise.resolve(wsGet()).then((uris) => {
            if (Array.isArray(uris) && uris.length > 0) {
              currentWorkspacePaths = uris.map(stripFileUriPrefix);
              updateGlobalHeaders();
              populateWorkspaceDropdown();
              populateDropdown();
              renderDetail();
            }
          }).catch(() => {});
          if (wsOnChange) {
            wsOnChange((uris) => {
              if (Array.isArray(uris)) {
                currentWorkspacePaths = uris.map(stripFileUriPrefix);
                updateGlobalHeaders();
                populateWorkspaceDropdown();
                populateDropdown();
                renderDetail();
              }
            });
          }
        } catch {}
      }
    }

    let currentSubagentFilter = 'all';
    let currentTab = 'detail';
    let currentTimeline = [];
    let pendingDeleteId = null;
    let pendingBatchIds = [];
    let batchMode = false;
    let selectedBatchIds = new Set();
    let expandedDrawers = new Set();
    let collapsedSubagents = new Set();
    let unattachedExpanded = false;
    let subagentsCardCollapsed = false;
    let activityFilesOpen = false;
    let isLoadingTimeline = false;
    let loadingOverlayTimer = null;
    let isRefreshing = false;
    let refreshTimeout = null;
    let fileFilterQuery = '';
    let currentCurrency = 'USD';
    let timelineRange = 'all';
    let showSeriesCtx = true;
    let showSeriesCache = true;
    let showSeriesOut = true;
    let listSortBy = 'recent';
    let listDateFilter = '';
    let analyticsPeriod = '30d';
    let analyticsSource = 'all';
    let analyticsIncludeSubs = false;
    let highlightedTurn = null;
    let sidecarAutoFollow = Boolean(IS_SIDECAR);
    let filterDrawerOpen = false;

    function getHostConversationId() {
      if (typeof window === 'undefined') return '';
      if (window.sidecar && window.sidecar.conversationId) return String(window.sidecar.conversationId);
      try {
        const searchStr = typeof window.__ANTIGRAVITY_SIDECAR_SEARCH__ === 'string'
          ? window.__ANTIGRAVITY_SIDECAR_SEARCH__
          : (window.location ? window.location.search : '');
        const p = new URLSearchParams(searchStr || '');
        return p.get('conversationId') || '';
      } catch {
        return '';
      }
    }

    function updateSidecarFollowUi() {
      const btn = document.getElementById('sidecarFollowBtn');
      if (!btn) return;
      if (!IS_SIDECAR) {
        btn.classList.add('hidden');
        return;
      }
      btn.classList.remove('hidden');
      btn.textContent = sidecarAutoFollow ? '● Following' : 'Follow';
      btn.className = sidecarAutoFollow
        ? 'px-2 py-1 rounded-lg text-[10px] font-semibold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 cursor-pointer'
        : 'px-2 py-1 inner-bg border border-color rounded-lg text-[10px] font-semibold fg-color hover:border-blue-500/40 cursor-pointer';
    }

    function updateFilterDrawerUi() {
      const row = document.getElementById('filterControlsRow');
      const btn = document.getElementById('filterDrawerBtn');
      if (btn) btn.classList.remove('hidden');
      if (!row) return;
      setHidden(row, !filterDrawerOpen);
    }

    const CURRENCY_RATES = { USD: { sym: '$', rate: 1 }, INR: { sym: '₹', rate: 84 }, EUR: { sym: '€', rate: 0.92 }, GBP: { sym: '£', rate: 0.79 }, JPY: { sym: '¥', rate: 150 } };
    function formatMoney(usdVal) {
      const cfg = CURRENCY_RATES[currentCurrency] || CURRENCY_RATES.USD;
      const v = (Number(usdVal) || 0) * cfg.rate;
      if (currentCurrency === 'JPY') return cfg.sym + Math.round(v).toLocaleString('en-US');
      return cfg.sym + (v >= 10 ? v.toFixed(2) : v.toFixed(3).replace(/0$/, ''));
    }

    function parseCssColorLum(raw) {
      if (!raw) return null;
      const str = String(raw).trim();
      const rgb = str.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
      if (rgb) return (0.299 * Number(rgb[1]) + 0.587 * Number(rgb[2]) + 0.114 * Number(rgb[3])) / 255;
      const hex = str.match(/^#([0-9a-f]{6})$/i);
      if (hex) {
        const r = parseInt(hex[1].slice(0, 2), 16);
        const g = parseInt(hex[1].slice(2, 4), 16);
        const b = parseInt(hex[1].slice(4, 6), 16);
        return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      }
      return null;
    }

    function syncTheme() {
      try {
        if (typeof document === 'undefined' || !document.documentElement || typeof getComputedStyle !== 'function') return;
        const rootStyle = getComputedStyle(document.documentElement);
        const bgRaw = rootStyle.getPropertyValue('--vscode-editor-background')
          || rootStyle.getPropertyValue('--background')
          || (document.body ? getComputedStyle(document.body).backgroundColor : '');
        const lum = parseCssColorLum(bgRaw);
        if (lum !== null) {
          document.documentElement.setAttribute('data-theme', lum > 0.55 ? 'light' : 'dark');
        }
      } catch {}
    }
    if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.documentElement) {
      try {
        syncTheme();
        new MutationObserver(() => syncTheme()).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
      } catch {}
    }

    function syncSourceDropdown() {
      const el = document.getElementById('sourceSelect');
      if (el && currentDataSource) el.value = currentDataSource;
    }

    function setHidden(el, hide) {
      if (!el || !el.classList) return;
      if (typeof el.classList.toggle === 'function') el.classList.toggle('hidden', Boolean(hide));
      else if (hide) el.classList.add('hidden');
      else el.classList.remove('hidden');
    }

    function escapeHtml(str) {
      if (!str) return '';
      return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function formatTok(n) {
      if (!n || isNaN(n)) return '0';
      if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
      if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k';
      return String(Math.round(n));
    }

    function stripFileUriPrefix(u) {
      let s = String(u || '').trim();
      try { s = decodeURIComponent(s); } catch {}
      s = s.replace(/^file:\/\/\/(?=[a-z]:)/i, '').replace(/^file:\/\//i, '');
      return s;
    }

    function normalizePathStr(p) {
      if (!p) return '';
      let s = stripFileUriPrefix(p);
      s = s.replace(/\\/g, '/').replace(/\/+$/, '');
      if (/^\/[a-z]:\//i.test(s)) s = s.slice(1);
      if (/^[a-z]:/i.test(s) || s.includes(':\\')) s = s.toLowerCase();
      return s;
    }

    function matchConversationWorkspace(conv, wsFilter) {
      if (wsFilter === 'all') return true;
      const rawPaths = Array.isArray(conv.workspacePaths) ? conv.workspacePaths : [];
      if (wsFilter === 'current') {
        if (!currentWorkspacePaths || currentWorkspacePaths.length === 0) return true;
        return currentWorkspacePaths.some(folder => {
          const fp = normalizePathStr(folder);
          if (!fp) return false;
          return rawPaths.some(cp => {
            const p = normalizePathStr(cp);
            if (!p) return false;
            return p === fp || p.startsWith(fp + '/') || fp.startsWith(p + '/');
          });
        });
      }
      if (wsFilter && wsFilter.startsWith('ws:')) {
        const target = wsFilter.slice(3).toLowerCase();
        return rawPaths.some(cp => normalizePathStr(cp).toLowerCase() === target || (cp && cp.toLowerCase() === target))
          || (conv.workspaceName && conv.workspaceName.toLowerCase() === target);
      }
      return true;
    }

    function getWorkspaceFilteredConversations() {
      let list = CONVERSATIONS;
      if (currentDataSource === 'ide' || currentDataSource === 'cli') {
        list = list.filter(c => (c.source === 'cli' ? 'cli' : 'ide') === currentDataSource);
      }
      return list.filter(c => matchConversationWorkspace(c, currentWorkspaceFilter));
    }

    function getFilteredConversations() {
      const wsList = getWorkspaceFilteredConversations();
      if (currentSubagentFilter === 'chats') return wsList.filter(c => !c.isSubagent);
      if (currentSubagentFilter === 'subagents') return wsList.filter(c => c.isSubagent);
      return wsList;
    }

    function needsLazyDetails(conv) {
      if (!conv || !conv.stats) return { needsTimeline: false, needsFiles: false, needsDetails: false, needed: false };
      const s = conv.stats;
      const hasTimeline = Boolean(Array.isArray(s.contextTimeline) && s.contextTimeline.length > 0);
      const needsTimeline = Boolean(!hasTimeline && s.calls > 0);
      const act = s.activity;
      const needsFiles = Boolean(act && (
        (act.filesReadCount > 0 && (!act.filesRead || act.filesRead.length === 0)) ||
        (act.filesModifiedCount > 0 && (!act.filesModified || act.filesModified.length === 0))
      ));
      const needsDetails = Boolean(s.detailsStripped);
      return {
        needsTimeline,
        needsFiles,
        needsDetails,
        needed: needsTimeline || needsFiles || needsDetails
      };
    }

    function showActionStatus(text, isError = false) {
      const el = document.getElementById('actionStatusBanner');
      const txt = document.getElementById('actionStatusText');
      if (!el || !txt) return;
      txt.textContent = text;
      el.className = 'shrink-0 px-2.5 py-1.5 rounded-lg border text-[11px] flex items-center justify-between gap-2 ' +
        (isError ? 'bg-red-500/15 border-red-500/40 text-red-300' : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300');
      el.classList.remove('hidden');
    }

    function syncSelectedConversation(id) {
      selectedId = id;
      highlightedTurn = null;
      const conv = CONVERSATIONS.find(c => c.id === id);
      const lazy = needsLazyDetails(conv);
      if (loadingOverlayTimer && typeof clearTimeout === 'function') clearTimeout(loadingOverlayTimer);
      loadingOverlayTimer = null;
      isLoadingTimeline = false;
      if (lazy.needsTimeline && typeof setTimeout === 'function') {
        loadingOverlayTimer = setTimeout(() => {
          loadingOverlayTimer = null;
          if (selectedId === id) {
            isLoadingTimeline = true;
            renderChart([]);
          }
        }, 120);
      }
      try {
        vscode.postMessage({ command: 'selectConversation', conversationId: id });
        if (lazy.needed) {
          vscode.postMessage({ command: 'getTimeline', conversationId: id });
        }
      } catch {}
    }

    function selectConv(id) {
      if (IS_SIDECAR) {
        const hostId = getHostConversationId();
        if (hostId && id !== hostId) {
          sidecarAutoFollow = false;
          updateSidecarFollowUi();
        }
      }
      syncSelectedConversation(id);
      populateDropdown();
      renderDetail();
      if (currentTab === 'list') {
        switchTab('detail');
      }
    }

    function setSubagentFilter(filter) {
      currentSubagentFilter = filter;
      const allBtn = document.getElementById('chipAllBtn');
      const chatsBtn = document.getElementById('chipChatsBtn');
      const subsBtn = document.getElementById('chipSubagentsBtn');
      const activeCls = 'px-1.5 py-0.5 rounded font-medium bg-blue-500/20 text-blue-400 border border-blue-500/30';
      const idleCls = 'px-1.5 py-0.5 rounded font-medium muted-color';
      if (allBtn) allBtn.className = filter === 'all' ? activeCls : idleCls;
      if (chatsBtn) chatsBtn.className = filter === 'chats' ? activeCls : idleCls;
      if (subsBtn) subsBtn.className = filter === 'subagents' ? activeCls : idleCls;

      const filtered = getFilteredConversations();
      if (filtered.length > 0 && !filtered.some(c => c.id === selectedId)) {
        syncSelectedConversation(filtered[0].id);
      }
      populateDropdown();
      updateGlobalHeaders();
      filterList();
      renderDetail();
    }

    function populateWorkspaceDropdown() {
      const wsSelect = document.getElementById('workspaceSelect');
      if (!wsSelect) return;
      const curVal = currentWorkspaceFilter;
      wsSelect.innerHTML = '';

      const curOpt = document.createElement('option');
      curOpt.value = 'current';
      curOpt.textContent = currentWorkspaceName ? ('Current: ' + currentWorkspaceName) : 'Current Workspace';
      wsSelect.appendChild(curOpt);

      const allOpt = document.createElement('option');
      allOpt.value = 'all';
      allOpt.textContent = 'All Workspaces';
      wsSelect.appendChild(allOpt);

      const seenWs = new Map();
      for (const c of CONVERSATIONS) {
        const paths = Array.isArray(c.workspacePaths) ? c.workspacePaths : [];
        const label = c.workspaceName || (paths[0] ? paths[0].split(/[\\/]/).filter(Boolean).pop() : '');
        if (!label) continue;
        const key = label.toLowerCase();
        if (!seenWs.has(key)) {
          seenWs.set(key, { key: 'ws:' + label, label });
        }
      }
      for (const item of seenWs.values()) {
        const opt = document.createElement('option');
        opt.value = item.key;
        opt.textContent = item.label;
        wsSelect.appendChild(opt);
      }
      wsSelect.value = curVal;
    }

    function populateDropdown() {
      const select = document.getElementById('chatSelect');
      if (!select) return;
      select.innerHTML = '';
      let list = getFilteredConversations();
      if (selectedId && !list.some(c => c.id === selectedId)) {
        const selObj = CONVERSATIONS.find(c => c.id === selectedId);
        if (selObj) list = [selObj, ...list];
      }
      if (list.length === 0 && !selectedId) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'No sessions in current view';
        select.appendChild(opt);
        return;
      }
      const appendGroup = (label, items) => {
        if (!items || items.length === 0) return;
        const target = document.createElement('optgroup');
        target.label = label;
        for (const c of items) {
          const opt = document.createElement('option');
          opt.value = c.id;
          const prefix = c.isSubagent ? '[sub] ' : (c.isRunning ? '● ' : '');
          opt.textContent = prefix + (c.title || 'Untitled').slice(0, 64) + ' (' + formatTok(c.stats ? c.stats.grandTotal : 0) + ')';
          target.appendChild(opt);
        }
        select.appendChild(target);
      };
      const hasMultipleSources = new Set(list.map(x => x.source === 'cli' ? 'cli' : 'ide')).size > 1;
      if (hasMultipleSources) {
        appendGroup('Editor Sessions', list.filter(c => c.source !== 'cli'));
        appendGroup('CLI Terminal Runs', list.filter(c => c.source === 'cli'));
      } else {
        for (const c of list) {
          const opt = document.createElement('option');
          opt.value = c.id;
          const prefix = c.isSubagent ? '[sub] ' : (c.isRunning ? '● ' : '');
          opt.textContent = prefix + (c.title || 'Untitled').slice(0, 64) + ' (' + formatTok(c.stats ? c.stats.grandTotal : 0) + ')';
          select.appendChild(opt);
        }
      }
      if (selectedId && list.some(c => c.id === selectedId)) {
        select.value = selectedId;
      } else if (list.length > 0) {
        select.value = list[0].id;
      }
    }

    function updateGlobalHeaders() {
      const wsList = getWorkspaceFilteredConversations();
      const allCount = wsList.length;
      const chatsCount = wsList.filter(c => !c.isSubagent).length;
      const subsCount = wsList.filter(c => c.isSubagent).length;

      const elAll = document.getElementById('countAll');
      const elChats = document.getElementById('countChats');
      const elSubs = document.getElementById('countSubagents');
      const elTabCount = document.getElementById('tabListCount');
      if (elAll) elAll.textContent = allCount;
      if (elChats) elChats.textContent = chatsCount;
      if (elSubs) elSubs.textContent = subsCount;
      if (elTabCount) elTabCount.textContent = allCount;

      const chipGroup = document.getElementById('subagentChipGroup');
      if (chipGroup) {
        if (subsCount > 0) {
          chipGroup.classList.remove('hidden');
          chipGroup.classList.add('flex');
        } else {
          chipGroup.classList.remove('flex');
          chipGroup.classList.add('hidden');
          if (currentSubagentFilter !== 'all') currentSubagentFilter = 'all';
        }
      }

      let gInput = 0, gCached = 0, gOutput = 0;
      let recentInput = 0, recentCached = 0;
      let excludedInput = 0, excludedOutput = 0;
      const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      let anyRunning = false;

      for (const c of wsList) {
        if (c.isRunning) anyRunning = true;
        if (!c.stats) continue;
        const inp = c.stats.totalInput || 0;
        const out = c.stats.totalOutput || 0;
        const cac = c.stats.totalCached || 0;
        let included = true;
        if (currentSubagentFilter === 'chats' && c.isSubagent) included = false;
        if (currentSubagentFilter === 'subagents' && !c.isSubagent) included = false;

        if (included) {
          gInput += inp;
          gCached += cac;
          gOutput += out;
          if ((c.mtimeMs || 0) >= sevenDaysAgo) {
            recentInput += inp;
            recentCached += cac;
          }
        } else {
          excludedInput += inp;
          excludedOutput += out;
        }
      }

      const gTot = gInput + gOutput;
      const excludedTot = excludedInput + excludedOutput;
      const gHit = gInput > 0 ? ((gCached / gInput) * 100).toFixed(1) : '0.0';
      const rHit = recentInput > 0 ? ((recentCached / recentInput) * 100).toFixed(1) : gHit;

      const liveEl = document.getElementById('liveStatusPill');
      if (liveEl) {
        if (anyRunning) {
          liveEl.textContent = 'LIVE';
          liveEl.className = 'px-1.5 py-0.2 rounded text-[9px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 animate-pulse';
        } else {
          liveEl.textContent = 'IDLE';
          liveEl.className = 'px-1.5 py-0.2 rounded text-[9px] font-bold bg-zinc-500/20 muted-color border border-color';
        }
      }

      const elTot = document.getElementById('headerTotalTokens');
      const elHit = document.getElementById('headerHitRate');
      const elRec = document.getElementById('headerRecentHitRate');
      const elExcl = document.getElementById('headerExcludedTokens');
      if (elTot) elTot.textContent = (gTot / 1_000_000).toFixed(1) + 'M';
      if (elHit) elHit.textContent = gHit + '%';
      if (elRec) elRec.textContent = rHit + '%';
      if (elExcl) {
        if (currentSubagentFilter === 'chats' && excludedTot > 0) {
          elExcl.textContent = ' · +' + (excludedTot / 1_000_000).toFixed(1) + 'M in subagents';
        } else if (currentSubagentFilter === 'subagents' && excludedTot > 0) {
          elExcl.textContent = ' · +' + (excludedTot / 1_000_000).toFixed(1) + 'M in chats';
        } else {
          elExcl.textContent = '';
        }
      }
    }

    function switchTab(tab) {
      currentTab = tab;
      const detailView = document.getElementById('detailView');
      const listView = document.getElementById('listView');
      const analyticsView = document.getElementById('analyticsView');
      const detailBtn = document.getElementById('tabDetailBtn');
      const listBtn = document.getElementById('tabListBtn');
      const analyticsBtn = document.getElementById('tabAnalyticsBtn');
      const activeCls = 'flex items-center gap-1 px-2 py-1 rounded font-medium transition-colors bg-blue-500/20 text-blue-400 border border-blue-500/30 shadow-sm';
      const idleCls = 'flex items-center gap-1 px-2 py-1 rounded font-medium transition-colors muted-color hover:opacity-90';

      setHidden(detailView, tab !== 'detail');
      setHidden(listView, tab !== 'list');
      setHidden(analyticsView, tab !== 'analytics');
      if (detailBtn) detailBtn.className = tab === 'detail' ? activeCls : idleCls;
      if (listBtn) listBtn.className = tab === 'list' ? activeCls : idleCls;
      if (analyticsBtn) analyticsBtn.className = tab === 'analytics' ? activeCls : idleCls;

      if (tab === 'detail') {
        const conv = CONVERSATIONS.find(c => c.id === selectedId);
        if (conv && conv.stats) renderChart(getScrubbedTimeline(conv.stats.contextTimeline || []));
      } else if (tab === 'list') {
        filterList();
      } else if (tab === 'analytics') {
        renderAnalytics();
      }
    }

    function getFilteredSessionsList() {
      let filtered = getWorkspaceFilteredConversations().slice();
      if (listDateFilter) {
        filtered = filtered.filter(c => c.stats && c.stats.dailyBuckets && c.stats.dailyBuckets[listDateFilter]);
      }

      if (listSortBy === 'disk') filtered.sort((a, b) => (b.storageBytes || 0) - (a.storageBytes || 0));
      else if (listSortBy === 'tokens') filtered.sort((a, b) => ((b.stats && b.stats.grandTotal) || 0) - ((a.stats && a.stats.grandTotal) || 0));
      else if (listSortBy === 'steps') filtered.sort((a, b) => (b.stepCount || 0) - (a.stepCount || 0));
      else filtered.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));

      return filtered;
    }

    function filterList() {
      const wsList = getWorkspaceFilteredConversations();
      const heading = document.getElementById('listHeading');
      const subHeading = document.getElementById('listSubHeading');
      const humanCount = wsList.filter(c => !c.isSubagent).length;
      const subCount = wsList.filter(c => c.isSubagent).length;

      if (heading) {
        if (currentSubagentFilter === 'chats') heading.textContent = 'Conversation History (' + humanCount + ' chats)';
        else if (currentSubagentFilter === 'subagents') heading.textContent = 'Subagent Sessions (' + subCount + ' subagents)';
        else heading.textContent = 'Conversation History (' + wsList.length + ' sessions)';
      }
      if (subHeading) {
        const wsLabel = currentWorkspaceFilter === 'all' ? 'All Workspaces'
          : (currentWorkspaceFilter.startsWith('ws:') ? currentWorkspaceFilter.slice(3) : (currentWorkspaceName || 'Current Workspace'));
        subHeading.textContent = 'Showing: ' + wsLabel + ' · Click any session to inspect';
      }

      const filtered = getFilteredSessionsList();

      const datePill = document.getElementById('listDateFilterPill');
      if (datePill) {
        if (listDateFilter) {
          datePill.textContent = 'Date: ' + listDateFilter + ' ×';
          datePill.classList.remove('hidden');
        } else {
          datePill.classList.add('hidden');
        }
      }

      const searchEl = document.getElementById('searchInput');
      const q = (searchEl && searchEl.value ? searchEl.value : '').toLowerCase().trim();
      renderList(filtered, q);
    }

    function updateBatchUi() {
      const bar = document.getElementById('batchActionBar');
      const countEl = document.getElementById('batchSelectedCount');
      const delBtn = document.getElementById('batchDeleteBtn');
      const toggleBtn = document.getElementById('batchToggleBtn');
      setHidden(bar, !batchMode);
      if (countEl) countEl.textContent = String(selectedBatchIds.size);
      if (delBtn) delBtn.disabled = selectedBatchIds.size === 0;
      if (toggleBtn) toggleBtn.textContent = batchMode ? 'Done' : 'Batch Clean';
    }

    function renderList(wsList, q) {
      const container = document.getElementById('convList');
      if (!container) return;
      container.innerHTML = '';

      if (!wsList || wsList.length === 0) {
        container.innerHTML = '<div class="text-xs muted-color p-4 text-center">No sessions found</div>';
        return;
      }

      const allIds = new Set(wsList.map(x => x.id));
      const directChildren = new Map();
      const unattachedSubs = [];

      for (const c of wsList) {
        if (!c.isSubagent) continue;
        if (c.parentConversationId && allIds.has(c.parentConversationId)) {
          if (!directChildren.has(c.parentConversationId)) directChildren.set(c.parentConversationId, []);
          directChildren.get(c.parentConversationId).push(c);
        } else {
          unattachedSubs.push(c);
        }
      }

      const countDescendants = (pid, seenSet = new Set()) => {
        const kids = directChildren.get(pid) || [];
        let tot = 0;
        for (const k of kids) {
          if (seenSet.has(k.id)) continue;
          seenSet.add(k.id);
          tot += 1 + countDescendants(k.id, seenSet);
        }
        return tot;
      };

      const matchesSearch = (c) => !q || (c.title && c.title.toLowerCase().includes(q)) || (c.id && c.id.toLowerCase().includes(q));
      const hasAnyMatch = (c, seenSet = new Set()) => {
        if (seenSet.has(c.id)) return false;
        seenSet.add(c.id);
        if (matchesSearch(c)) return true;
        return (directChildren.get(c.id) || []).some(k => hasAnyMatch(k, seenSet));
      };

      function createConvRow(c, nodeOpts = null) {
        const isSel = c.id === selectedId;
        const isAct = c.id === currentActiveId;
        const el = document.createElement('div');
        el.className = 'p-2 inner-bg border rounded-lg cursor-pointer transition-colors flex items-center justify-between gap-2 text-xs '
          + (isSel ? 'border-blue-500/60 bg-blue-500/10' : 'border-color hover:border-blue-500/30');
        el.onclick = () => {
          if (batchMode) {
            if (selectedBatchIds.has(c.id)) selectedBatchIds.delete(c.id);
            else selectedBatchIds.add(c.id);
            updateBatchUi();
            renderList(wsList, q);
          } else {
            selectConv(c.id);
          }
        };

        const left = document.createElement('div');
        left.className = 'flex items-center gap-2 min-w-0 flex-1';
        if (batchMode) {
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = selectedBatchIds.has(c.id);
          cb.onclick = (e) => {
            e.stopPropagation();
            if (cb.checked) selectedBatchIds.add(c.id);
            else selectedBatchIds.delete(c.id);
            updateBatchUi();
          };
          left.appendChild(cb);
        }

        const titleWrap = document.createElement('div');
        titleWrap.className = 'min-w-0 flex-1';
        const titleLine = document.createElement('div');
        titleLine.className = 'font-medium fg-color truncate flex items-center gap-1.5';
        if (c.isRunning) {
          const dot = document.createElement('span');
          dot.className = 'w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0';
          titleLine.appendChild(dot);
        }
        const tSpan = document.createElement('span');
        tSpan.className = 'truncate';
        tSpan.textContent = c.isSubagent && c.agentName ? ('[' + c.agentName + '] ' + (c.title || 'Untitled')) : (c.title || 'Untitled Conversation');
        titleLine.appendChild(tSpan);
        if (c.isOrphan) {
          const gBadge = document.createElement('span');
          gBadge.className = 'px-1 py-0.2 rounded text-[9px] bg-red-500/20 text-red-400 border border-red-500/30 shrink-0';
          gBadge.textContent = 'GHOST';
          titleLine.appendChild(gBadge);
        }
        if (isAct) {
          const aBadge = document.createElement('span');
          aBadge.className = 'px-1 py-0.2 rounded text-[9px] bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 shrink-0';
          aBadge.textContent = 'ACTIVE';
          titleLine.appendChild(aBadge);
        }
        titleWrap.appendChild(titleLine);

        const subLine = document.createElement('div');
        subLine.className = 'text-[10px] muted-color truncate';
        const warm = c.stats ? (c.stats.warmCacheRate ?? c.stats.cacheVolumeRate ?? '0.0') : '0.0';
        const costStr = c.stats && c.stats.estCost ? (' · ' + formatMoney(c.stats.estCost)) : '';
        subLine.textContent = (c.stats ? (c.stats.modelName || '') : '') + ' · Cache ' + warm + '%' + costStr + ' · ' + (c.storageMB || '0.0') + ' MB';
        titleWrap.appendChild(subLine);
        left.appendChild(titleWrap);
        el.appendChild(left);

        const right = document.createElement('div');
        right.className = 'flex items-center gap-1.5 shrink-0';
        const tokBadge = document.createElement('span');
        tokBadge.className = 'font-mono text-[11px] font-semibold text-emerald-400';
        tokBadge.textContent = formatTok(c.stats ? c.stats.grandTotal : 0);
        right.appendChild(tokBadge);

        if (nodeOpts && nodeOpts.hasKids) {
          const pill = document.createElement('button');
          pill.className = 'sub-toggle-pill px-1.5 py-0.5 rounded text-[9px] inner-bg border border-color text-purple-300 cursor-pointer';
          pill.textContent = (nodeOpts.collapsed ? '▸ ' : '▾ ') + nodeOpts.count + ' sub';
          pill.onclick = (e) => {
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
            const nowCollapsed = !collapsedSubagents.has(c.id);
            if (nowCollapsed) collapsedSubagents.add(c.id);
            else collapsedSubagents.delete(c.id);
            pill.textContent = (nowCollapsed ? '▸ ' : '▾ ') + nodeOpts.count + ' sub';
            if (nodeOpts.onToggle) nodeOpts.onToggle(nowCollapsed);
          };
          right.appendChild(pill);
        }

        el.appendChild(right);
        return el;
      }

      function appendChildNodes(parentEl, items, depth) {
        for (const child of items) {
          if (q && !hasAnyMatch(child)) continue;
          const kids = directChildren.get(child.id) || [];
          const hasKids = kids.length > 0;
          const isCollapsed = collapsedSubagents.has(child.id) && !q;
          let nested = null;
          if (hasKids) {
            nested = document.createElement('div');
            nested.className = 'pl-3 ml-2 border-l border-purple-500/30 space-y-1';
            if (isCollapsed) nested.classList.add('hidden');
            appendChildNodes(nested, kids, depth + 1);
          }
          parentEl.appendChild(createConvRow(child, hasKids ? {
            hasKids: true,
            count: countDescendants(child.id),
            collapsed: isCollapsed,
            onToggle: (nowCollapsed) => setHidden(nested, nowCollapsed)
          } : null));
          if (nested) parentEl.appendChild(nested);
        }
      }

      if (currentSubagentFilter === 'subagents') {
        for (const s of wsList.filter(x => x.isSubagent && matchesSearch(x))) {
          container.appendChild(createConvRow(s));
        }
        return;
      }

      const humanChats = wsList.filter(c => !c.isSubagent);
      for (const h of humanChats) {
        const directKids = directChildren.get(h.id) || [];
        if (q && !hasAnyMatch(h)) continue;
        container.appendChild(createConvRow(h));

        if (currentSubagentFilter !== 'chats' && directKids.length > 0) {
          const totalSubs = countDescendants(h.id);
          const isDrawerOpen = expandedDrawers.has(h.id) || Boolean(q);
          const drawerWrap = document.createElement('div');
          drawerWrap.className = 'pl-2 ml-2 border-l border-purple-500/30 space-y-1';

          const hdrRow = document.createElement('div');
          hdrRow.className = 'text-[10px] font-semibold text-purple-300 px-1.5 py-0.5 cursor-pointer flex items-center justify-between rounded hover:bg-purple-500/10';
          hdrRow.innerHTML = '<span>Subagents (' + totalSubs + ')</span><span>' + (isDrawerOpen ? '▼' : '▶') + '</span>';
          hdrRow.onclick = () => {
            if (expandedDrawers.has(h.id)) expandedDrawers.delete(h.id);
            else expandedDrawers.add(h.id);
            renderList(wsList, q);
          };

          const childListDiv = document.createElement('div');
          childListDiv.className = (isDrawerOpen ? '' : 'hidden ') + 'space-y-1';
          appendChildNodes(childListDiv, directKids, 0);

          drawerWrap.appendChild(hdrRow);
          drawerWrap.appendChild(childListDiv);
          container.appendChild(drawerWrap);
        }
      }

      if (currentSubagentFilter !== 'chats' && unattachedSubs.length > 0) {
        const matchedUnattached = unattachedSubs.filter(u => hasAnyMatch(u));
        if (matchedUnattached.length > 0) {
          const groupWrap = document.createElement('div');
          groupWrap.className = 'pt-1';
          const hdr = document.createElement('div');
          hdr.className = 'text-[10px] font-semibold muted-color px-1 py-1 cursor-pointer flex items-center justify-between';
          hdr.innerHTML = '<span>Orphan / Standalone Subagents (' + matchedUnattached.length + ')</span><span>' + (unattachedExpanded ? '▼' : '▶') + '</span>';
          hdr.onclick = () => {
            unattachedExpanded = !unattachedExpanded;
            renderList(wsList, q);
          };
          groupWrap.appendChild(hdr);
          if (unattachedExpanded || q) {
            const box = document.createElement('div');
            box.className = 'space-y-1 mt-1';
            appendChildNodes(box, matchedUnattached, 0);
            groupWrap.appendChild(box);
          }
          container.appendChild(groupWrap);
        }
      }
    }

    function promptDeleteCurrent() {
      if (selectedId) openDeleteModal(selectedId);
    }

    function openDeleteModal(id) {
      const conv = CONVERSATIONS.find(c => c.id === id);
      if (!conv) return;
      pendingBatchIds = [];
      pendingDeleteId = id;
      const titleEl = document.getElementById('delModalTitle');
      const sizeEl = document.getElementById('delModalSize');
      const pathDescEl = document.getElementById('delModalPathDesc');
      const actWarn = document.getElementById('delModalActiveWarning');
      if (titleEl) titleEl.textContent = (conv.title || 'Untitled') + ' ';
      if (sizeEl) sizeEl.textContent = (conv.storageMB || '0.0') + ' MB';
      if (pathDescEl) pathDescEl.textContent = 'SQLite DB, Brain artifacts, annotations, logs & catalog row';
      setHidden(actWarn, conv.id !== currentActiveId);
      const modal = document.getElementById('deleteModal');
      if (modal) modal.classList.remove('hidden');
    }

    function openBatchDeleteModal(ids) {
      if (!ids || ids.length === 0) return;
      pendingDeleteId = null;
      pendingBatchIds = ids.slice();
      const totalBytes = pendingBatchIds.reduce((sum, id) => {
        const c = CONVERSATIONS.find(x => x.id === id);
        return sum + (c && c.storageBytes ? c.storageBytes : 0);
      }, 0);
      const titleEl = document.getElementById('delModalTitle');
      const sizeEl = document.getElementById('delModalSize');
      const pathDescEl = document.getElementById('delModalPathDesc');
      const actWarn = document.getElementById('delModalActiveWarning');
      if (titleEl) titleEl.textContent = pendingBatchIds.length + ' selected conversations ';
      if (sizeEl) sizeEl.textContent = (totalBytes / (1024 * 1024)).toFixed(1) + ' MB';
      if (pathDescEl) pathDescEl.textContent = 'Batch 7-layer purge across databases, Brain folders & catalog rows';
      setHidden(actWarn, !pendingBatchIds.includes(currentActiveId));
      const modal = document.getElementById('deleteModal');
      if (modal) modal.classList.remove('hidden');
    }

    function closeDeleteModal() {
      pendingDeleteId = null;
      pendingBatchIds = [];
      const modal = document.getElementById('deleteModal');
      if (modal) modal.classList.add('hidden');
    }

    function confirmDeleteExec() {
      const btn = document.getElementById('delModalConfirmBtn');
      if (btn) btn.disabled = true;
      if (pendingBatchIds.length > 0) {
        try { vscode.postMessage({ command: 'deleteConversations', conversationIds: pendingBatchIds.slice() }); } catch {}
        selectedBatchIds.clear();
        batchMode = false;
        updateBatchUi();
      } else if (pendingDeleteId) {
        const targetConv = CONVERSATIONS.find(x => x.id === pendingDeleteId);
        try {
          vscode.postMessage({
            command: 'deleteConversation',
            conversationId: pendingDeleteId,
            title: targetConv ? targetConv.title : ''
          });
        } catch {}
      }
      if (btn) btn.disabled = false;
      closeDeleteModal();
    }

    function getScrubbedTimeline(timeline) {
      if (!Array.isArray(timeline) || timeline.length === 0) return [];
      if (timelineRange === 'since_compact') {
        let lastCompactIdx = -1;
        for (let i = timeline.length - 1; i >= 1; i--) {
          if (timeline[i] && timeline[i].isCompacted) {
            lastCompactIdx = i;
            break;
          }
        }
        return lastCompactIdx >= 0 ? timeline.slice(lastCompactIdx) : timeline;
      }
      const n = parseInt(timelineRange, 10);
      if (Number.isFinite(n) && n > 0 && timeline.length > n) {
        return timeline.slice(-n);
      }
      return timeline;
    }

    function toggleSubagentsCollapse() {
      subagentsCardCollapsed = !subagentsCardCollapsed;
      updateSubagentsCollapseState();
    }

    function updateSubagentsCollapseState() {
      const list = document.getElementById('subagentsList');
      const chevron = document.getElementById('subagentsChevron');
      const label = document.getElementById('subagentsToggleLabel');
      if (!list) return;
      setHidden(list, subagentsCardCollapsed);
      if (chevron) chevron.textContent = subagentsCardCollapsed ? '▶' : '▼';
      if (label) label.textContent = subagentsCardCollapsed ? 'Expand' : 'Collapse';
    }

    function toggleActivityFiles() {
      activityFilesOpen = !activityFilesOpen;
      updateActivityFilesState();
    }

    function updateActivityFilesState() {
      const drawer = document.getElementById('actFilesDrawer');
      const chevron = document.getElementById('actFilesChevron');
      if (!drawer) return;
      setHidden(drawer, !activityFilesOpen);
      if (chevron) chevron.textContent = activityFilesOpen ? '▲' : '▼';
    }

    function renderDrawerFiles(qStr) {
      const conv = CONVERSATIONS.find(c => c.id === selectedId);
      const act = (conv && conv.stats && conv.stats.activity) || {};
      const allRead = Array.isArray(act.filesRead) ? act.filesRead : [];
      const allMod = Array.isArray(act.filesModified) ? act.filesModified : [];
      const q = (qStr || '').toLowerCase().trim();
      const filteredRead = q ? allRead.filter(p => p.toLowerCase().includes(q)) : allRead;
      const filteredMod = q ? allMod.filter(p => p.toLowerCase().includes(q)) : allMod;

      const rCnt = document.getElementById('actDrawerReadCount');
      const mCnt = document.getElementById('actDrawerModCount');
      if (rCnt) rCnt.textContent = String(filteredRead.length);
      if (mCnt) mCnt.textContent = String(filteredMod.length);

      const renderItems = (items, emptyMsg) => {
        if (!items || items.length === 0) return '<div class="muted-color italic text-[10px]">' + emptyMsg + '</div>';
        return items.slice(0, 120).map(fp =>
          '<div tabindex="0" role="button" class="file-item-clickable px-1.5 py-0.5 rounded hover:bg-blue-500/15 truncate cursor-pointer" data-file-path="' + escapeHtml(fp) + '" title="' + escapeHtml(fp) + '">' + escapeHtml(fp) + '</div>'
        ).join('');
      };
      const rEl = document.getElementById('actDrawerReadList');
      const mEl = document.getElementById('actDrawerModList');
      if (rEl) rEl.innerHTML = renderItems(filteredRead, 'No files read');
      if (mEl) mEl.innerHTML = renderItems(filteredMod, 'No files modified');
    }

    function renderDetailSubagentTree(directItems, treeContainer, depth = 0, childrenMap = null) {
      if (depth === 0) treeContainer.innerHTML = '';
      if (!directItems || directItems.length === 0) return;

      for (const sub of directItems) {
        const kids = (childrenMap && childrenMap.get(sub.id)) || CONVERSATIONS.filter(x => x.parentConversationId === sub.id);
        const hasKids = kids.length > 0;
        const isCollapsed = collapsedSubagents.has(sub.id);

        const row = document.createElement('div');
        row.className = 'p-1.5 inner-bg border border-color hover:border-purple-500/40 rounded-lg flex items-center justify-between gap-2 text-[11px] cursor-pointer';
        row.onclick = () => selectConv(sub.id);

        const sStats = sub.stats || {};
        const used = sStats.currentContext || sStats.totalNonCached || 0;
        const ceil = sStats.contextLimit || 256000;
        const pct = Math.min(100, Math.round((used / ceil) * 100));
        const costBadge = formatMoney(sStats.estCost || 0) + ' (saved ' + formatMoney(sStats.netCacheSaved || sStats.readSavings || 0) + ')';

        const leftDiv = document.createElement('div');
        leftDiv.className = 'min-w-0 flex-1 flex items-center gap-1.5';
        const dotSpan = document.createElement('span');
        dotSpan.className = (sub.isRunning ? 'bg-emerald-400 animate-pulse ' : 'bg-zinc-500 ') + 'w-1.5 h-1.5 rounded-full inline-block shrink-0';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'truncate font-medium fg-color';
        nameSpan.textContent = (sub.agentName ? ('[' + sub.agentName + '] ') : '') + (sub.title || 'Subagent');
        const costSpan = document.createElement('span');
        costSpan.className = 'text-[9px] font-mono text-amber-400 hidden sm:inline shrink-0';
        costSpan.textContent = costBadge;
        leftDiv.appendChild(dotSpan);
        leftDiv.appendChild(nameSpan);
        leftDiv.appendChild(costSpan);

        const rightDiv = document.createElement('div');
        rightDiv.className = 'flex items-center gap-1.5 shrink-0';
        const headroomSpan = document.createElement('span');
        headroomSpan.className = 'subHeadroomBadge px-1.5 py-0.2 rounded text-[9px] inner-bg border border-color text-cyan-300 font-mono';
        headroomSpan.textContent = formatTok(used) + ' / ' + formatTok(ceil) + ' (' + pct + '%)';
        rightDiv.appendChild(headroomSpan);

        let nestedDiv = null;
        if (hasKids) {
          nestedDiv = document.createElement('div');
          nestedDiv.className = 'pl-3 ml-2 border-l border-purple-500/30 space-y-1';
          if (isCollapsed) nestedDiv.classList.add('hidden');
          renderDetailSubagentTree(kids, nestedDiv, depth + 1, childrenMap);

          const pill = document.createElement('button');
          pill.className = 'detail-sub-toggle-pill px-1.5 py-0.2 rounded text-[9px] inner-bg border border-color text-purple-300 font-mono cursor-pointer';
          pill.textContent = (isCollapsed ? '▸ ' : '▾ ') + kids.length + ' sub';
          pill.onclick = (e) => {
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
            const nowCollapsed = !collapsedSubagents.has(sub.id);
            if (nowCollapsed) collapsedSubagents.add(sub.id);
            else collapsedSubagents.delete(sub.id);
            pill.textContent = (nowCollapsed ? '▸ ' : '▾ ') + kids.length + ' sub';
            setHidden(nestedDiv, nowCollapsed);
          };
          rightDiv.appendChild(pill);
        }

        row.appendChild(leftDiv);
        row.appendChild(rightDiv);
        treeContainer.appendChild(row);

        if (nestedDiv) treeContainer.appendChild(nestedDiv);
      }
    }

    function formatQuotaResetLabel(qBucket, updatedAt) {
      if (!qBucket) return '';
      const resetVal = qBucket.reset_time || qBucket.reset_in_seconds || qBucket.reset_seconds;
      const isSentinel = typeof resetVal === 'string' && resetVal.indexOf('1970-01-01T00:00:00') === 0;
      if (isSentinel || resetVal === null || resetVal === undefined || resetVal === '') return '';
      const elapsedSecs = updatedAt > 0 ? Math.max(0, Math.floor((Date.now() - updatedAt) / 1000)) : 0;
      let secs = 0;
      if (typeof resetVal === 'number') {
        if (resetVal > 1000000000000) secs = Math.floor((resetVal - Date.now()) / 1000);
        else if (resetVal > 1000000000) secs = Math.floor(resetVal - Date.now() / 1000);
        else secs = Math.floor(resetVal) - elapsedSecs;
      } else if (typeof resetVal === 'string') {
        const parsed = Date.parse(resetVal);
        if (!isNaN(parsed)) secs = Math.floor((parsed - Date.now()) / 1000);
      }
      if (secs <= 0) return '';
      const m = Math.floor(secs / 60);
      const h = Math.floor(m / 60);
      const rm = m % 60;
      if (h >= 24) {
        const d = Math.floor(h / 24);
        return d + 'd ' + (h % 24) + 'h';
      }
      return h > 0 ? h + 'h ' + rm + 'm' : m + 'm';
    }

    function bucketPctOf(b) {
      return b.remaining_fraction != null
        ? Math.round(Number(b.remaining_fraction) * 100)
        : Math.round(Number(b.remaining_percentage));
    }

    function updateQuotaBadge(conv, s) {
      const quotaBadgeEl = document.getElementById('quotaBadge');
      const quotaValEl = document.getElementById('quotaBadgeVal');
      if (!quotaBadgeEl || !quotaValEl) return;

      const pickValid = (b) => (b && typeof b === 'object' && b.disabled !== true && (b.remaining_fraction != null || b.remaining_percentage != null)) ? b : null;
      let qBucket = null;
      let wBucket = null;
      let pKey = '';
      let allEntries = [];

      if (currentQuota && typeof currentQuota === 'object') {
        if (currentQuota.disabled !== true && (currentQuota.remaining_fraction != null || currentQuota.remaining_percentage != null)) {
          qBucket = currentQuota;
          allEntries = [['default', currentQuota]];
        } else {
          const mName = (s && s.modelName) || (conv && conv.modelName) || '';
          allEntries = Object.entries(currentQuota).filter(([, v]) => pickValid(v));
          if (allEntries.length > 0) {
            let pool = 'gemini';
            if (/argon/i.test(mName)) pool = 'argon';
            else if (/carbon/i.test(mName)) pool = 'carbon';
            else if (mName && mName !== 'Gemini' && !/gemini/i.test(mName)) pool = '3p';

            const matchesPool = (k) => {
              const kl = k.toLowerCase();
              if (kl.includes(pool)) return true;
              return pool === '3p' && /claude|sonnet|opus|gpt|o1|o3|o4/.test(kl);
            };
            const is5h = (k) => /5h|five|hourly/i.test(k);
            const isWk = (k) => /week|7d/i.test(k);
            const findE = (pred) => allEntries.find(([k]) => pred(k));
            const pEntry = findE(k => k === pool + '-5h') || findE(k => matchesPool(k) && is5h(k)) || findE(k => k === pool + '-weekly') || findE(matchesPool) || findE(is5h) || allEntries[0];
            qBucket = pEntry ? pEntry[1] : null;
            pKey = pEntry ? pEntry[0] : '';
            const wEntry = findE(k => k === pool + '-weekly' && k !== pKey) || findE(k => matchesPool(k) && isWk(k) && k !== pKey) || findE(k => isWk(k) && k !== pKey);
            wBucket = wEntry ? wEntry[1] : null;
          }
        }
      }

      if (qBucket) {
        const updatedAt = currentQuota && typeof currentQuota.updated_at === 'number' ? currentQuota.updated_at : 0;
        const qPct = bucketPctOf(qBucket);
        const qReset = formatQuotaResetLabel(qBucket, updatedAt);
        const pPrefix = (pKey && /week|7d/i.test(pKey)) ? 'Wk: ' : '5h: ';
        let label = pPrefix + qPct + '%' + (qReset ? ' (' + qReset + ')' : '');
        if (wBucket) {
          const wPct = bucketPctOf(wBucket);
          const wReset = formatQuotaResetLabel(wBucket, updatedAt);
          label += ' · Wk: ' + wPct + '%' + (wReset ? ' (' + wReset + ')' : '');
        }
        const staleSuffix = currentQuota && currentQuota.stale ? ' · stale' : '';
        const nextText = label + staleSuffix;
        if (quotaValEl.textContent !== nextText) quotaValEl.textContent = nextText;
        quotaBadgeEl.title = allEntries.map(([k, b]) => {
          const r = formatQuotaResetLabel(b, updatedAt);
          return k + ': ' + bucketPctOf(b) + '%' + (r ? ' (resets in ' + r + ')' : '');
        }).join('\n');
        quotaBadgeEl.classList.remove('hidden');
      } else {
        quotaBadgeEl.classList.add('hidden');
      }
    }

    function updateTtlIndicator(conv, s) {
      const ttlEl = document.getElementById('kpiCacheTtl');
      const warmEl = document.getElementById('kpiWarmCache');
      const subLblEl = document.getElementById('kpiWarmSubLabel');
      const lineages = Array.isArray(s && s.modelLineages) ? s.modelLineages : [];
      const activeLineage = lineages.find(l => l.modelName === (s && s.modelName))
        || (lineages.length > 0 ? lineages[lineages.length - 1] : null);
      const isAnthropic = Boolean(
        (activeLineage && activeLineage.ttlSec > 0) ||
        /claude|sonnet|opus/i.test((s && s.modelName) || '')
      );
      const warmWindowSec = (activeLineage && activeLineage.ttlSec > 0) ? activeLineage.ttlSec : (isAnthropic ? 300 : 1800);
      const recentPct = (s && s.warmCacheRate != null) ? s.warmCacheRate : ((s && s.cacheVolumeRate) || '0.0');
      const elapsedSec = (conv && conv.mtimeMs) ? Math.max(0, Math.floor((Date.now() - conv.mtimeMs) / 1000)) : Infinity;
      const isLiveWarm = elapsedSec <= warmWindowSec;

      if (warmEl) {
        if (isLiveWarm) {
          warmEl.textContent = recentPct + '%';
          warmEl.className = elapsedSec <= 300
            ? 'text-sm font-bold text-emerald-400'
            : 'text-sm font-bold text-amber-400';
        } else {
          warmEl.textContent = '0% · Cold';
          warmEl.className = 'text-sm font-bold muted-color';
        }
      }
      if (subLblEl) {
        const winN = (s && s.recentWindowTurns > 0) ? s.recentWindowTurns : 15;
        subLblEl.textContent = isLiveWarm ? 'Lifetime:' : ('Rec ' + winN + 't: ' + recentPct + '% · Life:');
      }
      const subRowEl = document.getElementById('kpiWarmSubRow');
      if (subRowEl && subRowEl.textContent != null) {
        subRowEl.title = subRowEl.textContent;
      }

      if (!ttlEl) return;
      if (!conv || !conv.mtimeMs) {
        ttlEl.classList.add('hidden');
        return;
      }
      ttlEl.classList.remove('hidden');
      if (isAnthropic) {
        const rem = Math.max(0, warmWindowSec - elapsedSec);
        if (rem > 0) {
          const m = Math.floor(rem / 60);
          const sec = rem % 60;
          ttlEl.textContent = 'TTL ' + m + ':' + String(sec).padStart(2, '0');
          ttlEl.className = 'font-mono text-emerald-400';
        } else {
          ttlEl.textContent = 'COLD';
          ttlEl.className = 'font-mono muted-color';
        }
      } else if (elapsedSec <= 300) {
        ttlEl.textContent = 'HOT';
        ttlEl.className = 'font-mono text-emerald-400';
      } else if (elapsedSec <= 1800) {
        ttlEl.textContent = 'IDLE ' + Math.floor(elapsedSec / 60) + 'm';
        ttlEl.className = 'font-mono text-amber-400';
      } else {
        ttlEl.textContent = 'COLD';
        ttlEl.className = 'font-mono muted-color';
      }
    }

    function renderDetail() {
      const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
      const conv = CONVERSATIONS.find(c => c.id === selectedId);
      if (!conv || !conv.stats) {
        setTxt('chatTitle', 'No session selected');
        setTxt('chatMeta', 'ID: --');
        setTxt('chatDiskVal', '0.0 MB');
        setTxt('grandTotalText', '0');
        setTxt('contextHealthPct', '0.0%');
        setTxt('contextHealthUsed', '0');
        setTxt('kpiWarmCache', '0%');
        const chartSvg = document.getElementById('timelineSvg');
        if (chartSvg) chartSvg.innerHTML = '';
        return;
      }
      const s = conv.stats;
      setTxt('chatBadge', s.modelName || 'gemini');
      setTxt('chatTitle', conv.title || 'Untitled Conversation');
      setTxt('chatDiskVal', (conv.storageMB || '0.0') + ' MB');
      setTxt('grandTotalText', formatTok(s.grandTotal || 0));

      const modDate = conv.lastModified ? new Date(conv.lastModified).toLocaleString() : new Date(conv.mtimeMs || Date.now()).toLocaleString();
      setTxt('chatMeta', 'ID: ' + conv.id.slice(0, 8) + '... · Calls: ' + (s.calls || 0) + ' · ' + modDate);

      const srcEl = document.getElementById('sourceBadgeDetail');
      if (srcEl) {
        srcEl.textContent = conv.source === 'cli' ? 'CLI' : 'IDE / App';
        srcEl.classList.remove('hidden');
      }
      const subEl = document.getElementById('subagentBadge');
      if (subEl) {
        setHidden(subEl, !conv.isSubagent);
        setTxt('chatAgentVal', conv.agentRole || conv.agentName || 'subagent');
      }
      const wsEl = document.getElementById('workspaceBadge');
      if (wsEl) {
        setHidden(wsEl, !conv.workspaceName);
        if (conv.workspaceName) setTxt('chatWorkspaceVal', conv.workspaceName);
      }
      const bcEl = document.getElementById('subagentBreadcrumb');
      if (bcEl) {
        const ancestors = [];
        let curId = conv.parentConversationId;
        const seenAnc = new Set([conv.id]);
        while (curId && !seenAnc.has(curId) && ancestors.length < 8) {
          seenAnc.add(curId);
          const p = CONVERSATIONS.find(x => x.id === curId);
          if (!p) break;
          ancestors.unshift(p);
          curId = p.parentConversationId;
        }
        if (ancestors.length > 0) {
          bcEl.classList.remove('hidden');
          bcEl.innerHTML = '';
          ancestors.forEach((anc, idx) => {
            if (idx > 0) {
              const sep = document.createElement('span');
              sep.textContent = '→';
              bcEl.appendChild(sep);
            }
            const a = document.createElement('a');
            a.className = 'text-blue-400 hover:underline cursor-pointer';
            a.textContent = anc.isSubagent && anc.agentName ? ('[' + anc.agentName + '] ' + (anc.title || 'Subagent')) : (anc.title || anc.id.slice(0, 8));
            a.onclick = (e) => { if (e && e.preventDefault) e.preventDefault(); selectConv(anc.id); };
            bcEl.appendChild(a);
          });
        } else {
          bcEl.classList.add('hidden');
          bcEl.innerHTML = '';
        }
      }

      updateQuotaBadge(conv, s);

      // Single Unified Context Gauge
      const used = s.currentContext || 0;
      const ceiling = s.contextLimit || 256000;
      const free = Math.max(0, ceiling - used);
      const pct = Math.min(100, (used / Math.max(1, ceiling)) * 100);
      setTxt('contextHealthPct', pct.toFixed(1) + '%');
      setTxt('contextHealthCeiling', formatTok(ceiling));
      setTxt('contextHealthUsed', used.toLocaleString('en-US'));
      setTxt('contextHealthFree', free.toLocaleString('en-US'));

      const barEl = document.getElementById('contextHealthBar');
      const statusBadgeEl = document.getElementById('contextHealthStatusBadge');
      if (barEl) barEl.style.width = pct.toFixed(1) + '%';
      if (pct >= 85) {
        if (barEl) barEl.className = 'h-full bg-red-500 transition-all duration-300';
        if (statusBadgeEl) { statusBadgeEl.textContent = 'CRITICAL'; statusBadgeEl.className = 'px-1.5 py-0.2 rounded text-[9px] font-bold uppercase bg-red-500/20 text-red-400 border border-red-500/30'; }
      } else if (pct >= 65) {
        if (barEl) barEl.className = 'h-full bg-amber-500 transition-all duration-300';
        if (statusBadgeEl) { statusBadgeEl.textContent = 'HIGH'; statusBadgeEl.className = 'px-1.5 py-0.2 rounded text-[9px] font-bold uppercase bg-amber-500/20 text-amber-300 border border-amber-500/30'; }
      } else {
        if (barEl) barEl.className = 'h-full bg-emerald-500 transition-all duration-300';
        if (statusBadgeEl) { statusBadgeEl.textContent = 'HEALTHY'; statusBadgeEl.className = 'px-1.5 py-0.2 rounded text-[9px] font-bold uppercase bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'; }
      }

      const roiEl = document.getElementById('heroCompactionRoi');
      if (roiEl) {
        if (s.compactionsCount > 0 && s.compactedAmount > 0) {
          roiEl.textContent = s.compactionsCount + 'x Compacted (-' + formatTok(s.compactedAmount) + ')';
          roiEl.classList.remove('hidden');
        } else {
          roiEl.classList.add('hidden');
        }
      }
      const driftEl = document.getElementById('gitDriftBadge');
      if (driftEl) {
        if (conv.gitCommitsBehind > 0) {
          driftEl.textContent = conv.gitCommitsBehind + ' commit' + (conv.gitCommitsBehind === 1 ? '' : 's') + ' behind HEAD';
          driftEl.classList.remove('hidden');
        } else {
          driftEl.classList.add('hidden');
        }
      }

      // Compact Composition Bar
      const totGrand = Math.max(1, s.grandTotal || 0);
      const pctRead = ((s.totalCached || 0) / totGrand) * 100;
      const pctWrite = ((s.totalNonCached || 0) / totGrand) * 100;
      const pctOut = ((s.totalOutput || 0) / totGrand) * 100;
      const br = document.getElementById('barCacheRead'); if (br) br.style.width = pctRead.toFixed(1) + '%';
      const bw = document.getElementById('barCacheWrite'); if (bw) bw.style.width = pctWrite.toFixed(1) + '%';
      const bo = document.getElementById('barOutput'); if (bo) bo.style.width = pctOut.toFixed(1) + '%';
      setTxt('legCacheRead', formatTok(s.totalCached || 0));
      setTxt('legCacheReadPct', pctRead.toFixed(1) + '%');
      setTxt('legCacheWrite', formatTok(s.totalNonCached || 0));
      setTxt('legCacheWritePct', pctWrite.toFixed(1) + '%');
      setTxt('legOutput', formatTok(s.totalOutput || 0));
      setTxt('legOutputPct', pctOut.toFixed(1) + '%');

      // Decoded Antigravity Context Composition Breakdown (tag 9 -> tag 10 -> tag 3)
      const bdAcc = document.getElementById('contextBreakdownAccordion');
      const bdList = document.getElementById('contextBreakdownList');
      const bdTot = document.getElementById('contextBreakdownTotal');
      if (bdAcc && bdList) {
        const cats = Array.isArray(s.contextBreakdown) ? s.contextBreakdown : [];
        if (cats.length > 0) {
          bdAcc.classList.remove('hidden');
          const sum = cats.reduce((acc, it) => acc + (it.tokens || 0), 0);
          if (bdTot) bdTot.textContent = sum > 0 ? ('(' + formatTok(sum) + ' est)') : '';
          bdList.innerHTML = cats.map(it => {
            const sub = Array.isArray(it.items) && it.items.length > 0
              ? (' · ' + it.items.map(k => k.name).slice(0, 4).join(', '))
              : '';
            return '<span class="px-1.5 py-0.5 rounded inner-bg border border-color font-mono" title="' + escapeHtml(it.name + sub) + '">' + escapeHtml(it.name) + ': <strong class="text-sky-400">' + formatTok(it.tokens) + '</strong></span>';
          }).join('');
        } else {
          bdAcc.classList.add('hidden');
          bdList.innerHTML = '';
        }
      }

      // 3-Cell Glance Grid
      setTxt('kpiLifetimeCache', (s.cacheVolumeRate || '0.0') + '%');
      setTxt('kpiCacheHits', (s.cacheHits || 0) + '/' + (s.calls || 0) + ' hits');
      const trendIcon = s.lastTurnTrend === 'up' ? '↑' : (s.lastTurnTrend === 'down' ? '↓' : (s.lastTurnTrend === 'compacted' ? '⟳' : (s.lastTurnTrend === 'switch' ? '⇄' : (s.lastTurnTrend === 'warming' ? '◐' : '–'))));
      setTxt('kpiLastTurnTrend', 'Last: ' + (s.lastTurnCachePct != null ? s.lastTurnCachePct + '% ' : '-- ') + trendIcon);
      updateTtlIndicator(conv, s);

      setTxt('kpiEstCost', formatMoney(s.estCost || 0));
      setTxt('kpiCacheSaved', 'Saved ' + formatMoney(s.netCacheSaved != null ? s.netCacheSaved : (s.readSavings || 0)));
      setTxt('kpiNetGrowth', 'Peak: ' + formatTok(s.peakContext || 0) + ' · Compact: ' + (s.compactionsCount || 0));
      const avgOut = Math.round((s.totalOutput || 0) / Math.max(1, s.calls || 1));
      setTxt('kpiSpeed', s.effTps != null ? (s.effTps + ' tok/s') : ('Avg ' + formatTok(avgOut) + '/turn'));
      setTxt('kpiTtft', s.p50TtftMs != null
        ? ('TTFT: ' + (s.p50TtftMs >= 1000 ? (s.p50TtftMs / 1000).toFixed(2) + 's' : s.p50TtftMs + 'ms'))
        : ((s.calls || 0) + ' turns'));
      const lt = s.lastTurn;
      setTxt('kpiLastTurnDelta', lt ? ('Turn #' + lt.turn + ' · +' + formatTok(lt.fresh || 0) + ' fresh') : 'Turn #--');

      // Subagents section (recursive descendants)
      const directSubs = CONVERSATIONS.filter(x => x.parentConversationId === conv.id);
      const allDescendants = [];
      const descSeen = new Set([conv.id]);
      const walkDesc = (pid) => {
        for (const x of CONVERSATIONS) {
          if (x.parentConversationId === pid && !descSeen.has(x.id)) {
            descSeen.add(x.id);
            allDescendants.push(x);
            walkDesc(x.id);
          }
        }
      };
      walkDesc(conv.id);
      const subCard = document.getElementById('subagentsCard');
      const subListEl = document.getElementById('subagentsList');
      if (subCard && subListEl) {
        if (directSubs.length > 0) {
          setHidden(subCard, false);
          setTxt('subagentsCountBadge', allDescendants.length + ' subagent' + (allDescendants.length === 1 ? '' : 's'));
          const subSum = allDescendants.reduce((a, b) => a + ((b.stats && b.stats.grandTotal) || 0), 0);
          setTxt('subagentsRolledUpTotal', formatTok((s.grandTotal || 0) + subSum) + ' total');
          renderDetailSubagentTree(directSubs, subListEl, 0, null);
          updateSubagentsCollapseState();
        } else {
          setHidden(subCard, true);
        }
      }

      // Cache Survival, Per-Model Lineages & Forensics
      const sv = s.cacheSurvival || {};
      const svCounts = [sv['1-5'] || 0, sv['6-15'] || 0, (sv['16-30'] || 0) + (sv['31+'] || 0)];
      const svTot = svCounts.reduce((a, b) => a + b, 0);
      setTxt('cacheSurvivalSummary', 'Streaks: 1-5(' + svCounts[0] + ') · 6-15(' + svCounts[1] + ') · 16+(' + svCounts[2] + ')');
      const svBarEl = document.getElementById('cacheSurvivalBar');
      if (svBarEl) {
        if (svTot === 0) {
          svBarEl.innerHTML = '<div class="w-full h-full bg-zinc-500/20"></div>';
        } else {
          svBarEl.innerHTML =
            '<div style="width:' + ((svCounts[0] / svTot) * 100).toFixed(1) + '%" class="h-full bg-amber-400" title="Short streaks (1-5)"></div>' +
            '<div style="width:' + ((svCounts[1] / svTot) * 100).toFixed(1) + '%" class="h-full bg-sky-400" title="Medium streaks (6-15)"></div>' +
            '<div style="width:' + ((svCounts[2] / svTot) * 100).toFixed(1) + '%" class="h-full bg-emerald-400" title="Long streaks (16+)"></div>';
        }
      }

      const linEl = document.getElementById('modelLineagesList');
      if (linEl) {
        const lins = Array.isArray(s.modelLineages) ? s.modelLineages : [];
        linEl.innerHTML = lins.map(l => '<span class="px-1.5 py-0.5 rounded inner-bg border border-color font-mono">' + escapeHtml(l.modelName) + ' · ' + escapeHtml(String(l.warmCacheRate)) + '% · ' + formatMoney(l.estCost) + '</span>').join('');
      }

      const forEl = document.getElementById('cacheForensicsList');
      if (forEl) {
        const misses = Array.isArray(s.cacheMissForensics) ? s.cacheMissForensics : [];
        if (misses.length === 0) {
          forEl.innerHTML = '<div class="muted-color italic">No significant cache breaks detected</div>';
        } else {
          forEl.innerHTML = misses.slice(0, 6).map(m =>
            '<div data-jump-turn="' + m.turn + '" class="jump-turn-row flex items-center justify-between gap-2 py-0.5 px-1 rounded hover:bg-amber-500/10 cursor-pointer border-b border-color/40 last:border-0">' +
            '<span class="truncate"><strong class="text-amber-400">Turn #' + m.turn + '</strong> · ' + escapeHtml(m.reason) + '</span>' +
            '<span class="font-mono text-cyan-400 shrink-0">-' + formatTok(m.wastedTokens) + '</span></div>'
          ).join('');
        }
      }

      // Top 8 Context Hogs
      const hogsEl = document.getElementById('contextHogsList');
      if (hogsEl) {
        const hogs = Array.isArray(s.contextHogs) ? s.contextHogs : [];
        if (hogs.length === 0) {
          hogsEl.innerHTML = '<div class="muted-color italic">Open session to inspect payloads</div>';
        } else {
          const maxHog = Math.max(1, hogs[0].tokens || 1);
          hogsEl.innerHTML = hogs.map(h => {
            const wPct = Math.max(8, Math.round(((h.tokens || 0) / maxHog) * 100));
            return '<div data-jump-turn="' + h.turn + '" class="jump-turn-row py-0.5 px-1 rounded hover:bg-purple-500/10 cursor-pointer space-y-0.5">' +
              '<div class="flex items-center justify-between gap-2"><span class="truncate"><strong class="text-blue-400">Turn #' + h.turn + '</strong> · ' + escapeHtml(h.label) + '</span><span class="font-mono text-purple-400 shrink-0">+' + formatTok(h.tokens) + '</span></div>' +
              '<div class="h-1 w-full bg-zinc-500/20 rounded-full overflow-hidden"><div class="h-full bg-purple-400/80" style="width:' + wPct + '%"></div></div>' +
              '</div>';
          }).join('');
        }
      }

      // Activity & Files Drawer
      const act = s.activity || {};
      setTxt('actAssistantReplies', String(act.assistantResponses || s.calls || 0));
      setTxt('actCommands', String(act.executedCommands || 0));
      setTxt('actImages', String(act.analyzedImages || 0));
      setTxt('actWebRequests', String(act.webRequests || 0));
      const filesCount = (act.filesReadCount || 0) + (act.filesModifiedCount || 0);
      setTxt('actFilesBadgeCount', String(filesCount));
      setTxt('actFilesRead', String(act.filesReadCount || 0));
      setTxt('actFilesModified', String(act.filesModifiedCount || 0));
      renderDrawerFiles(fileFilterQuery);
      updateActivityFilesState();

      setTxt('chartCeilingLegend', formatTok(ceiling));
      currentTimeline = s.contextTimeline || [];
      renderChart(getScrubbedTimeline(currentTimeline), true);
    }

    let lastNearest = null;
    function renderChart(timeline, forceRedraw = false) {
      const svg = document.getElementById('timelineSvg');
      const tooltip = document.getElementById('chartTooltip');
      const loadingOverlay = document.getElementById('chartLoadingOverlay');
      const emptyState = document.getElementById('chartEmptyState');
      const countEl = document.getElementById('chartPointsCount');
      const conv = CONVERSATIONS.find(c => c.id === selectedId);
      const calls = (conv && conv.stats && conv.stats.calls) || 0;

      if (!timeline || timeline.length === 0) {
        if (svg) svg.innerHTML = '';
        if (tooltip) tooltip.classList.add('hidden');
        if (isLoadingTimeline) {
          if (loadingOverlay) {
            loadingOverlay.classList.remove('hidden');
            const txt = document.getElementById('chartLoadingText');
            if (txt) txt.textContent = 'Loading timeline (' + calls + ' turns)...';
          }
          if (emptyState) emptyState.classList.add('hidden');
          if (countEl) countEl.textContent = 'Loading...';
        } else {
          if (loadingOverlay) loadingOverlay.classList.add('hidden');
          if (emptyState) emptyState.classList.remove('hidden');
          if (countEl) countEl.textContent = '0 pts';
        }
        return;
      }

      if (loadingOverlay) loadingOverlay.classList.add('hidden');
      if (emptyState) emptyState.classList.add('hidden');
      if (countEl) countEl.textContent = timeline.length + ' point' + (timeline.length === 1 ? '' : 's');
      const startLbl = document.getElementById('chartStartLabel');
      const endLbl = document.getElementById('chartEndLabel');
      if (startLbl) startLbl.textContent = 'Turn ' + (timeline[0].turn || 1);
      if (endLbl) endLbl.textContent = 'Turn ' + (timeline[timeline.length - 1].turn || timeline.length);
      if (!svg) return;

      const rect = svg.getBoundingClientRect ? svg.getBoundingClientRect() : { width: 640, height: 200 };
      const w = Math.max(260, Math.round(rect.width || 640));
      const h = Math.max(150, Math.round(rect.height || 200));
      if (typeof svg.setAttribute === 'function') svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);

      const s = (conv && conv.stats) || {};
      const ceilingTokens = s.contextLimit || 256000;
      const maxOutputInTimeline = Math.max(1000, ...timeline.map(pt => pt.output || 0));
      const padL = 8, padR = 8, padT = 12, padB = 14;
      const plotW = Math.max(20, w - padL - padR);
      const plotH = Math.max(20, h - padT - padB);
      const outBandH = plotH * 0.22;
      const maxX = Math.max(1, timeline.length - 1);

      const coords = timeline.map((pt, i) => {
        const x = padL + (i / maxX) * plotW;
        const ctxVal = pt.input || 0;
        const visualCached = Math.min(pt.cached || 0, ctxVal);
        const ctxNorm = Math.max(0, Math.min(1, ctxVal / ceilingTokens));
        const cacheNorm = Math.max(0, Math.min(1, visualCached / ceilingTokens));
        const outNorm = Math.max(0, Math.min(1, (pt.output || 0) / maxOutputInTimeline));
        return {
          pt,
          x,
          yContext: padT + (1 - ctxNorm) * plotH,
          yCache: padT + (1 - cacheNorm) * plotH,
          yOutput: padT + plotH - outNorm * outBandH
        };
      });

      const ns = 'http://www.w3.org/2000/svg';
      const mk = (tag, attrs) => {
        const el = document.createElementNS(ns, tag);
        if (attrs && typeof el.setAttribute === 'function') {
          for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
        }
        return el;
      };

      svg.innerHTML = '';
      const layerLines = mk('g', { class: 'layer-lines' });
      const layerPoints = mk('g', { class: 'layer-points' });

      // Ceiling & percentage reference guides (50%, 75%, 100%)
      layerLines.appendChild(mk('line', { x1: padL, y1: padT, x2: w - padR, y2: padT, stroke: '#ef4444', 'stroke-opacity': '0.35', 'stroke-dasharray': '4,3', 'stroke-width': '1' }));
      for (const frac of [0.75, 0.5]) {
        const gy = padT + (1 - frac) * plotH;
        layerLines.appendChild(mk('line', { x1: padL, y1: gy.toFixed(1), x2: w - padR, y2: gy.toFixed(1), stroke: '#94a3b8', 'stroke-opacity': '0.2', 'stroke-dasharray': '3,4', 'stroke-width': '1' }));
        const gTxt = mk('text', { x: w - padR - 2, y: (gy - 3).toFixed(1), 'text-anchor': 'end', fill: '#94a3b8', 'fill-opacity': '0.6', 'font-size': '8.5', 'font-family': 'monospace' });
        gTxt.textContent = Math.round(frac * 100) + '% · ' + formatTok(ceilingTokens * frac);
        layerLines.appendChild(gTxt);
      }

      // Vertical compaction & model-switch markers
      for (let i = 0; i < coords.length; i++) {
        const c = coords[i];
        if (c.pt.isCompacted) {
          layerLines.appendChild(mk('line', { x1: c.x, y1: padT, x2: c.x, y2: h - padB, stroke: '#ef4444', 'stroke-opacity': '0.5', 'stroke-dasharray': '3,3', 'stroke-width': '1' }));
        }
        const curModel = c.pt.modelName || c.pt.model;
        const prevModel = i > 0 ? (coords[i - 1].pt.modelName || coords[i - 1].pt.model) : null;
        if (i > 0 && curModel && prevModel && curModel !== prevModel) {
          layerLines.appendChild(mk('line', { x1: c.x, y1: padT, x2: c.x, y2: h - padB, stroke: '#f59e0b', 'stroke-opacity': '0.45', 'stroke-dasharray': '2,2', 'stroke-width': '1' }));
        }
      }

      const drawPolyline = (key, color, width) => {
        const ptsAttr = coords.map(c => c.x.toFixed(1) + ',' + c[key].toFixed(1)).join(' ');
        layerLines.appendChild(mk('polyline', { fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', points: ptsAttr }));
      };
      if (showSeriesCtx) drawPolyline('yContext', '#38bdf8', '2');
      if (showSeriesCache) drawPolyline('yCache', '#10b981', '1.6');
      if (showSeriesOut) drawPolyline('yOutput', '#a855f7', '1.4');

      // Dual-layer point markers + highlight
      for (const c of coords) {
        const isHl = highlightedTurn && c.pt.turn === highlightedTurn;
        if (showSeriesCtx && (c.pt.isCompacted || isHl || coords.length <= 60)) {
          layerPoints.appendChild(mk('circle', {
            cx: c.x.toFixed(1),
            cy: c.yContext.toFixed(1),
            r: (c.pt.isCompacted || isHl) ? '4' : '2.2',
            fill: c.pt.isCompacted ? '#ef4444' : (isHl ? '#f59e0b' : '#38bdf8')
          }));
        }
      }

      const trackerGroup = mk('g', { style: 'display:none' });
      const vLine = mk('line', { x1: 0, y1: padT, x2: 0, y2: h - padB, stroke: '#94a3b8', 'stroke-dasharray': '2,2', 'stroke-width': '1' });
      const dotCtx = mk('circle', { cx: 0, cy: 0, r: 4, fill: '#38bdf8', stroke: '#fff', 'stroke-width': '1.2' });
      trackerGroup.appendChild(vLine);
      trackerGroup.appendChild(dotCtx);

      const overlay = mk('rect', { x: 0, y: 0, width: w, height: h, fill: 'transparent', class: 'cursor-crosshair' });
      const missByTurn = new Map(((s && s.cacheMissForensics) || []).map(m => [m.turn, m]));

      overlay.addEventListener('mousemove', (e) => {
        if (!tooltip || coords.length === 0) return;
        const svgRect = svg.getBoundingClientRect ? svg.getBoundingClientRect() : { left: 0 };
        const mx = (e.clientX || 0) - svgRect.left;
        let nearest = coords[0];
        let bestDist = Infinity;
        for (const c of coords) {
          const d = Math.abs(c.x - mx);
          if (d < bestDist) { bestDist = d; nearest = c; }
        }
        lastNearest = nearest;
        vLine.setAttribute('x1', nearest.x.toFixed(1));
        vLine.setAttribute('x2', nearest.x.toFixed(1));
        dotCtx.setAttribute('cx', nearest.x.toFixed(1));
        dotCtx.setAttribute('cy', nearest.yContext.toFixed(1));
        trackerGroup.style.display = 'block';

        const pt = nearest.pt;
        const ttTurn = document.getElementById('ttTurn');
        if (ttTurn) ttTurn.textContent = 'Turn #' + (pt.turn || '--');
        const compBadge = document.getElementById('ttCompacted');
        if (compBadge) {
          setHidden(compBadge, !pt.isCompacted);
          if (pt.isCompacted) compBadge.textContent = 'COMPACTED (-' + formatTok(pt.compactedAmount) + ')';
        }
        const pctCeil = Math.round(((pt.input || 0) / ceilingTokens) * 100);
        const ttCtx = document.getElementById('ttContext');
        if (ttCtx) ttCtx.textContent = formatTok(pt.input || 0) + ' (' + pctCeil + '%)';
        const cachePct = (pt.input || 0) > 0 ? Math.min(100, Math.round(((pt.cached || 0) / pt.input) * 100)) : 0;
        const ttCac = document.getElementById('ttCached');
        if (ttCac) ttCac.textContent = formatTok(pt.cached || 0) + ' (' + cachePct + '%)';
        const ttFr = document.getElementById('ttFresh');
        if (ttFr) ttFr.textContent = '+' + formatTok(pt.fresh || 0);
        const ttOut = document.getElementById('ttOutput');
        if (ttOut) ttOut.textContent = formatTok(pt.output || 0) + ' (' + formatTok(pt.thinking || 0) + ' thk)';

        const ttFor = document.getElementById('ttForensics');
        const miss = missByTurn.get(pt.turn);
        if (ttFor) {
          if (miss) {
            ttFor.textContent = 'Cache Break: ' + miss.reason + ' (-' + formatTok(miss.wastedTokens) + ')';
            ttFor.classList.remove('hidden');
          } else {
            ttFor.classList.add('hidden');
          }
        }

        let tipX = nearest.x + 12;
        if (tipX + 215 > w - 6) tipX = nearest.x - 220;
        if (tipX < 6) tipX = 6;
        let tipY = Math.max(6, Math.min(h - 120, nearest.yContext - 12));
        tooltip.style.left = Math.round(tipX) + 'px';
        tooltip.style.top = Math.round(tipY) + 'px';
        tooltip.classList.remove('hidden');
      });

      overlay.addEventListener('mouseleave', () => {
        lastNearest = null;
        trackerGroup.style.display = 'none';
        if (tooltip) tooltip.classList.add('hidden');
      });

      svg.appendChild(layerLines);
      svg.appendChild(layerPoints);
      svg.appendChild(trackerGroup);
      svg.appendChild(overlay);
    }

    function toLocalDateKey(tsMs) {
      const d = new Date(typeof tsMs === 'number' && tsMs > 0 ? tsMs : Date.now());
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }

    function renderAnalytics() {
      const sumEl = document.getElementById('analyticsSummaryRow');
      const svgEl = document.getElementById('analyticsChartSvg');
      const rankEl = document.getElementById('analyticsRankings');
      if (!sumEl || !svgEl || !rankEl) return;

      let wsList = getWorkspaceFilteredConversations().filter(c => analyticsIncludeSubs || !c.isSubagent);
      if (analyticsSource === 'ide' || analyticsSource === 'cli') {
        wsList = wsList.filter(c => (c.source === 'cli' ? 'cli' : 'ide') === analyticsSource);
      }

      const todayKey = toLocalDateKey(Date.now());
      const cutoffDays = analyticsPeriod === 'today' ? 0 : (analyticsPeriod === '7d' ? 6 : (analyticsPeriod === '30d' ? 29 : 36500));
      const cutoffKey = toLocalDateKey(Date.now() - cutoffDays * 24 * 60 * 60 * 1000);
      const sevenDaysKey = toLocalDateKey(Date.now() - 6 * 24 * 60 * 60 * 1000);

      const dayMap = new Map();
      const modelTotals = new Map();
      const wsTotals = new Map();
      const sessionTotals = [];
      let totFresh = 0, totCached = 0, totOutput = 0, totCost = 0;
      let recIn = 0, recCac = 0;

      for (const c of wsList) {
        if (!c.stats) continue;
        const db = c.stats.dailyBuckets || {};
        let convInPeriod = 0;
        for (const [day, b] of Object.entries(db)) {
          if (day >= sevenDaysKey) {
            recIn += (b.fresh || 0) + (b.cached || 0);
            recCac += (b.cached || 0);
          }
          if (analyticsPeriod === 'today' && day !== todayKey) continue;
          if (analyticsPeriod !== 'all' && day < cutoffKey) continue;
          const prev = dayMap.get(day) || { fresh: 0, cached: 0, output: 0, calls: 0 };
          prev.fresh += b.fresh || 0;
          prev.cached += b.cached || 0;
          prev.output += b.output || 0;
          prev.calls += b.calls || 0;
          dayMap.set(day, prev);
          totFresh += b.fresh || 0;
          totCached += b.cached || 0;
          totOutput += b.output || 0;
          convInPeriod += (b.fresh || 0) + (b.cached || 0) + (b.output || 0);
        }
        if (convInPeriod > 0 || analyticsPeriod === 'all') {
          const periodRatio = (analyticsPeriod !== 'all' && (c.stats.grandTotal || 0) > 0)
            ? Math.min(1, convInPeriod / c.stats.grandTotal)
            : 1;
          totCost += (c.stats.estCost || 0) * periodRatio;
          const m = c.stats.modelName || 'unknown';
          modelTotals.set(m, (modelTotals.get(m) || 0) + (convInPeriod || c.stats.grandTotal || 0));
          const w = c.workspaceName || 'Global';
          wsTotals.set(w, (wsTotals.get(w) || 0) + (convInPeriod || c.stats.grandTotal || 0));
          sessionTotals.push({ id: c.id, title: c.title || 'Untitled', tokens: convInPeriod || c.stats.grandTotal || 0 });
        }
      }

      const totAll = totFresh + totCached + totOutput;
      const periodCachePct = (totFresh + totCached) > 0 ? ((totCached / (totFresh + totCached)) * 100).toFixed(1) : '0.0';
      const recentCachePct = recIn > 0 ? ((recCac / recIn) * 100).toFixed(1) : periodCachePct;
      sumEl.innerHTML =
        '<div class="p-2 inner-bg border border-color rounded-lg"><div class="text-[9px] muted-color uppercase">Period Volume</div><div class="text-sm font-bold text-emerald-400">' + formatTok(totAll) + '</div></div>' +
        '<div class="p-2 inner-bg border border-color rounded-lg"><div class="text-[9px] muted-color uppercase">Period vs 7d Cache</div><div class="text-sm font-bold text-sky-400">' + periodCachePct + '% <span class="text-[10px] text-emerald-400">(7d: ' + recentCachePct + '%)</span></div></div>' +
        '<div class="p-2 inner-bg border border-color rounded-lg"><div class="text-[9px] muted-color uppercase">Fresh + Output</div><div class="text-sm font-bold text-cyan-400">' + formatTok(totFresh + totOutput) + '</div></div>' +
        '<div class="p-2 inner-bg border border-color rounded-lg"><div class="text-[9px] muted-color uppercase">Est. Spend</div><div class="text-sm font-bold text-amber-400">' + formatMoney(totCost) + '</div></div>';

      const startLblEl = document.getElementById('analyticsStartLabel');
      const endLblEl = document.getElementById('analyticsEndLabel');
      const readoutEl = document.getElementById('analyticsChartReadout');
      const dailyListEl = document.getElementById('analyticsDailyList');
      const days = Array.from(dayMap.entries()).sort((a, b) => a[0].localeCompare(b[0]));

      const formatDayReadout = (prefix, day, v) => {
        const tot = (v.fresh || 0) + (v.cached || 0) + (v.output || 0);
        const inp = (v.fresh || 0) + (v.cached || 0);
        const cPct = inp > 0 ? Math.round((v.cached / inp) * 100) : 0;
        return prefix + day + ': ' + formatTok(tot) + ' (' + cPct + '% cache · ' + formatTok(v.fresh || 0) + ' fresh · ' + formatTok(v.output || 0) + ' out)';
      };

      let defaultReadout = '';
      if (days.length > 0) {
        let peakEntry = days[0];
        let peakVal = -1;
        for (const entry of days) {
          const val = (entry[1].fresh || 0) + (entry[1].cached || 0) + (entry[1].output || 0);
          if (val > peakVal) { peakVal = val; peakEntry = entry; }
        }
        defaultReadout = formatDayReadout('Peak ', peakEntry[0], peakEntry[1]);
      }
      if (readoutEl) readoutEl.textContent = defaultReadout;

      const rect = typeof svgEl.getBoundingClientRect === 'function' ? svgEl.getBoundingClientRect() : null;
      const W = Math.max(280, Math.round((rect && rect.width) || svgEl.clientWidth || 720));
      const H = 176;
      if (typeof svgEl.setAttribute === 'function') svgEl.setAttribute('viewBox', '0 0 ' + W + ' ' + H);

      if (days.length === 0) {
        svgEl.innerHTML = '<text x="' + Math.round(W / 2) + '" y="92" text-anchor="middle" fill="#a1a1aa" font-size="12">No saved token activity in selected period</text>';
        if (startLblEl) startLblEl.textContent = '';
        if (endLblEl) endLblEl.textContent = '';
      } else if (days.length > 90) {
        const maxDay = Math.max(1, ...days.map(([, v]) => v.fresh + v.cached + v.output));
        const cell = 14;
        const step = cell + 4;
        const cols = Math.max(10, Math.floor((W - 24) / step));
        const maxRows = Math.max(1, Math.floor((H - 20) / step));
        const slice = days.slice(-(cols * maxRows));
        svgEl.innerHTML = slice.map(([day, v], idx) => {
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          const tot = v.fresh + v.cached + v.output;
          const alpha = (0.18 + 0.82 * (tot / maxDay)).toFixed(2);
          return '<rect class="analytics-day-bar cursor-pointer" data-day="' + day + '" x="' + (12 + col * step) + '" y="' + (10 + row * step) + '" width="' + cell + '" height="' + cell + '" rx="3" fill="rgba(16,185,129,' + alpha + ')"><title>' + day + ': ' + formatTok(tot) + ' tok</title></rect>';
        }).join('');
        if (startLblEl) startLblEl.textContent = slice[0][0];
        if (endLblEl) endLblEl.textContent = slice[slice.length - 1][0];
      } else {
        const maxTot = Math.max(1, ...days.map(([, v]) => v.fresh + v.cached + v.output));
        const topPad = 18, baseY = 156, chartH = baseY - topPad, padL = 12, padR = 12;
        const innerW = Math.max(120, W - padL - padR);
        const bw = Math.max(2, Math.min(40, Math.floor((innerW - Math.max(0, days.length - 1)) / days.length)));
        const gap = days.length > 1 ? Math.max(1, Math.min(8, Math.floor((innerW - bw * days.length) / (days.length - 1)))) : 0;
        const maxLabels = Math.max(3, Math.floor(innerW / 50));
        const labelStep = days.length <= maxLabels ? 1 : Math.ceil(days.length / maxLabels);
        svgEl.innerHTML = days.map(([day, v], i) => {
          const x = padL + i * (bw + gap);
          const cx = x + bw / 2;
          const hCache = Math.round(((v.cached || 0) / maxTot) * chartH);
          const hFresh = Math.round(((v.fresh || 0) / maxTot) * chartH);
          const hOut = Math.round(((v.output || 0) / maxTot) * chartH);
          const yOut = baseY - hOut;
          const yFresh = yOut - hFresh;
          const yCache = yFresh - hCache;
          const tot = v.fresh + v.cached + v.output;
          const showValLabel = tot > 0 && (labelStep === 1 || (i % labelStep === 0));
          const valText = showValLabel
            ? '<text x="' + cx + '" y="' + Math.max(11, yCache - 4) + '" text-anchor="middle" fill="#a1a1aa" font-size="9" font-family="monospace">' + formatTok(tot) + '</text>'
            : '';
          const dateText = (labelStep === 1 || i % labelStep === 0 || i === days.length - 1)
            ? '<text x="' + cx + '" y="170" text-anchor="middle" fill="#71717a" font-size="8.5" font-family="monospace">' + day.slice(5) + '</text>'
            : '';
          return '<g class="analytics-day-bar cursor-pointer" data-day="' + day + '"><title>' + day + ': ' + formatTok(tot) + ' tok</title>' +
            '<rect x="' + x + '" y="' + yCache + '" width="' + bw + '" height="' + hCache + '" fill="#10b981" opacity="0.88"></rect>' +
            '<rect x="' + x + '" y="' + yFresh + '" width="' + bw + '" height="' + hFresh + '" fill="#22d3ee" opacity="0.88"></rect>' +
            '<rect x="' + x + '" y="' + yOut + '" width="' + bw + '" height="' + hOut + '" fill="#a855f7" opacity="0.88"></rect>' +
            valText + dateText +
            '</g>';
        }).join('');
        if (startLblEl) startLblEl.textContent = days[0][0];
        if (endLblEl) endLblEl.textContent = days[days.length - 1][0];
      }

      svgEl.onmousemove = e => {
        if (!readoutEl) return;
        const bar = e.target && e.target.closest ? e.target.closest('.analytics-day-bar') : null;
        if (!bar) return;
        const day = bar.getAttribute('data-day');
        const v = day ? dayMap.get(day) : null;
        if (v) readoutEl.textContent = formatDayReadout('', day, v);
      };
      svgEl.onmouseleave = () => {
        if (readoutEl) readoutEl.textContent = defaultReadout;
      };

      if (dailyListEl) {
        const recentDays = days.slice(-10).reverse();
        if (recentDays.length === 0) {
          dailyListEl.classList.add('hidden');
          dailyListEl.innerHTML = '';
        } else {
          dailyListEl.classList.remove('hidden');
          dailyListEl.innerHTML = recentDays.map(([day, v]) => {
            const tot = (v.fresh || 0) + (v.cached || 0) + (v.output || 0);
            const inp = (v.fresh || 0) + (v.cached || 0);
            const cPct = inp > 0 ? Math.round((v.cached / inp) * 100) : 0;
            return '<button type="button" class="analytics-day-bar text-left p-1.5 inner-bg border border-color hover:border-blue-500/40 rounded-lg cursor-pointer transition-colors" data-day="' + day + '">' +
              '<div class="flex items-center justify-between gap-1"><span class="font-mono muted-color">' + day.slice(5) + '</span><span class="font-mono font-bold text-emerald-400">' + formatTok(tot) + '</span></div>' +
              '<div class="text-[9px] muted-color truncate">' + cPct + '% cache · ' + (v.calls || 0) + ' turns</div>' +
              '</button>';
          }).join('');
          dailyListEl.onclick = e => {
            const btn = e.target && e.target.closest ? e.target.closest('.analytics-day-bar') : null;
            if (!btn) return;
            listDateFilter = btn.getAttribute('data-day') || '';
            if (listDateFilter) switchTab('list');
          };
        }
      }

      const renderTopCard = (title, entries) => {
        const top = entries.slice(0, 5);
        return '<div class="p-2 inner-bg border border-color rounded-lg space-y-1"><div class="text-[9px] font-semibold uppercase tracking-wider muted-color">' + title + '</div>' +
          (top.length === 0 ? '<div class="text-[10px] muted-color italic">No data</div>' : top.map(([name, val]) => '<div class="flex justify-between gap-2 text-[10px]"><span class="truncate fg-color">' + escapeHtml(name) + '</span><span class="font-mono text-emerald-400 shrink-0">' + formatTok(val) + '</span></div>').join('')) +
          '</div>';
      };
      rankEl.innerHTML = renderTopCard('Top Models', Array.from(modelTotals.entries()).sort((a, b) => b[1] - a[1]))
        + renderTopCard('Top Workspaces', Array.from(wsTotals.entries()).sort((a, b) => b[1] - a[1]))
        + renderTopCard('Top Sessions', sessionTotals.sort((a, b) => b.tokens - a.tokens).map(s => [s.title, s.tokens]));
    }

    function handleManualRefresh() {
      if (isRefreshing) return;
      isRefreshing = true;
      const btn = document.getElementById('refreshBtn');
      const icon = document.getElementById('refreshIcon');
      const label = document.getElementById('refreshLabel');
      if (btn) btn.disabled = true;
      if (icon) icon.classList.add('animate-spin');
      if (label) label.textContent = 'Syncing...';
      if (typeof setTimeout === 'function') {
        refreshTimeout = setTimeout(() => {
          isRefreshing = false;
          if (btn) btn.disabled = false;
          if (icon) icon.classList.remove('animate-spin');
          if (label) label.textContent = 'Refresh';
        }, 4000);
      }
      try { vscode.postMessage({ command: 'refresh' }); } catch {}
    }

    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('message', event => {
        const msg = event.data;
        if (!msg) return;
        if (msg.type === 'workspaceFilterConfigUpdate' && msg.workspaceFilter) {
          currentWorkspaceFilter = msg.workspaceFilter;
          const filtered = getFilteredConversations();
          if (filtered.length > 0 && !filtered.some(c => c.id === selectedId)) syncSelectedConversation(filtered[0].id);
          populateWorkspaceDropdown();
          populateDropdown();
          filterList();
          renderDetail();
          updateGlobalHeaders();
        } else if (msg.type === 'deleteResult') {
          const r = msg.result || msg;
          const failReason = msg.error || (r && Array.isArray(r.failures) && r.failures.length > 0 ? r.failures[0].reason : null);
          if (!msg.ok || failReason) {
            showActionStatus('Delete error: ' + (failReason || 'Could not remove conversation.'), true);
          } else {
            const mb = (((r && r.freedBytes) || 0) / (1024 * 1024)).toFixed(1);
            const isWin = typeof navigator === 'undefined' || !/Mac|Linux|X11/i.test(navigator.platform || navigator.userAgent || '');
            const trashLabel = isWin ? 'Recycle Bin' : 'Trash';
            const prefix = (r && r.count != null)
              ? ((r.recycled ? 'Moved ' : 'Deleted ') + r.count + ' conversation(s)' + (r.recycled ? ' to ' + trashLabel : ''))
              : (r && r.recycled ? ('Moved to ' + trashLabel) : 'Deleted');
            showActionStatus(prefix + ' (' + mb + ' MB freed)', false);
          }
        } else if (msg.type === 'timelineData') {
          const target = CONVERSATIONS.find(c => c.id === msg.conversationId);
          if (target && target.stats) {
            target.stats.contextTimeline = msg.timeline || [];
            if (msg.activity) target.stats.activity = msg.activity;
            if (Array.isArray(msg.contextHogs)) target.stats.contextHogs = msg.contextHogs;
            if (Array.isArray(msg.cacheMissForensics)) target.stats.cacheMissForensics = msg.cacheMissForensics;
            if (Array.isArray(msg.contextBreakdown)) target.stats.contextBreakdown = msg.contextBreakdown;
            delete target.stats.detailsStripped;
          }
          if (selectedId === msg.conversationId) {
            if (loadingOverlayTimer && typeof clearTimeout === 'function') clearTimeout(loadingOverlayTimer);
            loadingOverlayTimer = null;
            isLoadingTimeline = false;
            currentTimeline = msg.timeline || [];
            renderDetail();
          }
        } else if (msg.type === 'updateCheckResult') {
          const btn = document.getElementById('checkUpdateBtn');
          if (btn) { btn.disabled = false; btn.textContent = 'Check Updates'; }
          if (msg.updateInfo) {
            currentUpdateInfo = msg.updateInfo;
            renderUpdateUi(currentUpdateInfo);
          }
          if (!msg.ok || (msg.updateInfo && !msg.updateInfo.ok)) {
            showActionStatus('Update check failed: ' + (msg.error || (msg.updateInfo && msg.updateInfo.error) || 'offline'), true);
          } else if (msg.updateInfo && msg.updateInfo.updateAvailable) {
            showActionStatus('Update available: v' + msg.updateInfo.latestVersion + ' (click ↑ v' + msg.updateInfo.latestVersion + ')', false);
          } else {
            const ver = (msg.updateInfo && msg.updateInfo.currentVersion) || '';
            showActionStatus('Up to date' + (ver ? ' (v' + ver + ')' : ''), false);
          }
        } else if (msg.type === 'telemetryUpdate') {
          const oldTimelines = new Map();
          const oldActivities = new Map();
          const oldHogs = new Map();
          const oldForensics = new Map();
          const oldBreakdowns = new Map();
          const hydratedCalls = new Map();
          for (const c of CONVERSATIONS) {
            if (c.stats && !c.stats.detailsStripped) {
              hydratedCalls.set(c.id, c.stats.calls || 0);
            }
            if (c.stats && Array.isArray(c.stats.contextTimeline) && c.stats.contextTimeline.length > 0) {
              oldTimelines.set(c.id, c.stats.contextTimeline);
            }
            if (c.stats && c.stats.activity && ((c.stats.activity.filesRead && c.stats.activity.filesRead.length > 0) || (c.stats.activity.filesModified && c.stats.activity.filesModified.length > 0))) {
              oldActivities.set(c.id, c.stats.activity);
            }
            if (c.stats && Array.isArray(c.stats.contextHogs) && c.stats.contextHogs.length > 0) oldHogs.set(c.id, c.stats.contextHogs);
            if (c.stats && Array.isArray(c.stats.cacheMissForensics) && c.stats.cacheMissForensics.length > 0) oldForensics.set(c.id, c.stats.cacheMissForensics);
            if (c.stats && Array.isArray(c.stats.contextBreakdown) && c.stats.contextBreakdown.length > 0) oldBreakdowns.set(c.id, c.stats.contextBreakdown);
          }

          CONVERSATIONS = msg.conversations || msg.data || [];
          if (msg.workspaceFilter) currentWorkspaceFilter = msg.workspaceFilter;
          if (msg.currentWorkspaceName !== undefined) currentWorkspaceName = msg.currentWorkspaceName;
          if (Array.isArray(msg.currentWorkspacePaths)) currentWorkspacePaths = msg.currentWorkspacePaths;
          for (const c of CONVERSATIONS) {
            if (c.stats && (!c.stats.contextTimeline || c.stats.contextTimeline.length === 0) && oldTimelines.has(c.id)) {
              c.stats.contextTimeline = oldTimelines.get(c.id);
            }
            if (c.stats && oldActivities.has(c.id)) {
              const act = c.stats.activity || {};
              const oldAct = oldActivities.get(c.id) || {};
              const hasF = (act.filesRead && act.filesRead.length > 0) || (act.filesModified && act.filesModified.length > 0);
              if (!hasF) {
                c.stats.activity = {
                  ...act,
                  filesRead: Array.isArray(oldAct.filesRead) ? oldAct.filesRead : [],
                  filesModified: Array.isArray(oldAct.filesModified) ? oldAct.filesModified : []
                };
              }
            }
            if (c.stats && (!c.stats.contextHogs || c.stats.contextHogs.length === 0) && oldHogs.has(c.id)) {
              c.stats.contextHogs = oldHogs.get(c.id);
            }
            if (c.stats && (!c.stats.cacheMissForensics || c.stats.cacheMissForensics.length === 0) && oldForensics.has(c.id)) {
              c.stats.cacheMissForensics = oldForensics.get(c.id);
            }
            if (c.stats && (!c.stats.contextBreakdown || c.stats.contextBreakdown.length === 0) && oldBreakdowns.has(c.id)) {
              c.stats.contextBreakdown = oldBreakdowns.get(c.id);
            }
            if (c.stats && c.stats.detailsStripped && hydratedCalls.has(c.id) && (c.stats.calls || 0) <= hydratedCalls.get(c.id)) {
              delete c.stats.detailsStripped;
            }
          }

          if (msg.activeId !== undefined) currentActiveId = msg.activeId || '';
          if (msg.dataSource) { currentDataSource = msg.dataSource; syncSourceDropdown(); }
          if (currentDataSource === 'cli' && currentWorkspaceFilter === 'current') currentWorkspaceFilter = 'all';
          if (msg.quota !== undefined) currentQuota = msg.quota;
          if (msg.updateInfo !== undefined) {
            currentUpdateInfo = msg.updateInfo;
            renderUpdateUi(currentUpdateInfo);
          }
          if (currentWorkspaceFilter === 'current' && !currentWorkspaceName && !IS_SIDECAR && CONVERSATIONS.length > 0 && currentWorkspacePaths.length === 0) {
            currentWorkspaceFilter = 'all';
          }

          const hostFollowId = (IS_SIDECAR && sidecarAutoFollow) ? getHostConversationId() : '';
          const filtered = getFilteredConversations();
          if (msg.selectedId && msg.selectedId !== selectedId && CONVERSATIONS.some(c => c.id === msg.selectedId)) {
            syncSelectedConversation(msg.selectedId);
          } else if (hostFollowId && hostFollowId !== selectedId && CONVERSATIONS.some(c => c.id === hostFollowId)) {
            syncSelectedConversation(hostFollowId);
          } else if (selectedId && !CONVERSATIONS.some(c => c.id === selectedId)) {
            if (filtered.length > 0) syncSelectedConversation(filtered[0].id);
            else if (CONVERSATIONS.length > 0) syncSelectedConversation(CONVERSATIONS[0].id);
            else selectedId = '';
          } else {
            const selConv = CONVERSATIONS.find(c => c.id === selectedId);
            if (selConv && ((selConv.stats && selConv.stats.contextTimeline && selConv.stats.contextTimeline.length > 0) || !selConv.stats || selConv.stats.calls === 0)) {
              if (loadingOverlayTimer && typeof clearTimeout === 'function') clearTimeout(loadingOverlayTimer);
              loadingOverlayTimer = null;
              isLoadingTimeline = false;
            }
            if (selConv && needsLazyDetails(selConv).needed) {
              try { vscode.postMessage({ command: 'getTimeline', conversationId: selConv.id }); } catch {}
            }
          }

          populateWorkspaceDropdown();
          populateDropdown();
          filterList();
          renderDetail();
          updateGlobalHeaders();
          if (currentTab === 'analytics') renderAnalytics();

          if (isRefreshing) {
            isRefreshing = false;
            if (refreshTimeout && typeof clearTimeout === 'function') clearTimeout(refreshTimeout);
            const btn = document.getElementById('refreshBtn');
            const icon = document.getElementById('refreshIcon');
            const label = document.getElementById('refreshLabel');
            if (btn) btn.disabled = false;
            if (icon) {
              icon.classList.remove('animate-spin');
              icon.classList.add('text-emerald-400');
            }
            if (label) label.textContent = 'Updated';
            if (typeof setTimeout === 'function') {
              setTimeout(() => {
                if (icon) icon.classList.remove('text-emerald-400');
                if (label) label.textContent = 'Refresh';
              }, 1500);
            }
          }
        }
      });
    }

    function wireDomEvents() {
      if (typeof document === 'undefined') return;
      const byId = id => document.getElementById(id);
      const clicks = {
        tabDetailBtn: () => switchTab('detail'),
        tabListBtn: () => switchTab('list'),
        tabAnalyticsBtn: () => switchTab('analytics'),
        chipAllBtn: () => setSubagentFilter('all'),
        chipChatsBtn: () => setSubagentFilter('chats'),
        chipSubagentsBtn: () => setSubagentFilter('subagents'),
        refreshBtn: () => handleManualRefresh(),
        deleteChatBtn: () => promptDeleteCurrent(),
        delModalCancelBtn: () => closeDeleteModal(),
        delModalConfirmBtn: () => confirmDeleteExec(),
        subagentsToggleBtn: () => toggleSubagentsCollapse(),
        actToggleFilesBtn: () => toggleActivityFiles(),
        filterDrawerBtn: () => {
          filterDrawerOpen = !filterDrawerOpen;
          updateFilterDrawerUi();
        },
        sidecarFollowBtn: () => {
          sidecarAutoFollow = !sidecarAutoFollow;
          updateSidecarFollowUi();
          if (sidecarAutoFollow) {
            const hostId = getHostConversationId();
            if (hostId && CONVERSATIONS.some(c => c.id === hostId)) {
              syncSelectedConversation(hostId);
              populateDropdown();
              renderDetail();
            }
          }
        },
        actionStatusCloseBtn: () => { const b = byId('actionStatusBanner'); if (b) b.classList.add('hidden'); },
        listDateFilterPill: () => { listDateFilter = ''; filterList(); },
        batchToggleBtn: () => { batchMode = !batchMode; if (!batchMode) selectedBatchIds.clear(); updateBatchUi(); filterList(); },
        batchSelectOrphansBtn: () => {
          const searchEl = byId('searchInput');
          const q = (searchEl && searchEl.value ? searchEl.value : '').toLowerCase().trim();
          const visible = getFilteredSessionsList().filter(c => {
            if (currentSubagentFilter === 'chats' && c.isSubagent) return false;
            if (currentSubagentFilter === 'subagents' && !c.isSubagent) return false;
            if (!q) return true;
            return (c.title && c.title.toLowerCase().includes(q)) || (c.id && c.id.toLowerCase().includes(q));
          });
          for (const c of visible) {
            if (c.isOrphan) selectedBatchIds.add(c.id);
          }
          updateBatchUi();
          filterList();
        },
        batchDeleteBtn: () => openBatchDeleteModal(Array.from(selectedBatchIds))
      };
      for (const [id, fn] of Object.entries(clicks)) {
        const el = byId(id);
        if (el) el.onclick = fn;
      }

      const onChange = (id, fn) => { const el = byId(id); if (el) el.onchange = fn; };
      onChange('chatSelect', e => selectConv(e.target.value));
      onChange('workspaceSelect', e => {
        currentWorkspaceFilter = e.target.value;
        const wsEl = byId('workspaceSelect');
        if (wsEl) wsEl.value = currentWorkspaceFilter;
        const list = getFilteredConversations();
        if (list.length > 0 && !list.some(c => c.id === selectedId)) syncSelectedConversation(list[0].id);
        populateDropdown();
        filterList();
        updateGlobalHeaders();
        renderDetail();
      });
      onChange('sourceSelect', e => {
        currentDataSource = e.target.value;
        if (currentDataSource === 'cli' && currentWorkspaceFilter === 'current') {
          currentWorkspaceFilter = 'all';
          if (byId('workspaceSelect')) byId('workspaceSelect').value = 'all';
        }
        try { vscode.postMessage({ command: 'setDataSource', dataSource: currentDataSource }); } catch {}
        const list = getFilteredConversations();
        if (list.length > 0 && !list.some(c => c.id === selectedId)) syncSelectedConversation(list[0].id);
        populateDropdown();
        filterList();
        updateGlobalHeaders();
        renderDetail();
      });
      onChange('currencySelect', e => { currentCurrency = e.target.value || 'USD'; renderDetail(); if (currentTab === 'analytics') renderAnalytics(); });
      onChange('tlScrubber', e => { timelineRange = e.target.value || 'all'; renderDetail(); });
      onChange('toggleSeriesCtx', e => { showSeriesCtx = Boolean(e.target.checked); renderDetail(); });
      onChange('toggleSeriesCache', e => { showSeriesCache = Boolean(e.target.checked); renderDetail(); });
      onChange('toggleSeriesOut', e => { showSeriesOut = Boolean(e.target.checked); renderDetail(); });
      onChange('listSortSelect', e => { listSortBy = e.target.value || 'recent'; filterList(); });
      onChange('analyticsSourceSelect', e => { analyticsSource = e.target.value || 'all'; renderAnalytics(); });
      onChange('analyticsIncludeSubs', e => { analyticsIncludeSubs = Boolean(e.target.checked); renderAnalytics(); });

      const periodGroup = byId('analyticsPeriodGroup');
      if (periodGroup) {
        periodGroup.onclick = e => {
          const btn = e.target.closest('[data-period]');
          if (!btn) return;
          analyticsPeriod = btn.getAttribute('data-period') || '30d';
          for (const b of periodGroup.querySelectorAll('[data-period]')) {
            b.className = b === btn
              ? 'px-2 py-0.5 rounded bg-blue-500/20 text-blue-400 border border-blue-500/30 font-medium'
              : 'px-2 py-0.5 rounded muted-color';
          }
          renderAnalytics();
        };
      }
      const analyticsSvg = byId('analyticsChartSvg');
      if (analyticsSvg) {
        analyticsSvg.onclick = e => {
          const bar = e.target.closest('.analytics-day-bar');
          if (!bar) return;
          listDateFilter = bar.getAttribute('data-day') || '';
          if (listDateFilter) switchTab('list');
        };
      }

      const jumpHandler = e => {
        const row = e.target.closest('.jump-turn-row');
        if (!row) return;
        const tNum = parseInt(row.getAttribute('data-jump-turn'), 10);
        if (Number.isFinite(tNum)) {
          highlightedTurn = tNum;
          const visible = getScrubbedTimeline(currentTimeline);
          if (!visible.some(pt => pt && pt.turn === tNum)) {
            timelineRange = 'all';
            const scrubEl = byId('tlScrubber');
            if (scrubEl) scrubEl.value = 'all';
          }
          renderChart(getScrubbedTimeline(currentTimeline), true);
          const svg = byId('timelineSvg');
          if (svg && typeof svg.scrollIntoView === 'function') {
            svg.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        }
      };
      if (byId('cacheForensicsList')) byId('cacheForensicsList').addEventListener('click', jumpHandler);
      if (byId('contextHogsList')) byId('contextHogsList').addEventListener('click', jumpHandler);

      const handleFileClick = e => {
        if (window.getSelection && window.getSelection().toString().trim().length > 0) return;
        const item = e.target.closest('.file-item-clickable');
        if (!item) return;
        const filePath = item.getAttribute('data-file-path');
        if (filePath) {
          try { vscode.postMessage({ command: 'openFile', filePath }); } catch {}
        }
      };
      if (byId('actDrawerReadList')) byId('actDrawerReadList').addEventListener('click', handleFileClick);
      if (byId('actDrawerModList')) byId('actDrawerModList').addEventListener('click', handleFileClick);
      const handleFileKeyDown = e => {
        if (e.key === 'Enter' || e.key === ' ') {
          const item = e.target && e.target.closest ? e.target.closest('.file-item-clickable') : null;
          if (!item) return;
          e.preventDefault();
          const fp = item.getAttribute('data-file-path');
          if (fp) { try { vscode.postMessage({ command: 'openFile', filePath: fp }); } catch {} }
        }
      };
      if (byId('actDrawerReadList')) byId('actDrawerReadList').addEventListener('keydown', handleFileKeyDown);
      if (byId('actDrawerModList')) byId('actDrawerModList').addEventListener('keydown', handleFileKeyDown);

      const sponsorBtn = byId('sponsorBtn');
      if (sponsorBtn && IS_SIDECAR && typeof window !== 'undefined' && window.sidecar && window.sidecar.ui && typeof window.sidecar.ui.openExternal === 'function') {
        sponsorBtn.addEventListener('click', e => {
          e.preventDefault();
          try { window.sidecar.ui.openExternal(sponsorBtn.href); } catch {}
        });
      }

      const updatePill = byId('updatePill');
      if (updatePill) {
        updatePill.onclick = () => {
          const url = (typeof currentUpdateInfo !== 'undefined' && currentUpdateInfo && currentUpdateInfo.releaseUrl)
            ? currentUpdateInfo.releaseUrl
            : 'https://github.com/harshmann10/Antigravity-Telemetry/releases';
          if (IS_SIDECAR && typeof window !== 'undefined' && window.sidecar && window.sidecar.ui && typeof window.sidecar.ui.openExternal === 'function') {
            try { window.sidecar.ui.openExternal(url); return; } catch {}
          }
          if (typeof window !== 'undefined' && typeof window.open === 'function') {
            try { window.open(url, '_blank', 'noopener,noreferrer'); } catch {}
          }
        };
      }

      const checkUpdateBtn = byId('checkUpdateBtn');
      if (checkUpdateBtn) {
        setHidden(checkUpdateBtn, !IS_SIDECAR);
        checkUpdateBtn.onclick = () => {
          if (!IS_SIDECAR) return;
          checkUpdateBtn.disabled = true;
          checkUpdateBtn.textContent = 'Checking...';
          try { vscode.postMessage({ command: 'checkUpdate' }); } catch {}
        };
      }

      const delModal = byId('deleteModal');
      if (delModal) {
        delModal.addEventListener('click', e => {
          if (e.target === delModal) closeDeleteModal();
        });
      }
      if (typeof document.addEventListener === 'function') {
        document.addEventListener('keydown', e => {
          if (!e) return;
          if (e.key === 'Escape') {
            const modal = byId('deleteModal');
            const isModalOpen = modal && modal.classList && typeof modal.classList.contains === 'function'
              ? !modal.classList.contains('hidden')
              : (modal && !String(modal.className || '').includes('hidden'));
            if (isModalOpen) {
              closeDeleteModal();
              return;
            }
            const sIn = byId('searchInput');
            if (sIn && document.activeElement === sIn && sIn.value) {
              sIn.value = '';
              filterList();
              return;
            }
            if (filterDrawerOpen) {
              filterDrawerOpen = false;
              updateFilterDrawerUi();
            }
          } else if (e.key === '/' && e.target && !/^(INPUT|SELECT|TEXTAREA)$/.test(String(e.target.tagName || '').toUpperCase())) {
            e.preventDefault();
            switchTab('list');
            const sIn = byId('searchInput');
            if (sIn && typeof sIn.focus === 'function') sIn.focus();
          }
        });
      }
      if (byId('actFileFilterInput')) {
        let timer = null;
        byId('actFileFilterInput').oninput = e => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            fileFilterQuery = (e.target.value || '').toLowerCase().trim();
            renderDrawerFiles(fileFilterQuery);
          }, 80);
        };
      }
      if (byId('searchInput')) {
        let timer = null;
        byId('searchInput').oninput = () => {
          clearTimeout(timer);
          timer = setTimeout(() => filterList(), 80);
        };
      }
    }

    function renderUpdateUi(info) {
      const pill = typeof document !== 'undefined' ? document.getElementById('updatePill') : null;
      if (!pill) return;
      const show = Boolean(IS_SIDECAR && info && info.updateAvailable && info.latestVersion);
      setHidden(pill, !show);
      if (show) {
        pill.textContent = '↑ v' + String(info.latestVersion).replace(/^v/i, '');
        pill.title = 'Update available: v' + String(info.latestVersion).replace(/^v/i, '') + (info.updateHint ? ' — ' + info.updateHint : '');
      }
    }

    wireDomEvents();
    syncSourceDropdown();
    if (currentDataSource === 'cli' && currentWorkspaceFilter === 'current') currentWorkspaceFilter = 'all';
    const isNarrowInit = (typeof window !== 'undefined' && window.innerWidth > 0)
      ? window.innerWidth <= 420
      : Boolean(IS_SIDECAR);
    filterDrawerOpen = !isNarrowInit;
    updateSidecarFollowUi();
    updateFilterDrawerUi();
    renderUpdateUi(typeof currentUpdateInfo !== 'undefined' ? currentUpdateInfo : null);
    if (isNarrowInit && typeof document !== 'undefined') {
      for (const accId of ['forensicsAccordion', 'hogsAccordion', 'contextBreakdownAccordion']) {
        const acc = document.getElementById(accId);
        if (acc) {
          acc.open = false;
          if (typeof acc.removeAttribute === 'function') acc.removeAttribute('open');
        }
      }
    }
    const initHostId = (IS_SIDECAR && sidecarAutoFollow) ? getHostConversationId() : '';
    const initList = getFilteredConversations();
    const initConv = (initHostId && CONVERSATIONS.find(c => c.id === initHostId))
      || initList.find(c => c.id === selectedId)
      || initList[0]
      || CONVERSATIONS[0];
    if (initConv && (initHostId || !selectedId || !initList.some(c => c.id === selectedId))) {
      selectedId = initConv.id;
    }

    populateWorkspaceDropdown();
    populateDropdown();
    filterList();
    updateGlobalHeaders();

    const initLazy = needsLazyDetails(initConv);
    if (initLazy.needed) {
      isLoadingTimeline = initLazy.needsTimeline;
      try { vscode.postMessage({ command: 'getTimeline', conversationId: initConv.id }); } catch {}
    }

    renderDetail();
    if (typeof window !== 'undefined') {
      let resizeFrame = null;
      window.onresize = () => {
        updateFilterDrawerUi();
        if (typeof requestAnimationFrame === 'function') {
          if (resizeFrame) cancelAnimationFrame(resizeFrame);
          resizeFrame = requestAnimationFrame(() => {
            if (currentTab === 'analytics') {
              renderAnalytics();
            } else {
              const conv = CONVERSATIONS.find(c => c.id === selectedId);
              if (conv && conv.stats) renderChart(getScrubbedTimeline(conv.stats.contextTimeline), true);
            }
          });
        }
      };
      if (typeof setInterval === 'function') {
        setInterval(() => {
          const conv = CONVERSATIONS.find(c => c.id === selectedId);
          if (conv && conv.stats) {
            updateTtlIndicator(conv, conv.stats);
            updateQuotaBadge(conv, conv.stats);
          }
        }, 1000);
      }
    }
