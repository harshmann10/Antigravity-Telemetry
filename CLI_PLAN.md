# Antigravity Telemetry: CLI Porting & Multi-Surface Toolkit Plan

## Executive Overview
This document defines the architectural specification and implementation roadmap for porting **Antigravity Telemetry** capabilities to the command-line interface (**Antigravity CLI / `agy`**) and syncing these new capabilities back to the **VS Code Extension Webview**.

By leveraging the zero-dependency, pure Node.js data engine in `telemetryReader.js`, we introduce:
1. **The 3-in-1 CLI Toolkit** (`bin/cli.js`):
   * **Ambient Statusline** (`statusline` mode) hooking into `agy` via `settings.json` or `/statusline`.
   * **Diagnostic Box Report** (default terminal mode & `/telemetry` slash command) with rich Unicode box cards.
   * **Live Split Monitor** (`--watch` mode) for terminal panes (tmux, Windows Terminal, WezTerm).
2. **Local Cache Bridge** (`quota_cache.json`) adhering to the **Zero-Network Invariant** (`AGENTS.md` §1).
3. **Extension Webview Parity** bringing the Quota Reset Timer and Subagent Context Headroom Badges into `dashboardHtml.js`.
4. **Comprehen  sive Documentation & Technical Reference Updates** across `README.md`, `REFERENCE.md`, `UI UX.md`, and changelogs.

---

## 1. Analysis of Similar Repositories & Key Takeaways

### A. `wassim-azi/agy-powerline` (Statusline Paradigm)
* **Core Paradigm**: Acts as a custom executable hook configured under `"statusLine"` in `~/.gemini/antigravity-cli/settings.json`.
* **Strengths Adopted**:
  * Seamless zero-friction ambient awareness right at the terminal prompt.
  * Direct standard input (`stdin`) JSON stream consumption.
  * High-density Powerline glyphs and ANSI truecolor formatting.
* **Identified Limitations (Our Value Add)**:
  * Limited strictly to a 1-line footer; lacks deep SQLite / protobuf analysis.
  * Cannot inspect touched files (`filesRead`, `filesModified`), commands executed, prompt cache speedup multipliers, or historical compaction savings.

### B. `ba-lison/agy-usage-hud` (Usage HUD & Auxiliary Pane Paradigm)
* **Core Paradigm**: Local side-panel HUD and Antigravity plugin created to address the lack of explicit real-time context counters in Antigravity.
* **Strengths Adopted**:
  1. **Model Allowance & Quota Reset Timers**: Displays remaining model allowance fraction alongside countdown to the quota bucket reset (e.g. `⏳ Quota: 74% (resets in 42m)`).
  2. **Per-Subagent Context Utilization Badges**: Surfaces active subagents and their individual context percentage consumption against their ceiling (`[ 42.1k / 256k · 16.4% ]`), preventing unexpected child-agent crashes.
  3. **Native Antigravity Sidecar / Plugin Packaging**: Distributes as an Antigravity plugin (`sidecar.json`, `SIDECAR_UI_ENTRYPOINT_AUX_PANE`) discoverable under **Customizations > Installed**.
* **Identified Limitations (Our Value Add)**:
  * Requires Node 22+ and runs a background local sidecar server.
  * Lacks trajectory history, prompt cache hit rate calculations, compaction detection, and multi-root scanning.

---

## 2. Recent `agy` (Antigravity CLI) Updates & Display Findings

Recent updates to the Antigravity CLI runtime introduce display options and safety boundaries that directly govern our implementation:

