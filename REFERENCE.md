# Antigravity Telemetry - Technical Reference & Specifications

This document serves as the authoritative technical reference for the internal database schemas, binary protobuf layouts, multi-root storage architecture, and telemetry data models used across **Antigravity Extension**, **Antigravity IDE**, and **Antigravity CLI**.

> 💡 **For AI Agents & Developers:** Core development rules, git restraint, and runtime invariants live in [`AGENTS.md`](./AGENTS.md). Consult this document for in-depth wire schemas, database queries, and reverse-engineered telemetry specs.
>
> 🔄 **Maintenance Protocol:** When code in `telemetryReader.js`, `extension.js`, or `dashboardHtml.js` introduces or alters protobuf tags, SQLite schemas, tool arguments, or storage paths, update this file immediately to keep the technical specifications authoritative. Never copy raw schemas or SQL tables into `AGENTS.md`.

---

## 1. Multi-Root Storage Architecture

The extension unifies telemetry across Antigravity environments:
1. **Antigravity IDE & Extension**: Both use the standard root at `%USERPROFILE%\.gemini\antigravity`, catalog at `conversation_summaries.db`.
2. **Antigravity CLI (`agy`)**: Root at `%USERPROFILE%\.gemini\antigravity-cli`, catalog at `conversation_summaries.db`.
*(Note: Any legacy `~/.gemini/antigravity-ide` directory from pre-v2.6.0 is treated as user backup and is left untouched by the deletion engine.)*

### Storage Locations & Assets per Conversation:

| Path / Asset                                                              | Purpose                                                                                                                              | Size / Impact                                     |
| :------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------ |
| `%USERPROFILE%\.gemini\<root>\conversations\<id>.db`                      | SQLite database with `gen_metadata` (turns) and `steps` (actions) tables. Also `<id>.db-wal` and `<id>.db-shm`.                      | 1 MB – 30 MB per chat                             |
| `%USERPROFILE%\.gemini\<root>\conversation_summaries.db`                  | Extension & CLI catalog table `conversation_summaries` listing conversation ID, title, timestamp, step count.                       | Global database                                   |
| `%APPDATA%\Antigravity IDE\User\globalStorage\state.vscdb`                | Legacy IDE catalog table `ItemTable` (pre-v2.6.0; superseded by `conversation_summaries.db`).            | Global SQLite DB                                  |
| `<id>.db` tables `trajectory_metadata_blob` & `steps`                     | In-DB self-description fallback: workspace directory URIs (`trajectory_metadata_blob`) & initial user prompt (`steps`, idx=0).      | Live session fallback                             |
| `%USERPROFILE%\.gemini\<root>\brain\<id>\`                                | Transcripts (`transcript.jsonl`, `transcript_full.jsonl`), `.system_generated/` logs, `.user_uploaded/` media, and `scratch/` files. | **10 MB – 100 MB+ per chat** (major disk consumer)|
| `%USERPROFILE%\.gemini\<root>\annotations\<id>.pbtxt`                     | Protobuf text format annotation metadata.                                                                                            | Few KB                                            |
| `%USERPROFILE%\.gemini\<root>\browser_recordings\<id>\`                   | Screen recordings and devtools snapshots (if browser MCP used).                                                                      | Variable (MBs)                                    |
| `%USERPROFILE%\.gemini\<root>\implicit\<id>.pb`                           | Implicit conversation state protobuf.                                                                                                | Few KB                                            |

---

### Active Conversation Selection Algorithm (`selectActiveConversation`)
To determine which session drives the status bar and default webview detail view when multiple environments or background workers are present:
1. **`runningHost`**: A running human conversation originating from the host editor (`source !== 'cli' && isRunning && !isSubagent`). Always holds absolute top priority.
2. **`runningCli`**: A running human conversation originating from the CLI (`source === 'cli' && isRunning && !isSubagent`). Surfaced only when the host editor is idle.
3. **Idle Selection with Recency Parity**: When both host editor and CLI sessions are idle, if `cliChat.mtimeMs > hostChat.mtimeMs`, the CLI session is surfaced because it represents the user's latest interaction. If the host editor was modified more recently or timestamps are absent/equal, `hostChat` is preferred.
4. **Fallback**: Any non-subagent conversation, then the first entry in the list.

### Workspace Scoping & Filtering Architecture
1. **Zero Backend Pruning**: `readAllTelemetry()` ingests and catalogs all conversations from all active roots without discarding foreign workspace entries. This guarantees that global views have complete state.
2. **Extension Host Scoping**: `getVisibleConversations()` in `extension.js` filters `telemetryState.conversations` against `getCurrentWorkspaceFolders()` using `conversationMatchesWorkspace()` to drive the status bar and QuickPick. When `dataSource === 'cli'` or when workspace scoping yields zero matches while CLI sessions exist, it surfaces CLI sessions so the status bar is never left blank.
3. **Webview Interactive Scoping**: `getWorkspaceFilteredConversations()` in `dashboardHtml.js` dynamically applies `currentWorkspaceFilter`:
   - `'current'`: Filters conversations by normalized path prefix matching the active VS Code workspace. When viewing CLI specifically, falls back to all CLI sessions if current folder scoping produces 0 matches.
   - `'all'`: Returns the full `CONVERSATIONS` array across all workspaces and roots (both Editor and CLI).
   - Switching `#sourceSelect` to `CLI` automatically updates `currentWorkspaceFilter` to `'all'` in the webview to prevent an empty session list.
   - `'ws:<name>'`: Filters to a specific named workspace.

