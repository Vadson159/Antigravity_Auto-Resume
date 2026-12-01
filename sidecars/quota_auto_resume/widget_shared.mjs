// Shared widget styling, preset matching, timer formatting, and prompt presets.
// Used directly in Node (settings.mjs, tests) and serialized into both
// the CDP inline chat runtime (chat_injector.mjs) and the sidebar panel (sidebar_ui.mjs)
// so there is a single source of truth with zero logic duplication.

export const ACCENT_SWATCHES = Object.freeze([
  '#38bdf8',
  '#3b82f6',
  '#10b981',
  '#a855f7',
  '#f59e0b',
  '#f43f5e',
  '#a1a1aa',
]);

export const BG_SWATCHES = Object.freeze(['', '#050507', '#0f172a', '#18181b']);

export const PROMPT_PRESETS = Object.freeze({
  en: Object.freeze([
    Object.freeze({
      id: 'default',
      label: 'Default',
      prompt: 'Continue from where you left off.',
    }),
    Object.freeze({
      id: 'coding',
      label: 'Continue coding',
      prompt: 'Continue coding from where you stopped without repeating completed steps.',
    }),
    Object.freeze({
      id: 'tests',
      label: 'Finish & run tests',
      prompt: 'Finish implementing the changes and run the test suite to verify everything passes.',
    }),
    Object.freeze({
      id: 'step',
      label: 'Complete current step',
      prompt: 'Complete the current step and briefly summarize what remains.',
    }),
    Object.freeze({
      id: 'context',
      label: 'Context {lastTask}',
      prompt: 'Continue working on: {lastTask}',
    }),
    Object.freeze({
      id: 'handoff',
      label: 'Checkpoint {handoff}',
      prompt: 'Continue from checkpoint: {handoff}',
    }),
  ]),
  ru: Object.freeze([
    Object.freeze({
      id: 'default',
      label: 'По умолчанию',
      prompt: 'Продолжи с того места, где остановился.',
    }),
    Object.freeze({
      id: 'coding',
      label: 'Продолжить кодинг',
      prompt: 'Продолжи кодинг с места остановки, не повторяя уже выполненные шаги.',
    }),
    Object.freeze({
      id: 'tests',
      label: 'Дописать и прогнать тесты',
      prompt: 'Допиши изменения и прогони тесты, чтобы убедиться, что всё проходит.',
    }),
    Object.freeze({
      id: 'step',
      label: 'Завершить текущий шаг',
      prompt: 'Заверши текущий шаг и кратко опиши, что осталось сделать.',
    }),
    Object.freeze({
      id: 'context',
      label: 'Контекст {lastTask}',
      prompt: 'Продолжи работу над задачей: {lastTask}',
    }),
    Object.freeze({
      id: 'handoff',
      label: 'Чекпоинт {handoff}',
      prompt: 'Продолжи с чекпоинта: {handoff}',
    }),
  ]),
});

export function computeCheckInk(hex) {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return '#ffffff';
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.65 ? '#09090b' : '#ffffff';
}

export function detectWidgetPreset(cfg, presets, preferred = '') {
  if (!cfg || !presets || typeof presets !== 'object') return 'custom';
  const defaultPreset = presets.default;
  const keys = defaultPreset ? Object.keys(defaultPreset) : [];
  if (!keys.length) return 'custom';
  const matches = name => {
    const target = presets[name];
    return Boolean(target && keys.every(k => cfg[k] === target[k]));
  };
  if (preferred && Object.prototype.hasOwnProperty.call(presets, preferred) && matches(preferred)) {
    return preferred;
  }
  for (const name of Object.keys(presets)) {
    if (matches(name)) return name;
  }
  return 'custom';
}

export function mergeWidgetPatch(baseCfg, patch, meta) {
  const defaults = meta?.defaults || {};
  const presets = meta?.presets || {};
  const densities = meta?.densities || {};
  const next = Object.assign({}, defaults, baseCfg || {});
  if (!patch || typeof patch !== 'object') {
    next.preset = detectWidgetPreset(next, presets, next.preset);
    return next;
  }
  if (patch.preset && presets[patch.preset]) {
    Object.assign(next, presets[patch.preset]);
    next.preset = patch.preset;
  }
  if (
    patch.density &&
    densities[patch.density] &&
    patch.paddingY === undefined &&
    patch.paddingX === undefined &&
    patch.fontSize === undefined
  ) {
    Object.assign(next, densities[patch.density]);
  }
  Object.assign(next, patch);
  next.preset = detectWidgetPreset(next, presets, next.preset);
  return next;
}

