# Changelog

All notable changes to the **Antigravity Telemetry** extension are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [1.3.2] - 2026-12-26

### Streamlined Cache Diagnostics, Per-Turn Timestamps & Hardening

#### Added
- **Per-Turn Local Timestamps (`telemetryReader.js`, `cacheSchemaVersion: 3`)**: Joined `gen_metadata` rows (`last_step_index + 1`) to `steps.metadata` (`Tag 1 → Tag 1` seconds) in Tier 1/2 (with ordered `step_type = 15` fallback) and parsed `created_at` in Tier 3 JSONL, tracking `lastTurnStepIdx` separately for incremental reads (skipped on 0-row ticks). `dailyBuckets` now splits multi-day sessions across their actual local calendar dates (with `mtimeMs` fallback when timestamps are absent).
- **Time-Aware Cache Diagnostics (`telemetryReader.js`, `ui/client.js`, `ui/markup.js`)**: Computed single-source backend `cacheMissTotals`, `postCompactionMisses`, per-break `tsMs` / `idleGapSec` / `ttlSec` / `confidence` / `hitRateDrop` / `wastedCost`, and empirical `cacheSurvivalCurve` (bins with `total > 0`, `prevCached >= 90%` steady-growth warm check, live `Date.now()` elapsed timer with `< 60s` seconds formatting). Separated short-gap consecutive cold turns as **`Still Cold`**, tuned Gemini's `Likely TTL Expiry` heuristic to `1200s` (`16m` at `0.8×`), added a Hero `post-compact miss(es)` pill (top cause & cost on hover), a collapsed-by-default **Cache survival by idle gap** `<details>` disclosure (`>= 5` gaps), conditional `#cacheChangeNote` driven by backend miss records, and `Decode tok/s` in chart tooltips.
- **Degraded-Mode Banner, Privacy Shield & Saved UI Prefs (`ui/markup.js`, `ui/client.js`, `media/tailwind-input.css`, `extension.js`, `sidecars/antigravity-telemetry/main.mjs`)**: Added persistent dismissible `#degradedBanner` (`jsonl-fallback` / unreadable catalog), **`Mask`** privacy shield blurring titles, session selector, workspace selector, session list, analytics rankings, workspaces, breadcrumbs, subagents, and file paths, persisted UI prefs (`vscode.getState`/`setState` in VS Code webviews, `localStorage` in Sidecar, with allowlist validation), and live `deleteConfigUpdate` modal wording sync.
- **Hybrid Gradient Area Chart & Zero-Cache Markers (`ui/client.js`)**: Added soft vertical SVG gradient area fills beneath `Ctx` / `Cache` / `Out` plus amber dots/rings along the Cache curve prioritizing backend-detected breaks (with `(outside top/recent list)` tooltip fallback beyond the 28-row display cap).
- **Full-Width `Cache Breaks & Models` (`ui/markup.js`, `ui/client.js`, `telemetryReader.js`)**: Balanced `Models` | `Cache Breaks` columns (stacking on narrow panes) with compact multi-cause percentage chips, per-model cached/fresh ratio bars (`bg-cyan-500/20`, `In`/`Cached`/`Out`, `% cache`, `calls`, API-equivalent cost), `Recent` | `Largest` toggle, `hitRateDrop` & TTL-only confidence tooltips, and `py-0.5` pill spacing.

#### Changed
- **Analytics Defaults, Cards & Labels (`ui/markup.js`, `ui/client.js`, `bin/cli.js`)**: Defaulted **Subagents** to checked (`true`), replaced `Period vs 7d Cache` with **`Total Tokens` / `Cache Hit %` / `Turns / Sessions` / `API Equiv. Cost`**, updated the Analytics subtitle to reflect turn timestamps (`mtime` fallback), renamed `Cost & Cache Saved` → **`API Equiv. & Saved`**, shortened `Out scaled to bottom 22%` → **`Out scaled separately`**, updated `#kpiCacheTtl` to read `s.lastTurn.tsMs` (with `mtime` fallback), hid truncated conversation IDs from `#chatMeta` (kept in hover tooltip), and stacked narrow `agyt` report rows cleanly below `72` columns.
- **Quota Provenance & Pace (`lsClient.js`, `ui/client.js`)**: Added PID-reuse validation (`isPidLanguageServer`, 5-min negative cache), multi-port process discovery, 20s `RetrieveUserQuotaSummary` cache, `Live LS` vs `Cached` provenance (checking `source === 'ls-rpc' && !stale`), and corrected elapsed-time burn-pace / depletion estimates in the quota badge tooltip.

