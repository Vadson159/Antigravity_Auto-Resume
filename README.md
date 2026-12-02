# Auto-Resume for Antigravity

A zero-dependency plugin for **Google Antigravity** that tracks **5-hour** and **weekly** quota reset timers, provides an interactive **MCP App UI directly inside chat (zero CDP flags required)** plus an optional **`Auto resume task after quota refresh`** Shadow-DOM checkbox inside quota-limit error cards, auto-discovers quota-limited background chats, and automatically resumes paused agent tasks once quota refreshes.

*Read in other languages: [Русский](README.ru.md)*

<p align="center">
  <img src="docs/preview-chat-widget.png" alt="Auto-Resume for Antigravity — Inline Chat Widget inside Quota-Limit Banner" width="760" />
  <br />
  <sub><em>Inline <code>Auto resume task after quota refresh</code> Shadow-DOM widget directly inside chat quota-limit messages: live countdown, 5h &amp; weekly chips, <code>∞</code> loops, <code>{handoff}</code> prompt presets, schedule &amp; Snooze</em></sub>
</p>

<p align="center">
  <img src="docs/preview-sidebar-monitor.png" alt="Auto-Resume for Antigravity — Sidebar Monitor with Sparklines &amp; Queue" width="560" />
  <br />
  <sub><em><strong>Auto-Resume</strong> AUX_PANE sidebar: 5h &amp; Weekly timers with 24h sparklines and Burn Rate ETA, priority queue (<code>1 by 1</code>), Wake Lock, and resume history</em></sub>
</p>

<p align="center">
  <img src="docs/preview-widget-studio.png" alt="Auto-Resume for Antigravity — Custom Chat Window Widget Studio" width="620" />
  <br />
  <sub><em><strong>Custom Chat Window</strong> Widget Studio with interactive Live Preview, presets (Default, OLED, Minimal, Glass), colors, sliders, and JSON export/import</em></sub>
</p>

---

## Features

- **Interactive MCP App UI Directly in Chat (Zero CDP Required)**:
  - Self-contained SEP-1865 MCP App (`ui://quota-auto-resume/dashboard.html`, `text/html;profile=mcp-app`) with zero external assets and no `--remote-debugging-port` flag.
  - Renders inline in chat via `get_quota_status`, `list_queue`, and `list_conversations`, and opens in Antigravity's `aux_pane` or `global` sidebar via `open_dashboard`.
  - Displays live 5h & weekly countdowns, 24h SVG sparklines, Burn Rate ETA, active-chat quick controls, queue management (`Arm` / `Disarm` / `Snooze +15m/+1h` / `Pause` / `Resume now` / `Pause all`), and one-click discovery/queueing of quota-limited background chats.
- **Auto-Discovery & Bulk Queueing (`ConversationService/ListConversations`)**:
  - Automatically discovers recent background conversations across projects via `ConversationService/ListConversations` (scanning top-50 so quota-limited chats bubble to the top), enriched with local SQLite DB inspection and `Stop`-hook signals, with automatic local fallback if the Language Server is unavailable.
  - Available in the sidebar's **Recent conversations** panel (`All` / `Quota-limited` filter, multi-select checkboxes, **Queue all quota-limited** / **Queue selected**), MCP App UI, MCP tools (`list_conversations`, `arm_all_limited`), and CLI (`conversations`, `arm-all-limited`).
- **Inline Checkbox Directly Inside Quota-Limit Chat Messages (Optional CDP)**:
  Injects a theme-aware Shadow-DOM **`Auto resume task after quota refresh`** card directly inside the chat quota-limit banner (with an automatic composer fallback if the banner layout changes). Compatible with `agy-capsule` and adapts to Antigravity's dark and light themes.
- **5-Hour & Weekly Quota Tracking (`5h` & `Weekly`)**:
  Reads live quota buckets (`5h` and `weekly`) per model group (`Gemini`, `Claude`, `Argon`, `Carbon`, etc.) via the local Antigravity Language Server (`RetrieveUserQuotaSummary`), with renderer fallback and reset-time parsing directly from error text.
  - **Weekly-Limit Priority**: when the weekly bucket is exhausted (`0%`), the plugin waits for the weekly reset even if the 5-hour window resets earlier.
  - **Post-Reset Verification**: waits a configurable buffer (default `15s`) and re-verifies that the server quota actually flipped to `> 0%` before sending the resume message.
