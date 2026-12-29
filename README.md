<p align="center">
  <img src="./media/icon.png" width="92" height="92" alt="Antigravity Telemetry Logo" />
</p>

<h1 align="center">Antigravity Telemetry</h1>

<p align="center">
  <strong>Real-time LLM telemetry monitor, visual observability dashboard, and storage hygiene for Google Antigravity.</strong><br>
  Built for <strong>VS Code</strong>, <strong>Antigravity 2.0</strong>, <strong>Antigravity IDE</strong>, <strong>Cursor</strong>, <strong>Windsurf</strong>, and <strong>VSCodium</strong>.
</p>

<p align="center">
  <a href="vscode:extension/HarshMann.antigravity-telemetry"><img src="https://vsmarketplacebadges.dev/version-short/HarshMann.antigravity-telemetry.svg?style=flat-square" alt="Visual Studio Marketplace Version" /></a>
  <a href="vscode:extension/HarshMann.antigravity-telemetry"><img src="https://vsmarketplacebadges.dev/installs-short/HarshMann.antigravity-telemetry.svg?style=flat-square" alt="Visual Studio Marketplace Installs" /></a>
  <a href="https://open-vsx.org/extension/HarshMann/antigravity-telemetry"><img src="https://img.shields.io/open-vsx/v/HarshMann/antigravity-telemetry?color=purple&style=flat-square&label=Open%20VSX" alt="Open VSX Version" /></a>
  <a href="https://open-vsx.org/extension/HarshMann/antigravity-telemetry"><img src="https://img.shields.io/open-vsx/dt/HarshMann/antigravity-telemetry?color=purple&style=flat-square&label=downloads" alt="Open VSX Downloads" /></a>
  <a href="https://github.com/harshmann10/Antigravity-Telemetry/releases/latest"><img src="https://img.shields.io/github/v/release/harshmann10/Antigravity-Telemetry?color=3b82f6&style=flat-square" alt="GitHub Release" /></a>
  <a href="https://github.com/harshmann10/Antigravity-Telemetry"><img src="https://img.shields.io/github/stars/harshmann10/Antigravity-Telemetry?style=flat-square&color=blue" alt="GitHub Stars" /></a>
  <a href="https://github.com/harshmann10/Antigravity-Telemetry/blob/main/package.json"><img src="https://img.shields.io/badge/dependencies-zero-brightgreen?style=flat-square" alt="Zero Dependencies" /></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square" alt="License: MIT" /></a>
</p>

<p align="center">
  <a href="https://antigravity-telemetry.pages.dev/"><strong>Website &amp; Interactive Demo</strong></a> &nbsp;•&nbsp;
  <a href="https://antigravity-telemetry.pages.dev/docs/">Docs</a> &nbsp;•&nbsp;
  <a href="https://antigravity-telemetry.pages.dev/privacy/">Privacy</a> &nbsp;•&nbsp;
  <a href="https://antigravity-telemetry.pages.dev/changelog/">Changelog</a>
</p>

<p align="center">
  <a href="#-why-antigravity-telemetry">Why Telemetry?</a> &nbsp;•&nbsp;
  <a href="#-features">Features</a> &nbsp;•&nbsp;
  <a href="#%EF%B8%8F-command-palette-reference">Commands</a> &nbsp;•&nbsp;
  <a href="#%EF%B8%8F-settings">Settings</a> &nbsp;•&nbsp;
  <a href="#-installation">Installation</a> &nbsp;•&nbsp;
  <a href="#-compatibility--prerequisites">Compatibility</a> &nbsp;•&nbsp;
  <a href="#-support-the-project">Support</a>
</p>

<p align="center">
  <img src="./media/dashboard-preview.png" alt="Antigravity Telemetry Visual Dashboard" width="100%" />
</p>

---

## ⚡ Why Antigravity Telemetry?

