// Left-sidebar "Auto-Resume" launcher button and right-docked Shadow-DOM quick drawer
// injected into Antigravity renderer pages via CDP.
// Every exported function in LAUNCHER_FNS must remain completely self-contained
// (zero module-level closure refs) because buildChatRuntimeBundle serializes them via toString().

export const LAUNCHER_BTN_CSS = `
  :host {
    display: block;
    width: 100%;
    box-sizing: border-box;
    font-family: var(--qar-nav-font, var(--font-sans, "Google Sans Flex", "Google Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif));
    -webkit-font-smoothing: antialiased;
  }
  .qar-nav-btn {
    width: 100%;
    min-height: var(--qar-nav-h, 30px);
    padding: var(--qar-nav-py, 4px) var(--qar-nav-px, 10px);
    margin: 1px 0;
    border: 0;
    border-radius: var(--qar-nav-r, 7px);
    background: transparent;
    color: var(--qar-nav-fg, var(--muted-foreground, rgba(244, 244, 245, 0.78)));
    font: inherit;
    font-size: var(--qar-nav-fs, 13px);
    font-weight: var(--qar-nav-fw, 400);
    line-height: 1.3;
    display: flex;
    align-items: center;
    gap: var(--qar-nav-gap, 8px);
    cursor: pointer;
    text-align: left;
    box-sizing: border-box;
    transition: background-color 0.12s ease, color 0.12s ease;
    user-select: none;
  }
  .qar-nav-btn:hover {
    background: color-mix(in srgb, var(--foreground, #f4f4f5) 8%, transparent);
    color: var(--foreground, #f4f4f5);
  }
  .qar-nav-btn[data-open="true"] {
    background: color-mix(in srgb, var(--foreground, #f4f4f5) 10%, transparent);
    color: var(--foreground, #f4f4f5);
    font-weight: 500;
  }
  .qar-nav-btn:focus-visible {
    outline: 2px solid #06b6d4;
    outline-offset: -2px;
  }
  .qar-nav-ico {
    width: 15px;
    height: 15px;
    flex-shrink: 0;
    display: inline-grid;
    place-items: center;
    opacity: 0.85;
  }
  .qar-nav-btn[data-active="true"] .qar-nav-ico,
  .qar-nav-btn[data-open="true"] .qar-nav-ico {
    opacity: 1;
    color: #06b6d4;
  }
  .qar-nav-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .qar-nav-badge {
    font-size: 10.5px;
    font-weight: 600;
    padding: 0 6px;
    min-width: 17px;
    height: 17px;
    line-height: 17px;
    text-align: center;
    border-radius: 999px;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
    background: color-mix(in srgb, #06b6d4 20%, transparent);
    color: #22d3ee;
  }
  .qar-nav-badge[data-tone="warn"] {
    background: color-mix(in srgb, #f59e0b 22%, transparent);
    color: #fbbf24;
  }
  .qar-nav-badge[data-tone="danger"] {
    background: color-mix(in srgb, #ef4444 20%, transparent);
    color: #f87171;
  }
  .qar-nav-badge[hidden] { display: none !important; }
`;

