# Developer & Internal Engineering Changelog

Technical and architectural notes for Antigravity Telemetry, grouped by development and review phases.
For the user-facing release notes, see [`CHANGELOG.md`](./CHANGELOG.md).

## 2026-12-26 — v1.3.2: Streamlined Cache Diagnostics, Per-Turn Timestamps & Hardening

- **Per-Turn Timestamps & Cache Autopsy (`telemetryReader.js`, `scripts/self-check.js`)**:
  - Bumped `CACHE_SCHEMA_VERSION` to `3`; added `decodeStepTimestampMs()` (`steps.metadata` `Tag 1 → Tag 1` seconds) + `fetchTurnTimestamps()` joined via `gen_metadata` `Tag 1 → Tag 20` (`last_step_index + 1`), ordered `step_type = 15` fallback, and Tier 3 JSONL `created_at`. Tracked `lastTurnStepIdx` separately from `lastIdx` on incremental reads (skipped on 0-row ticks, overlapped `- 1` for retries, advancing only when `rowTsMs !== null`).
  - Replaced duplicated client-side heuristics with backend `cacheMissTotals`, `postCompactionMisses`, `cacheSurvivalCurve` (live integer `nowGapSec = Math.round((Date.now() - lastTs) / 1000)` + `lastTurnTsMs`, counting `prevCached >= 90%` steady growth as warm), and per-break `tsMs`, `idleGapSec`, `ttlSec`, `confidence`, `hitRateDrop`, `wastedCost` (union of 12 largest + 16 most recent breaks); separated short-gap consecutive cold turns as `Still Cold` and tuned Gemini's `Likely TTL Expiry` heuristic to `1200s` (`16m` at `0.8×`).
  - Fixed normal-growth false positives (`cached === prevCached`, `fresh > cached` no longer emits `Upstream / Unknown`), enforced `Model Switch > idle-gap TTL / Cache Expiry > Partial Cache Drop > Context / Tool Injection > Still Cold > Upstream / Unknown` priority, excluded `isCompacted` from `p50TtftMs`, required non-null `ttftMs` for `effTps`, and extracted shared `withReadOnlySqlite()` + deduplicated `extractSessionActivity()` (`buildActivity()`, net −45 lines).
- **Streamlined `Cache Breaks & Models` UX (`ui/markup.js`, `ui/client.js`, `media/tailwind-input.css`)**:
  - Removed the redundant `#cacheBreakInsight` amber banner (moved post-compaction top cause & cost into `#heroCacheMissPill` tooltip; session totals live once in `#cacheBreaksSummary`).
  - Replaced full-width reason cards with compact `#cacheBreakReasons` percentage pills (rendered only when `> 1` cause exists), collapsed `#cacheSurvivalDetails` by default (only shown for `calls >= 5`, omitting empty `n=0` bins, showing plain-English subtitle + `hits/total warm` labels and updating `#cacheSurvivalNow` live every 1s with `formatElapsedGap` seconds formatting), aligned `Models` | `Cache Breaks` headers (`min-h-[22px]`), and added `syncBreaksListHeight()` so `Cache Breaks` shrinks naturally on small chats and dynamically matches `Models` height (min `180px` cap) on larger chats without empty dead space.
  - Removed `getGitCommitsBehind()` / `#gitDriftBadge`, legacy `Cache Survival` streaks bar, and the entire `contextHogs` pipeline (backend, cache, IPC, Sidecar, client); expanded `.privacy-shield` (**Mask**) to blur `#chatSelect`, `#workspaceSelect`, `#convList`, `#analyticsRankings`, `#subagentBreadcrumb`, `#chatTitle`, `#chatMeta`, `#chatWorkspaceVal`, `.file-item-clickable`, and `#subagentsList`.
  - Fixed missing/dead Tailwind classes (`py-0.2` → `py-0.5` + removed unused `.py-0\.2` rule, `bg-cyan-500/30` → `bg-cyan-500/20`), completed `renderDetail()` empty-state resets, drove `#cacheChangeNote` directly from backend `s.cacheMissForensics`, fixed inverted quota `Fast burn` ETA (`remSecs` → `windowSecs - remSecs`), checked `source === 'ls-rpc' && !stale` for `Live LS` quota provenance, switched `#kpiCacheTtl` to prefer `s.lastTurn.tsMs`, hoisted `missByTurn` for backend-first chart dots + `(outside top/recent list)` tooltip fallback, showed `hitRateDrop` + TTL-only confidence on break tooltips, added `Decode tok/s` (`(incl. thk)` when thinking tokens present), and persisted `saveUiPrefs()`/`loadUiPrefs()` via `vscode.setState`/`getState` (VS Code) + `localStorage` (Sidecar) with allowlist validation.
- **LS, Sidecar & CLI Hardening (`lsClient.js`, `sidecars/antigravity-telemetry/main.mjs`, `extension.js`, `bin/cli.js`)**:
  - Added `isPidLanguageServer()` PID-reuse check (5-min negative cache), `discoverAllProcessCandidates()` multi-port retry (up to 12 attempts), and 20s `RetrieveUserQuotaSummary` cache in `lsClient.js`.
  - Passed `conv.rootDir` into `deleteConversation()`, used `result.recycled` in `reportDeleteResult()`, surfaced `catalogAvailable` + `engineTier` in both hosts for `#degradedBanner`, routed Sidecar startup warm scan through `computeSnapshot(false)` (`snapshotInFlight`), parallelized `getAllCascadeTrajectories` (800ms) + `agentapi` backfill, and added `title` / `engineTier` / `catalogAvailable` to the Sidecar ETag.
  - Removed leftover `(~Xx faster)` speedup multiplier from `bin/cli.js` `formatReport()` (renamed to `Turn Dynamics & Prompt Cache`), stacked narrow `< 72` col report rows cleanly, and added `effTps`/`p50TtftMs` + `narrowPane` statusline headroom guard.
  - Unified `scripts/self-check.js` DOM mocks (`makeUnifiedDomMock()`), replaced brittle per-ID greps with a structural `ui/client.js` ↔ `ui/markup.js` ID invariant, and pruned redundant substring checks (`2,470` → `2,340` lines, **432 passed, 0 failed**).

## 2026-12-19 — v1.3.1: Hotfix for `pKey` ReferenceError in `updateQuotaBadge()`

- **Fixed (`ui/client.js`)**: Hoisted `let pKey = '';` to function scope in `updateQuotaBadge()` (previously block-scoped inside `if (allEntries.length > 0)`), preventing an uncaught `ReferenceError` during initial `renderDetail()` whenever quota data is present in VS Code or Antigravity 2.0 Sidecar.
- **Verification (`scripts/self-check.js`)**: Added a `vm.runInNewContext` runtime smoke test verifying `renderDetail()` + multi-bucket quota renders cleanly without throwing (**434 passed, 0 failed**), and bumped manifests to `1.3.1`.
- **Docs (`README.md`)**: Moved Option 5 (Antigravity 2.0 Sidecar App Plugin) before `Compatibility & Prerequisites`, separated CLI commands (`--doctor`, `update`) into Option 4, and added end-user ZIP install + Plugins Manager enablement steps.

## 2026-12-19 — v1.3.0: Async 3-Tier Engine, Modular Sidecar UI, Self-Updater & Antigravity 2.0 Overhaul

- **3-Tier Non-Blocking Engine & Cache v2 (`telemetryReader.js`, `extension.js`)**:
  - Replaced synchronous `execSync`/`execFileSync` SQLite reads and `deleteConversation()` calls with an async 3-tier driver: Tier 1 `node:sqlite` (`DatabaseSync` with `isSqliteDbReadyForRead` 100-byte check, `PRAGMA query_only = ON`, `PRAGMA busy_timeout = 1000`, zero-copy `Buffer.from`, and `setImmediate` yields) → Tier 2 bounded 5-worker async `execFile` pool → Tier 3 `O(new bytes)` `transcript.jsonl` tail reader skipping `"type":"GENERIC"` lines.
  - Preferred server-billed `totalInput` (`fresh + cached`) when `> 0` for `currentContext` and chart `input` (matching Antigravity UI & `512k` ceiling alongside rolling median compaction ceiling fallback), decoded `tag 9 → tag 10 → tag 3` `contextBreakdown`, added mtime-cached `.git/logs/HEAD` `gitCommitsBehind` drift tracking, `walSignatureOf()`, `cacheSchemaVersion: 2`, `budgetMs` slicing, incremental `steps` with `Set` union + `MAX(idx)` rebuild guard, `engineTier`, coalescing `pendingRefresh`, heartbeat `updateStatusBar()` outside `hasChanged` (with live `s.currentContext`, `0% cache` when cold, compact `Q:XX%`, flat `─` meter glyph, `[workspaceName]` on `Source:`, trimmed `Quota`/`Cache Read`, 4-link tooltip footer, `ensureLogChannel()`, `ThemeColor.id` equality guard, and OS-aware `TRASH_LABEL`), sequential `deleteConversations`, cross-platform `recyclePaths()` (`win32`/`darwin`/`linux` with `windowsHide: true`), local calendar `toLocalDateKey()`, Gemini 4 pricing + Anthropic-only `ttlSec: 300`, active post-compaction 15-turn `warmCacheRate` (`recentWindowTurns`), and `detailsStripped` lazy hydration.
