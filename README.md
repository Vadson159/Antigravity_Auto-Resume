# Auto-Resume for Antigravity

A zero-dependency plugin for **Google Antigravity** that adds an **`Auto resume task after quota refresh`** checkbox directly inside quota-limit chat messages (just like Claude Code), tracks **5-hour** and **weekly** quota reset timers, and automatically resumes paused agent tasks once quota refreshes.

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

- **Inline Checkbox Directly Inside Quota-Limit Chat Messages**:
  Injects a theme-aware Shadow-DOM **`Auto resume task after quota refresh`** card directly inside the chat quota-limit banner (with an automatic composer fallback if the banner layout changes). Compatible with `agy-capsule` and adapts to Antigravity's dark and light themes.
- **5-Hour & Weekly Quota Tracking (`5h` & `Weekly`)**:
  Reads live quota buckets (`5h` and `weekly`) per model group (`Gemini`, `Claude`, `Argon`, `Carbon`, etc.) via the local Antigravity Language Server (`RetrieveUserQuotaSummary`), with renderer fallback and reset-time parsing directly from error text.
  - **Weekly-Limit Priority**: when the weekly bucket is exhausted (`0%`), the plugin waits for the weekly reset even if the 5-hour window resets earlier.
  - **Post-Reset Verification**: waits a configurable buffer (default `15s`) and re-verifies that the server quota actually flipped to `> 0%` before sending the resume message.
- **Safe Automatic Resume**:
  - Uses Antigravity's official sidecar interface (`agentapi send-message <conversationId> <prompt>`), working seamlessly even for background tabs.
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
- **Persistent 72h Usage History (Sparklines), Burn Rate & Battery-Aware Wake Lock**:
  - Stores a lightweight 72-hour ring buffer (`quota_history.json`) for instant Burn Rate ETA after restarts, compact SVG sparklines per model group, and 24-hour consumption stats.
  - Optional OS sleep prevention (`SetThreadExecutionState` / `caffeinate` / `systemd-inhibit`) with an **"Only on AC power"** mode that releases the wake lock automatically on laptop battery.
- **Desktop Notifications & External Webhooks**:
  - Native Windows WinRT Toast notifications (`ToastNotificationManager`), macOS `osascript`, and Linux `notify-send`.
  - Webhook alerts (**Telegram / Discord / Slack / ntfy / Generic JSON**) with **automatic retries** (exponential backoff + `Retry-After`), **per-event filtering** (`resumed`, `completed`, `failed`, `low_quota`, `git_guard_paused`, `armed`), and a **Test notification** button in settings.
- **AUX_PANE Sidebar (`Auto-Resume`) & Inline Widget Studio**:
  - Inline queue task editor (resume prompt with **live expanded preview**, `quotaGroup`, loop mode, schedule), **custom prompt presets**, template variables `{lastTask}` (read directly from SQLite `step_type = 14`), `{handoff}`, `{pauseDuration}`, `{branch}`, `{remainingCycles}`, History stats, and Widget Studio with live preview and JSON theme export/import.
  - Low-overhead polling: sidebar ticks countdowns locally every `1s` while syncing with the backend every `4s`; `settings.json` and `hook_events.json` are cached by `mtimeMs`/`size`.
  - Inline chat widget runs on a debounced `MutationObserver` (no full DOM/Fiber scans on every tick).
- **Built-in Zero-Dep MCP Server (`mcp_config.json`), `Stop` + `PreInvocation` Hooks, `/auto-resume` Skill & CLI**:
  - 10 MCP tools with Tool Annotations (`get_quota_status`, `list_queue`, `get_history`, `get_settings`, `update_settings`, `arm_conversation`, `disarm_conversation`, `update_task`, `resume_now`, `save_checkpoint`) and 3 MCP resources (`auto-resume://status`, `auto-resume://queue`, `auto-resume://history`) over an authenticated loopback API (`control.json`).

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
3. **To display the checkbox directly inside chat quota-limit messages** (just like `agy-capsule`), launch Antigravity with local remote debugging enabled:
   ```text
   --remote-debugging-port=0 --remote-debugging-address=127.0.0.1
   ```
   > If you already use `agy-capsule`, this flag is already enabled — no extra configuration is needed.
   > Without this flag, the plugin still works fully through the **Auto-Resume** sidebar panel and the `Stop` hook.

