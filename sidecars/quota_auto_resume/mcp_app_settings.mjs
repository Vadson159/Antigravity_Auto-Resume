// Styles, EN/RU i18n strings, and client-side view renderers for the MCP App
// Activity, Widget Studio, and Settings tabs (injected into mcp_app_ui.mjs).
// Zero external dependencies; DOM helpers stay compatible with minimal DOM test harnesses.

export const MCP_APP_SETTINGS_CSS = `
  .app-tabs {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 3px;
    padding: 3px;
    border-radius: 10px;
    background: var(--surface-2);
    border: 1px solid var(--border);
  }
  .app-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 0;
    border: 0;
    border-radius: 7px;
    padding: 6px 8px;
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.12s ease, color 0.12s ease;
  }
  .app-tab:hover { color: var(--fg); }
  .app-tab.active {
    background: var(--surface);
    color: var(--fg);
    font-weight: 600;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2), 0 0 0 1px var(--border);
  }
  .subtabs {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
  }
  .subtab {
    border: 1px solid var(--border);
    background: transparent;
    color: var(--fg-muted);
    border-radius: 999px;
    padding: 4px 11px;
    font: inherit;
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
  }
  .subtab:hover { color: var(--fg); border-color: var(--border-2); }
  .subtab.active {
    background: color-mix(in srgb, var(--accent) 14%, var(--surface));
    border-color: color-mix(in srgb, var(--accent) 44%, var(--border));
    color: var(--fg);
    font-weight: 600;
  }
  .surface {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .surface.is-disabled { opacity: 0.52; }
  .set-list { display: flex; flex-direction: column; }
  .set-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 9px 0;
    border-top: 1px solid var(--border);
    flex-wrap: wrap;
  }
  .set-row:first-child { border-top: 0; padding-top: 0; }
  .set-row:last-child { padding-bottom: 0; }
  .set-row.sub {
    border-top: 0;
    margin-left: 6px;
    padding: 4px 0 9px 11px;
    border-left: 2px solid color-mix(in srgb, var(--accent) 36%, var(--border));
  }
  .set-row.stacked {
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
  }
  .set-info {
    flex: 1;
    min-width: 170px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .set-name { font-size: 12.5px; font-weight: 500; color: var(--fg); }
  .set-desc { font-size: 11px; color: var(--fg-muted); line-height: 1.38; }
  .set-ctrl {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .switch {
    position: relative;
    display: inline-flex;
    width: 36px;
    height: 20px;
    flex-shrink: 0;
    cursor: pointer;
  }
  .switch input { position: absolute; opacity: 0; width: 0; height: 0; }
  .switch-track {
    width: 100%;
    height: 100%;
    border-radius: 999px;
    background: color-mix(in srgb, var(--fg) 16%, transparent);
    border: 1px solid var(--border-2);
    transition: background 0.14s ease, border-color 0.14s ease;
  }
  .switch-track::after {
    content: "";
    position: absolute;
    top: 2px;
    left: 2px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: #ffffff;
    transition: transform 0.14s ease;
  }
  .switch input:checked + .switch-track {
    background: linear-gradient(135deg, var(--accent-2), var(--accent));
    border-color: transparent;
  }
  .switch input:checked + .switch-track::after { transform: translateX(16px); }
  .switch input:disabled + .switch-track { opacity: 0.45; cursor: default; }
  .seg {
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    border-radius: 8px;
    background: var(--surface-2);
    border: 1px solid var(--border);
  }
  .seg-opt {
    border: 0;
    border-radius: 6px;
    padding: 3px 9px;
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
  }
  .seg-opt:hover:not(:disabled) { color: var(--fg); }
  .seg-opt.active {
    background: var(--surface);
    color: var(--fg);
    font-weight: 600;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18), 0 0 0 1px var(--border);
  }
  .seg-opt:disabled { opacity: 0.45; cursor: default; }
  .num-wrap {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border-radius: 8px;
    border: 1px solid var(--border-2);
    background: var(--surface-2);
    font-size: 11.5px;
    color: var(--fg-muted);
  }
  .num-inp {
    width: 46px;
    border: 0;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-weight: 600;
    text-align: right;
    font-variant-numeric: tabular-nums;
    outline: none;
  }
  .txt-inp, .sel-inp, .time-inp {
    padding: 5px 9px;
    border-radius: 8px;
    border: 1px solid var(--border-2);
    background: var(--surface-2);
    color: var(--fg);
    font: inherit;
    font-size: 12px;
    outline: none;
  }
  .txt-inp { flex: 1; min-width: 140px; }
  .txt-inp:focus, .sel-inp:focus, .time-inp:focus, .prompt-box:focus { border-color: var(--accent); }
  .sel-inp option { background: var(--surface); color: var(--fg); }
  .prompt-box {
    width: 100%;
    padding: 9px 11px;
    border-radius: 9px;
    border: 1px solid var(--border-2);
    background: var(--surface-2);
    color: var(--fg);
    font: inherit;
    font-size: 12px;
    line-height: 1.45;
    resize: vertical;
    min-height: 64px;
    outline: none;
  }
  .inp-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    width: 100%;
  }
  .chip-row {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--fg-2);
    border-radius: 999px;
    padding: 3px 9px;
    font: inherit;
    font-size: 11px;
    cursor: pointer;
  }
  .chip:hover:not(:disabled) { border-color: var(--border-2); color: var(--fg); }
  .chip.var {
    font-family: var(--mono);
    color: var(--accent);
    border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
  }
  .chip-del {
    border: 0;
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    cursor: pointer;
    padding: 0 2px;
    line-height: 1;
  }
  .chip-del:hover { color: var(--danger); }
  .check-lbl {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    color: var(--fg-2);
    cursor: pointer;
    user-select: none;
  }
  .check-lbl input { accent-color: var(--accent); margin: 0; }
  .ev-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(115px, 1fr));
    gap: 6px;
    width: 100%;
  }
  .field-col {
    display: flex;
    flex-direction: column;
    gap: 5px;
    flex: 1;
    min-width: 150px;
  }
  .field-lbl {
    font-size: 11px;
    font-weight: 600;
    color: var(--fg-muted);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .wh-box {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-top: 10px;
    border-top: 1px solid var(--border);
  }
  .wh-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
    gap: 10px;
  }
  .hint-line { font-size: 11px; color: var(--fg-muted); line-height: 1.4; }
  .pw-shell {
    border: 1px solid var(--border);
    border-radius: 11px;
    overflow: hidden;
    background: var(--bg);
  }
  .pw-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 11px;
    border-bottom: 1px solid var(--border);
    background: var(--surface-2);
    flex-wrap: wrap;
  }
  .pw-canvas {
    padding: 14px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .pw-canvas[data-backdrop="oled"] { background: #050507; color: #f4f4f5; }
  .pw-canvas[data-backdrop="light"] { background: #f4f4f6; color: #18181b; }
  .pw-composer {
    width: 100%;
    padding: 8px 11px;
    border-radius: 9px;
    border: 1px dashed var(--border-2);
    font-size: 11.5px;
    color: var(--fg-muted);
  }
  .pw-host {
    width: var(--pw-max-width, 100%);
    align-self: var(--pw-align, center);
  }
  .pw-card {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: var(--pw-pad-y, 10px) var(--pw-pad-x, 12px);
    border-radius: var(--pw-radius, 10px);
    font-size: var(--pw-font-size, 12.5px);
    background: color-mix(in srgb, var(--pw-bg-base, var(--surface)) var(--pw-bg-opacity, 92%), transparent);
    border: var(--pw-border-width, 1px) solid color-mix(in srgb, var(--pw-accent, #38bdf8) var(--pw-border-opacity, 85%), transparent);
    backdrop-filter: blur(var(--pw-blur, 0px));
  }
  .pw-card[data-layout="inline"] {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
  }
  .pw-card[data-armed="true"] {
    background: color-mix(in srgb, var(--pw-accent, #38bdf8) var(--pw-armed-tint, 8%), color-mix(in srgb, var(--pw-bg-base, var(--surface)) var(--pw-bg-opacity, 92%), transparent));
  }
  .pw-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .pw-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex-wrap: wrap;
    font-size: 11px;
    color: var(--fg-2);
  }
  .pw-cd {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    font-family: var(--mono);
    background: color-mix(in srgb, var(--pw-accent, #38bdf8) 18%, transparent);
    color: var(--pw-accent, #38bdf8);
  }
  .pw-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
  }
  .preset-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 7px;
  }
  .preset-btn {
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--fg);
    border-radius: 9px;
    padding: 7px 8px;
    font: inherit;
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    text-align: center;
  }
  .preset-btn.active {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, var(--surface));
    font-weight: 600;
  }
  .swatch-row {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .swatch {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    border: 1.5px solid rgba(255, 255, 255, 0.25);
    padding: 0;
    cursor: pointer;
  }
  .swatch.active { box-shadow: 0 0 0 2px var(--surface), 0 0 0 3.5px var(--accent); }
  .color-inp {
    width: 26px;
    height: 22px;
    padding: 0;
    border: 1px solid var(--border-2);
    border-radius: 6px;
    background: transparent;
    cursor: pointer;
  }
  .slider-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
    gap: 10px 14px;
  }
  .slider-col {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .slider-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    font-size: 11.5px;
    color: var(--fg-2);
  }
  .slider-val { font-family: var(--mono); font-size: 11px; color: var(--fg); }
  .range-inp { width: 100%; accent-color: var(--accent); cursor: pointer; margin: 2px 0; }
`;