export const LAUNCHER_DRAWER_CSS = `
  :host {
    position: fixed;
    inset: 0;
    z-index: 2147483000;
    pointer-events: none;
    font-family: var(--font-sans, "Google Sans Flex", "Google Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
    font-size: 12.5px;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
    color-scheme: light dark;
  }
  * { box-sizing: border-box; }
  .qar-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.24);
    pointer-events: auto;
    opacity: 0;
    transition: opacity 0.16s ease;
  }
  .qar-backdrop[data-open="true"] { opacity: 1; }
  .qar-drawer-panel {
    --d-bg: var(--background, #0d0d10);
    --d-surface: var(--card, #16161b);
    --d-fg: var(--foreground, #f4f4f5);
    --d-fg2: color-mix(in srgb, var(--foreground, #f4f4f5) 74%, transparent);
    --d-muted: color-mix(in srgb, var(--foreground, #f4f4f5) 50%, transparent);
    --d-border: color-mix(in srgb, var(--foreground, #f4f4f5) 10%, transparent);
    --d-border2: color-mix(in srgb, var(--foreground, #f4f4f5) 17%, transparent);
    --d-fill: color-mix(in srgb, var(--foreground, #f4f4f5) 5%, transparent);
    --d-fill-h: color-mix(in srgb, var(--foreground, #f4f4f5) 9.5%, transparent);
    --d-accent: #06b6d4;
    --d-accent2: #3b82f6;
    --d-ok: #22c55e;
    --d-warn: #f59e0b;
    --d-danger: #ef4444;
    --d-mono: var(--editor-font-family, "Google Sans Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    position: fixed;
    top: 38px;
    right: 0;
    bottom: 0;
    width: min(440px, 94vw);
    background: var(--d-bg);
    color: var(--d-fg);
    border-left: 1px solid var(--d-border2);
    box-shadow: -12px 0 36px rgba(0, 0, 0, 0.38);
    display: flex;
    flex-direction: column;
    pointer-events: auto;
    transform: translateX(100%);
    transition: transform 0.18s cubic-bezier(0.2, 0.85, 0.25, 1);
  }
  .qar-drawer-panel[data-open="true"] { transform: translateX(0); }
  .d-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 12px 14px 10px;
    border-bottom: 1px solid var(--d-border);
    flex-shrink: 0;
  }
  .d-brand {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-weight: 600;
    font-size: 13.5px;
    letter-spacing: -0.01em;
  }
  .d-head-right {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .d-tabs {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 3px;
    padding: 3px;
    margin: 10px 14px 0;
    border-radius: 9px;
    background: var(--d-fill);
    border: 1px solid var(--d-border);
    flex-shrink: 0;
  }
  .d-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    border: 0;
    border-radius: 6px;
    padding: 5px 8px;
    background: transparent;
    color: var(--d-muted);
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
  }
  .d-tab:hover { color: var(--d-fg); }
  .d-tab.active {
    background: var(--d-surface);
    color: var(--d-fg);
    font-weight: 600;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2), 0 0 0 1px var(--d-border);
  }
  .d-body {
    flex: 1;
    overflow-y: auto;
    padding: 12px 14px 20px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    scrollbar-width: thin;
  }
  .d-sec {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .d-sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .d-sec-title {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.025em;
    color: var(--d-muted);
  }
  .d-actions {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
  }
  .d-surface {
    background: var(--d-surface);
    border: 1px solid var(--d-border);
    border-radius: 11px;
    padding: 11px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .d-hero {
    background: var(--d-surface);
    border: 1px solid var(--d-border2);
    border-radius: 11px;
    padding: 11px 12px;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .d-hero[data-armed="true"] {
    border-color: color-mix(in srgb, var(--d-accent) 48%, var(--d-border));
    background: color-mix(in srgb, var(--d-accent) 6%, var(--d-surface));
  }
  .d-hero[data-paused="true"] {
    border-color: color-mix(in srgb, var(--d-warn) 56%, var(--d-border));
    background: color-mix(in srgb, var(--d-warn) 7%, var(--d-surface));
  }
  .d-hero-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .d-check-lbl {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-weight: 600;
    font-size: 12.5px;
    cursor: pointer;
    user-select: none;
  }
  .d-check-lbl input {
    width: 15px;
    height: 15px;
    margin: 0;
    accent-color: var(--d-accent);
    cursor: pointer;
  }
  .d-sub { font-size: 11.5px; color: var(--d-fg2); }
  .d-empty { font-size: 12px; color: var(--d-muted); padding: 4px 2px; }
  .d-empty-strip {
    padding: 8px 11px;
    border-radius: 9px;
    border: 1px dashed var(--d-border2);
    font-size: 11.5px;
    color: var(--d-muted);
  }
  .d-qgrid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
    gap: 8px;
  }
  .d-qtile {
    padding: 10px 11px;
    border-radius: 10px;
    border: 1px solid var(--d-border);
    background: var(--d-surface);
    display: flex;
    flex-direction: column;
    gap: 9px;
  }
  .d-qhead {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-weight: 600;
    font-size: 12.5px;
  }
  .d-bucket { display: flex; flex-direction: column; gap: 4px; }
  .d-brow {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px;
    font-size: 11.5px;
  }
  .d-blbl { color: var(--d-fg2); font-weight: 500; }
  .d-bvals {
    display: inline-flex;
    align-items: baseline;
    gap: 5px;
    font-variant-numeric: tabular-nums;
  }
  .d-bpct { font-weight: 600; }
  .d-btimer { font-size: 10.5px; color: var(--d-muted); }
  .d-bar {
    height: 4px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--d-fg) 9%, transparent);
    overflow: hidden;
  }
  .d-bar-fill { height: 100%; border-radius: 999px; transition: width 0.25s ease; }
  .d-burn { font-size: 10.5px; color: var(--d-muted); font-variant-numeric: tabular-nums; }
  .d-burn.warn { color: var(--d-warn); font-weight: 500; }
  .d-burn.danger { color: var(--d-danger); font-weight: 600; }
  .d-spark {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    margin-top: 2px;
  }
  .d-spark svg { width: 88px; height: 18px; flex-shrink: 0; }
  .d-spark-meta { font-size: 10px; color: var(--d-muted); font-variant-numeric: tabular-nums; }
  .d-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 7px;
    padding: 8px 10px;
    border-radius: 9px;
    border: 1px solid var(--d-border);
    background: var(--d-surface);
    flex-wrap: wrap;
  }
  .d-row.is-paused {
    border-color: color-mix(in srgb, var(--d-warn) 48%, var(--d-border));
    background: color-mix(in srgb, var(--d-warn) 6%, var(--d-surface));
  }
  .d-row.is-limited {
    border-color: color-mix(in srgb, var(--d-danger) 42%, var(--d-border));
    background: color-mix(in srgb, var(--d-danger) 5%, var(--d-surface));
  }
  .d-row-main {
    flex: 1;
    min-width: 120px;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .d-row-title {
    font-weight: 500;
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .d-row-sub { font-size: 10.5px; color: var(--d-muted); font-variant-numeric: tabular-nums; }
  .d-row-right { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
  .d-list { display: flex; flex-direction: column; gap: 6px; }
  .d-pill {
    display: inline-flex;
    align-items: center;
    font-size: 10.5px;
    font-weight: 600;
    padding: 1px 7px;
    border-radius: 999px;
    background: var(--d-fill);
    border: 1px solid var(--d-border);
    color: var(--d-fg2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .d-pill.accent {
    background: color-mix(in srgb, var(--d-accent) 16%, transparent);
    border-color: color-mix(in srgb, var(--d-accent) 36%, transparent);
    color: var(--d-accent);
  }
  .d-pill.ok {
    background: color-mix(in srgb, var(--d-ok) 14%, transparent);
    border-color: color-mix(in srgb, var(--d-ok) 32%, transparent);
    color: var(--d-ok);
  }
  .d-pill.warn {
    background: color-mix(in srgb, var(--d-warn) 16%, transparent);
    border-color: color-mix(in srgb, var(--d-warn) 38%, transparent);
    color: var(--d-warn);
  }
  .d-pill.danger {
    background: color-mix(in srgb, var(--d-danger) 15%, transparent);
    border-color: color-mix(in srgb, var(--d-danger) 36%, transparent);
    color: var(--d-danger);
  }
  .d-pill.mono { font-family: var(--d-mono); }
  .d-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    border: 1px solid var(--d-border2);
    background: var(--d-fill);
    color: var(--d-fg);
    border-radius: 6px;
    padding: 3px 8px;
    font: inherit;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.12s ease, border-color 0.12s ease;
  }
  .d-btn:hover { background: var(--d-fill-h); }
  .d-btn.ghost { background: transparent; border-color: transparent; color: var(--d-muted); }
  .d-btn.ghost:hover { background: var(--d-fill); color: var(--d-fg); }
  .d-btn.active {
    border-color: color-mix(in srgb, var(--d-accent) 55%, transparent);
    background: color-mix(in srgb, var(--d-accent) 14%, transparent);
    color: var(--d-accent);
    font-weight: 600;
  }
  .d-btn.primary {
    background: linear-gradient(135deg, var(--d-accent2), var(--d-accent));
    border-color: transparent;
    color: #fff;
    font-weight: 600;
  }
  .d-btn.warn {
    color: var(--d-warn);
    border-color: color-mix(in srgb, var(--d-warn) 42%, transparent);
    background: color-mix(in srgb, var(--d-warn) 11%, transparent);
    font-weight: 600;
  }
  .d-btn.danger {
    color: var(--d-danger);
    border-color: color-mix(in srgb, var(--d-danger) 34%, transparent);
    background: color-mix(in srgb, var(--d-danger) 9%, transparent);
  }
  .d-ico-btn {
    width: 26px;
    height: 26px;
    border-radius: 7px;
    border: 1px solid var(--d-border);
    background: transparent;
    color: var(--d-muted);
    display: inline-grid;
    place-items: center;
    cursor: pointer;
    font: inherit;
    font-size: 12px;
  }
  .d-ico-btn:hover { background: var(--d-fill-h); color: var(--d-fg); }
  .d-set-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 0;
    border-top: 1px solid var(--d-border);
    flex-wrap: wrap;
  }
  .d-set-row:first-child { border-top: 0; padding-top: 0; }
  .d-set-row:last-child { padding-bottom: 0; }
  .d-set-sub {
    border-top: 0;
    margin-left: 5px;
    padding: 4px 0 8px 10px;
    border-left: 2px solid color-mix(in srgb, var(--d-accent) 34%, var(--d-border));
  }
  .d-set-info { flex: 1; min-width: 150px; display: flex; flex-direction: column; gap: 1px; }
  .d-set-name { font-size: 12px; font-weight: 500; }
  .d-set-desc { font-size: 11px; color: var(--d-muted); }
  .d-seg {
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    border-radius: 7px;
    background: var(--d-fill);
    border: 1px solid var(--d-border);
  }
  .d-seg-opt {
    border: 0;
    border-radius: 5px;
    padding: 2px 8px;
    background: transparent;
    color: var(--d-muted);
    font: inherit;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }
  .d-seg-opt.active {
    background: var(--d-surface);
    color: var(--d-fg);
    font-weight: 600;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.16), 0 0 0 1px var(--d-border);
  }
  .d-switch {
    position: relative;
    display: inline-flex;
    width: 34px;
    height: 19px;
    flex-shrink: 0;
    cursor: pointer;
  }
  .d-switch input { position: absolute; opacity: 0; width: 0; height: 0; }
  .d-switch-track {
    width: 100%;
    height: 100%;
    border-radius: 999px;
    background: color-mix(in srgb, var(--d-fg) 16%, transparent);
    border: 1px solid var(--d-border);
    transition: background 0.15s ease;
  }
  .d-switch-track::after {
    content: "";
    position: absolute;
    top: 2px;
    left: 2px;
    width: 13px;
    height: 13px;
    border-radius: 50%;
    background: #fff;
    transition: transform 0.15s ease;
  }
  .d-switch input:checked + .d-switch-track {
    background: linear-gradient(135deg, var(--d-accent2), var(--d-accent));
    border-color: transparent;
  }
  .d-switch input:checked + .d-switch-track::after { transform: translateX(15px); }
  .d-input {
    padding: 5px 8px;
    border-radius: 7px;
    border: 1px solid var(--d-border2);
    background: var(--d-fill);
    color: var(--d-fg);
    font: inherit;
    font-size: 11.5px;
    outline: none;
  }
  .d-input:focus { border-color: var(--d-accent); }
  .d-textarea {
    width: 100%;
    padding: 7px 9px;
    border-radius: 8px;
    border: 1px solid var(--d-border2);
    background: var(--d-fill);
    color: var(--d-fg);
    font: inherit;
    font-size: 12px;
    resize: vertical;
    min-height: 54px;
    outline: none;
  }
  .d-textarea:focus { border-color: var(--d-accent); }
  .d-sched-row {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
    padding-top: 6px;
    border-top: 1px solid var(--d-border);
  }
  [hidden] { display: none !important; }
`;

