# Antigravity Telemetry — UI & UX Enhancement Roadmap

Comprehensive UI/UX design specifications, feature proposals, and implementation guidelines for modernizing the Antigravity Telemetry extension and dashboard.

---

## 1. Vision & Core Principles

- **Zero-Token, Native Feel**: Seamlessly blend with VS Code / Antigravity IDE themes while keeping the zero-dependency, zero-network architecture.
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
    - **All Turns** (complete history)
    - **Last 30 Turns** (recent execution window)
    - **Last 10 Turns** (immediate focus)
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
    - e.g. *"8.4M tokens served from cache · 83% volume rate · Estimated 5.2x latency improvement"*.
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

## 7. Performance & Interaction Invariants (Implemented)

### 7.1 Zero-Reflow Chart Scrubbing
- **Implementation**: Native `e.offsetX` replaces `svg.getBoundingClientRect()` inside `mousemove`.
- **Impact**: Zero layout thrashing / synchronous reflows when inspecting turns at 60–120Hz.

### 7.2 O(log N) Binary Search for Timeline Points
- **Implementation**: Binary search on sorted turn X coordinates replaces $O(N)$ full-array scans.
- **Impact**: Compares <= 9 points instead of ~400 points per frame.

### 7.3 Mutation Memoization
- **Implementation**: `if (nearest === lastNearest) return;` guards all 17 DOM mutations.
- **Impact**: 95% reduction in DOM writes during scrubbing.

### 7.4 Resize Coalescing
- **Implementation**: `requestAnimationFrame` cancels and coalesces rapid `window.onresize` events into a single repaint aligned with monitor V-Sync.

---

## 8. Terminal UI/UX Standards & Subagent Context Headroom Badges

### 8.1 Terminal Box-Drawing Charset
To ensure crisp, cross-platform terminal rendering without distortion across Windows Terminal, WezTerm, Alacritty, and tmux:
- **Borders**: Standard Unicode box characters (`┌`, `─`, `┐`, `│`, `├`, `┤`, `└`, `┘`).
- **Progress Bars**:
  - Ambient Statusline: Block glyphs `▰▰▰▱▱▱` with ANSI emerald/amber/red progression.
  - Diagnostic Card: Shaded blocks `████░░░░` with fixed 36-column alignment.
- **Visual String Length**: Must strip ANSI codes (`\x1b[...m`) before calculating line padding (`padLine`), preventing jagged box borders.

### 8.2 Subagent Context Headroom Badges
- **Visual Pill**: `[ 42.1k / 256k · 16.4% ]`
- **Location**:
  - **CLI Diagnostic Report**: Rendered directly next to subagent branch indicators (`└─ 🤖 DeepCoder [RUNNING] [ 42.1k / 256k · 16.4% ]`).
  - **Webview Subagents Drawer**: Added to each subagent row (`subHeadroomBadge`) with cyan border styling (`bg-cyan-500/15 text-cyan-300 border-cyan-500/30`).
- **Value**: Instantly informs developers when a child subagent is about to hit its working ceiling, preventing unexpected worker termination.

### 8.3 Quota & Reset Timer Pill
- **Visual Pill**: `⏳ Quota: 74% (resets in 42m)`
- **Location**:
  - **Statusline**: Integrated into the single-line powerline footer.
  - **CLI Report**: Prominently displayed under the Hero Context Health Bar.
  - **Webview Header**: `#quotaBadge` alongside `#diskBadge` in the Overview Card.
