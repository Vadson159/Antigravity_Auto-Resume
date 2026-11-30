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
forecasts) and send live commands directly to the running Auto-Resume sidecar via
its CLI (`scripts/auto-resume-cli.mjs`).

## Locating the CLI

The CLI lives at `scripts/auto-resume-cli.mjs` inside this plugin's root folder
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
- `--loop once|until_done` — single resume (`1×`) or repeat in standby until done (`∞`)
- `--max-cycles <1..20>` — maximum auto-resume cycles in `until_done` mode
- `--group "<Quota Group>"` — pin a specific quota group (e.g. `"Gemini Models"`)
- `--model "<Model Name>"` — explicit model name
- `--workspace "<workspacePath>"` — attach workspace path for Git / Branch Guard
- `--last-task "<text>"` — context used for `{lastTask}` template variable

### 3. Edit an armed task (prompt, quota group, loop mode, priority)
```bash
node "$CLI" update "<conversationId>" --prompt "Заверши текущий шаг: {lastTask}" --loop until_done --max-cycles 3 --json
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

### 8. Refresh quota, clear history, or test notifications
```bash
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
- `~/.gemini/config/quota-auto-resume/settings.json` — plugin preferences, queue mode, quiet hours, webhook config, and widget theme.
- `~/.gemini/config/quota-auto-resume/hook_events.json` — recent quota-limit stops captured by the `Stop` lifecycle hook.
- `~/.gemini/config/quota-auto-resume/control.json` — active sidecar loopback control port & auth token (present while sidecar is running).
