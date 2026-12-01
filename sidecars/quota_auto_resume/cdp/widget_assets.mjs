// Shadow DOM CSS, EN/RU localization strings, and card template for the inline chat widget.
// Serialized into the CDP browser runtime bundle by buildChatRuntimeBundle().

export const WIDGET_CSS = `
    :host {
      display: flex;
      justify-content: var(--qar-align, center);
      width: 100%;
      flex-shrink: 0;
      box-sizing: border-box;
      margin-top: 8px;
      font-family: var(--font-sans, "Google Sans Flex", "Google Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
      -webkit-font-smoothing: antialiased;
    }
    :host([data-mount-mode="composer"]) {
      margin: 0 0 8px 0;
    }
    :host([data-mount-mode="composer-below"]) {
      margin: 8px 0 0 0;
    }
    .qar-card {
      --qar-idle-bg: color-mix(in srgb, var(--qar-bg-base, var(--card, #18181b)) var(--qar-bg-opacity, 92%), transparent);
      --qar-armed-bg: color-mix(in srgb, var(--qar-accent, #38bdf8) var(--qar-armed-tint, 8%), var(--qar-idle-bg));
      --qar-idle-border: color-mix(in srgb, var(--border, rgba(142,142,147,0.36)) var(--qar-border-opacity, 85%), transparent);
      --qar-armed-border: color-mix(in srgb, color-mix(in srgb, var(--qar-accent, #38bdf8) 54%, var(--border, rgba(142,142,147,0.36))) var(--qar-border-opacity, 85%), transparent);
      width: 100%;
      max-width: var(--qar-max-width, 100%);
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: var(--qar-pad-y, 10px) var(--qar-pad-x, 12px);
      border-radius: var(--qar-radius, 10px);
      border: var(--qar-border-width, 1px) solid var(--qar-idle-border);
      background: var(--qar-idle-bg);
      color: var(--foreground, #e4e4e7);
      font-size: var(--qar-font-size, 12.5px);
      line-height: 1.4;
      transition: border-color 0.16s ease, background-color 0.16s ease, border-radius 0.16s ease, padding 0.16s ease, max-width 0.16s ease;
    }
    .qar-card[data-blur="true"] {
      -webkit-backdrop-filter: blur(var(--qar-blur, 0px));
      backdrop-filter: blur(var(--qar-blur, 0px));
    }
    .qar-card[data-armed="true"] {
      border-color: var(--qar-armed-border);
      background: var(--qar-armed-bg);
    }
    .qar-card[data-status="paused"] {
      border-color: color-mix(in srgb, #f59e0b 65%, var(--qar-idle-border));
      background: color-mix(in srgb, #f59e0b 11%, var(--qar-idle-bg));
    }
    .qar-card[data-status="resumed"] {
      border-color: color-mix(in srgb, #4ade80 48%, var(--qar-idle-border));
      background: color-mix(in srgb, #4ade80 9%, var(--qar-idle-bg));
    }
    .qar-top {
      display: flex;
      align-items: center;
      gap: 6px 10px;
      flex-wrap: wrap;
    }
    .qar-check-label {
      order: 1;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
      user-select: none;
      font-weight: 500;
      color: var(--foreground, inherit);
    }
    .qar-checkbox {
      appearance: none;
      -webkit-appearance: none;
      width: 16px;
      height: 16px;
      margin: 0;
      border-radius: 4px;
      border: 1.5px solid color-mix(in srgb, var(--muted-foreground, #a1a1aa) 70%, transparent);
      background: transparent;
      display: inline-grid;
      place-items: center;
      cursor: pointer;
      flex-shrink: 0;
      transition: background-color 0.14s ease, border-color 0.14s ease, transform 0.1s ease;
    }
    .qar-checkbox:hover {
      border-color: var(--qar-accent, #38bdf8);
    }
    .qar-checkbox:checked {
      background: linear-gradient(135deg, color-mix(in srgb, var(--qar-accent, #38bdf8) 80%, #09090b), var(--qar-accent, #38bdf8));
      border-color: transparent;
    }
    .qar-checkbox:checked::after {
      content: "";
      width: 9px;
      height: 5px;
      border-left: 2px solid var(--qar-check-ink, #ffffff);
      border-bottom: 2px solid var(--qar-check-ink, #ffffff);
      transform: rotate(-45deg) translate(1px, -1px);
    }
    .qar-checkbox:focus-visible {
      outline: 2px solid var(--qar-accent, #38bdf8);
      outline-offset: 2px;
    }
    .qar-right {
      order: 2;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-left: auto;
    }
    .qar-countdown {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-variant-numeric: tabular-nums;
      font-size: max(10.5px, calc(var(--qar-font-size, 12.5px) - 0.5px));
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--qar-accent, #38bdf8) 16%, transparent);
      color: var(--qar-accent, #38bdf8);
      white-space: nowrap;
    }
    .qar-countdown[data-paused="true"] {
      background: color-mix(in srgb, #f59e0b 18%, transparent);
      color: #fbbf24;
    }
    .qar-countdown[hidden] { display: none; }
    .qar-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--qar-accent, #38bdf8);
      animation: qar-pulse 1.8s ease-in-out infinite;
    }
    .qar-dot[hidden] { display: none; }
    @keyframes qar-pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.4; transform: scale(0.8); }
    }
    .qar-meta {
      order: 3;
      flex-basis: 100%;
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 5px 9px;
      padding-left: 24px;
      font-size: max(10px, calc(var(--qar-font-size, 12.5px) - 1px));
      color: var(--muted-foreground, #a1a1aa);
    }
    .qar-meta[hidden] { display: none; }
    .qar-card[data-layout="inline"] .qar-top {
      gap: 5px 8px;
    }
    .qar-card[data-layout="inline"] .qar-meta {
      order: 2;
      flex-basis: auto;
      padding-left: 0;
    }
    .qar-card[data-layout="inline"] .qar-right {
      order: 3;
    }
    .qar-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 1px 7px;
      border-radius: 6px;
      background: color-mix(in srgb, var(--secondary, rgba(142,142,147,0.16)) 85%, transparent);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .qar-chip[hidden] { display: none; }
    .qar-chip[data-exhausted="true"] {
      background: color-mix(in srgb, #ef4444 16%, transparent);
      color: #f87171;
      font-weight: 500;
    }
    .qar-chip[data-loop="true"] {
      background: color-mix(in srgb, var(--qar-accent, #38bdf8) 16%, transparent);
      color: var(--qar-accent, #38bdf8);
      font-weight: 600;
    }
    .qar-btn {
      border: 1px solid color-mix(in srgb, var(--border, rgba(142,142,147,0.32)) 80%, transparent);
      background: transparent;
      color: var(--muted-foreground, #a1a1aa);
      border-radius: 6px;
      padding: 2px 7px;
      font: inherit;
      font-size: max(10.5px, calc(var(--qar-font-size, 12.5px) - 1px));
      cursor: pointer;
      transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
      white-space: nowrap;
    }
    .qar-btn[hidden] { display: none; }
    .qar-btn:hover {
      background: color-mix(in srgb, var(--secondary, rgba(142,142,147,0.18)) 90%, transparent);
      color: var(--foreground, #fff);
    }
    .qar-btn.active {
      background: color-mix(in srgb, var(--qar-accent, #38bdf8) 18%, transparent);
      border-color: color-mix(in srgb, var(--qar-accent, #38bdf8) 65%, transparent);
      color: var(--foreground, #fff);
      font-weight: 600;
    }
    .qar-btn.warn {
      border-color: color-mix(in srgb, #f59e0b 60%, transparent);
      background: color-mix(in srgb, #f59e0b 16%, transparent);
      color: #fbbf24;
      font-weight: 600;
    }
    .qar-drawer {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 8px 0 2px 0;
      border-top: 1px solid color-mix(in srgb, var(--border, rgba(142,142,147,0.22)) 70%, transparent);
      font-size: 11.5px;
    }
    .qar-drawer[hidden] { display: none; }
    .qar-drawer-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .qar-dtabs {
      display: inline-flex;
      gap: 2px;
      padding: 2px;
      border-radius: 7px;
      background: color-mix(in srgb, var(--secondary, rgba(142,142,147,0.16)) 75%, transparent);
    }
    .qar-dtab {
      border: 0;
      background: transparent;
      color: var(--muted-foreground, #a1a1aa);
      border-radius: 5px;
      padding: 2px 9px;
      font: inherit;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      transition: background-color 0.12s ease, color 0.12s ease;
    }
    .qar-dtab:hover { color: var(--foreground, #fff); }
    .qar-dtab.active {
      background: color-mix(in srgb, var(--qar-accent, #38bdf8) 20%, var(--card, rgba(24,24,27,0.9)));
      color: var(--foreground, #fff);
      font-weight: 600;
    }
    .qar-pane[hidden] { display: none; }
    .qar-input-row {
      display: flex;
      gap: 6px;
      align-items: center;
      flex-wrap: wrap;
    }
    .qar-schedule-row {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
      margin-top: 6px;
    }
    .qar-schedule-label {
      font-size: 11px;
      color: var(--muted-foreground, #a1a1aa);
    }
    .qar-time-input {
      padding: 2px 6px;
      border-radius: 6px;
      border: 1px solid color-mix(in srgb, var(--border, rgba(142,142,147,0.35)) 90%, transparent);
      background: var(--background, rgba(0,0,0,0.25));
      color: var(--foreground, inherit);
      font: inherit;
      font-size: 11.5px;
      font-variant-numeric: tabular-nums;
    }
    .qar-preset-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-top: 6px;
    }
    .qar-input {
      flex: 1;
      min-width: 120px;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid color-mix(in srgb, var(--border, rgba(142,142,147,0.35)) 90%, transparent);
      background: var(--background, rgba(0,0,0,0.25));
      color: var(--foreground, inherit);
      font: inherit;
      font-size: 12px;
    }
    .qar-style-grid {
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .qar-srow {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
    }
    .qar-slabel {
      font-size: 11px;
      color: var(--muted-foreground, #a1a1aa);
      min-width: 56px;
      flex-shrink: 0;
    }
    .qar-pills {
      display: inline-flex;
      flex-wrap: wrap;
      gap: 4px;
      align-items: center;
    }
    .qar-pill {
      border: 1px solid color-mix(in srgb, var(--border, rgba(142,142,147,0.3)) 80%, transparent);
      background: transparent;
      color: var(--muted-foreground, #a1a1aa);
      border-radius: 6px;
      padding: 2px 7px;
      font: inherit;
      font-size: 11px;
      cursor: pointer;
      transition: all 0.12s ease;
    }
    .qar-pill:hover {
      color: var(--foreground, #fff);
      border-color: color-mix(in srgb, var(--qar-accent, #38bdf8) 55%, transparent);
    }
    .qar-pill.active {
      background: color-mix(in srgb, var(--qar-accent, #38bdf8) 18%, transparent);
      border-color: color-mix(in srgb, var(--qar-accent, #38bdf8) 65%, transparent);
      color: var(--foreground, #fff);
      font-weight: 600;
    }
    .qar-swatches {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
    }
    .qar-swatch {
      width: 17px;
      height: 17px;
      border-radius: 50%;
      border: 1.5px solid rgba(255,255,255,0.22);
      padding: 0;
      cursor: pointer;
      transition: transform 0.12s ease, box-shadow 0.12s ease;
    }
    .qar-swatch:hover { transform: scale(1.12); }
    .qar-swatch.active {
      box-shadow: 0 0 0 2px var(--card, #18181b), 0 0 0 3.5px var(--qar-accent, #38bdf8);
    }
    .qar-color-pick {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      border-radius: 50%;
      border: 1.5px dashed color-mix(in srgb, var(--muted-foreground, #a1a1aa) 70%, transparent);
      overflow: hidden;
      cursor: pointer;
      font-size: 10px;
      color: var(--foreground, #fff);
    }
    .qar-color-pick.active {
      border-style: solid;
      border-color: var(--qar-accent, #38bdf8);
    }
    .qar-color-pick input[type="color"] {
      position: absolute;
      inset: -4px;
      width: 28px;
      height: 28px;
      opacity: 0;
      cursor: pointer;
    }
    .qar-sliders {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 6px 12px;
    }
    .qar-slider-item {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .qar-slider-name {
      font-size: 11px;
      color: var(--muted-foreground, #a1a1aa);
      min-width: 44px;
    }
    .qar-range {
      flex: 1;
      min-width: 56px;
      height: 4px;
      accent-color: var(--qar-accent, #38bdf8);
      cursor: pointer;
      margin: 0;
    }
    .qar-slider-val {
      font-size: 10.5px;
      font-variant-numeric: tabular-nums;
      color: var(--foreground, #e4e4e7);
      min-width: 30px;
      text-align: right;
    }
    .qar-resumed-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: var(--qar-font-size, 12px);
      color: #4ade80;
    }
    [hidden] { display: none !important; }
`;