- **Loopback Language Server Client (`lsClient.js`)**:
  - Built standalone `vscode`-free ConnectRPC client (`RetrieveUserQuotaSummary`, `GetAllCascadeTrajectories`, `ListBackgroundTasks`) with `ANTIGRAVITY_LS_ADDRESS` → `daemon/hub_*.json` → `--server_port`/`--http_port` + PID socket (`Get-NetTCPConnection`/`lsof`) process scan, `EPROTO` scheme fallback + `skipEnv` retry, Antigravity 2.0 `response.groups[].buckets[]` + `disabled`/`1970-01-01` filtering, and shared `selectQuotaBuckets()` across `extension.js` and `bin/cli.js`.
- **Modular Sidecar-First UI/UX Overhaul (`ui/markup.js`, `ui/client.js`, `dashboardHtml.js`, `media/tailwind-input.css`)**:
  - Split HTML markup and runtime out of `dashboardHtml.js`, added `--ag-*` tokens + `[data-theme="light"]` contrast palette (including `indigo` for `#workspaceBadge`) + polished `<select>` CSS + `MutationObserver` luminance sync + `@container pane`, Sidecar auto-follow active chat (`#sidecarFollowBtn`), always-visible `⚙` filter toggle (`filterDrawerOpen = !isNarrowInit`, starting collapsed `<= 420px` and expanded `> 420px`) & narrow-pane collapsed accordions, flush equal-height open `.pane-wide-2col` cards (`details.ag-accordion:not([open]) { align-self: start; }`) with unclipped Forensics/Context Hogs lists, `contextBreakdownAccordion` & `gitDriftBadge`, `50%`/`75%` horizontal chart reference guides, Analytics `#analyticsChartReadout` + dynamic-`viewBox` SVG (no `preserveAspectRatio="none"`, narrow-pane bar/gap floors `bw >= 2` / `gap >= 1`, `window.onresize` re-render) + bar value labels + `#analyticsDailyList` + HTML start/end labels, removed duplicate `#activityCard` bars, `#listAnomalyFilter`, hero `#activePill` (kept in Sessions list), and dead webview SVG/PNG buttons, added `Avg Out/turn` + `turns` fallback when `effTps`/`p50TtftMs` are `null`, constrained chart `Output` to bottom 22% (`outBandH`), expanded scrubber (`Since Compact` / `25` / `50` / `100` / `250` / `All Turns`), **5h + Weekly pools** in `#quotaBadge`, live `HOT` / `IDLE` / `0% · Cold` cache warmth, keyboard navigation (`/` search, `Esc` modal/filter/search reset, `Enter`/`Space` file activation), and visible-scoped sequential `Batch Clean`.
- **Shared Update Checker & Release Checksums (`updateChecker.js`, `bin/cli.js`, `sidecars/antigravity-telemetry/main.mjs`, `.github/workflows/release.yml`, `.vscodeignore`)**:
  - Added pure-Node `updateChecker.js` (`compareSemver`, `detectInstallSource`, `getUpdateHint`, atomic 24h cache, `parseSha256Sums`, `verifyFileSha256`, HTTPS-only redirect handling, and `performCliUpdate`: `npm.cmd` with Windows `shell: true`, manual `git pull --ff-only` hint with no auto-pull for git clones, `dryRun`-guarded `agy plugin install` delegation for dual-surface installs without `.git/`, and SHA-256 verified `plugin-zip` extraction with backup/rollback for single-surface bundles).
  - Wired non-blocking startup check (loading `pkgVersion` before cache read to prevent stale `↑ vX.Y.Z` pills after upgrade) + `POST /api/action` `checkUpdate` + Sidecar-only `#updatePill` and `#checkUpdateBtn` (boolean `showActionStatus` colors, zero inline handlers); added `agyt update` (`--check`, `--dry-run`), detached `--check-update-bg` from `agyt report`, and `getUpdateHint()`-driven dim notices in `agyt report` / `agyt --doctor` while keeping `agyt statusline` and VS Code `.vsix` (`.vscodeignore` excludes `updateChecker.js`) 100% offline.
  - Bundled `updateChecker.js` into both single-surface plugins (`scripts/build-plugins.js`), updated `.github/workflows/release.yml` to generate and publish `dist/SHA256SUMS.txt` covering the `.vsix` and both plugin ZIPs, and verified Section 18 assertions (**433 passed, 0 failed**).
- **Antigravity 2.0 Sidecar, Versioning & Release Pipeline (`sidecars/antigravity-telemetry/`, `bin/cli.js`, `scripts/build-plugins.js`, `.github/workflows/release.yml`)**:
  - Built `sidecar_sdk` `SidecarApp` server (`main.mjs` + validated `sidecar.json` with dual `AUX_PANE` + `SIDEBAR` entrypoints), persisting `activeDataSource` in `sidecar-prefs.json`, forwarding `?selectedId=`, parsing `trajectorySummaries`, adding cached UUID-validated & Windows-space-safe (`cmd.exe /d /s /c` + `windowsVerbatimArguments: true`) `agentapi get-conversation-metadata` backfill, walking up `ANTIGRAVITY_EXECUTABLE_DATA_DIR`, hashing per-session `convSig` ETags, updated `antigravity.deleteToRecycleBin` description for cross-platform Trash/Recycle Bin, bumped all manifests to `1.3.0`, and updated `release.yml` to attach `antigravity-telemetry-app` and `antigravity-telemetry-cli` zips alongside the `.vsix`.
- **Pre-Release Hardening Pass (`lsClient.js`, `telemetryReader.js`, `extension.js`, `main.mjs`, `dashboardHtml.js`, `ui/client.js`, `bin/cli.js`)**:
  - `lsClient.js`: added `discoverAllHubCandidates()` multi-candidate retry, `--https_server_port`/`--http_server_port` parsing, `resolvePidListeningPorts()`, 30s negative discovery cooldown, `computeQuotaSignature()` (avoiding `updated_at` signature/ETag churn), and own-pool weekly selection ahead of foreign 5h buckets.
  - `telemetryReader.js`: added `shouldUseNodeSqlite()` fallback when `customSqlitePath` is invalid, Node 24 `err.errstr` + `locked` detection, no stale signature pinning on failed reads, persisted `warmCacheRate` on cached `stats` for `agyt statusline`, `!c || !c.stats` guard, `cacheIsDirty` + file-only `recycled` flag on delete, and unterminated JSONL tail guard.
  - Host & UI polish: split `activeId`/`selectedId` in `extension.js`/`ui/client.js`, capped `partialScanRetries` at `8`, fixed `ensureLogChannel().show()`, counted succeeded-only batch deletions in `main.mjs`, tightened Sidecar CSP to `script-src 'self' 'nonce-${nonce}'`, preferred top-level `window.sidecar.getWorkspaceUris`/`onWorkspaceChange`, decoded URIs before drive-letter regex, preserved only `filesRead`/`filesModified` on activity merge, reset empty detail view, cleared Sidecar timeline spinner on error, encoded/resolved relative `openFile` URIs, synced `#sourceSelect` on init, aligned `formatWatchDashboard()` open-right borders, added live RPC probe to `agyt --doctor`, and added a friendly `.vsix` fallback message in `agyt update`.

## 2026-12-07 — Release Automation: Dynamic GitHub Release Titles (`.github/workflows/release.yml`, `scripts/extract-changelog.js`)