---

## 2. Zero-Residue Deletion & The "Ghost Chat" Problem

### The "Ghost Chat" Incomplete Deletion Finding
Antigravity's built-in "Delete Chat" action **only deletes the row in `conversation_summaries`**. It leaves behind:
1. `conversations/<id>.db` (+`-wal`/`-shm`)
2. The entire `brain/<id>/` directory (often 10 MB to 100 MB of transcripts, logs, and user-uploaded media)
3. `annotations/<id>.pbtxt`
4. `browser_recordings/<id>/`
5. `implicit/<id>.pb`

Because the files remain on disk, any disk scanner or raw file watcher continues to see dead chats.

### Zero-Residue Deletion Sequence (`deleteConversation`)
When deleting a conversation, `telemetryReader.js` systematically removes all 7 asset layers:
1. **Target Identification**: Locate the origin root (`extension`, `ide`, or `cli`) via `findRootForConversation(id)`.
2. **Strict UUID Validation**: Run `validateConversationId(id)` to prevent path traversal or SQL injection before touching disk or database.
3. **File Removal (Recycle Bin by default)**:
   - Uses `recyclePaths()` to batch-send the target files and directories to the OS Recycle Bin (`Microsoft.VisualBasic.FileIO.FileSystem.DeleteFile` / `DeleteDirectory` with `RecycleOption.SendToRecycleBin`).
   - If `antigravity.deleteToRecycleBin: false` is configured, falls back to permanent deletion (`fs.rmSync`).
4. **Post-Deletion Verification**:
   - Every path is verified with `fs.existsSync()` *after* deletion. A file that still exists (e.g. locked by another process) is recorded in `failures[]` and its bytes are **never** counted as freed.
5. **Catalog Row Purge (Executed Last)**:
   - The catalog row in `conversation_summaries` is removed **only after** filesystem deletion succeeds. If a locked database could not be deleted, the catalog entry is preserved so it does not turn into an untracked ghost chat.
   - Confirmed using `SELECT changes()` in SQLite.

---

## 3. Protobuf Wire Schemas (`conversations/<id>.db`)

### SQLite Table: `gen_metadata`
Stores the turn-by-turn context growth and token telemetry.
- Columns: `idx INTEGER`, `data BLOB`, `size INTEGER`
- Ordered by `idx ASC` for turn progression; the latest row represents the current conversation state.

### Protobuf Binary Layout in `gen_metadata.data`:

> [!IMPORTANT]
> **There are TWO distinct Tag 9 / Tag 10 pairs in different namespaces:**
> - Usage tokens live under `Tag 1 → Tag 4`.
> - Context window counters live under `Tag 1 → Tag 9`.
> Mixing them up will corrupt context ceiling and token calculations.