| The Problem | How Antigravity Telemetry Solves It |
| :--- | :--- |
| **Context Window Blindness**<br>Antigravity doesn't natively show how close you are to the working ceiling until compaction triggers and abruptly cuts session history. | **Live Status Bar & Ceiling Calibration**<br>Calibrated to Antigravity's **256,000 token ceiling** with live fill %, proactive compaction warnings, and dual-layer interactive SVG timelines. |
| **"Ghost Chats" & Disk Bloat**<br>Antigravity's built-in chat deletion often only removes the catalog record, leaving 20 MB–80 MB+ of SQLite DBs, transcripts, and media files orphaned on disk. | **Complete Zero-Residue Deletion**<br>Wipes all 7 storage layers completely with **system Trash / Recycle Bin protection by default** for safe, recoverable cleanup. |
| **Black-Box Subagents**<br>Autonomous background workers (`browser`, `DeepInvestigator`) clutter chat lists with cryptic *"Untitled Conversation"* entries. | **Specialized Role Decoding & Hierarchy**<br>Decodes protobuf task records into genuine role titles (e.g. `Icon Designer`, `Research Assistant`) with nested drawers and parent-child cost rollups. |
| **Multi-Environment Fragmentation**<br>Users work across standalone Antigravity IDE, VS Code extension, and terminal CLI environments with separate data stores. | **Unified Multi-Root Observability**<br>Automatically loads the active editor's data (`~/.gemini/antigravity` for IDE and Extension) and surfaces matching or active Antigravity CLI sessions (`antigravity-cli`), with merged all-source views. |
| **Zero Overhead & Total Privacy**<br>Most observability tools query third-party APIs or consume model tokens. | **100% Local & Free**<br>Pure local SQLite, protobuf wire decoding, and loopback-only (`127.0.0.1`) Language Server RPCs. Zero external npm dependencies, zero telemetry network requests, zero API tokens consumed. |

---

## ✨ Features

### 1. 📊 Live Context & Token Intelligence

- **Status Bar Item**: Real-time display showing active chat title, context tokens, fill %, warm prompt cache rate, and active quota % (with detailed 5h + weekly quota and token breakdown on hover):
  ```text
  [Chat Title] | 148k (29%) · 96.2% cache · Q:97%
  ```
- **Compaction Ceiling Calibration**: Measured against Antigravity's model working ceiling (**256k** / **512k**), calibrated from protobuf runtime limits so context % accurately reflects headroom before auto-compaction.
- **Markdown Hover Card**: Hovering over the status bar item reveals a compact breakdown with `Source [workspace]`, a flat 12-segment ASCII window meter (`[████████────]`), concise 5h & weekly quota resets, warm/last-turn cache metrics, and a 4-link footer (`Dashboard • Refresh • Menu • Sponsor`).

---

### 2. 📈 Visual Observability Dashboard & Antigravity 2.0 Sidecar

Opens side-by-side in VS Code (`Ctrl + Shift + P` $\rightarrow$ `Antigravity: Open Full Visual Dashboard`) or natively inside Antigravity 2.0's right auxiliary sidebar (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`) and full-width left sidebar (`SIDECAR_UI_ENTRYPOINT_SIDEBAR`):

- **Adaptive `@container pane` Layout**: Uses semantic host theme tokens (`--ag-*` mapped to VS Code & Antigravity 2.0) with automatic `MutationObserver` light/dark sync, compact sidebar stacking (`<= 420px`), and wide desktop grids (`>= 640px`).
- **Unified Hero Card**:
  - **Context Gauge**: Current fill %, working ceiling (`256k` / `512k`), remaining headroom, Compaction ROI pill, and post-compaction cache-miss pill (`post-compact miss(es)` with top cause & cost on hover).
  - **Cache Intelligence & TTL**: Session Lifetime vs. **Warm Cache %** vs. live **Last-Turn % (`↑`/`↓`/`⇄`)**, plus estimated **Claude 5-min TTL countdown** (derived from last turn timestamp, falling back to `mtime`).
  - **API Equiv. & Saved + Velocity**: **API Equiv. Cost** & **Net Cache Saved** (`USD`/`INR`/`EUR`/`GBP`/`JPY`, list-price equivalent tooltip) alongside `effTps` throughput, median `p50 TTFT`, and live **Quota Pools** (`RetrieveUserQuotaSummary` with `Live LS` vs `Cached` provenance and burn-pace tooltip).