#### Fixed
- **Cache-Break, Survival, Quota & Startup Bugs (`telemetryReader.js`, `sidecars/antigravity-telemetry/main.mjs`, `ui/client.js`, `media/tailwind-input.css`)**: Fixed `cacheSurvivalCurve.nowGapSec` (was frozen at `mtimeMs - lastTs` with decimal rounding), fixed inverted quota `Fast burn` ETA (`remSecs` → `windowSecs - remSecs`), stopped flagging normal context growth (`cached === prevCached`) as `Upstream / Unknown`, enforced `Model Switch > idle-gap TTL / Cache Expiry > Partial Cache Drop > Context / Tool Injection > Still Cold > Upstream / Unknown` priority, fixed `#cacheChangeNote` false expiry/growth warnings, completed `renderDetail()` empty-state resets, replaced missing `py-0.2` / `bg-cyan-500/30` CSS classes and guarded `details.ag-accordion[open]:not(.hidden)` so hidden empty accordions stay hidden, extracted shared `withReadOnlySqlite()` + deduplicated `extractSessionActivity()`, routed Sidecar startup warm scan through `computeSnapshot` (`snapshotInFlight`), parallelized live trajectory + `agentapi` enrichment, and added `title` / `engineTier` / `catalogAvailable` to the Sidecar ETag.

#### Removed
- **Redundant & Low-Signal Clutter (`telemetryReader.js`, `ui/markup.js`, `ui/client.js`, `bin/cli.js`)**: Removed `gitDriftBadge` (`N commits behind HEAD`), legacy `Cache Survival` streaks bar, `Top 8 Context Hogs` (and its dead IPC/cache pipeline), the repetitive `#cacheBreakInsight` amber banner inside **Cache Breaks & Models**, and the leftover `(~Xx faster)` speedup multiplier in `agyt` `formatReport()`.

---

## [1.3.1] - 2026-12-19

### Hotfix: Restore Dashboard & Sidecar Rendering

#### Fixed
- **Dashboard Startup Crash (`ui/client.js`)**: Hoisted `pKey` to function scope inside `updateQuotaBadge()` so multi-bucket quota rendering no longer throws `ReferenceError: pKey is not defined` and blanks both the VS Code dashboard and Antigravity 2.0 Sidecar on load.
- **Runtime Smoke Test (`scripts/self-check.js`)**: Added a live-shaped `vm.runInNewContext` test rendering `renderDetail()` + multi-bucket quota (`434` passing assertions).
- **Documentation (`README.md`)**: Reorganized Option 4 (CLI) and Option 5 (Antigravity 2.0 Sidecar App Plugin) with end-user GitHub Release install and sidecar enablement steps.

---

## [1.3.0] - 2026-12-19

### 🚀 Async 3-Tier SQLite Engine, Live Quotas & Antigravity 2.0 Sidecar UI

