# Antigravity Telemetry — Next Release Plan (v1.3.0+)

> **Status**: v1.3.0 Engine (§§1–7) `[DONE]` · UI Makeover & Sidecar 2.0 Core (§§A–C) `[DONE]` · Sidecar-Adaptive UX Pass, Update Checker, Checksums & v1.3.0 Release Prep (§8) `[DONE]`

---

## 1. Non-Blocking Async SQLite Engine (Instant UI During Scans)

### Problem
* Currently, `telemetryReader.js` uses synchronous `execSync` / `execFileSync` for all `sqlite3` subprocess calls (`getConversationSummaries`, `queryNewRows`, `extractSessionActivity`, `analyzeConversation`, `extractInDbMetadata`).
* Because the VS Code Extension Host runs on a single Node.js event loop, any cold-start scan or incremental parse of a large streaming turn blocks the thread until `sqlite3` finishes.
* **User-visible symptom**: Clicking the status bar item (`antigravity.showMenu`) or triggering QuickPick commands while a scan is in flight feels sluggish because the command sits in the Extension Host queue behind `execSync`—even though `showMenu()` itself takes `< 2 ms` in memory.

### Proposed Solution
1. **3-Tier Non-Blocking Data Engine (`telemetryReader.js`)**:
   * Introduce a clean DB/query abstraction so the data layer only needs one refactor:
     1. **Tier 1 (`node:sqlite` `DatabaseSync`)**: Primary zero-subprocess driver loaded via `process.getBuiltinModule?.('node:sqlite')` (with `try { require('node:sqlite') }` fallback so older Electron hosts drop silently to Tier 2), with 100-byte lock-free WAL readiness check (`isSqliteDbReadyForRead`), `PRAGMA query_only = ON;` + `PRAGMA busy_timeout = 1000;`, zero-copy `Buffer.from(...)` for BLOBs, immediate `db.close()`, `ExperimentalWarning` suppression, `setImmediate` yields between DBs, and automatic fallback to Tier 2 if `readOnly: true` hits `SQLITE_CANTOPEN` / `SQLITE_READONLY` on an uninitialized WAL.
     2. **Tier 2 (Async `sqlite3` CLI `execFile`, 4–6 bounded pool)**: Automatic fallback when `node:sqlite` is absent (older VS Code Electron hosts), when `antigravity.sqlitePath` is explicitly configured, or if Tier 1 fails—always preserving `windowsHide: true`.
     3. **Tier 3 (Zero-Binary `transcript.jsonl` + ConnectRPC)**: Automatic fallback when neither `node:sqlite` nor `sqlite3` exists, using incremental byte-offset tail reads (`stat.size - lastLineOffset`) and skipping `"type":"GENERIC"` lines before `JSON.parse()`.
   * **Async `deleteConversation()` (`telemetryReader.js`, `extension.js`, `scripts/self-check.js`)**: Make `deleteConversation()` `async` and route `conversation_summaries` row deletion through Tier 1 (`node:sqlite` writable open for `DELETE`) and Tier 2 (async `sqlite3`). Update **both** callers in `extension.js` (`lines 756 and 837`) and `scripts/self-check.js` to `await deleteConversation(...)` so `reportDeleteResult(res)` never receives a raw `Promise`. In Tier 3, disable/refuse deletion with an explicit notice so files are never deleted without purging the catalog row (`AGENTS.md` §2G).
   * **Noise-Free WAL Cache Signatures, `cacheSchemaVersion` & Time-Budgeted Cold Scans**: Key caches on `.db` + `.db-wal` `(mtime + size)` while ignoring `-shm` and 0-byte `-wal` files; stamp `cacheSchemaVersion: 2` in `dumpAnalysisCache()` and simply discard/rescan old v1 caches (`if (cached?.cacheSchemaVersion !== 2) return;`) without keeping legacy migration bloat (keeping `bin/cli.js`'s `loadFastTelemetryCache()` tolerant of mismatched cache versions during staggered upgrades); apply a per-tick `budgetMs` deadline on cold starts so the UI renders immediately while older chats finish in subsequent ticks. Also extract lightweight `gen_metadata` timing scalars (`ttftMs`, `streamMs` via `Tag 1→11/12`, `retryCount` via `Tag 1→14`, session weighted `avgTps`, and median `p50TtftMs`, or `null` in Tier 3) during this `v2` pass so Post-v1.3.0 §A needs no second cache version bump (no v1.3.0 UI changes).
2. **Async Re-Entrancy, Coalescing & Clean `engineTier` Refactor (`extension.js`, `bin/cli.js`)**:
   * Replace `if (isRefreshing) return;` in `extension.js` with a coalescing `pendingRefresh` slot (merging `{ forceScan, forcePost }` and re-running in `finally`) so manual **Refresh**, `setDataSource`, or post-delete scans are never silently dropped.
   * Replace legacy `sqliteAvailable === false` cleanly with `engineTier` (`'node-sqlite' | 'sqlite3-cli' | 'jsonl-fallback' | 'none'`) across `telemetryReader.js`, `extension.js`, and `scripts/self-check.js` in one coordinated refactor (no redundant `sqliteAvailable` shim needed since all three ship together).
   * In `bin/cli.js` (`runWatch`), replace `setInterval(refresh, ...)` with recursive `setTimeout` after `await refresh()` so slow scans cannot overlap.
3. **Non-Blocking Incremental `steps` Activity (With Rebuild Guard & Set Merge)**:
   * Add incremental `steps` tracking (`WHERE idx > lastStepIdx`) by **unioning/merging** newly found `filesRead`/`filesModified` sets and accumulating counts into `prior.activity` (never overwriting prior files!).
   * Fall back to a **full `steps` scan** if `MAX(idx) < prior.lastStepIdx` (rewind/truncation) or if `filesRead`/`filesModified` are missing on an older cached entry.
4. **CLI Contract Preservation & Test Suite Alignment** *(new CLI features offloaded to [CLI_PLAN.md](file:///g:/web%20dev/antigravity-telemetry/CLI_PLAN.md) Phase 8)*:
   * Update `bin/cli.js` (`report`, `--watch`, `--refresh-cache`) and `scripts/self-check.js` to `await` the async `telemetryReader` APIs (`statusline` stays **0-SQLite synchronous `< 15ms`** via `loadFastTelemetryCache()`, decoupled from `telemetryReader.js` refactors).
   * **Refactor-Once Contracts (so future CLI work needs zero core rewrites):**
     - Keep `telemetryReader.js` and `lsClient.js` **100% `vscode`-free** (pure Node.js returning structured JSON, no HTML or ANSI formatting inside the data engine).
     - Normalize `lsClient.js` quota output to the same bucket schema as `agy` (`gemini-5h`, `gemini-weekly`, `3p-5h`, `3p-weekly` with `remaining_fraction`, `reset_time`, `reset_in_seconds`, `disabled`).
     - Keep `telemetry-cache.json` fast-path fields (`contextLimit`, `contextTimeline`, `subagents`, `calls`, `totalCached`, `totalInput`) stable and additive (`avgTps`, `p50TtftMs`, `dailyBuckets`, `warmCacheRate`, `modelLineages`) so future CLI updates plug straight in without re-refactoring the engine.

---

## 2. `showMenu()` Micro-Cleanup (`extension.js`)

### Problem
* `showMenu()` ([extension.js](file:///g:/web%20dev/antigravity-telemetry/extension.js)) currently invokes `getConfig()` 5 times and `getVisibleConversations()` twice during a single menu build.

### Proposed Solution
* Cache `const cfg = getConfig()` and `const visible = getVisibleConversations(cfg.workspaceFilter)` once at the top of `showMenu()`, passing `visible` / `selectActiveConversation(visible)` cleanly.

---

## 3. Independent Live Quota & `quota_cache.json` Fallback (`extension.js`, `telemetryReader.js`)

### Problem
* Currently, the Extension Dashboard & Status Bar only read quota from `~/.gemini/antigravity-cli/quota_cache.json`—which is written passively by `bin/cli.js` (`agyt statusline`) and discarded after 2 hours (`7200000 ms`).
* Anyone using the VS Code / Antigravity IDE extension without actively running `agy` CLI sessions sees **no quota at all** once the CLI file ages past 2 hours (and CLI vs. Extension should work independently).
* Meanwhile, `setupWatchers()` in `extension.js` does not watch `~/.gemini/antigravity-cli` for `quota_cache.json` updates when CLI *is* used.

### Proposed Solution
1. **Standalone `lsClient.js` & Loopback-Scoped TLS (`telemetryReader.js`, `extension.js`, `AGENTS.md`)**:
   * Build `lsClient.js` now in v1.3.0 (so Antigravity 2.0 in Section B.3 reuses the exact same module by adding `GetAllCascadeTrajectories` / `ListBackgroundTasks`):
     1. Discover running local `language_server` on `127.0.0.1` (`ANTIGRAVITY_LS_ADDRESS` + `ANTIGRAVITY_CSRF_TOKEN` if present → `~/.gemini/<product>/daemon/hub_*.json` fast path → process/port scan fallback) and **cache `(port, protocol, csrfToken, pid)` in memory**, re-discovering only on `ECONNREFUSED`, timeout, or `401`/`403` so 10s polling never spawns process lookups.
     2. Scope any self-signed HTTPS trust (`rejectUnauthorized: false`) strictly to the `127.0.0.1` / `localhost` `https.Agent`—never global `NODE_TLS_REJECT_UNAUTHORIZED=0`.
     3. Update `AGENTS.md` §1.2 **and** `UI UX.md` §1 (`"Zero-network"`) during implementation to explicitly permit loopback-only (`127.0.0.1`) local `language_server` RPCs while keeping outbound internet banned.
   * Call `RetrieveUserQuotaSummary` directly so the Dashboard works with **zero dependency on `agy` CLI**, skip `disabled: true` quota buckets and `1970-01-01T00:00:00.000Z` sentinel `reset_time`s (verified in `agy 1.5.20` payloads so an exhausted weekly pool isn't masked by a `disabled: true` 5h bucket at `100%`), and keep `agy` CLI (`bin/cli.js`) independent via its own `stdin` payload and `quota_cache.json`.
2. **Graceful Fallback & Watcher**:
   * Retain `quota_cache.json` strictly as a secondary offline fallback (showing a `stale` age badge instead of silently hiding `#quotaBadge` when `> 2h` old), and add a debounced `fs.watch` on `~/.gemini/antigravity-cli` for `quota_cache.json`.

---

## 4. ~120 ms Loading Spinner Debounce (`dashboardHtml.js`)

### Problem
* For very old chats beyond the `300 KB` / `128 KB` timeline budget, `syncSelectedConversation` sets `isLoadingTimeline = true` and `renderChart([])` reveals `#chartLoadingOverlay` immediately at `0 ms`—causing a brief visual flash even when `getTimeline` resolves from extension RAM in ~15 ms locally.

### Proposed Solution
* Delay revealing `#chartLoadingOverlay` by ~120 ms inside `syncSelectedConversation` (cancelling the timer if `timelineData` arrives sooner), while keeping `renderChart([])` synchronous when `isLoadingTimeline === true` so existing DOM tests remain intact.

---

## 5. Remote-SSH Server Cache Paths in CLI (`bin/cli.js`)

### Problem
* `readRawTelemetryCache()` currently checks `~/.gemini/antigravity-cli/telemetry-cache.json` and desktop editor `globalStorage` paths (`Code`, `Antigravity`, `Cursor`, `Windsurf`, `VSCodium`), missing VS Code / Antigravity Remote-SSH server paths on Linux hosts.

### Proposed Solution
* Add `~/.vscode-server/data/User/globalStorage/harshmann.antigravity-telemetry/telemetry-cache.json` and `~/.antigravity-server/data/User/globalStorage/harshmann.antigravity-telemetry/telemetry-cache.json` to `readRawTelemetryCache()`.

---

## 6. Omit Placeholder `(0 tok)` & Fix `analyzedImages` in CLI Report (`bin/cli.js`)

### Problem
* `extractSessionActivity()` in `telemetryReader.js` extracts activity counts (`assistantResponses`, `executedCommands`, `filesReadCount`, `analyzedImages`) without per-category token breakdowns (since `gen_metadata` only records total turn tokens).
* In `formatReport()` ([bin/cli.js](file:///g:/web%20dev/antigravity-telemetry/bin/cli.js#L751-L759)), `filesReadTokens`, `commandsTokens`, and `imagesTokens` do not exist on `activity` and always fall back to `|| 0`, printing misleading labels like `Files in Memory: 30 (0 tok)` and `Commands Executed: 274 (0 tok)`.
* Additionally, `bin/cli.js` reads `act.imagesAnalyzed` instead of `act.analyzedImages` (the actual field returned by `telemetryReader.js`), causing analyzed image counts to stay `0` in CLI reports.

### Proposed Solution
1. **Conditional Token Suffix**: Only append `(<tok> tok)` when a real positive token count is available (`tok > 0 ? ' (' + formatTok(tok) + ' tok)' : ''`), so **Files in Memory**, **Commands Executed**, and **Images Analyzed** display clean counts (`📂 Files in Memory: 30`) while **Assistant Replies** continues showing `(X tok)` via `active.totalOutput`.
2. **Fix Property Name**: Read `act.analyzedImages ?? act.imagesAnalyzed ?? 0` in `formatReport()` (and update any matching CLI self-check fixtures in `scripts/self-check.js`).

---

## 7. Fix CLI Diagnostic Card Right-Border Alignment (`bin/cli.js`)

### Problem
* In `formatReport()` ([bin/cli.js](file:///g:/web%20dev/antigravity-telemetry/bin/cli.js#L714-L795)), the right border of the Unicode box card renders unevenly:
  1. `borderTop()` and `borderMid()` compute remaining dashes using `boxWidth - 3` instead of `boxWidth - 2`, making `┌─┐` and `├─┤` 1 column shorter than `└─┘` (`borderBot()`) and `│ ... │` (`row()`).
  2. `padLine()` measures `stripAnsi(content).length` (UTF-16 code units) rather than terminal display columns—under-counting `⚡` (`.length === 1`, 2 cells), over-counting `🖼️` (`\uD83D\uDDBC\uFE0F`, `.length === 3`), and drifting on Windows Terminal / Consolas where color emojis (`💬`, `📂`, `💻`, `📈`, `🤖`) often render slightly wider than 2 monospace cells.

### Proposed Solution
1. **Recommended (Open-Right Card Style)**: Fix `borderTop()` / `borderMid()` width math to `boxWidth - 2` and drop the closing right-hand `│` / `┐` / `┤` / `┘` wall in favor of a left-rail + horizontal divider layout (`┌── Title ──────` and `│ content`), which stays visually clean across all terminals, fonts, and OSes regardless of emoji rendering.
2. **Alternative (Closed Box)**: Fix `boxWidth - 2`, add a zero-dependency `visualWidth(str)` helper in `bin/cli.js` (handling `\uFE0F` variation selectors, surrogate pairs, and wide glyphs), and replace variable-width color emojis inside boxed rows with consistent single-width Unicode/ASCII symbols (keeping color emojis in the borderless `statusline`).

---

## 8. Sidecar-Adaptive Presentation & v1.3.0 Release Prep *(Implemented)*

Following initial live testing inside the Antigravity 2.0 auxiliary sidebar (`AUX_PANE`), the core engine, 2.0 Sidecar server, and modular `ui/` refactor work, while these focused refinements remain to make the sidebar feel natively crisp:

1. **Sidecar-First Presentation & Auto-Follow (`ui/client.js`, `ui/markup.js`, `media/tailwind-input.css`)**:
   * **Auto-follow active chat**: Read `window.sidecar?.conversationId` (and query `conversationId` / `onConversationChange` if exposed, with an optional lock toggle) in `IS_SIDECAR` mode so the sidebar automatically tracks the active chat without manual dropdown hunting.
   * **Trim top bar weight & default collapse in `IS_SIDECAR` / `<= 420px`**: Move `Workspace`, `Source`, and `Currency` `<select>` controls behind a compact `⚙` toggle row in narrow panes, and default `Forensics`, `Top 8 Hogs`, and `Files` accordions to collapsed when `window.innerWidth <= 420` (or `IS_SIDECAR`) so Context Gauge + Economics + Trajectory fit calmly on one initial screen.
   * **Light-Theme Contrast, Chart Readability & Keyboard Polish**:
     - Add a `[data-theme="light"]` color remap in `media/tailwind-input.css` shifting pastel `.text-*-300` / `.text-*-400` badges and metrics to legible `-600` / `-700` contrast levels on `#ffffff` / `#f8fafc`.
     - Replace stretched `<text>` inside `#analyticsChartSvg` (`preserveAspectRatio="none"`) with crisp HTML start/end date labels (or dynamic width `viewBox`) matching `#timelineSvg`.
     - Add faint `50%` and `75%` horizontal dashed ceiling reference lines + muted token labels on `#timelineSvg`.
     - Add keyboard/modal ergonomics: `Escape` / backdrop click to close `#deleteModal` (or clear search), `/` to focus `#searchInput`, and `Enter`/`Space` activation on `.file-item-clickable` (`role="button"`).
   * **Runtime Metadata & Theme Polish**: Wire `agentapi get-conversation-metadata` title fallback, fix Sidecar `<a id="sponsorBtn">` external browser opening via host bridge, surface decoded `tag 9 → tag 10 → tag 3` Context Composition (`System Prompt`, `Tools`, `Skills`, `Subagents`, `Plugins`, `MCP`, `Chat Messages`) in Overview, add dynamic rolling-median observed compaction ceiling fallback (§B.3), and keep optional `.git` drift indicator (§A.5) & strictly opt-in GitHub release check button (§B.4) cleanly separated.
2. **Mock DOM Standardization & Cleanup (`scripts/self-check.js`, `ui/client.js`)**:
   * Standardize `makeDomMock()` (`classList.toggle`, `tagName`, `querySelector`) across `scripts/self-check.js` so `setHidden()` / `useOptGroup` compatibility guards in `ui/client.js` can be removed.
3. **Explicitly Deferred / Excluded From This Pass**:
   * **Keep numeric VS Code status bar wording**: Keep `${statusCachePct}% cache` (`0% cache` when cold) cleanly without adding `WARM`/`COLD` labels in the compact bottom bar.
   * **Release Tagging & Multi-Surface Bundling**: Version alignment (`1.3.0` in `package.json`, `plugin.json`, `sidecars/antigravity-telemetry/package.json`) and `.github/workflows/release.yml` plugin zip attachments stay in release-prep right before tagging `v1.3.0` (§C.4).
   * **Secondary `SIDECAR_UI_ENTRYPOINT_SIDEBAR` View**: Only `SIDECAR_UI_ENTRYPOINT_AUX_PANE` is documented in Antigravity 2.0's built-in skills (`agy plugin validate` does not reject unknown entrypoint enum names); treat full-sidebar entrypoint as experimental unless verified in live Antigravity 2.0 runtime.

---

# Later Implementation Roadmap (Post-v1.3.0 — UI Makeover & Antigravity 2.0 Port)

> **Scope & Design Decisions**:
> * Kept strictly separate from the v1.3.0 bugfix/async backlog above.
> * **Observability + Storage Hygiene First**: No `/compact`, Auto-Compact, or Undo Compact actions in the dashboard.
> * **MCP Tools Deferred**: Focus on the Dashboard UI Makeover and Antigravity 2.0 Sidecar first; evaluate MCP server / MCP App tool exposure afterward.
> * **Optimal 3-Tier Data Driver Priority**:
>   1. **Tier 1 — Built-in `node:sqlite` (`DatabaseSync`)**: Primary zero-subprocess driver on Node ≥ 22.5 (verified on `v24.22.1`: ~4.35× faster than sync `sqlite3`), wrapped with lock-free 100-byte SQLite/WAL readiness sniffing (`isSqliteDbReadyForRead`), `PRAGMA busy_timeout = 1000`, zero-copy `Buffer.from(...)` for BLOBs, immediate `db.close()`, and `setImmediate` yields between DBs.
>   2. **Tier 2 — Standalone `sqlite3` CLI (async `execFile`, 4–6 bounded pool)**: Automatic fallback when `node:sqlite` is unavailable (e.g., older Electron VS Code Extension Hosts), when `antigravity.sqlitePath` is explicitly set, or if Tier 1 errors—preserving 100% `.db` protobuf parity and catalog row deletion.
>   3. **Tier 3 — Zero-Binary Fallback (`transcript.jsonl` byte-offset tail + `language_server` ConnectRPC)**: Automatic fallback when neither `node:sqlite` nor `sqlite3` exists—keeping live context, cache forensics, hogs, and subagents working with zero user setup.

---

## A. Dashboard UI Makeover & Declutter Overhaul (`dashboardHtml.js`, `telemetryReader.js`, `UI UX.md`)

1. **Declutter & Signal-Over-Noise Refactor (Keep / Cut / Consolidate)**:
   * **Cut / Demote**: Remove redundant duplicate Context Health bar, guessed 5-segment activity percentages, and low-signal raw count cards (`Commands: N`, `Images: N`, `0.0 turns/prompt`, `Min context`, `Avg/turn`, `~1.0x speedup` gimmick). Demote `Files Touched` from a full primary card to a compact collapsible pill/drawer (`Files (N) ▾`).
   * **Consolidate**: Merge the duplicate Overview `Cache Read / Uncached / Output` KPI boxes + progress legend into one clean hero card (`Context Window`, **Cache %: Lifetime vs. Warm vs. Last-Turn (`↑/↓/-`)**, `Est. Cost / Net Cache Saved`, `Live Quota Pools`, and `Output / Speed`) plus a single composition bar. Move `All / Chats / Subagents` filter chips into the `Sessions` tab instead of the global top bar.
   * **Keep**: Dual-layer SVG Context Timeline, Subagents parent-child tree & headroom badges, Multi-root (`App / IDE` & `CLI`, grounded in actual disk roots rather than inventing a fake separate `2.0` root) scoping, and 7-layer Recycle Bin deletion.
   * **IPC Stripping & Internal Modularity (`AGENTS.md` §2B)**: Always ship compact scalars (`dailyBuckets`, `warmCacheRate`, `lifetimeCacheRate`, `estCost`, `netCacheSaved`, `liveStatus`) in `telemetryUpdate`; strip heavy new detail arrays (`contextHogs`, `cacheMissForensics`, `loadedSkills`) on inactive chats and lazy-load on `getTimeline` / `/api/conversation/:id` (extending `oldTimelines`/`oldActivities` preservation). Organize [dashboardHtml.js](file:///g:/web%20dev/antigravity-telemetry/dashboardHtml.js) into clean internal section builders or plain `fs.readFileSync` partials without adding a custom JS bundler.

2. **Separated Cache Intelligence & Cache Forensics**:
   * **Global Header & Analytics Split**: Separate **Recent / Active Chats** (e.g., last 24h–7d or active workspace sessions) from **All-Time / Archived ("Dead") Chats**, preventing stale historical chats from diluting live cache performance.
   * **Per-Chat Window Split (Lifetime vs. Warm vs. Live Last-Turn)**: Display **Session Lifetime Cache %** alongside **Warm / Recent Window Cache %** (steady-state turns excluding cold Turn #1 and post-compaction misses) and **Last-Turn Cache %** (fluctuating live on every turn with same-lineage `↑` / `↓` / `-` trend, or `warming` / `switch`).
   * **"Why Did My Cache Break?" Forensics & Survival Curve** *(inspired by `antigravity-context-intelligence`)*: Tag cache misses on turn hover with likely bust causes (`SKILL.md` loaded, tool/MCP set change, harness injection, rewind/compaction, model switch, or TTL expiry), show wasted re-prefill tokens, and add an empirical **Cache Survival** curve.
   * **Per-Model Lineages & Independent TTL Timers** *(inspired by `opencode-cache-hit` + `context-monitor`)*: Group multi-model / Orchestrator turns by model lineage (`switch`/`warming` labels instead of fake cross-model cache drops) and track independent cache TTL countdowns per active lineage (Claude 5-min TTL vs. Gemini implicit cache freshness).

3. **Context Hogs, Cost Economics & Subagent Analytics**:
   * **True Context Breakdown & Top 8 Context Hogs** *(inspired by `antigravity-context-intelligence` + `agy-cockpit`)*: Break down active context into real categories (Base/Summary vs. Active Turn Growth, Loaded Skills, Assistant, Thinking, Files, Terminal, Web, MCP) and list the top 8 heaviest payloads linked to their timeline turn.
   * **Estimated Cost & Cache Savings** *(inspired by `opencode-cache-hit` + `antigravity-context-intelligence`)*: Compute **Read Savings**, **Write Premium**, **Net Cache Value**, `>200K` context-tier pricing, and user pricing/currency overrides (`USD`, `INR`, `EUR`, etc.), plus vendor-tinted **model + cost + cache savings** on every subagent row.
   * **Throughput, Latency (`TTFT` / `TPS`) & Anomaly Filters** *(verified rules adapted from `antigravity-usage-monitor`)*: Compute directly from `gen_metadata` (`Tag 1→11` `ttftMs`, `Tag 1→12` `streamMs`, `Tag 1→14` `retryCount`, skipping `steps.metadata` `BigInt` timestamp joins). Surface weighted session **Throughput (`effTps`)** (`sum(out) / sum((ttft + stream)/1000)` gated to `totalMs >= 500`, `out >= 50`, `retryCount === 0`, non-compaction `step_type !== 23`) and **Median (`p50`) TTFT** cleanly, plus **tooltip-only `decodeTps`** gated to `streamMs >= 500 && (responseTokens >= 150 || thinkingTokens === 0)` (avoiding `100ms` hidden-thinking burst spikes) and returning `null` (`—`) in Tier 3. Add quick anomaly filter chips (*Compaction*, *Low Cache*, *Slow TTFT*).

4. **Host-Native Theme System & Narrow Side-Pane Responsiveness**:
   * **Unified CSS Theme Tokens**: Replace hardcoded dark-zinc palette classes with semantic CSS variables mapped to `--vscode-*` inside VS Code/IDE and Antigravity's `--background`, `--card`, `--foreground`, `--muted-foreground`, `--border`, `--primary`, and `--font-family` inside Antigravity 2.0.
   * **Live Light/Dark Sync** *(inspired by `antigravity-context-monitor`)*: Add a `MutationObserver` on `document.documentElement` (`style`) to compute host background luminance and toggle `data-theme="dark" | "light"` automatically.
   * **Container Query Layout (`@container pane`)**: Keep `tailwindcss@3.4.17` (no v4 upgrade needed); write standard CSS `container-type: inline-size; container-name: pane;` and `@container pane (max-width: 340px) { ... }` directly in `media/tailwind-input.css` to adapt KPI grids, header controls, and drawers cleanly down to narrow sidebars while preserving full multi-column layout in wide editor tabs.
   * **Glassmorphic Sticky Header & Live Status Indicators**: Keep workspace/session controls pinned cleanly with `animate-pulse` thinking dots (`•••`), permission/question wait badges (`!`, `?`), unread completion dots (`●`), and parent-card subagent status propagation *(inspired by `agy-cockpit` + `UI UX.md`)*.

5. **Timeline Upgrades, Compaction ROI & Export**:
   * **Interactive Timeline Upgrades** *(Implemented)*: Vertical dashed compaction drop-lines with **Compaction ROI**, series visibility toggles (`Ctx` / `Cache` / bottom-22% `Out`), turn-range scrubber (`Since Compact` / `Last 25` / `Last 50` / `Last 100` / `Last 250` / `All Turns`), and mid-conversation model-switch markers *(dead webview SVG/PNG buttons removed)*.
   * **Lightweight Git Drift Indicator** *(inspired by `agy-cockpit`)*: Optional mtime-guarded `.git/HEAD` + `.git/logs/HEAD` check showing `N commits behind HEAD` when an older chat's codebase view is stale.

6. **Global Token Usage Graph (All-Time & Time-Period Analytics)**:
   * **Global Analytics View**: Add a period-selectable view (**`Today`** | **`7D`** | **`30D`** | **`All Time`**) filterable by workspace and source (`Auto` / `All` / `App & IDE` / `CLI`).
   * **Stacked Volume Chart, Rankings & Heatmap** *(inspired by `antigravity-usage-monitor`)*: Daily/weekly stacked SVG bar chart (**Uncached Input** + **Cache Read** + **Output/Thinking**), auto-switching to a daily calendar heatmap for `> 90` days, paired with period totals, **Model / Workspace / Session** rankings, and the **Recent vs. All-Time/Dead** cache comparison.
   * **IPC-Safe `dailyBuckets` Aggregation & Timestamp Source (`telemetryReader.js`)**: Compute a compact `dailyBuckets` map (`YYYY-MM-DD -> { fresh, cached, output, calls }`) per conversation (~100 bytes/chat) using `transcript.jsonl` `created_at` / `steps.metadata` turn timestamps when available (since `gen_metadata` currently has no per-turn timestamp) and falling back to conversation `mtimeMs` for legacy DB-only chats—keeping `contextTimeline` stripped over Remote SSH (`AGENTS.md` §2B).
   * **Drill-Down & Subagent Hygiene**: Prevent double-counting rolled-up subagents (with an *Include Subagents* toggle), click any day bar to filter `Sessions` to that date, and label All-Time totals transparently as saved sessions on disk.

7. **Session History & 7-Layer Cleanup Enhancements** *(from `UI UX.md`)*:
   * Multi-factor sorting (*Most Recent*, *Largest Disk Size*, *Highest Token Usage*, *Step Count*).
   * Batch Disk Cleanup assistant modal (multi-select older/orphan/large sessions) powered by the existing 7-layer Recycle Bin deletion engine.

---

## B. Antigravity 2.0 Sidecar Web UI & Live Language Server Integration

1. **Transport Adapter & Host-Aware CSP (`dashboardHtml.js`)**:
   * Abstract `acquireVsCodeApi()` / `vscode.postMessage()` behind a dual transport layer: VS Code Webview bridge in IDE/Extension vs. `window.sidecar.fetch('/api/...')` + `window.sidecar.ui` (`toggleConversation`, `toggleAuxPane`, `getWorkspaceUris`, `onWorkspaceChange`) in Antigravity 2.0.
   * Update `<meta http-equiv="Content-Security-Policy">` to be host-aware: keep `default-src 'none'` in VS Code, and add `connect-src 'self'` in Sidecar mode so `window.sidecar.fetch('/api/...')` is not blocked; define `openFile` (`toggleAuxPane`) and external link handling (`<a id="sponsorBtn">`) for Sidecar mode.
   * Add visibility-gated ETag polling (`document.hidden || window.innerWidth === 0 || window.innerHeight === 0` → pause; `{ unchanged: true, etag }` when idle).

2. **Sidecar Runtime (`sidecars/antigravity-telemetry/sidecar.json` + `main.mjs`)**:
   * Use Antigravity's built-in `sidecar_sdk` (`SidecarApp`, `Response`) targeting `SIDECAR_UI_ENTRYPOINT_AUX_PANE`.
   * Resolve the Antigravity data root by walking **up** from `ANTIGRAVITY_EXECUTABLE_DATA_DIR` (`.../sidecar_data/<id>/data/`) past `sidecar_data` (verifying `conversations/` or `conversation_summaries.db` exists, falling back to `~/.gemini/*`), while keeping the sidecar's own persistent cache (`telemetry-cache.json`) inside `ANTIGRAVITY_EXECUTABLE_DATA_DIR` so it never collides with CLI caches.
   * Resolve shared files (`telemetryReader.js`, `lsClient.js`, `dashboardHtml.js`) relative to `import.meta.url` / `__dirname`—**never `process.cwd()`** (Antigravity sets sidecar `cwd` to `sidecars/<id>/`). Never hand-edit `~/.gemini/config/config.json`; let users toggle plugin sidecars safely via **Customizations → Installed**.
   * Query `agentapi get-conversation-metadata` for brand-new chat titles before SQLite flushes, and record resolved `process.execPath` during setup so GUI launches always find `node` across `nvm` / `nvm4w` environments *(lesson from `agy-cockpit`)*.

3. **Extend `lsClient.js` for Antigravity 2.0 (`ANTIGRAVITY_LS_ADDRESS` + `ANTIGRAVITY_CSRF_TOKEN`)**:
   * Reuse `lsClient.js` built in v1.3.0 §3 (already equipped with `RetrieveUserQuotaSummary`, loopback-scoped `https.Agent`, and `ANTIGRAVITY_LS_ADDRESS` / `daemon/hub_*.json` / process discovery).
   * Add **`GetAllCascadeTrajectories`** and **`ListBackgroundTasks`** to `lsClient.js` for instant running/waiting state and titles without waiting for SQLite WAL writes.
   * **Dynamic Observed Compaction Ceiling** *(inspired by `agy-cockpit`)*: Track rolling median pre-compaction trigger tokens alongside protobuf `tag 4` ceiling calibration as a safety net for future model window changes.

4. **Contract Self-Diagnostics (`--doctor`) & Strictly Opt-In Update Check** *(inspired by `agy-cockpit` + `context-intelligence`)*:
   * Verify Antigravity runtime contracts (LS RPC endpoints, transcript/DB schema, sidecar bridge) on startup / CLI check, surfacing a non-intrusive warning drawer only if an Antigravity update breaks an expected contract.
   * **Zero-Dependency Update Checker & Release Checksums (`updateChecker.js`)** *(Done in v1.3.0)*: 24h-cached GitHub Releases check inside the Antigravity 2.0 Sidecar (`#updatePill` + manual `Check Updates` button, stale-pill recomputation against `pkgVersion`) and CLI (`agyt update`, `--check`, `--dry-run`, detached background check from `agyt report`). Verifies `SHA256SUMS.txt` before extracting single-surface plugin ZIPs, delegates dual-surface non-`git` installs to `agy plugin install`, prints manual `git pull --ff-only` for git clones (no auto-pull), and stays 100% disabled/excluded in VS Code `.vsix` (`.vscodeignore`) and `agyt statusline`. `release.yml` generates and attaches `dist/SHA256SUMS.txt` alongside the `.vsix` and both plugin ZIPs.

---

## C. Clean Separation: CLI-Only vs. Antigravity 2.0-Only Plugin Working

1. **Runtime Hook Isolation (`bin/cli.js` `--setup-plugin` & `hooks.json`)**:
   * Add an environment guard to `setupPluginIntegration()` when invoked via `SessionStart` (`--setup-plugin`) so running inside **Antigravity 2.0 App** is a strict no-op—never creating `~/.gemini/antigravity-cli/settings.json` or writing global `agyt` shims unless explicitly run in `agy` CLI or via `agyt setup`.
   * Conversely, `agy` CLI ignores `sidecars/`, so a CLI-only install from the repo root never spawns a sidecar process.

2. **Dedicated Single-Surface Plugin Artifacts**:
   * Provide separate build/release bundles (or installer targets) for users who want strictly one surface:
     * **Antigravity 2.0 App Plugin (`antigravity-telemetry-app`)**: `plugin.json` + `sidecars/` + UI/reader (no `hooks.json`).
     * **Antigravity CLI Plugin (`antigravity-telemetry-cli`)**: `plugin.json` + `hooks.json` + `bin/cli.js` + reader (no `sidecars/`).
   * Add zero-dependency JSON/manifest schema assertions (`plugin.json`, `hooks.json`, `sidecars/*/sidecar.json`) inside `scripts/self-check.js` (keeping `.github/workflows/release.yml` untouched per `AGENTS.md` §2A), and run `agy plugin validate --strict` locally as a pre-release check.

4. **Completed Release-Prep & Deferred Optional Enhancements**:
   * **Release Tagging & Bundling** *(Done in v1.3.0; dual `AUX_PANE` + `SIDEBAR` enabled)*: All manifests (`package.json`, `plugin.json`, `sidecars/antigravity-telemetry/package.json`) are aligned on `1.3.0`, and `.github/workflows/release.yml` packages/attaches `dist/plugins/antigravity-telemetry-app` and `dist/plugins/antigravity-telemetry-cli` zips alongside the `.vsix`.
   * **Per-Turn Timestamp Joins for Multi-Day `dailyBuckets`**: `gen_metadata` protobuf carries no timestamps (`mtimeMs` local-date attribution is used today). Joining `steps.metadata` `BigInt` timestamps or parsing `transcript.jsonl` `created_at` per turn can be added later if finer multi-day attribution is needed without hurting scan speed.
   * **Process-Scan Socket Ownership Lookup** *(Done in v1.3.0)*: `lsClient.js` now falls back to querying listening TCP ports owned by the `language_server` PID (`Get-NetTCPConnection` / `lsof`) when neither `ANTIGRAVITY_LS_ADDRESS` nor `daemon/hub_*.json` provides `--server_port`/`--http_port`.

---

## D. Deferred Backlog (Post-Dashboard & Post-Sidecar)

* **MCP Server / MCP App Exposure (`mcp_config.json`)**: Expose read-only telemetry, cache efficiency, and live quota status as MCP tools (and optional inline/sidebar MCP App views) once the redesigned dashboard and Antigravity 2.0 sidecar are stable.

---

## E. Reference Repositories Knowledge Base *(All 8 Repos Captured — No Re-Fetch Needed)*

| Repository | Key Architecture / Findings Taken | Explicitly Skipped / Not Adopted |
| :--- | :--- | :--- |
| **`Mefamex/antigravity-desktop-live-quota-mcp`** | ConnectRPC `POST /exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary` (`X-Codeium-Csrf-Token`) for Gemini, Claude/GPT, Argon `5h` & `weekly` quotas; client-side `resetTime` ticking; active-pool highlight. | CDP `--remote-debugging-port=0` title-bar DOM injection (`[data-testid="title-menu-bar"]`) and custom launcher overrides. |
| **`izomondo/antimetro`** | Plugin Sidecar packaging (`~/.gemini/config/plugins/<name>/sidecars/<id>/sidecar.json` with `has_web_ui: true`, `SIDECAR_UI_ENTRYPOINT_AUX_PANE`); `window.sidecar` bridge (`X-Sidecar-Token`, `toggleConversation`, `toggleAuxPane`); `GetAllCascadeTrajectories` & `ListBackgroundTasks` live RPCs. | `/compact` triggers, Auto-Compact threshold pin, Undo Compact (`RevertToCascadeStep`), Rust rewrite, and per-chat Notes. |
| **`RazvanBugoi/antigravity-context-monitor`** | Built-in Node `sidecar_sdk` (`SidecarApp`, `Response`); CSS host theme variables (`--background`, `--card`, `--foreground`, `--muted-foreground`, `--border`, `--primary`, `--font-family`) + `MutationObserver` `syncTheme()`; plain CSS `@container pane`; visibility-gated ETag polling; `ANTIGRAVITY_EXECUTABLE_DATA_DIR` walk-up; `agentapi get-conversation-metadata`; cache freshness TTL + warm-cache avg; heavy tool-return payloads; model-switch markers; `O(new bytes)` tail reads skipping `"type":"GENERIC"`. | Transcript-only parsing (we keep SQLite/protobuf as Tier 1/2). |
| **`subamanis/agy-cockpit`** | Base/Compaction Summary vs. Active Turn Growth + Loaded Skills (`SKILL.md`); rolling median observed compaction ceiling fallback; subagent status propagation (`•••`, `!`, `?`, `●`); `window.sidecar.getWorkspaceUris()` / `onWorkspaceChange`; mtime-guarded `.git/HEAD` + `.git/logs/HEAD` drift badge; resolved `process.execPath` in `sidecar.json`; `--doctor` runtime contract verifier. | Two-Step Smart Handoff prompt generator. |
| **`souhhcong/antigravity-context-intelligence`** | Cache forensics (*"Why did my cache break?"* miss cause tags: `SKILL.md`, tool/MCP change, harness injection, rewind/compaction, model switch, TTL expiry + wasted re-prefill tokens + Cache Survival curve); 10-category breakdown + Top 8 Context Hogs; Compaction ROI (`pre → post · N files re-read`); user pricing overrides; PNG/SVG chart export; `budgetMs` time-budgeted cold scans. | `agy usage --json` (fails on `agy 1.5.20`), opt-in `hooks.json` beta nudges, and `Auto` compaction planner. |
| **`zhumengzhu/opencode-cache-hit`** | Per-model lineages inside multi-model / Orchestrator sessions (`switch` / `warming` labels instead of false cross-model drops); independent TTL timers per active lineage; vendor-tinted subagent model + cost + cache savings rows; `Read Savings`, `Write Premium`, `Net Cache Value`, `>200K` context-tier pricing, and multi-currency formatting. | OpenCode TUI-specific SolidJS/OpenTUI rendering. |
| **`yuhuan-dev/antigravity-usage-monitor`** | `~/.gemini/<product>/daemon/hub_*.json` zero-subprocess LS discovery; 4-pool quotas (`Gemini`, `Argon`, `Carbon`, `Claude & GPT`) with stale retention; `sqlite-client.mjs` (`process.getBuiltinModule('node:sqlite')`, `isSqliteDbReadyForRead` 100-byte lock-free WAL check, `PRAGMA query_only = ON`, `PRAGMA busy_timeout = 1000`, `computeSqliteWalSig` ignoring `-shm` & 0-byte `-wal`, `ExperimentalWarning` suppression); `gen_metadata` `Tag 1→11/12/14` (`TTFT`, `streamMs`, `retryCount`), `totalMs >= 500`, `out >= 50`, weighted `effTps`, compaction exclusion; anomaly filter chips; `>90d` heatmap + rankings. | CDP `--remote-debugging-port=0` titlebar/composer injection, multi-account OAuth keyring vault, `steps.metadata` `BigInt` timestamp joins, arithmetic TTFT mean, `bufferedHint` / 6-reason `speedReason` enums, and unverified `>= 100ms` stream gates (`cc-switch`). |
| **`wassim-azi/agy-powerline`** *(see [CLI_PLAN.md](file:///g:/web%20dev/antigravity-telemetry/CLI_PLAN.md) Phase 8)* | `agy 1.5.20` payload realities (`disabled: true` quota buckets & `1970-01-01` sentinel `reset_time`, optional `conversation_id`/`transcript_path`/`model`, `exceeds_200k_tokens`, `current_usage`); deferred CLI ideas: quota pace markers, `tokensCycle` (`reset_time - 7d`), `terminal_width` auto-fit. | Deferred to future CLI work (kept out of v1.3.0 / 2.0 Extension implementation). |