- **Safe Automatic Resume**:
  - Uses Antigravity's official sidecar interface (`agentapi send-message <conversationId> <prompt>`), working seamlessly even for background tabs and cross-project conversations.
  - **Sleep & Restart Resilience**: persists the queue on disk (`~/.gemini/config/quota-auto-resume/state.json`) and checks wall-clock time every 5 seconds — waking a laptop after a 5-hour sleep immediately triggers verification and resume.
  - **Duplicate Guard**: if you manually switch models, add credits, or continue the chat yourself before the reset, the plugin detects new conversation steps in SQLite / `RUN_STATE_RUNNING` and cancels the pending auto-resume.
- **Smart Queue, Scheduling, Snooze & Loop Control**:
  - **Priorities (`↑`/`↓`) & Sequential Mode (`1 by 1`)**: reorder queued tasks and optionally launch them strictly one-by-one, waiting for `RUN_STATE_IDLE` of the previous chat and/or a configurable `N`-second stagger delay.
  - **Scheduled Launch / Snooze + Bulk Actions**: schedule a local run time (`HH:MM`) or `+N` minutes, quick Snooze buttons (`+15m` / `+1h`), and clear timer controls directly in both the **inline chat widget** (`Resume` tab) and the sidebar, plus `Pause all` / `Clear queue` bulk actions.
  - **Until-Done Loops (`1×` / `∞` with Auto-Completion)**: repeats resume cycles up to a configurable limit and automatically marks the task `completed` with a Toast/Webhook notification once the agent finishes cleanly (`NO_TOOL_CALL` + `fullyIdle`).
  - **Graceful Checkpoint (`PreInvocation` Hook) → `{handoff}`**: when the active group's quota drops below the threshold (default `≤ 5%` or Burn Rate ETA `≤ 3 min`), quietly prompts the agent to finish its current atomic edit and call the `save_checkpoint({ conversationId, done, nextStep, files })` MCP tool; `{handoff}` then automatically expands in the resume prompt.
  - **Crash & Wake-from-Sleep Recovery**: automatically recovers tasks interrupted mid-`resuming` and applies a wake-from-sleep grace period after system clock jumps (`> 60s`) so the network and Language Server can settle.
  - **Separate 5h / Weekly Rules**: optionally auto-arm only on 5-hour limits while skipping weekly limits.
  - **Quiet Hours & Git / Branch Guard**: defer automatic resumes during blocked local hours, and automatically pause a task with a warning if the git branch changed or new commits appeared while waiting.
- **Persistent 72h Usage History (Sparklines), Burn Rate & Event-Driven Wake Lock**:
  - Stores a lightweight 72-hour ring buffer (`quota_history.json`) for instant Burn Rate ETA after restarts, compact SVG sparklines per model group, and 24-hour consumption stats.
  - Optional OS sleep prevention with **"Only on AC power"** battery-aware release: on Windows, runs a single long-lived event-driven `-MTA` PowerShell worker (`SetThreadExecutionState` + `SystemEvents.PowerModeChanged` + `GetSystemPowerStatus`) with exponential crash backoff and zero periodic `powershell.exe` spawns; on macOS uses `caffeinate` + `pmset`; on Linux uses `systemd-inhibit` + `/sys/class/power_supply`.
- **Desktop Notifications, External Webhooks & Security Hardening**:
  - Native Windows WinRT Toast notifications (`ToastNotificationManager`), macOS `osascript`, and Linux `notify-send`.
  - Webhook alerts (**Telegram / Discord / Slack / ntfy / Generic JSON**) with **automatic retries** (exponential backoff + `Retry-After`), **per-event filtering** (`resumed`, `completed`, `failed`, `low_quota`, `git_guard_paused`, `armed`), and a **Test notification** button in settings.
  - **Secret Masking**: `webhookUrl` tokens, credentials, and query values are masked across all MCP tools, MCP resources, and CLI outputs while keeping the real URL safely persisted on disk (echoed masked placeholders never overwrite stored secrets).
  - **Race-Free Per-Conversation Hook Storage**: `Stop` and `PreInvocation` hooks write atomic per-conversation JSON files (`hook_events/`, `conversation_context/`, `checkpoint_state/`) with path-traversal and Windows reserved-name protection (while remaining backward-compatible with legacy monolithic JSON files), eliminating contention across parallel chats.
