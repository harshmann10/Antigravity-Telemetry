# Antigravity Telemetry — Next Release Plan

> **Status**: P0/P1 items below were implemented in **v1.3.2** (2026-12-26, part of the v1.3 refactor). P2 items remain deferred. CLI-specific overhaul details continue to live in [`CLI_PLAN.md`](./CLI_PLAN.md). Shipped history lives in [`CHANGELOG.md`](./CHANGELOG.md) and [`DEV_CHANGELOG.md`](./DEV_CHANGELOG.md).

## Scope rules for this cycle

**In scope**: correctness fixes for the staged cache-breaks UX, per-turn timestamps, time-aware cache diagnostics, degraded-mode visibility, LS/Sidecar hardening, and the recommended dashboard/CLI improvements listed below.

**Explicit non-goals (do not implement this cycle)**:
- Any `/compact` trigger, auto-compact, *Copy /compact* button, or Undo Compact (`RevertToCascadeStep`). This extension is a read-only monitor.
- Any `HANDOFF.md` / Smart Handoff / context-summary copy command.
- Inline `#usage` / `#quota` PreInvocation hook triggers and bundled `SKILL.md`.
- External/distribution features: MCP server, npm publish, `.agy-plugin/marketplace.json`, community-marketplace/awesome-list submissions, CDP title-bar injection, multi-account OAuth vault, Rust rewrite, per-chat Notes/Search.
- Bento drag-resize layout customization and shareable PNG/SVG chart export (defer; revisit only after the base is perfect).
- `agy-cockpit`-derived features (Context Breakdown modal, in-dashboard doctor drawer / Copy Fix, subagent wait badges): repo is stale/unmaintained, dropped by owner decision — do not re-add from that source.

**VS Code floor decision**: keep `engines.vscode: ^1.80.0` for now. Raising the floor alone does not fix degraded mode — the Sidecar runs on system `node`, and older Electron hosts are already covered by the Tier 2 `sqlite3` CLI path. The fix is a persistent in-dashboard degraded banner (below). Only raise the floor later, to a *verified* VS Code version shipping Node ≥ 22.5, after checking the Node versions bundled with target Antigravity builds.

---

## P0 — Base-perfect correctness (fix before any new feature)

### 1. Cache-breaks: single source of truth in the backend (`telemetryReader.js`, `ui/client.js`)
* The staged client-side post-compaction summary (`heroCacheMissPill` / `cacheBreakInsight`) duplicates/contradicts the backend by re-implementing reasons with only `Model Switch` / `Partial Cache Drop` / `TTL / Cache Expiry`, mislabelling `Context / Tool Injection` as TTL.
* Move post-compaction aggregation into `enrichSessionAnalytics()` alongside `cacheMissForensics` and ship it as an additive field (e.g. `postCompactionMisses: { count, wastedTokens, topReason, sinceTurn }`). Client renders it verbatim; delete the duplicated client heuristic.
* Return **session totals** separately from the capped row list (e.g. `cacheMissTotals: { count, wastedTokens, wastedCost, byReason: { reason: { tokens, count } } }`). The header summary (`N breaks · X wasted · +$Y`) and the waste-by-cause strip must use totals, not the truncated union of 12 largest + 16 most recent rows. Keep the capped list (`cacheMissForensics`) only for rows/tooltip lookup.
* Regression tests: timeline with >28 misses (summary count/tokens/cost and reason percentages must equal backend totals); partial-dip turn (`cached > 0`, drop > 10k, `fresh > 2000`) labelled `Partial Cache Drop` in *both* backend and post-compaction summary.