export const MCP_APP_SETTINGS_I18N = {
  en: {
    tabMonitor: 'Monitor',
    tabActivity: 'Activity',
    tabWidget: 'Widget',
    tabSettings: 'Settings',
    subGeneral: 'General',
    subSafety: 'Queue & Guards',
    subPrompt: 'Prompt',
    subAlerts: 'Alerts',
    wSubStyle: 'Style',
    wSubSize: 'Size',
    wSubElements: 'Elements',
    wSubDisplay: 'Display',
    clearQueue: 'Clear queue',
    clearHistory: 'Clear',
    activityTitle: 'Recent activity',
    noHistory: 'No auto-resume events yet.',
    stResumed: 'Resumed',
    stCompleted: 'Completed',
    stCanceled: 'Canceled',
    stFailed: 'Failed',
    loadingSettings: 'Loading settings…',
    setAutoArm: 'Auto-arm on quota limit',
    setAutoArmDesc: 'Automatically enable auto-resume whenever a task hits quota',
    setAutoArmScope: 'Auto-arm window rule',
    setAutoArmScopeDesc: 'Choose whether auto-arm triggers on both 5h & weekly limits or 5h only',
    scopeAll: '5h + Weekly',
    scope5h: '5h only',
    setVerify: 'Verify quota > 0% before resuming',
    setVerifyDesc: 'Confirms the server bucket actually refreshed before sending',
    setBuffer: 'Post-reset safety buffer',
    setBufferDesc: 'Extra pause after nominal reset before resuming (0–300s)',
    setDefaultLoop: 'Default loop mode',
    setDefaultLoopDesc: 'Resume once (1×) or re-arm in standby until done (∞ up to cycle limit)',
    cyclesUnit: 'cycles',
    setSidebarBtn: 'Left sidebar quick button',
    setSidebarBtnDesc: 'Show the CDP Auto-Resume launcher button under Customizations',
    setLang: 'Interface language',
    setLangDesc: 'Language for Auto-Resume panels and widgets',
    setQueueMode: 'Queue execution mode',
    setQueueModeDesc: 'Run ready tasks simultaneously or strictly one-by-one in priority order',
    qParallel: 'Parallel',
    qSequential: '1 by 1',
    setSeqRules: 'Sequential pacing',
    setSeqRulesDesc: 'Wait for previous chat to become idle and pause N seconds between launches',
    waitIdle: 'Wait idle',
    setQuietHours: 'Quiet hours',
    setQuietHoursDesc: 'Hold automatic resumes during blocked local hours',
    setGitGuard: 'Git / Branch Guard',
    setGitGuardDesc: 'Pause with a warning if git branch changed or new commits appeared while waiting',
    setKeepAwake: 'Keep OS awake for 5h tasks',
    setKeepAwakeDesc: 'Hold an OS wake lock while an active 5-hour quota task is waiting',
    setAcOnly: 'Only on AC power',
    setAcOnlyDesc: 'Release wake lock automatically when unplugged on laptop battery',
    setLowWarn: 'Low-quota early warning',
    setLowWarnDesc: 'Alert before hitting 0% when remaining quota drops below threshold',
    setCheckpoint: 'Graceful Checkpoint (PreInvocation)',
    setCheckpointDesc: 'Prompt the agent to save a handoff note right before 0% quota',
    minUnit: 'm',
    setPromptTitle: 'Default resume prompt',
    promptPresets: 'Presets',
    promptVars: 'Variables',
    savePrompt: 'Save prompt',
    customPresetPh: 'Custom preset name…',
    addPreset: '+ Save preset',
    promptVarsHint: 'Variables: {lastTask}, {handoff} (save_checkpoint), {pauseDuration}, {branch}, {cycle}, {remainingCycles}, {model}, {group}',
    secAlerts: 'Notifications & Webhooks',
    testNotify: 'Test notification',
    testSent: 'Notification sent',
    setNotifyResume: 'Desktop notifications',
    setNotifyResumeDesc: 'Native OS toast when tasks resume, complete, pause, fail, or quota runs low',
    setNotifyArm: 'Notify when armed',
    setNotifyArmDesc: 'Show a desktop toast immediately when a conversation is queued',
    setWebhook: 'External webhook channel',
    setWebhookDesc: 'Send alerts to Telegram, Discord, Slack, ntfy, or a custom JSON webhook',
    whProvider: 'Provider',
    whAuto: 'Auto-detect',
    whTgChat: 'Telegram chat_id',
    whUrl: 'Webhook URL',
    whEvents: 'Events to deliver',
    whEvResumed: 'Resumed',
    whEvCompleted: 'Completed',
    whEvFailed: 'Failed',
    whEvLowQuota: 'Low quota',
    whEvGitGuard: 'Git Guard',
    whEvArmed: 'Armed',
    whInvalidUrl: 'Enter a valid http:// or https:// URL',
    save: 'Save',
    clear: 'Clear',
    saved: 'Saved',
    wTitle: 'Custom Chat Window',
    wReset: '↺ Reset',
    wJson: 'JSON',
    wJsonTitle: 'Export / Import widget theme JSON',
    wJsonCopy: 'Copy',
    wJsonImport: 'Import',
    wJsonCopied: 'Theme JSON copied',
    wJsonInvalid: 'Invalid widget theme JSON',
    wPreview: 'Live preview',
    wArmed: 'Armed',
    wIdle: 'Idle',
    wBgTheme: 'Theme',
    wBgLight: 'Light',
    wPresets: 'Theme preset',
    wAccent: 'Accent color',
    wBg: 'Background',
    wAuto: 'Auto',
    wBgOpacity: 'Background opacity',
    wArmedTint: 'Armed tint',
    wBorderOpacity: 'Border opacity',
    wBorderWidth: 'Border width',
    wBlur: 'Backdrop blur',
    wRadius: 'Corner radius',
    wLayout: 'Layout',
    wLayoutStd: 'Standard',
    wLayoutInline: 'Inline',
    wDensity: 'Density',
    wCompact: 'Compact',
    wNormal: 'Normal',
    wCozy: 'Cozy',
    wFontSize: 'Font size',
    wPadY: 'Vertical padding',
    wPadX: 'Horizontal padding',
    wMaxWidth: 'Max width',
    wAlign: 'Alignment',
    wLeft: 'Left',
    wCenter: 'Center',
    wRight: 'Right',
    wElCountdown: 'Countdown badge',
    wElPulse: 'Pulsing dot',
    wElStatus: 'Status line',
    wElChip5h: '5-hour quota chip',
    wElChipWeekly: 'Weekly quota chip',
    wElOptions: 'Options button',
    wVisibility: 'Visibility',
    wVisCtx: 'Contextual',
    wVisAlways: 'Always',
    wPlacement: 'Position in chat',
    wPosAbove: 'Above',
    wPosBelow: 'Below',
    wLang: 'Widget text language',
    wCustomLabel: 'Custom checkbox label',
    wCustomLabelPh: 'Auto resume task after quota refresh',
  },
  ru: {
    tabMonitor: 'Монитор',
    tabActivity: 'История',
    tabWidget: 'Виджет',
    tabSettings: 'Настройки',
    subGeneral: 'Основные',
    subSafety: 'Очередь и защита',
    subPrompt: 'Промпт',
    subAlerts: 'Уведомления',
    wSubStyle: 'Стиль',
    wSubSize: 'Размер',
    wSubElements: 'Элементы',
    wSubDisplay: 'Показ',
    clearQueue: 'Очистить очередь',
    clearHistory: 'Очистить',
    activityTitle: 'Последние события',
    noHistory: 'Событий авто-возобновления пока нет.',
    stResumed: 'Возобновлено',
    stCompleted: 'Завершено',
    stCanceled: 'Отменено',
    stFailed: 'Ошибка',
    loadingSettings: 'Загрузка настроек…',
    setAutoArm: 'Авто-постановка при лимите квоты',
    setAutoArmDesc: 'Автоматически включать авто-возобновление при достижении лимита',
    setAutoArmScope: 'Правило окон авто-постановки',
    setAutoArmScopeDesc: 'Срабатывать на оба лимита (5ч + неделя) или только на 5-часовой',
    scopeAll: '5ч + Неделя',
    scope5h: 'Только 5ч',
    setVerify: 'Проверять квоту > 0% перед запуском',
    setVerifyDesc: 'Подтверждать реальное обновление квоты на сервере перед отправкой',
    setBuffer: 'Запас после сброса',
    setBufferDesc: 'Дополнительная пауза после расчётного сброса перед отправкой (0–300с)',
    setDefaultLoop: 'Режим цикла по умолчанию',
    setDefaultLoopDesc: 'Запуск один раз (1×) или повторная постановка до завершения (∞)',
    cyclesUnit: 'цикл.',
    setSidebarBtn: 'Кнопка быстрого доступа в левом сайдбаре',
    setSidebarBtnDesc: 'Показывать CDP-кнопку Auto-Resume под пунктом Customizations',
    setLang: 'Язык интерфейса',
    setLangDesc: 'Язык панелей и виджетов Auto-Resume',
    setQueueMode: 'Режим выполнения очереди',
    setQueueModeDesc: 'Запускать готовые чаты параллельно или строго по одному по приоритету',
    qParallel: 'Параллельно',
    qSequential: 'По одному',
    setSeqRules: 'Интервал между запусками',
    setSeqRulesDesc: 'Ждать завершения предыдущего чата и выдерживать паузу N секунд',
    waitIdle: 'Ждать idle',
    setQuietHours: 'Окно тишины',
    setQuietHoursDesc: 'Откладывать авто-запуск в заданные локальные часы',
    setGitGuard: 'Git / Branch Guard',
    setGitGuardDesc: 'Ставить на паузу с предупреждением при смене ветки или новых коммитах',
    setKeepAwake: 'Защита от сна ОС (для 5ч задач)',
    setKeepAwakeDesc: 'Удерживать ОС от сна, пока активна 5-часовая задача в очереди',
    setAcOnly: 'Только от сети (AC)',
    setAcOnlyDesc: 'Автоматически снимать блокировку сна при работе от батареи ноутбука',
    setLowWarn: 'Раннее предупреждение о квоте',
    setLowWarnDesc: 'Предупреждать до 0%, когда остаток квоты падает ниже порога',
    setCheckpoint: 'Graceful Checkpoint (PreInvocation)',
    setCheckpointDesc: 'Просить агента сохранить точку передачи прямо перед исчерпанием квоты',
    minUnit: 'м',
    setPromptTitle: 'Промпт продолжения по умолчанию',
    promptPresets: 'Пресеты',
    promptVars: 'Переменные',
    savePrompt: 'Сохранить промпт',
    customPresetPh: 'Название своего пресета…',
    addPreset: '+ Сохранить пресет',
    promptVarsHint: 'Переменные: {lastTask}, {handoff} (save_checkpoint), {pauseDuration}, {branch}, {cycle}, {remainingCycles}, {model}, {group}',
    secAlerts: 'Уведомления и Webhooks',
    testNotify: 'Тест уведомления',
    testSent: 'Уведомление отправлено',
    setNotifyResume: 'Системные уведомления',
    setNotifyResumeDesc: 'Уведомления ОС при возобновлении, завершении, паузе, ошибке или низкой квоте',
    setNotifyArm: 'Уведомлять при постановке в очередь',
    setNotifyArmDesc: 'Показывать системное уведомление сразу при включении авто-возобновления',
    setWebhook: 'Внешний webhook-канал',
    setWebhookDesc: 'Отправлять события в Telegram, Discord, Slack, ntfy или свой JSON webhook',
    whProvider: 'Провайдер',
    whAuto: 'Авто-определение',
    whTgChat: 'Telegram chat_id',
    whUrl: 'Webhook URL',
    whEvents: 'Отправляемые события',
    whEvResumed: 'Возобновлено',
    whEvCompleted: 'Завершено',
    whEvFailed: 'Ошибка',
    whEvLowQuota: 'Мало квоты',
    whEvGitGuard: 'Git Guard',
    whEvArmed: 'В очереди',
    whInvalidUrl: 'Введите корректный http:// или https:// URL',
    save: 'Сохранить',
    clear: 'Сбросить',
    saved: 'Сохранено',
    wTitle: 'Окно внутри чата',
    wReset: '↺ Сброс',
    wJson: 'JSON',
    wJsonTitle: 'Экспорт / Импорт темы виджета JSON',
    wJsonCopy: 'Копировать',
    wJsonImport: 'Импорт',
    wJsonCopied: 'JSON темы скопирован',
    wJsonInvalid: 'Некорректный JSON темы виджета',
    wPreview: 'Предпросмотр',
    wArmed: 'Включено',
    wIdle: 'Выкл.',
    wBgTheme: 'Тема',
    wBgLight: 'Светлый',
    wPresets: 'Пресет стиля',
    wAccent: 'Акцентный цвет',
    wBg: 'Фон',
    wAuto: 'Авто',
    wBgOpacity: 'Прозрачность фона',
    wArmedTint: 'Оттенок активного',
    wBorderOpacity: 'Прозрачность рамки',
    wBorderWidth: 'Толщина рамки',
    wBlur: 'Размытие фона',
    wRadius: 'Скругление углов',
    wLayout: 'Макет',
    wLayoutStd: 'Стандарт',
    wLayoutInline: 'В строку',
    wDensity: 'Плотность',
    wCompact: 'Компактно',
    wNormal: 'Обычно',
    wCozy: 'Просторно',
    wFontSize: 'Размер шрифта',
    wPadY: 'Отступ сверху/снизу',
    wPadX: 'Отступ слева/справа',
    wMaxWidth: 'Макс. ширина',
    wAlign: 'Выравнивание',
    wLeft: 'Слева',
    wCenter: 'По центру',
    wRight: 'Справа',
    wElCountdown: 'Бейдж таймера',
    wElPulse: 'Пульсирующая точка',
    wElStatus: 'Строка статуса',
    wElChip5h: 'Чип 5-часовой квоты',
    wElChipWeekly: 'Чип недельной квоты',
    wElOptions: 'Кнопка настроек',
    wVisibility: 'Показ виджета',
    wVisCtx: 'По ситуации',
    wVisAlways: 'Всегда',
    wPlacement: 'Позиция в чате',
    wPosAbove: 'Над полем',
    wPosBelow: 'Под полем',
    wLang: 'Язык текста виджета',
    wCustomLabel: 'Свой текст чекбокса',
    wCustomLabelPh: 'Авто-возобновление после сброса квоты',
  },
};