| Update / Mechanism | Impact & Architecture Strategy |
| :--- | :--- |
| **`stack_with_default: true`** | **Major Display Capability**: In `settings.json`, setting `"stack_with_default": true` stacks our telemetry line directly **underneath** the native status line instead of replacing it. Users retain native model/mode/credit info while gaining our telemetry bar. |
| **Execution Throttling (300ms)** | `agy` limits statusline execution frequency to at most **once every 300ms**. Our `statusline` handler must parse and format in $< 15\text{ms}$ with zero subprocess overhead. |
| **5s Timeout & 30-Crash Auto-Disable** | If a custom script takes $> 5\text{s}$ or fails 30 consecutive times, `agy` automatically disables it. We will enforce strict fail-safe try/catch blocks and safe fallbacks. |
| **Built-in `/statusline` Command** | Users can toggle or re-bind scripts on the fly (`/statusline on`, `/statusline off`, `/statusline <path>`) without restarting `agy`. |
| **`stdin` State Payload** | `agy` streams a rich JSON payload to `stdin` on every UI tick containing `conversation_id`, `model`, `context_window` (`total_input_tokens`, `used_percentage`), and `quota` (rate-limit allowance and reset timestamps). |
| **Plugin Validation (`agy plugin validate`)** | Strict requirements for marketplace and local plugins: lowercase kebab-case naming, manifest integrity in `plugin.json`, and standardized hook definitions. |

---

## 3. The 3-in-1 Architecture: `bin/cli.js`

Rather than maintaining disparate packages, we create a single, zero-dependency executable `bin/cli.js` that routes based on invocation arguments:

```
                                  ┌──────────────────────────────┐
                                  │      telemetryReader.js      │
                                  │   (Pure Node.js Data Engine) │
                                  └──────────────┬───────────────┘
                                                 │
                                        bin/cli.js Router
                     ┌───────────────────────────┼───────────────────────────┐
                     ▼                           ▼                           ▼
            Mode 1: `statusline`         Mode 2: `--report`          Mode 3: `--watch`
          • Reads `stdin` JSON         • One-shot box card         • Live split-screen TUI
          • Sub-15ms execution         • Files touched & footprint • Auto-refresh loop (2s)
          • Quota reset countdown      • Subagent context badges   • Terminal sparkline
          • Stack-with-default ready   • Slash command friendly    • Zero dual scrollbars
```

### Visual Specifications

#### Mode 1: Statusline Output (Single ANSI Line)
```text
[Gemini 2.5 Pro]  ▰▰▰▱▱▱ 28.4% (72.8k/256k)  ⚡ 92% cached  📂 8 files  ⏳ Quota: 74% (resets in 42m)
```

#### Mode 2: One-Shot Diagnostic Card (Unicode Box-Drawing)
```text
┌── Context Health & Headroom ────────────────────────────────────────────────────────┐
│ [████████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░] 28.4% (72,810 / 256,000 tok)         │
│ Status: HEALTHY   • Headroom: 183,190 tok free   • Compactions: 1 (-95k tok)        │
├── Codebase Impact & Operational Footprint ──────────────────────────────────────────┤
│ 💬 Assistant Replies: 14 (12.4k tok)     📂 Files Read in Memory: 8 (42.1k tok)     │
│ 💻 Commands Executed:  6 (8.2k tok)      🖼️  Images Analyzed:     0 (0 tok)          │
├── Intelligence & Cache ─────────────────────────────────────────────────────────────┤
│ ⚡ Cache: 92.5% hit rate (~3.2x faster)   • Last Turn: #14 (+2.1k fresh)            │
│ 📈 Trajectory Net Growth: +14.2k tok     • Peak Context: 31.2% (79.8k tok)          │
├── Subagent Hierarchy & Utilization ─────────────────────────────────────────────────┤
│ └─ 🤖 DeepCoder (1f3dbb83) [RUNNING]  [ 42.1k / 256k · 16.4% ]                      │
│    └─ 🤖 Codebase Researcher (4c2a118e) [COMPLETED]  [ 12.8k / 256k · 5.0% ]        │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 4. Phase-by-Phase Implementation Roadmap

### Phase 1: Core CLI Router & Terminal Formatter (`bin/cli.js`)
* Create `bin/cli.js` with `#!/usr/bin/env node` shebang.
* Implement dependency-free ANSI formatting utilities:
  * RGB/256-color support with fallback to basic 16-color ANSI.
  * Unicode bar generators (`▰▰▰▱▱▱` and `████░░░░`).
  * Token formatting (`formatTok`: `42.1k`, `1.2M`).
  * Quota countdown formatter (`formatResetTime`: `42m`, `1h 15m`).