- **Hybrid Dual-Layer SVG Context Timeline**:
  - Soft vertical gradient area fills matching the extension icon, series visibility toggles (`Ctx` / `Cache` / `Out`), turn scrubber (`Since Compact` / `Last 25` / `Last 50` / `Last 100` / `Last 250` / `All Turns`), `Out` scaled separately, vertical compaction & model-switch markers, amber dots on zero-cache misses/partial drops, conditional `#cacheChangeNote` explaining unexpected changes, and hover inspection (including `Decode tok/s`).
- **Cache Breaks & Models + Files Drawer**:
  - **Side-by-Side `Cache Breaks & Models`** (stacks cleanly on narrow sidebars): session break totals in the header, compact cause chips (only when multiple causes exist), per-model cached/fresh bars (`In`/`Cached`/`Out`, `% cache`, `calls`, API-equivalent cost), `Recent` | `Largest` clickable cache breaks (with wasted tokens, extra cost, turn time, idle gap, and TTL confidence tooltips), and a collapsed-by-default **Cache survival by idle gap** disclosure (shown when `>= 5` idle gaps exist, hiding empty bins, live `Now:` timer).
  - **Compact Files Touched (`Files (N) ▾`)**: Activity pills + searchable drawer with click-to-open (`openFile` / `toggleAuxPane`).
- **Header Utilities & Degraded-Mode Notice**:
  - **Privacy Shield (`Mask`)**: One-click screenshot redaction blurring chat titles, dropdowns, session list, rankings, workspaces, breadcrumbs, subagents, and file paths. Persistent, dismissible warning banner when running in `jsonl-fallback` mode or when `conversation_summaries.db` is unreadable.
- **Global Token Usage Graph (`Analytics` Tab) & `Batch Clean` (`Sessions` Tab)**:
  - `Today` / `7D` / `30D` / `All Time` responsive stacked SVG chart (per-turn local dates from `steps.metadata` / JSONL `created_at` with `mtime` fallback, direct bar totals, Peak/hover readout bar, clickable daily breakdown cards, auto-switching to a `>90d` daily heatmap), **Subagents included by default**, crisp `Total Tokens` / `Cache Hit %` / `Turns / Sessions` / `API Equiv. Cost` summary cards, day click drill-down, Top Models/Workspaces/Sessions rankings, and multi-select Trash / Recycle Bin batch cleanup (`Select Ghosts`).

---

### 3. 🤖 Autonomous Subagent & Background Worker Organization

Antigravity spawns background workers (`browser`, `firefox_browser`, `DeepInvestigator…`) that write their own conversation records. Antigravity Telemetry neatly organizes them:

- **Specialized Role Decoding**: Decodes internal protobuf task records (`Tag 17 → Tag 8 → Tag 2`) across both JSON and delimiter catalog fallback paths to extract genuine subagent task roles (e.g., `Icon Designer`, `Research Assistant`), eliminating generic "Untitled Conversation" labels.
- **Nested Collapsible Drawers**: Sessions with subagents display expandable drawers (`▾ 🤖 3 subagents · 165.0k tok · 0.6 MB`) that tuck away clutter while keeping child telemetry accessible in one click.
- **Node-Level Tree Collapse**: Beyond the global session drawer, any subagent that spawns child workers features its own individual collapse/expand chevrons and pill buttons (`▾ X subagents`) in both the All Sessions list and the Detail view card, allowing fine-grained control over deep delegation trees.
- **Rolled-Up Cost Accounting**: Selecting a parent conversation provides a *Subagents & Background Workers* card with exact breakdown (`Parent + Subagents = Total`).
- **Collapsible Breakdown Card**: Interactive toggle (`▼ Collapse` / `▶ Expand`) with smooth scrolling for sessions with multiple background workers.
- **Breadcrumb Navigation**: Subagents feature one-click breadcrumb links back to their parent session.
- **Human Chats Drive the Footer**: Background workers finishing later cannot accidentally hijack your status bar active chat.