export const MCP_APP_SETTINGS_SCRIPT = `
  let widgetSaveTimer = null;
  let pendingWidgetPatch = null;

  function getSettingsObj() {
    return (state.data && state.data.settings) || state.settings || null;
  }

  function applySettingsUpdate(updated) {
    if (!updated || typeof updated !== 'object') return;
    const clean = Object.assign({}, updated);
    delete clean.offline;
    state.settings = clean;
    if (state.data) {
      state.data.settings = clean;
    }
    if (!state.promptDirty && typeof clean.resumePrompt === 'string') {
      state.promptDraft = clean.resumePrompt;
    }
    if (!state.webhookDirty) {
      state.webhookTypeDraft = clean.webhookType || 'auto';
      state.webhookUrlDraft = clean.webhookUrl || '';
      state.webhookChatDraft = clean.webhookTelegramChatId || '';
    }
  }

  async function ensureSettingsLoaded() {
    if (getSettingsObj() || state.loadingSettings || !canCallServerTools()) return;
    state.loadingSettings = true;
    render();
    try {
      const res = await callServerTool('get_settings', {});
      const data = extractPayload(res);
      if (data && !res?.isError) applySettingsUpdate(data);
    } catch {} finally {
      state.loadingSettings = false;
      render();
    }
  }

  async function ensureHistoryLoaded() {
    if ((state.data && Array.isArray(state.data.history)) || state.historyData || state.loadingHistory || !canCallServerTools()) return;
    state.loadingHistory = true;
    render();
    try {
      const res = await callServerTool('get_history', { limit: 20 });
      const data = extractPayload(res);
      if (data && !res?.isError) state.historyData = data;
    } catch {} finally {
      state.loadingHistory = false;
      render();
    }
  }

  async function saveSettingsPatch(patch, { silent = false, skipRender = false } = {}) {
    if (!canCallServerTools()) {
      showToast(tr('readOnlyNote'), true);
      return null;
    }
    state.busyCount++;
    if (!skipRender) render();
    try {
      const res = await callServerTool('update_settings', patch);
      const data = extractPayload(res);
      if (res && res.isError) {
        showToast((data && data.error) || tr('actionErr'), true);
        return null;
      }
      if (data) applySettingsUpdate(data);
      if (!silent) showToast(tr('saved'), false);
      return data;
    } catch (err) {
      showToast((err && err.message) || tr('actionErr'), true);
      return null;
    } finally {
      state.busyCount = Math.max(0, state.busyCount - 1);
      if (!skipRender) render();
    }
  }

  function makeSwitchCtrl(checked, disabled, onChange) {
    const lbl = document.createElement('label');
    lbl.className = 'switch';
    const inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.checked = Boolean(checked);
    inp.disabled = Boolean(disabled);
    inp.addEventListener('change', () => onChange(Boolean(inp.checked)));
    const trk = document.createElement('span');
    trk.className = 'switch-track';
    lbl.append(inp, trk);
    return lbl;
  }

  function makeSegCtrl(options, currentValue, disabled, onSelect) {
    const wrap = document.createElement('div');
    wrap.className = 'seg';
    for (const [val, label] of options) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'seg-opt' + (currentValue === val ? ' active' : '');
      b.textContent = label;
      b.disabled = Boolean(disabled);
      b.addEventListener('click', () => {
        if (currentValue !== val) onSelect(val);
      });
      wrap.append(b);
    }
    return wrap;
  }

  function makeNumCtrl(value, min, max, unitText, disabled, onChange) {
    const wrap = document.createElement('label');
    wrap.className = 'num-wrap';
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.className = 'num-inp';
    inp.min = String(min);
    inp.max = String(max);
    inp.value = String(value);
    inp.disabled = Boolean(disabled);
    inp.addEventListener('change', () => {
      const num = Number(inp.value);
      if (Number.isFinite(num)) onChange(num);
    });
    wrap.append(inp);
    if (unitText) {
      const u = document.createElement('span');
      u.textContent = unitText;
      wrap.append(u);
    }
    return wrap;
  }

  function appendSetRow(list, titleText, descText, controlEl, { isSub = false, stacked = false } = {}) {
    const row = document.createElement('div');
    row.className = 'set-row' + (isSub ? ' sub' : '') + (stacked ? ' stacked' : '');
    if (titleText || descText) {
      const info = document.createElement('div');
      info.className = 'set-info';
      if (titleText) {
        const nm = document.createElement('div');
        nm.className = 'set-name';
        nm.textContent = titleText;
        info.append(nm);
      }
      if (descText) {
        const ds = document.createElement('div');
        ds.className = 'set-desc';
        ds.textContent = descText;
        info.append(ds);
      }
      row.append(info);
    }
    if (controlEl) row.append(controlEl);
    list.append(row);
    return row;
  }

  function renderActivityView(root, nowMs, lang, interactive) {
    const d = state.data || {};
    const histSource = Array.isArray(d.history) ? d.history : (Array.isArray(state.historyData?.history) ? state.historyData.history : null);
    const stats = d.stats || state.historyData?.stats || { totalResumed: 0, totalSavedWaitMs: 0 };

    const sec = document.createElement('section');
    sec.className = 'card';
    const head = document.createElement('div');
    head.className = 'card-head';
    const title = document.createElement('span');
    title.className = 'card-title';
    title.textContent = tr('activityTitle');
    head.append(title);

    const acts = document.createElement('div');
    acts.className = 'card-actions';
    if (stats.totalResumed > 0) {
      const st = document.createElement('span');
      st.className = 'pill';
      st.textContent = tr('statsResumed') + ': ' + stats.totalResumed + (stats.totalSavedWaitMs ? ' · ' + tr('statsSaved') + ': ' + formatDurationShort(stats.totalSavedWaitMs, lang) : '');
      acts.append(st);
    }
    if (interactive && Array.isArray(histSource) && histSource.length > 0) {
      acts.append(makeBtn(tr('clearHistory'), 'xs danger', async () => {
        await runAction('bulk_queue_action', { action: 'clear_history' }, false);
        state.historyData = { history: [], stats };
        render();
      }));
    }
    head.append(acts);
    sec.append(head);

    if (state.loadingHistory && !histSource) {
      const emp = document.createElement('div');
      emp.className = 'empty';
      emp.textContent = tr('loading');
      sec.append(emp);
    } else if (!histSource || !histSource.length) {
      const emp = document.createElement('div');
      emp.className = 'empty';
      emp.textContent = tr('noHistory');
      sec.append(emp);
    } else {
      const list = document.createElement('div');
      list.className = 'list';
      for (const h of histSource.slice(0, 20)) {
        const row = document.createElement('div');
        row.className = 'item-row';
        const main = document.createElement('div');
        main.className = 'item-main';
        const tEl = document.createElement('div');
        tEl.className = 'item-title';
        tEl.textContent = h.title || String(h.conversationId || '').slice(0, 8);
        const sEl = document.createElement('div');
        sEl.className = 'item-sub';
        const cyclePart = h.maxCycles > 1 && h.cycle ? ('#' + h.cycle + '/' + h.maxCycles) : '';
        sEl.textContent = [h.reason, h.quotaGroup, cyclePart, h.finishedAtMs ? formatPastTime(h.finishedAtMs, nowMs, lang) : ''].filter(Boolean).join(' · ');
        main.append(tEl, sEl);
        const pill = document.createElement('span');
        const stKey = h.status === 'resumed' ? 'stResumed' : h.status === 'completed' ? 'stCompleted' : h.status === 'failed' ? 'stFailed' : 'stCanceled';
        pill.className = 'pill ' + (h.status === 'resumed' || h.status === 'completed' ? 'ok' : h.status === 'failed' ? 'danger' : '');
        pill.textContent = tr(stKey);
        row.append(main, pill);
        list.append(row);
      }
      sec.append(list);
    }
    root.append(sec);
  }

  function getEffectiveWidgetCfg(s) {
    if (state.widgetDraft) return state.widgetDraft;
    return Object.assign({}, WIDGET_META.defaults, (s && s.widget) || {});
  }

  function scheduleWidgetSave(patch, immediate) {
    const cur = getEffectiveWidgetCfg(getSettingsObj());
    state.widgetDraft = mergeWidgetPatch(cur, patch, WIDGET_META);
    const merged = Object.assign({}, pendingWidgetPatch || {});
    if (patch.preset && WIDGET_META.presets[patch.preset]) {
      for (const k of Object.keys(WIDGET_META.presets.default || {})) delete merged[k];
    }
    if (patch.density && WIDGET_META.densities[patch.density] && patch.paddingY === undefined && patch.paddingX === undefined && patch.fontSize === undefined) {
      delete merged.paddingY;
      delete merged.paddingX;
      delete merged.fontSize;
    }
    pendingWidgetPatch = Object.assign(merged, patch);

    const flush = async () => {
      if (widgetSaveTimer) { clearTimeout(widgetSaveTimer); widgetSaveTimer = null; }
      const toSend = pendingWidgetPatch;
      pendingWidgetPatch = null;
      if (!toSend) return;
      const updated = await saveSettingsPatch({ widget: toSend }, { silent: true, skipRender: !immediate });
      if (updated && !pendingWidgetPatch) {
        state.widgetDraft = null;
        if (immediate) render();
      }
    };

    if (immediate) {
      render();
      void flush();
    } else {
      if (widgetSaveTimer) clearTimeout(widgetSaveTimer);
      widgetSaveTimer = setTimeout(() => { void flush(); }, 180);
    }
  }

  function renderWidgetView(root, nowMs, lang, interactive) {
    const s = getSettingsObj();
    if (!s) {
      const emp = document.createElement('div');
      emp.className = 'empty';
      emp.textContent = tr('loadingSettings');
      root.append(emp);
      return;
    }
    const cfg = getEffectiveWidgetCfg(s);
    const dis = !interactive;

    const surface = document.createElement('section');
    surface.className = 'surface';

    const head = document.createElement('div');
    head.className = 'card-head';
    const title = document.createElement('span');
    title.className = 'card-title';
    title.textContent = tr('wTitle');
    const acts = document.createElement('div');
    acts.className = 'card-actions';
    acts.append(makeBtn(tr('wJson'), 'xs', () => {
      state.widgetJsonOpen = !state.widgetJsonOpen;
      state.widgetJsonDraft = JSON.stringify(cfg, null, 2);
      render();
    }, false, true));
    acts.append(makeBtn(tr('wReset'), 'xs', async () => {
      if (widgetSaveTimer) { clearTimeout(widgetSaveTimer); widgetSaveTimer = null; }
      pendingWidgetPatch = null;
      state.widgetDraft = null;
      await saveSettingsPatch({ resetWidget: true });
    }, dis));
    acts.append(makeSwitchCtrl(s.showInlineCheckbox !== false, dis, v => {
      void saveSettingsPatch({ showInlineCheckbox: v });
    }));
    head.append(title, acts);
    surface.append(head);

    if (state.widgetJsonOpen) {
      const jBox = document.createElement('div');
      jBox.className = 'field-col';
      const jLbl = document.createElement('span');
      jLbl.className = 'field-lbl';
      jLbl.textContent = tr('wJsonTitle');
      const jArea = document.createElement('textarea');
      jArea.className = 'prompt-box mono';
      jArea.rows = 4;
      jArea.value = state.widgetJsonDraft || JSON.stringify(cfg, null, 2);
      jArea.addEventListener('input', () => { state.widgetJsonDraft = jArea.value; });
      const jRow = document.createElement('div');
      jRow.className = 'card-actions';
      jRow.append(makeBtn(tr('wJsonCopy'), 'xs', () => {
        const txt = JSON.stringify(cfg, null, 2);
        jArea.value = txt;
        try { navigator.clipboard?.writeText?.(txt); } catch {}
        showToast(tr('wJsonCopied'), false);
      }, false, true));
      jRow.append(makeBtn(tr('wJsonImport'), 'xs primary', async () => {
        try {
          const parsed = JSON.parse(String(jArea.value || '').trim());
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid');
          const allowed = new Set(Object.keys(WIDGET_META.defaults || {}));
          if (!Object.keys(parsed).some(k => allowed.has(k))) throw new Error('invalid');
          state.widgetDraft = null;
          pendingWidgetPatch = null;
          await saveSettingsPatch({ widget: parsed });
          state.widgetJsonOpen = false;
          render();
        } catch {
          showToast(tr('wJsonInvalid'), true);
        }
      }, dis));
      jBox.append(jLbl, jArea, jRow);
      surface.append(jBox);
    }

    // Live Preview Card (also updated dynamically in-place while dragging range sliders)
    const pwShell = document.createElement('div');
    pwShell.className = 'pw-shell';
    const pwBar = document.createElement('div');
    pwBar.className = 'pw-bar';
    const pwLbl = document.createElement('span');
    pwLbl.className = 'field-lbl';
    pwLbl.textContent = tr('wPreview') + ' · ' + String(cfg.preset || 'default').toUpperCase();
    const pwBarRight = document.createElement('div');
    pwBarRight.className = 'card-actions';
    pwBarRight.append(makeBtn(state.previewArmed ? tr('wArmed') : tr('wIdle'), 'xs', () => {
      state.previewArmed = !state.previewArmed;
      render();
    }, false, true));
    pwBarRight.append(makeSegCtrl(
      [['theme', tr('wBgTheme')], ['oled', 'OLED'], ['light', tr('wBgLight')]],
      state.previewBackdrop,
      false,
      val => { state.previewBackdrop = val; render(); },
    ));
    pwBar.append(pwLbl, pwBarRight);

    const pwCanvas = document.createElement('div');
    pwCanvas.className = 'pw-canvas';
    pwCanvas.dataset.backdrop = state.previewBackdrop;

    const pwHost = document.createElement('div');
    pwHost.className = 'pw-host';
    const pwCard = document.createElement('div');
    pwCard.className = 'pw-card';
    pwCard.dataset.armed = String(state.previewArmed);
    applyWidgetCssVars(pwHost, pwCard, cfg, '--pw-');

    const wLang = resolveWidgetLang(cfg, s.language, lang);
    const pwTop = document.createElement('div');
    pwTop.className = 'pw-top';
    const pwCheck = document.createElement('label');
    pwCheck.className = 'check-lbl';
    const pwCb = document.createElement('input');
    pwCb.type = 'checkbox';
    pwCb.checked = state.previewArmed;
    pwCb.addEventListener('change', () => { state.previewArmed = pwCb.checked; render(); });
    const pwText = document.createElement('span');
    pwText.textContent = cfg.customLabel || (wLang === 'ru' ? 'Авто-возобновление после сброса квоты' : 'Auto resume task after quota refresh');
    pwCheck.append(pwCb, pwText);
    pwTop.append(pwCheck);

    const pwTopRight = document.createElement('div');
    pwTopRight.className = 'card-actions';
    if (cfg.showCountdown && state.previewArmed) {
      const cd = document.createElement('span');
      cd.className = 'pw-cd';
      if (cfg.showPulseDot) {
        const dot = document.createElement('span');
        dot.className = 'pw-dot';
        cd.append(dot);
      }
      const cdTxt = document.createElement('span');
      cdTxt.textContent = wLang === 'ru' ? '3ч 42м 05с' : '3h 42m 05s';
      cd.append(cdTxt);
      pwTopRight.append(cd);
    }
    if (cfg.showOptionsButton) {
      const opt = document.createElement('span');
      opt.className = 'pill';
      opt.textContent = (wLang === 'ru' ? 'Настройки' : 'Options') + ' ▾';
      pwTopRight.append(opt);
    }
    pwTop.append(pwTopRight);
    pwCard.append(pwTop);

    if (cfg.showStatusLine || cfg.showChip5h || cfg.showChipWeekly) {
      const meta = document.createElement('div');
      meta.className = 'pw-meta';
      if (cfg.showStatusLine) {
        const st = document.createElement('span');
        st.textContent = state.previewArmed
          ? (wLang === 'ru' ? 'Ожидание сброса (5ч) · Gemini · ~21:53' : 'Waiting for 5h reset (Gemini) · ~21:53')
          : (wLang === 'ru' ? 'Сброс квоты (5ч) через 3ч 42м · Gemini' : '5h quota resets in 3h 42m · Gemini');
        meta.append(st);
      }
      const chips = document.createElement('div');
      chips.className = 'card-actions';
      if (cfg.showChip5h) {
        const c5 = document.createElement('span');
        c5.className = 'pill';
        c5.textContent = (wLang === 'ru' ? '5ч: ' : '5h: ') + '41% · 3h 42m';
        chips.append(c5);
      }
      if (cfg.showChipWeekly) {
        const cW = document.createElement('span');
        cW.className = 'pill';
        cW.textContent = (wLang === 'ru' ? 'Нед: ' : 'Weekly: ') + '85% · 6d 18h';
        chips.append(cW);
      }
      if (chips.children.length) meta.append(chips);
      pwCard.append(meta);
    }
    pwHost.append(pwCard);

    const composerHint = document.createElement('div');
    composerHint.className = 'pw-composer';
    composerHint.textContent = 'Ask anything, @ to mention, / for actions';
    if (cfg.placement === 'composer-below') {
      pwCanvas.append(composerHint, pwHost);
    } else {
      pwCanvas.append(pwHost, composerHint);
    }
    pwShell.append(pwBar, pwCanvas);
    surface.append(pwShell);

    // Widget studio sub-tabs
    const wSub = document.createElement('div');
    wSub.className = 'subtabs';
    for (const [id, key] of [['style', 'wSubStyle'], ['size', 'wSubSize'], ['elements', 'wSubElements'], ['display', 'wSubDisplay']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'subtab' + (state.widgetSubTab === id ? ' active' : '');
      b.textContent = tr(key);
      b.addEventListener('click', () => { state.widgetSubTab = id; render(); });
      wSub.append(b);
    }
    surface.append(wSub);

    const makeRangeField = (key, labelText, min, max, step, unit) => {
      const col = document.createElement('div');
      col.className = 'slider-col';
      const hd = document.createElement('div');
      hd.className = 'slider-head';
      const nm = document.createElement('span');
      nm.textContent = labelText;
      const vl = document.createElement('span');
      vl.className = 'slider-val';
      vl.textContent = String(cfg[key]) + unit;
      hd.append(nm, vl);
      const inp = document.createElement('input');
      inp.type = 'range';
      inp.className = 'range-inp';
      inp.min = String(min);
      inp.max = String(max);
      inp.step = String(step);
      inp.value = String(cfg[key]);
      inp.disabled = dis;
      inp.addEventListener('input', () => {
        const val = Number(inp.value);
        vl.textContent = String(val) + unit;
        const previewNext = mergeWidgetPatch(getEffectiveWidgetCfg(getSettingsObj()), { [key]: val }, WIDGET_META);
        applyWidgetCssVars(pwHost, pwCard, previewNext, '--pw-');
        scheduleWidgetSave({ [key]: val }, false);
      });
      inp.addEventListener('change', () => {
        scheduleWidgetSave({ [key]: Number(inp.value) }, true);
      });
      col.append(hd, inp);
      return col;
    };

    const body = document.createElement('div');
    body.className = 'set-list';
    if (s.showInlineCheckbox === false) body.className = 'set-list is-disabled';

    if (state.widgetSubTab === 'style') {
      const pGrid = document.createElement('div');
      pGrid.className = 'preset-grid';
      for (const [id, lbl] of [['default', 'Default'], ['oled', 'OLED'], ['minimal', 'Minimal'], ['glass', 'Glass']]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'preset-btn' + (cfg.preset === id ? ' active' : '');
        b.textContent = lbl;
        b.disabled = dis;
        b.addEventListener('click', () => scheduleWidgetSave({ preset: id }, true));
        pGrid.append(b);
      }
      appendSetRow(body, tr('wPresets'), '', pGrid, { stacked: true });

      const accRow = document.createElement('div');
      accRow.className = 'swatch-row';
      for (const hex of ACCENT_SWATCHES) {
        const sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'swatch' + (cfg.accentColor === hex ? ' active' : '');
        sw.style.background = hex;
        sw.title = hex;
        sw.disabled = dis;
        sw.addEventListener('click', () => scheduleWidgetSave({ accentColor: hex }, true));
        accRow.append(sw);
      }
      const accPick = document.createElement('input');
      accPick.type = 'color';
      accPick.className = 'color-inp';
      accPick.value = cfg.accentColor || '#38bdf8';
      accPick.disabled = dis;
      accPick.addEventListener('change', () => scheduleWidgetSave({ accentColor: accPick.value }, true));
      accRow.append(accPick);
      appendSetRow(body, tr('wAccent'), '', accRow);

      const bgRow = document.createElement('div');
      bgRow.className = 'swatch-row';
      bgRow.append(makeBtn(tr('wAuto'), !cfg.bgColor ? 'xs primary' : 'xs', () => scheduleWidgetSave({ bgColor: '' }, true), dis));
      for (const hex of BG_SWATCHES) {
        if (!hex) continue;
        const sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'swatch' + (cfg.bgColor === hex ? ' active' : '');
        sw.style.background = hex;
        sw.title = hex;
        sw.disabled = dis;
        sw.addEventListener('click', () => scheduleWidgetSave({ bgColor: hex }, true));
        bgRow.append(sw);
      }
      const bgPick = document.createElement('input');
      bgPick.type = 'color';
      bgPick.className = 'color-inp';
      bgPick.value = cfg.bgColor || '#18181b';
      bgPick.disabled = dis;
      bgPick.addEventListener('change', () => scheduleWidgetSave({ bgColor: bgPick.value }, true));
      bgRow.append(bgPick);
      appendSetRow(body, tr('wBg'), '', bgRow);

      const sGrid = document.createElement('div');
      sGrid.className = 'slider-grid';
      sGrid.append(
        makeRangeField('bgOpacity', tr('wBgOpacity'), 0, 100, 1, '%'),
        makeRangeField('armedTint', tr('wArmedTint'), 0, 35, 1, '%'),
        makeRangeField('borderOpacity', tr('wBorderOpacity'), 0, 100, 1, '%'),
        makeRangeField('borderWidth', tr('wBorderWidth'), 0, 3, 1, 'px'),
        makeRangeField('blurPx', tr('wBlur'), 0, 24, 1, 'px'),
        makeRangeField('borderRadius', tr('wRadius'), 0, 20, 1, 'px'),
      );
      appendSetRow(body, '', '', sGrid, { stacked: true });
    } else if (state.widgetSubTab === 'size') {
      appendSetRow(body, tr('wLayout'), '', makeSegCtrl(
        [['standard', tr('wLayoutStd')], ['inline', tr('wLayoutInline')]],
        cfg.layout || 'standard',
        dis,
        v => scheduleWidgetSave({ layout: v }, true),
      ));
      appendSetRow(body, tr('wDensity'), '', makeSegCtrl(
        [['compact', tr('wCompact')], ['normal', tr('wNormal')], ['cozy', tr('wCozy')]],
        cfg.density || 'normal',
        dis,
        v => scheduleWidgetSave({ density: v }, true),
      ));
      const sGrid = document.createElement('div');
      sGrid.className = 'slider-grid';
      sGrid.append(
        makeRangeField('fontSize', tr('wFontSize'), 10.5, 16, 0.5, 'px'),
        makeRangeField('paddingY', tr('wPadY'), 4, 22, 1, 'px'),
        makeRangeField('paddingX', tr('wPadX'), 6, 26, 1, 'px'),
        makeRangeField('maxWidthPct', tr('wMaxWidth'), 45, 100, 1, '%'),
      );
      appendSetRow(body, '', '', sGrid, { stacked: true });
      if (Number(cfg.maxWidthPct) < 100) {
        appendSetRow(body, tr('wAlign'), '', makeSegCtrl(
          [['left', tr('wLeft')], ['center', tr('wCenter')], ['right', tr('wRight')]],
          cfg.align || 'center',
          dis,
          v => scheduleWidgetSave({ align: v }, true),
        ), { isSub: true });
      }
    } else if (state.widgetSubTab === 'elements') {
      appendSetRow(body, tr('wElCountdown'), '', makeSwitchCtrl(cfg.showCountdown, dis, v => scheduleWidgetSave({ showCountdown: v }, true)));
      if (cfg.showCountdown) {
        appendSetRow(body, tr('wElPulse'), '', makeSwitchCtrl(cfg.showPulseDot, dis, v => scheduleWidgetSave({ showPulseDot: v }, true)), { isSub: true });
      }
      appendSetRow(body, tr('wElStatus'), '', makeSwitchCtrl(cfg.showStatusLine, dis, v => scheduleWidgetSave({ showStatusLine: v }, true)));
      appendSetRow(body, tr('wElChip5h'), '', makeSwitchCtrl(cfg.showChip5h, dis, v => scheduleWidgetSave({ showChip5h: v }, true)));
      appendSetRow(body, tr('wElChipWeekly'), '', makeSwitchCtrl(cfg.showChipWeekly, dis, v => scheduleWidgetSave({ showChipWeekly: v }, true)));
      appendSetRow(body, tr('wElOptions'), '', makeSwitchCtrl(cfg.showOptionsButton, dis, v => scheduleWidgetSave({ showOptionsButton: v }, true)));
    } else {
      appendSetRow(body, tr('wVisibility'), '', makeSegCtrl(
        [['contextual', tr('wVisCtx')], ['always', tr('wVisAlways')]],
        cfg.visibilityMode || 'contextual',
        dis,
        v => scheduleWidgetSave({ visibilityMode: v }, true),
      ));
      appendSetRow(body, tr('wPlacement'), '', makeSegCtrl(
        [['auto', tr('wAuto')], ['composer', tr('wPosAbove')], ['composer-below', tr('wPosBelow')]],
        cfg.placement || 'auto',
        dis,
        v => scheduleWidgetSave({ placement: v }, true),
      ));
      appendSetRow(body, tr('wLang'), '', makeSegCtrl(
        [['follow', tr('wAuto')], ['en', 'EN'], ['ru', 'RU']],
        cfg.widgetLanguage || 'en',
        dis,
        v => scheduleWidgetSave({ widgetLanguage: v }, true),
      ));
      const lblRow = document.createElement('div');
      lblRow.className = 'inp-row';
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'txt-inp';
      inp.maxLength = 80;
      inp.placeholder = tr('wCustomLabelPh');
      inp.value = state.customLabelDirty ? state.customLabelDraft : (cfg.customLabel || '');
      inp.disabled = dis;
      inp.addEventListener('input', () => {
        state.customLabelDirty = true;
        state.customLabelDraft = inp.value;
      });
      lblRow.append(
        inp,
        makeBtn(tr('save'), 'xs primary', () => {
          state.customLabelDirty = false;
          scheduleWidgetSave({ customLabel: inp.value.trim() }, true);
        }, dis),
        makeBtn(tr('clear'), 'xs', () => {
          state.customLabelDirty = false;
          state.customLabelDraft = '';
          inp.value = '';
          scheduleWidgetSave({ customLabel: '' }, true);
        }, dis),
      );
      appendSetRow(body, tr('wCustomLabel'), '', lblRow, { stacked: true });
    }

    surface.append(body);
    root.append(surface);
  }

  function renderSettingsView(root, lang, interactive) {
    const s = getSettingsObj();
    if (!s) {
      const emp = document.createElement('div');
      emp.className = 'empty';
      emp.textContent = tr('loadingSettings');
      root.append(emp);
      return;
    }
    const dis = !interactive;

    const sub = document.createElement('div');
    sub.className = 'subtabs';
    for (const [id, key] of [
      ['general', 'subGeneral'],
      ['safety', 'subSafety'],
      ['prompt', 'subPrompt'],
      ['alerts', 'subAlerts'],
    ]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'subtab' + (state.settingsSubTab === id ? ' active' : '');
      b.textContent = tr(key);
      b.addEventListener('click', () => { state.settingsSubTab = id; render(); });
      sub.append(b);
    }
    root.append(sub);

    const card = document.createElement('section');
    card.className = 'surface';
    const list = document.createElement('div');
    list.className = 'set-list';

    if (state.settingsSubTab === 'general') {
      appendSetRow(list, tr('setAutoArm'), tr('setAutoArmDesc'), makeSwitchCtrl(s.autoArmByDefault, dis, v => {
        void saveSettingsPatch({ autoArmByDefault: v });
      }));
      if (s.autoArmByDefault) {
        appendSetRow(list, tr('setAutoArmScope'), tr('setAutoArmScopeDesc'), makeSegCtrl(
          [['all', tr('scopeAll')], ['5h_only', tr('scope5h')]],
          s.autoArmScope || 'all',
          dis,
          v => { void saveSettingsPatch({ autoArmScope: v }); },
        ), { isSub: true });
      }
      appendSetRow(list, tr('setVerify'), tr('setVerifyDesc'), makeSwitchCtrl(s.verifyQuotaBeforeResume !== false, dis, v => {
        void saveSettingsPatch({ verifyQuotaBeforeResume: v });
      }));

      const bufCtrl = document.createElement('div');
      bufCtrl.className = 'set-ctrl';
      const curBuf = Number(s.resetBufferSec ?? 15);
      bufCtrl.append(
        makeSegCtrl([[0, '0s'], [15, '15s'], [30, '30s'], [60, '60s']], curBuf, dis, v => {
          void saveSettingsPatch({ resetBufferSec: v });
        }),
        makeNumCtrl(curBuf, 0, 300, 's', dis, v => {
          void saveSettingsPatch({ resetBufferSec: v });
        }),
      );
      appendSetRow(list, tr('setBuffer'), tr('setBufferDesc'), bufCtrl);

      const loopCtrl = document.createElement('div');
      loopCtrl.className = 'set-ctrl';
      const curLoop = s.defaultLoopMode || 'once';
      loopCtrl.append(makeSegCtrl([['once', '1×'], ['until_done', '∞']], curLoop, dis, v => {
        void saveSettingsPatch({ defaultLoopMode: v });
      }));
      if (curLoop === 'until_done') {
        loopCtrl.append(makeNumCtrl(Number(s.defaultMaxCycles ?? 3), 1, 20, tr('cyclesUnit'), dis, v => {
          void saveSettingsPatch({ defaultMaxCycles: v });
        }));
      }
      appendSetRow(list, tr('setDefaultLoop'), tr('setDefaultLoopDesc'), loopCtrl);

      appendSetRow(list, tr('setSidebarBtn'), tr('setSidebarBtnDesc'), makeSwitchCtrl(s.showSidebarButton !== false, dis, v => {
        void saveSettingsPatch({ showSidebarButton: v });
      }));

      appendSetRow(list, tr('setLang'), tr('setLangDesc'), makeSegCtrl(
        [['auto', 'Auto'], ['en', 'EN'], ['ru', 'RU']],
        s.language || 'auto',
        dis,
        v => { void saveSettingsPatch({ language: v }); },
      ));
      card.append(list);
    } else if (state.settingsSubTab === 'safety') {
      const qMode = s.queueMode || 'parallel';
      appendSetRow(list, tr('setQueueMode'), tr('setQueueModeDesc'), makeSegCtrl(
        [['parallel', tr('qParallel')], ['sequential', tr('qSequential')]],
        qMode,
        dis,
        v => { void saveSettingsPatch({ queueMode: v }); },
      ));
      if (qMode === 'sequential') {
        const seqCtrl = document.createElement('div');
        seqCtrl.className = 'set-ctrl';
        const waitLbl = document.createElement('label');
        waitLbl.className = 'check-lbl';
        const waitCb = document.createElement('input');
        waitCb.type = 'checkbox';
        waitCb.checked = s.queueWaitForIdle !== false;
        waitCb.disabled = dis;
        waitCb.addEventListener('change', () => { void saveSettingsPatch({ queueWaitForIdle: waitCb.checked }); });
        const waitTxt = document.createElement('span');
        waitTxt.textContent = tr('waitIdle');
        waitLbl.append(waitCb, waitTxt);
        seqCtrl.append(waitLbl, makeNumCtrl(Number(s.queueStaggerSec ?? 15), 0, 600, 's', dis, v => {
          void saveSettingsPatch({ queueStaggerSec: v });
        }));
        appendSetRow(list, tr('setSeqRules'), tr('setSeqRulesDesc'), seqCtrl, { isSub: true });
      }

      appendSetRow(list, tr('setQuietHours'), tr('setQuietHoursDesc'), makeSwitchCtrl(s.quietHoursEnabled, dis, v => {
        void saveSettingsPatch({ quietHoursEnabled: v });
      }));
      if (s.quietHoursEnabled) {
        const qTimes = document.createElement('div');
        qTimes.className = 'set-ctrl';
        const stInp = document.createElement('input');
        stInp.type = 'time';
        stInp.className = 'time-inp';
        stInp.value = s.quietHoursStart || '23:00';
        stInp.disabled = dis;
        stInp.addEventListener('change', () => { if (stInp.value) void saveSettingsPatch({ quietHoursStart: stInp.value }); });
        const sep = document.createElement('span');
        sep.className = 'hint-line';
        sep.textContent = '–';
        const enInp = document.createElement('input');
        enInp.type = 'time';
        enInp.className = 'time-inp';
        enInp.value = s.quietHoursEnd || '08:00';
        enInp.disabled = dis;
        enInp.addEventListener('change', () => { if (enInp.value) void saveSettingsPatch({ quietHoursEnd: enInp.value }); });
        qTimes.append(stInp, sep, enInp);
        appendSetRow(list, '', '', qTimes, { isSub: true });
      }

      appendSetRow(list, tr('setGitGuard'), tr('setGitGuardDesc'), makeSwitchCtrl(s.gitGuardEnabled !== false, dis, v => {
        void saveSettingsPatch({ gitGuardEnabled: v });
      }));

      appendSetRow(list, tr('setKeepAwake'), tr('setKeepAwakeDesc'), makeSwitchCtrl(s.keepAwakeOn5h, dis, v => {
        void saveSettingsPatch({ keepAwakeOn5h: v });
      }));
      if (s.keepAwakeOn5h) {
        appendSetRow(list, tr('setAcOnly'), tr('setAcOnlyDesc'), makeSwitchCtrl(s.keepAwakeAcOnly, dis, v => {
          void saveSettingsPatch({ keepAwakeAcOnly: v });
        }), { isSub: true });
      }

      const lowCtrl = document.createElement('div');
      lowCtrl.className = 'set-ctrl';
      if (s.lowQuotaWarningEnabled !== false) {
        lowCtrl.append(makeNumCtrl(Number(s.lowQuotaWarningPct ?? 15), 5, 50, '%', dis, v => {
          void saveSettingsPatch({ lowQuotaWarningPct: v });
        }));
      }
      lowCtrl.append(makeSwitchCtrl(s.lowQuotaWarningEnabled !== false, dis, v => {
        void saveSettingsPatch({ lowQuotaWarningEnabled: v });
      }));
      appendSetRow(list, tr('setLowWarn'), tr('setLowWarnDesc'), lowCtrl);

      appendSetRow(list, tr('setCheckpoint'), tr('setCheckpointDesc'), makeSwitchCtrl(s.gracefulCheckpointEnabled !== false, dis, v => {
        void saveSettingsPatch({ gracefulCheckpointEnabled: v });
      }));
      if (s.gracefulCheckpointEnabled !== false) {
        const cpCtrl = document.createElement('div');
        cpCtrl.className = 'set-ctrl';
        const l1 = document.createElement('span');
        l1.className = 'hint-line';
        l1.textContent = '≤';
        const l2 = document.createElement('span');
        l2.className = 'hint-line';
        l2.textContent = 'ETA ≤';
        cpCtrl.append(
          l1,
          makeNumCtrl(Number(s.gracefulCheckpointPct ?? 5), 1, 25, '%', dis, v => {
            void saveSettingsPatch({ gracefulCheckpointPct: v });
          }),
          l2,
          makeNumCtrl(Number(s.gracefulCheckpointEtaMin ?? 3), 1, 30, tr('minUnit'), dis, v => {
            void saveSettingsPatch({ gracefulCheckpointEtaMin: v });
          }),
        );
        appendSetRow(list, '', '', cpCtrl, { isSub: true });
      }
      card.append(list);
    } else if (state.settingsSubTab === 'prompt') {
      const head = document.createElement('div');
      head.className = 'card-head';
      const pt = document.createElement('span');
      pt.className = 'card-title';
      pt.textContent = tr('setPromptTitle');
      head.append(pt);
      card.append(head);

      const area = document.createElement('textarea');
      area.className = 'prompt-box';
      area.rows = 3;
      area.value = state.promptDirty ? state.promptDraft : (s.resumePrompt || '');
      area.disabled = dis;
      area.addEventListener('input', () => {
        state.promptDirty = true;
        state.promptDraft = area.value;
      });
      card.append(area);

      const pLbl = document.createElement('span');
      pLbl.className = 'field-lbl';
      pLbl.textContent = tr('promptPresets');
      const presetsRow = document.createElement('div');
      presetsRow.className = 'chip-row';
      const builtins = (PROMPT_PRESETS && (PROMPT_PRESETS[lang] || PROMPT_PRESETS.en)) || [];
      const customs = Array.isArray(s.customPromptPresets) ? s.customPromptPresets : [];
      for (const p of builtins) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'chip';
        b.textContent = p.label;
        b.title = p.prompt;
        b.disabled = dis;
        b.addEventListener('click', () => {
          state.promptDirty = false;
          state.promptDraft = p.prompt;
          area.value = p.prompt;
          void saveSettingsPatch({ resumePrompt: p.prompt });
        });
        presetsRow.append(b);
      }
      for (const p of customs) {
        const wrap = document.createElement('span');
        wrap.className = 'chip';
        const pick = document.createElement('span');
        pick.textContent = p.label;
        pick.title = p.prompt;
        pick.addEventListener('click', () => {
          if (dis) return;
          state.promptDirty = false;
          state.promptDraft = p.prompt;
          area.value = p.prompt;
          void saveSettingsPatch({ resumePrompt: p.prompt });
        });
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'chip-del';
        del.textContent = '×';
        del.disabled = dis;
        del.addEventListener('click', () => {
          const next = customs.filter(item => item.id !== p.id);
          void saveSettingsPatch({ customPromptPresets: next });
        });
        wrap.append(pick, del);
        presetsRow.append(wrap);
      }
      card.append(pLbl, presetsRow);

      const vLbl = document.createElement('span');
      vLbl.className = 'field-lbl';
      vLbl.textContent = tr('promptVars');
      const vRow = document.createElement('div');
      vRow.className = 'card-head';
      const vChips = document.createElement('div');
      vChips.className = 'chip-row';
      for (const token of ['{lastTask}', '{handoff}', '{pauseDuration}', '{branch}', '{remainingCycles}']) {
        const vb = document.createElement('button');
        vb.type = 'button';
        vb.className = 'chip var';
        vb.textContent = token;
        vb.disabled = dis;
        vb.addEventListener('click', () => {
          state.promptDirty = true;
          area.value = (area.value ? area.value.trimEnd() + ' ' : '') + token;
          state.promptDraft = area.value;
          area.focus?.();
        });
        vChips.append(vb);
      }
      vRow.append(vChips, makeBtn(tr('savePrompt'), 'xs primary', () => {
        const val = area.value.trim();
        if (!val) return;
        state.promptDirty = false;
        state.promptDraft = val;
        void saveSettingsPatch({ resumePrompt: val });
      }, dis));
      card.append(vLbl, vRow);

      const addRow = document.createElement('div');
      addRow.className = 'inp-row';
      const nameInp = document.createElement('input');
      nameInp.type = 'text';
      nameInp.className = 'txt-inp';
      nameInp.maxLength = 40;
      nameInp.placeholder = tr('customPresetPh');
      nameInp.value = state.customPresetLabelDraft || '';
      nameInp.disabled = dis;
      nameInp.addEventListener('input', () => { state.customPresetLabelDraft = nameInp.value; });
      addRow.append(nameInp, makeBtn(tr('addPreset'), 'xs', () => {
        const label = nameInp.value.trim();
        const prompt = area.value.trim();
        if (!label || !prompt) return;
        state.customPresetLabelDraft = '';
        nameInp.value = '';
        const next = [...customs, { id: 'usr_' + Date.now().toString(36), label, prompt }];
        void saveSettingsPatch({ customPromptPresets: next });
      }, dis));
      card.append(addRow);

      const hint = document.createElement('div');
      hint.className = 'hint-line';
      hint.textContent = tr('promptVarsHint');
      card.append(hint);
    } else {
      const saveWebhookFromDraft = async () => {
        const urlVal = String(state.webhookDirty ? state.webhookUrlDraft : (s.webhookUrl || '')).trim();
        if (urlVal && !/^https?:\\/\\/\\S+/i.test(urlVal)) {
          showToast(tr('whInvalidUrl'), true);
          return false;
        }
        state.webhookDirty = false;
        const saved = await saveSettingsPatch({
          webhookType: state.webhookTypeDraft || s.webhookType || 'auto',
          webhookUrl: urlVal,
          webhookTelegramChatId: String(state.webhookChatDraft || '').trim(),
        });
        return Boolean(saved);
      };

      const head = document.createElement('div');
      head.className = 'card-head';
      const at = document.createElement('span');
      at.className = 'card-title';
      at.textContent = tr('secAlerts');
      head.append(at, makeBtn(tr('testNotify'), 'xs', async () => {
        if (state.webhookDirty) {
          const ok = await saveWebhookFromDraft();
          if (!ok) return;
        }
        state.busyCount++;
        render();
        try {
          const res = await callServerTool('bulk_queue_action', { action: 'test_notification' });
          const data = extractPayload(res);
          if (res && res.isError) {
            showToast((data && data.error) || tr('actionErr'), true);
          } else if (data?.webhook && !data.webhook.ok) {
            showToast(tr('actionErr') + ': ' + (data.webhook.error || data.webhook.status), true);
          } else if (data?.ok) {
            showToast(tr('testSent') + (data.webhook?.ok ? ' (+ ' + data.webhook.provider + ')' : ''), false);
          } else {
            showToast(tr('actionErr'), true);
          }
        } catch (err) {
          showToast((err && err.message) || tr('actionErr'), true);
        } finally {
          state.busyCount = Math.max(0, state.busyCount - 1);
          render();
        }
      }, dis));
      card.append(head);

      appendSetRow(list, tr('setNotifyResume'), tr('setNotifyResumeDesc'), makeSwitchCtrl(s.notifyOnResume !== false, dis, v => {
        void saveSettingsPatch({ notifyOnResume: v });
      }));
      appendSetRow(list, tr('setNotifyArm'), tr('setNotifyArmDesc'), makeSwitchCtrl(Boolean(s.notifyOnArm), dis, v => {
        void saveSettingsPatch({ notifyOnArm: v });
      }));
      appendSetRow(list, tr('setWebhook'), tr('setWebhookDesc'), makeSwitchCtrl(Boolean(s.webhookEnabled), dis, v => {
        void saveSettingsPatch({ webhookEnabled: v });
      }));
      card.append(list);

      if (s.webhookEnabled) {
        const whBox = document.createElement('div');
        whBox.className = 'wh-box';
        const curType = state.webhookDirty ? state.webhookTypeDraft : (s.webhookType || 'auto');
        const curUrl = state.webhookDirty ? state.webhookUrlDraft : (s.webhookUrl || '');
        const curChat = state.webhookDirty ? state.webhookChatDraft : (s.webhookTelegramChatId || '');

        const grid = document.createElement('div');
        grid.className = 'wh-grid';

        const pCol = document.createElement('div');
        pCol.className = 'field-col';
        const pLbl = document.createElement('span');
        pLbl.className = 'field-lbl';
        pLbl.textContent = tr('whProvider');
        const sel = document.createElement('select');
        sel.className = 'sel-inp';
        sel.disabled = dis;
        for (const [val, txt] of [
          ['auto', tr('whAuto')],
          ['telegram', 'Telegram Bot API'],
          ['discord', 'Discord Webhook'],
          ['slack', 'Slack Incoming Webhook'],
          ['ntfy', 'ntfy'],
          ['generic', 'Generic JSON'],
        ]) {
          const o = document.createElement('option');
          o.value = val;
          o.textContent = txt;
          if (val === curType) o.selected = true;
          sel.append(o);
        }
        sel.value = curType;
        sel.addEventListener('change', () => {
          state.webhookTypeDraft = sel.value;
          void saveSettingsPatch({ webhookType: sel.value });
        });
        pCol.append(pLbl, sel);
        grid.append(pCol);

        const isTg = curType === 'telegram' || (curType === 'auto' && /api\\.telegram\\.org/i.test(curUrl));
        if (isTg) {
          const cCol = document.createElement('div');
          cCol.className = 'field-col';
          const cLbl = document.createElement('span');
          cLbl.className = 'field-lbl';
          cLbl.textContent = tr('whTgChat');
          const cInp = document.createElement('input');
          cInp.type = 'text';
          cInp.className = 'txt-inp';
          cInp.placeholder = '123456789';
          cInp.value = curChat;
          cInp.disabled = dis;
          cInp.addEventListener('input', () => {
            state.webhookDirty = true;
            state.webhookChatDraft = cInp.value;
          });
          cCol.append(cLbl, cInp);
          grid.append(cCol);
        }
        whBox.append(grid);

        const uCol = document.createElement('div');
        uCol.className = 'field-col';
        const uLbl = document.createElement('span');
        uLbl.className = 'field-lbl';
        uLbl.textContent = tr('whUrl');
        const uRow = document.createElement('div');
        uRow.className = 'inp-row';
        const uInp = document.createElement('input');
        uInp.type = 'url';
        uInp.className = 'txt-inp';
        uInp.placeholder = 'https://ntfy.sh/my-topic';
        uInp.value = curUrl;
        uInp.disabled = dis;
        uInp.addEventListener('input', () => {
          state.webhookDirty = true;
          state.webhookUrlDraft = uInp.value;
        });
        uRow.append(uInp, makeBtn(tr('save'), 'xs primary', () => { void saveWebhookFromDraft(); }, dis));
        uCol.append(uLbl, uRow);
        whBox.append(uCol);

        const eCol = document.createElement('div');
        eCol.className = 'field-col';
        const eLbl = document.createElement('span');
        eLbl.className = 'field-lbl';
        eLbl.textContent = tr('whEvents');
        const eGrid = document.createElement('div');
        eGrid.className = 'ev-grid';
        const evMap = s.webhookEvents || {};
        for (const [key, i18nKey] of [
          ['resumed', 'whEvResumed'],
          ['completed', 'whEvCompleted'],
          ['failed', 'whEvFailed'],
          ['low_quota', 'whEvLowQuota'],
          ['git_guard_paused', 'whEvGitGuard'],
          ['armed', 'whEvArmed'],
        ]) {
          const lbl = document.createElement('label');
          lbl.className = 'check-lbl';
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = Object.prototype.hasOwnProperty.call(evMap, key) ? Boolean(evMap[key]) : key !== 'armed';
          cb.disabled = dis;
          cb.addEventListener('change', () => {
            void saveSettingsPatch({ webhookEvents: { [key]: cb.checked } });
          });
          const sp = document.createElement('span');
          sp.textContent = tr(i18nKey);
          lbl.append(cb, sp);
          eGrid.append(lbl);
        }
        eCol.append(eLbl, eGrid);
        whBox.append(eCol);

        card.append(whBox);
      }
    }

    root.append(card);
  }
`;