* Implement Unicode box-drawing layouts for the diagnostic report.

### Phase 2: `statusline` Mode & Stdin Handler
* Implement asynchronous `stdin` reader with a strict 50ms read deadline.
* Fallback to active chat disk lookup via `telemetryReader.js` when invoked outside active stream.
* Compute quota pacing and reset timers from the `quota` object.
* Ensure execution completes in $< 15\text{ms}$ to comply with `agy`'s $300\text{ms}$ throttle.

### Phase 3: Diagnostic Report & Subagent Utilization Integration
* Extract active session telemetry using `telemetryReader.readAllTelemetry()`.
* Integrate per-subagent context calculation (`used / ceilingTokens * 100`) directly on subagent rows.
* Format operational footprint cards (files read in memory, files modified, tool calls, thinking tokens).

### Phase 4: Split-Pane Monitor (`--watch` / `-w`)
* Implement interactive auto-refresh loop (polling interval default: 2000ms).
* Clean terminal viewport handling (`process.stdout.write('\x1b[2J\x1b[H')`).
* Handle graceful exit on `Ctrl+C` / `SIGINT`.

### Phase 5: Package Manifest & Test Suite Verification
* **`package.json`**: Register binary entry points:
  ```json
  "bin": {
    "antigravity-telemetry": "./bin/cli.js",
    "agy-telemetry": "./bin/cli.js"
  }
  ```
* **`scripts/self-check.js`**: Add **Section 15 (CLI Toolkit & Statusline Verification)** covering:
  * Argument routing (`statusline`, `--report`, `--watch`, `--help`).
  * `stdin` JSON parsing and quota reset math.
  * Diagnostic box-card string generation and subagent utilization badges.
  * Performance benchmarking ($< 25\text{ms}$ statusline execution).

### Phase 6: Extension Parity & Independent Quota Architecture
* **CLI Quota Cache (`quota_cache.json`)**: When `bin/cli.js` receives `quota` via `stdin`, persist the latest snapshot into `~/.gemini/antigravity-cli/quota_cache.json` for CLI offline/`--watch` reuse.
* **Decoupled Extension & Sidecar Quota (`lsClient.js`)** `[DONE]`: Extension and Antigravity 2.0 Sidecar query local `127.0.0.1` `language_server` `RetrieveUserQuotaSummary` (`response.groups[].buckets[]` + legacy schemas, shared `selectQuotaBuckets()` across `argon`/`carbon`/`gemini`/`3p` and weekly buckets, plus `disabled: true` / `1970-01-01` filtering) via `lsClient.js` and retain `quota_cache.json` as an offline/stale-labeled fallback, while CLI stays independent via `stdin`.
* **Hook Isolation & Single-Surface Bundles** `[DONE]`: `bin/cli.js --setup-plugin` now skips writes automatically when run inside Antigravity 2.0, `agyt --doctor` verifies local contracts, `--help` documents `--doctor`/`setup`/`uninstall`, and `scripts/build-plugins.js` emits dedicated `antigravity-telemetry-app` and `antigravity-telemetry-cli` bundles.
* **Extension Webview Header**: Add a compact Quota & Reset countdown pill to the header in `dashboardHtml.js` when quota data is present.
* **Subagent Context Utilization Badges**: Add per-subagent `[ 42.1k / 256k · 16.4% ]` badges directly into the Webview Subagents Drawer.