export function createLauncherI18n() {
  return {
    en: {
      title: 'Auto-Resume',
      tabMonitor: 'Monitor',
      tabChats: 'Chats',
      tabSettings: 'Settings',
      noConv: 'Open a conversation to arm auto-resume.',
      checkboxLabel: 'Auto resume task after quota refresh',
      resumeNow: 'Resume now',
      continueBtn: 'Continue',
      schedule: 'Schedule',
      runAt: 'Run at',
      clearTimer: 'Clear',
      quotaTitle: 'Quota timers (5h & Weekly)',
      charts24h: '24h',
      noQuota: 'No subscription quota groups reported yet.',
      armedTitle: 'Armed queue',
      noArmed: 'No conversations waiting for quota refresh.',
      pauseAll: 'Pause all',
      resumeAll: 'Resume all',
      clearQueue: 'Clear',
      recentTitle: 'Recent conversations',
      filterAll: 'All',
      filterLimited: 'Quota-limited',
      armAllLimited: 'Queue all limited',
      noChats: 'No recent background conversations found.',
      noLimited: 'No quota-limited conversations detected.',
      queueAdd: '+ Queue',
      queued: 'Queued',
      quotaLimit: 'Limit',
      activityTitle: 'Recent activity',
      noHistory: 'No auto-resume events yet.',
      statsResumed: 'Resumed',
      statsSaved: 'Saved',
      available: 'Available',
      low: 'Low',
      exhausted: 'Exhausted',
      fiveHours: '5 Hours',
      weekly: 'Weekly',
      waitingFor: 'Waiting for reset',
      standby: 'Standby',
      standbyLine: 'Armed — will resume only if quota runs out',
      paused: 'Paused',
      readyToArm: 'Ready to arm',
      awake: 'Awake',
      quiet: 'Quiet',
      secGeneral: 'General',
      secGuards: 'Queue & Guards',
      secPrompt: 'Default prompt',
      autoArm: 'Auto-arm on quota limit',
      autoArmScope: 'Window rule',
      scopeAll: '5h + Weekly',
      scope5h: '5h only',
      verifyQuota: 'Verify quota > 0% before resuming',
      buffer: 'Post-reset buffer',
      defaultLoop: 'Default loop',
      queueMode: 'Queue execution',
      parallel: 'Parallel',
      sequential: '1 by 1',
      quietHours: 'Quiet hours',
      gitGuard: 'Git / Branch Guard',
      keepAwake: 'Keep OS awake (5h)',
      acOnly: 'Only on AC power',
      lowWarn: 'Low-quota warning',
      checkpoint: 'Graceful Checkpoint',
      desktopNotify: 'Desktop notifications',
      inlineWidget: 'Inline chat widget',
      sidebarBtn: 'Left sidebar button',
      language: 'Language',
      save: 'Save',
      testNotify: 'Test alert',
      pause: 'Pause',
      cancel: 'Cancel',
      loading: 'Loading…',
    },
    ru: {
      title: 'Auto-Resume',
      tabMonitor: 'Монитор',
      tabChats: 'Диалоги',
      tabSettings: 'Настройки',
      noConv: 'Откройте диалог, чтобы включить авто-возобновление.',
      checkboxLabel: 'Авто-возобновление после сброса квоты',
      resumeNow: 'Запустить',
      continueBtn: 'Продолжить',
      schedule: 'Таймер',
      runAt: 'В время',
      clearTimer: 'Сбросить',
      quotaTitle: 'Таймеры квоты (5ч и неделя)',
      charts24h: '24ч',
      noQuota: 'Данные подписочных квот пока не получены.',
      armedTitle: 'Очередь',
      noArmed: 'Нет диалогов в очереди на возобновление.',
      pauseAll: 'Пауза всех',
      resumeAll: 'Снять паузу',
      clearQueue: 'Очистить',
      recentTitle: 'Недавние диалоги',
      filterAll: 'Все',
      filterLimited: 'С лимитом',
      armAllLimited: 'Все с лимитом',
      noChats: 'Недавние фоновые диалоги не найдены.',
      noLimited: 'Диалогов с лимитом квоты нет.',
      queueAdd: '+ В очередь',
      queued: 'В очереди',
      quotaLimit: 'Лимит',
      activityTitle: 'Последние события',
      noHistory: 'Событий авто-возобновления пока нет.',
      statsResumed: 'Возобновлено',
      statsSaved: 'Сэкономлено',
      available: 'Доступна',
      low: 'Мало',
      exhausted: 'Исчерпана',
      fiveHours: '5 часов',
      weekly: 'Неделя',
      waitingFor: 'Ожидание сброса',
      standby: 'Ожидание',
      standbyLine: 'Включено — сработает при лимите квоты',
      paused: 'Пауза',
      readyToArm: 'Готово к постановке',
      awake: 'Не спать',
      quiet: 'Тишина',
      secGeneral: 'Основные',
      secGuards: 'Очередь и защита',
      secPrompt: 'Промпт продолжения',
      autoArm: 'Авто-ставить при лимите',
      autoArmScope: 'Правило окон',
      scopeAll: '5ч + Неделя',
      scope5h: 'Только 5ч',
      verifyQuota: 'Проверять квоту > 0% перед запуском',
      buffer: 'Запас после сброса',
      defaultLoop: 'Цикл по умолчанию',
      queueMode: 'Режим очереди',
      parallel: 'Параллельно',
      sequential: 'По одному',
      quietHours: 'Окно тишины',
      gitGuard: 'Git / Branch Guard',
      keepAwake: 'Защита от сна (5ч)',
      acOnly: 'Только от сети (AC)',
      lowWarn: 'Раннее предупреждение квоты',
      checkpoint: 'Graceful Checkpoint',
      desktopNotify: 'Системные уведомления',
      inlineWidget: 'Окно внутри чата',
      sidebarBtn: 'Кнопка в левом сайдбаре',
      language: 'Язык',
      save: 'Сохранить',
      testNotify: 'Тест',
      pause: 'Пауза',
      cancel: 'Отменить',
      loading: 'Загрузка…',
    },
  };
}

export function findSidebarLauncherAnchor() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return null;
  const ignoreSel = '[data-agy-auto-resume-launcher], [data-agy-auto-resume-drawer], [data-agy-auto-resume-host]';
  const customizationsRe = /^(?:customizations|skills\s*&\s*customizations|кастомизац\S*|настройки\s+расширен\S*)$/i;
  const automationsRe = /^(?:automations|scheduled\s*tasks|автоматизац\S*)$/i;

  let customMatch = null;
  let autoMatch = null;

  for (const el of document.querySelectorAll('button, a, [role="button"], [role="menuitem"], [role="link"]')) {
    if (el.closest?.(ignoreSel)) continue;
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const rect = el.getBoundingClientRect?.();
    if (!rect || rect.left < 0 || rect.left > 120 || rect.top < 20 || rect.top > 420) continue;
    if (rect.width < 80 || rect.width > 360 || rect.height < 20 || rect.height > 56) continue;

    const text = String(el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 48) continue;

    if (!customMatch && customizationsRe.test(text)) {
      customMatch = el;
      break;
    }
    if (!autoMatch && automationsRe.test(text)) {
      autoMatch = el;
    }
  }

  const target = customMatch || autoMatch;
  if (!target) return null;

  // If the nav item is wrapped in a single-child container (e.g. <li> or row <div>), insert after that wrapper.
  let insertAfter = target;
  const parent = target.parentElement;
  if (parent && parent.children && parent.children.length === 1 && parent.parentElement && parent.parentElement.children.length >= 2) {
    const pRect = parent.getBoundingClientRect?.();
    const tRect = target.getBoundingClientRect?.();
    if (pRect && tRect && Math.abs(pRect.height - tRect.height) <= 14) {
      insertAfter = parent;
    }
  }
  return { buttonEl: target, insertAfter };
}

export function findNativeAutoResumeTab() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return null;
  const ignoreSel = '[data-agy-auto-resume-launcher], [data-agy-auto-resume-drawer], [data-agy-auto-resume-host]';
  const minLeft = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth * 0.25 : 220;
  for (const el of document.querySelectorAll('[role="tab"], button, [data-testid*="tab"]')) {
    if (el.closest?.(ignoreSel)) continue;
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const rect = el.getBoundingClientRect?.();
    if (!rect || rect.left < minLeft || rect.top > 120 || rect.height < 16 || rect.height > 52 || rect.width < 40) continue;
    const text = String(el.textContent || '').replace(/\s+/g, ' ').trim();
    if (/^auto-resume(?:\s|$)/i.test(text)) {
      return el;
    }
  }
  return null;
}