---

### 4. 🗑️ Zero-Residue Storage Hygiene & Ghost Chat Deletion

Antigravity's native delete action often removes only the catalog record while leaving dozens of megabytes of orphaned SQLite databases and `brain/` transcripts on disk.

Antigravity Telemetry provides true, verified cleanup:

- **Wipes All 7 Storage Layers**:
  - `conversations/<id>.db`, `.db-wal`, `.db-shm`
  - `brain/<id>/` folder (transcripts, media, scratch files)
  - `annotations/<id>.pbtxt`
  - `browser_recordings/<id>/`
  - `implicit/<id>.pb`
  - Catalog row in `conversation_summaries.db`
- **Trash / Recycle Bin by Default**: Files are moved to the system Trash / Recycle Bin (Windows Recycle Bin, macOS Trash, Linux Trash) instead of being permanently shredded, making accidental deletions recoverable. Set `antigravity.deleteToRecycleBin: false` for permanent deletion.
- **Honest Post-Delete Verification**: Every file path is verified gone *after* deletion. If a file is locked by a running process, the catalog entry is preserved to avoid creating half-deleted ghost chats, and locked paths are surfaced in logs.
- **In-Dashboard & QuickPick Deletion**: Delete chats with a detailed confirmation modal displaying the exact files and megabytes being freed.

---

### 5. 🛸 Multi-Root Support: Antigravity IDE, Extension & CLI

- **Host-Aware Discovery**: Automatically detects whether you are working in the standalone **Antigravity IDE** (`~/.gemini/antigravity`) or **VS Code / VSCodium** (`~/.gemini/antigravity`), loading the corresponding sessions with zero configuration.
- **Antigravity CLI Support**: Discovers terminal `agy` CLI sessions residing in `~/.gemini/antigravity-cli`. In `auto` mode, active or matching CLI sessions are integrated without hijacking host editor chats when idle.
- **Unified All Mode**: Set `antigravity.dataSource: "all"` anytime to view sessions from all environments merged side-by-side with clear `IDE` and `CLI` visual badges and timestamp deduplication.
- **Unified SQLite Catalog Integration**: Decodes session summaries directly from Antigravity's unified database (`conversation_summaries.db`), resolving titles, step counts, timestamps, subagent links, and workspace mappings.
- **In-DB Self-Description Fallback**: In-flight or newly opened sessions in Antigravity IDE are automatically self-described using internal `trajectory_metadata_blob` and `steps` tables, ensuring live sessions are recognized immediately and never falsely marked as ghost chats.
- **Intelligent 4-Tier Selection Priority**: Anti-hijacking hierarchy guarantees active VS Code / IDE chats are never superseded by background terminal commands (`runningHost > runningCli`). When both host and CLI sessions are idle, recency parity surfaces whichever session was active most recently (`cliChat.mtimeMs > hostChat.mtimeMs`), preventing weeks-old editor chats from masking fresh CLI work.
- **Dropdown `<optgroup>` Organization**: Dynamically separates sessions into `Editor Sessions` and `CLI Terminal Runs` when multiple sources exist.
- **Full "All Workspaces" Parity**: Switching to *All Workspaces* seamlessly surfaces both host and CLI runs across all projects without premature filtering.
- **Workspace Scoping**: Automatically resolves each conversation's `workspace_uris` to real paths and scopes the status bar, history picker, and dashboard to your currently active project folder (supports case-insensitive path prefix matching).
- **Instant Startup & Caching**: Serializes analysis state to isolated local extension storage (`globalStorageUri`) on reload. Warm restart reads take **~50 ms** (~98% faster than cold scanning), and periodic heartbeats run in **~6 ms** with **0 bytes of network traffic** over Remote SSH.

---

### 6. 💻 Antigravity CLI Toolkit (`agy`)

Antigravity Telemetry includes a standalone, zero-dependency 3-in-1 CLI executable (`bin/cli.js`) that directly integrates with the **Antigravity CLI (`agy`)**.