### 2. Per-turn timestamps for `dailyBuckets` — exact join (`telemetryReader.js`)
* **Tier 1/2 join (verified locally)**: for each `gen_metadata` row, decode `Tag 1 → Tag 20` (`last_step_index`, string value) and use `last_step_index + 1` as the `steps.idx`; read that step's `steps.metadata` → `Tag 1 → Tag 1` (varint seconds) as the turn timestamp `tsMs`. Fallback when metadata/`last_step_index` is missing: zip ordered `step_type = 15` rows with `gen_metadata` rows by position. (Local reality check: 21 IDE + 8 CLI DBs match exactly; 6 IDE DBs differ by ±1 step count, which is why the exact join is primary and the zip is only a fallback.)
* **Tier 3**: parse `created_at` on `PLANNER_RESPONSE` entries in `transcript.jsonl`.
* Attach `tsMs` to timeline items in `analyzeConversation()`, `analyzeTranscriptJsonl()`, and `withLatestTimeline()` (currently `ts` is read in `enrichSessionAnalytics()` but never produced). Bucket by **local** date via `toLocalDateKey(tsMs)` — never `ts.slice(0, 10)` (UTC-date bug).
* Bump `CACHE_SCHEMA_VERSION` and backfill: cached timelines without `tsMs` must be re-analysed (or timestamp-backfilled) instead of silently keeping `mtimeMs` buckets. Note CLI DBs with `gen_metadata` count 0 (18/26 locally) never enter Tier 1/2 — they arrive via JSONL fallback, so Tier 3 timestamps must cover them.
* Remove the *"grouped by last active day"* caveat in Analytics (`ui/markup.js`) once live; keep an explicit fallback label only for chats still lacking timestamps.
* Tests: fixture DB with two planner steps on different local days (assert two buckets, correct local keys around midnight/timezone offsets); JSONL fixture with `created_at` on different days; mismatch-count fixture (gen rows ≠ step-15 rows) asserting the `last_step_index` mapping wins over positional zip.

### 3. Time-aware cache autopsy — "is cache working, when did it break, why" (`telemetryReader.js`, `ui/client.js`, `ui/markup.js`)
* Extend each `cacheMissForensics` entry with additive fields: `tsMs`, `idleGapSec` (turn ts − previous turn ts; `null` when unknown), `ttlSec` (per-family TTL below), `confidence` (`expired` | `likely` | `unknown`), `hitRateDrop` (previous cached% − current cached%), `wastedCost` (already present).
* **Reason priority** (single backend implementation): `Model Switch` > `TTL / Cache Expiry` > `Partial Cache Drop` > `Context / Tool Injection` > `Still Cold` > `Upstream / Unknown`. Partial-dip detection stays as staged (`cached > 0 && prevCached > 10000 && cached < prevCached − 10000 && fresh > 2000`); a full miss with a short gap and no visible cause is `Upstream / Unknown`, never forced into TTL.
* **Per-family TTL + confidence wording** (honest uncertainty, from `antigravity-context-intelligence` / `antigravity-usage-monitor` patterns):
  * Claude/Sonnet/Opus: `ttlSec = 300` (fixed). `idleGapSec >= ttlSec` → `expired` ("TTL expired — idle 6m12s ≥ ~5m"); gap within 60s below TTL → `likely` ("Likely TTL — idle 4m40s, near ~5m"); short gap, no cause → `unknown` ("Cache evicted? — idle 1m20s, no visible cause").
  * Gemini/GPT/other: heuristic warm windows only (warm 5m, cooling to 30m as a *display* curve in the warm pill, item 8). Never present Gemini/GPT TTL as a hard SLA; tooltip always carries *"local heuristic, not an upstream SLA"*.
  * No timestamps → `confidence: 'unknown'`, reason suffix `"(cause unknown, no timestamps)"`.
* **UI**: break rows show `Turn #N · HH:mm (relative) · idle X · reason · −tokens · +$cost`; summary tooltip itemises causes ("Cache drops: N× · X tok — mostly TTL (K), compaction (M)…"). Chart marks **both** full zero-cache misses and partial dips (amber dot/ring on the Cache curve), and hovering a break row highlights its turn while hovering a chart dip highlights/row-scrolls the break (bidirectional linking; respect `prefers-reduced-motion`). `missByTurn` tooltip must not silently miss turns truncated out of the row list — look up from the full backend misses when available, else mark "outside top list".
* Tests: gap-based confidence boundaries (just under/at/over 300s for Claude); compaction-takes-precedence over TTL; model-switch-takes-precedence over TTL; unknown-gap fallback.

### 4. Degraded-mode visibility in VS Code **and** Sidecar (`extension.js`, `sidecars/antigravity-telemetry/main.mjs`, `ui/client.js`, `ui/markup.js`)
* Replace the one-time toast / dead `engineTier === 'none'` branches with a **persistent, dismissible in-dashboard banner** driven by payload fields: `engineTier === 'jsonl-fallback'` → "Limited transcript mode — some chats, titles and deletion need SQLite. [Set sqlite3 Path]"; `catalogAvailable === false` → "Conversation catalog unreadable — titles/orphan detection limited." Sidecar already sends `engineTier`; add `catalogAvailable` and render the same banner (client currently ignores both).
* Keep the VS Code toast as a first-open nudge only; the banner is the durable surface. Respect the invariant: banner state comes from payload, never overwritten by background ticks.
* Document the Node ≥ 22.5 (`node:sqlite`) requirement vs Tier 2 `sqlite3` CLI fallback in README Compatibility (factual requirement, not a version-staging chore).