export function createSidebarLauncherController({ queueAction, getActiveConversationId }) {
  const I18N = createLauncherI18n();
  let disposed = false;
  let globalState = null;
  let drawerOpen = false;
  let drawerTab = 'monitor';
  let drawerChatsFilter = 'all';
  let drawerShowCharts = false;
  let drawerScheduleOpen = false;
  let drawerPromptDraft = '';
  let drawerPromptDirty = false;
  let launcherHost = null;
  let launcherAnchorRef = null;
  let launcherShadow = null;
  let launcherBtn = null;
  let launcherBadge = null;
  let drawerHost = null;
  let drawerShadow = null;
  let drawerPanel = null;
  let drawerBackdrop = null;
  let drawerBody = null;
  let lastBtnSig = '';
  let lastDrawerSig = '';

  const ICON_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/><polygon points="10 8.5 16 12 10 15.5 10 8.5" fill="currentColor" stroke="none"/></svg>`;
  const BRAND_LOGO_SVG = `<svg width="18" height="18" viewBox="0 0 128 128" fill="none" aria-hidden="true"><defs><linearGradient id="qarDrwG" x1="16" y1="14" x2="112" y2="114" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#3B82F6"/><stop offset="52%" stop-color="#06B6D4"/><stop offset="100%" stop-color="#10B981"/></linearGradient></defs><rect x="8" y="8" width="112" height="112" rx="30" fill="url(#qarDrwG)"/><path d="M91 60A28 28 0 1 0 85.5 81" stroke="#FFFFFF" stroke-width="9.5" stroke-linecap="round"/><path d="M92.5 42V61.5H73" stroke="#FFFFFF" stroke-width="9.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M56 50.5C56 48.8 57.9 47.8 59.3 48.8L77 61.2C78.2 62 78.2 64 77 64.8L59.3 77.2C57.9 78.2 56 77.2 56 75.5V50.5Z" fill="#FFFFFF"/></svg>`;

  function resolveLang() {
    const pref = globalState?.language || globalState?.overview?.settings?.language || 'auto';
    if (pref === 'ru' || pref === 'en') return pref;
    const nav = typeof navigator !== 'undefined' ? String(navigator.language || '') : '';
    return nav.toLowerCase().startsWith('ru') ? 'ru' : 'en';
  }

  function tr(key) {
    const lang = resolveLang();
    const table = I18N[lang] || I18N.en;
    return table[key] !== undefined ? table[key] : (I18N.en[key] || key);
  }

  function barColor(pct) {
    return pct <= 10 ? '#ef4444' : pct <= 25 ? '#f59e0b' : '#22c55e';
  }

  function onKeyDown(e) {
    if (drawerOpen && e.key === 'Escape') {
      closeDrawer();
    }
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', onKeyDown);
  }

  function closeDrawer() {
    if (!drawerOpen) return;
    drawerOpen = false;
    lastDrawerSig = '';
    if (drawerPanel) drawerPanel.dataset.open = 'false';
    if (drawerBackdrop) drawerBackdrop.dataset.open = 'false';
    setTimeout(() => {
      if (!drawerOpen && drawerHost) {
        try { drawerHost.remove(); } catch {}
        drawerHost = null;
        drawerShadow = null;
        drawerPanel = null;
        drawerBackdrop = null;
        drawerBody = null;
      }
    }, 180);
    updateLauncherVisuals();
  }

  function openDrawer() {
    if (disposed || typeof document === 'undefined' || typeof document.createElement !== 'function') return;
    drawerOpen = true;
    lastDrawerSig = '';
    ensureDrawerDom();
    queueAction({ type: 'refresh_conversations' });
    renderDrawer(Date.now());
    updateLauncherVisuals();
    const activate = () => {
      if (drawerOpen && drawerPanel && drawerBackdrop) {
        drawerPanel.dataset.open = 'true';
        drawerBackdrop.dataset.open = 'true';
      }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(activate);
    else activate();
  }

  function handleLauncherClick() {
    if (drawerOpen) {
      closeDrawer();
      return;
    }
    const nativeTab = findNativeAutoResumeTab();
    if (nativeTab) {
      try { nativeTab.click(); } catch {}
      return;
    }
    openDrawer();
  }

  function mirrorAnchorStyles(host, buttonEl) {
    if (typeof getComputedStyle !== 'function' || !buttonEl) return;
    try {
      const cs = getComputedStyle(buttonEl);
      if (cs.height && cs.height !== 'auto') host.style.setProperty('--qar-nav-h', cs.height);
      if (cs.paddingLeft) host.style.setProperty('--qar-nav-px', cs.paddingLeft);
      if (cs.paddingTop) host.style.setProperty('--qar-nav-py', cs.paddingTop);
      if (cs.borderRadius) host.style.setProperty('--qar-nav-r', cs.borderRadius);
      if (cs.fontSize) host.style.setProperty('--qar-nav-fs', cs.fontSize);
      if (cs.fontWeight) host.style.setProperty('--qar-nav-fw', cs.fontWeight);
      if (cs.color) host.style.setProperty('--qar-nav-fg', cs.color);
      if (cs.fontFamily) host.style.setProperty('--qar-nav-font', cs.fontFamily);
      if (cs.gap && cs.gap !== 'normal') host.style.setProperty('--qar-nav-gap', cs.gap);
    } catch {}
  }

  function removeLauncher() {
    if (launcherHost) {
      try { launcherHost.remove(); } catch {}
    }
    launcherHost = null;
    launcherAnchorRef = null;
    launcherShadow = null;
    launcherBtn = null;
    launcherBadge = null;
    lastBtnSig = '';
  }

  function updateLauncherVisuals() {
    if (!launcherBtn || !launcherBadge) return;
    const armedCount = Number(globalState?.armedCount || 0);
    const pausedCount = Number(globalState?.pausedCount || 0);
    const limitedCount = Number(globalState?.limitedUnarmedCount || 0);
    const summary = String(globalState?.quotaSummary || '');
    const sig = JSON.stringify([drawerOpen, armedCount, pausedCount, limitedCount, summary]);
    if (lastBtnSig === sig) return;
    lastBtnSig = sig;

    launcherBtn.dataset.open = String(drawerOpen);
    launcherBtn.dataset.active = String(armedCount > 0 || limitedCount > 0);
    const tipParts = ['Auto-Resume'];
    if (summary) tipParts.push(summary);
    if (armedCount > 0) tipParts.push(`${tr('armedTitle')}: ${armedCount}`);
    launcherBtn.title = tipParts.join(' · ');

    if (armedCount > 0) {
      launcherBadge.hidden = false;
      launcherBadge.dataset.tone = pausedCount > 0 ? 'warn' : 'accent';
      launcherBadge.textContent = String(armedCount);
    } else if (limitedCount > 0) {
      launcherBadge.hidden = false;
      launcherBadge.dataset.tone = 'danger';
      launcherBadge.textContent = String(limitedCount);
    } else {
      launcherBadge.hidden = true;
    }
  }

  function reconcileLauncher() {
    if (disposed || typeof document === 'undefined' || typeof document.createElement !== 'function') return;
    if (globalState && globalState.showSidebarButton === false) {
      removeLauncher();
      return;
    }
    const anchor = findSidebarLauncherAnchor();
    if (!anchor) {
      removeLauncher();
      return;
    }
    if (launcherHost && launcherHost.isConnected && launcherAnchorRef === anchor.insertAfter) {
      updateLauncherVisuals();
      return;
    }
    removeLauncher();

    const host = document.createElement('div');
    host.setAttribute('data-agy-auto-resume-launcher', 'sidebar');
    host.setAttribute('translate', 'no');
    mirrorAnchorStyles(host, anchor.buttonEl);

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = LAUNCHER_BTN_CSS;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qar-nav-btn';
    btn.setAttribute('data-qar-launcher', 'open');

    const ico = document.createElement('span');
    ico.className = 'qar-nav-ico';
    ico.innerHTML = ICON_SVG;

    const lbl = document.createElement('span');
    lbl.className = 'qar-nav-label';
    lbl.textContent = 'Auto-Resume';

    const badge = document.createElement('span');
    badge.className = 'qar-nav-badge';
    badge.hidden = true;

    btn.append(ico, lbl, badge);
    btn.addEventListener('click', handleLauncherClick);
    shadow.append(style, btn);

    anchor.insertAfter.insertAdjacentElement('afterend', host);
    launcherHost = host;
    launcherAnchorRef = anchor.insertAfter;
    launcherShadow = shadow;
    launcherBtn = btn;
    launcherBadge = badge;
    updateLauncherVisuals();
  }

  function ensureDrawerDom() {
    if (drawerHost && drawerHost.isConnected) return;
    const host = document.createElement('div');
    host.setAttribute('data-agy-auto-resume-drawer', 'panel');
    host.setAttribute('translate', 'no');
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = LAUNCHER_DRAWER_CSS;

    const backdrop = document.createElement('div');
    backdrop.className = 'qar-backdrop';
    backdrop.dataset.open = 'false';
    backdrop.addEventListener('click', closeDrawer);

    const panel = document.createElement('aside');
    panel.className = 'qar-drawer-panel';
    panel.dataset.open = 'false';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Auto-Resume');

    const head = document.createElement('div');
    head.className = 'd-head';
    const brand = document.createElement('div');
    brand.className = 'd-brand';
    brand.innerHTML = BRAND_LOGO_SVG;
    const bText = document.createElement('span');
    bText.textContent = 'Auto-Resume';
    brand.append(bText);

    const headRight = document.createElement('div');
    headRight.className = 'd-head-right';
    headRight.setAttribute('data-d-head-right', '1');

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'd-ico-btn';
    refreshBtn.title = 'Refresh';
    refreshBtn.textContent = '↻';
    refreshBtn.addEventListener('click', () => {
      queueAction({ type: 'refresh_quota' });
      queueAction({ type: 'refresh_conversations' });
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'd-ico-btn';
    closeBtn.title = 'Close';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', closeDrawer);

    headRight.append(refreshBtn, closeBtn);
    head.append(brand, headRight);

    const tabs = document.createElement('div');
    tabs.className = 'd-tabs';
    tabs.setAttribute('data-d-tabs', '1');

    const body = document.createElement('div');
    body.className = 'd-body';

    panel.append(head, tabs, body);
    shadow.append(style, backdrop, panel);
    (document.body || document.documentElement).appendChild(host);

    drawerHost = host;
    drawerShadow = shadow;
    drawerBackdrop = backdrop;
    drawerPanel = panel;
    drawerBody = body;
  }

  function makeBtn(label, cls, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'd-btn' + (cls ? ' ' + cls : '');
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }

  function makeSwitch(checked, onChange) {
    const lbl = document.createElement('label');
    lbl.className = 'd-switch';
    const inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.checked = Boolean(checked);
    inp.addEventListener('change', () => onChange(inp.checked));
    const trk = document.createElement('span');
    trk.className = 'd-switch-track';
    lbl.append(inp, trk);
    return lbl;
  }

  function makeSeg(options, currentValue, onSelect) {
    const wrap = document.createElement('div');
    wrap.className = 'd-seg';
    for (const [val, text] of options) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'd-seg-opt' + (currentValue === val ? ' active' : '');
      b.textContent = text;
      b.addEventListener('click', () => onSelect(val));
      wrap.append(b);
    }
    return wrap;
  }

  function buildSpark(points, analytics, pct) {
    if (!Array.isArray(points) || points.length < 2) return null;
    const w = 88;
    const h = 18;
    const pad = 2;
    const minT = points[0].t;
    const maxT = points[points.length - 1].t;
    const spanT = Math.max(1, maxT - minT);
    const coords = points.map((p, i) => {
      const x = spanT > 1
        ? pad + ((p.t - minT) / spanT) * (w - pad * 2)
        : pad + (i / Math.max(1, points.length - 1)) * (w - pad * 2);
      const cp = Math.max(0, Math.min(100, Number(p.pct) || 0));
      const y = h - pad - (cp / 100) * (h - pad * 2);
      return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
    });
    const col = barColor(pct);
    const pts = coords.map(c => c[0] + ',' + c[1]).join(' ');
    const areaPts = coords[0][0] + ',' + (h - pad) + ' ' + pts + ' ' + coords[coords.length - 1][0] + ',' + (h - pad);
    const row = document.createElement('div');
    row.className = 'd-spark';
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    const poly = document.createElementNS(ns, 'polygon');
    poly.setAttribute('points', areaPts);
    poly.setAttribute('fill', col);
    poly.setAttribute('fill-opacity', '0.16');
    const line = document.createElementNS(ns, 'polyline');
    line.setAttribute('points', pts);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', col);
    line.setAttribute('stroke-width', '1.5');
    svg.append(poly, line);
    row.append(svg);
    if (analytics && (analytics.consumedPct > 0 || analytics.resets > 0)) {
      const meta = document.createElement('span');
      meta.className = 'd-spark-meta';
      const parts = [];
      if (analytics.consumedPct > 0) parts.push(`-${analytics.consumedPct}%`);
      if (analytics.resets > 0) parts.push(`${analytics.resets}×`);
      meta.textContent = parts.join(' · ');
      row.append(meta);
    }
    return row;
  }

  function renderDrawer(nowMs = Date.now()) {
    if (!drawerOpen || !drawerPanel || !drawerBody) return;
    const lang = resolveLang();
    const ov = globalState?.overview || null;
    const convsData = globalState?.conversationsData || null;
    const armed = Array.isArray(ov?.armedTasks) ? ov.armedTasks : [];
    const limitedUnarmed = Number(globalState?.limitedUnarmedCount || 0);

    // Preserve typing focus on text/time inputs inside the drawer (never block checkbox toggles).
    const activeEl = drawerShadow?.activeElement;
    if (
      activeEl &&
      (activeEl.tagName === 'TEXTAREA' ||
        (activeEl.tagName === 'INPUT' && activeEl.type !== 'checkbox' && activeEl.type !== 'radio'))
    ) {
      tickDrawerCountdowns(nowMs);
      return;
    }

    const sig = JSON.stringify([
      lang,
      drawerTab,
      drawerChatsFilter,
      drawerShowCharts,
      drawerScheduleOpen,
      Boolean(ov),
      ov?.active,
      ov?.quotaGroups,
      ov?.armedTasks,
      ov?.history?.slice(0, 8),
      ov?.stats,
      ov?.settings,
      ov?.wakeLockActive,
      ov?.quietHoursActive,
      convsData?.conversations?.slice(0, 15),
    ]);
    if (lastDrawerSig === sig) {
      tickDrawerCountdowns(nowMs);
      return;
    }
    lastDrawerSig = sig;

    // Update header status pills
    const headRight = drawerPanel.querySelector('[data-d-head-right]');
    for (const old of headRight.querySelectorAll('.d-pill')) old.remove();
    const firstBtn = headRight.firstElementChild;
    if (ov?.wakeLockActive) {
      const p = document.createElement('span');
      p.className = 'd-pill accent';
      p.textContent = tr('awake');
      headRight.insertBefore(p, firstBtn);
    }
    if (ov?.quietHoursActive) {
      const p = document.createElement('span');
      p.className = 'd-pill warn';
      p.textContent = tr('quiet');
      headRight.insertBefore(p, firstBtn);
    }

    // Update tabs
    const tabsEl = drawerPanel.querySelector('[data-d-tabs]');
    tabsEl.innerHTML = '';
    const tabDefs = [
      ['monitor', tr('tabMonitor'), armed.length, 'accent'],
      ['chats', tr('tabChats'), limitedUnarmed, 'danger'],
      ['settings', tr('tabSettings'), 0, ''],
    ];
    for (const [id, label, count, tone] of tabDefs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'd-tab' + (drawerTab === id ? ' active' : '');
      const span = document.createElement('span');
      span.textContent = label;
      b.append(span);
      if (count > 0) {
        const pill = document.createElement('span');
        pill.className = 'd-pill ' + tone;
        pill.textContent = String(count);
        b.append(pill);
      }
      b.addEventListener('click', () => {
        drawerTab = id;
        lastDrawerSig = '';
        if (id === 'chats') queueAction({ type: 'refresh_conversations' });
        renderDrawer(Date.now());
      });
      tabsEl.append(b);
    }

    drawerBody.innerHTML = '';
    if (!ov) {
      const loading = document.createElement('div');
      loading.className = 'd-empty';
      loading.textContent = tr('loading');
      drawerBody.append(loading);
      return;
    }

    if (drawerTab === 'monitor') {
      renderDrawerMonitor(ov, nowMs, lang);
    } else if (drawerTab === 'chats') {
      renderDrawerChats(ov, convsData, nowMs, lang);
    } else {
      renderDrawerSettings(ov);
    }
  }

  function renderDrawerMonitor(ov, nowMs, lang) {
    // 1. Current conversation
    const active = ov.active || {};
    const convId = active.conversationId || getActiveConversationId() || '';
    if (!convId) {
      const strip = document.createElement('div');
      strip.className = 'd-empty-strip';
      strip.textContent = tr('noConv');
      drawerBody.append(strip);
    } else {
      const isArmed = Boolean(active.isArmed);
      const isPaused = isArmed && active.task?.status === 'paused';
      const isStandby = isArmed && active.task?.status === 'standby';
      const hero = document.createElement('div');
      hero.className = 'd-hero';
      hero.dataset.armed = String(isArmed);
      hero.dataset.paused = String(isPaused);

      const top = document.createElement('div');
      top.className = 'd-hero-top';
      const lbl = document.createElement('label');
      lbl.className = 'd-check-lbl';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = isArmed;
      cb.addEventListener('change', () => {
        if (cb.checked) queueAction({ type: 'arm', conversationId: convId });
        else queueAction({ type: 'disarm', conversationId: convId });
      });
      const lblTxt = document.createElement('span');
      lblTxt.textContent = tr('checkboxLabel');
      lbl.append(cb, lblTxt);
      top.append(lbl);

      if (isPaused) {
        const p = document.createElement('span');
        p.className = 'd-pill warn';
        p.textContent = tr('paused');
        top.append(p);
      } else if (isArmed && !isStandby && active.targetResetAtMs) {
        const p = document.createElement('span');
        p.className = 'd-pill accent mono';
        p.dataset.dCd = String(active.targetResetAtMs);
        p.dataset.dMode = 'cd';
        p.textContent = formatCountdown(active.targetResetAtMs, nowMs, lang) || '—';
        top.append(p);
      }
      hero.append(top);

      const sub = document.createElement('div');
      sub.className = 'd-sub';
      if (isPaused) sub.textContent = active.task?.statusNote || tr('paused');
      else if (isStandby) sub.textContent = tr('standbyLine');
      else if (isArmed && active.targetResetAtMs) sub.textContent = `${tr('waitingFor')} · ~${formatLocalResetClock(active.targetResetAtMs, nowMs, lang)}`;
      else sub.textContent = tr('readyToArm');
      hero.append(sub);

      const rowActions = document.createElement('div');
      rowActions.className = 'd-actions';
      if (isPaused) {
        rowActions.append(makeBtn(tr('continueBtn'), 'warn', () => queueAction({ type: 'unpause', conversationId: convId })));
      }
      if (isArmed || active.hasQuotaError) {
        const loopMode = active.task?.loopMode || ov.settings?.defaultLoopMode || 'once';
        const maxC = active.task?.maxCycles || ov.settings?.defaultMaxCycles || 3;
        const doneC = active.task?.cyclesCompleted || 0;
        rowActions.append(makeBtn(loopMode === 'until_done' ? `∞ ${doneC}/${maxC}` : '1×', loopMode === 'until_done' ? 'active' : '', () => {
          const nextMode = loopMode === 'until_done' ? 'once' : 'until_done';
          if (active.task) queueAction({ type: 'toggle_loop', conversationId: convId, loopMode: nextMode });
          else queueAction({ type: 'arm', conversationId: convId, loopMode: nextMode });
        }));
        rowActions.append(makeBtn(tr('resumeNow'), 'primary', () => queueAction({ type: 'resume_now', conversationId: convId })));
      }
      const hasTimer = Boolean(active.task?.scheduledAtMs || active.task?.snoozedUntilMs);
      const showSched = drawerScheduleOpen || hasTimer;
      rowActions.append(makeBtn(tr('schedule'), showSched ? 'active' : 'ghost', () => {
        drawerScheduleOpen = !drawerScheduleOpen;
        lastDrawerSig = '';
        renderDrawer(Date.now());
      }));
      hero.append(rowActions);

      if (showSched) {
        const sched = document.createElement('div');
        sched.className = 'd-sched-row';
        const timeInp = document.createElement('input');
        timeInp.type = 'time';
        timeInp.className = 'd-input';
        sched.append(timeInp);
        sched.append(makeBtn(tr('runAt'), '', () => {
          if (timeInp.value) queueAction({ type: 'schedule', conversationId: convId, scheduleTime: timeInp.value });
        }));
        sched.append(makeBtn('+15m', '', () => queueAction({ type: 'snooze', conversationId: convId, minutes: 15 })));
        sched.append(makeBtn('+1h', '', () => queueAction({ type: 'snooze', conversationId: convId, minutes: 60 })));
        if (hasTimer) {
          sched.append(makeBtn(tr('clearTimer'), 'danger', () => queueAction({ type: 'clear_schedule', conversationId: convId })));
        }
        hero.append(sched);
      }

      drawerBody.append(hero);
    }

    // 2. Quota timers
    const qSec = document.createElement('section');
    qSec.className = 'd-sec';
    const qHead = document.createElement('div');
    qHead.className = 'd-sec-head';
    const qTitle = document.createElement('span');
    qTitle.className = 'd-sec-title';
    qTitle.textContent = tr('quotaTitle');
    qHead.append(qTitle, makeBtn(tr('charts24h'), drawerShowCharts ? 'active' : 'ghost', () => {
      drawerShowCharts = !drawerShowCharts;
      lastDrawerSig = '';
      renderDrawer(Date.now());
    }));
    qSec.append(qHead);

    const groups = Array.isArray(ov.quotaGroups) ? ov.quotaGroups : [];
    if (!groups.length) {
      const emp = document.createElement('div');
      emp.className = 'd-empty';
      emp.textContent = tr('noQuota');
      qSec.append(emp);
    } else {
      const grid = document.createElement('div');
      grid.className = 'd-qgrid';
      for (const g of groups) {
        const tile = document.createElement('div');
        tile.className = 'd-qtile';
        const buckets = Array.isArray(g.buckets) ? g.buckets : [];
        const minPct = buckets.length ? Math.min(...buckets.map(b => Number(b.remainingPct) || 0)) : 100;

        const th = document.createElement('div');
        th.className = 'd-qhead';
        const gn = document.createElement('span');
        gn.textContent = g.shortName || g.displayName || 'Quota';
        const gp = document.createElement('span');
        gp.className = 'd-pill ' + (minPct <= 0 ? 'danger' : minPct <= 25 ? 'warn' : 'ok');
        gp.textContent = minPct <= 0 ? tr('exhausted') : minPct <= 25 ? tr('low') : tr('available');
        th.append(gn, gp);
        tile.append(th);

        for (const b of buckets) {
          const blk = document.createElement('div');
          blk.className = 'd-bucket';
          const row = document.createElement('div');
          row.className = 'd-brow';
          const bl = document.createElement('span');
          bl.className = 'd-blbl';
          bl.textContent = b.window === 'weekly' ? tr('weekly') : b.window === '5h' ? tr('fiveHours') : (b.displayName || b.window);
          const bv = document.createElement('span');
          bv.className = 'd-bvals';
          const bp = document.createElement('span');
          bp.className = 'd-bpct';
          bp.textContent = `${b.remainingPct}%`;
          const bt = document.createElement('span');
          bt.className = 'd-btimer';
          if (b.resetAtMs) {
            bt.dataset.dCd = String(b.resetAtMs);
            bt.dataset.dMode = 'timer';
            bt.textContent = `${formatCountdown(b.resetAtMs, nowMs, lang)} · ${formatLocalResetClock(b.resetAtMs, nowMs, lang)}`;
          }
          bv.append(bp, bt);
          row.append(bl, bv);

          const bar = document.createElement('div');
          bar.className = 'd-bar';
          const fill = document.createElement('div');
          fill.className = 'd-bar-fill';
          fill.style.width = `${Math.max(0, Math.min(100, Number(b.remainingPct) || 0))}%`;
          fill.style.background = barColor(Number(b.remainingPct) || 0);
          bar.append(fill);
          blk.append(row, bar);

          if (b.burnRate && b.burnRate.etaMs) {
            const burn = document.createElement('div');
            const urgent = b.burnRate.willExhaustBeforeReset && b.burnRate.etaMinutes <= 25;
            const warn = b.burnRate.willExhaustBeforeReset && b.burnRate.etaMinutes <= 90;
            burn.className = 'd-burn' + (urgent ? ' danger' : warn ? ' warn' : '');
            const pace = `-${b.burnRate.pctPerHour}%/${lang === 'ru' ? 'ч' : 'h'}`;
            burn.textContent = b.burnRate.willExhaustBeforeReset
              ? `~${formatDurationShort(b.burnRate.etaMs, lang)} · ${pace}`
              : pace;
            blk.append(burn);
          }

          if (drawerShowCharts) {
            const sp = buildSpark(b.sparkline, b.analytics, Number(b.remainingPct) || 0);
            if (sp) blk.append(sp);
          }
          tile.append(blk);
        }
        grid.append(tile);
      }
      qSec.append(grid);
    }
    drawerBody.append(qSec);

    // 3. Armed Queue
    const armed = Array.isArray(ov.armedTasks) ? ov.armedTasks : [];
    const aSec = document.createElement('section');
    aSec.className = 'd-sec';
    const aHead = document.createElement('div');
    aHead.className = 'd-sec-head';
    const aTitle = document.createElement('span');
    aTitle.className = 'd-sec-title';
    aTitle.textContent = `${tr('armedTitle')} (${armed.length})`;
    const aActs = document.createElement('div');
    aActs.className = 'd-actions';
    if (armed.length > 0) {
      const allPaused = armed.every(i => i.status === 'paused');
      aActs.append(makeBtn(allPaused ? tr('resumeAll') : tr('pauseAll'), '', () => {
        queueAction({ type: allPaused ? 'unpause_all' : 'pause_all' });
      }));
      aActs.append(makeBtn(tr('clearQueue'), 'danger', () => queueAction({ type: 'clear_queue' })));
    }
    aHead.append(aTitle, aActs);
    aSec.append(aHead);

    if (!armed.length) {
      const emp = document.createElement('div');
      emp.className = 'd-empty';
      emp.textContent = tr('noArmed');
      aSec.append(emp);
    } else {
      const list = document.createElement('div');
      list.className = 'd-list';
      for (const item of armed) {
        const isPaused = item.status === 'paused';
        const isStandby = item.status === 'standby';
        const effTarget = Math.max(item.targetResetAtMs || 0, item.snoozedUntilMs || 0, item.scheduledAtMs || 0) || null;
        const row = document.createElement('div');
        row.className = 'd-row' + (isPaused ? ' is-paused' : '');
        const main = document.createElement('div');
        main.className = 'd-row-main';
        const tEl = document.createElement('div');
        tEl.className = 'd-row-title';
        tEl.textContent = item.title || item.conversationId.slice(0, 8);
        const sEl = document.createElement('div');
        sEl.className = 'd-row-sub';
        sEl.textContent = [
          item.quotaGroupShort || item.modelName,
          item.loopMode === 'until_done' ? `∞ ${item.cyclesCompleted || 0}/${item.maxCycles || 3}` : '1×',
          effTarget ? `~${formatLocalResetClock(effTarget, nowMs, lang)}` : '',
        ].filter(Boolean).join(' · ');
        main.append(tEl, sEl);

        const right = document.createElement('div');
        right.className = 'd-row-right';
        const badge = document.createElement('span');
        badge.className = 'd-pill' + (isPaused ? ' warn' : isStandby ? '' : ' accent mono');
        if (isPaused) badge.textContent = tr('paused');
        else if (isStandby) badge.textContent = tr('standby');
        else if (effTarget) {
          badge.dataset.dCd = String(effTarget);
          badge.dataset.dMode = 'cd';
          badge.textContent = formatCountdown(effTarget, nowMs, lang);
        } else badge.textContent = item.status || 'waiting';
        right.append(badge);

        if (!isStandby) {
          right.append(makeBtn('+15m', '', () => queueAction({ type: 'snooze', conversationId: item.conversationId, minutes: 15 })));
        }
        right.append(makeBtn(isPaused ? tr('continueBtn') : tr('pause'), isPaused ? 'warn' : '', () => {
          queueAction({ type: isPaused ? 'unpause' : 'pause', conversationId: item.conversationId });
        }));
        right.append(makeBtn(tr('resumeNow'), 'primary', () => queueAction({ type: 'resume_now', conversationId: item.conversationId })));
        right.append(makeBtn('✕', 'danger', () => queueAction({ type: 'disarm', conversationId: item.conversationId })));
        row.append(main, right);
        list.append(row);
      }
      aSec.append(list);
    }
    drawerBody.append(aSec);
  }

  function renderDrawerChats(ov, convsData, nowMs, lang) {
    const armedSet = new Set((ov.armedTasks || []).map(i => i.conversationId));
    const convs = Array.isArray(convsData?.conversations) ? convsData.conversations : [];
    const limitedUnarmed = convs.filter(c => c.hasQuotaError && !armedSet.has(c.conversationId)).length;

    const cSec = document.createElement('section');
    cSec.className = 'd-sec';
    const cHead = document.createElement('div');
    cHead.className = 'd-sec-head';
    const cTitle = document.createElement('span');
    cTitle.className = 'd-sec-title';
    cTitle.textContent = tr('recentTitle');
    const cActs = document.createElement('div');
    cActs.className = 'd-actions';
    if (limitedUnarmed > 0) {
      cActs.append(makeBtn(`${tr('armAllLimited')} (${limitedUnarmed})`, 'primary', () => queueAction({ type: 'arm_all_limited' })));
    }
    cHead.append(cTitle, cActs);
    cSec.append(cHead);

    cSec.append(makeSeg(
      [['all', tr('filterAll')], ['limited', `${tr('filterLimited')}${limitedUnarmed > 0 ? ` (${limitedUnarmed})` : ''}`]],
      drawerChatsFilter,
      val => {
        drawerChatsFilter = val;
        lastDrawerSig = '';
        renderDrawer(Date.now());
      },
    ));

    const visible = drawerChatsFilter === 'limited' ? convs.filter(c => c.hasQuotaError) : convs;
    if (!visible.length) {
      const emp = document.createElement('div');
      emp.className = 'd-empty';
      emp.textContent = drawerChatsFilter === 'limited' ? tr('noLimited') : tr('noChats');
      cSec.append(emp);
    } else {
      const list = document.createElement('div');
      list.className = 'd-list';
      for (const c of visible.slice(0, 14)) {
        const isArmed = armedSet.has(c.conversationId);
        const row = document.createElement('div');
        row.className = 'd-row' + (c.hasQuotaError ? ' is-limited' : '');
        const main = document.createElement('div');
        main.className = 'd-row-main';
        const tEl = document.createElement('div');
        tEl.className = 'd-row-title';
        tEl.textContent = c.title || c.conversationId.slice(0, 8);
        const sEl = document.createElement('div');
        sEl.className = 'd-row-sub';
        sEl.textContent = [c.quotaGroupShort || c.modelName, c.updateTimeMs ? formatLocalResetClock(c.updateTimeMs, nowMs, lang) : ''].filter(Boolean).join(' · ');
        main.append(tEl, sEl);

        const right = document.createElement('div');
        right.className = 'd-row-right';
        if (c.hasQuotaError) {
          const lb = document.createElement('span');
          lb.className = 'd-pill danger';
          lb.textContent = tr('quotaLimit');
          right.append(lb);
        }
        if (isArmed) {
          const qb = document.createElement('span');
          qb.className = 'd-pill ok';
          qb.textContent = tr('queued');
          right.append(qb);
        } else {
          right.append(makeBtn(tr('queueAdd'), c.hasQuotaError ? 'primary' : '', () => {
            queueAction({
              type: 'arm',
              conversationId: c.conversationId,
              projectId: c.projectId || '',
              title: c.title || '',
              modelName: c.modelName || '',
              quotaGroup: c.quotaGroup || '',
              lastUserInput: c.lastUserInput || '',
              workspacePaths: c.workspacePaths || [],
            });
          }));
        }
        row.append(main, right);
        list.append(row);
      }
      cSec.append(list);
    }
    drawerBody.append(cSec);

    // Recent activity + stats
    const hSec = document.createElement('section');
    hSec.className = 'd-sec';
    const hHead = document.createElement('div');
    hHead.className = 'd-sec-head';
    const hTitle = document.createElement('span');
    hTitle.className = 'd-sec-title';
    hTitle.textContent = tr('activityTitle');
    hHead.append(hTitle);
    const totalResumed = Number(ov.stats?.totalResumed || 0);
    if (totalResumed > 0) {
      const sp = document.createElement('span');
      sp.className = 'd-pill';
      sp.textContent = `${tr('statsResumed')}: ${totalResumed} · ${tr('statsSaved')}: ${formatDurationShort(ov.stats?.totalSavedWaitMs || 0, lang)}`;
      hHead.append(sp);
    }
    hSec.append(hHead);

    const hist = Array.isArray(ov.history) ? ov.history.slice(0, 6) : [];
    if (!hist.length) {
      const emp = document.createElement('div');
      emp.className = 'd-empty';
      emp.textContent = tr('noHistory');
      hSec.append(emp);
    } else {
      const list = document.createElement('div');
      list.className = 'd-list';
      for (const h of hist) {
        const row = document.createElement('div');
        row.className = 'd-row';
        const main = document.createElement('div');
        main.className = 'd-row-main';
        const tEl = document.createElement('div');
        tEl.className = 'd-row-title';
        tEl.textContent = h.title || h.conversationId.slice(0, 8);
        const sEl = document.createElement('div');
        sEl.className = 'd-row-sub';
        sEl.textContent = [h.quotaGroup, formatLocalResetClock(h.finishedAtMs, nowMs, lang)].filter(Boolean).join(' · ');
        main.append(tEl, sEl);
        const b = document.createElement('span');
        b.className = 'd-pill ' + (h.status === 'resumed' || h.status === 'completed' ? 'ok' : h.status === 'failed' ? 'danger' : '');
        b.textContent = h.status || '';
        row.append(main, b);
        list.append(row);
      }
      hSec.append(list);
    }
    drawerBody.append(hSec);
  }

  function renderDrawerSettings(ov) {
    const s = ov.settings || {};
    const updateSetting = patch => queueAction({ type: 'update_settings', settings: patch });

    const addRow = (container, label, control, isSub = false) => {
      const row = document.createElement('div');
      row.className = 'd-set-row' + (isSub ? ' d-set-sub' : '');
      const info = document.createElement('div');
      info.className = 'd-set-info';
      const name = document.createElement('div');
      name.className = 'd-set-name';
      name.textContent = label;
      info.append(name);
      row.append(info, control);
      container.append(row);
    };

    // General
    const gSec = document.createElement('section');
    gSec.className = 'd-sec';
    const gTitle = document.createElement('span');
    gTitle.className = 'd-sec-title';
    gTitle.textContent = tr('secGeneral');
    const gCard = document.createElement('div');
    gCard.className = 'd-surface';
    addRow(gCard, tr('autoArm'), makeSwitch(s.autoArmByDefault, v => updateSetting({ autoArmByDefault: v })));
    if (s.autoArmByDefault) {
      addRow(gCard, tr('autoArmScope'), makeSeg([['all', tr('scopeAll')], ['5h_only', tr('scope5h')]], s.autoArmScope || 'all', v => updateSetting({ autoArmScope: v })), true);
    }
    addRow(gCard, tr('verifyQuota'), makeSwitch(s.verifyQuotaBeforeResume, v => updateSetting({ verifyQuotaBeforeResume: v })));
    addRow(gCard, tr('buffer'), makeSeg([[0, '0s'], [15, '15s'], [30, '30s'], [60, '60s']], Number(s.resetBufferSec ?? 15), v => updateSetting({ resetBufferSec: v })));
    addRow(gCard, tr('defaultLoop'), makeSeg([['once', '1×'], ['until_done', '∞']], s.defaultLoopMode || 'once', v => updateSetting({ defaultLoopMode: v })));
    addRow(gCard, tr('inlineWidget'), makeSwitch(s.showInlineCheckbox !== false, v => updateSetting({ showInlineCheckbox: v })));
    addRow(gCard, tr('sidebarBtn'), makeSwitch(s.showSidebarButton !== false, v => updateSetting({ showSidebarButton: v })));
    addRow(gCard, tr('language'), makeSeg([['auto', 'Auto'], ['en', 'EN'], ['ru', 'RU']], s.language || 'auto', v => updateSetting({ language: v })));
    gSec.append(gTitle, gCard);
    drawerBody.append(gSec);

    // Queue & Guards
    const qSec = document.createElement('section');
    qSec.className = 'd-sec';
    const qTitle = document.createElement('span');
    qTitle.className = 'd-sec-title';
    qTitle.textContent = tr('secGuards');
    const qCard = document.createElement('div');
    qCard.className = 'd-surface';
    addRow(qCard, tr('queueMode'), makeSeg([['parallel', tr('parallel')], ['sequential', tr('sequential')]], s.queueMode || 'parallel', v => updateSetting({ queueMode: v })));
    addRow(qCard, tr('quietHours'), makeSwitch(s.quietHoursEnabled, v => updateSetting({ quietHoursEnabled: v })));
    if (s.quietHoursEnabled) {
      const qTimes = document.createElement('div');
      qTimes.className = 'd-actions';
      const stInp = document.createElement('input');
      stInp.type = 'time';
      stInp.className = 'd-input';
      stInp.value = s.quietHoursStart || '23:00';
      stInp.addEventListener('change', () => updateSetting({ quietHoursStart: stInp.value }));
      const enInp = document.createElement('input');
      enInp.type = 'time';
      enInp.className = 'd-input';
      enInp.value = s.quietHoursEnd || '08:00';
      enInp.addEventListener('change', () => updateSetting({ quietHoursEnd: enInp.value }));
      qTimes.append(stInp, document.createTextNode('–'), enInp);
      addRow(qCard, ' ', qTimes, true);
    }
    addRow(qCard, tr('gitGuard'), makeSwitch(s.gitGuardEnabled, v => updateSetting({ gitGuardEnabled: v })));
    addRow(qCard, tr('keepAwake'), makeSwitch(s.keepAwakeOn5h, v => updateSetting({ keepAwakeOn5h: v })));
    if (s.keepAwakeOn5h) {
      addRow(qCard, tr('acOnly'), makeSwitch(s.keepAwakeAcOnly, v => updateSetting({ keepAwakeAcOnly: v })), true);
    }
    addRow(qCard, tr('lowWarn'), makeSwitch(s.lowQuotaWarningEnabled, v => updateSetting({ lowQuotaWarningEnabled: v })));
    addRow(qCard, tr('checkpoint'), makeSwitch(s.gracefulCheckpointEnabled !== false, v => updateSetting({ gracefulCheckpointEnabled: v })));
    addRow(qCard, tr('desktopNotify'), makeSwitch(s.notifyOnResume, v => updateSetting({ notifyOnResume: v })));
    qSec.append(qTitle, qCard);
    drawerBody.append(qSec);

    // Default Resume Prompt
    const pSec = document.createElement('section');
    pSec.className = 'd-sec';
    const pHead = document.createElement('div');
    pHead.className = 'd-sec-head';
    const pTitle = document.createElement('span');
    pTitle.className = 'd-sec-title';
    pTitle.textContent = tr('secPrompt');
    pHead.append(pTitle, makeBtn(tr('testNotify'), 'ghost', () => queueAction({ type: 'test_notification' })));
    const pCard = document.createElement('div');
    pCard.className = 'd-surface';
    const area = document.createElement('textarea');
    area.className = 'd-textarea';
    area.value = drawerPromptDirty ? drawerPromptDraft : (s.resumePrompt || '');
    area.addEventListener('input', () => {
      drawerPromptDirty = true;
      drawerPromptDraft = area.value;
    });
    const pFoot = document.createElement('div');
    pFoot.className = 'd-actions';
    pFoot.style.justifyContent = 'flex-end';
    pFoot.append(makeBtn(tr('save'), 'primary', () => {
      const val = area.value.trim();
      if (!val) return;
      drawerPromptDirty = false;
      drawerPromptDraft = '';
      updateSetting({ resumePrompt: val });
    }));
    pCard.append(area, pFoot);
    pSec.append(pHead, pCard);
    drawerBody.append(pSec);
  }

  function tickDrawerCountdowns(nowMs = Date.now()) {
    if (!drawerOpen || !drawerBody) return;
    const lang = resolveLang();
    for (const el of drawerBody.querySelectorAll('[data-d-cd]')) {
      const target = Number(el.dataset.dCd);
      if (!Number.isFinite(target) || target <= 0) continue;
      const cd = formatCountdown(target, nowMs, lang) || '—';
      el.textContent = el.dataset.dMode === 'timer'
        ? `${cd} · ${formatLocalResetClock(target, nowMs, lang)}`
        : cd;
    }
  }

  return {
    isDrawerOpen: () => drawerOpen,
    applyGlobalState(state) {
      if (disposed || !state || typeof state !== 'object') return;
      globalState = state;
      reconcileLauncher();
      if (drawerOpen) renderDrawer(Date.now());
    },
    reconcile() {
      reconcileLauncher();
    },
    tick(nowMs = Date.now()) {
      tickDrawerCountdowns(nowMs);
    },
    dispose() {
      disposed = true;
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('keydown', onKeyDown);
      }
      removeLauncher();
      if (drawerHost) {
        try { drawerHost.remove(); } catch {}
      }
      drawerHost = null;
      drawerShadow = null;
      drawerPanel = null;
      drawerBackdrop = null;
      drawerBody = null;
    },
  };
}

export function buildLauncherAssetsScript() {
  return [
    `const LAUNCHER_BTN_CSS = ${JSON.stringify(LAUNCHER_BTN_CSS)};`,
    `const LAUNCHER_DRAWER_CSS = ${JSON.stringify(LAUNCHER_DRAWER_CSS)};`,
    createLauncherI18n.toString(),
  ].join('\n');
}

export const LAUNCHER_FNS = Object.freeze([
  findSidebarLauncherAnchor,
  findNativeAutoResumeTab,
  createSidebarLauncherController,
]);
