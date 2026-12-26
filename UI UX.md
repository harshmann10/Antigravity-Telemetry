# Antigravity Telemetry — UI & UX Enhancement Roadmap

Comprehensive UI/UX design specifications, feature proposals, and implementation guidelines for modernizing the Antigravity Telemetry extension and dashboard.

---

## 1. Vision & Core Principles

- **Zero-Token, Native Feel**: Seamlessly blend with VS Code / Antigravity IDE themes while keeping the zero-dependency, zero-external-network architecture (local disk + `127.0.0.1` loopback LS RPC only).
- **Actionable Telemetry**: Transform raw token metrics into immediate actionable insights (context limits, prompt cache savings, disk consumption).
- **Zero-Residue Safety**: Maintain strict Recycle Bin protection and file-locking safety across all storage management interactions.
- **CSP & State Invariants**: Strictly adhere to nonce-based CSP (no inline event handlers) and prevent background polling from clobbering active user UI state.

---

## 2. Category 1 — Visual Polish & Native VS Code Integration

### 1.1 Full VS Code Theme Adaptability
- **Current State**: Uses Tailwind dark-mode classes with semi-hardcoded zinc palette colors (`bg-zinc-900`, `text-zinc-300`, `border-zinc-800`).
- **Proposed Enhancement**:
  - Bind surface, background, and text colors to standard VS Code CSS custom properties:
    - Background: `var(--vscode-editor-background)`
    - Panel / Card Surface: `var(--vscode-sideBar-background)` or `var(--vscode-editorWidget-background)`
    - Hover States: `var(--vscode-list-hoverBackground)`
    - Borders: `var(--vscode-widget-border)` / `var(--vscode-contrastBorder, rgba(255,255,255,0.08))`
    - Primary Text: `var(--vscode-editor-foreground)`
    - Muted Text: `var(--vscode-descriptionForeground)`
  - Ensures clean rendering across Dark+, GitHub Dark, Monokai, Solarized, and Light themes.

### 1.2 Glassmorphic Sticky Header
- **Proposed Enhancement**:
  - Add `backdrop-blur-md` and semi-transparent surface background (`rgba(var(--bg-rgb), 0.85)`) to the top control header (Workspace selector, search, session dropdown, refresh, tab switches).
  - Keeps controls permanently accessible while allowing the timeline and card list to slide smoothly beneath without layout jitter.

### 1.3 Live Execution Pulsing Indicator
- **Proposed Enhancement**:
  - For actively running CLI or IDE chats (`CASCADE_RUN_STATUS_RUNNING` or `not_fully_idle`), display a breathing emerald indicator (`animate-pulse`) on:
    - Session list item cards.
    - QuickPick history rows (`$(sync~spin)` / `$(pulse)`).
    - Session Detail view header badge.

---

## 3. Category 2 — Timeline Chart & Turn Analytics Upgrades

### 3.1 Visual Compaction Event Markers
- **Current State**: Compactions are flagged in hover tooltips, but the chart line only shows a sudden drop.
- **Proposed Enhancement**:
  - Draw vertical dashed drop-lines directly on the SVG canvas at compaction turn coordinates.
  - Render an interactive compaction badge at the drop point: e.g. `⚡ -120k compacted`.
  - Hovering the marker highlights the pre- and post-compaction context delta.

### 3.2 Series Visibility Toggles
- **Proposed Enhancement**:
  - Add interactive toggle pills above the chart to toggle individual series:
    - 🔵 **Context Trajectory & Ceiling** (`pt.input`)
    - 🟢 **API Prompt Cache Read** (`pt.cached`)
    - 🟣 **Model Output & Thinking** (`pt.output` / `pt.thinking`)
  - Enables deep inspection of isolated metrics without visual clutter on long runs.

### 3.3 Dynamic Zoom & Mini Scrubber (100+ Turn Sessions)
- **Proposed Enhancement**:
  - For long trajectories (50–200+ turns), add a view range toggle:
    - **Since Compact** (active post-compaction window)
    - **Last 25 / 50 / 100 / 250 Turns** (recent execution windows)
    - **All Turns** (complete history)
  - Prevents data point crowding on compact screens and improves SVG hover hit accuracy.

---

## 4. Category 3 — Session History, Sorting & Storage Management