---

## Architecture

```text
quota-auto-resume/
├── plugin.json                     # Antigravity plugin manifest
├── hooks.json                      # Stop and PreInvocation hooks
├── mcp_config.json                 # Built-in zero-dep MCP server configuration
├── scripts/
│   ├── quota-hook.mjs              # Stop hook handler (quota limits + ∞ auto-completion)
│   ├── pre-invocation-hook.mjs     # PreInvocation hook handler (Graceful Checkpoint → save_checkpoint)
│   ├── mcp-server.mjs              # Zero-dependency stdio MCP server (10 tools + 3 resources)
│   ├── auto-resume-cli.mjs         # CLI for controlling the running sidecar (/auto-resume)
│   └── check.mjs                   # Zero-dep syntax, manifest, version-sync & bundle checker
├── jsconfig.json                   # Zero-build JSDoc type-checking config (`tsc --noEmit`)
├── skills/auto-resume/SKILL.md     # /auto-resume skill definition
├── assets/logo.svg                 # Plugin icon
├── .github/workflows/ci.yml        # GitHub Actions CI (Linux/Windows/macOS: check + typecheck + test)
└── sidecars/quota_auto_resume/
    ├── sidecar.json                # Sidecar & AUX_PANE panel definition
    ├── server.mjs                  # Entry point: scheduler, panel API, control server, CDP
    ├── version.mjs                 # Single source of truth for version from plugin.json
    ├── fs_utils.mjs                # Atomic JSON writes with Windows renameSync retries
    ├── quota_errors.mjs            # Quota error classifier and reset-time parser
    ├── quota_tracker.mjs           # 5h & weekly quota tracker, Burn Rate & 72h sparkline history
    ├── conversation_reader.mjs     # Read-only SQLite/protobuf conversation reader (+ {lastTask})
    ├── prompt_expander.mjs         # Prompt template expander (+ {handoff}) shared by Node & UI
    ├── queue_policy.mjs            # Quiet Hours, scheduling, priorities, sequential gate
    ├── state_store.mjs             # Persistent task store (with crash recovery) & handoff checkpoints
    ├── resume_scheduler.mjs        # State machine, loop cycles, wake-from-sleep grace period
    ├── git_guard.mjs               # Git / Branch Guard for workspacePaths
    ├── wake_lock.mjs               # Battery-aware OS wake lock (Win32 / macOS / Linux)
    ├── widget_shared.mjs           # Shared widget helpers, timers, and prompt presets
    ├── chat_injector.mjs           # CDP injector facade
    ├── cdp/
    │   ├── client.mjs              # CDP discovery, WebSocket client, and sync loop
    │   ├── dom_scanner.mjs         # DOM / React Fiber scanner and quota-banner classifier
    │   ├── widget_assets.mjs       # Shadow DOM CSS, EN/RU localization, and card template
    │   └── widget_runtime.mjs      # MutationObserver-driven Shadow DOM widget (Snooze/Schedule/Style)
    ├── sidebar_ui.mjs              # Zero-bundler sidebar HTML assembler
    ├── ui/
    │   ├── sidebar.html            # Sidebar panel HTML template
    │   ├── sidebar.css             # Panel styles, sparklines, prompt preview & studio controls
    │   ├── sidebar_core.js         # Core state, i18n, API transport, sparklines & 1s ticker
    │   ├── widget_studio.js        # Interactive Live Preview & inline widget customizer
    │   ├── sidebar.js              # Monitor view, task editor (with live preview) & settings
    │   └── i18n.mjs                # EN / RU localization dictionaries
    ├── host_bridge.mjs             # Async agentapi & ConversationService client
    ├── settings.mjs                # Persistent settings (including webhookEvents) with mtime cache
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
