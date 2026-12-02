// Self-contained zero-dependency MCP App HTML view for Antigravity (SEP-1865).
// Served at `ui://quota-auto-resume/dashboard.html` with MIME `text/html;profile=mcp-app`.
// Renders live 5-hour/weekly quota timers, 24h SVG sparklines, armed queue controls
// (Arm / Disarm / Snooze +15m/+1h / Pause / Unpause / Resume Now / Bulk Pause),
// and background quota-limited chat discovery directly inside Antigravity chat,
// aux_pane, and global sidebar — with zero CDP flags and zero external assets.

import { MCP_APP_SETTINGS_CSS, MCP_APP_SETTINGS_I18N, MCP_APP_SETTINGS_SCRIPT } from './mcp_app_settings.mjs';
import { DEFAULT_WIDGET_SETTINGS, WIDGET_DENSITY_VALUES, WIDGET_PRESETS } from './settings.mjs';
import { PLUGIN_VERSION } from './version.mjs';
import { buildWidgetSharedScript } from './widget_shared.mjs';

export const MCP_APP_URI = 'ui://quota-auto-resume/dashboard.html';
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';

const LOGO_SVG = `<svg width="18" height="18" viewBox="0 0 128 128" fill="none" aria-hidden="true">
  <defs>
    <linearGradient id="qarMcpLogo" x1="16" y1="14" x2="112" y2="114" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#3B82F6"/>
      <stop offset="52%" stop-color="#06B6D4"/>
      <stop offset="100%" stop-color="#10B981"/>
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="112" height="112" rx="30" fill="url(#qarMcpLogo)"/>
  <path d="M91 60A28 28 0 1 0 85.5 81" stroke="#FFFFFF" stroke-width="9.5" stroke-linecap="round"/>
  <path d="M92.5 42V61.5H73" stroke="#FFFFFF" stroke-width="9.5" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M56 50.5C56 48.8 57.9 47.8 59.3 48.8L77 61.2C78.2 62 78.2 64 77 64.8L59.3 77.2C57.9 78.2 56 77.2 56 75.5V50.5Z" fill="#FFFFFF"/>
</svg>`;

const MCP_APP_CSS = `
  :root {
    color-scheme: light dark;
    --bg: var(--color-background-primary, #141417);
    --surface: var(--color-background-secondary, #1c1c21);
    --surface-2: var(--color-background-tertiary, rgba(255, 255, 255, 0.05));
    --fg: var(--color-text-primary, #f4f4f5);
    --fg-2: var(--color-text-secondary, #b4b4bd);
    --fg-muted: var(--color-text-tertiary, #8e8e98);
    --border: var(--color-border-primary, rgba(255, 255, 255, 0.12));
    --border-2: var(--color-border-secondary, rgba(255, 255, 255, 0.18));
    --accent: #06b6d4;
    --accent-2: #3b82f6;
    --ok: var(--color-text-success, #22c55e);
    --warn: var(--color-text-warning, #f59e0b);
    --danger: var(--color-text-danger, #ef4444);
    --font: var(--font-sans, "Google Sans Flex", "Google Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  :root[data-theme="light"] {
    --bg: var(--color-background-primary, #ffffff);
    --surface: var(--color-background-secondary, #f7f7f9);
    --surface-2: var(--color-background-tertiary, rgba(15, 23, 42, 0.045));
    --fg: var(--color-text-primary, #18181b);
    --fg-2: var(--color-text-secondary, #52525b);
    --fg-muted: var(--color-text-tertiary, #71717a);
    --border: var(--color-border-primary, rgba(15, 23, 42, 0.11));
    --border-2: var(--color-border-secondary, rgba(15, 23, 42, 0.18));
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--font);
    font-size: 12.5px;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
  }
  .app-shell {
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 13px;
    max-width: 820px;
    margin: 0 auto;
  }
  .app-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--border);
    flex-wrap: wrap;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-weight: 600;
    font-size: 13.5px;
    letter-spacing: -0.01em;
  }
  .header-right {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 10.5px;
    font-weight: 600;
    padding: 2px 7px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--surface-2);
    color: var(--fg-2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .pill.accent {
    background: color-mix(in srgb, var(--accent) 15%, transparent);
    border-color: color-mix(in srgb, var(--accent) 36%, transparent);
    color: var(--accent);
  }
  .pill.ok {
    background: color-mix(in srgb, var(--ok) 14%, transparent);
    border-color: color-mix(in srgb, var(--ok) 32%, transparent);
    color: var(--ok);
  }
  .pill.warn {
    background: color-mix(in srgb, var(--warn) 15%, transparent);
    border-color: color-mix(in srgb, var(--warn) 38%, transparent);
    color: var(--warn);
  }
  .pill.danger {
    background: color-mix(in srgb, var(--danger) 14%, transparent);
    border-color: color-mix(in srgb, var(--danger) 34%, transparent);
    color: var(--danger);
  }
  .card {
    background: transparent;
    border: 0;
    border-radius: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .card-title {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.025em;
    color: var(--fg-muted);
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .card-actions {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
  }
  .btn {
    border: 1px solid var(--border-2);
    background: var(--surface-2);
    color: var(--fg);
    border-radius: 7px;
    padding: 4px 9px;
    font: inherit;
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    transition: opacity 0.12s ease, filter 0.12s ease, border-color 0.12s ease;
    white-space: nowrap;
  }
  .btn:hover:not(:disabled) {
    border-color: color-mix(in srgb, var(--accent) 55%, var(--border-2));
  }
  .btn:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .btn.xs {
    padding: 2px 7px;
    font-size: 11px;
    border-radius: 6px;
  }
  .btn.primary {
    background: linear-gradient(135deg, var(--accent-2), var(--accent));
    border-color: transparent;
    color: #ffffff;
    font-weight: 600;
  }
  .btn.primary:hover:not(:disabled) { filter: brightness(1.07); }
  .btn.warn {
    color: var(--warn);
    border-color: color-mix(in srgb, var(--warn) 42%, transparent);
    background: color-mix(in srgb, var(--warn) 11%, transparent);
    font-weight: 600;
  }
  .btn.danger {
    color: var(--danger);
    border-color: color-mix(in srgb, var(--danger) 36%, transparent);
    background: color-mix(in srgb, var(--danger) 9%, transparent);
  }
  .hero {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 11px 12px;
    border-radius: 11px;
    border: 1px solid var(--border-2);
    background: var(--surface);
  }
  .hero[data-armed="true"] {
    border-color: color-mix(in srgb, var(--accent) 48%, var(--border));
    background: color-mix(in srgb, var(--accent) 6%, var(--surface));
  }
  .hero[data-paused="true"] {
    border-color: color-mix(in srgb, var(--warn) 55%, var(--border));
    background: color-mix(in srgb, var(--warn) 7%, var(--surface));
  }
  .hero-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .hero-title {
    font-weight: 600;
    font-size: 13px;
  }
  .hero-sub {
    font-size: 11.5px;
    color: var(--fg-2);
  }
  .btn-row {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
  }
  .quota-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 9px;
  }
  .quota-tile {
    padding: 11px 12px;
    border-radius: 11px;
    border: 1px solid var(--border);
    background: var(--surface);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .quota-tile-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-weight: 600;
    font-size: 12.5px;
  }
  .bucket {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .bucket-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px;
    font-size: 11.5px;
  }
  .bucket-lbl { color: var(--fg-2); font-weight: 500; }
  .bucket-vals {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    font-variant-numeric: tabular-nums;
  }
  .bucket-pct { font-weight: 600; }
  .bucket-timer { font-size: 11px; color: var(--fg-muted); }
  .bar-track {
    height: 4.5px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--fg) 9%, transparent);
    overflow: hidden;
  }
  .bar-fill {
    height: 100%;
    border-radius: 999px;
    transition: width 0.25s ease;
  }
  .burn-line {
    font-size: 10.5px;
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
  }
  .burn-line.warn { color: var(--warn); font-weight: 500; }
  .burn-line.danger { color: var(--danger); font-weight: 600; }
  .spark-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 1px;
  }
  .spark-svg {
    width: 104px;
    height: 20px;
    flex-shrink: 0;
  }
  .spark-meta {
    font-size: 10.5px;
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .item-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 11px;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: var(--surface);
    flex-wrap: wrap;
  }
  .item-row.is-paused {
    border-color: color-mix(in srgb, var(--warn) 48%, var(--border));
    background: color-mix(in srgb, var(--warn) 6%, var(--surface));
  }
  .item-row.is-limited {
    border-color: color-mix(in srgb, var(--danger) 42%, var(--border));
    background: color-mix(in srgb, var(--danger) 5%, var(--surface));
  }
  .item-main {
    flex: 1;
    min-width: 140px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .item-title {
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .item-sub {
    font-size: 11px;
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
  }
  .item-right {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
  }
  .empty {
    font-size: 12px;
    color: var(--fg-muted);
    padding: 4px 2px;
  }
  .toast {
    font-size: 11.5px;
    padding: 6px 10px;
    border-radius: 8px;
    border: 1px solid color-mix(in srgb, var(--accent) 42%, var(--border));
    background: color-mix(in srgb, var(--accent) 12%, var(--surface));
    color: var(--fg);
  }
  .toast.err {
    border-color: color-mix(in srgb, var(--danger) 45%, var(--border));
    background: color-mix(in srgb, var(--danger) 12%, var(--surface));
    color: var(--danger);
  }
  .mono { font-family: var(--mono); }
  [hidden] { display: none !important; }
`;