#### ⚡ Non-Blocking 3-Tier Data Engine & Independent Live Quota (`telemetryReader.js`, `lsClient.js`)
- **3-Tier Async Data Engine**: Primary built-in `node:sqlite` (`DatabaseSync` with 100-byte lock-free WAL readiness check, `PRAGMA query_only = ON`, `PRAGMA busy_timeout = 1000`, zero-copy `Buffer.from`, and `setImmediate` yields), falling back automatically to a bounded async `sqlite3` `execFile` pool (`5` workers), and a zero-binary `transcript.jsonl` byte-offset tail fallback (skipping `"type":"GENERIC"` lines before `JSON.parse()`).
- **Authoritative Context, Composition Breakdown & Cross-Platform Safety**: Uses server-billed `totalInput` (`fresh + cached`) when non-zero (matching Antigravity's UI indicator and working ceilings alongside rolling median compaction ceiling fallback), decodes `tag 9 → tag 10 → tag 3` **Context Composition** (`System Prompt`, `Tools`, `Skills`, `Subagents`, `Plugins`, `MCP`, `Chat Messages`), adds coalescing `pendingRefresh`, incremental `steps` activity with `Set` merging and `MAX(idx)` rebuild guard, `cacheSchemaVersion: 2`, `gen_metadata` timing scalars (`effTps`, `p50TtftMs`), Gemini 4 pricing tiers, Anthropic-only 5-min TTL timers, optional mtime-cached `.git` commits-behind drift pill, and cross-platform async deletion (`win32` Recycle Bin, `darwin` Trash, `linux` `gio trash`/`trash-put`, safely disabled in Tier 3).
- **Independent Live Quota (`lsClient.js`)**: Standalone loopback-only (`127.0.0.1`) ConnectRPC client for `RetrieveUserQuotaSummary` (supporting Antigravity 2.0 `response.groups[].buckets[]`, `argon-*`/`carbon-*`/`3p-*`/`gemini-*`, and custom `bucketId`s via shared `selectQuotaBuckets()`), `GetAllCascadeTrajectories` (`trajectorySummaries` map + array), and `ListBackgroundTasks`, with `EPROTO` scheme fallback (`https`/`http`), PID TCP port lookup fallback, `disabled: true` / `1970-01-01` sentinel filtering, cached endpoint discovery, and stale-labeled `quota_cache.json` fallback + file watching.

#### 🎨 Modular Sidecar-First UI/UX Overhaul & Global Token Analytics (`ui/markup.js`, `ui/client.js`, `dashboardHtml.js`)
- **Sidecar-First & Light-Theme Polished Design**: Modularized the dashboard into `ui/markup.js` + `ui/client.js`, added `[data-theme="light"]` accessible color remapping and polished `<select>` controls (`appearance: none` + theme-aware chevrons), Sidecar auto-follow active chat (`#sidecarFollowBtn`), always-visible `⚙` filter toggle (starting collapsed at `<= 420px` and expanded on wider panes) & narrow-pane collapsed accordions, consolidated Hero Context Gauge + **active-window Warm Cache (`HOT` / `IDLE` / `0% · Cold`)** + Lifetime Cache % + Last-Turn trend + Cost/Net Cache Savings (`USD`/`INR`/`EUR`/`GBP`/`JPY`) + **`5h` & Weekly Quota pill** + `effTps`/`p50 TTFT` (falling back to `Avg Out/turn` & `turns` when timing tags are absent), removed redundant hero `ACTIVE` and Sessions `All Health` clutter, and keyboard ergonomics (`/` search focus, `Esc` modal/filter/search reset, `Enter`/`Space` file activation).
- **Forensics, Context Hogs, Analytics & Batch Cleanup**: Added `Context Composition` pills, clickable *"Why Did My Cache Break?"* forensics + Survival streaks + per-model Cost/TTL Lineages, Top 8 Context Hogs (with `detailsStripped` lazy hydration), Timeline series toggles with `50%`/`75%` horizontal guides and **bottom-22% scaled `Output`**, expanded **`Since Compact / Last 25 / 50 / 100 / 250 / All Turns`** range selector, model-switch markers, local-timezone **Global Token Usage Graph** (`Analytics` tab with responsive dynamic-`viewBox` SVG without stretching, direct bar totals, `#analyticsChartReadout` Peak/hover summary, `#analyticsDailyList` clickable daily cards, crisp HTML axis labels, prorated period cost, `Today` / `7D` / `30D` / `All Time`, `>90d` heatmap, day drill-down, and rankings), collapsible nested subagent drawers, OS-agnostic Trash/Recycle Bin wording (`antigravity.deleteToRecycleBin`), and visible-scoped sequential `Batch Clean` (`Select Ghosts`).
- **Status Bar Parity (`extension.js`)**: Aligned VS Code bottom status bar context (`s.currentContext`), warm cache %, and compact live quota (`Q:XX%`), keeping `0% cache` crisp when idle/cold, polishing the hover tooltip (`Source [workspace]`, flat `─` window meter glyph, concise `Quota` & `Cache Read` lines, and a 4-link `Dashboard • Refresh • Menu • Sponsor` footer), and guarding `Antigravity: Show Logs` on clean startups.

#### 🧩 Antigravity 2.0 Sidecar App Plugin & CLI Polish (`sidecars/antigravity-telemetry/`, `bin/cli.js`, `scripts/build-plugins.js`)
- **Antigravity 2.0 Dual Sidecar App Plugin**: Added `sidecar_sdk` `SidecarApp` sidecar (`main.mjs` + validated `sidecar.json` exposing both `SIDECAR_UI_ENTRYPOINT_AUX_PANE` and `SIDECAR_UI_ENTRYPOINT_SIDEBAR` with always-visible `⚙` filter toggle), dual transport adapter (`vscode` / `window.sidecar`), tightened nonce CSP, `ANTIGRAVITY_EXECUTABLE_DATA_DIR` walk-up (`setCustomAntigravityRoot()`), persistent `activeDataSource` (`sidecar-prefs.json`), `?selectedId=` lazy hydration, UUID-validated & Windows-space-safe `agentapi get-conversation-metadata` workspace/title backfill, POSIX `file://` path preservation, immediate delete snapshots + action status banner, and `MutationObserver` light/dark theme sync.
- **Clean Single-Surface Plugins, Self-Updater & Release Checksums**: Added `updateChecker.js` (zero-dependency 24h-cached GitHub Releases check + SHA-256 verified `agyt update` / `--check` / `--dry-run` for single-surface plugin ZIPs, `agy plugin install` delegation for dual-surface installs, manual `git pull --ff-only` hint for git clones, and Sidecar-only `#updatePill` + `Check Updates` button; `agyt statusline` and VS Code `.vsix` remain strictly offline), `scripts/build-plugins.js` (`antigravity-telemetry-app` and `antigravity-telemetry-cli` bundles, zipped with `SHA256SUMS.txt` in GitHub Releases), `SessionStart` Antigravity 2.0 hook guard, `agyt --doctor`, updated `agyt --help` (`setup`, `uninstall`, `--doctor`, `update`), `selectQuotaBuckets` pool matching, Remote-SSH server cache paths, `(0 tok)` omission + `analyzedImages` fix, and open-right CLI card borders.

---

## [1.2.2] - 2026-11-29

### 💻 Antigravity CLI Plugin (`agy`), Quota Tracking & Instant Cache

> **Multi-surface release** introducing the standalone zero-dependency 3-in-1 CLI toolkit & `agy` plugin, model quota & reset timers, per-subagent context headroom badges, instant tab switching with budgeted Remote SSH timelines, and automated VS Code Marketplace publishing.

#### ⚡ 3-in-1 Antigravity CLI Toolkit & 1-Command Plugin (`agy`)
- **1-Command Plugin Install**: Run `agy plugin install https://github.com/harshmann10/Antigravity-Telemetry` to auto-configure the ambient statusline and `agyt` / `agy-telemetry` commands on first session start (and automatically update paths on plugin upgrades).
- **Mode 1: Ambient Statusline (`agyt statusline`)**: Powerline-style footer for `agy`:
  `▰▰▰▱▱▱ 28.4% (72.8k/256k · 183.2k free)  ⚡ 92% cached  📈 +2.5k  🗜️ 1 (-95k)  🤖 2 active  ⏳ Quota: 74% (42m)`
  - Runs in `< 30 ms` with zero SQLite blocking on the hot path, backed by a standalone CLI cache (`~/.gemini/antigravity-cli/telemetry-cache.json`) and silent background refresh—working **100% independently without VS Code installed**.
  - Supports `"stack_with_default": true` (omits duplicate model name by default; pass `--model` to show it), displays remaining headroom, active child subagents, `⚠️` compaction alerts (`>= 85%`), and `exit 0` fail-safe protection.
  - Calibrates raw `1M` CLI windows to Antigravity's actual compaction ceiling (`256k` for Gemini 3.x, `512k` for Gemini 4) and honors `agy` v1.5.15+ `AGY_CLI_AUTO_COMPACT_OVERRIDE` (`700000`, `800K`, `0.5M`, `80%`).
- **Mode 2: Diagnostic Box Report (`!agyt` inside `agy`, or `agyt` / `agy-telemetry report`)**: Full Unicode box-card snapshot displaying Context Health, headroom tokens, compaction savings, operational footprint, cache acceleration, and subagent tree.
- **Mode 3: Live Split-Pane Monitor (`agyt -w`, `--watch`)**: Flicker-free, in-place auto-refreshing terminal dashboard with live trajectory sparklines and active CLI/IDE sessions for tmux, WezTerm, and Windows Terminal.

#### ⏳ Model Quota, Subagent Headroom & Status Bar Polish
- **Zero-Network Quota Bridge**: Captures quota allowance and reset countdowns from `agy` into a local 2-hour cache with accurate relative-duration drift tracking.
- **Dashboard & Tooltip Parity**: Displays `Quota: X% (resets in Ym)` in the Overview card (supporting both Gemini and 3rd-party `3p-5h` models), plus remaining headroom, Quota summary, and 1-click **Dashboard** / **Refresh** links in the status bar tooltip.
- **Per-Subagent Context Headroom Badges**: Real-time context utilization pills (`[ 42.1k / 256k · 16.4% ]`) on every subagent row in both the CLI report and the Webview Subagents Drawer.

#### 🚀 Instant Tab Switching, Cache Stability & Smart Scoping
- **Instant Tab Switching & Budgeted Timelines**: Eliminated full SQLite cold rescans on tab switches and data-source changes, preserved incremental caches across SQLite WAL checkpoints, fixed dropped/missing timeline loads on filter switches (without yanking away from the Sessions List tab), and added budgeted timeline preloading (`300 KB` local / `128 KB` Remote SSH) for instant graphs without bloating SSH traffic.
- **Idle Recency Parity**: When both host editor and CLI sessions are idle, the status bar footer surfaces whichever session was active most recently instead of letting weeks-old editor chats mask fresh CLI work (`runningHost > runningCli` still takes top priority).
- **Smart CLI Scoping & Settings Auto-Migration**: Selecting `CLI` in the dashboard automatically switches workspace filtering to `All Workspaces` with non-empty fallbacks, and legacy `"extension"` / `"both"` settings auto-migrate to `"auto"` / `"all"` on startup.

#### 💖 Community Support & Release Automation
- **Sponsor Touchpoints**: Added an interactive **Sponsor** pill in the dashboard header and a **Sponsor** link in the status bar hover card.
- **Automated Marketplace Publishing**: Added tokenless OIDC publishing to the VS Code Marketplace and non-interactive Open VSX publishing in GitHub Actions.

---

## [1.2.1] - 2026-11-06

### ⚡ Antigravity v2.6.0+ Storage Unification & Micro-Performance

> **Maintenance & performance release** unifying storage for Antigravity IDE v2.6.0+, introducing zero-reflow timeline scrubbing, unified origin badges, and modern tool modification tracking.

#### 🔄 Antigravity v2.6.0+ Unified Storage Architecture
- **Unified IDE & Extension Storage**: Antigravity IDE now reads directly from `~/.gemini/antigravity` (`conversation_summaries.db`), eliminating stale reads from frozen legacy folders.
- **De-Duplicated Multi-Root Discovery**: Cleanly scans sessions across editor and CLI environments without duplicate reads.
- **Legacy Directory Decoupling**: Completely isolated historical `antigravity-ide` backup data from deletion and storage routines.

#### 🚀 Micro-Performance & UI Thread Fluidity
- **Zero-Reflow Chart Scrubbing**: Switched from synchronous layout queries to native `e.offsetX`, eliminating browser thrashing during crosshair scrubbing.
- **O(log N) Binary Search Turn Resolution**: Reduced timeline point lookups from linear iteration down to $\le 9$ operations per frame.
- **Render Coalescing & Input Debounce**: Added turn-point memoization, `requestAnimationFrame` resize coalescing, and 80ms filter input debouncing.

#### 🎛️ UI/UX Refinements & Legacy Cleanup
- **Unified Origin Badges**: Replaced separate `IDE` and `Ext` pills with a single cyan `[IDE]` badge alongside emerald `[CLI]`.
- **Streamlined Data Source Routing**: Consolidated status bar and dashboard selectors to `Auto`, `IDE`, `CLI`, and `All Sources` (with silent compatibility for `extension`).
- **Tooltip Bottom Clipping Fix**: Dynamically clamped tooltip positioning so model output and prompt tokens are never cut off.
- **Modern Tool & Modification Tracking**: Extended file tracking for modern tools (`read_file`, `edit_file`, `write_file`) while fully preserving Antigravity 1.0 tool names for older chats.
- **Interactive Drawer Files**: Touched files in the drawer now open directly in the editor with a single click.

---

## [1.2.0] - 2026-10-22

### 🩺 Context Health Diagnostics, Codebase Activity & Multi-Root CLI Support

> **Major milestone release** introducing deep Context Health Diagnostics, tool execution footprints, real-time files touched drawer search, multi-root Antigravity CLI detection, and granular subagent controls.

#### 🩺 Context Health Diagnostics & Segmented Allocation
- **Hero Capacity & Headroom Bar**: Real-time display showing used context percentage, absolute tokens consumed, and remaining token headroom before reaching the 256k working ceiling.
- **Tri-State Status Badge**: Dynamic health indicator shifting automatically between `Healthy` (< 60%), `Moderate Load` (60–85%), and `Compaction Alert` (> 85%).
- **Segmented Context Allocation Meter**: Visual multi-color bar detailing context distribution across Prompts (Blue), Assistant Responses (Purple), Codebase Files (Cyan), Executed Commands (Emerald), Analyzed Images (Amber), and Free Headroom (Dark Zinc).
- **Consolidated Footprint Cards**: Replaced redundant metrics with 4 high-density footprint cards tracking Assistant Output, Codebase Files in memory, Commands executed, and Images analyzed.

#### 📁 Files Touched Drawer & Instant Search
- **Instant Client-Side Filtering**: Interactive search input inside the Files Touched drawer filtering inspected and modified files in real time.
- **Color-Coded File Extension Badges**: Visual pill badges for `.js`, `.ts`, `.py`, `.json`, `.md`, `.css`, and other common project extensions.
- **Background Tick State Preservation**: Filter queries and drawer contents are preserved in memory across 10-second background polling ticks without flickering or resetting.

#### ⚡ Cache Acceleration & Trajectory Dynamics
- **Effective Latency Multiplier**: Computes real-world speedup (`~X.Xx faster`) powered by Antigravity's prompt caching architecture.
- **Net Trajectory Growth Indicator**: Dynamically highlights token delta relative to session minimum (`+X.Xk tok net`).
- **Last Turn Execution Summary**: Instant visibility into the latest turn index, fresh prompt delta, generated tokens, and compaction state.

#### 💻 Antigravity CLI Discovery & Multi-Root Parity
- **Native CLI Storage Discovery**: Automatically detects and reads active sessions, transcripts, and SQLite stores from `~/.gemini/antigravity-cli`.
- **Intelligent 4-Tier Session Priority**: Implemented anti-hijacking hierarchy (`runningHost > runningCli > idleHost > idleCli`) guaranteeing background terminal jobs never displace active VS Code / IDE focus mid-session.
- **Dropdown `<optgroup>` Segmentation**: Session selector dynamically categorizes entries into `Editor Sessions` and `CLI Terminal Runs` when multiple sources exist.
- **Seamless All Workspaces Parity**: Switching to "All Workspaces" now aggregates both host and CLI runs across all projects without premature backend pruning.
- **Permanent Origin Badges**: Visual `CLI`, `IDE`, and `Ext` badges remain permanently visible across the UI, even when viewing filtered or single-source views.
- **Flexible Data Source Routing**: Choose between `auto`, `cli`, `ide`, `extension`, or merged `all` mode.

#### 🤖 Nested Subagent Collapse Controls
- **Node-Level Collapse/Expand**: Individual chevron controls on subagents that spawn child workers, preventing UI clutter in deep delegation workflows.
- **Orphan Subagent Fix**: Multi-tiered catalog fallback ensures nested subagents correctly resolve their parent relationships across all views.

---

## [1.1.1] - 2026-10-15

### ⚡ Remote SSH Bandwidth Optimization & Local Storage Architecture

> **Critical patch release** resolving excessive network bandwidth consumption over VS Code Remote - SSH, WSL, and Dev Containers.

#### 🌐 Remote SSH Bandwidth & Traffic Fix
- **Isolated Local Disk Cache**: Migrated the persistent telemetry cache from `context.globalState` (which transmitted multi-megabyte payloads across the Remote SSH RPC tunnel) to isolated extension local file storage (`context.globalStorageUri`). Cache persistence now generates **0 bytes** of network traffic across remote connections.
- **Automatic Legacy Cache Migration**: Existing installations automatically migrate and purge the bloated key from `globalState`, immediately freeing remote RPC bandwidth and cleaning internal state databases.
- **Selective Webview Timeline Delivery**: The Webview payload now strips heavy `contextTimeline` turn arrays from inactive conversations, delivering 1:1 turn details strictly for the currently selected session. Reduces Webview IPC data size from ~1.2 MB down to ~150 KB (**~88–95% payload reduction**).
- **On-Demand Timeline Loading & Webview Caching**: Switching conversations in the dashboard fetches the selected session's timeline on-demand and caches it in webview memory, avoiding redundant network roundtrips.
- **Configurable Persistent Cache**: Added `antigravity.enableCache` setting and QuickMenu toggle (`Persistent Startup Cache: Enabled / Disabled`) allowing users to disable disk caching completely with instant cleanup of cache files.
- **Webview Visibility Guard**: Telemetry updates are suppressed when the dashboard panel is hidden or minimized behind other editor tabs, resuming immediately when the tab is brought back into view.
- **State Signature Dirty-Checking**: Suppresses redundant status bar updates, webview broadcasts, and disk writes during the 10-second polling cycle when conversations have not changed on disk.

---

## [1.1.0] - 2026-10-12

### 🛸 Standalone Antigravity IDE & Multi-Root Support

> **Major milestone release** adding seamless native support for the standalone **Antigravity IDE**, sub-50ms instant startup caching, intelligent compaction qualification, and zero-flicker vector UI badges.

#### 🛸 Antigravity IDE & Multi-Root Discovery
- **Host-Aware Auto Routing**: Automatically detects whether you are in VS Code (`~/.gemini/antigravity`) or standalone Antigravity IDE (`~/.gemini/antigravity-ide`) with zero configuration.
- **Data Source Preference**: Choose `auto`, `ide`, `extension`, or merged `both` mode via settings or the status bar menu.
- **State Store Catalog Integration**: Decodes session summaries directly from Antigravity IDE's `state.vscdb` store with full title, step, and workspace parity.
- **Live Session Self-Description**: In-flight sessions are automatically identified directly from conversation databases, preventing false ghost-chat warnings.

#### 🚀 Instant Startup & Performance Architecture
- **Persistent Cache Across Reloads**: Window reloads drop from ~3,500 ms to **~30–50 ms** (~98% speedup) via serialized `globalState` caching.
- **Atomic In-DB Queries**: Halved process spawn overhead on Windows by consolidating metadata checks into atomic queries.
- **Zero-Flicker Vector UI**: Replaced raw OS emojis with crisp SVG badges, and memoized chart rendering so tooltips never jump during polling.

#### 📈 Smarter Timeline & Compaction Tracking
- **Transient Planner V-Dip Filtering**: Intermediate agent tool-pruning notches are filtered out, ensuring only genuine context-ceiling compactions trigger alerts.
- **Forced Un-Cached Manual Refresh**: Clicking the header Refresh button now passes `force: true` to bypass all caches and re-query SQLite immediately.

#### 🗑️ Multi-Root Storage Hygiene
- **Root-Aware Cleanup**: Enhanced safe deletion to wipe all 7 storage layers across either installation with Windows Recycle Bin protection by default.
- **Open VSX Availability**: Published officially on the [Open VSX Registry](https://open-vsx.org/extension/HarshMann/antigravity-telemetry) for Antigravity IDE, VSCodium, and Coder users.


---

## [1.0.2] - 2026-10-08

### 🔄 Manual Refresh & Subagent Intelligence

#### ⚡ On-Demand Manual Refresh
- **Manual Refresh Button in Visual Dashboard**: Added a dedicated `Refresh` button in the top header with tactile press feedback (`active:scale-95`).
- **Live Sync & Animation State**: Triggers immediate telemetry re-read with animated SVG rotation, disabled spam-prevention state, and temporary emerald `Updated` confirmation before resetting.
- **Responsive Layout**: Automatically collapses to a compact icon-only button on narrow split-editor views to preserve header readability.

#### 🤖 Subagent Role Decoding & Hierarchy
- **Resolved "Untitled Conversation"**: Decoded task records from background worker telemetry across both catalog paths to extract genuine subagent roles (e.g., `Icon Designer`, `Research Assistant`), eliminating generic "Untitled Conversation" labels.
- **Collapsible Subagents Section**: Added an interactive toggle (`▼ Collapse` / `▶ Expand`) to the subagent breakdown card in the Chat Telemetry detail view with clean animations and scrollable overflow container.
- **Non-JSON Catalog Parity**: Extended delimiter parsing fallback to support full subagent hierarchy extraction.

#### 🎨 Branding & Visual Polish
- **Official Extension Icon in Webview Panel**: Integrated high-resolution `media/icon.png` into the Webview panel tab icon and dashboard header brand badge.

---

## [1.0.1] - 2026-10-04

### 🚀 Visual Studio Code Marketplace Release & Timeline Enhancements

#### 🎨 Extension Branding & Marketplace Assets
- **Official Extension Icon**: Added high-resolution custom icon (`media/icon.png`) and banner dashboard preview.
- **MIT License**: Formally included MIT license declaration and file for open distribution.
- **Direct Marketplace Installation**: Published officially under `HarshMann.antigravity-telemetry` on the Visual Studio Code Marketplace.

#### 📈 Proportional Chart Scaling & 1:1 Resolution
- **Proportional X-Axis Timeline**: Scaled the SVG context timeline strictly by actual turn progress (`pt.turn`), eliminating artificial horizontal width distortion where early compactions appeared 3× wider than subsequent compactions.
- **1:1 Turn Fidelity**: Removed artificial decimation stride so every turn is preserved 1:1 (~70 KB per chat), improving tooltip hover precision.

#### 🧹 Maintenance & Cleanup
- Removed legacy local directory junction scripts in favor of direct Marketplace and VSIX installation.
- Updated documentation with official Marketplace badges and CLI commands.

---

## [1.0.0] - 2026-09-27

### 🎉 Initial Public Release

Antigravity Telemetry brings real-time context window intelligence, prompt cache analytics, and subagent observability to Google Antigravity.

#### 📊 Live Status Bar & Token Intelligence
- **Context Window Usage**: Real-time context fill rate and token count in the VS Code status bar.
- **Prompt Cache Efficiency**: Instant breakdown of cached read tokens vs fresh write tokens with cache hit percentage.
- **Model-Aware Context Ceilings**: Automatically detects true model context ceilings (e.g., 256k) and tracks exact compaction events when context drops.
- **Two-Level QuickPick Menu**: Click the status bar item to view quick turn details, jump to the dashboard, browse past sessions, or configure settings.

#### 📈 Interactive Visual Dashboard
- **Dual-Layer SVG Timeline**: Interactive chart plotting context window fill against cached tokens across every conversation turn.
- **Compaction Event Markers**: Visual indicators on the chart highlighting exactly where Antigravity compacted context.
- **Session Intelligence Cards**: Instant turn metrics showing last turn context, per-turn averages, cache hit reliability, and session peaks.
- **Single-Scroll Responsive Layout**: Pinned header and search bar with fluid vertical scrolling designed for split editors and compact screens.

#### 🗂️ Workspace Scoping & Session Browsing
- **Project-Aware Filtering**: Scopes conversations and status bar telemetry to your currently open workspace so multiple projects never cross paths.
- **Workspace Switcher**: Easily switch between your current project or view all sessions across all workspaces in one click.
- **Instant Search**: Filter conversation history by title or conversation UUID in real-time.

#### 🤖 Subagent Hierarchy & Visibility
- **Nested Subagent Drawers**: Background subagents are neatly grouped under their parent human chat with token and storage rollups.
- **Subagent View Chips**: One-click toggles (`All`, `Chats`, `Subagents`) to quickly isolate human discussions from autonomous agent tasks.
- **Detailed Subagent Telemetry**: Breadcrumb navigation linking subagents back to their parent sessions with truncated task descriptions.

#### 🗑️ Safe Storage Management
- **Disk Usage Transparency**: Inspect exact disk space used by conversation databases, brain transcripts, media, and artifacts.
- **Safe Conversation Deletion**: Delete unwanted sessions with a detailed confirmation modal.
- **Recycle Bin Protection**: Deleted files are moved to the Windows Recycle Bin by default, ensuring deletions are completely recoverable.

#### ⚡ Performance & Privacy
- **Zero Runtime Dependencies**: Built entirely with native Node.js and VS Code APIs for maximum speed and security.
- **100% Offline & Private**: All telemetry is read directly from your local Antigravity installation. No data ever leaves your computer.
- **Ultra-Fast In-Memory Cache**: Incremental reads and smart caching deliver instant UI updates (<30ms warm refresh).