```text
Root Message
 ├── Tag 1 (Message)
 │    ├── Tag 19 (String): Model ID (e.g. "gemini-4-hydrogen")
 │    ├── Tag 21 (String): Model Display Label + Effort Variant (e.g. "Gemini 4 Hydrogen (High)") — preferred when present
 │    ├── Tag 4 (Message): USAGE METADATA
 │    │    ├── Tag 2  (Varint): Non-cached Input Tokens (fresh prompt tokens)
 │    │    ├── Tag 5  (Varint): Cached Input Tokens (served from API cache)
 │    │    ├── Tag 3  (Varint): Candidates / Output Tokens (generation tokens)
 │    │    ├── Tag 9  (Varint): Thinking Tokens (internal model reasoning)
 │    │    └── Tag 10 (Varint): Response Content Tokens (tool calls + text output)
 │    ├── Tag 9 (Message): CONTEXT METADATA          <-- different Tag 9
 │    │    ├── Tag 1  (Varint): last step index
 │    │    └── Tag 10 (Message)
 │    │         ├── Tag 1 (Varint): CURRENT CONTEXT TOKENS (authoritative input context)
 │    │         └── Tag 4 (Varint): CONTEXT CEILING (default 256000)
 │    ├── Tag 11 (Message: Duration): Native TTFT (`Tag 1`: seconds, `Tag 2`: nanos)
 │    ├── Tag 12 (Message: Duration): Native Streaming Duration (`Tag 1`: seconds, `Tag 2`: nanos)
 │    ├── Tag 14 (Varint): Retry count (`retryCount > 0` excluded from speed/TTFT stats)
 │    └── Tag 20 (Message, repeated): Key/value runtime execution pairs
 ├── Tag 4 (String): Conversation UUID
 └── Tag 8 (Message): Internal routing metadata
```

### Context Ceiling & Mid-Session Model Switches:
- Context ceiling belongs to the **model**, not the conversation.
- If a user switches from `gemini-3.1-pro-low` (128,000 ceiling) to `gemini-3.8-flash` (256,000 ceiling) mid-session, the latest row's ceiling is authoritative for headroom calculations.
- Clamping rule: in `dashboardHtml.js`, always clamp the visual cached series:
  ```javascript
  const visualCached = Math.min(pt.cached || 0, pt.input || 0);
  ```
  *(Prevents API cache prefixes from exceeding trajectory context lines after tool pruning).*

### Timing & Throughput Derivations (`TTFT` / `TPS` via `gen_metadata`):
- **Single-source extraction**: Read `Tag 1 → Tag 11` (`ttftMs = sec * 1000 + nanos / 1e6`), `Tag 1 → Tag 12` (`streamMs`), and `Tag 1 → Tag 14` (`retryCount`) directly inside the existing `gen_metadata` loop (no `steps.metadata` timestamp join needed).
- **End-to-End Throughput (`effTps`, primary)**: `outputTokens / ((ttftMs + streamMs) / 1000)` on turns with `totalMs >= 500`, `retryCount === 0`, non-compaction (`step_type !== 23`), and `ttftMs <= totalMs + 10`. Session weighted average `sum(eligibleOut) / sum(eligibleTotalSec)` additionally requires `outputTokens >= 50`.
- **Decode Speed (`decodeTps`, turn tooltip only)**: `outputTokens / (streamMs / 1000)` strictly gated to `streamMs >= 500 && (responseTokens >= 150 || thinkingTokens === 0)` so hidden pre-TTFT thinking on short tool calls cannot inflate stream speed.
- **Session TTFT**: Report Median (`p50TtftMs`) across eligible non-compaction, non-retried turns. Tier 3 (`transcript.jsonl` fallback) returns `null` for all TPS/TTFT fields.

### Subagent Role Extraction (`raw_summary`):
In `conversation_summaries.db`, subagents store a binary protobuf blob in `raw_summary`.
To extract the human-readable role (e.g. `image-generator`, `firefox_browser`, `DeepInvestigatorWorkerL0`):
- Path: `Tag 17 (Message) → Tag 8 (Message) → Tag 2 (String)`
- Function: `extractSubagentRole(hexRaw)` in `telemetryReader.js`.

---

## 4. SQLite Catalogs & State Stores

### 1. Extension & CLI Catalog: `conversation_summaries.db`
- **Table**: `conversation_summaries`
- **Columns**:
  - `conversation_id TEXT PRIMARY KEY`
  - `title TEXT`
  - `preview TEXT` (fallback prompt snippet when title is empty or `<original_task>`)
  - `step_count INTEGER`
  - `last_modified_time TEXT` (ISO 8601 string)
  - `workspace_uris TEXT` (JSON string array of `file:///` URIs)
  - `parent_conversation_id TEXT` (links subagents to parent chats)
  - `nesting_depth INTEGER`
  - `agent_name TEXT`
  - `killed INTEGER` (1 if aborted/killed)
  - `status TEXT` (e.g. `CASCADE_RUN_STATUS_RUNNING` for active CLI sessions)
  - `not_fully_idle INTEGER`
  - `raw_summary BLOB` (contains subagent role in protobuf)