### Phase 7: Comprehensive Documentation, Technical Specs & Release Notes
* **`README.md`**:
  * Add dedicated **Antigravity CLI Toolkit (`agy`)** guide.
  * Document `settings.json` configuration for `statusLine` with `stack_with_default: true`.
  * Document the `/statusline` slash command quick-setup.
  * Add usage guides and terminal preview screenshots for one-shot `--report` and `--watch` split-pane mode.
* **`REFERENCE.md`**:
  * Document the CLI architecture, incoming `stdin` JSON state payload schema (`context_window`, `quota`, `model`).
  * Document the `quota_cache.json` local storage schema.
  * Document `agy` statusline guardrails (300ms throttling, 5s timeout, 30-failure auto-disable).
* **`UI UX.md`**:
  * Document terminal styling standards (Unicode box-drawing charset, ANSI color mapping, and powerline glyph fallback conventions).
  * Document the visual specs for the Subagent context utilization pill in both CLI and Webview.
* **`CHANGELOG.md` & `DEV_CHANGELOG.md`**:
  * Document user-facing release notes for the CLI launch.
  * Document Phase 9 engineering milestones and architectural decisions.

### Phase 8: Future CLI Backlog *(Offloaded from Extension/2.0 Plan — Reference: `wassim-azi/agy-powerline`)*
* **`agy 1.5.20+` `stdin` Schema & `disabled: true` Quota Buckets**:
  * Skip `disabled: true` buckets and `1970-01-01T00:00:00.000Z` sentinel `reset_time`s in `extractQuotaSnapshot()` so exhausted weekly pools are never masked by a disabled `5h` bucket at `100%`.
  * Treat `conversation_id`, `transcript_path`, `model`, and `context_window.current_usage` as strictly optional (omitted in early/startup `agy` payloads), and leverage `exceeds_200k_tokens`, `agent_state`, and `current_usage` (`cache_creation_input_tokens`, `cache_read_input_tokens`).
* **Quota Pace, Forecasts & Cycle Spend**:
  * Add 5h/7d **quota pace markers** and run-out forecasts (comparing elapsed window time vs. `reset_in_seconds`).
  * Compute **per-cycle tokens & estimated cost** (`tokensCycle` / `costCycle`) anchored to `reset_time - 7d` using the shared `dailyBuckets` / turn timestamps from `telemetryReader.js`.
* **Adaptive Terminal Layout, Optional Speed/TTFT & Live LS Reuse**:
  * Use `stdinData.terminal_width` / `process.stdout.columns` to auto-compact `statusline` and `--watch` layouts on narrow panes.
  * Optionally surface cached throughput & latency (`avgTps` / `p50TtftMs` from `telemetry-cache.json` `v2`, `null` in Tier 3) in CLI outputs — exact placement (`report` / `--watch` vs. opt-in `statusline`) deferred until CLI implementation.
  * Optionally call the shared, `vscode`-free `lsClient.js` in `agyt report` / `--watch` for live quota without duplicating discovery logic (keeping `statusline` 0-SQLite/0-network synchronous `< 15ms`).

---

## 5. Architectural Invariants Checklist
- [x] **Zero npm dependencies**: Uses Node.js built-ins only (`fs`, `path`, `process`, `readline`).
- [x] **Zero external network, ever**: All calculations remain 100% local from disk, `stdin`, or loopback-only (`127.0.0.1`) local `language_server` ConnectRPC (`lsClient.js`).
- [x] **Strict fail-safe**: Errors in `statusline` default to a safe 1-line fallback to prevent `agy`'s 30-failure auto-disable.
- [x] **Cross-platform**: Seamlessly tested on Windows (native PowerShell) and POSIX shells.
- [x] **Decimated payload integrity**: Extension IPC Decimation (`prepareConversationsForWebview`) remains intact.
- [x] **Documentation synchronization**: Synchronized updates across `README.md`, `REFERENCE.md`, `UI UX.md`, and changelogs.