### 5. Empty / loading / stripped-state correctness (`ui/client.js`)
* `renderDetail()` early-return branch currently leaks the previous chat's `heroCacheMissPill`, `cacheBreakInsight`, `cacheBreaksSummary`, `cacheBreakReasons`, `modelLineagesList`, `cacheForensicsList`. Reset/hide all of them when no session is selected.
* When selected chat has `detailsStripped`, show "Loading breaks…" placeholder instead of "No significant cache breaks detected" until `timelineData` hydrates. Same for `modelLineagesList` (add an explicit empty state).
* Fix the missing generated utility used by break rows (`border-color/40` is absent from `media/dashboard.css`): either use the semantic `border-color` class or add the utility and rebuild CSS. Verify the built CSS actually contains every class used by the new markup/client strings.

### 6. Remove dead pipeline for deleted sections (`telemetryReader.js`, `extension.js`, `sidecars/.../main.mjs`, `ui/client.js`)
* `contextHogs` and `cacheSurvival` UI is gone but still computed, cached, counted in `hasDetails`, stripped, sent over IPC/`/api/timeline`, and re-hydrated on ticks. Remove the whole pipeline (computation, cache fields, `prepareConversationsForWebview` handling, host/Sidecar payload fields, client hydration). If a future "heaviest turns" view is wanted, it can be re-derived cheaply from `contextTimeline` on demand.
* Remove the stale `hogsAccordion` reference in the narrow-pane init collapse list.
* Tests: assert stripped payloads no longer carry `contextHogs`/`cacheSurvival`; assert self-check DOM expectations match markup IDs exactly.

### LS discovery & quota hardening (`lsClient.js`, `telemetryReader.js`)
* Probe hub candidates for connectivity instead of trusting newest-alive-PID alone; validate hub PIDs belong to a `language_server` process before trusting them (reused-PID false hits). Iterate **all** ports from `resolvePidListeningPorts(pid)` in process-scan discovery (today only port `[0]`).
* Raise/loop the `callLsRpc` candidate retry beyond the current 5-attempt cap when more candidates exist (keep a sane ceiling), so >5 stale alive-PID hubs cannot starve the live endpoint.
* Coalesce `RetrieveUserQuotaSummary` behind a 15–30s TTL + single-flight, with last-good fallback (stale badge) so 5s Sidecar polls and 10s extension ticks don't hammer loopback RPC while idle. Preserve the `updated_at`-ignoring `computeQuotaSignature()` (no poll storms).
* Keep regression tests for: Claude pool precedence (`3p-weekly` must beat `gemini-5h` in statusline, dashboard badge, and Sidecar), and quota reset countdown ticking every second without a fresh payload (both already fixed in v1.3.1 — lock them in).

### Sidecar startup & snapshot hardening (`sidecars/antigravity-telemetry/main.mjs`)
* Start listening from the disk cache first: load cache → `app.run()` → background `readAllTelemetry()`. Today `app.run()` waits for a full scan (`main.mjs:151` vs `:367`), delaying first paint.
* Wrap `app.page('/')` in `try/catch` with cached-snapshot/empty-shell fallback; never fail the response because enrichment threw.
* Make live enrichment non-blocking for first render: `getAllCascadeTrajectories()` and `fetchAgentApiMetadata()` (up to 3 sequential `agentapi` spawns) must not block initial HTML — parallelise with timeouts or defer to after first paint.
* Coalesce concurrent non-forced `computeSnapshot()` calls behind one shared in-flight promise (overlapping `/` + `/api/telemetry` polls must not duplicate scans/RPCs). *(Note: `saveSidecarCache()` is sync `writeFileSync`/`renameSync`, so same-process temp-file interleaving is not an issue; add a unique suffix only if hardening against stale leftovers.)*
* Surface `catalogAvailable` in the payload (see item 4).

### Deletion & metric alignment (`telemetryReader.js`, `extension.js`, `bin/cli.js`, `REFERENCE.md`)
* Pass `conv.rootDir` into `deleteConversation()` so catalog-only or duplicate-UUID chats never target the wrong root in `findRootForConversation()`.
* `reportDeleteResult()` must use `result.recycled` (actual outcome), not the config flag.
* Align `p50TtftMs`/`effTps` with `REFERENCE.md`: exclude `isCompacted` turns from `p50TtftMs`, require valid `ttftMs` for `effTps`, add `ttftMs <= totalMs + 10` guard. Either implement `decodeTps` or remove it from the docs — no documented-but-missing metrics.
* Fix the documented `steps.metadata` claim to match the implemented join (item 2) once live.