### 4.0 Dropdown Optgroup Organization & Origin Badges (Implemented in v1.2.0)
- **Session Dropdown (`#chatSelect`)**:
  - Dynamically separates entries into `<optgroup label="Editor Sessions">` and `<optgroup label="CLI Terminal Runs">` when multiple sources are detected, preventing short terminal commands from cluttering the primary selector.
- **Permanent Origin Badges**:
  - Displays distinct color-coded badges across the session list and detail view:
    - 🟢 `CLI` (emerald): Sessions created via the Antigravity CLI (`agy`).
    - 🔵 `IDE` (cyan): Sessions originating from the Antigravity IDE / editor environment (`~/.gemini/antigravity`).

### 4.1 Multi-Factor Session Sorting
- **Current State**: Sessions are strictly ordered by last-modified timestamp (`mtime`).
- **Proposed Enhancement**:
  - Add a Sort dropdown / toggle in the "All Sessions" view:
    - 🕒 **Most Recent** (default)
    - 💾 **Largest Disk Size** (immediately exposes disk hogs)
    - 🪙 **Highest Token Usage** (highlights most computationally intensive sessions)
    - 🔢 **Step / Turn Count** (distinguishes short tasks from deep pair programming sessions)

### 4.2 Interactive Disk Cleanup Assistant (Batch Deletion)
- **Current State**: Deletions occur one conversation at a time via individual trash buttons.
- **Proposed Enhancement**:
  - Dedicated "Disk Cleanup" modal accessible from the header:
    - Filter criteria: *Older than 7 / 14 / 30 days*, *Unattached orphans*, or *Sessions > 25 MB*.
    - Multi-select checkboxes with "Select All" toggle.
    - Live summary: `X sessions selected · Y.Z MB will be moved to Recycle Bin`.
    - Safety confirmation executing batched `deleteConversation` calls.

### 4.3 Keyboard Navigation Shortcuts
- **Proposed Enhancement**:
  - `/` — Focus search input instantly.
  - `Esc` — Clear search / close active modals.
  - `Alt+1` / `Alt+2` — Switch between *Session Detail* and *All Sessions* views.
  - `r` — Trigger manual sync/refresh.

---

## 5. Category 4 — Token Economics & Efficiency Insights

### 5.1 "Cache Savings" ROI Card
- **Proposed Enhancement**:
  - Highlight the exact performance and cost benefits gained from Gemini prompt caching:
    - Superseded in Post-v1.3.0 Overhaul (Section 10.3 / 11.2) by real **Cache Economics** (`Read Savings`, `Write Premium`, `Net Cache Value`) and warm vs. lifetime hit %.
  - Displays cumulative cache efficiency across the selected workspace.

### 5.2 Context Ceiling Proximity Warnings
- **Proposed Enhancement**:
  - When active session context exceeds **85%** of the 256k token ceiling:
    - Shift Context Window KPI badge to amber (`>85%`) or rose (`>95%`).
    - Display warning banner: *"Approaching memory compaction threshold (~15k tokens headroom remaining)"*.

---

## 6. Category 5 — Subagent & Background Worker Visuals