const MCP_APP_I18N = {
  en: {
    title: 'Auto-Resume',
    refresh: 'Refresh',
    loading: 'Loading quota & queue…',
    offline: 'Sidecar offline',
    awake: 'Awake',
    battery: 'On battery',
    quiet: 'Quiet',
    currentChat: 'Active conversation',
    quotaTitle: 'Quota timers (5h & Weekly)',
    queueTitle: 'Armed queue',
    discoverTitle: 'Recent & quota-limited chats',
    findChats: 'Scan chats',
    armAllLimited: 'Queue all quota-limited',
    noQuota: 'No subscription quota groups reported yet.',
    noQueue: 'No conversations queued for auto-resume.',
    noChats: 'Click "Scan chats" to inspect recent background conversations.',
    noChatsFound: 'No recent background conversations found.',
    noChatsReadOnly: 'Call list_conversations to inspect recent background conversations.',
    arm: 'Arm',
    disarm: 'Disarm',
    queueAdd: '+ Queue',
    queued: 'Queued',
    quotaLimit: 'Quota limit',
    snooze15: '+15m',
    snooze1h: '+1h',
    pause: 'Pause',
    unpause: 'Continue',
    pauseAll: 'Pause all',
    resumeAll: 'Resume all',
    resumeNow: 'Resume now',
    cancel: 'Cancel',
    standby: 'Standby',
    paused: 'Paused',
    available: 'Available',
    low: 'Low',
    exhausted: 'Exhausted',
    fiveHours: '5 Hours',
    weekly: 'Weekly',
    scheduled: 'Scheduled',
    burnPrefix: 'Pace: ~',
    burnSuffix: 'left',
    burnSafe: 'Pace:',
    spark24h: '24h',
    sparkReset1: '1 reset',
    sparkResets: 'resets',
    statsResumed: 'Resumed',
    statsSaved: 'Saved wait',
    waitingFor: 'Waiting for reset',
    readyToArm: 'Ready to arm for auto-resume',
    standbyLine: 'Armed — will resume only if quota runs out',
    readOnlyNote: 'Read-only preview (server tools unavailable on this surface).',
    actionOk: 'Updated',
    actionErr: 'Action failed',
    cancelled: 'Tool call cancelled.',
    ...MCP_APP_SETTINGS_I18N.en,
  },
  ru: {
    title: 'Auto-Resume',
    refresh: 'Обновить',
    loading: 'Загрузка квот и очереди…',
    offline: 'Сайдкар не запущен',
    awake: 'Не спать',
    battery: 'От батареи',
    quiet: 'Тишина',
    currentChat: 'Активный диалог',
    quotaTitle: 'Таймеры квоты (5ч и неделя)',
    queueTitle: 'Очередь авто-возобновления',
    discoverTitle: 'Недавние и чаты с лимитом',
    findChats: 'Найти чаты',
    armAllLimited: 'Поставить все с лимитом',
    noQuota: 'Данные подписочных квот пока не получены.',
    noQueue: 'В очереди пока нет диалогов.',
    noChats: 'Нажмите «Найти чаты» для поиска недавних фоновых диалогов.',
    noChatsFound: 'Недавние фоновые диалоги не найдены.',
    noChatsReadOnly: 'Вызовите list_conversations для поиска недавних фоновых диалогов.',
    arm: 'В очередь',
    disarm: 'Снять',
    queueAdd: '+ В очередь',
    queued: 'В очереди',
    quotaLimit: 'Лимит квоты',
    snooze15: '+15м',
    snooze1h: '+1ч',
    pause: 'Пауза',
    unpause: 'Продолжить',
    pauseAll: 'Пауза всех',
    resumeAll: 'Снять паузу',
    resumeNow: 'Запустить сейчас',
    cancel: 'Отменить',
    standby: 'Ожидание',
    paused: 'Пауза',
    available: 'Доступна',
    low: 'Мало',
    exhausted: 'Исчерпана',
    fiveHours: '5 часов',
    weekly: 'Неделя',
    scheduled: 'Расписание',
    burnPrefix: 'Темп: ~',
    burnSuffix: '',
    burnSafe: 'Темп:',
    spark24h: '24ч',
    sparkReset1: '1 сброс',
    sparkResets: 'сброс.',
    statsResumed: 'Возобновлено',
    statsSaved: 'Сэкономлено',
    waitingFor: 'Ожидание сброса',
    readyToArm: 'Готов к постановке в очередь',
    standbyLine: 'Включено — сработает при лимите квоты',
    readOnlyNote: 'Режим просмотра (вызов инструментов недоступен в этом представлении).',
    actionOk: 'Обновлено',
    actionErr: 'Ошибка действия',
    cancelled: 'Вызов отменён.',
    ...MCP_APP_SETTINGS_I18N.ru,
  },
};