---

## P1 — Recommended dashboard & CLI improvements (after P0)

### 7. Cache-warmth pill + "Why it changed" note (`ui/client.js`, `ui/markup.js`)
* Warm pill with 1s-tick TTL bar/progress: `Warm · 4m left` / `Cooling · 0:45 left` / `Cold · 12m ago` / `First reply`. Per-family curves: Claude live 300s countdown; Gemini warm→cooling display heuristic; unknown family 300s. Tooltip teaches the mechanism in one line and includes warm-cache average ("Since reply 2: X% reused", excluding the cold first turn and compactions/switches — reuse `warmCacheRate` lineage math).
* Single conditional, `aria-live="polite"`, hidden-by-default **"Why it changed"** note with priority: pending compaction checkpoint → compaction (`pre → post`) → model switch (memory stayed warm vs resets) → long idle gap/cooldown → large tool injection (with byte/token size). Steady turns show nothing. This complements (does not duplicate) the post-compaction insight from item 1.
* Plain-English context tiers for the gauge status pill (`Plenty of room` → `Past halfway` → `Getting close` → `Nearly full`), keeping `HEALTHY/HIGH/CRITICAL` thresholds underneath so existing tests/behaviour stay stable.

### 8. Empirical cache-survival curve (depends on item 2 timestamps)
* 8-bin step chart (0–1m … 15m+) of hit% vs idle gap per conversation, with per-bin `n=` labels, raw warm/cold observation dots, a 5m reference line, longest-hit tick, and a **"Now"** marker (`Now · 3m12s elapsed / ~86% warm`). Excluded causes (compactions, model switches) are shown honestly in the tooltip ("Excluded: 3 compactions · 2 switches"), never silently fitted.
* Stat rows: `Calls` · `Learned TTL (per family)` · `Observed: warm ≤ … · cold ≥ …`. Ship behind the existing Cache Breaks accordion area; keep payload small (aggregate bins server-side, not per-turn arrays beyond the timeline already sent).

### 9. Quota pace & provenance polish (`lsClient.js`, `ui/client.js`, `bin/cli.js`)
* Provenance label on the badge/tooltip: `Live LS` vs `Cached Nm ago` (from `updated_at`/`stale`), reusing the existing stale suffix.
* Pace copy in tooltip/popover only (keep the badge compact): "{elapsed}% of cycle elapsed ({used}% used) · At current pace, depletes in ~{time} ({earlyBy} early)" or the safe variant "Projected ~{proj}% used by reset". Auto-hide pools the account is not entitled to; keep 5h + weekly dual-window display and per-second reset ticking.
* CLI parity: `agyt report`/`--watch` quota line reuses `selectQuotaBuckets()` precedence. (Burn-rate history/slope estimation is out of scope until timestamps + cycle anchoring from `dailyBuckets` are proven; pace-at-reset arithmetic needs no history.)

### 10. Small UI paper cuts & prefs (`ui/client.js`, `ui/markup.js`)
* Persist `currency`, `timelineRange`, series toggles (`Ctx`/`Cache`/`Out`), `listSortBy`, and `cacheBreaksSort` across reloads (host storage / Sidecar prefs file) without background ticks overwriting them.
* Files drawer: show `"Showing 120 of N — refine filter"` when truncated; clear `fileFilterQuery` on conversation switch.
* Hide `#chartTooltip` on series toggle/redraw; fix `since_compact` skipping index `0` (include the compaction turn); reset `#checkUpdateBtn` if `postMessage` throws; add `aria-pressed` to Recent/Largest toggle.
* `parseCssColorLum()`: support `#rgb`, `hsl()`, `oklch()` so light-theme detection doesn't silently fail on shorthand host colours.
* Refresh delete-modal labels live if `antigravity.deleteToRecycleBin` changes while the panel is open.
* Optional **Privacy/Screenshot Shield** toggle (mask workspace names, file paths, chat titles): recommended as a small header toggle since screenshots drive the README/social proof below. Low risk, no data-path changes.

### CLI base fixes (`bin/cli.js`)
* Keep `agyt statusline` 100% offline (<30ms, cache-only, no SQLite/RPC on the hot path) — verify warm-cache rate still renders from cache.
* Adaptive terminal width: read `stdinData.terminal_width` / `process.stdout.columns` to compact statusline/report/watch on narrow panes.
* Surface `effTps`/`p50TtftMs` in `agyt report` and `--watch` once metric alignment (item 6) lands.