### 2. Antigravity IDE State Store: `state.vscdb` *(Legacy pre-v2.6.0, superseded by conversation_summaries.db)*
- **Table**: `ItemTable (key TEXT PRIMARY KEY, value TEXT)`
- **Key**: `antigravityUnifiedStateSync.trajectorySummaries`
- **Payload**: Base64 string containing serialized protobuf list of summaries:
  - `Tag 1` (Repeated Message: Trajectory Summary item):
    - `Tag 1` (String): Conversation UUID
    - `Tag 2` (Varint): Step count / turns
    - `Tag 3` (String): Conversation Title
    - `Tag 5` (Varint): Creation timestamp
    - `Tag 7` (Varint): Last modified timestamp (seconds)
    - `Tag 9` (Message): Workspace metadata containing `Tag 1` or `Tag 2` (directory URI)
    - `Tag 17` / `Tag 21` (Message): Repeated workspace file URI references
    - `Tag 23` (Message): Parent conversation UUID linkage

### 3. In-DB Self-Description Fallback (`<id>.db`)
For live active sessions before the catalog commit, `<id>.db` contains:
1. **Workspace Paths**:
   - Table: `trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB)` where `id = 'main'`.
   - Path: `Tag 1 → Tag 7 → repeated Tag 2 (String)` contains workspace directory paths.
2. **Initial User Prompt / Title Fallback**:
   - Table: `steps (idx INTEGER PRIMARY KEY, ...)`
   - Step at `idx = 0`: Protobuf message with `Tag 19 → Tag 2 (String)` containing the initial user prompt.

---

## 5. Step Types & Session Activity Schema (Issue #3)

Antigravity logs every atomic action in the `steps` table of `<id>.db`:
```sql
CREATE TABLE `steps` (
  `idx` INTEGER PRIMARY KEY,
  `step_type` INTEGER NOT NULL DEFAULT 0,
  `status` INTEGER NOT NULL DEFAULT 0,
  `has_subtrajectory` NUMERIC NOT NULL DEFAULT false,
  `metadata` BLOB,
  `error_details` BLOB,
  `permissions` BLOB,
  `task_details` BLOB,
  `render_info` BLOB,
  `step_payload` BLOB,
  `step_format` INTEGER NOT NULL DEFAULT 0
);
```

### Recognized `step_type` Constants:
- `step_type = 14`: **`USER_INPUT`** (User prompt text).
- `step_type = 15`: **`PLANNER_RESPONSE`** (Model thoughts, reasoning, and planned actions).
- `step_type = 132`: **`TOOL_CALL`** (Actual tool execution payload and parameters).
- `step_type = 17`: System control & status events.
- `step_type = 23`: Context compaction / truncation boundaries.
- `step_type = 101`: Internal asynchronous notification messages.
- `steps.metadata` (`Tag 1`: `Timestamp` → `Tag 1` = `seconds`): Supplies lightweight per-turn `createdAt` timestamps without parsing full `step_payload` blobs. Join: each `gen_metadata` row's `Tag 1 → Tag 20` key `last_step_index` (+1) is the matching `step_type = 15` step `idx`; timeline items carry `tsMs`, and `dailyBuckets` keys by the turn's **local** date (ordered step-15 zip is the fallback; JSONL Tier 3 uses `created_at`). Chats without timestamps still fall back to conversation `mtimeMs`.

### Activity Extraction (`extractSessionActivity`):
Extracts operational metrics displayed in the **Session Operations & Activity** card:
1. **Responses**: `count(step_type = 15)` (Assistant replies) vs `count(step_type = 14)` (User prompts).
2. **Total Tool Invocations**: `count(step_type = 132)`.
3. **Executed Commands**: Tool invocations matching `'run_command'`.
4. **Subagents Invoked**: Tool invocations matching `'invoke_subagent'`.
5. **Web Requests**: Tool invocations matching `'read_url_content'` or `'search_web'`.
6. **Analyzed Images**: Occurrences of `'image/'` or `'browser_screenshot'`, plus user uploads in `.gemini/<root>/brain/<id>/.user_uploaded/`.
7. **Files Read & Modified**:
   - Query: `WHERE (step_type = 15 OR step_type = 132) AND (view_file | read_file | replace_file_content | write_to_file)`
   - Regex: `/"(?:AbsolutePath|TargetFile|filePath|file_path|target_file)":\s*"([^"]+)"/g`
   - Normalized with `path.normalize()` and deduplicated into `filesRead` and `filesModified` arrays.