**1-Command Plugin Install (auto-wires all 3 modes on first session start):**
```bash
agy plugin install https://github.com/harshmann10/Antigravity-Telemetry
```

#### Quick Command Cheat-Sheet

| Mode | Where to Run | Command | What It Does |
| :--- | :--- | :--- | :--- |
| **1. Ambient Statusline** | Automatic inside `agy` | *(Auto-configured)* | Renders a live 1-line telemetry bar below `agy`'s native prompt |
| **2. Diagnostic Box Report** | Inside `agy` chat<br>Regular terminal | **`!agyt`** *(in `agy`)*<br>**`agyt`** *(in terminal)* | Prints the full Unicode diagnostic card *(in `agy`, `!` executes a shell command)* |
| **3. Live Split Monitor** | Split terminal pane | **`agyt -w`** *(or `--watch`)* | Live auto-refreshing dashboard every 2s with turn-by-turn sparklines |

- **Mode 1: Ambient Statusline (`statusline`)**:
  Hook into `agy`'s native footer status bar via `~/.gemini/antigravity-cli/settings.json` or `/statusline`:
  ```json
  "statusLine": {
    "type": "command",
    "command": "agyt statusline",
    "enabled": true,
    "stack_with_default": true
  }
  ```
  Renders live context fill, headroom, cache acceleration, last-turn delta, compaction count, and quota reset timers:
  ```text
  ▰▰▰▱▱▱ 28.4% (72.8k/256k · 183.2k free)  ⚡ 92% cached  📈 +2.5k  🗜️ 1 (-95k)  🤖 2 active  ⏳ Quota: 74% (42m)
  ```
  With `"stack_with_default": true`, the telemetry bar neatly stacks directly below the native CLI line without duplicating the model name (pass `--model` to show it, `--ascii` or `--shaded` for bar styles, `--no-headroom` to hide free tokens). Automatically calibrates raw `1M` CLI windows to Antigravity's true compaction ceiling (`256k` for Gemini 3.x, `512k` for Gemini 4), works **100% standalone without VS Code installed** via `~/.gemini/antigravity-cli/telemetry-cache.json` + silent background refresh, and runs non-blocking in `< 30ms` with an `exit 0` fail-safe.
- **Mode 2: Diagnostic Box Report (`!agyt` inside `agy`, or `agyt` in terminal)**:
  Type `!agyt` directly inside an `agy` session (the `!` prefix tells `agy` to run a shell command), or run `agyt` / `agy-telemetry report` in any terminal:
  ```text
  ┌── Context Health & Headroom (CLI Task) ─────────────────────────────────────────────┐
  │ [████████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░] 28.4% (72,810 / 256,000 tok)         │
  │ Status: HEALTHY   • Headroom: 183,190 tok free   • Compactions: 1 (-95k tok)        │
  ├── Codebase Impact & Operational Footprint ──────────────────────────────────────────┤
  │ 💬 Assistant Replies: 14 (12.4k tok)     📂 Files Read in Memory: 8 (42.1k tok)     │
  │ 💻 Commands Executed:  6 (8.2k tok)      🖼️  Images Analyzed:     0 (0 tok)          │
  ├── Turn Dynamics & Prompt Cache ─────────────────────────────────────────────────────┤
  │ ⚡ Cache: 92.5% hit rate                 • Last Turn: #14 (+2.1k fresh)           │
  │ 📈 Net Growth: +14.2k tok     • Peak Context: 31.2% (79.8k tok)                     │
  ├── Subagent Hierarchy & Headroom (2 active) ─────────────────────────────────────────┤
  │ └─ 🤖 DeepCoder (1f3dbb83) [RUNNING]  [ 42.1k / 256k · 16.4% ]                      │
  │    └─ 🤖 Codebase Researcher (4c2a118e) [DONE]  [ 12.8k / 256k · 5.0% ]             │
  └─────────────────────────────────────────────────────────────────────────────────────┘
  ```