- **Descriptive Release Title Extraction (`scripts/extract-changelog.js`)**: Extracts the first `### <subtitle>` heading from each version block in `CHANGELOG.md` (stripping Markdown backticks and `**bold**` markers), returning `subtitle` and `releaseTitle` (`vX.Y.Z: <Subtitle>`) alongside backwards-compatible `title` (`[X.Y.Z] - YYYY-MM-DD`), and emitting `changelog_header`, `release_subtitle`, and `release_title` to `GITHUB_OUTPUT`.
- **4-Tier Title & Tag Resolution (`.github/workflows/release.yml`)**: Added optional `release_title` / `release_notes` `workflow_dispatch` inputs, `fetch-tags: true` + `git fetch --tags --force` to preserve annotated tag objects, and priority resolution (`inputs.release_title` → annotated tag first line matching `vX.Y` → `CHANGELOG.md` `release_title` → fallback `${tag} - Antigravity Telemetry`).
- **Verification (`scripts/self-check.js`)**: Added assertions in Section 11 verifying `subtitle` backtick stripping and `releaseTitle` formatting (**387 passed, 0 failed**).

## 2026-11-29 — Phase 14.2: Pre-Release Reliability, Budgeted IPC & Standalone CLI Independence

- **Extension Sync & Cache Stability (`extension.js`, `telemetryReader.js`)**:
  - Split `updateTelemetry` `force` into `forceScan` (bypass `analysisCache`, reserved strictly for manual Refresh) and `forcePost` (re-post `telemetryState` to the webview without SQLite scans on `onDidChangeViewState` and `antigravity.dataSource` config changes).
  - Updated `prepareConversationsForWebview()` with budgeted timeline delivery (`300 KB` local / `128 KB` Remote SSH via `extension.js`, `0` default when omitted) while still stripping `filesRead`/`filesModified` arrays from inactive chats.
  - Removed the `shrank` (`stat.size < entry.size`) full-rebuild bypass so harmless SQLite WAL checkpoints remain incremental via `queryNewRows()`, added `quota` to `computeTelemetrySignature()`, and moved `scheduleSaveCache()` outside `if (hasChanged || forcePost || forceScan)`.
- **Webview Loading, Tab Preservation & Quota (`dashboardHtml.js`)**:
  - Extracted `syncSelectedConversation()` so workspace filter / fallback selection loads timelines without yanking users off the `List` tab, fixed `initConv` fallback ID mismatch (and moved `initConv` resolution before `populateDropdown()`/`filterList()`), separated `isLoadingTimeline` from silent drawer hydration (checking both `filesReadCount` and `filesModifiedCount`), and fixed `getTimeline` replies when panel visibility fluctuates.
  - Fixed `#quotaBadge` reading `s.modelName` (for `3p-5h`), epoch seconds, numeric strings, and relative-only elapsed drift.
- **Standalone CLI Cache, Subagents & Upgrade Hygiene (`bin/cli.js`, `telemetryReader.js`)**:
  - Persists standalone `~/.gemini/antigravity-cli/telemetry-cache.json` atomically via PID-unique `.tmp` files (`telemetry-cache.${process.pid}.tmp`), picks the freshest cache by `mtimeMs`, triggers detached `--refresh-cache` (`windowsHide: true` + `windowsHide: true` on all `telemetryReader.js` `sqlite3` subprocesses, and a `'running'`/`'done'` lockfile with 30s in-flight / 5s post-completion cooldown) on `statusline` miss/staleness, deduplicates active subagents from `summaries` via `Set`, and updates stale `antigravity-telemetry` `statusLine` paths on plugin upgrade.
- **Status Bar Tooltip, QuickPick & Packaging Polish (`extension.js`, `.vscodeignore`)**: Added headroom, Quota, and 1-click `[Dashboard]` / `[Refresh]` command links to the tooltip; aligned QuickPick Refresh with `forceScan: true`; removed stale `"Extension"` copy; excluded `CLI_PLAN.md` and `PRE_RELEASE_FIX_PLAN.md` from `.vscodeignore`.
- **Verification**: Added Section 16 to `scripts/self-check.js`; all **384** tests pass with 0 failures.

## 2026-11-26 — Phase 14.1: CLI Statusline Non-Blocking Cache, Fail-Safe & Model Ceiling Calibration