### 6.1 Subagent Delegation Turn Marker
- **Proposed Enhancement**:
  - In the "Subagents & Background Workers" detail card, display the exact turn when each subagent was invoked by the parent chat (e.g. *Spawned at Turn #14*).
  - Helps users trace why and when the parent assistant delegated the task.

### 6.2 Lifecycle Status Tags
- **Proposed Enhancement**:
  - Add clear status indicators on subagents:
    - `Active` (worker currently running)
    - `Completed` (turn finished)
    - `Orphan` (parent chat missing or unattached)

---

## 7. Technical Implementation Checklist & Invariants

When implementing any of the above improvements, all existing project invariants must be strictly preserved:

1. **Nonce CSP Compliance**:
   - Never add inline `onclick`, `onchange`, or `oninput` attributes.
   - All interactive controls must be bound via DOM element listeners in `bindEvents()`.
2. **State vs. Polling Isolation**:
   - Never overwrite user view state (`currentWorkspaceFilter`, `selectedId`, `collapsedSubagents`, sort preferences) during routine 10s background `telemetryUpdate` messages.
3. **Dual-Layer Chart Clamping**:
   - `visualCached` must remain clamped to `Math.min(pt.cached || 0, pt.input || 0)` to prevent SVG overflow above the context area.
4. **CSS Generation & Packaging**:
   - If introducing new Tailwind classes, run `npm run build:css` to update committed `media/dashboard.css`.
   - Run `node scripts/self-check.js` to ensure 100% test pass rate across all suites.

---

## 8. Performance & Interaction Invariants (Implemented)

### 8.1 Zero-Reflow Chart Scrubbing
- **Implementation**: Native `e.offsetX` replaces `svg.getBoundingClientRect()` inside `mousemove`.
- **Impact**: Zero layout thrashing / synchronous reflows when inspecting turns at 60–120Hz.

### 8.2 O(log N) Binary Search for Timeline Points
- **Implementation**: Binary search on sorted turn X coordinates replaces $O(N)$ full-array scans.
- **Impact**: Compares <= 9 points instead of ~400 points per frame.

### 8.3 Mutation Memoization
- **Implementation**: `if (nearest === lastNearest) return;` guards all 17 DOM mutations.
- **Impact**: 95% reduction in DOM writes during scrubbing.

### 8.4 Resize Coalescing
- **Implementation**: `requestAnimationFrame` cancels and coalesces rapid `window.onresize` events into a single repaint aligned with monitor V-Sync.

---

## 9. Terminal UI/UX Standards & Subagent Context Headroom Badges

### 9.1 Terminal Box-Drawing Charset
To ensure crisp, cross-platform terminal rendering without distortion across Windows Terminal, WezTerm, Alacritty, and tmux:
- **Borders**: Standard Unicode box characters (`┌`, `─`, `│`, `├`, `└`), migrating the diagnostic report card to an **open-right layout** (`┌── Title ──────` and `│ content`) per `NEXT_RELEASE_PLAN.md` §7 so emoji rendering never misaligns a right wall.
- **Progress Bars**:
  - Ambient Statusline: Block glyphs `▰▰▰▱▱▱` with ANSI emerald/amber/red progression.
  - Diagnostic Card: Shaded blocks `████░░░░` with fixed 36-column alignment.
- **Visual String Length**: Must strip ANSI codes (`\x1b[...m`) before calculating line padding (`padLine`), preventing jagged box borders.

### 9.2 Subagent Context Headroom Badges
- **Visual Pill**: `[ 42.1k / 256k · 16.4% ]`
- **Location**:
  - **CLI Diagnostic Report**: Rendered directly next to subagent branch indicators (`└─ 🤖 DeepCoder [RUNNING] [ 42.1k / 256k · 16.4% ]`).
  - **Webview Subagents Drawer**: Added to each subagent row (`subHeadroomBadge`) with cyan border styling (`bg-cyan-500/15 text-cyan-300 border-cyan-500/30`).
- **Value**: Instantly informs developers when a child subagent is about to hit its working ceiling, preventing unexpected worker termination.

### 9.3 Quota & Reset Timer Pill
- **Visual Pill**: `⏳ Quota: 74% (resets in 42m)`
- **Location**:
  - **Statusline**: Integrated into the single-line powerline footer.
  - **CLI Report**: Prominently displayed under the Hero Context Health Bar.
  - **Webview Header**: `#quotaBadge` alongside `#diskBadge` in the Overview Card.

---

## 10. Dashboard Overhaul Spec — Keep / Cut / Consolidate / Add *(Post-v1.3.0)*

Target: make [dashboardHtml.js](file:///g:/web%20dev/antigravity-telemetry/dashboardHtml.js) high-signal in wide VS Code/IDE tabs **and** narrow (`< 340px`) Antigravity 2.0 Sidecar panes (via standard CSS `@container pane` in `media/tailwind-input.css`), eliminating duplicate and low-value telemetry cards.

### 10.1 What to Keep
- **Dual-Layer SVG Context Timeline** (signature trajectory + clamped cache area + compaction markers).
- **Subagents & Background Workers Drawer** (role decoding, tree collapse, headroom badges) upgraded with **model badge + cost + cache savings + live status propagation (`•••`, `!`, `?`, `●`)**.
- **7-Layer Recycle Bin Deletion & Batch Cleanup Modal**.
- **Multi-Root (`App / IDE` & `CLI`) & Workspace Filtering** (`window.sidecar.getWorkspaceUris()` in 2.0 + `vscode.workspace` in IDE).

### 10.2 What to Cut or Demote
- **Remove Redundant Context Health Bar**: `#activityCard` currently duplicates context % & headroom already shown in the Overview Card.
- **Remove Guessed Activity Percentages & Raw Count Trivia**: Drop the unbacked 5-segment progress bar (`Prompts / Replies / Files / Cmds / Images`), `0.0 turns/prompt`, `Commands: N`, `Images: N`, `Min context`, `Avg/turn`, and `~X.Xx speedup` gimmick.
- **Demote `Files Touched`**: Replace the always-prominent two-column file card with a compact collapsible pill (`Files (N) ▾`) that keeps click-to-open (`openFile` / `toggleAuxPane`) accessible without crowding the main view.
- **Move Filter Chips Out of Global Header**: Move `All / Chats / Subagents` into the `Sessions` tab so the top bar stays clean.

### 10.3 What to Consolidate & Add
- **Single Hero Overview Card**: `Context Window` (fill %, headroom, observed/tag-4 ceiling) + `Cache %` (**Session Lifetime %** alongside **Warm Window %** and live **Last-Turn % with `↑`/`↓`/`-`/`warming`/`switch` trend**) + `Est. Cost / Net Cache Saved` + **Speed & Latency (`effTps` weighted tok/s + Median `p50` `TTFT`, `—` in Tier 3)** + `Live Quota Pools` (from local `language_server` `RetrieveUserQuotaSummary`, independent of CLI) + one composition bar.
- **Cache, Performance & Model Forensics**:
  - **Global Split**: **Recent / Active Chats** vs. **All-Time / Dead Chats** (plus **Global Analytics** tab with `Today / 7D / 30D / All Time` stacked volume + `>90d` heatmap).
  - **Per-Model Lineages**: Separate metrics per model in multi-model / Orchestrator chats (`switch` / `warming` labels) + independent **Cache TTL** timers.
  - **Miss Attribution, Context Hogs & Speed Filters**: Tag cache busts (*SKILL.md*, tool change, harness message, compaction, model switch, TTL expiry) + **Top 8 Context Hogs** + **Base vs. Active Turn Growth** + **Compaction ROI** + per-turn **TTFT & gated `decodeTps` tooltips** (`streamMs >= 500 && (responseTokens >= 150 || thinkingTokens === 0)`) + quick anomaly chips (*Compaction*, *Low Cache*, *Slow TTFT*) + **PNG/SVG Export**.

---

## 11. Global Token Usage Graph & Separated Cache Intelligence *(Post-v1.3.0)*

### 11.1 Global Time-Period Usage Graph (`Today` | `7D` | `30D` | `All Time`)
- **Location**: Dedicated **`Global`** tab (alongside `Detail` and `Sessions`) or responsive top-level Analytics view, scoped by the active Workspace and Source (`Auto` / `All` / `App & IDE` / `CLI`) selectors.
- **Visual Design**:
  - **Stacked SVG Bar Chart** per day (or week for `All Time`, switching to a daily calendar heatmap over `> 90` days), stacking **Uncached Input** (blue), **Cache Read** (emerald), and **Output + Thinking** (purple/amber) with hover tooltips showing exact token totals, period cache %, and session count.
  - **Interactive Drill-Down**: Clicking any day bar filters the `Sessions` list to conversations active on that date.
  - **Period Summary Strip**: Period total tokens, period cache hit/volume rate, active sessions count, and Model / Workspace / Session rankings.
- **Data & Bandwidth Invariants**:
  - Backed by a compact per-chat `dailyBuckets` map (`YYYY-MM-DD -> { fresh, cached, output, calls }`) in `telemetryReader.js` keyed by each turn's local date from `steps.metadata` (Tier 1/2, via `last_step_index + 1`) or JSONL `created_at` (Tier 3), falling back to conversation `mtimeMs` only when a turn has no timestamp, without bypassing `prepareConversationsForWebview()` stripping (`AGENTS.md` §2B).
  - Deduplicate parent + child subagent rollups (with an *Include Subagents* toggle) and clearly label All-Time totals as saved sessions on disk (since 7-layer deletion removes deleted DBs).

### 11.2 Separated Cache Intelligence (Dead/All-Time vs. Recent/Warm)
- **Global Header Split**:
  - Show **Recent / Active Cache %** (active workspace or last `7D`) separately from **All-Time / Archived ("Dead") Chats**, preventing old finished chats from distorting live caching performance.
- **Per-Chat Cache Split (Lifetime vs. Warm vs. Live Last-Turn)**:
  - Display **Session Lifetime %** alongside **Warm / Recent Window %** (excluding cold Turn #1 and compaction misses) and **Last-Turn %** (fluctuating live on every turn as the user chats, with same-lineage `↑` / `↓` / `-` trend, `warming` on Turn #1, or `switch` on model change).
- **Model-Aware Cache Freshness Timer** *(inspired by `antigravity-context-monitor`)*:
  - Live elapsed timer since last model turn with model-appropriate thresholds (5-min TTL countdown for Claude ephemeral caching vs. hot/warm/cold window for Gemini implicit caching).

---

## 12. Antigravity 2.0 Side-Pane & Unified Makeover Specifications *(Post-v1.3.0)*

### 12.1 Cross-Host Theme & Container Query Responsiveness
- **Semantic Theme Tokens**: Map `--vscode-*` variables inside VS Code/IDE and Antigravity's `--background`, `--card`, `--foreground`, `--muted-foreground`, `--border`, `--primary`, and `--font-family` inside Antigravity 2.0 sidecar iframes.
- **Live Light/Dark Sync**: Use a `MutationObserver` on `document.documentElement` (`style`) to detect host theme luminance and set `data-theme="dark" | "light"` automatically.
- **Narrow Side-Pane Adaptation (`@container pane`)**: Written in plain CSS inside `media/tailwind-input.css` (keeping Tailwind `3.4.17` with zero plugins); collapses multi-column KPI grids, header chips, and charts gracefully below `340px` while retaining full split-window / editor-tab density in VS Code.

### 12.2 Context Attribution, Live Status & Sidecar Interactions
- **Context Breakdown & Loaded Skills**: Separate active window context into **Initial Base / Compaction Summary** vs. **Active Turn Growth** (`+X.Xk tok`), list `SKILL.md` files loaded in the active window, and highlight **heaviest incoming tool-return payloads** (e.g., `read_file 45 KB`) plus mid-session **model-switch markers**.
- **Live Status & Subagent Propagation**: Render animated thinking dots (`•••`), permission wait badges (`!`), question wait badges (`?`), and unread completion dots (`●`), propagating subagent wait/active states to parent cards and workspace tabs.
- **Live Quota Gauges**: Display Gemini, Claude/GPT, and Argon `5h` / `weekly` quota pools from `RetrieveUserQuotaSummary` with active-pool highlighting and client-side `resetTime` countdowns.
- **Read-Only + Cleanup Scope**: Keep observability and 7-layer Recycle Bin deletion as the focus (no `/compact`, Auto-Compact, or Undo Compact buttons).
- **Non-Intrusive `--doctor` Warning Banner**: Hidden when all runtime contracts pass; appears as a compact sticky notice only if an Antigravity update breaks an expected LS RPC or schema field.

---

## 13. Implementation Status & Next Sidecar-Adaptive Pass

### Implemented in Modular Rewrite (`ui/markup.js`, `ui/client.js`, `dashboardHtml.js`, `media/tailwind-input.css`)
- **Keep / Cut / Consolidate**: Removed `#metaCacheSpeedupPill` (`~1.0x`), removed `#activityCard`'s duplicate guessed 5-segment progress bar (`segPrompts`..`segFree`), demoted codebase files to the compact searchable `#actFilesDrawer`, moved `#subagentChipGroup` into the `Sessions` tab, removed `#listAnomalyFilter` (`All Health`) and non-functional webview `SVG`/`PNG` export buttons, removed redundant `#activePill` from the Overview hero card (kept `ACTIVE` badge in `Sessions`), polished native `<select>` controls via CSS `appearance: none` + theme-matched chevrons, and consolidated Context Gauge + Economics + active-window Warm Cache + Pace (`tok/s` & `TTFT`, falling back to `Avg Out/turn` + `turns`) + **`5h` & Weekly Quota** into one Hero card.
- **Analytics & Cache Breaks**: Added `Analytics` tab (`Today` / `7D` / `30D` / `All Time` using local calendar dates from per-turn `steps.metadata` / JSONL `created_at` timestamps with `mtimeMs` fallback, **Subagents ticked by default**, crisp `Total Tokens` / `Cache Hit %` / `Turns / Sessions` / `API Equiv. Cost` summary cards, prorated period `estCost`, stacked SVG chart with direct bar totals/baseline date ticks + `#analyticsChartReadout` Peak/hover bar + `#analyticsDailyList` clickable daily breakdown grid + `>90d` heatmap, day click drill-down, Model/Workspace/Session rankings), streamlined **`Cache Breaks & Models`** (single-source totals in header, Hero `post-compact miss(es)` pill with top cause/cost on hover, compact multi-cause `#cacheBreakReasons` pills only when `> 1` cause exists, per-model cached/fresh bars with `bg-cyan-500/20` track, `% cache` & `In`/`Cached`/`Out` splits, `Recent`/`Largest` clickable breaks with `tsMs`/`idleGapSec`/`confidence`/`wastedCost` and auto-expanding range, and collapsed-by-default `#cacheSurvivalDetails` shown for `>= 5` idle gaps with live `Now:` timer — redundant `#cacheBreakInsight` amber banner removed), hybrid vertical-gradient SVG timeline with amber zero-cache/partial-dip dots and `(outside top/recent list)` tooltip fallback, conditional `#cacheChangeNote` gated on actual miss/drop, `Out` scaled separately, `Since Compact` / `25` / `50` / `100` / `250` / `All Turns` range selector, model-switch markers, persistent `#degradedBanner`, **`Mask`** privacy shield (blurring titles, `#chatSelect`, `#convList`, `#analyticsRankings`, `#subagentBreadcrumb`, workspaces, subagents, file paths), sequential `Batch Clean` (`Select Ghosts` scoped to visible filtered sessions + OS-aware `Recycle Bin`/`Trash` modal & `#actionStatusBanner`), and active-window Warm Cache (`Warm` / `Cooling` / `0% · Cold`, using `s.lastTurn.tsMs` with `mtimeMs` fallback).
- **Host Integration**: Added `--ag-*` semantic theme variables, `MutationObserver` `syncTheme()`, `@container pane` breakpoints, and `window.sidecar` transport adapter.

### Implemented in Sidecar-First Ergonomics & Light-Theme Pass (v1.3.0) *(Completed)*
1. **Auto-Follow Sidebar Chat**: Read `window.sidecar?.conversationId` (and URL query `conversationId`, with an optional lock toggle) in Sidecar mode so the pane tracks the open chat automatically without relying on the dropdown.
2. **Header Chrome & Narrow Collapse**: Keep the `⚙` toggle button (`#filterDrawerBtn`) **always visible** at every width — starting **collapsed** on narrow panes (`<= 420px`, e.g., Aux Pane) and **expanded** on wide panes (`> 420px`, e.g., `SIDECAR_UI_ENTRYPOINT_SIDEBAR` & editor tabs); default `#forensicsAccordion`, `#contextBreakdownAccordion`, and `#actFilesDrawer` collapsed on narrow panes so Hero Context + Economics + Quota + Trajectory sit cleanly above the fold. Include Sidecar-only `#updatePill` (next to `#extVersionBadge`) and `#checkUpdateBtn` (inside `#filterControlsRow`, hidden in VS Code webview).
3. **Light-Theme Contrast, Chart Guides & Keyboard Polish**:
   - Remap pastel `.text-*-300` / `.text-*-400` badges and metrics to darker `-600` / `-700` shades inside `[data-theme="light"]` in `media/tailwind-input.css`.
   - Dynamically size `#analyticsChartSvg` (`viewBox="0 0 ${W} 176"` without `preserveAspectRatio="none"`, re-rendered in `window.onresize`, with narrow-pane bar/gap floors `bw >= 2`, `gap >= 1`), keep start/end labels in HTML (`#analyticsAxisFooter`), and add faint `50%` / `75%` horizontal Y-reference guides on `#timelineSvg`.
   - Add `Escape` / backdrop-click close on `#deleteModal`, `/` shortcut to focus `#searchInput`, and `Enter` / `Space` activation on `.file-item-clickable` rows.
   - Surface decoded `tag 9 → tag 10 → tag 3` Context Composition breakdown, wire `agentapi get-conversation-metadata` title fallback + observed ceiling fallback, and unify `scripts/self-check.js` DOM mocks.