- **Mode 3: Live Terminal Split Monitor (`agyt --watch`, `agyt -w`)**:
  Run `agyt -w` (or `agy-telemetry --watch`) in a split terminal pane (tmux, WezTerm, Windows Terminal) for a flicker-free, in-place auto-updating dashboard with turn-by-turn sparklines and active CLI/IDE sessions every 2 seconds.

---

## ⌨️ Command Palette Reference

All features can be triggered from the Command Palette (`Ctrl + Shift + P` / `Cmd + Shift + P`):

| Command | Title | Description |
| :--- | :--- | :--- |
| `antigravity.openDashboard` | **Antigravity: Open Full Visual Dashboard** | Opens the live side-by-side visual observability editor tab |
| `antigravity.showMenu` | **Antigravity: Telemetry Menu** | Opens the two-level QuickPick menu from the status bar |
| `antigravity.refresh` | **Antigravity: Refresh Telemetry** | Forces an immediate on-demand re-scan of local databases |
| `antigravity.deleteConversation` | **Antigravity: Delete Conversation (Free Storage)** | Prompts a safe session picker to delete files and free disk space |
| `antigravity.setSqlitePath` | **Antigravity: Configure sqlite3 Path** | Sets a custom `sqlite3` CLI executable path when `node:sqlite` is unavailable |
| `antigravity.showLogs` | **Antigravity: Show Logs** | Opens the Antigravity Telemetry OutputChannel |

---

## ⚙️ Settings

Customize behavior in VS Code Settings (`Ctrl + ,` $\rightarrow$ search `Antigravity`):

| Setting | Default | Description |
| :--- | :--- | :--- |
| `antigravity.dataSource` | `"auto"` | Data source: `"auto"` (active editor + matching/running CLI), `"ide"`, `"cli"`, or `"all"`. |
| `antigravity.enableCache` | `true` | Enable persistent disk caching for instant startup (< 50ms). When disabled, telemetry is freshly re-scanned from SQLite. |
| `antigravity.deleteToRecycleBin` | `true` | Move conversation files to the system Trash / Recycle Bin (Windows Recycle Bin, macOS Trash, Linux Trash) instead of deleting them permanently. |
| `antigravity.workspaceFilter` | `"current"` | Filter telemetry to the active workspace project (`"current"`) or show all (`"all"`). |
| `antigravity.sqlitePath` | `""` | Custom path to `sqlite3` CLI executable. When empty, searches standard paths and PATH automatically. |

---

## 📥 Installation

### Option 1: Visual Studio Code & VS Code Insiders (Recommended)

Click below to open and install directly inside your editor:

<p>
  <a href="vscode:extension/HarshMann.antigravity-telemetry"><img src="https://img.shields.io/badge/Install%20in-VS%20Code-007ACC?style=flat-square&logo=visualstudiocode&logoColor=white" alt="Install in VS Code" /></a>
  <a href="vscode-insiders:extension/HarshMann.antigravity-telemetry"><img src="https://img.shields.io/badge/Install%20in-VS%20Code%20Insiders-21A366?style=flat-square&logo=visualstudiocode&logoColor=white" alt="Install in VS Code Insiders" /></a>
</p>

*(Or view the web listing on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=HarshMann.antigravity-telemetry))*

#### Manual Search & Install:
1. Open VS Code or VS Code Insiders $\rightarrow$ Extensions (`Ctrl + Shift + X` / `Cmd + Shift + X`).
2. Search for **`Antigravity Telemetry`** (Publisher: **HarshMann**).
3. Click **Install**.

*Or install via terminal:*
```bash
# VS Code Stable
code --install-extension HarshMann.antigravity-telemetry

# VS Code Insiders
code-insiders --install-extension HarshMann.antigravity-telemetry
```

---