export function applyWidgetCssVars(hostEl, cardEl, cfg, prefix = '--qar-') {
  if (!hostEl || !cfg) return;
  const st = hostEl.style;
  const accent = cfg.accentColor || '#38bdf8';
  st.setProperty(prefix + 'accent', accent);
  st.setProperty(prefix + 'check-ink', computeCheckInk(accent));
  if (cfg.bgColor) {
    st.setProperty(prefix + 'bg-base', cfg.bgColor);
  } else {
    st.removeProperty(prefix + 'bg-base');
  }
  st.setProperty(prefix + 'bg-opacity', `${cfg.bgOpacity}%`);
  st.setProperty(prefix + 'armed-tint', `${cfg.armedTint}%`);
  st.setProperty(prefix + 'border-opacity', `${cfg.borderOpacity}%`);
  st.setProperty(prefix + 'border-width', `${cfg.borderWidth}px`);
  st.setProperty(prefix + 'blur', `${cfg.blurPx}px`);
  st.setProperty(prefix + 'radius', `${cfg.borderRadius}px`);
  st.setProperty(prefix + 'font-size', `${cfg.fontSize}px`);
  st.setProperty(prefix + 'pad-y', `${cfg.paddingY}px`);
  st.setProperty(prefix + 'pad-x', `${cfg.paddingX}px`);
  st.setProperty(prefix + 'max-width', `${cfg.maxWidthPct}%`);
  st.setProperty(
    prefix + 'align',
    cfg.align === 'left' ? 'flex-start' : cfg.align === 'right' ? 'flex-end' : 'center',
  );

  if (cardEl && cardEl.dataset) {
    cardEl.dataset.layout = cfg.layout || 'standard';
    cardEl.dataset.density = cfg.density || 'normal';
    cardEl.dataset.preset = cfg.preset || 'default';
    cardEl.dataset.blur = cfg.blurPx > 0 ? 'true' : 'false';
  }
}

export function formatCountdown(targetResetAtMs, nowMs, lang = 'en') {
  if (!Number.isFinite(targetResetAtMs)) return '';
  const diffMs = targetResetAtMs - nowMs;
  if (diffMs <= 0) return '00:00';
  const totalSec = Math.floor(diffMs / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = n => String(n).padStart(2, '0');
  if (lang === 'ru') {
    if (d > 0) return `${d}д ${pad(h)}ч ${pad(m)}м`;
    if (h > 0) return `${h}ч ${pad(m)}м ${pad(s)}с`;
    return `${m}м ${pad(s)}с`;
  }
  if (d > 0) return `${d}d ${pad(h)}h ${pad(m)}m`;
  if (h > 0) return `${h}h ${pad(m)}m ${pad(s)}s`;
  return `${m}m ${pad(s)}s`;
}

export function formatDurationShort(durationMs, lang = 'en') {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return lang === 'ru' ? '0м' : '0m';
  const totalMin = Math.round(durationMs / 60_000);
  if (totalMin < 1) return lang === 'ru' ? '<1м' : '<1m';
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (lang === 'ru') {
    if (d > 0) return h > 0 ? `${d}д ${h}ч` : `${d}д`;
    if (h > 0) return m > 0 ? `${h}ч ${m}м` : `${h}ч`;
    return `${m}м`;
  }
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

export function formatLocalResetClock(targetResetAtMs, nowMs = Date.now(), lang = 'en') {
  if (!Number.isFinite(targetResetAtMs)) return '';
  const target = new Date(targetResetAtMs);
  const current = new Date(nowMs);
  const pad = n => String(n).padStart(2, '0');
  const hhmm = `${pad(target.getHours())}:${pad(target.getMinutes())}`;
  const sameDay =
    target.getFullYear() === current.getFullYear() &&
    target.getMonth() === current.getMonth() &&
    target.getDate() === current.getDate();
  if (sameDay) return hhmm;
  const weekday = target.toLocaleDateString(lang === 'ru' ? 'ru-RU' : undefined, { weekday: 'short' });
  return `${weekday} ${hhmm}`;
}

export function resolveWidgetLang(cfg, panelLang = 'auto', navLang = '') {
  if (cfg?.widgetLanguage === 'ru' || cfg?.widgetLanguage === 'en') return cfg.widgetLanguage;
  if (panelLang === 'ru' || panelLang === 'en') return panelLang;
  const browserLang = navLang || (typeof navigator !== 'undefined' ? navigator.language || '' : '');
  return String(browserLang).toLowerCase().startsWith('ru') ? 'ru' : 'en';
}

/**
 * Serializes the shared constants and pure helper functions into a self-contained JS snippet
 * that can be embedded directly into both the sidebar HTML `<script>` and the CDP runtime bundle.
 */
export function buildWidgetSharedScript() {
  const safeJson = obj => JSON.stringify(obj).replace(/</g, '\\u003c');
  const fns = [
    computeCheckInk,
    detectWidgetPreset,
    mergeWidgetPatch,
    applyWidgetCssVars,
    formatCountdown,
    formatDurationShort,
    formatLocalResetClock,
    resolveWidgetLang,
  ]
    .map(fn => fn.toString())
    .join('\n');

  return [
    `const ACCENT_SWATCHES = ${safeJson(ACCENT_SWATCHES)};`,
    `const BG_SWATCHES = ${safeJson(BG_SWATCHES)};`,
    `const PROMPT_PRESETS = ${safeJson(PROMPT_PRESETS)};`,
    fns,
  ].join('\n');
}
