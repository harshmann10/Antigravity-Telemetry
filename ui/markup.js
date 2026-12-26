'use strict';

function buildDashboardMarkup(ctx) {
  const {
    conversations,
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
  } = ctx;

  return `
  <div class="max-w-5xl w-full mx-auto flex flex-col flex-1 min-h-0 space-y-2.5 pane-container">

    <!-- Slim Sticky Top Header -->
    <div class="p-2.5 card-bg border border-color rounded-xl shadow-sm space-y-2 shrink-0 pane-tight-pad">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          ${iconUri ? `
          <img src="${iconUri}" class="w-7 h-7 rounded-lg object-contain shadow-sm shrink-0" alt="Antigravity Telemetry Logo" />
          ` : `
          <div class="w-7 h-7 rounded-lg bg-emerald-500/20 text-emerald-400 flex items-center justify-center font-bold border border-emerald-500/30 shrink-0">
            <svg class="w-3.5 h-3.5 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>
          </div>
          `}
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 flex-wrap">
              <h1 class="text-xs sm:text-sm font-semibold tracking-tight fg-color truncate">Antigravity Telemetry</h1>
              <span id="liveStatusPill" class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-zinc-500/20 muted-color border border-color">IDLE</span>
              <span id="extVersionBadge" class="px-1.5 py-0.5 rounded text-[9px] font-mono muted-color inner-bg border border-color" title="Antigravity Telemetry v${extVersion}">v${extVersion}</span>
              <button id="updatePill" type="button" class="hidden px-1.5 py-0.5 rounded-full text-[9px] font-semibold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/30 transition-colors cursor-pointer" title="Update available"></button>
              <a id="sponsorBtn"
                href="https://github.com/sponsors/harshmann10"
                target="_blank"
                rel="noopener noreferrer"
                title="Support Antigravity Telemetry on GitHub Sponsors"
                class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-semibold text-pink-400 bg-pink-500/10 hover:bg-pink-500/20 border border-pink-500/25 transition-all cursor-pointer no-underline">
                <svg class="w-2.5 h-2.5 fill-current text-pink-400" viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
                <span class="pane-hide-narrow">Sponsor</span>
              </a>
            </div>
            <p class="text-[10px] muted-color truncate">Total: <span id="headerTotalTokens" class="text-emerald-400 font-semibold">${(globalTokens / 1_000_000).toFixed(1)}M</span><span id="headerExcludedTokens" class="muted-color"></span> · 7d: <span id="headerRecentHitRate" class="text-emerald-400 font-semibold">${globalHitRate}%</span> · All: <span id="headerHitRate" class="text-sky-400 font-semibold">${globalHitRate}%</span></p>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          <div class="flex items-center gap-0.5 p-0.5 inner-bg border border-color rounded-lg text-[11px]">
            <button id="tabDetailBtn" class="flex items-center gap-1 px-2 py-1 rounded font-medium transition-colors bg-blue-500/20 text-blue-400 border border-blue-500/30 shadow-sm">
              <span>Overview</span>
            </button>
            <button id="tabListBtn" class="flex items-center gap-1 px-2 py-1 rounded font-medium transition-colors muted-color hover:opacity-90">
              <span>Sessions (<span id="tabListCount">${conversations.length}</span>)</span>
            </button>
            <button id="tabAnalyticsBtn" class="flex items-center gap-1 px-2 py-1 rounded font-medium transition-colors muted-color hover:opacity-90">
              <span>Analytics</span>
            </button>
          </div>

          <button id="sidecarFollowBtn" title="Auto-follow active Antigravity conversation" class="hidden px-2 py-1 inner-bg border border-color rounded-lg text-[10px] font-semibold fg-color hover:border-blue-500/40 cursor-pointer">
            Follow
          </button>

          <button id="filterDrawerBtn" title="Filters &amp; Currency" class="px-2 py-1 inner-bg border border-color rounded-lg text-[11px] font-medium fg-color hover:border-blue-500/40 cursor-pointer" aria-label="Filters">
            ⚙
          </button>

          <button id="refreshBtn" title="Refresh Telemetry" class="flex items-center gap-1 px-2 py-1 inner-bg hover:opacity-90 active:scale-95 border border-color rounded-lg text-[11px] font-medium fg-color transition-all cursor-pointer">
            <svg id="refreshIcon" class="w-3.5 h-3.5 muted-color transition-transform" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            <span id="refreshLabel" class="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      <!-- Session & Workspace Selector Bar -->
      <div class="flex items-center justify-between gap-2 pt-1.5 border-t border-color pane-stack-compact">
        <div class="flex items-center gap-1.5 flex-1 min-w-0">
          <span class="text-[10px] muted-color font-medium shrink-0">Session:</span>
          <select id="chatSelect" class="w-full min-w-0 truncate px-2 py-1 text-[11px] inner-bg border border-color rounded-lg font-medium fg-color focus:outline-none focus:border-blue-500"></select>
        </div>
        <div id="filterControlsRow" class="flex items-center gap-1.5 shrink-0 flex-wrap">
          <select id="workspaceSelect" title="Workspace Filter" class="max-w-[140px] truncate px-2 py-1 text-[11px] inner-bg border border-color rounded-lg font-medium fg-color focus:outline-none focus:border-blue-500">
            <option value="current">Current Workspace</option>
            <option value="all">All Workspaces</option>
          </select>
          <select id="sourceSelect" title="Data Source" class="px-2 py-1 text-[11px] inner-bg border border-color rounded-lg font-medium fg-color focus:outline-none focus:border-blue-500">
            <option value="auto">Auto</option>
            <option value="all">All Sources</option>
            <option value="ide">IDE / App</option>
            <option value="cli">CLI</option>
          </select>
          <select id="currencySelect" title="Display Currency" class="px-1.5 py-1 text-[10px] inner-bg border border-color rounded-lg muted-color focus:outline-none focus:border-blue-500">
            <option value="USD">USD $</option>
            <option value="INR">INR ₹</option>
            <option value="EUR">EUR €</option>
            <option value="GBP">GBP £</option>
            <option value="JPY">JPY ¥</option>
          </select>
          <button id="privacyShieldBtn" type="button" title="Privacy shield: mask titles, workspaces and file paths for screenshots" aria-pressed="false" class="px-2 py-1 text-[10px] font-medium inner-bg border border-color hover:border-blue-500/40 rounded-lg fg-color cursor-pointer">Mask</button>
          <button id="checkUpdateBtn" type="button" title="Check GitHub Releases for updates" class="hidden px-2 py-1 text-[10px] font-medium inner-bg border border-color hover:border-blue-500/40 rounded-lg fg-color cursor-pointer">Check Updates</button>
        </div>
      </div>
    </div>

    <div id="actionStatusBanner" class="hidden shrink-0 px-2.5 py-1.5 rounded-lg border text-[11px] flex items-center justify-between gap-2">
      <span id="actionStatusText" class="truncate"></span>
      <button id="actionStatusCloseBtn" class="text-[10px] opacity-80 hover:opacity-100 cursor-pointer shrink-0">Dismiss</button>
    </div>

    <div id="degradedBanner" class="hidden shrink-0 px-2.5 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 text-amber-300 text-[11px] items-center justify-between gap-2">
      <span id="degradedBannerText" class="truncate"></span>
      <span class="flex items-center gap-1.5 shrink-0">
        <button id="degradedSetPathBtn" type="button" class="px-1.5 py-0.5 rounded border border-amber-500/40 text-[10px] font-semibold hover:opacity-90 cursor-pointer">Set sqlite3 Path</button>
        <button id="degradedDismissBtn" type="button" class="text-[10px] opacity-80 hover:opacity-100 cursor-pointer">Dismiss</button>
      </span>
    </div>

    <!-- TAB 1: Overview View (Sidebar-First Adaptive Flow) -->
    <div id="detailView" class="flex-1 min-h-0 overflow-y-auto space-y-2.5 pr-0.5 custom-scrollbar">

      <!-- 1. Hero Context, Economics & Live Quota Card -->
      <div class="p-3 card-bg border border-color rounded-xl shadow-sm space-y-2.5 pane-tight-pad">
        <div class="flex items-start justify-between gap-2 border-b border-color pb-2">
          <div class="min-w-0 flex-1 space-y-1">
            <div class="flex flex-wrap items-center gap-1.5">
              <span id="chatBadge" class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-500/20 text-blue-400 border border-blue-500/30">gemini</span>
              <span id="sourceBadgeDetail" class="hidden px-1.5 py-0.5 rounded text-[9px] font-semibold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">IDE</span>
              <span id="subagentBadge" class="hidden px-1.5 py-0.5 rounded text-[9px] font-semibold bg-purple-500/20 text-purple-300 border border-purple-500/30"><span id="chatAgentVal">subagent</span></span>
              <span id="workspaceBadge" class="hidden px-1.5 py-0.5 rounded text-[9px] font-semibold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30"><span id="chatWorkspaceVal">--</span></span>
              <span id="diskBadge" class="px-1.5 py-0.5 rounded text-[9px] font-medium inner-bg border border-color muted-color">Disk: <span id="chatDiskVal" class="fg-color font-semibold">0 MB</span></span>
              <span id="quotaBadge" class="hidden inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/30"><span id="quotaBadgeVal">Quota: --</span></span>
              <span id="heroCompactionRoi" class="hidden px-1.5 py-0.5 rounded text-[9px] font-semibold bg-sky-500/20 text-sky-300 border border-sky-500/30"></span>
              <span id="heroCacheMissPill" class="hidden px-1.5 py-0.5 rounded text-[9px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/30" title="Cache misses"></span>
            </div>
            <div id="subagentBreadcrumb" class="hidden text-[11px] muted-color flex items-center gap-1.5 flex-wrap"></div>
            <h2 id="chatTitle" class="text-xs sm:text-sm font-bold fg-color truncate select-text">Loading...</h2>
            <p id="chatMeta" class="text-[10px] muted-color select-text truncate">Calls: -- · --</p>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <div class="text-right">
              <div class="text-[9px] muted-color uppercase">Total</div>
              <div id="grandTotalText" class="text-sm sm:text-base font-black text-emerald-400 leading-tight select-text">0</div>
            </div>
            <button id="deleteChatBtn" class="p-1.5 rounded-lg inner-bg border border-color hover:border-red-500/40 muted-color hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer" title="${delTooltip}">
              <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
            </button>
          </div>
        </div>

        <!-- Unified Context Health Gauge -->
        <div class="p-2 inner-bg rounded-lg border border-color space-y-1.5">
          <div class="flex flex-wrap items-center justify-between gap-1 text-[11px]">
            <div class="flex items-center gap-1.5">
              <span class="font-semibold fg-color">Context</span>
              <span id="contextHealthPct" class="font-mono font-bold text-emerald-400">0.0%</span>
              <span class="muted-color">of</span>
              <span id="contextHealthCeiling" class="font-mono font-semibold fg-color">256k</span>
              <span id="contextHealthStatusBadge" class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">Healthy</span>
            </div>
            <div class="text-[10px] font-mono muted-color">
              <strong id="contextHealthUsed" class="fg-color">0</strong> used · <strong id="contextHealthFree" class="text-emerald-400">256,000</strong> free
            </div>
          </div>
          <div class="h-2.5 w-full bg-zinc-500/20 rounded-full overflow-hidden border border-color">
            <div id="contextHealthBar" class="h-full bg-emerald-500 transition-all duration-300" style="width: 0%"></div>
          </div>
        </div>

        <!-- Compact Composition Bar (Read / Fresh / Output) -->
        <div class="space-y-1">
          <div class="h-2 w-full inner-bg rounded-full overflow-hidden flex border border-color">
            <div id="barCacheRead" class="bg-emerald-500 h-full transition-all duration-300" style="width: 0%" title="Cache Read"></div>
            <div id="barCacheWrite" class="bg-cyan-400 h-full transition-all duration-300" style="width: 0%" title="Uncached Input"></div>
            <div id="barOutput" class="bg-purple-500 h-full transition-all duration-300" style="width: 0%" title="Model Output"></div>
          </div>
          <div class="flex flex-wrap items-center justify-between gap-2 text-[10px] muted-color">
            <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-emerald-400"></span>Read <strong id="legCacheRead" class="fg-color font-mono">0</strong> (<span id="legCacheReadPct">0%</span>)</span>
            <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-cyan-400"></span>Fresh <strong id="legCacheWrite" class="fg-color font-mono">0</strong> (<span id="legCacheWritePct">0%</span>)</span>
            <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-purple-400"></span>Output <strong id="legOutput" class="fg-color font-mono">0</strong> (<span id="legOutputPct">0%</span>)</span>
          </div>
        </div>

        <!-- 3-Cell Glance Grid -->
        <div class="pane-grid-3">
          <div class="p-2 inner-bg border border-color rounded-lg space-y-0.5">
            <div class="flex items-center justify-between text-[9px] muted-color uppercase font-semibold">
              <span>Warm Cache</span>
              <span id="kpiCacheTtl" class="font-mono text-amber-400 hidden" title="Estimated idle time from last turn timestamp (falls back to file mtime when unavailable; no server-side expiry header is written to disk)">TTL --</span>
            </div>
            <div class="flex items-baseline justify-between gap-1">
              <span id="kpiWarmCache" class="text-sm font-bold text-emerald-400">--%</span>
              <span id="kpiLastTurnTrend" class="text-[10px] font-mono muted-color">Last: --</span>
            </div>
            <div id="kpiWarmSubRow" class="text-[9px] muted-color truncate" title=""><span id="kpiWarmSubLabel">Lifetime:</span> <span id="kpiLifetimeCache" class="font-mono fg-color">0%</span> · <span id="kpiCacheHits">0/0 hits</span></div>
          </div>

          <div class="p-2 inner-bg border border-color rounded-lg space-y-0.5" title="Estimated API-equivalent value at list pricing (not billed separately on subscription plans)">
            <div class="text-[9px] muted-color uppercase font-semibold">API Equiv. &amp; Saved</div>
            <div class="flex items-baseline justify-between gap-1">
              <span id="kpiEstCost" class="text-sm font-bold text-amber-400">$0.00</span>
              <span id="kpiCacheSaved" class="text-[10px] font-mono text-emerald-400">+$0.00</span>
            </div>
            <div id="kpiNetGrowth" class="text-[9px] muted-color font-mono">Peak context: 0</div>
          </div>

          <div class="p-2 inner-bg border border-color rounded-lg space-y-0.5">
            <div class="text-[9px] muted-color uppercase font-semibold">Pace &amp; Last Turn</div>
            <div class="flex items-baseline justify-between gap-1">
              <span id="kpiSpeed" class="text-sm font-bold text-sky-400">— tok/s</span>
              <span id="kpiTtft" class="text-[10px] font-mono muted-color">TTFT: —</span>
            </div>
            <div id="kpiLastTurnDelta" class="text-[9px] muted-color font-mono truncate">Turn #-- · +0 fresh</div>
          </div>
        </div>

        <!-- Decoded Antigravity Context Composition Breakdown (tag 9 -> tag 10 -> tag 3) -->
        <details id="contextBreakdownAccordion" open class="ag-accordion hidden pt-1.5 border-t border-color">
          <summary class="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wider muted-color select-none">
            <span>Context Composition <span id="contextBreakdownTotal" class="font-mono fg-color normal-case"></span></span>
            <span class="ag-chev text-[9px] transition-transform">▼</span>
          </summary>
          <div id="contextBreakdownList" class="mt-1.5 flex flex-wrap gap-1 text-[10px]"></div>
        </details>
      </div>

      <!-- 2. Interactive Context Trajectory Chart -->
      <div id="cacheChangeNote" class="hidden px-2 py-1.5 rounded-lg bg-sky-500/10 border border-sky-500/25 text-[10px] fg-color" aria-live="polite"></div>
      <div class="p-3 card-bg border border-color rounded-xl space-y-2 pane-tight-pad">
        <div class="flex flex-wrap items-center justify-between gap-1.5">
          <div class="flex items-center gap-1.5">
            <h3 class="text-[11px] font-bold uppercase tracking-wider fg-color">Context Trajectory</h3>
            <span id="chartPointsCount" class="text-[9px] px-1.5 py-0.5 rounded inner-bg border border-color muted-color">0 pts</span>
          </div>
          <div class="flex flex-wrap items-center gap-2 text-[10px] muted-color">
            <label class="flex items-center gap-1 cursor-pointer"><input id="toggleSeriesCtx" type="checkbox" checked class="accent-blue-500" /><span>Ctx</span></label>
            <label class="flex items-center gap-1 cursor-pointer"><input id="toggleSeriesCache" type="checkbox" checked class="accent-emerald-500" /><span>Cache</span></label>
            <label class="flex items-center gap-1 cursor-pointer"><input id="toggleSeriesOut" type="checkbox" checked class="accent-purple-500" /><span>Out</span></label>
            <select id="tlScrubber" title="Turn Range" class="px-1.5 py-0.5 text-[10px] inner-bg border border-color rounded fg-color">
              <option value="since_compact">Since Compact</option>
              <option value="25">Last 25</option>
              <option value="50">Last 50</option>
              <option value="100">Last 100</option>
              <option value="250">Last 250</option>
              <option value="all" selected>All Turns</option>
            </select>
          </div>
        </div>

        <div id="chartContainer" class="relative w-full h-48 sm:h-56 inner-bg border border-color rounded-lg p-1.5">
          <svg id="timelineSvg" class="w-full h-full overflow-visible block" preserveAspectRatio="none"></svg>

          <div id="chartLoadingOverlay" class="absolute inset-0 bg-black/30 backdrop-blur-[1px] flex flex-col items-center justify-center gap-2 z-20 hidden select-none pointer-events-none transition-opacity duration-150 rounded-lg">
            <div class="w-5 h-5 border-2 border-blue-400 border-t-transparent rounded-full animate-spin"></div>
            <span id="chartLoadingText" class="text-[11px] font-semibold fg-color tracking-wide">Loading timeline...</span>
          </div>

          <div id="chartEmptyState" class="absolute inset-0 flex items-center justify-center text-xs muted-color pointer-events-none hidden">
            No timeline points available
          </div>

          <div id="chartTooltip" class="absolute hidden pointer-events-none py-2 px-2.5 inner-bg border border-color rounded-lg shadow-xl text-xs z-30 min-w-[205px]">
            <div class="flex items-center justify-between gap-2 border-b border-color pb-1 mb-1">
              <span id="ttTurn" class="font-bold text-blue-400">Turn #--</span>
              <span id="ttCompacted" class="hidden text-[9px] font-bold px-1 py-0.5 rounded bg-red-500/20 text-red-400 border border-red-500/30">COMPACTED</span>
            </div>
            <div class="space-y-0.5 text-[10px]">
              <div class="flex justify-between gap-3"><span class="muted-color">Context:</span><span id="ttContext" class="font-mono font-semibold fg-color">--</span></div>
              <div class="flex justify-between gap-3"><span class="muted-color">Cache Read:</span><span id="ttCached" class="font-mono font-semibold text-emerald-400">--</span></div>
              <div class="flex justify-between gap-3"><span class="muted-color">Fresh Input:</span><span id="ttFresh" class="font-mono font-semibold text-cyan-400">--</span></div>
              <div class="flex justify-between gap-3"><span class="muted-color">Output:</span><span id="ttOutput" class="font-mono font-semibold text-purple-400">--</span></div>
              <div id="ttDecodeRow" class="hidden justify-between gap-3"><span class="muted-color">Decode:</span><span id="ttDecode" class="font-mono font-semibold text-sky-400">--</span></div>
              <div id="ttForensics" class="hidden pt-1 mt-1 border-t border-color text-amber-400 font-medium"></div>
            </div>
          </div>
        </div>
        <div class="flex items-center justify-between text-[9px] muted-color px-0.5">
          <span id="chartStartLabel">Turn 1</span>
          <span>Ceiling: <span id="chartCeilingLegend" class="fg-color font-mono">256k</span> · Out scaled separately</span>
          <span id="chartEndLabel">Latest</span>
        </div>
      </div>

      <!-- 3. Subagents & Background Workers Card -->
      <div id="subagentsCard" class="hidden p-2.5 card-bg border border-color rounded-xl space-y-2 pane-tight-pad">
        <div id="subagentsToggleBtn" class="flex flex-wrap items-center justify-between gap-2 cursor-pointer select-none group">
          <div class="flex items-center gap-1.5">
            <span id="subagentsChevron" class="text-[10px] muted-color">▼</span>
            <h3 class="text-[11px] font-bold uppercase tracking-wider fg-color">Subagents</h3>
            <span id="subagentsCountBadge" class="text-[9px] px-1.5 py-0.5 rounded inner-bg border border-color text-purple-300 font-semibold">0</span>
          </div>
          <div class="flex items-center gap-2">
            <div id="subagentsRolledUpTotal" class="text-[11px] font-semibold text-emerald-400"></div>
            <span id="subagentsToggleLabel" class="text-[9px] muted-color">Collapse</span>
          </div>
        </div>
        <div id="subagentsList" class="space-y-1.5 max-h-64 overflow-y-auto custom-scrollbar pr-0.5"></div>
      </div>

      <!-- 4. Cache Breaks & Models (Full Width) -->
      <details id="forensicsAccordion" open class="ag-accordion p-2.5 card-bg border border-color rounded-xl pane-tight-pad">
        <summary class="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider fg-color select-none">
          <span>Cache Breaks &amp; Models</span>
          <div class="flex items-center gap-1.5">
            <span id="cacheBreaksSummary" class="text-[9px] font-mono text-amber-400 font-normal"></span>
            <span class="ag-chev text-[9px] muted-color transition-transform">▼</span>
          </div>
        </summary>
        <div class="mt-2 pt-2 border-t border-color space-y-2.5">
          <div id="cacheBreakReasons" class="hidden flex flex-wrap gap-1.5 text-[9px]"></div>
          <div class="pane-wide-2col">
            <div class="flex flex-col gap-1.5 min-w-0">
              <div class="min-h-[22px] flex items-center text-[9px] font-semibold uppercase tracking-wider muted-color">Models</div>
              <div id="modelLineagesList" class="space-y-1.5 text-[10px]"></div>
            </div>
            <div class="breaks-col-match flex flex-col gap-1.5 min-w-0">
              <div class="min-h-[22px] flex items-center justify-between gap-2">
                <div class="text-[9px] font-semibold uppercase tracking-wider muted-color">Cache Breaks</div>
                <div class="flex items-center gap-0.5 text-[9px]">
                  <button id="breaksSortRecentBtn" type="button" aria-pressed="true" class="px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-400 border border-blue-500/30 font-medium cursor-pointer">Recent</button>
                  <button id="breaksSortLargestBtn" type="button" aria-pressed="false" class="px-1.5 py-0.5 rounded muted-color hover:opacity-90 cursor-pointer">Largest</button>
                </div>
              </div>
              <div id="cacheForensicsList" class="breaks-list-scroll space-y-1 text-[10px] custom-scrollbar pr-0.5">
                <div class="muted-color italic">No significant cache breaks detected</div>
              </div>
            </div>
          </div>
          <details id="cacheSurvivalDetails" class="ag-accordion hidden pt-2 border-t border-color">
            <summary class="flex items-center justify-between gap-2 text-[9px] font-semibold uppercase tracking-wider muted-color select-none cursor-pointer">
              <span>Cache survival by idle gap</span>
              <span class="flex items-center gap-1.5 font-mono normal-case font-normal">
                <span id="cacheSurvivalMeta"></span>
                <span class="ag-chev text-[8px] transition-transform">▼</span>
              </span>
            </summary>
            <div id="cacheSurvivalChart" class="mt-2 space-y-1"></div>
          </details>
        </div>
      </details>

      <!-- 5. Compact Activity & Files Touched Pill Drawer -->
      <div class="p-2.5 card-bg border border-color rounded-xl space-y-2 pane-tight-pad">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2 text-[10px] muted-color">
            <span class="px-1.5 py-0.5 rounded inner-bg border border-color">Replies <strong id="actAssistantReplies" class="fg-color font-mono">0</strong></span>
            <span class="px-1.5 py-0.5 rounded inner-bg border border-color">Cmds <strong id="actCommands" class="fg-color font-mono">0</strong></span>
            <span class="px-1.5 py-0.5 rounded inner-bg border border-color">Images <strong id="actImages" class="fg-color font-mono">0</strong></span>
            <span class="px-1.5 py-0.5 rounded inner-bg border border-color">Web <strong id="actWebRequests" class="fg-color font-mono">0</strong></span>
          </div>
          <button id="actToggleFilesBtn" class="flex items-center gap-1.5 px-2 py-1 rounded text-[10px] font-semibold inner-bg border border-color hover:border-blue-500/40 fg-color cursor-pointer select-none">
            <span>Files (<span id="actFilesBadgeCount">0</span>)</span>
            <span id="actFilesChevron" class="text-[9px] muted-color">▼</span>
          </button>
        </div>

        <div id="actFilesDrawer" class="hidden pt-2 border-t border-color space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-[10px] muted-color">Read: <strong id="actFilesRead" class="fg-color font-mono">0</strong> · Modified: <strong id="actFilesModified" class="fg-color font-mono">0</strong></span>
            <input id="actFileFilterInput" type="text" placeholder="Filter file path..." class="w-48 px-2 py-1 text-[10px] inner-bg border border-color rounded fg-color focus:outline-none focus:border-blue-500" />
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
            <div class="space-y-1">
              <div class="flex justify-between text-[10px] font-semibold text-cyan-300 border-b border-color pb-0.5">
                <span>Files Read</span>
                <span id="actDrawerReadCount" class="font-mono fg-color">0</span>
              </div>
              <div id="actDrawerReadList" class="max-h-44 overflow-y-auto custom-scrollbar space-y-0.5 text-[10px] font-mono fg-color select-text"></div>
            </div>
            <div class="space-y-1">
              <div class="flex justify-between text-[10px] font-semibold text-emerald-300 border-b border-color pb-0.5">
                <span>Files Modified</span>
                <span id="actDrawerModCount" class="font-mono fg-color">0</span>
              </div>
              <div id="actDrawerModList" class="max-h-44 overflow-y-auto custom-scrollbar space-y-0.5 text-[10px] font-mono fg-color select-text"></div>
            </div>
          </div>
        </div>
      </div>

    </div>

    <!-- TAB 2: Sessions History & Batch Cleanup -->
    <div id="listView" class="hidden flex-1 min-h-0 p-2.5 card-bg border border-color rounded-xl flex flex-col space-y-2 pane-tight-pad">
      <div class="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div>
          <h3 id="listHeading" class="text-xs font-bold uppercase tracking-wider fg-color">Conversation History (${conversations.length})</h3>
          <span id="listSubHeading" class="text-[10px] muted-color">Click any session to inspect</span>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <!-- Subagent filter chips moved cleanly into Sessions tab -->
          <div id="subagentChipGroup" class="${conversations.some(c => c.isSubagent) ? 'flex' : 'hidden'} items-center gap-0.5 p-0.5 inner-bg border border-color rounded-lg text-[10px]">
            <button id="chipAllBtn" class="px-1.5 py-0.5 rounded font-medium bg-blue-500/20 text-blue-400 border border-blue-500/30">All (<span id="countAll">${conversations.length}</span>)</button>
            <button id="chipChatsBtn" class="px-1.5 py-0.5 rounded font-medium muted-color">Chats (<span id="countChats">${conversations.filter(c => !c.isSubagent).length}</span>)</button>
            <button id="chipSubagentsBtn" class="px-1.5 py-0.5 rounded font-medium muted-color">Subs (<span id="countSubagents">${conversations.filter(c => c.isSubagent).length}</span>)</button>
          </div>
          <span id="listDateFilterPill" class="hidden text-[10px] px-2 py-0.5 rounded bg-blue-500/20 text-blue-300 border border-blue-500/30 cursor-pointer"></span>
          <select id="listSortSelect" class="px-1.5 py-1 text-[10px] inner-bg border border-color rounded-lg fg-color">
            <option value="recent">Most Recent</option>
            <option value="disk">Largest Disk</option>
            <option value="tokens">Highest Tokens</option>
            <option value="steps">Step Count</option>
          </select>
          <button id="batchToggleBtn" class="px-2 py-1 text-[10px] font-semibold inner-bg border border-color hover:border-red-500/40 rounded-lg fg-color cursor-pointer">Batch Clean</button>
        </div>
      </div>

      <div id="batchActionBar" class="hidden shrink-0 flex flex-wrap items-center justify-between gap-2 p-2 rounded-lg bg-red-500/10 border border-red-500/30 text-[11px]">
        <div class="flex items-center gap-2">
          <span class="font-semibold text-red-300"><span id="batchSelectedCount">0</span> selected</span>
          <button id="batchSelectOrphansBtn" class="px-2 py-0.5 text-[10px] rounded inner-bg border border-color fg-color cursor-pointer">Select Ghosts</button>
        </div>
        <button id="batchDeleteBtn" class="px-2.5 py-1 text-[10px] font-bold rounded bg-red-600 hover:bg-red-500 text-white cursor-pointer disabled:opacity-40" disabled>Delete Selected</button>
      </div>

      <input id="searchInput" type="text" placeholder="Search sessions by title or ID..." class="shrink-0 w-full px-2.5 py-1.5 text-xs inner-bg border border-color rounded-lg fg-color focus:outline-none focus:border-blue-500" />
      <div id="convList" class="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-1 custom-scrollbar"></div>
    </div>

    <!-- TAB 3: Global Token Usage Graph & Analytics -->
    <div id="analyticsView" class="hidden flex-1 min-h-0 overflow-y-auto custom-scrollbar space-y-2.5 pr-0.5">
      <div class="p-3 card-bg border border-color rounded-xl space-y-2.5 pane-tight-pad">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-color pb-2">
          <div>
            <h3 class="text-xs font-bold uppercase tracking-wider fg-color">Global Token Usage Graph</h3>
            <p class="text-[10px] muted-color">Saved sessions on disk · Turn timestamps (mtime fallback) · Click a bar/day to filter Sessions</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <select id="analyticsSourceSelect" class="px-1.5 py-0.5 text-[10px] inner-bg border border-color rounded fg-color">
              <option value="all">All Sources</option>
              <option value="ide">IDE / App Only</option>
              <option value="cli">CLI Only</option>
            </select>
            <label class="flex items-center gap-1 text-[10px] muted-color cursor-pointer select-none">
              <input id="analyticsIncludeSubs" type="checkbox" checked class="rounded border-color" />
              <span>Subagents</span>
            </label>
            <div id="analyticsPeriodGroup" class="flex items-center gap-0.5 p-0.5 inner-bg border border-color rounded-lg text-[10px]">
              <button data-period="today" class="px-2 py-0.5 rounded muted-color">Today</button>
              <button data-period="7d" class="px-2 py-0.5 rounded muted-color">7D</button>
              <button data-period="30d" class="px-2 py-0.5 rounded bg-blue-500/20 text-blue-400 border border-blue-500/30 font-medium">30D</button>
              <button data-period="all" class="px-2 py-0.5 rounded muted-color">All Time</button>
            </div>
          </div>
        </div>
        <div id="analyticsSummaryRow" class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs"></div>
        <div class="p-2 inner-bg border border-color rounded-lg space-y-1.5">
          <div class="flex flex-wrap items-center justify-between gap-2 text-[10px] px-0.5">
            <div class="flex items-center gap-2.5 muted-color">
              <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-emerald-400"></span>Cache</span>
              <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-cyan-400"></span>Fresh</span>
              <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-purple-400"></span>Out</span>
            </div>
            <div id="analyticsChartReadout" class="font-mono text-[10px] fg-color truncate"></div>
          </div>
          <svg id="analyticsChartSvg" class="w-full h-44 block" viewBox="0 0 720 176"></svg>
          <div id="analyticsAxisFooter" class="flex items-center justify-between text-[9px] muted-color px-0.5">
            <span id="analyticsStartLabel"></span>
            <span id="analyticsEndLabel"></span>
          </div>
        </div>
        <div id="analyticsDailyList" class="hidden grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-1.5 text-[10px]"></div>
        <div id="analyticsRankings" class="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs"></div>
      </div>
    </div>

  </div>

  <!-- Single / Batch Delete Confirmation Modal -->
  <div id="deleteModal" class="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4 hidden">
    <div class="card-bg border border-red-500/40 rounded-xl p-4 max-w-md w-full space-y-3 shadow-2xl">
      <div class="flex items-center gap-2 text-red-400 font-bold text-sm">
        <svg class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
        <span id="delModalHeading">${delHeading}</span>
      </div>
      <p class="text-xs fg-color">
        <strong id="delModalTitle" class="fg-color"></strong>
        <span id="delModalQuestion">${delQuestion}</span>
      </p>
      <div class="p-2.5 inner-bg rounded-lg border border-color text-[11px] muted-color space-y-1">
        <div id="delFilesNoteEl" class="font-semibold fg-color">${delFilesNote}</div>
        <div id="delModalPathDesc">SQLite DB, Brain artifacts, annotations, logs &amp; catalog row</div>
        <div id="delSizeNoteEl">${delSizeNote} <strong id="delModalSize" class="text-red-400 font-mono">0 MB</strong></div>
      </div>
      <div id="delModalActiveWarning" class="hidden p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300">
        Warning: Active session. Deleting may require opening a new chat in Antigravity.
      </div>
      <div class="flex items-center justify-end gap-2 pt-1">
        <button id="delModalCancelBtn" class="px-3 py-1.5 rounded-lg text-xs font-medium inner-bg border border-color fg-color cursor-pointer">Cancel</button>
        <button id="delModalConfirmBtn" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-red-600 hover:bg-red-500 text-white cursor-pointer">${delButtonLabel}</button>
      </div>
    </div>
  </div>`;
}

module.exports = { buildDashboardMarkup };