- **Removed Blocking SQLite Scan from `statusline`**: Replaced synchronous `telemetryReader.readAllTelemetry()` (~20s cold) in `bin/cli.js` statusline mode with `loadFastTelemetryCache()` (< 15ms, 0 SQLite queries reading VS Code's `telemetry-cache.json`), resolving `agy` statusline timeout kills (`exit status 1 (stderr: )`).
- **Auto-Routing & Zero-Exit-1 Fail-Safe**: Added `!process.stdin.isTTY` auto-detection to route piped invocations to `statusline` automatically, plus top-level `try/catch` and `uncaughtException` handlers guaranteeing `exit 0` (`⚡ Telemetry Active`) so `agy`'s 30-failure auto-disable penalty never triggers.
- **Model-Aware Working Ceiling Calibration (`resolveWorkingCeiling`)**:
  - Fixed `bin/cli.js` reading `activeChat.ceilingTokens` instead of `telemetryReader`'s actual `contextLimit` property in both `formatStatusline` and `formatReport`.
  - Calibrated raw `>= 1M` (`1048576`) `stdin` context windows emitted by `agy` down to Antigravity's actual working compaction ceiling (`512k` for Gemini 4 models, `256k` for Gemini 3.x / older models, or matching `contextLimit` from cache) and recalculated `usedPct` and headroom tokens accordingly.
  - Added `parseCompactOverride()` to honor `agy` v1.5.15+ `AGY_CLI_AUTO_COMPACT_OVERRIDE` (`700000`, `800K`, `0.5M`, `80%`) with highest priority.
- **Payload-Verified Routing & Report Unwrapping**:
  - Updated `bin/cli.js` so `!agyt` inside `agy` (empty piped `stdin`) routes to Mode 2 (`formatReport`) instead of `statusline`, and pre-warms `telemetryReader.loadAnalysisCache()` before `readAllTelemetry()`.
  - Fixed `formatReport()` to unwrap nested `conv.stats`, collect `parentConversationId` subagents, and read `lastTurn.turn` / `lastTurn.fresh`.
- **Mode 3 Live Split-Pane Watch (`formatWatchDashboard` + `runWatch`)**:
  - Upgraded `runWatch()` to flicker-free in-place ANSI updates (`\x1b[?25l` cursor hide, `\x1b[H` + `\x1b[K` + `\x1b[J`, clock-only refresh when telemetry is unchanged), complementing `formatWatchDashboard()`'s live trajectory sparkline and multi-root sessions table.

## 2026-11-22 — Phase 14: Antigravity CLI Toolkit (3-in-1) & Multi-Surface Observability

**Task 1 — 3-in-1 Standalone CLI Runner (`bin/cli.js`)**
- Implemented a zero-dependency executable (`bin/cli.js`) registered in `package.json` under `agyt` and `agy-telemetry`.
- Routes between:
  1. `statusline`: Reads incoming JSON from `process.stdin` emitted by `agy`, formats a single ANSI line with progress bar (`▰▰▰▱▱▱`), cache speedup multiplier, files touched, and model quota reset timers.
  2. `--report` (default): Renders a rich Unicode box-drawing diagnostic card with Context Health, token allocation, operational footprint cards, and subagent trees.
  3. `--watch` (`-w`): Loops every 2s with `\x1b[2J\x1b[H` screen clearing for split-pane monitoring in tmux and Windows Terminal.
- Complies strictly with `agy`'s runtime constraints: sub-15ms execution time (far below the 300ms throttle), 0 external npm dependencies, and total fail-safe crash protection.

**Task 2 — Zero-Network Quota Bridge (`quota_cache.json`)**
- Persists quota snapshots received via CLI `stdin` into `~/.gemini/antigravity-cli/quota_cache.json` with a 2-hour TTL.
- Updated `telemetryReader.js` to read this local cache on disk without opening any network ports, maintaining the strict zero-network invariant.
- Updated `dashboardHtml.js` and `extension.js` to surface a live `#quotaBadge` in the Overview card header.

**Task 3 — Subagent Context Headroom Badges**
- Implemented per-subagent context headroom utilization calculation (`[ used / ceiling · pct% ]`).
- Surfaced badges in both the CLI diagnostic report and the Webview Subagents Drawer (`subHeadroomBadge`), preventing child subagents from unexpectedly hitting compaction walls.

**Task 4 — Test Suite Expansion & Benchmarking (`self-check.js`)**
- Added Section 15 to `scripts/self-check.js` covering argument routing, token formatting, date/reset formatting, stdin payload parsing, statusline performance benchmarking (< 25ms), report box card structure, and webview quota/headroom elements.
- All 337 tests passing with 0 failures across 15 test suites.

## 2026-11-07 — Phase 13: Antigravity CLI Discovery & Active Selection Resolution

**Task 1 — Idle Selection Recency Parity (Trap 3)**
- Resolved a critical demotion trap in `selectActiveConversation()` where any idle host editor chat permanently masked fresh CLI activity on the status bar footer, even when the host chat was idle for weeks and CLI activity was recent.
- Established recency comparison: when both host editor and CLI sessions are idle, if `cliChat.mtimeMs > hostChat.mtimeMs`, the latest CLI session is surfaced to the footer. If timestamps are missing or equal, host editor sessions remain default. Actively running sessions (`runningHost > runningCli`) continue to take absolute precedence.

**Task 2 — Auto-Migration of Legacy Data Source Settings (Trap 2)**
- Resolved an issue where users retaining legacy `"antigravity.dataSource": "extension"` (or `"both"`) in VS Code settings lost Antigravity CLI session discovery.
- Implemented automatic zero-intervention configuration migration on extension startup: `activate()` inspects user and workspace settings and rewrites legacy `"extension"` to modern `"auto"` (and `"both"` to `"all"`).
- Normalized legacy values at the entry points of `getConfig()` and `readAllTelemetry()`, keeping downstream watcher logic and directory discovery clean without scattering legacy checks across the codebase.

**Task 3 — Workspace Scoping Fallback & Auto-Switch (Trap 1)**
- In `dashboardHtml.js`: Switching the Data Source selector to `CLI` now automatically toggles `currentWorkspaceFilter` to `'all'`, preventing an empty list when CLI sessions occurred outside the active VS Code workspace folder.
- In `getWorkspaceFilteredConversations()` and `getVisibleConversations()`: Added non-empty fallbacks so viewing CLI sessions never leaves the user with an empty list or dead status bar when current folder scoping yields zero matches.

**Task 4 — CI/CD Marketplace OIDC Publishing & Non-Interactive Open VSX**
- Configured automated publishing to the Visual Studio Marketplace via tokenless OpenID Connect (OIDC) (`@vscode/vsce publish --packagePath ... --oidc`) on release tags.
- Added `--yes` flag to `npx ovsx publish` to eliminate interactive confirmation prompts and ensure non-interactive CI execution.

## 2026-11-05 — Phase 12: Antigravity v2.6.0+ Storage Unification & Root Resolution

**Task 1 — Unify Antigravity IDE Primary Storage with ~/.gemini/antigravity**
- With Antigravity IDE v2.6.0+, the standalone IDE and VS Code extension share the same live workspace root (`~/.gemini/antigravity`) and catalog database (`conversation_summaries.db`).
- Previously, `ideRoot` strictly pointed to `~/.gemini/antigravity-ide`, which was frozen on 2026-10-28 and caused the IDE to show stale or incomplete chat histories.
- Updated `getInstallationRoots()` in `telemetryReader.js`:
  - `activeIdeDir = hasExtension ? extensionDir : (hasIde ? ideDir : extensionDir)`
  - `ideRoot` now points directly to `activeIdeDir` with `conversation_summaries.db` as its primary catalog.
  - Deduped root resolution in `all` / `both` modes so `~/.gemini/antigravity` is never scanned twice when both IDE and Extension are present.

**Task 2 — Backup Safety & Legacy Directory Isolation**
- Completely isolated `~/.gemini/antigravity-ide` from deletion and size calculation.
- Any legacy folder is preserved as user-controlled historical backup, ensuring the extension only operates on active root assets.

**Task 3 — Unified Origin Badges & Data Source Consolidation**
- Replaced separate `IDE` and `Ext` badges with a single cyan `[IDE]` badge across the dashboard, session list, and overview card, alongside the emerald `[CLI]` badge.
- Consolidated data source selectors across the QuickPick and header dropdown to `auto`, `ide`, `cli`, and `all`, maintaining silent backward compatibility for `extension`.

**Task 4 — Dead Code & Legacy `state.vscdb` Pruning**
- Removed dead `getVscdbSummaries()`, `vscdbCache`, and disk cache serialization, removing over 130 lines of obsolete pre-v2.6.0 state code.
- Retained full parsing of historical Antigravity 1.0 tool names (`view_file`, `replace_file_content`, `write_to_file`) to ensure older conversations retain 100% activity metric fidelity.

## 2026-10-31 — Phase 11: Clean Context Presentation & Chart Tooltip Bottom Clipping Fix

**Task 1 — Clean Single-Metric Context Presentation**
- Preserved single-metric context clarity by avoiding divergent wire-prompt badges and dual context counts:
  - Standardized the dashboard on one authoritative token metric matching user expectations (`pt.input` / `s.contextTokens`).
  - Standardized on a compact, fixed-height (125px) inspection tooltip displaying Context Size, Cache Read, Uncached Input, and Model Output without layout shifts or edge-case badge confusion.

**Task 2 — Timeline Chart Tooltip Bottom Clipping & Overflow Fix**
- Resolved an issue where hovering over points near the bottom of the timeline chart (e.g. compacted turns, low-context turns, or the last turn) caused the tooltip's bottom data rows (e.g. Model Output) to be clipped and hidden behind the bottom container border:
  - Dynamic Dimension Measurement: Previously, tipY used hardcoded offsets (cRect.height - 110 or 145). Because the tooltip's actual rendered height is 135px–170px, this pegged tipY to 66px, pushing the bottom of the tooltip 25px–35px past the container edge. Now unhides the tooltip before measuring tooltip.offsetHeight and dynamically clamps tipY = Math.min(nearest.yContext - 12, containerH - tooltipH - 8).
  - Container Height & Overflow: Kept #chartContainer at its original compact h-44 (176px) height and removed overflow-hidden so the floating tooltip with z-30 shadow-xl can float naturally without container edge clipping.
  - Zero-Reflow Performance Optimization: Eliminated forced synchronous layout thrashing (getBoundingClientRect, offsetWidth, offsetHeight) from the mousemove listener. Tooltip coordinates and clamping are now calculated via pure arithmetic using cached dimensions, eliminating event loop lag and restoring instantaneous status bar and footer responsiveness.
  - Tracking Polish: Replaced transition-all duration-75 with transition-opacity duration-75 and refined padding to py-2 px-2.5 to eliminate delayed sliding lag during rapid crosshair scrubbing.

**Task 3 — Webview Interaction & Layout Micro-Performance Polish**
- Eliminated all remaining forced reflows and redundant DOM updates across high-frequency dashboard events:
  - e.offsetX Zero-Reflow Scrubbing: Switched from calling svg.getBoundingClientRect() on every mousemove to native e.offsetX, keeping mouse event execution strictly under 0.01ms.
  - O(log N) Binary Search: Replaced linear array iteration across hundreds of timeline turns with binary search, reducing comparisons from ~400 to <= 9 per frame.
  - Turn-Point Memoization: Added nearest-point memoization (if (nearest === lastNearest) return;). Moving within the same turn threshold now skips 17 redundant DOM attribute, classList, and textContent mutations per frame.
  - requestAnimationFrame Resize Coalescing: Wrapped window.onresize in requestAnimationFrame, avoiding continuous multi-frame SVG DOM destruction while dragging the editor or sidebar.
  - Input Debouncing: Debounced session list and Files Touched search inputs by 80ms to keep rapid typing snappy.

**Task 4 — High-Impact UI/UX & Interaction Polish**
- Integrated developer experience refinements across the dashboard and extension:
  - Header Data Source Quick Selector: Added a compact `sourceSelect` dropdown directly in the top header controls, enabling quick switching between Auto, All, CLI, IDE, and Extension without needing the Status Bar QuickPick menu.
  - Interactive Files in Drawer: Upgraded files in the Files Touched drawer from static text to clickable buttons with keyboard accessibility (`Enter`/`Space`) that dispatch `openFile` IPC commands to open the target document directly in VS Code.
  - Unlocked Text Selection: Removed global `user-select: none` restriction from the webview body, adding targeted `select-text` classes to conversation titles, UUIDs, metadata, and token counters while keeping interactive controls and charts `select-none`.
  - Number Formatting Consistency: Standardized raw token counts with `.toLocaleString('en-US')` to ensure uniform thousands-grouping across raw numbers and metric suffixes (`k`/`M`).

**Task 5 — Modern Tooling Path & Modification Ingestion (Files Touched Fix)**
- Fixed an issue where modern Antigravity conversations (such as `Custom Domain Functionality Check`) showed 0 files in "In-Memory & Modified Codebase Files" while older chats showed files:
  - Tool Parameter Normalization: Extended `pathRegex` from legacy keys (`AbsolutePath`, `TargetFile`, `filePath`, etc.) to also match modern standard keys (`Path`, `path`, `File`, `file`), capturing all file interactions executed by modern tools.
  - Comprehensive Modification Tracking: Added `edit_file` and `write_file` to `qFiles` and `isMod` detection alongside legacy `replace_file_content` and `write_to_file`.
  - Non-File Filtering: Filtered out external URLs (`http://`, `https://`) so web references aren't falsely parsed as file paths.
  - Transparent Cache Upgrade: Incremented session activity to `activityVersion: 2` with an in-place migration in `readAllTelemetry()` that upgrades cached sessions on first run without requiring manual cache wiping.

## 2026-10-23 — Phase 10: Seamless Context Health & Chart Loading Polish

**Task 1 — Decouple Context Health Diagnostics from Timeline IPC**
- Resolved the visual "Analyzing..." flash when clicking inactive/old chats in `dashboardHtml.js`:
  - Previously, `isBreakdownLoading` checked `isLoadingTimeline || !s.contextTimeline`. Because inactive chats have their turn timeline decimated to `[]` for bandwidth efficiency, clicking an old chat falsely caused the Context Health bar to collapse to 0% and pulse "Analyzing..." for 100ms.
  - Decoupled Context Health from the timeline: changed check to `Boolean(s.calls > 0 && !s.activity)`. Because session activity counts are already present in memory, Context Health renders instantly (0ms) without visual disruption.

**Task 2 — Chart Loading Overlay State & Backdrop Softening**
- Fixed a state trap where `if (isLoadingTimeline || calls > 0)` kept `#chartLoadingOverlay` visible indefinitely on empty or delayed timelines. Changed condition to strictly check `isLoadingTimeline`.
- Softened the chart overlay backdrop from `bg-black/50 backdrop-blur-[2px]` to `bg-black/30 backdrop-blur-[1px]` to eliminate abrasive dark flashes during fast local IPC roundtrips.

**Task 3 — Eliminate Redundant Redraws & Hoist List Allocations**
- Removed the duplicate `renderChart(currentTimeline)` call in `timelineData` IPC handler prior to `renderDetail()`, avoiding double SVG DOM layout recalculations.
- Hoisted `hasMultipleSources` out of `createConvRow` to the top of `renderList()`, eliminating dozens of redundant `Set` and `Array` allocations per search/filter keystroke.

## 2026-10-22 — Phase 9: Multi-Tier Active Selection, All Workspaces Parity & Dropdown Optgroups

**Task 1 — Active Session Anti-Hijacking Hierarchy**
- Solved the active session race condition in `telemetryReader.js`:
  - When background CLI jobs (`agy`) or long-running subagents ran concurrently, `selectActiveConversation()` matched `c.isRunning` before checking `c.source !== 'cli'`, prematurely flipping the VS Code status bar and webview focus mid-session.
  - Implemented a strict 4-tier selection order:
    1. `runningHost`: Running chat in VS Code extension or Antigravity IDE (top priority).
    2. `runningCli`: Running chat in Antigravity CLI (second priority, only when editor chat is idle).
    3. `hostChat`: Most recent idle editor/IDE chat (prevents background idle CLI runs from superseding the editor).
    4. Fallback: Any non-subagent, then the first entry.

**Task 2 — Dual-Stage Workspace Scoping & All Workspaces Parity**
- Eliminated upstream CLI pruning in `telemetryReader.js`:
  - Previously, `readAllTelemetry()` discarded non-matching CLI sessions with `continue;` during the SQLite load in `auto` mode. As a result, switching the webview workspace dropdown to "All Workspaces" hid foreign CLI sessions.
  - Resolved by retaining all conversations in the backend `CONVERSATIONS` array and relying on dual-stage view-level scoping:
    - Status bar and QuickPick scope via `getVisibleConversations()` in `extension.js`.
    - Webview dropdown and list scope via `getWorkspaceFilteredConversations()` in `dashboardHtml.js`.
  - "All Workspaces" now accurately aggregates all sessions across all workspaces and roots.

**Task 3 — Dropdown Optgroup Segmentation & Persistent Origin Badges**
- Refactored `populateDropdown()` in `dashboardHtml.js`:
  - Dynamically groups sessions into `<optgroup label="Editor Sessions">` and `<optgroup label="CLI Terminal Runs">` when multiple sources are detected, preventing one-off terminal runs from cluttering the primary chat selector.
  - Removed the `hasMultipleSources.size > 1` gate from `cli` and `ide` badges in both the session list and detail view, ensuring origin provenance is permanently visible even in isolated views.

**Task 4 — Verification Suite Expansion (285 tests)**
- Added unit and integration tests to Section 13 and Section 14 in `scripts/self-check.js` covering `runningHost > runningCli` priority, `<optgroup>` rendering, and persistent source badge visibility. All 285 tests pass with 0 failures.

## 2026-10-20 — Phase 8: Context Health & Intelligence Hub (CLI `/context` Issue #3)

**Task 1 — Hero Context Health Diagnostic Bar & Live Capacity Meter**
- Elevated the webview dashboard beyond static terminal replication by introducing a live health diagnostic hero container:
  - Displays dynamic capacity fill percentage against ceiling limit (`Health Diagnostic: X% in use of [Limit]`).
  - Live headroom calculation showing exact remaining tokens before compaction (`X tok used · Y tok headroom remaining`).
  - Dynamic tri-state color status pill and progress bar gradient:
    - 🟢 Optimal (`< 60%`): Emerald gradient (`from-emerald-500 to-teal-400`) and "Optimal" badge.
    - 🟡 Moderate Load (`60% - 85%`): Amber gradient (`from-amber-500 to-yellow-400`) and "Moderate Load" badge.
    - 🔴 Compaction Alert (`> 85%`): Rose gradient (`from-rose-500 to-red-400`) and "Compaction Alert" badge.

**Task 2 — Interactive Segmented Context Allocation Bar**
- Added a multi-part segmented meter visually distributing the context window across operational components:
  - User Prompts (Blue), Assistant Responses (Purple), In-Memory Files (Cyan), Executed Commands (Emerald), Analyzed Images (Amber), and Free Headroom (Muted).
  - Includes hover tooltips detailing exact token counts and ceiling shares, plus a micro-legend row with per-component context shares.

**Task 3 — Unified High-Density Activity & Capacity Cards (UX Simplification)**
- Eliminated terminal image-bias redundancy by removing the static 8-row table and view-switcher toggle in favor of a single unified dashboard layout:
  - Reclaimed >240px of vertical viewport while preserving all telemetry metrics.
  - Enhanced 4 core metric cards with proportional token footprint pills (`~X tok (Y%)`) and autonomy ratios.
  - Streamlined "Files in Memory" card by relying on the top "Files Touched" drawer button, eliminating redundant nested inspect controls.
  - Merged stacked progress bars into a single unified segmented allocation bar with reactive health border styling (optimal, moderate, compaction alert).
  - Upgraded micro-legend to a responsive 3-column / 6-column grid (`grid-cols-3 sm:grid-cols-6`) preventing irregular wrapping on narrow panels.
  - Aligned Images card color palette to amber and refined sub-label to direct image capture count (`X captures processed`).

**Task 4 — Codebase Files Drawer Enhancements**
- Added an instant path & extension filter input (`#actFileFilterInput`) allowing instant live searching across in-memory and modified files.
- Added color-coded file extension badges (`.js`, `.ts`, `.py`, `.json`, `.md`, `.css`, `.sql`, etc.) for fast visual scanning.
- Retained remote SSH bandwidth decimation and webview cache preservation (`oldActivities`).

**Task 5 — Streamlined Turn & Cache Intelligence**
- Refactored Section 4 (`#intelligenceCard`) from 4 redundant KPI tiles into 3 dense, high-signal operational modules:
  1. *Last Turn Execution*: Turn #, context size, fresh uncached input delta, model output volume, and compaction badge.
  2. *Trajectory Dynamics*: Min $\rightarrow$ Current $\rightarrow$ Peak context, net expansion pill (`+X tok net`), and compaction count.
  3. *Cache Acceleration*: Cache hit rate %, calls ratio, volume served from cache, cold start count, and estimated speedup multiplier (`~5.2x faster`).

**Task 6 — Comprehensive Verification Suite Expansion (281 tests)**
- Expanded Section 14 in `scripts/self-check.js` to test all new DOM elements, allocation bar segments, dual-view mode switcher toggling, diagnostic table population, and drawer filtering.
- All 281 unit & integration tests pass with 0 failures.

## 2026-10-18 — Phase 7: Session Operations & Activity Telemetry (Issue #3)

**Task 1 — Core Metrics & Fast SQLite Activity Extraction**
- Implemented Suggestion 2 from GitHub Issue #3 across all three supported environments (Antigravity CLI, VS Code Extension, and standalone Antigravity IDE).
- Designed zero-dependency, ultra-fast SQLite aggregation querying the `steps` table in `<id>.db` across indexed `step_type` values:
  - `step_type = 14`: User input prompts (`userPrompts`).
  - `step_type = 15`: Model / assistant planner turns (`assistantResponses`).
  - `step_type = 132`: Tool execution observations / results (`totalToolCalls`).
  - Conditional string inspection on `step_payload`:
    - `run_command`: Terminal commands executed (`executedCommands`).
    - `invoke_subagent`: Background subagent delegations (`subagentsInvoked`).
    - `read_url_content` / `search_web`: Web search and fetch requests (`webRequests`).
    - `image/` / `browser_screenshot`: Image inputs analyzed (`analyzedImages`), reconciled against `.user_uploaded` folder in `brain/<id>/`.
- Added regex path extraction on `AbsolutePath` and `TargetFile` attributes:
  - `view_file` / `read_file`: Files read in memory (`filesReadCount`, `filesRead[]`).
  - `replace_file_content` / `write_to_file`: Files modified or created (`filesModifiedCount`, `filesModified[]`).
  - Normalized path delimiters via `path.normalize()` to eliminate duplicate path representations across Windows (`\`) and POSIX (`/`) tooling conventions.
- Runs in < 30ms even on conversations with 350+ turns, falling back gracefully to defaults if the `steps` table is uninitialized.

**Task 2 — Extended Metrics & Autonomy Ratio**
- Extracted high-value metrics beyond Issue #3 scope:
  - Autonomy Ratio (`turns/prompt`): Ratio of assistant responses per user prompt, indicating autonomous reasoning depth.
  - Codebase impact split: Distinguishes read-only inspection files vs modified/created files.
  - Total tool actions completed across all capabilities.

**Task 3 — Webview IPC Bandwidth Optimization**
- Updated `prepareConversationsForWebview` in `telemetryReader.js` so that inactive conversations strip heavy `filesRead` and `filesModified` arrays while preserving summary counts (`filesReadCount`, `filesModifiedCount`, `executedCommands`, `totalToolCalls`).
- The active / selected conversation retains the full file path arrays for inspector rendering.
- When selecting an inactive conversation, `extension.js` streams the full `activity` object alongside on-demand `timelineData`.

**Task 4 — Interactive Webview "Session Operations & Activity" Card & Files Inspector**
- Added a dedicated "Session Operations & Activity" card in `#detailView`:
  - 4-metric KPI grid: Assistant Responses & Autonomy, Codebase Files touched, Executed Commands & Tools, Visual & Web operations.
  - Header badge displaying combined files touched (`N read · M mod`).
  - Interactive "Files Touched" toggle button that expands a collapsible two-column Files Inspector drawer:
    - Left column: List of files read in memory with file basenames and truncated full paths.
    - Right column: List of files modified or created with emerald badges.
  - Compact operational indicator in session list rows (`· N tools`).
  - Strictly compliant with CSP: Event listeners bound in `bindEvents()`, zero inline `onclick` handlers, flex viewport single-scroll layout.

**Task 5 — Verification Suite Expansion (Section 14)**
- Added Section 14 to `scripts/self-check.js` covering:
  - `extractSessionActivity` schema validation and fallback safety.
  - Telemetry read parity with real activity extraction across CLI, IDE, and Extension.
  - Path deduplication and array uniqueness tests.
  - Remote SSH bandwidth payload optimization verification.
  - Synthetic DOM rendering, activity KPI population, and files drawer toggle state management.

**Task 6 — Heavy Chat Loading Indicator & Drawer Visual States**
- Added visual feedback when switching to heavy chats while on-demand turn timeline arrays and detailed file lists are streamed over IPC:
  - Chart Loading Overlay (`#chartLoadingOverlay`): Semi-transparent backdrop with spinning indicator and text `Loading trajectory timeline (X turns)...`, preventing the perception of a broken blank graph.
  - Pulsing Points Badge (`#chartPointsCount`): Pulses with `Loading turns...` in blue while the request is in flight, transitioning cleanly to `X points` on completion.
  - Empty Chart State (`#chartEmptyState`): Displays a clean centered `No turns recorded yet` message when switching to new sessions with 0 calls.
  - Files Drawer Loading State: If the user opens the Files Touched drawer before the file list stream arrives, displays an animated `Loading X files in memory...` instead of a misleading "No files read" message.
  - Silenced sqlite3 stderr in `extractSessionActivity` via `stdio: ['pipe', 'pipe', 'ignore']` for clean diagnostics on synthetic fixtures and locked databases.
- Updated Section 14 in `scripts/self-check.js` to assert loading overlay, empty state, and transition behavior.
- Rebuilt `media/dashboard.css` via Tailwind CLI and verified standalone packaging with `@vscode/vsce` (`antigravity-telemetry-1.1.1.vsix`, 327.72 KB).
- Total tests passing: **254 passed, 0 failed**.

---

## 2026-10-16 — Phase 6: Antigravity CLI Integration & Multi-Source Synthesis

**Task 1 — CLI Installation Discovery & Data Source Consolidation**
- Added Antigravity CLI root discovery (`~/.gemini/antigravity-cli`) supporting terminal `agy` sessions alongside IDE and Extension roots.
- Consolidated `antigravity.dataSource` configuration options: replaced `"both"` with `"all"` (`["auto", "ide", "extension", "cli", "all"]`), maintaining seamless backward compatibility for existing configurations.
- In `"auto"` mode, automatically discovers active or matching workspace CLI sessions without cluttering unrelated projects.

**Task 2 — Multi-Catalog Cache Isolation**
- Refactored `summariesCache` to a per-catalog cache map (`summariesCaches = new Map()`) keyed by canonical catalog path.
- Prevented catalog eviction ping-pong between VS Code Extension and Antigravity CLI catalogs during heartbeats.

**Task 3 — Session Execution State & Active Conversation Prioritization**
- Decoded execution status (`CASCADE_RUN_STATUS_RUNNING` and `not_fully_idle`) from catalog protobuf metadata.
- Updated `selectActiveConversation()` to prioritize actively running human sessions (including running CLI sessions) over idle sessions, while preventing background CLI processes from hijacking the status bar over host editor chats.

**Task 4 — Visual Dashboard & QuickPick Integration**
- Added emerald `[CLI]` badges with terminal icon in the Visual Dashboard conversation list and detail view.
- Added terminal icons `$(terminal)` and `[CLI]` prefixes in History and Deletion QuickPick menus.
- Extended zero-residue deletion to clean all 7 storage layers targeting CLI session directories.
- Added Section 13 to `scripts/self-check.js` (190 passing tests total).

**Task 5 — Multi-Level Subagent Hierarchy & Ancestor Chain Resolution**
- Diagnosed issue where subagents spawned by other subagents (nesting depth $\ge 2$) were falsely grouped under "Unattached Subagents" with an "orphan" badge in the All Sessions view, despite correctly identifying their parent in the detail view.
- Implemented `getRootConversation()` to recursively trace parent chains up to the root human chat, attaching multi-level subagents to their origin chat family.
- Added recursive tree rendering (`renderSubagentTree`) in both the session list drawer and the detail view Subagents card, visually nesting child subagents under their parent worker with vertical indentation guides.
- Added multi-level breadcrumb navigation in the detail view (`Main Chat → Subagent 1 → Subagent 2`), enabling clickable traversal up the entire delegation chain.
- Backfilled `parentTitle` across merged multi-root catalogs in `readAllTelemetry()`.
- Added synthetic nested hierarchy tests to Section 7 in `scripts/self-check.js` (193 tests passing).

**Task 6 — Granular Individual Subagent Collapse / Expand Controls**
- Implemented node-level subagent collapse and expand controls in addition to the global session drawer toggle (`expandedDrawers`):
  - Added `collapsedSubagents` Set to track individually collapsed subagent nodes across background polling and telemetry updates.
  - In `createConvRow`, added interactive left chevron arrow (`▾`/`▸`) and right toggle badge (`▾ X subagents`) on any subagent node that has child workers.
  - In `renderSubagentTree`, recursively bound collapse/expand handlers to toggle child containers while preserving user state during background 10s heartbeats.
  - Automatically uncollapsed intermediate subagents when matching active search queries to guarantee discoverability of nested results.
  - In the detail view "Subagents & Background Workers" card, updated `renderDetailSubagentTree` so nested child workers can also be individually expanded or collapsed without toggling the entire parent card.
  - Guaranteed zero CSP inline handler violations using `div.querySelector(...)` event listeners with `e.stopPropagation()` to prevent unwanted navigation.
  - Added unit tests in `scripts/self-check.js` verifying toggle behavior in both the session list and detail card (207 tests passing).

---

## 2026-10-15 — Phase 5: Remote SSH Bandwidth Optimization & Local Storage Architecture

**Task 1 — Root Cause Diagnosis: Remote SSH Traffic Explosion**
- Investigated user issue report: `"Bug: The new version abnormally transfers a large amount of traffic."` over Remote SSH.
- Diagnosed that in VS Code's client-server architecture (Remote SSH, WSL, Dev Containers), the extension host runs remotely while the UI runs locally.
- Identified that `context.globalState.update('telemetryAnalysisCache', dump)` was executing on every 10s heartbeat and every file watcher debounce, serializing a multi-megabyte JSON cache across the SSH tunnel RPC socket.
- Identified that `state.vscdb` in `globalStorage` was watched by `fs.watch`, creating a feedback loop where `globalState.update` triggered the watcher, which called `updateTelemetry()`, which updated `globalState`.
- Identified that `currentPanel.webview.postMessage` broadcast full un-decimated `contextTimeline` turn arrays for dozens of inactive historical conversations on every update even when the dashboard tab was hidden.

**Task 2 — Isolated Local Disk Cache Persistence (`globalStorageUri`)**
- Migrated cache persistence from `context.globalState` to isolated local file storage on disk using `extensionContext.globalStorageUri` (`telemetry-cache.json`).
- In Remote SSH, `globalStorageUri.fsPath` resides entirely on the remote host filesystem. Network traffic over the SSH tunnel: **0 bytes**.
- Added automatic migration: on startup, detects legacy `telemetryAnalysisCache` in `globalState`, imports it, and purges the key via `globalState.update(..., undefined)`.
- Added atomic disk writes (`.tmp` file write + atomic `fs.renameSync`) with debounced 3-second save throttling and flush on `deactivate()`.
- Added `isCacheDirty()` tracking in `telemetryReader.js` so unchanged cycles generate zero disk writes.

**Task 3 — Selective Webview Timeline Delivery & On-Demand Loading**
- Built `prepareConversationsForWebview(conversations, selectedId)`: strips heavy `contextTimeline` arrays from all inactive conversations, delivering full 1:1 turn details strictly for the currently selected session.
- Reduced Webview IPC payload size by ~88–95% (e.g. from 1,217 KB to 169 KB).
- Added on-demand timeline loading: when a user selects a session in the dashboard whose timeline was stripped, the webview sends `{ command: 'getTimeline', conversationId }`, and the extension replies with `{ type: 'timelineData', ... }`.
- Webview caches loaded timelines locally in memory; subsequent `telemetryUpdate` messages preserve cached timelines rather than clearing them.

**Task 4 — Webview Visibility Guard & State Signature Dirty-Checking**
- Added visibility guard: `currentPanel && currentPanel.visible`. Telemetry update messages are suppressed while the dashboard panel is hidden or minimized behind other editor tabs.
- Hooked `currentPanel.onDidChangeViewState` to immediately send a fresh update when the panel is brought back into view.
- Added `computeTelemetrySignature(state)` dirty-checking: if conversation counts, active IDs, modification times, and turn totals have not changed, `updateTelemetry` exits early, suppressing redundant status bar DOM mutations, webview messages, and disk writes.

**Task 5 — Configurable Persistent Cache Setting (`antigravity.enableCache`)**
- Added `antigravity.enableCache` boolean setting (default `true`) to `package.json` with configuration change listener in `extension.js`.
- Added interactive QuickMenu toggle: `$(archive) Persistent Startup Cache: Enabled / Disabled`.
- When disabled, immediately cleans up any existing `telemetry-cache.json` on disk and bypasses disk writes, ensuring fresh on-demand SQLite parsing.

## 2026-10-11 — Phase 4: Antigravity IDE & Multi-Root Telemetry Support (Issue #1)

**Task 1 — Host-Aware Installation Discovery & User Configuration**
- Added `getInstallationRoots(preference, hostEditor)` resolving `%USERPROFILE%\.gemini\antigravity-ide` (`ide`) alongside `%USERPROFILE%\.gemini\antigravity` (`extension`), with auto-detection of the active editor to eliminate cross-environment clutter.
- Added `antigravity.dataSource` configuration (`auto`, `ide`, `extension`, `both`) to `package.json` with an interactive switch picker in the QuickPick status menu.
- Unified multi-root directory discovery with deduplication by conversation modification timestamp.

**Task 2 — Antigravity IDE State Store Catalog Extraction (`state.vscdb`)**
- Located IDE session summaries in `%APPDATA%\Antigravity IDE\User\globalStorage\state.vscdb` under key `antigravityUnifiedStateSync.trajectorySummaries`.
- Built Base64 + Protobuf decoder (`parseVscdbTrajectorySummaries`, `getVscdbSummaries`) extracting conversation UUIDs, titles, step counts, timestamps, and workspace mappings.
- Added file modification and size caching (`vscdbCache`) to prevent redundant `sqlite3` queries on heartbeats.

**Task 3 — In-DB Self-Description Fallback for Live Sessions**
- Resolved live/in-flight session visibility before disk catalog commits.
- Decoded `<id>.db`'s `trajectory_metadata_blob` (`id = 'main'`, Tag 1 $\rightarrow$ Tag 7) for workspace URIs.
- Decoded `<id>.db`'s `steps` table (`idx = 0`, Tag 19 $\rightarrow$ Tag 2) for initial prompt/title fallback.
- Prevented active conversations from being flagged as ghost chats or filtered out by workspace scoping.

**Task 4 — Multi-Root File Watchers & Zero-Residue Deletion**
- Updated `extension.js` to watch conversation directories across all detected roots and `state.vscdb` in `globalStorage`.
- Enhanced `deleteConversation()` with root discovery (`findRootForConversation`) ensuring all 7 storage layers are cleaned up across the correct installation directory.

**Task 5 — Transient Planner V-Dip Filtering & Compaction Qualification**
- Diagnosed single-turn transient context notches in Antigravity IDE caused by intermediate planner execution boundaries where tool outputs are temporarily pruned.
- Added reconciliation in `telemetryReader.js` (`contextTimeline`) to distinguish transient dips that rebound within 2 turns from sustained session compactions that reset working memory near ceiling.
- Added Section 1c to `scripts/self-check.js` validating transient notch filtering vs. true compaction detection (177 tests total).

**Task 6 — Forced Un-Cached Manual Refresh & UI Fluctuation Stability**
- Added `{ force = false }` option to `readAllTelemetry()`, bypassing `entry && !changed` to force a complete re-read from SQLite and recalculate stats from scratch.
- Connected dashboard `refresh` command and `antigravity.refresh` command to trigger `updateTelemetry({ force: true })`.
- Factored live `-wal` modification time in conversation sorting (`Math.max(stat.mtimeMs, walStat.mtimeMs)`) to prevent in-flight sessions from fluctuating in list order.
- Guarded status bar tooltip/color updates and dashboard SVG chart re-renders against identical payloads, eliminating hover flickering.

**Task 7 — Open VSX Registry Distribution**
- Registered namespace `HarshMann` on [Open VSX](https://open-vsx.org/extension/HarshMann/antigravity-telemetry) and published `.vsix`.
- Added Open VSX installation instructions and status badges to `README.md` and release workflow commands to `AGENTS.md`.

---

## 2026-10-11 — Phase 3: UX Polish, Subagent Decoding & Startup Acceleration

**Task 1 — On-Demand Manual Refresh in Visual Dashboard**
- Added header `#refreshBtn` with interactive states (`idle`, `syncing`, `updated`) and tactile active feedback (`active:scale-95`).
- Communicates via `vscode.postMessage({ command: 'refresh' })` to trigger immediate telemetry reload.
- Synchronous animation handling with spinning SVG icon, disabled spam prevention, and 3-second fallback safety timer.
- Responsive layout collapses gracefully to icon-only on narrow split views.

**Task 2 — Subagent Role Decoding & Hierarchy Presentation**
- Decoded protobuf `raw_summary` records (`Tag 17 → Tag 8 → Tag 2`) across both JSON and delimiter catalog fallback paths to extract genuine subagent task roles (e.g. `Icon Designer`, `Research Assistant`), eliminating generic "Untitled Conversation" labels.
- Added interactive collapsible toggle (`▼ Collapse` / `▶ Expand`) to the subagent breakdown card in the detail view with smooth overflow containment.
- Extended delimiter fallback parser with full subagent field extraction parity (`parent_conversation_id`, `nesting_depth`, `agent_name`, `killed`, `HEX(raw_summary)`).

**Task 3 — Branding & Asset Polish**
- Embedded official high-resolution `media/icon.png` into the webview tab title and header brand badge.
- Added transparent squircle masking preventing "box-in-a-box" double-border artifacts against dark and light themes.

**Task 4 — Instant Startup & Persistent Cache**
- Implemented `dumpAnalysisCache()` and `loadAnalysisCache()` to serialize in-memory conversation analysis and catalog summaries into VS Code's `context.globalState`.
- On extension activation, restored cached stats instantly bypass cold sqlite spawns, dropping window reload and startup scan time from **~3,500 ms to ~30–50 ms** (~98% speedup).
- Added `summariesCache` to validate `conversation_summaries.db` by `(mtimeMs, size, walSignature)`.
- Streamlined storage walks by eliminating redundant `existsSync` probes before `statSync`/`readdirSync` and sorting conversation inspection by `mtimeMs` descending (most active first).

---

## 2026-09-22 — Phase 2: Data Accuracy, Scoping, Configuration

**Task 1 — Authoritative Context, True Ceiling, No Dollar Figures**

- Decoded `root → tag1 → tag9 → tag10` (`tag1` = live context tokens, `tag4` = per-model ceiling), with a per-row fallback to `fresh + cached` / 255k for legacy chats.
- Context fill %, headroom, peak % and the chart guideline now read the decoded ceiling instead of a hardcoded 255,000.
- Compaction detection became ground truth — a drop between consecutive context values, with an exact drop size, replacing the `totalInput < prevContext - 10000` heuristic.
- Removed all estimated-cost math and UI (`estimatedCost`, `costSaved`, the cost pill, "Saved: $…"); surfaced `thinkingRate` on the Model Output KPI.
- _Review finding:_ `peakContext` / `minContext` only tracked decimated (sampled) turns, under-reporting the peak on 4 of 21 real chats (worst 1,168 tokens). Now tracked on every turn.

**Task 2 — Workspace Scoping**

- New `antigravity.workspaceFilter` (`current` | `all`, default `current`); `parseWorkspaceInfo()` decodes `workspace_uris` into native paths plus a display name.
- Active chat, history picker and delete picker all scope to the visible workspace, so another project's chat cannot hijack the status bar. The dashboard gained a scope dropdown, per-row badges and scope-aware headers/KPIs.
- _Review finding:_ the dashboard filtered by workspace **folder name** with a substring test — a renamed folder showed 0 chats, and a workspace named `b` matched all 21. Both surfaces now share one path-prefix predicate (`conversationMatchesWorkspace`).

**Task 3 — Subagent Organization**

- Subagents are **nested, never hidden**: a parent gets a collapsed drawer (`▾ 🤖 3 subagents · 165.0k tok · 0.6 MB`) that expands to the child rows, plus an "Unattached Subagents" group for children whose parent has no local data.
- A transient header view chip (`All · Chats · Subagents`) replaces a persistent setting, so the view cannot be left filtered by accident.
- Tab 1 gained a rolled-up card (`Parent + Subagents = Total`) and a 3-tier breadcrumb (link / text+note / unavailable).
- `selectActiveConversation()` prefers a human chat, so a background worker finishing later cannot drive the footer.

**Task 4 — Configuration & Failure Visibility**

- New `antigravity.sqlitePath`, with a "Set Path" prompt reachable from the status bar, the error toast and the QuickPick menu.
- `getSqliteBinary()` returns `null` instead of a bare `'sqlite3'` string, so a missing CLI is now visible: `$(error) Antigravity: sqlite3 missing` with an error-coloured status bar. The warning fires once and re-arms after recovery.
- Removed bulk ghost purge to prevent accidental deletion during SQLite lock or catalog sync; individual per-chat deletion with full confirmation remains available.

**Follow-ups**

- Dual-layer chart: the cached series is clamped to the context series so the emerald area can never render above the blue line; tooltip percentage capped at 100% (raw token counts stay exact).
- Webview view-state stability: background polling no longer clobbers the user's workspace scope or selected chat, and `chatSelect` retains a selection outside the current filter.
- Subagent UI polish: descriptions truncated cleanly to 36 chars with hover tooltips, badges adjusted to prevent layout clipping, and table rows de-cluttered.
- Responsive single-scroll layout: pinned header (`shrink-0`) and responsive list fill (`flex-1 min-h-0`), removing dual-scrollbars on Tab 2.
- 1:1 timeline fidelity & proportional chart scaling: removed artificial decimation stride so every turn is preserved 1:1 (~70 KB per chat); scaled SVG chart X-axis strictly by turn progress (`pt.turn`), eliminating visual horizontal distortion between early and late compaction cycles.

---

## 2026-09-21 — Phase 1: Speed, Honest Deletion, Offline Styling

**Performance**

- Per-conversation analysis cache keyed by `(mtimeMs, size, walSignature)`; unchanged chats cost zero `sqlite3` spawns. Incremental reads (`idx > lastIdx`) are guarded by `count(*)` / `max(idx)` so deleted rows or a rewritten table force a clean re-read.
- On-disk storage sizes TTL-cached (the `brain/` walk alone was 305 ms per refresh across 2,434 files).
- **Measured on a real install (21 chats, 138 MB databases, 104 MB brain): 2,953 ms → 2,028 ms cold → 30 ms warm.**
- Watchers cover the `.db` family plus `conversation_summaries.db`; polling pauses while the window is unfocused.

**Deletion Safety**

- Deletion is honest: every path is verified gone _after_ the attempt, failures are reported with reasons, and the catalog row is removed only when all files are gone — so a locked file can no longer create a new ghost chat.
- Files go to the Windows Recycle Bin by default (`antigravity.deleteToRecycleBin`); permanent deletion is opt-in. Strict UUID validation runs before any filesystem or SQL write.

**Security & Offline**

- Injected webview state is escaped (`<`, U+2028, U+2029) so a chat title cannot break out of the script block; `MarkdownString.isTrusted` is restricted to an allowlist of extension commands.
- Dashboard styling moved from a `gstatic.com` CDN script to a committed local stylesheet with a nonce-based CSP — zero network requests.

**Correctness**

- Model name now actually decodes (length-delimited fields are classified as printable strings).
- Varint overflow guard rejects the `2^64-1` sentinel instead of leaking `1.8e19` into the UI; `parseProto` stops on illegal field number 0 or out-of-bounds lengths instead of inventing tags.
- Catalog reads use SQLite `-json` mode, since `sqlite3.exe` rewrites control-character delimiters to caret notation on Windows. Chat titles fall back to `preview` when `title` is empty.