---

## P2 — Deferred (documented, not committed for next release)

* **Congestion Radar**: hourly × model TTFT heatmap normalised by per-model P50 baseline ("at what time of day does it break"). Valuable and screenshot-friendly, but needs trusted timestamps (item 2) plus enough local samples; do after survival curve proves the timestamp pipeline.
* **README/presentation overhaul**: 2-column annotated screenshot table (dark/light, Hero+Breaks / Analytics / Sidecar / CLI) with feature captions, a short GIF, install-first surface table (VS Code / Sidecar / CLI), capability table, Troubleshooting FAQ, star-history chart. Do last, once the UI is final — presentation must show the shipped product, not mockups.
* **Bundled `agy-node` fallback** for machines without global `node` on `PATH` (Sidecar `sidecar.json` + CLI shims), if field reports justify it.
* **Shareable chart export / copy-image with privacy redaction**, **Bento layout customization**, **threshold notifications**: explicitly deferred per scope rules.

---

## Verification checklist (every item above)

* `node scripts/self-check.js` green, including new regression tests: post-compaction parity, truncated-totals summary, timestamp join (exact + fallback + JSONL + local-date boundaries), TTL confidence boundaries, stripped/empty-state resets, degraded banner payloads, quota precedence + ticking.
* Syntax-check all touched JS/MJS (`node --check`).
* Manual spot-checks on real local data: multi-day chat Analytics buckets; a mismatched-count DB (gen ≠ step-15) mapping; a Claude chat showing `3p-weekly` (not `gemini-5h`) in badge/statusline/Sidecar; JSONL-fallback machine/flag showing the banner in both hosts; Sidecar first paint from cache before scan completes.
* Rebuild CSS after any class changes and confirm the built stylesheet contains the new utilities (catches `border-color/40`-style misses).

---

## Reference repositories (knowledge base — no re-fetch needed)

| Repository | Adopted into this plan | Explicitly skipped / deferred |
| :--- | :--- | :--- |
| **`yuhuan-dev/antigravity-usage-monitor`** (~1.4k★) | 5-cause cache-miss attribution with idle-gap vs TTL + extra-cost; per-family TTL confidence wording; quota pace/depletion copy; honest stale/offline quota states; specific empty states | CDP title-bar/composer injection, multi-account vault, auto-`/compact`, arithmetic TTFT mean, `bufferedHint` enums; Congestion Radar deferred to P2 |
| **`souhhcong/antigravity-context-intelligence`** (~58★) | Cache-bust autopsy naming (gap vs TTL + confidence), cache-drops summary tooltip, survival curve with "Now" marker + honest exclusions, two-way list↔chart linking, `budgetMs`-bounded cold scans (already in engine) | `agy usage --json`, beta hook nudges, Auto compaction planner, shareable PNG export (deferred) |
| **`RazvanBugoi/antigravity-context-monitor`** (~37★) | Calm plain-English tiers, warm/cooling TTL pill with 1s tick, "Why it changed" single-note card, copyable conv-ID, first-class empty/unreadable states, Live/Reconnecting pill pattern | Transcript-only parsing (SQLite/protobuf stays Tier 1/2), in-app updater flow beyond existing `updateChecker.js` |
| **`subamanis/agy-cockpit`** (~15★, stale) | Nothing adopted — modal/doctor-drawer/wait-badge ideas removed by owner decision (repo unmaintained, low value for a token/context monitor; existing composition pills already cover the breakdown need) | Smart HANDOFF (non-goal), git-drift badge (already removed as low-signal), bundled `agy-node` fallback (P2) |
| **`izomondo/antimetro`** (~3★) | Sidecar preload/bridge resilience, quiet error/loading/empty-state discipline, rich rows tooltip on headline numbers, quota rings/delta presentation ideas (within existing badge), single-flight live RPC pattern | Auto-compact pin, Undo Compact, per-chat Notes/Search, Rust rewrite |
| **`Mefamex/antigravity-desktop-live-quota-mcp`** | ConnectRPC quota + `resetTime` client ticking + active-pool highlight (already shipped) | CDP DOM injection, launcher overrides |
| **`zhumengzhu/opencode-cache-hit`** | Per-model lineages, switch/warming labels, read-savings/write-premium economics, >200K pricing tiers (already shipped) | OpenCode TUI rendering |
| **`wassim-azi/agy-powerline`** | `disabled`/sentinel `reset_time` handling, payload-shape realities (already shipped) | (in `CLI_PLAN.md`) quota pace history, `terminal_width` (now P1) |