- **AUX_PANE Sidebar (`Auto-Resume`), Left-Sidebar Launcher & Inline Widget Studio**:
  - Clean 4-tab layout (**Monitor** · **Chats** · **Widget** · **Settings** with categorized sub-tabs and progressive disclosure hiding inactive sub-options), toggleable 24h sparklines, inline queue task editor (with **live expanded prompt preview**), **Recent conversations** bulk picker, custom prompt presets, `{lastTask}` / `{handoff}` variables, and Widget Studio with live preview and JSON export/import.
  - **One-Click Left Sidebar Button (CDP)**: mounts a native-styled **Auto-Resume** entry directly under **Customizations** in Antigravity's left sidebar with a live armed-queue counter badge — focuses the native sidecar tab if open or slides out a full interactive right-docked drawer instantly without navigating through plugin settings.
  - Low-overhead polling: sidebar ticks countdowns locally every `1s`, syncs overview every `4s`, and refreshes recent conversations every `12s`; `settings.json`, SQLite conversation DBs, and per-conversation hook files are cached by `mtimeMs`/`size`.
  - Inline chat widget & launcher run on a debounced `MutationObserver` (no full DOM/Fiber scans on every tick).
- **Built-in Zero-Dep MCP Server (`mcp_config.json`), `Stop` + `PreInvocation` Hooks, `/auto-resume` Skill & CLI**:
  - **14 MCP tools** (13 model-facing + 1 app-only `bulk_queue_action`) with Tool Annotations: `get_quota_status`, `list_queue`, `open_dashboard`, `list_conversations`, `arm_all_limited`, `arm_conversation`, `disarm_conversation`, `update_task`, `bulk_queue_action`, `resume_now`, `get_history`, `get_settings`, `update_settings`, `save_checkpoint`.
  - **4 MCP resources**: `auto-resume://status`, `auto-resume://queue`, `auto-resume://history`, and `ui://quota-auto-resume/dashboard.html` (`text/html;profile=mcp-app`) over an authenticated loopback API (`control.json`).

---

## Installation

Requirements: **Node.js >= 22.5** (for built-in `node:sqlite`, `WebSocket`, and `fetch`; zero external npm dependencies).

### Windows

Run the installer script from the repository folder:

```bat
install.bat
```

### macOS / Linux

```sh
sh install.sh
```

The plugin is installed to `~/.gemini/config/plugins/quota-auto-resume`. Your settings and queue state are stored separately in `~/.gemini/config/quota-auto-resume/` and are preserved across updates.

### Activation in Antigravity

1. Open **Customizations → Installed** in Antigravity and make sure **Auto-Resume** is enabled.
2. Enable the **Auto-Resume** sidecar / extension in the **Extensions** sidebar.
   - **Zero-CDP interactive UI works immediately**: use the **Auto-Resume** sidebar panel, the `Stop` hook, or the built-in **MCP App UI** directly in chat / `aux_pane` / global sidebar (`get_quota_status`, `list_queue`, `list_conversations`, `open_dashboard`).
3. **(Optional) To also embed the Shadow-DOM checkbox directly inside native quota-limit error cards** (just like `agy-capsule`), launch Antigravity with local remote debugging enabled:
   ```text
   --remote-debugging-port=0 --remote-debugging-address=127.0.0.1
   ```
   > If you already use `agy-capsule`, this flag is already enabled — no extra configuration is needed.

---

## Architecture

