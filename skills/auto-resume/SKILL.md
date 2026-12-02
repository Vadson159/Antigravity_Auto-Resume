---
name: auto-resume
description: >-
  Check 5-hour and weekly quota reset timers, burn-rate predictions, and control
  the running Auto-Resume sidecar (arm/disarm conversations with custom prompts,
  loop mode, queue priority, quiet hours, webhooks, wake lock, and git guard).
  Use when the user asks about quota timers, burn rate, armed conversations, or
  wants to enable, edit, reorder, unpause, or disable auto-resume for a chat.
---

# Auto-Resume

Use this skill to inspect live 5-hour and weekly quota timers (including burn-rate
forecasts and 24h sparkline analytics) and manage the Auto-Resume queue.

## Preferred: Built-in MCP Tools & Resources (No Terminal Required)

When the `quota-auto-resume` MCP server (`mcp_config.json`) is enabled, prefer calling its tools directly:
- `get_quota_status` (`{ conversationId?, refresh? }`) — live 5h/weekly timers, burn rate, quiet hours, wake lock & active conversation status (renders an interactive MCP App card inline in chat without CDP!)
- `list_queue` — list armed/scheduled conversations in priority order (renders an interactive MCP App card inline in chat with Arm / Snooze / Pause / Resume Now buttons!)
- `open_dashboard` (`{ conversationId?, refresh? }`) — open the full interactive Auto-Resume MCP App in the side pane (`aux_pane`) or left sidebar (`global`)
- `list_conversations` (`{ limit?, projectId?, onlyQuotaLimited? }`) — discover recent background chats via `ConversationService/ListConversations` and highlight those stopped on a quota limit
- `arm_all_limited` (`{ projectId?, resumePrompt?, loopMode?, maxCycles? }`) — bulk-arm all discovered quota-limited conversations into the Auto-Resume queue
- `get_history` (`{ limit?, conversationId?, status? }`) — recent auto-resume history events and wait-savings stats
- `get_settings` / `update_settings` — inspect or update plugin settings (queue mode, quiet hours, webhook filters with masked `webhookUrl` secrets, checkpoint thresholds, etc.)
- `arm_conversation` (`{ conversationId, projectId?, resumePrompt?, quotaGroup?, loopMode?, maxCycles?, scheduleTime?, delayMinutes?, ... }`) — arm on quota refresh or schedule at `HH:MM` / `+N` minutes (prompts support `{lastTask}`, `{handoff}`, `{branch}`, `{pauseDuration}`, `{cycle}`, `{remainingCycles}`)
- `update_task` (`{ conversationId, resumePrompt?, quotaGroup?, loopMode?, maxCycles?, priority?, snoozeMinutes?, scheduleTime?, clearSchedule?, paused? }`) — edit, snooze, reschedule, or pause/unpause a queued task
- `disarm_conversation` (`{ conversationId, reason? }`) — cancel auto-resume for a conversation
- `resume_now` (`{ conversationId }`) — trigger an immediate resume message for a conversation
- `save_checkpoint` (`{ conversationId, done?, nextStep?, files? }`) — persist a Graceful Checkpoint handoff note so `{handoff}` is automatically injected on auto-resume

MCP Resources exposed by the server:
- `auto-resume://status` — live quota timers, burn rate, quiet hours, and wake lock JSON
- `auto-resume://queue` — priority-ordered armed/scheduled queue JSON
- `auto-resume://history` — recent auto-resume history & stats JSON
- `ui://quota-auto-resume/dashboard.html` (`text/html;profile=mcp-app`) — interactive MCP App dashboard HTML

## Fallback: Live CLI Control Commands

If MCP tools are unavailable, use the CLI (`scripts/auto-resume-cli.mjs`) inside this plugin's root folder
(two levels up from this `SKILL.md` file):

- **Windows (PowerShell)**:
  ```powershell
  $CLI = "$env:USERPROFILE\.gemini\config\plugins\quota-auto-resume\scripts\auto-resume-cli.mjs"
  node $CLI status --json
  ```
- **macOS / Linux**:
  ```bash
  CLI="$HOME/.gemini/config/plugins/quota-auto-resume/scripts/auto-resume-cli.mjs"
  node "$CLI" status --json
  ```