---

## 6. Live Installation Reference Benchmarks

Data characteristics from real production installations (useful for testing and performance budgets):

- **Typical Turn Counts**:
  - Small / Conceptual Q&A: 1 to 5 turns.
  - Medium Task: 20 to 80 turns.
  - Large Multi-Step Agent: 200 to 850+ turns (`0d45b64f`, `72a3ced6`, `b05dc0d7`).
- **Token Share Distribution**:
  - Human chats account for **>98%** of total token consumption.
  - Subagents account for **<2%** of tokens (subagents are a *session-list noise* problem, not a token accounting problem).
- **Latency Targets**:
  - Cold start (fresh scan of 35+ SQLite databases): ~2,500 ms – 3,500 ms.
  - Warm restart (via local persistent cache `telemetry-cache.json`): **< 50 ms**.
  - Background incremental tick (no changes on disk): **< 5 ms** (zero sqlite spawns).
- **Network Traffic over Remote SSH**:
  - Idle background polling: **0 bytes**.
  - Inactive conversation payload: **~175 KB** (reduced by 86%–95% from un-decimated 1.2+ MB).

---

## 7. Historical Design Rationale

1. **Subagents are nested, never hidden**:
   - There is intentionally no boolean `antigravity.hideSubagents` setting.
   - Hiding destroys the parent $\rightarrow$ child relationship and leaves users wondering where their sessions went.
   - Instead, the UI uses collapsible parent drawers, an "Unattached" fallback container, and interactive view chips (`All` / `Chats` / `Subagents`).
2. **No automated bulk ghost purging**:
   - Deletion must always remain an intentional, non-destructive user action.
   - Background SQLite locks or schema sync can make healthy sessions look temporarily missing from the catalog; bulk purging risked accidental data loss.
3. **Icon branding (The "Box-in-a-Box" Trap)**:
   - `media/icon.png` is **256×256 PNG**; `logo.png` is **1024×1024 PNG**.
   - Must touch image borders edge-to-edge with 100% transparent PNG alpha outside the squircle radius. Never use an opaque dark rectangular outer margin (causes unsightly double-border tiles across varying VS Code theme backgrounds).

---

## 8. Antigravity CLI Subsystem (`bin/cli.js` & `agy` Protocol)

### Incoming `stdin` JSON Schema (from `agy`):
```json
{
  "conversation_id": "b05dc0d7-5454-4b2b-925d-7d01a54f2a75",
  "cwd": "G:\\web dev\\antigravity-telemetry",
  "model": {
    "id": "gemini-2.5-pro",
    "display_name": "Gemini 2.5 Pro"
  },
  "context_window": {
    "total_input_tokens": 72810,
    "total_output_tokens": 4200,
    "context_window_size": 256000,
    "used_percentage": 28.4
  },
  "quota": {
    "gemini-5h": { "remaining_fraction": 1, "reset_in_seconds": 12571, "reset_time": "2026-11-27T15:41:48Z" },
    "gemini-weekly": { "remaining_fraction": 0.866, "reset_in_seconds": 524319, "reset_time": "2026-12-03T13:50:56Z" },
    "3p-5h": { "remaining_fraction": 1, "reset_in_seconds": 12571, "reset_time": "2026-11-27T15:41:48Z" }
  }
}
```

### Statusline Guardrails & Constraints:
- **Execution Throttle**: `agy` caps script executions to at most once every **300ms**.
- **Execution Budget**: Script runs exceeding `agy`'s deadline are aborted with `exit status 1 (stderr: )`. `bin/cli.js` **must never** call `readAllTelemetry()` in `statusline` mode; it uses `loadFastTelemetryCache(conversationId)` (< 15ms, 0 SQLite queries, matched strictly to `stdinData.conversation_id`) + `parseStdin(35)`.
- **Per-Turn Context Delta (`📈`)**: Computed as true turn-to-turn net growth (`currPt.input - prevPt.input` from `contextTimeline`, hidden when `<= 0` or on compaction turns) rather than raw `nonCached` input.
- **Auto-Disable Penalty**: 30 consecutive failures trigger `agy` to disable custom statusline commands automatically. `bin/cli.js` enforces an `uncaughtException` + top-level `exit 0` fail-safe (`⚡ Telemetry Active`) and auto-routes piped `stdin` invocations to `statusline` only when valid JSON is present.
- **Model Ceiling Calibration (`resolveWorkingCeiling`)**: `agy` reports the raw theoretical model window (`1048576` / 1M) in `context_window.context_window_size`. `bin/cli.js` resolves the working ceiling in priority order: `AGY_CLI_AUTO_COMPACT_OVERRIDE` (`700000`, `800K`, `0.5M`, `80%` from `agy` v1.5.15+) > matching `contextLimit` from disk cache > calibrated model default (`512000` for Gemini 4, `256000` for Gemini 3.x / older models), and recalculates fill % and headroom.
- **`stack_with_default`**: Setting `"stack_with_default": true` stacks the custom telemetry line underneath the native CLI status bar rather than replacing it; `bin/cli.js` omits the duplicate model name by default (`--model` opts in).