export function createWidgetI18n() {
  return {
    en: {
      defaultLabel: 'Auto resume task after quota refresh',
      options: 'Options',
      tabResume: 'Resume',
      tabStyle: 'Customize',
      reset: 'Reset',
      promptPlaceholder: 'Resume prompt (supports {lastTask}, {handoff})...',
      save: 'Save',
      resumeNow: 'Resume now',
      unpause: 'Continue',
      loopOnce: '1× Once',
      loopUntilDone: '∞ Loop',
      scheduleLabel: 'Schedule:',
      scheduleAt: 'Run at',
      snooze15m: '+15m',
      snooze1h: '+1h',
      clearSchedule: 'Clear timer',
      resuming: 'Resuming…',
      verifying: 'Verifying…',
      pausedBadge: 'Paused',
      resumingLine: 'Resuming task now…',
      verifyingLine: 'Reset reached — verifying quota refresh…',
      wakeGraceLine: 'System woke from sleep — waiting for network to settle…',
      quietLine: end => `Quiet hours active — resumes after ${end || 'window'}`,
      queueBusyLine: 'Queued — waiting for previous chat to finish',
      queueStaggerLine: 'Queued — waiting stagger delay',
      weeklyBlockedLine: 'Weekly quota exhausted; waiting for weekly reset',
      scheduledLine: clock => `Scheduled for ${clock || 'timer'}`,
      snoozedLine: clock => `Snoozed until ${clock || 'later'}`,
      userPausedLine: 'Paused by user',
      gitBranchLine: (o, n) => `Paused: git branch changed (${o} → ${n})`,
      gitCommitsLine: (o, n) => `Paused: new git commits (${o} → ${n})`,
      standbyLine: grp => `Armed — will resume only if quota runs out${grp ? ` (${grp})` : ''}`,
      waitingTarget: (win, grp, clock) => `Waiting for ${win} reset${grp ? ` (${grp})` : ''} · ~${clock}`,
      waitingGeneric: grp => `Armed — waiting for quota refresh${grp ? ` (${grp})` : ''}`,
      idleTarget: (win, cd, clock, grp) => `${win} quota resets in ${cd} (~${clock})${grp ? ` · ${grp}` : ''}`,
      idleGeneric: grp => `Will track 5h & weekly quota refresh${grp ? ` (${grp})` : ''}`,
      resumedAt: clock => `✓ Auto-resumed after quota refresh at ${clock}`,
      completedTask: n => `✓ Task completed${n ? ` in ${n} ${n === 1 ? 'cycle' : 'cycles'}` : ''}`,
      dismiss: 'Dismiss',
      win5h: '5h',
      winWeekly: 'Weekly',
      winBoth: '5h + Weekly',
      winRate: 'Rate limit',
      winScheduled: 'Scheduled',
      chip5h: '5h',
      chipWeekly: 'Weekly',
      preset: 'Preset',
      layout: 'Layout',
      twoRows: '2-row',
      oneRow: '1-row',
      compact: 'Compact',
      normal: 'Normal',
      cozy: 'Cozy',
      accent: 'Accent',
      bg: 'Bg',
      bgAuto: 'Auto',
      opacity: 'Opacity',
      border: 'Border',
      radius: 'Radius',
      font: 'Font',
      width: 'Width',
      blur: 'Blur',
      elements: 'Elements',
      elTimer: 'Timer',
      elDot: 'Dot',
      elStatus: 'Status',
      el5h: '5h',
      elWeekly: 'Weekly',
      display: 'Display',
      showOnLimit: 'On limit',
      showAlways: 'Always',
      posAuto: 'Auto',
      posAbove: 'Above',
      posBelow: 'Below',
      langAuto: 'Auto',
    },
    ru: {
      defaultLabel: 'Авто-возобновление после сброса квоты',
      options: 'Настройки',
      tabResume: 'Запуск',
      tabStyle: 'Вид окна',
      reset: 'Сброс',
      promptPlaceholder: 'Промпт продолжения ({lastTask}, {handoff})...',
      save: 'Сохранить',
      resumeNow: 'Запустить',
      unpause: 'Продолжить',
      loopOnce: '1× Раз',
      loopUntilDone: '∞ Цикл',
      scheduleLabel: 'Запуск:',
      scheduleAt: 'В время',
      snooze15m: '+15м',
      snooze1h: '+1ч',
      clearSchedule: 'Сбросить',
      resuming: 'Запуск…',
      verifying: 'Проверка…',
      pausedBadge: 'Пауза',
      resumingLine: 'Возобновляю задачу…',
      verifyingLine: 'Сброс достигнут — проверяю обновление квоты…',
      wakeGraceLine: 'Выход из сна — ждём восстановления сети…',
      quietLine: end => `Окно тишины — запуск после ${end || 'окончания'}`,
      queueBusyLine: 'В очереди — ждёт завершения предыдущего чата',
      queueStaggerLine: 'В очереди — пауза между запусками',
      weeklyBlockedLine: 'Недельная квота исчерпана; ожидание недельного сброса',
      scheduledLine: clock => `Запуск запланирован на ${clock || 'таймер'}`,
      snoozedLine: clock => `Отложено до ${clock || 'позже'}`,
      userPausedLine: 'На паузе',
      gitBranchLine: (o, n) => `Пауза: сменилась git-ветка (${o} → ${n})`,
      gitCommitsLine: (o, n) => `Пауза: появились новые коммиты (${o} → ${n})`,
      standbyLine: grp => `Включено — сработает только при лимите${grp ? ` (${grp})` : ''}`,
      waitingTarget: (win, grp, clock) => `Ожидание сброса (${win})${grp ? ` · ${grp}` : ''} · ~${clock}`,
      waitingGeneric: grp => `Включено — ожидание обновления квоты${grp ? ` (${grp})` : ''}`,
      idleTarget: (win, cd, clock, grp) => `Сброс квоты (${win}) через ${cd} (~${clock})${grp ? ` · ${grp}` : ''}`,
      idleGeneric: grp => `Отслеживание 5ч и недельной квоты${grp ? ` (${grp})` : ''}`,
      resumedAt: clock => `✓ Возобновлено после сброса квоты в ${clock}`,
      completedTask: n => `✓ Задача готова${n ? ` (${n} цикл.)` : ''}`,
      dismiss: 'Скрыть',
      win5h: '5ч',
      winWeekly: 'нед.',
      winBoth: '5ч + нед.',
      winRate: 'лимит',
      winScheduled: 'расписание',
      chip5h: '5ч',
      chipWeekly: 'Нед',
      preset: 'Стиль',
      layout: 'Вид',
      twoRows: '2 строки',
      oneRow: '1 строка',
      compact: 'Компакт',
      normal: 'Обычный',
      cozy: 'Крупный',
      accent: 'Акцент',
      bg: 'Фон',
      bgAuto: 'Авто',
      opacity: 'Фон %',
      border: 'Рамка',
      radius: 'Углы',
      font: 'Шрифт',
      width: 'Ширина',
      blur: 'Блюр',
      elements: 'Элементы',
      elTimer: 'Таймер',
      elDot: 'Точка',
      elStatus: 'Статус',
      el5h: '5ч',
      elWeekly: 'Нед',
      display: 'Показ',
      showOnLimit: 'При лимите',
      showAlways: 'Всегда',
      posAuto: 'Авто',
      posAbove: 'Над полем',
      posBelow: 'Под полем',
      langAuto: 'Авто',
    },
  };
}