> When the user says *"this chat"* / *"этот чат"*, use the **Conversation ID**
> provided in your `<user_information>` block as `<conversationId>`.

## Live Control Commands

The CLI communicates directly with the running sidecar's authenticated loopback
control server (`~/.gemini/config/quota-auto-resume/control.json`).

### 1. Check timers, burn rate, queue, quiet hours & wake lock
```bash
node "$CLI" status --conversation "<conversationId>" --json
```
Or human-readable summary:
```bash
node "$CLI" status
```

### 2. Arm the current conversation (with custom prompt / loop / workspace)
Example: *"поставь этот чат на авто-возобновление с промптом «допиши тесты»"*
```bash
node "$CLI" arm "<conversationId>" --prompt "Допиши тесты" --json
```
Optional flags:
- `--loop once|until_done` — single resume (`1×`) or repeat in standby until done (`∞`, auto-completes on clean finish)
- `--max-cycles <1..20>` — maximum auto-resume cycles in `until_done` mode
- `--at HH:MM` or `--in <minutes>` — schedule a delayed launch at local time or after N minutes
- `--group "<Quota Group>"` — pin a specific quota group (e.g. `"Gemini Models"`)
- `--model "<Model Name>"` — explicit model name
- `--workspace "<workspacePath>"` — attach workspace path for Git / Branch Guard
- `--last-task "<text>"` — context used for `{lastTask}` template variable

### 3. Edit, snooze, or bulk-control queued tasks
```bash
node "$CLI" update "<conversationId>" --prompt "Заверши текущий шаг: {lastTask} ({branch}, пауза {pauseDuration})" --loop until_done --max-cycles 3 --json
node "$CLI" snooze "<conversationId>" 15 --json
node "$CLI" pause-all --json
node "$CLI" unpause-all --json
node "$CLI" clear-queue --json
```

### 4. Reorder queue priority (`up`, `down`, or 0-based index)
```bash
node "$CLI" reorder "<conversationId>" up --json
```

### 5. Unpause a task paused by Git / Branch Guard
```bash
node "$CLI" unpause "<conversationId>" --json
```

### 6. Disarm / cancel or trigger immediate resume
```bash
node "$CLI" disarm "<conversationId>" --json
node "$CLI" resume-now "<conversationId>" --json
```

### 7. Inspect or change plugin settings live
```bash
node "$CLI" settings get
node "$CLI" settings set queueMode sequential
node "$CLI" settings set autoArmScope 5h_only
node "$CLI" settings set quietHoursEnabled true
node "$CLI" settings set quietHoursStart 23:00
node "$CLI" settings set quietHoursEnd 08:00
node "$CLI" settings set keepAwakeOn5h true
node "$CLI" settings set gitGuardEnabled true
node "$CLI" settings set lowQuotaWarningPct 15
```

### 8. Discover recent quota-limited chats & bulk-queue them
```bash
node "$CLI" conversations --limited --json
node "$CLI" arm-all-limited --json
```

### 9. Save a Graceful Checkpoint handoff, refresh quota, clear history, or test notifications
```bash
node "$CLI" checkpoint "<conversationId>" --done "Implemented parser" --next "Run tests" --files "a.mjs,b.mjs" --json
node "$CLI" refresh --json
node "$CLI" clear-history --json
node "$CLI" test-notify --json
```

## Opening the Sidebar Panel

When the `quota-auto-resume/quota_auto_resume` sidecar is enabled and running,
you can also surface a clickable pill to open its panel in the side pane:

```markdown
[Auto-Resume](sidecar://quota-auto-resume/quota_auto_resume/)
```

## Persistent State Files (Offline Reference)

- `~/.gemini/config/quota-auto-resume/state.json` — armed queue, cycle counters, stats, and recent history.
- `~/.gemini/config/quota-auto-resume/handoff_checkpoints.json` — saved Graceful Checkpoint handoff notes used by `{handoff}`.
- `~/.gemini/config/quota-auto-resume/settings.json` — plugin preferences, queue mode, quiet hours, webhook config, and widget theme.
- `~/.gemini/config/quota-auto-resume/hook_events/<conversationId>.json` — per-conversation quota-limit & normal-stop events captured race-free by the `Stop` lifecycle hook.
- `~/.gemini/config/quota-auto-resume/control.json` — active sidecar loopback control port & auth token (present while sidecar is running).