### Option 2: Open VSX Registry (VSCodium, Gitpod, Code-OSS)
Install directly from the **[Open VSX Registry](https://open-vsx.org/extension/HarshMann/antigravity-telemetry)**:
1. Open your editor $\rightarrow$ Extensions (`Ctrl + Shift + X`).
2. Search for **`Antigravity Telemetry`** (Publisher: **HarshMann**).
3. Click **Install**.

*Or install via terminal:*
```bash
codium --install-extension HarshMann.antigravity-telemetry
# or via ovsx CLI
npx ovsx get HarshMann.antigravity-telemetry
```

---

### Option 3: Standalone VSIX Package
1. Download the latest `.vsix` from [GitHub Releases](https://github.com/harshmann10/Antigravity-Telemetry/releases/latest).
2. Open VS Code $\rightarrow$ Extensions (`Ctrl + Shift + X`) $\rightarrow$ click **`...`** (Views and More Actions) at top-right $\rightarrow$ **Install from VSIX...**.
3. Select the downloaded `.vsix` package.

*Or install via terminal:*
```bash
code --install-extension antigravity-telemetry-*.vsix
```

---

### Option 4: Antigravity CLI (`agy` Plugin)
Install the 3-in-1 CLI toolkit (`statusline`, `!agyt` / `report`, and `--watch`) directly into **Antigravity CLI (`agy`)**—works standalone without VS Code:
```bash
agy plugin install https://github.com/harshmann10/Antigravity-Telemetry
```
On first session start, the plugin's `SessionStart` hook automatically configures:
1. **`statusLine`** in `~/.gemini/antigravity-cli/settings.json` (`stack_with_default: true`) — renders automatically in `agy`'s footer.
2. **`agyt` & `agy-telemetry`** global commands on `PATH`.

**Quick Start After Installing:**
```bash
# Inside an active agy chat (use `!` to run shell commands from the agy prompt):
!agyt            # Print full Diagnostic Box Report

# In any regular terminal or split pane (tmux, Windows Terminal, WezTerm):
agyt             # Print full Diagnostic Box Report
agyt -w          # Launch Live Split-Pane Monitor (auto-refreshes every 2s)
```

*To verify setup or check for CLI updates:*
```bash
agyt --doctor         # Verify SQLite tier, Language Server RPC, and plugin manifests
agyt update --check   # Check GitHub Releases without modifying files
agyt update           # Verify SHA256SUMS.txt and update in place
```

*To cleanly uninstall:*
```bash
agyt uninstall && agy plugin uninstall antigravity-telemetry
```
*(Or run `/statusline delete` inside `agy` and `agy plugin uninstall antigravity-telemetry`.)*

*Tip: Want only the CLI toolkit without the Antigravity 2.0 sidecar? Download `antigravity-telemetry-cli-v*.zip` from [GitHub Releases](https://github.com/harshmann10/Antigravity-Telemetry/releases/latest), unzip it, and run `agy plugin install "<unzipped-folder>"`.*

---

### Option 5: Antigravity 2.0 App / Sidecar Plugin (`antigravity-telemetry-app`)
Run the full visual dashboard natively inside **Antigravity 2.0** (both the right auxiliary pane `AUX_PANE` and the full-width left sidebar tab `SIDEBAR`).

#### A. Install from GitHub Releases (Recommended)
1. Download **`antigravity-telemetry-app-v*.zip`** from [GitHub Releases](https://github.com/harshmann10/Antigravity-Telemetry/releases/latest) *(optional: verify its hash against `SHA256SUMS.txt`)*.
2. Unzip it to a folder (e.g., `antigravity-telemetry-app`).
3. Install and enable the plugin:
   ```bash
   agy plugin install "<path-to-unzipped-folder>"
   agy plugin enable antigravity-telemetry-app
   ```
4. **Enable the Sidecar** in Antigravity 2.0 (sidecars are disabled by default for security):
   - Open **Plugins Manager** inside Antigravity 2.0 and toggle the **Telemetry** sidecar on — **or** add the entry below to `~/.gemini/config/config.json` (preserving any existing keys):
     ```json
     "sidecars": {
       "antigravity-telemetry-app": { "enabled": true }
     }
     ```
5. Reload/reopen Antigravity 2.0 — **Telemetry** appears in both the right auxiliary pane and the left sidebar. Use the **Check Updates** button inside the `⚙` filter drawer to check for newer releases.

#### B. Build & Install from Source
```bash
node scripts/build-plugins.js
agy plugin validate "./dist/plugins/antigravity-telemetry-app" --strict
agy plugin install "./dist/plugins/antigravity-telemetry-app"
agy plugin enable antigravity-telemetry-app
```

#### C. Updating an Existing Install (Windows Note)
On Windows, `agy plugin install` renames the target plugin directory aside before copying. If **Antigravity 2.0** or `agy --hub` is currently open, it holds a directory lock and `agy plugin install` will fail with `Access is denied` (`plugin is in use by another process`). To update:
- **Option 1:** Close Antigravity 2.0 completely, then run `agy plugin install "<path-to-unzipped-or-built-folder>"`.
- **Option 2 (in-place without closing first):** Copy the unzipped `antigravity-telemetry-app` files directly over `~/.gemini/config/plugins/antigravity-telemetry-app` (e.g., `Copy-Item "<extracted>\*" "$env:USERPROFILE\.gemini\config\plugins\antigravity-telemetry-app" -Recurse -Force`), validate with `agy plugin validate "$env:USERPROFILE\.gemini\config\plugins\antigravity-telemetry-app" --strict`, and reload/restart Antigravity 2.0 so the sidecar picks up the new version.

*To uninstall:*
```bash
agy plugin uninstall antigravity-telemetry-app
```

---

## 📋 Compatibility & Prerequisites

- **Supported Environments**: VS Code, VS Code Insiders, Antigravity 2.0 (Auxiliary & Sidebar Sidecar Plugin), Antigravity IDE, VSCodium, Cursor, Windsurf, and Gitpod.
- **Operating Systems**: Windows, macOS, and Linux.
- **Prerequisites**:
  - Google Antigravity installed (telemetry is auto-detected from `~/.gemini/antigravity` and/or `~/.gemini/antigravity-cli`).
  - Zero runtime setup on Node $\ge$ 22.5 (uses built-in `node:sqlite`), with automatic fallback to `sqlite3` CLI (`antigravity.sqlitePath`) or `transcript.jsonl`.

---

## 🛠️ Development & Contributing

### Running Verification Tests
A zero-dependency test suite verifies protobuf decoding, math calculations, incremental cache parity, and changelog parsing:
```bash
node scripts/self-check.js
```
*Runs **432 assertions across 19 sections** without external test frameworks.*

### Rebuilding Dashboard Stylesheet
`media/dashboard.css` is pre-compiled and committed to guarantee zero runtime dependencies. If you modify Tailwind classes in `dashboardHtml.js` or `ui/*.js`, re-build it:
```bash
npm run build:css
```

### Packaging .vsix
Generate a production-ready `.vsix` package:
```bash
npm run package
```

---

## 💖 Support the Project

If you find Antigravity Telemetry helpful, consider supporting its development:

* ⭐ **Star the Repository**: Leave a star on [GitHub](https://github.com/harshmann10/Antigravity-Telemetry) — it helps others discover the project!
* ☕ **GitHub Sponsors**: Support ongoing maintenance and new features via [GitHub Sponsors](https://github.com/sponsors/harshmann10).
* 💡 **Report Issues & Ideas**: Spotted a bug or have a suggestion? Open an issue on [GitHub Issues](https://github.com/harshmann10/Antigravity-Telemetry/issues).

<p align="left">
  <a href="https://github.com/harshmann10/Antigravity-Telemetry"><img src="https://img.shields.io/github/stars/harshmann10/Antigravity-Telemetry?style=social" alt="Star on GitHub" /></a>
  &nbsp;&nbsp;
  <a href="https://github.com/sponsors/harshmann10"><img src="https://img.shields.io/badge/Sponsor-GitHub%20Sponsors-ea4aaa?style=flat-square&logo=githubsponsors&logoColor=white" alt="Sponsor on GitHub" /></a>
</p>

---

## 📄 License

This project is licensed under the [MIT License](LICENSE).