const MCP_APP_SCRIPT_BODY = `
  const PROTOCOL_VERSION = '2026-01-26';
  const MAX_IN_FLIGHT = 4;

  const state = {
    connected: false,
    hostCapabilities: null,
    hostContext: {},
    toolInput: null,
    data: null,
    conversationsData: null,
    activeConvId: '',
    toast: null,
    loading: true,
    busyCount: 0,
    autoScannedChats: false,
    activeTab: 'monitor',
    settingsSubTab: 'general',
    widgetSubTab: 'style',
    settings: null,
    historyData: null,
    loadingSettings: false,
    loadingHistory: false,
    previewArmed: true,
    previewBackdrop: 'theme',
    widgetDraft: null,
    widgetJsonOpen: false,
    widgetJsonDraft: '',
    promptDraft: '',
    promptDirty: false,
    customPresetLabelDraft: '',
    customLabelDraft: '',
    customLabelDirty: false,
    webhookTypeDraft: 'auto',
    webhookUrlDraft: '',
    webhookChatDraft: '',
    webhookDirty: false,
  };

  let nextRpcId = 1;
  const pendingRpc = new Map();
  let inFlightToolCalls = 0;
  const toolCallQueue = [];
  let toastTimer = null;
  let countdownTimer = null;
  let resizeObserver = null;
  let lastReportedHeight = 0;

  function isBusy() {
    return state.busyCount > 0;
  }

  function formatPastTime(ms, nowMs, lang) {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const ageMs = nowMs - ms;
    if (ageMs >= 0 && ageMs <= 6 * 24 * 3600_000) {
      return formatLocalResetClock(ms, nowMs, lang);
    }
    try {
      return new Date(ms).toLocaleDateString(lang === 'ru' ? 'ru-RU' : undefined, { month: 'short', day: 'numeric' });
    } catch {
      return formatLocalResetClock(ms, nowMs, lang);
    }
  }

  function resolveLang() {
    const pref = state.data?.settings?.language || state.settings?.language || state.data?.language || 'auto';
    if (pref === 'ru' || pref === 'en') return pref;
    const loc = String(state.hostContext?.locale || (typeof navigator !== 'undefined' ? navigator.language : '') || '').toLowerCase();
    return loc.startsWith('ru') ? 'ru' : 'en';
  }

  function tr(key) {
    const lang = resolveLang();
    const table = APP_I18N[lang] || APP_I18N.en;
    return table[key] !== undefined ? table[key] : (APP_I18N.en[key] || key);
  }

  function canCallServerTools() {
    if (!state.connected) return false;
    if (!state.hostCapabilities) return true;
    return Boolean(state.hostCapabilities.serverTools);
  }

  function postToHost(msg) {
    if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
      window.parent.postMessage(msg, '*');
    }
  }

  function applyHostContext(ctx) {
    if (!ctx || typeof ctx !== 'object') return;
    state.hostContext = Object.assign({}, state.hostContext, ctx);
    const root = document.documentElement;
    if (ctx.theme === 'light' || ctx.theme === 'dark') {
      root.dataset.theme = ctx.theme;
      root.style.colorScheme = ctx.theme;
    }
    const vars = ctx.styles && ctx.styles.variables;
    if (vars && typeof vars === 'object') {
      for (const [k, v] of Object.entries(vars)) {
        if (typeof k === 'string' && k.startsWith('--') && typeof v === 'string') {
          root.style.setProperty(k, v);
        }
      }
    }
    render();
  }

  function sendRequest(method, params) {
    return new Promise((resolve, reject) => {
      const id = nextRpcId++;
      const timer = setTimeout(() => {
        if (pendingRpc.has(id)) {
          pendingRpc.delete(id);
          reject(new Error('Request timeout: ' + method));
        }
      }, 15000);
      pendingRpc.set(id, {
        resolve: val => { clearTimeout(timer); resolve(val); },
        reject: err => { clearTimeout(timer); reject(err); },
      });
      postToHost({ jsonrpc: '2.0', id, method, params: params || {} });
    });
  }

  function drainToolQueue() {
    while (inFlightToolCalls < MAX_IN_FLIGHT && toolCallQueue.length > 0) {
      const item = toolCallQueue.shift();
      inFlightToolCalls++;
      sendRequest('tools/call', { name: item.name, arguments: item.args || {} })
        .then(res => item.resolve(res))
        .catch(err => item.reject(err))
        .finally(() => {
          inFlightToolCalls--;
          drainToolQueue();
        });
    }
  }

  function callServerTool(name, args) {
    if (!canCallServerTools()) {
      return Promise.reject(new Error(tr('readOnlyNote')));
    }
    return new Promise((resolve, reject) => {
      toolCallQueue.push({ name, args: args || {}, resolve, reject });
      drainToolQueue();
    });
  }

  function extractPayload(result) {
    if (!result || typeof result !== 'object') return null;
    if (result.structuredContent && typeof result.structuredContent === 'object') {
      return result.structuredContent;
    }
    const txt = Array.isArray(result.content) && result.content[0] && typeof result.content[0].text === 'string'
      ? result.content[0].text
      : '';
    if (!txt) return null;
    try {
      return JSON.parse(txt);
    } catch {
      return null;
    }
  }

  function showToast(text, isError) {
    state.toast = { text: String(text || ''), isError: Boolean(isError) };
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      state.toast = null;
      render();
    }, 3200);
    render();
  }

  function absorbData(payload) {
    if (!payload || typeof payload !== 'object') return;
    state.loading = false;
    if (Array.isArray(payload.conversations) && !payload.quotaGroups && !payload.armedTasks) {
      state.conversationsData = payload;
    } else {
      const prev = state.data || {};
      const nextData = Object.assign({}, prev, payload);
      if (!payload.offline) {
        nextData.offline = false;
      } else {
        nextData.wakeLockActive = false;
        nextData.wakeLockStatus = null;
        nextData.quietHoursActive = false;
      }
      state.data = nextData;
      if (payload.settings && typeof payload.settings === 'object') {
        applySettingsUpdate(payload.settings);
      }
      if (Array.isArray(payload.history)) {
        state.historyData = null;
      }
      if (payload.conversationsData && Array.isArray(payload.conversationsData.conversations)) {
        state.conversationsData = payload.conversationsData;
      } else if (Array.isArray(payload.conversations)) {
        state.conversationsData = {
          conversations: payload.conversations,
          quotaLimitedCount: payload.quotaLimitedCount || 0,
          quotaLimitedUnarmedCount: payload.quotaLimitedUnarmedCount || 0,
        };
      }
      if (payload.active && payload.active.conversationId) {
        state.activeConvId = payload.active.conversationId;
      }
    }
    render();
    maybeAutoScanChats();
  }

  function maybeAutoScanChats() {
    if (state.autoScannedChats || state.conversationsData || !state.data || state.data.offline) return;
    if (!canCallServerTools() || isBusy()) return;
    const hasActive = Boolean((state.data.active && state.data.active.conversationId) || state.activeConvId);
    const hasArmed = Array.isArray(state.data.armedTasks) && state.data.armedTasks.length > 0;
    if (!hasActive && !hasArmed) {
      state.autoScannedChats = true;
      void refreshConversations();
    }
  }

  async function refreshStatus(forceQuota) {
    if (!canCallServerTools()) return;
    state.busyCount++;
    render();
    try {
      const args = {};
      if (state.activeConvId) args.conversationId = state.activeConvId;
      if (forceQuota) args.refresh = true;
      const res = await callServerTool('get_quota_status', args);
      const data = extractPayload(res);
      if (res && res.isError) {
        showToast((data && data.error) || tr('actionErr'), true);
      } else if (data) {
        absorbData(data);
      }
    } catch (err) {
      showToast((err && err.message) || tr('actionErr'), true);
    } finally {
      state.busyCount = Math.max(0, state.busyCount - 1);
      render();
    }
  }

  async function refreshConversations() {
    if (!canCallServerTools()) return;
    state.busyCount++;
    render();
    try {
      const res = await callServerTool('list_conversations', { limit: 20 });
      const data = extractPayload(res);
      if (res && res.isError) {
        showToast((data && data.error) || tr('actionErr'), true);
      } else if (data && Array.isArray(data.conversations)) {
        state.conversationsData = data;
      } else if (data && data.ok === false) {
        showToast(data.error || tr('actionErr'), true);
      }
    } catch (err) {
      showToast((err && err.message) || tr('actionErr'), true);
    } finally {
      state.busyCount = Math.max(0, state.busyCount - 1);
      render();
    }
  }

  async function runAction(toolName, args, alsoRefreshConvs) {
    if (!canCallServerTools()) {
      showToast(tr('readOnlyNote'), true);
      return;
    }
    state.busyCount++;
    render();
    try {
      const res = await callServerTool(toolName, args);
      const data = extractPayload(res);
      if (res && res.isError) {
        showToast((data && data.error) || tr('actionErr'), true);
      } else {
        if (toolName === 'arm_all_limited' && data && typeof data.armedCount === 'number') {
          const isErr = Boolean(data.failedCount > 0 && data.armedCount === 0);
          showToast(isErr ? tr('actionErr') : (tr('queued') + ': ' + data.armedCount), isErr);
        } else {
          showToast(tr('actionOk'), false);
        }
        await refreshStatus(false);
        if (alsoRefreshConvs || state.conversationsData) {
          await refreshConversations();
        }
      }
    } catch (err) {
      showToast((err && err.message) || tr('actionErr'), true);
    } finally {
      state.busyCount = Math.max(0, state.busyCount - 1);
      render();
    }
  }

  function barColor(pct) {
    return pct <= 10 ? '#ef4444' : pct <= 25 ? '#f59e0b' : '#22c55e';
  }

  function buildSparkline(points, analytics, currentPct) {
    if (!Array.isArray(points) || points.length < 2) return null;
    const w = 110;
    const h = 22;
    const pad = 2;
    const minT = points[0].t;
    const maxT = points[points.length - 1].t;
    const spanT = Math.max(1, maxT - minT);

    const coords = points.map((p, i) => {
      const x = spanT > 1
        ? pad + ((p.t - minT) / spanT) * (w - pad * 2)
        : pad + (i / Math.max(1, points.length - 1)) * (w - pad * 2);
      const pct = Math.max(0, Math.min(100, Number(p.pct) || 0));
      const y = h - pad - (pct / 100) * (h - pad * 2);
      return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
    });

    const color = barColor(currentPct);
    const linePts = coords.map(pt => pt[0] + ',' + pt[1]).join(' ');
    const areaPts = coords[0][0] + ',' + (h - pad) + ' ' + linePts + ' ' + coords[coords.length - 1][0] + ',' + (h - pad);
    const last = coords[coords.length - 1];

    const row = document.createElement('div');
    row.className = 'spark-row';

    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'spark-svg');
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');

    const area = document.createElementNS(ns, 'polygon');
    area.setAttribute('points', areaPts);
    area.setAttribute('fill', color);
    area.setAttribute('fill-opacity', '0.16');

    const line = document.createElementNS(ns, 'polyline');
    line.setAttribute('points', linePts);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', color);
    line.setAttribute('stroke-width', '1.6');
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('stroke-linejoin', 'round');

    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', String(last[0]));
    dot.setAttribute('cy', String(last[1]));
    dot.setAttribute('r', '2.1');
    dot.setAttribute('fill', color);

    svg.append(area, line, dot);
    row.append(svg);

    if (analytics && (analytics.consumedPct > 0 || analytics.resets > 0)) {
      const meta = document.createElement('span');
      meta.className = 'spark-meta';
      const parts = [];
      if (analytics.consumedPct > 0) parts.push(tr('spark24h') + ': -' + analytics.consumedPct + '%');
      if (analytics.resets === 1) parts.push(tr('sparkReset1'));
      else if (analytics.resets > 1) parts.push(analytics.resets + ' ' + tr('sparkResets'));
      meta.textContent = parts.join(' · ');
      row.append(meta);
    }
    return row;
  }

  function makeBtn(label, cls, onClick, disabled, allowReadOnly) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn ' + (cls || '');
    b.textContent = label;
    b.disabled = Boolean(disabled || (!allowReadOnly && (isBusy() || !canCallServerTools())));
    b.addEventListener('click', onClick);
    return b;
  }

  function reportSize() {
    if (!state.connected) return;
    const shell = document.getElementById('app-shell');
    if (!shell) return;
    const rect = shell.getBoundingClientRect();
    const maxH = Number(state.hostContext && state.hostContext.containerDimensions && state.hostContext.containerDimensions.maxHeight) || 800;
    const h = Math.max(120, Math.min(maxH, Math.ceil(rect.height + 4)));
    const w = Math.ceil(rect.width);
    if (Math.abs(h - lastReportedHeight) >= 2) {
      lastReportedHeight = h;
      postToHost({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { width: w, height: h } });
    }
  }

  function render() {
    const root = document.getElementById('app-shell');
    if (!root) return;
    const lang = resolveLang();
    const nowMs = Date.now();
    const d = state.data || {};
    const interactive = canCallServerTools();

    root.innerHTML = '';

    // 1. Header
    const header = document.createElement('div');
    header.className = 'app-header';
    const brand = document.createElement('div');
    brand.className = 'brand';
    brand.innerHTML = LOGO_SVG_LITERAL;
    const titleSpan = document.createElement('span');
    titleSpan.textContent = tr('title');
    brand.append(titleSpan);

    const hRight = document.createElement('div');
    hRight.className = 'header-right';
    if (d.offline) {
      const p = document.createElement('span');
      p.className = 'pill warn';
      p.textContent = tr('offline');
      hRight.append(p);
    }
    if (d.wakeLockActive) {
      const p = document.createElement('span');
      p.className = 'pill accent';
      p.textContent = tr('awake');
      hRight.append(p);
    } else if (d.wakeLockStatus && d.wakeLockStatus.releasedForBattery) {
      const p = document.createElement('span');
      p.className = 'pill';
      p.textContent = tr('battery');
      hRight.append(p);
    }
    if (d.quietHoursActive) {
      const p = document.createElement('span');
      p.className = 'pill warn';
      p.textContent = tr('quiet');
      hRight.append(p);
    }
    if (interactive) {
      hRight.append(makeBtn(tr('refresh'), 'xs', () => { void refreshStatus(true); }, false));
    }
    header.append(brand, hRight);
    root.append(header);

    // 1b. Primary navigation tabs (Monitor · Activity · Widget · Settings)
    const armed = Array.isArray(d.armedTasks) ? d.armedTasks : [];
    const nav = document.createElement('nav');
    nav.className = 'app-tabs';
    for (const [id, key] of [
      ['monitor', 'tabMonitor'],
      ['activity', 'tabActivity'],
      ['widget', 'tabWidget'],
      ['settings', 'tabSettings'],
    ]) {
      const tb = document.createElement('button');
      tb.type = 'button';
      tb.className = 'app-tab' + (state.activeTab === id ? ' active' : '');
      tb.dataset.tab = id;
      tb.textContent = tr(key);
      if (id === 'monitor' && armed.length > 0) {
        const cnt = document.createElement('span');
        cnt.className = 'pill accent';
        cnt.textContent = String(armed.length);
        tb.append(cnt);
      }
      tb.addEventListener('click', () => {
        if (state.activeTab === id) return;
        state.activeTab = id;
        if (id === 'settings' || id === 'widget') void ensureSettingsLoaded();
        if (id === 'activity') void ensureHistoryLoaded();
        render();
      });
      nav.append(tb);
    }
    root.append(nav);

    if (state.toast) {
      const toast = document.createElement('div');
      toast.className = 'toast' + (state.toast.isError ? ' err' : '');
      toast.textContent = state.toast.text;
      root.append(toast);
    }

    if (state.connected && !interactive) {
      const ro = document.createElement('div');
      ro.className = 'empty';
      ro.textContent = tr('readOnlyNote');
      root.append(ro);
    }

    if (state.activeTab === 'activity') {
      renderActivityView(root, nowMs, lang, interactive);
      reportSize();
      return;
    }
    if (state.activeTab === 'widget') {
      renderWidgetView(root, nowMs, lang, interactive);
      reportSize();
      return;
    }
    if (state.activeTab === 'settings') {
      renderSettingsView(root, lang, interactive);
      reportSize();
      return;
    }

    if (state.loading && !state.data && !state.conversationsData) {
      const card = document.createElement('div');
      card.className = 'card';
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = tr('loading');
      card.append(empty);
      root.append(card);
      reportSize();
      return;
    }

    const conversationsOnlyMode = Boolean(state.conversationsData && !state.data);

    // 2. Active conversation quick controls (if a conversationId was passed)
    const active = d.active && d.active.conversationId ? d.active : null;
    const activeId = (active && active.conversationId) || state.activeConvId || '';
    if (activeId) {
      const sec = document.createElement('section');
      sec.className = 'card';
      const head = document.createElement('div');
      head.className = 'card-head';
      const ct = document.createElement('span');
      ct.className = 'card-title';
      ct.textContent = tr('currentChat');
      head.append(ct);
      if (active && active.modelName) {
        const mTag = document.createElement('span');
        mTag.className = 'pill';
        mTag.textContent = active.modelName;
        head.append(mTag);
      }
      sec.append(head);

      const isArmed = Boolean(active && active.isArmed);
      const task = active && active.task ? active.task : null;
      const isPaused = Boolean(task && task.status === 'paused');
      const isStandby = Boolean(task && task.status === 'standby');

      const hero = document.createElement('div');
      hero.className = 'hero';
      hero.dataset.armed = String(isArmed);
      hero.dataset.paused = String(isPaused);

      const top = document.createElement('div');
      top.className = 'hero-top';
      const hTitle = document.createElement('span');
      hTitle.className = 'hero-title';
      hTitle.textContent = (task && task.title) || activeId.slice(0, 8);
      top.append(hTitle);

      if (isPaused) {
        const b = document.createElement('span');
        b.className = 'pill warn';
        b.textContent = tr('paused');
        top.append(b);
      } else if (isStandby) {
        const b = document.createElement('span');
        b.className = 'pill';
        b.textContent = tr('standby');
        top.append(b);
      } else if (isArmed && active && active.targetResetAtMs) {
        const b = document.createElement('span');
        b.className = 'pill accent mono';
        b.dataset.cdTarget = String(active.targetResetAtMs);
        b.dataset.cdMode = 'countdown';
        b.textContent = formatCountdown(active.targetResetAtMs, nowMs, lang) || '—';
        top.append(b);
      }

      const sub = document.createElement('div');
      sub.className = 'hero-sub';
      if (isPaused) {
        sub.textContent = (task && task.statusNote) || tr('paused');
      } else if (isStandby) {
        sub.textContent = tr('standbyLine');
      } else if (isArmed && active && active.targetResetAtMs) {
        sub.textContent = tr('waitingFor') + ' · ~' + formatLocalResetClock(active.targetResetAtMs, nowMs, lang);
      } else {
        sub.textContent = tr('readyToArm');
      }

      const btns = document.createElement('div');
      btns.className = 'btn-row';
      if (!isArmed) {
        btns.append(makeBtn(tr('arm'), 'xs primary', () => {
          const armArgs = { conversationId: activeId };
          const discoveredMatch = Array.isArray(state.conversationsData?.conversations)
            ? state.conversationsData.conversations.find(item => item && item.conversationId === activeId)
            : null;
          const resolvedProjectId = (active && active.projectId)
            || (task && task.projectId)
            || (discoveredMatch && discoveredMatch.projectId)
            || '';
          if (resolvedProjectId) armArgs.projectId = resolvedProjectId;
          void runAction('arm_conversation', armArgs);
        }));
      } else {
        btns.append(makeBtn(tr('disarm'), 'xs danger', () => {
          void runAction('disarm_conversation', { conversationId: activeId });
        }));
        btns.append(makeBtn(tr('snooze15'), 'xs', () => {
          void runAction('update_task', { conversationId: activeId, snoozeMinutes: 15 });
        }));
        btns.append(makeBtn(tr('snooze1h'), 'xs', () => {
          void runAction('update_task', { conversationId: activeId, snoozeMinutes: 60 });
        }));
        btns.append(makeBtn(isPaused ? tr('unpause') : tr('pause'), isPaused ? 'xs warn' : 'xs', () => {
          void runAction('update_task', { conversationId: activeId, paused: !isPaused });
        }));
      }
      btns.append(makeBtn(tr('resumeNow'), 'xs', () => {
        void runAction('resume_now', { conversationId: activeId });
      }));

      hero.append(top, sub, btns);
      sec.append(hero);
      root.append(sec);
    }

    // 3. Quota Timers + 24h Sparklines (omitted in pure list_conversations view until refreshed)
    const groups = Array.isArray(d.quotaGroups) ? d.quotaGroups : [];
    if (!conversationsOnlyMode) {
    const qSec = document.createElement('section');
    qSec.className = 'card';
    const qHead = document.createElement('div');
    qHead.className = 'card-head';
    const qTitle = document.createElement('span');
    qTitle.className = 'card-title';
    qTitle.textContent = tr('quotaTitle');
    qHead.append(qTitle);
    if (d.quotaFetchedAtMs) {
      const upd = document.createElement('span');
      upd.className = 'item-sub';
      upd.textContent = new Date(d.quotaFetchedAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      qHead.append(upd);
    }
    qSec.append(qHead);

    if (!groups.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = tr('noQuota');
      qSec.append(empty);
    } else {
      const grid = document.createElement('div');
      grid.className = 'quota-grid';
      for (const g of groups) {
        const tile = document.createElement('div');
        tile.className = 'quota-tile';
        const buckets = Array.isArray(g.buckets) ? g.buckets : [];
        const minPct = buckets.length ? Math.min(...buckets.map(b => Number(b.remainingPct) || 0)) : 100;

        const tHead = document.createElement('div');
        tHead.className = 'quota-tile-head';
        const gName = document.createElement('span');
        gName.textContent = g.shortName || g.displayName || 'Quota';
        const gPill = document.createElement('span');
        gPill.className = 'pill ' + (minPct <= 0 ? 'danger' : minPct <= 25 ? 'warn' : 'ok');
        gPill.textContent = minPct <= 0 ? tr('exhausted') : minPct <= 25 ? tr('low') : tr('available');
        tHead.append(gName, gPill);
        tile.append(tHead);

        for (const b of buckets) {
          const blk = document.createElement('div');
          blk.className = 'bucket';
          const row = document.createElement('div');
          row.className = 'bucket-row';
          const lbl = document.createElement('span');
          lbl.className = 'bucket-lbl';
          lbl.textContent = b.window === 'weekly' ? tr('weekly') : b.window === '5h' ? tr('fiveHours') : (b.displayName || b.window);

          const vals = document.createElement('span');
          vals.className = 'bucket-vals';
          const pct = document.createElement('span');
          pct.className = 'bucket-pct';
          pct.textContent = String(b.remainingPct) + '%';
          const timer = document.createElement('span');
          timer.className = 'bucket-timer';
          if (b.resetAtMs) {
            timer.dataset.cdTarget = String(b.resetAtMs);
            timer.dataset.cdMode = 'timer';
            timer.textContent = formatCountdown(b.resetAtMs, nowMs, lang) + ' · ' + formatLocalResetClock(b.resetAtMs, nowMs, lang);
          }
          vals.append(pct, timer);
          row.append(lbl, vals);

          const track = document.createElement('div');
          track.className = 'bar-track';
          const fill = document.createElement('div');
          fill.className = 'bar-fill';
          fill.style.width = Math.max(0, Math.min(100, Number(b.remainingPct) || 0)) + '%';
          fill.style.background = barColor(Number(b.remainingPct) || 0);
          track.append(fill);

          blk.append(row, track);

          if (b.burnRate && b.burnRate.etaMs) {
            const burn = document.createElement('div');
            const urgent = b.burnRate.willExhaustBeforeReset && b.burnRate.etaMinutes <= 25;
            const warn = b.burnRate.willExhaustBeforeReset && b.burnRate.etaMinutes <= 90;
            burn.className = 'burn-line' + (urgent ? ' danger' : warn ? ' warn' : '');
            const etaStr = formatDurationShort(b.burnRate.etaMs, lang);
            const paceStr = '-' + b.burnRate.pctPerHour + '%/' + (lang === 'ru' ? 'ч' : 'h');
            burn.textContent = b.burnRate.willExhaustBeforeReset
              ? (tr('burnPrefix') + etaStr + (tr('burnSuffix') ? ' ' + tr('burnSuffix') : '') + ' · ' + paceStr)
              : (tr('burnSafe') + ' ' + paceStr);
            blk.append(burn);
          }

          const spark = buildSparkline(b.sparkline, b.analytics, Number(b.remainingPct) || 0);
          if (spark) blk.append(spark);

          tile.append(blk);
        }
        grid.append(tile);
      }
      qSec.append(grid);
    }
    root.append(qSec);
    }

    // 4. Armed Queue with interactive Arm / Snooze / Pause / Resume Now controls
    if (!conversationsOnlyMode) {
    const aSec = document.createElement('section');
    aSec.className = 'card';
    const aHead = document.createElement('div');
    aHead.className = 'card-head';
    const aTitle = document.createElement('span');
    aTitle.className = 'card-title';
    aTitle.textContent = tr('queueTitle') + ' (' + armed.length + ')';
    aHead.append(aTitle);

    const aActions = document.createElement('div');
    aActions.className = 'card-actions';
    if (d.stats && d.stats.totalResumed > 0) {
      const st = document.createElement('span');
      st.className = 'pill';
      st.textContent = tr('statsResumed') + ': ' + d.stats.totalResumed + (d.stats.totalSavedWaitMs ? ' · ' + formatDurationShort(d.stats.totalSavedWaitMs, lang) : '');
      aActions.append(st);
    }
    if (armed.length > 0 && interactive) {
      const allPaused = armed.every(item => item.status === 'paused');
      aActions.append(makeBtn(allPaused ? tr('resumeAll') : tr('pauseAll'), 'xs', () => {
        void runAction('bulk_queue_action', { action: allPaused ? 'unpause_all' : 'pause_all' });
      }));
      aActions.append(makeBtn(tr('clearQueue'), 'xs danger', () => {
        void runAction('bulk_queue_action', { action: 'clear_queue' });
      }));
    }
    aHead.append(aActions);
    aSec.append(aHead);

    if (!armed.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = tr('noQueue');
      aSec.append(empty);
    } else {
      const list = document.createElement('div');
      list.className = 'list';
      for (const item of armed) {
        const isPaused = item.status === 'paused';
        const isStandby = item.status === 'standby';
        const effectiveTarget = Math.max(item.targetResetAtMs || 0, item.snoozedUntilMs || 0, item.scheduledAtMs || 0) || null;

        const row = document.createElement('div');
        row.className = 'item-row' + (isPaused ? ' is-paused' : '');

        const main = document.createElement('div');
        main.className = 'item-main';
        const tEl = document.createElement('div');
        tEl.className = 'item-title';
        tEl.textContent = item.title || item.conversationId.slice(0, 8);
        const sEl = document.createElement('div');
        sEl.className = 'item-sub';
        sEl.textContent = [
          item.quotaGroupShort || item.modelName,
          item.loopMode === 'until_done' ? ('∞ ' + (item.cyclesCompleted || 0) + '/' + (item.maxCycles || 3)) : '1×',
          effectiveTarget ? '~' + formatLocalResetClock(effectiveTarget, nowMs, lang) : '',
          item.statusNote || '',
        ].filter(Boolean).join(' · ');
        main.append(tEl, sEl);

        const right = document.createElement('div');
        right.className = 'item-right';

        const badge = document.createElement('span');
        badge.className = 'pill' + (isPaused ? ' warn' : isStandby ? '' : ' accent mono');
        if (isPaused) {
          badge.textContent = tr('paused');
        } else if (isStandby) {
          badge.textContent = tr('standby');
        } else if (effectiveTarget) {
          badge.dataset.cdTarget = String(effectiveTarget);
          badge.dataset.cdMode = 'countdown';
          badge.textContent = formatCountdown(effectiveTarget, nowMs, lang);
        } else {
          badge.textContent = item.status || 'waiting';
        }
        right.append(badge);

        if (interactive) {
          right.append(makeBtn(tr('snooze15'), 'xs', () => {
            void runAction('update_task', { conversationId: item.conversationId, snoozeMinutes: 15 });
          }));
          right.append(makeBtn(tr('snooze1h'), 'xs', () => {
            void runAction('update_task', { conversationId: item.conversationId, snoozeMinutes: 60 });
          }));
          right.append(makeBtn(isPaused ? tr('unpause') : tr('pause'), isPaused ? 'xs warn' : 'xs', () => {
            void runAction('update_task', { conversationId: item.conversationId, paused: !isPaused });
          }));
          right.append(makeBtn(tr('resumeNow'), 'xs primary', () => {
            void runAction('resume_now', { conversationId: item.conversationId });
          }));
          right.append(makeBtn(tr('cancel'), 'xs danger', () => {
            void runAction('disarm_conversation', { conversationId: item.conversationId });
          }));
        }

        row.append(main, right);
        list.append(row);
      }
      aSec.append(list);
    }
    root.append(aSec);
    }

    // 5. Recent & Quota-Limited Conversations Discovery Section
    const dSec = document.createElement('section');
    dSec.className = 'card';
    const dHead = document.createElement('div');
    dHead.className = 'card-head';
    const dTitle = document.createElement('span');
    dTitle.className = 'card-title';
    dTitle.textContent = tr('discoverTitle');
    dHead.append(dTitle);

    const dActions = document.createElement('div');
    dActions.className = 'card-actions';
    const convs = Array.isArray(state.conversationsData?.conversations) ? state.conversationsData.conversations : [];
    const armedSet = new Set(armed.map(t => t.conversationId));
    const isConvArmedFn = c => armedSet.has(c.conversationId) || Boolean(c.isArmed && !state.data);
    const limitedUnarmed = convs.filter(c => c.hasQuotaError && !isConvArmedFn(c)).length;
    if (limitedUnarmed > 0 && interactive) {
      dActions.append(makeBtn(tr('armAllLimited') + ' (' + limitedUnarmed + ')', 'xs primary', () => {
        void runAction('arm_all_limited', {}, true);
      }));
    }
    if (interactive) {
      dActions.append(makeBtn(tr('findChats'), 'xs', () => {
        void refreshConversations();
      }));
    }
    dHead.append(dActions);
    dSec.append(dHead);

    if (!state.conversationsData || !convs.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = state.conversationsData
        ? tr('noChatsFound')
        : (state.connected && !interactive ? tr('noChatsReadOnly') : tr('noChats'));
      dSec.append(empty);
    } else {
      const cList = document.createElement('div');
      cList.className = 'list';
      for (const c of convs.slice(0, 12)) {
        const isConvArmed = isConvArmedFn(c);
        const row = document.createElement('div');
        row.className = 'item-row' + (c.hasQuotaError ? ' is-limited' : '');

        const main = document.createElement('div');
        main.className = 'item-main';
        const tEl = document.createElement('div');
        tEl.className = 'item-title';
        tEl.textContent = c.title || c.conversationId.slice(0, 8);
        const sEl = document.createElement('div');
        sEl.className = 'item-sub';
        sEl.textContent = [c.quotaGroupShort || c.modelName, c.updateTimeMs ? formatPastTime(c.updateTimeMs, nowMs, lang) : ''].filter(Boolean).join(' · ');
        main.append(tEl, sEl);

        const right = document.createElement('div');
        right.className = 'item-right';
        if (c.hasQuotaError) {
          const lb = document.createElement('span');
          lb.className = 'pill danger';
          lb.textContent = tr('quotaLimit');
          right.append(lb);
        }
        if (isConvArmed) {
          const qb = document.createElement('span');
          qb.className = 'pill ok';
          qb.textContent = tr('queued');
          right.append(qb);
        } else if (interactive) {
          right.append(makeBtn(tr('queueAdd'), c.hasQuotaError ? 'xs primary' : 'xs', () => {
            const armArgs = { conversationId: c.conversationId };
            if (c.projectId) armArgs.projectId = c.projectId;
            if (c.title) armArgs.title = c.title;
            if (c.modelName) armArgs.modelName = c.modelName;
            if (c.quotaGroup) armArgs.quotaGroup = c.quotaGroup;
            if (c.lastUserInput) armArgs.lastUserInput = c.lastUserInput;
            if (Array.isArray(c.workspacePaths) && c.workspacePaths.length) armArgs.workspacePaths = c.workspacePaths;
            void runAction('arm_conversation', armArgs, true);
          }));
        }
        row.append(main, right);
        cList.append(row);
      }
      dSec.append(cList);
    }
    root.append(dSec);

    reportSize();
  }

  function tickCountdowns() {
    if (document.hidden) return;
    const nowMs = Date.now();
    const lang = resolveLang();
    for (const el of document.querySelectorAll('[data-cd-target]')) {
      const target = Number(el.dataset.cdTarget);
      if (!Number.isFinite(target) || target <= 0) continue;
      const mode = el.dataset.cdMode || 'countdown';
      const cd = formatCountdown(target, nowMs, lang) || '—';
      el.textContent = mode === 'timer'
        ? (cd + ' · ' + formatLocalResetClock(target, nowMs, lang))
        : cd;
    }
  }

  function handleHostMessage(event) {
    if (typeof window !== 'undefined' && window.parent && window.parent !== window && event.source !== window.parent) {
      return;
    }
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;

    // 1. Response to an outgoing guest -> host JSON-RPC request
    if (Object.prototype.hasOwnProperty.call(msg, 'id') && !msg.method) {
      const entry = pendingRpc.get(msg.id);
      if (!entry) return;
      pendingRpc.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || 'JSON-RPC error'));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // 2. Host -> guest JSON-RPC request (e.g. ping, ui/resource-teardown)
    if (Object.prototype.hasOwnProperty.call(msg, 'id') && msg.method) {
      if (msg.method === 'ping') {
        postToHost({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else if (msg.method === 'ui/resource-teardown') {
        if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
        if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
        if (widgetSaveTimer) { clearTimeout(widgetSaveTimer); widgetSaveTimer = null; }
        if (resizeObserver && typeof resizeObserver.disconnect === 'function') {
          try { resizeObserver.disconnect(); } catch {}
        }
        postToHost({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else {
        postToHost({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'Method not found: ' + msg.method },
        });
      }
      return;
    }

    // 3. Host -> guest notifications
    if (msg.method === 'ui/notifications/tool-input') {
      const args = msg.params && msg.params.arguments;
      state.toolInput = args || {};
      if (args && typeof args.conversationId === 'string' && args.conversationId.trim()) {
        state.activeConvId = args.conversationId.trim();
      }
      if (!state.data) {
        state.loading = true;
        render();
      }
      return;
    }
    if (msg.method === 'ui/notifications/tool-result') {
      const payload = extractPayload(msg.params);
      if (msg.params && msg.params.isError) {
        state.loading = false;
        showToast((payload && payload.error) || tr('actionErr'), true);
      } else if (payload) {
        absorbData(payload);
      }
      return;
    }
    if (msg.method === 'ui/notifications/tool-cancelled') {
      state.loading = false;
      showToast(tr('cancelled'), true);
      return;
    }
    if (msg.method === 'ui/notifications/host-context-changed') {
      applyHostContext(msg.params);
    }
  }

  async function boot() {
    window.addEventListener('message', handleHostMessage);
    render();

    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => reportSize());
      const shell = document.getElementById('app-shell');
      if (shell) resizeObserver.observe(shell);
    }
    countdownTimer = setInterval(tickCountdowns, 1000);

    try {
      const initResult = await sendRequest('ui/initialize', {
        protocolVersion: PROTOCOL_VERSION,
        appInfo: { name: 'quota-auto-resume', version: APP_VERSION },
        appCapabilities: { availableDisplayModes: ['inline'] },
      });
      state.hostCapabilities = (initResult && initResult.hostCapabilities) || {};
      if (initResult && initResult.hostContext) {
        applyHostContext(initResult.hostContext);
      }
      postToHost({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} });
      state.connected = true;
      lastReportedHeight = 0;
      render();
      maybeAutoScanChats();
    } catch {
      // Standalone preview without host parent
      render();
    }
  }
`;

const SHARED_SCRIPT = buildWidgetSharedScript();

export function createMcpAppHtml() {
  const i18nJson = JSON.stringify(MCP_APP_I18N).replace(/</g, '\\u003c');
  const logoLiteral = JSON.stringify(LOGO_SVG).replace(/</g, '\\u003c');
  const widgetMetaJson = JSON.stringify({
    defaults: DEFAULT_WIDGET_SETTINGS,
    presets: WIDGET_PRESETS,
    densities: WIDGET_DENSITY_VALUES,
  }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Auto-Resume</title>
  <style>${MCP_APP_CSS}${MCP_APP_SETTINGS_CSS}</style>
</head>
<body>
  <div id="app-shell" class="app-shell"></div>
  <script>
  (function () {
    const APP_VERSION = ${JSON.stringify(PLUGIN_VERSION)};
    const LOGO_SVG_LITERAL = ${logoLiteral};
    const APP_I18N = ${i18nJson};
    const WIDGET_META = ${widgetMetaJson};
${SHARED_SCRIPT}
${MCP_APP_SCRIPT_BODY}
${MCP_APP_SETTINGS_SCRIPT}
    boot();
  })();
  </script>
</body>
</html>
`;
}