### Local Quota Bridge (`quota_cache.json`) & Standalone CLI Cache (`telemetry-cache.json`):
- **Quota Cache**: `~/.gemini/antigravity-cli/quota_cache.json` (TTL: 2 hours / 7,200,000 ms). Schema: Bucketed `agy` quota snapshot (`gemini-5h`, `gemini-weekly`, `3p-5h`, `3p-weekly`, each with `remaining_fraction`, `reset_time`, `reset_in_seconds`) or flat `{ "remaining_fraction": 0.74, ... }`, plus `"updated_at": <epoch_ms>`. `extractQuotaSnapshot()` normalizes both formats and applies elapsed drift strictly to relative durations (`<= 1e9` seconds).
- **Standalone CLI Telemetry Cache**: `~/.gemini/antigravity-cli/telemetry-cache.json` (written atomically via `telemetry-cache.<pid>.tmp` by `agyt` / `agyt -w` / `--refresh-cache`). `readRawTelemetryCache()` selects the freshest valid cache by `mtimeMs` across the CLI cache, editor `globalStorage` paths, and Remote-SSH (`~/.vscode-server`, `~/.antigravity-server`).

---

## 9. Antigravity 2.0 Sidecar Runtime & `lsClient.js` Protocol

- **Manifest Schema (`sidecars/antigravity-telemetry/sidecar.json` + `package.json`)**:
  - Uses Antigravity's validated Sidecar manifest fields (`command`, `args`, `restart_policy`, `display_name`, `description`, `has_web_ui: true`, `ui_config.views[].entrypoint: "SIDECAR_UI_ENTRYPOINT_AUX_PANE"`). Rejects legacy/custom keys (`id`, `name`, `ui_entrypoint`) in `agy plugin validate --strict`.
  - Requires `{ "type": "module" }` in `sidecars/antigravity-telemetry/package.json` alongside `import.meta.url` path resolution (host sets process `cwd` to `sidecars/<id>/`).
- **`sidecar_sdk` Runtime API (`sidecars/antigravity-telemetry/main.mjs`)**:
  - Registers routes on `new SidecarApp()` via `.page('/', handler)`, `.api('/route', handler, 'GET' | 'POST')`, and starts via `app.run()` (never `.get()` / `.serve()`).
  - Returning plain objects from `app.api()` auto-serializes JSON; binary/CSS routes return `new Response(body, { contentType })`.
  - Injects `<script src="/preload.js"></script>` in HTML and communicates via `window.sidecar.fetch(...)` (`X-Sidecar-Background-Poll: 1`) + `window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri })`.
- **Sidecar Data & Cache Paths (`ANTIGRAVITY_EXECUTABLE_DATA_DIR`)**:
  - Points to `~/.gemini/antigravity/sidecar_data/<id>/data/` (used strictly for the sidecar's own `telemetry-cache.json`). Walk up past `sidecar_data` (verifying `conversations/` or `conversation_summaries.db`) to resolve the Antigravity data root.
- **Loopback Language Server Client (`lsClient.js`)**:
  - Discovery priority: `ANTIGRAVITY_LS_ADDRESS` + `ANTIGRAVITY_CSRF_TOKEN` → `~/.gemini/*/daemon/hub_*.json` (PID-checked) → OS process/port scan. Cached in memory until `ECONNREFUSED`, timeout, or `401`/`403`.
  - Scopes `rejectUnauthorized: false` strictly to the loopback `https.Agent` (`127.0.0.1` / `localhost` / `::1`).
  - ConnectRPC endpoints: `/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary` (filters `disabled: true` & `1970-01-01T00:00:00.000Z` sentinels), `GetAllCascadeTrajectories`, and `ListBackgroundTasks`.