```text
quota-auto-resume/
├── plugin.json                     # Antigravity plugin manifest
├── hooks.json                      # Stop and PreInvocation hooks
├── mcp_config.json                 # Built-in zero-dep MCP server configuration
├── scripts/
│   ├── quota-hook.mjs              # Stop hook handler (per-file hook_store + ∞ auto-completion)
│   ├── pre-invocation-hook.mjs     # PreInvocation hook handler (Graceful Checkpoint → save_checkpoint)
│   ├── mcp-server.mjs              # Zero-dep stdio MCP server (14 tools + 4 resources incl. MCP App UI)
│   ├── auto-resume-cli.mjs         # CLI for controlling the running sidecar (/auto-resume)
│   └── check.mjs                   # Zero-dep syntax, manifest, version-sync & bundle checker
├── jsconfig.json                   # Zero-build JSDoc type-checking config (`tsc --noEmit`)
├── skills/auto-resume/SKILL.md     # /auto-resume skill definition
├── assets/logo.svg                 # Plugin icon
├── .github/workflows/ci.yml        # GitHub Actions CI (Linux/Windows/macOS: check + typecheck + test)
└── sidecars/quota_auto_resume/
    ├── sidecar.json                # Sidecar & AUX_PANE panel definition
    ├── server.mjs                  # Entry point: scheduler, discovery, panel API, control server, CDP
    ├── version.mjs                 # Single source of truth for version from plugin.json
    ├── fs_utils.mjs                # Atomic JSON writes with Windows renameSync retries
    ├── loopback_fetch.mjs          # Loopback-only HTTP helper for local LS & control server calls
    ├── hook_store.mjs              # Race-free per-conversation hook/context/checkpoint file store
    ├── quota_errors.mjs            # Quota error classifier and reset-time parser
    ├── quota_tracker.mjs           # 5h & weekly quota tracker, Burn Rate & 72h sparkline history
    ├── conversation_reader.mjs     # Read-only SQLite/protobuf conversation reader (+ {lastTask})
    ├── conversation_discovery.mjs  # ListConversations auto-discovery & bulk queueing (top-50 scan)
    ├── mcp_app_ui.mjs              # Self-contained SEP-1865 MCP App HTML view (zero CDP)
    ├── prompt_expander.mjs         # Prompt template expander (+ {handoff}) shared by Node & UI
    ├── queue_policy.mjs            # Quiet Hours, scheduling, priorities, sequential gate
    ├── state_store.mjs             # Persistent task store (with crash recovery) & handoff checkpoints
    ├── resume_scheduler.mjs        # Scheduler coordinator, tick loop, wake-from-sleep grace period
    ├── scheduler_tasks.mjs         # Task CRUD, arm/disarm, snooze, pause/unpause, checkpoints
    ├── scheduler_signals.mjs       # Hook/DOM/DB quota signal ingestion & normal_stop handling
    ├── scheduler_execution.mjs     # Pre-launch gates (Quiet Hours, Git Guard, sequential) & resume runner
    ├── scheduler_views.mjs         # Conversation/overview/history view-model builders
    ├── git_guard.mjs               # Git / Branch Guard for workspacePaths
    ├── wake_lock.mjs               # Event-driven -MTA Windows worker & macOS/Linux battery-aware wake lock
    ├── widget_shared.mjs           # Shared widget helpers, timers, and prompt presets
    ├── chat_injector.mjs           # CDP injector facade
    ├── cdp/
    │   ├── client.mjs              # CDP discovery, WebSocket client, and sync loop
    │   ├── dom_scanner.mjs         # DOM / React Fiber scanner and quota-banner classifier
    │   ├── widget_assets.mjs       # Shadow DOM CSS, EN/RU localization, and card template
    │   ├── widget_renderer.mjs     # Shadow DOM card renderer, bindings & Snooze/Schedule controls
    │   ├── widget_observer.mjs     # Debounced MutationObserver DOM-scan controller
    │   ├── launcher.mjs            # Left-sidebar Auto-Resume launcher button & slide-over drawer
    │   └── widget_runtime.mjs      # Composed CDP widget & launcher runtime coordinator
    ├── sidebar_ui.mjs              # Zero-bundler sidebar HTML assembler
    ├── ui/
    │   ├── sidebar.html            # Sidebar panel HTML template
    │   ├── sidebar.css             # Panel styles, sparklines, prompt preview & studio controls
    │   ├── sidebar_core.js         # Core state, i18n, API transport, sparklines & 1s ticker
    │   ├── widget_studio.js        # Interactive Live Preview & inline widget customizer
    │   ├── sidebar.js              # Monitor view, recent chats bulk picker, task editor & settings
    │   └── i18n.mjs                # EN / RU localization dictionaries
    ├── host_bridge.mjs             # Async agentapi & ConversationService (List/Get) client
    ├── settings.mjs                # Persistent settings, webhookUrl secret masking & mtime cache
    ├── notifier.mjs                # Native Windows Toast & retrying Webhook notifier with event filter
    └── watchdog.mjs                # Language Server watchdog & recursive self-reload
```

---

## Testing & Validation

```bash
npm run check
npm run typecheck
npm test
agy plugin validate --strict .
```

## License

[MIT](LICENSE)

---

<p align="center">
  If you enjoy using <strong>Auto-Resume for Antigravity</strong>, consider supporting the project:<br /><br />
  <a href="https://ko-fi.com/vadson"><img src="https://storage.ko-fi.com/cdn/brandasset/v2/support_me_on_kofi_blue.png" alt="Support me on Ko-fi" height="54" /></a>
  &nbsp;&nbsp;
  <a href="https://buymeacoffee.com/vadson"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="54" /></a>
</p>