export function buildWidgetCardTemplate(swatchHtml) {
  return `
        <div class="qar-top">
          <label class="qar-check-label">
            <input type="checkbox" class="qar-checkbox" data-qar="checkbox" />
            <span data-qar="label-text"></span>
          </label>
          <div class="qar-meta" data-qar="meta">
            <span data-qar="status-line"></span>
            <span class="qar-chip" data-qar="chip-loop" data-loop="true" hidden></span>
            <span class="qar-chip" data-qar="chip-5h" hidden></span>
            <span class="qar-chip" data-qar="chip-weekly" hidden></span>
          </div>
          <div class="qar-right">
            <span class="qar-countdown" data-qar="countdown" hidden><span class="qar-dot" data-qar="countdown-dot"></span><span data-qar="countdown-text"></span></span>
            <button type="button" class="qar-btn warn" data-qar="unpause-btn" hidden></button>
            <button type="button" class="qar-btn" data-qar="toggle-drawer"></button>
          </div>
        </div>
        <div class="qar-drawer" data-qar="drawer" hidden>
          <div class="qar-drawer-bar">
            <div class="qar-dtabs">
              <button type="button" class="qar-dtab" data-qar-dtab="resume"></button>
              <button type="button" class="qar-dtab" data-qar-dtab="style"></button>
            </div>
            <button type="button" class="qar-btn" data-qar="reset-style" hidden></button>
          </div>
          <div class="qar-pane" data-qar-pane="resume">
            <div class="qar-input-row">
              <input type="text" class="qar-input" data-qar="prompt-input" />
              <button type="button" class="qar-btn" data-qar="toggle-loop"></button>
              <button type="button" class="qar-btn" data-qar="save-prompt"></button>
              <button type="button" class="qar-btn" data-qar="resume-now"></button>
            </div>
            <div class="qar-schedule-row">
              <span class="qar-schedule-label" data-qar="schedule-label"></span>
              <input type="time" class="qar-time-input" data-qar="schedule-time" />
              <button type="button" class="qar-btn" data-qar="schedule-at"></button>
              <button type="button" class="qar-btn" data-qar="snooze-15m"></button>
              <button type="button" class="qar-btn" data-qar="snooze-1h"></button>
              <button type="button" class="qar-btn" data-qar="clear-schedule" hidden></button>
            </div>
            <div class="qar-preset-bar" data-qar="prompt-presets"></div>
          </div>
          <div class="qar-pane qar-style-grid" data-qar-pane="style" hidden>
            <div class="qar-srow">
              <span class="qar-slabel" data-qar-lbl="preset"></span>
              <div class="qar-pills">
                <button type="button" class="qar-pill" data-qar-preset="default">Default</button>
                <button type="button" class="qar-pill" data-qar-preset="oled">OLED</button>
                <button type="button" class="qar-pill" data-qar-preset="minimal">Minimal</button>
                <button type="button" class="qar-pill" data-qar-preset="glass">Glass</button>
              </div>
            </div>
            <div class="qar-srow">
              <span class="qar-slabel" data-qar-lbl="layout"></span>
              <div class="qar-pills">
                <button type="button" class="qar-pill" data-qar-layout="standard"></button>
                <button type="button" class="qar-pill" data-qar-layout="inline"></button>
                <button type="button" class="qar-pill" data-qar-density="compact"></button>
                <button type="button" class="qar-pill" data-qar-density="normal"></button>
                <button type="button" class="qar-pill" data-qar-density="cozy"></button>
              </div>
            </div>
            <div class="qar-srow">
              <span class="qar-slabel" data-qar-lbl="accent"></span>
              <div class="qar-swatches">
                ${swatchHtml}
                <label class="qar-color-pick" data-qar="accent-pick-wrap" title="Custom color">
                  <span>+</span>
                  <input type="color" data-qar="accent-picker" />
                </label>
              </div>
              <span class="qar-slabel" data-qar-lbl="bg" style="min-width:auto;margin-left:6px"></span>
              <div class="qar-pills">
                <button type="button" class="qar-pill" data-qar-bg=""></button>
                <button type="button" class="qar-pill" data-qar-bg="#050507">OLED</button>
                <label class="qar-color-pick" data-qar="bg-pick-wrap" title="Custom background">
                  <span>+</span>
                  <input type="color" data-qar="bg-picker" />
                </label>
              </div>
            </div>
            <div class="qar-sliders">
              <label class="qar-slider-item">
                <span class="qar-slider-name" data-qar-lbl="opacity"></span>
                <input type="range" class="qar-range" min="0" max="100" step="2" data-qar-range="bgOpacity" />
                <span class="qar-slider-val" data-qar-val="bgOpacity"></span>
              </label>
              <label class="qar-slider-item">
                <span class="qar-slider-name" data-qar-lbl="border"></span>
                <input type="range" class="qar-range" min="0" max="100" step="5" data-qar-range="borderOpacity" />
                <span class="qar-slider-val" data-qar-val="borderOpacity"></span>
              </label>
              <label class="qar-slider-item">
                <span class="qar-slider-name" data-qar-lbl="radius"></span>
                <input type="range" class="qar-range" min="0" max="24" step="1" data-qar-range="borderRadius" />
                <span class="qar-slider-val" data-qar-val="borderRadius"></span>
              </label>
              <label class="qar-slider-item">
                <span class="qar-slider-name" data-qar-lbl="font"></span>
                <input type="range" class="qar-range" min="10" max="16" step="0.5" data-qar-range="fontSize" />
                <span class="qar-slider-val" data-qar-val="fontSize"></span>
              </label>
              <label class="qar-slider-item">
                <span class="qar-slider-name" data-qar-lbl="width"></span>
                <input type="range" class="qar-range" min="40" max="100" step="2" data-qar-range="maxWidthPct" />
                <span class="qar-slider-val" data-qar-val="maxWidthPct"></span>
              </label>
              <label class="qar-slider-item">
                <span class="qar-slider-name" data-qar-lbl="blur"></span>
                <input type="range" class="qar-range" min="0" max="24" step="1" data-qar-range="blurPx" />
                <span class="qar-slider-val" data-qar-val="blurPx"></span>
              </label>
            </div>
            <div class="qar-srow">
              <span class="qar-slabel" data-qar-lbl="elements"></span>
              <div class="qar-pills">
                <button type="button" class="qar-pill" data-qar-toggle="showCountdown"></button>
                <button type="button" class="qar-pill" data-qar-toggle="showPulseDot"></button>
                <button type="button" class="qar-pill" data-qar-toggle="showStatusLine"></button>
                <button type="button" class="qar-pill" data-qar-toggle="showChip5h"></button>
                <button type="button" class="qar-pill" data-qar-toggle="showChipWeekly"></button>
              </div>
            </div>
            <div class="qar-srow">
              <span class="qar-slabel" data-qar-lbl="display"></span>
              <div class="qar-pills">
                <button type="button" class="qar-pill" data-qar-vis="contextual"></button>
                <button type="button" class="qar-pill" data-qar-vis="always"></button>
                <button type="button" class="qar-pill" data-qar-place="auto"></button>
                <button type="button" class="qar-pill" data-qar-place="composer"></button>
                <button type="button" class="qar-pill" data-qar-place="composer-below"></button>
                <button type="button" class="qar-pill" data-qar-lang="en">EN</button>
                <button type="button" class="qar-pill" data-qar-lang="ru">RU</button>
                <button type="button" class="qar-pill" data-qar-lang="follow"></button>
              </div>
            </div>
          </div>
        </div>
      `;
}

export function buildWidgetAssetsScript() {
  return [
    `const WIDGET_CSS = ${JSON.stringify(WIDGET_CSS)};`,
    createWidgetI18n.toString(),
    buildWidgetCardTemplate.toString(),
  ].join('\n');
}
