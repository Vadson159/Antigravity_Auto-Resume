import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { detectWidgetPreset } from './widget_shared.mjs';

export const WIDGET_PRESETS = Object.freeze({
  default: Object.freeze({
    accentColor: '#38bdf8',
    bgColor: '',
    bgOpacity: 92,
    armedTint: 8,
    borderOpacity: 85,
    borderWidth: 1,
    blurPx: 0,
    borderRadius: 10,
    layout: 'standard',
    density: 'normal',
    fontSize: 12.5,
    paddingY: 10,
    paddingX: 12,
    maxWidthPct: 100,
    align: 'center',
  }),
  oled: Object.freeze({
    accentColor: '#38bdf8',
    bgColor: '#050507',
    bgOpacity: 96,
    armedTint: 4,
    borderOpacity: 42,
    borderWidth: 1,
    blurPx: 0,
    borderRadius: 10,
    layout: 'standard',
    density: 'compact',
    fontSize: 12,
    paddingY: 7,
    paddingX: 11,
    maxWidthPct: 100,
    align: 'center',
  }),
  minimal: Object.freeze({
    accentColor: '#a1a1aa',
    bgColor: '',
    bgOpacity: 28,
    armedTint: 5,
    borderOpacity: 28,
    borderWidth: 1,
    blurPx: 0,
    borderRadius: 8,
    layout: 'inline',
    density: 'compact',
    fontSize: 12,
    paddingY: 6,
    paddingX: 10,
    maxWidthPct: 100,
    align: 'center',
  }),
  glass: Object.freeze({
    accentColor: '#22d3ee',
    bgColor: '#0f172a',
    bgOpacity: 48,
    armedTint: 12,
    borderOpacity: 55,
    borderWidth: 1,
    blurPx: 14,
    borderRadius: 14,
    layout: 'standard',
    density: 'normal',
    fontSize: 12.5,
    paddingY: 10,
    paddingX: 14,
    maxWidthPct: 100,
    align: 'center',
  }),
});

export const WIDGET_DENSITY_VALUES = Object.freeze({
  compact: Object.freeze({ paddingY: 6, paddingX: 10, fontSize: 12 }),
  normal: Object.freeze({ paddingY: 10, paddingX: 12, fontSize: 12.5 }),
  cozy: Object.freeze({ paddingY: 13, paddingX: 16, fontSize: 13.5 }),
});

const PRESET_VISUAL_KEYS = Object.keys(WIDGET_PRESETS.default);
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const DEFAULT_WIDGET_SETTINGS = Object.freeze({
  preset: 'default',
  ...WIDGET_PRESETS.default,
  showCountdown: true,
  showPulseDot: true,
  showStatusLine: true,
  showChip5h: true,
  showChipWeekly: true,
  showOptionsButton: true,
  placement: 'auto', // 'auto' | 'composer' | 'composer-below'
  visibilityMode: 'contextual', // 'contextual' | 'always'
  widgetLanguage: 'en', // 'follow' | 'en' | 'ru'
  customLabel: '',
});

export const DEFAULT_SETTINGS = Object.freeze({
  autoArmByDefault: false,
  autoArmScope: 'all', // 'all' | '5h_only'
  resumePrompt: 'Continue from where you left off.',
  resetBufferSec: 15,
  verifyQuotaBeforeResume: true,
  maxRetries: 3,
  queueMode: 'parallel', // 'parallel' | 'sequential'
  queueWaitForIdle: true,
  queueStaggerSec: 15,
  defaultLoopMode: 'once', // 'once' | 'until_done'
  defaultMaxCycles: 3,
  quietHoursEnabled: false,
  quietHoursStart: '23:00',
  quietHoursEnd: '08:00',
  gitGuardEnabled: true,
  lowQuotaWarningEnabled: true,
  lowQuotaWarningPct: 15,
  keepAwakeOn5h: false,
  notifyOnResume: true,
  notifyOnArm: false,
  webhookEnabled: false,
  webhookType: 'auto', // 'auto' | 'telegram' | 'discord' | 'slack' | 'ntfy' | 'generic'
  webhookUrl: '',
  webhookTelegramChatId: '',
  language: 'auto', // 'auto' | 'en' | 'ru'
  showInlineCheckbox: true,
  showBothTimersInline: true,
  widget: DEFAULT_WIDGET_SETTINGS,
});

export function getStateDir(env = process.env) {
  return env.QUOTA_AUTO_RESUME_STATE_DIR || join(homedir(), '.gemini', 'config', 'quota-auto-resume');
}

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampHalf(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.round(n * 2) / 2;
  return Math.max(min, Math.min(max, rounded));
}

function sanitizeHhmm(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return HHMM_RE.test(trimmed) ? trimmed : fallback;
}

function sanitizeWebhookUrl(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().slice(0, 1000);
  if (trimmed === '') return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return trimmed;
  } catch {}
  return fallback;
}

export function sanitizeWidgetSettings(raw, base = DEFAULT_WIDGET_SETTINGS) {
  if (raw === null) return { ...DEFAULT_WIDGET_SETTINGS };

  const baseWidget = {
    ...DEFAULT_WIDGET_SETTINGS,
    ...(base && typeof base === 'object' ? base : {}),
  };
  const next = { ...baseWidget };

  if (!raw || typeof raw !== 'object') {
    next.preset = detectWidgetPreset(next, WIDGET_PRESETS, next.preset);
    return next;
  }

  // Apply named preset values before individual field overrides.
  if (typeof raw.preset === 'string' && Object.hasOwn(WIDGET_PRESETS, raw.preset)) {
    const hasVisualOverride = PRESET_VISUAL_KEYS.some(key => raw[key] !== undefined);
    if (raw.preset !== baseWidget.preset || !hasVisualOverride) {
      Object.assign(next, WIDGET_PRESETS[raw.preset]);
    }
    next.preset = raw.preset;
  } else if (raw.preset === 'custom') {
    next.preset = 'custom';
  }

  // Apply density shortcut when explicit padding/font overrides aren't supplied.
  if (typeof raw.density === 'string' && Object.hasOwn(WIDGET_DENSITY_VALUES, raw.density)) {
    next.density = raw.density;
    if (raw.paddingY === undefined && raw.paddingX === undefined && raw.fontSize === undefined) {
      Object.assign(next, WIDGET_DENSITY_VALUES[raw.density]);
    }
  }

  if (typeof raw.accentColor === 'string' && HEX_COLOR_RE.test(raw.accentColor.trim())) {
    next.accentColor = raw.accentColor.trim().toLowerCase();
  }
  if (typeof raw.bgColor === 'string') {
    const trimmed = raw.bgColor.trim();
    if (trimmed === '') next.bgColor = '';
    else if (HEX_COLOR_RE.test(trimmed)) next.bgColor = trimmed.toLowerCase();
  }
  if (raw.bgOpacity !== undefined) next.bgOpacity = clampInt(raw.bgOpacity, 0, 100, next.bgOpacity);
  if (raw.armedTint !== undefined) next.armedTint = clampInt(raw.armedTint, 0, 40, next.armedTint);
  if (raw.borderOpacity !== undefined) next.borderOpacity = clampInt(raw.borderOpacity, 0, 100, next.borderOpacity);
  if (raw.borderWidth !== undefined) next.borderWidth = clampInt(raw.borderWidth, 0, 3, next.borderWidth);
  if (raw.blurPx !== undefined) next.blurPx = clampInt(raw.blurPx, 0, 24, next.blurPx);
  if (raw.borderRadius !== undefined) next.borderRadius = clampInt(raw.borderRadius, 0, 24, next.borderRadius);

  if (['standard', 'inline'].includes(raw.layout)) next.layout = raw.layout;
  if (raw.fontSize !== undefined) next.fontSize = clampHalf(raw.fontSize, 10, 16, next.fontSize);
  if (raw.paddingY !== undefined) next.paddingY = clampInt(raw.paddingY, 4, 20, next.paddingY);
  if (raw.paddingX !== undefined) next.paddingX = clampInt(raw.paddingX, 6, 24, next.paddingX);
  if (raw.maxWidthPct !== undefined) next.maxWidthPct = clampInt(raw.maxWidthPct, 40, 100, next.maxWidthPct);
  if (['left', 'center', 'right'].includes(raw.align)) next.align = raw.align;

  for (const key of ['showCountdown', 'showPulseDot', 'showStatusLine', 'showChip5h', 'showChipWeekly', 'showOptionsButton']) {
    if (typeof raw[key] === 'boolean') next[key] = raw[key];
  }

  if (['auto', 'composer', 'composer-below'].includes(raw.placement)) next.placement = raw.placement;
  if (['contextual', 'always'].includes(raw.visibilityMode)) next.visibilityMode = raw.visibilityMode;
  if (['follow', 'en', 'ru'].includes(raw.widgetLanguage)) next.widgetLanguage = raw.widgetLanguage;
  if (typeof raw.customLabel === 'string') {
    next.customLabel = raw.customLabel.replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
  }

  next.preset = detectWidgetPreset(next, WIDGET_PRESETS, next.preset);
  return next;
}

export function sanitizeSettings(raw = {}, base = DEFAULT_SETTINGS) {
  const next = {
    ...DEFAULT_SETTINGS,
    ...base,
    widget: sanitizeWidgetSettings(undefined, base?.widget || DEFAULT_WIDGET_SETTINGS),
  };

  if (typeof raw.autoArmByDefault === 'boolean') next.autoArmByDefault = raw.autoArmByDefault;
  if (['all', '5h_only'].includes(raw.autoArmScope)) next.autoArmScope = raw.autoArmScope;
  if (typeof raw.resumePrompt === 'string') {
    const trimmed = raw.resumePrompt.trim().slice(0, 2000);
    if (trimmed) next.resumePrompt = trimmed;
  }
  if (raw.resetBufferSec !== undefined) {
    next.resetBufferSec = clampInt(raw.resetBufferSec, 0, 300, next.resetBufferSec);
  }
  if (typeof raw.verifyQuotaBeforeResume === 'boolean') next.verifyQuotaBeforeResume = raw.verifyQuotaBeforeResume;
  if (raw.maxRetries !== undefined) {
    next.maxRetries = clampInt(raw.maxRetries, 1, 10, next.maxRetries);
  }
  if (['parallel', 'sequential'].includes(raw.queueMode)) next.queueMode = raw.queueMode;
  if (typeof raw.queueWaitForIdle === 'boolean') next.queueWaitForIdle = raw.queueWaitForIdle;
  if (raw.queueStaggerSec !== undefined) {
    next.queueStaggerSec = clampInt(raw.queueStaggerSec, 0, 600, next.queueStaggerSec);
  }
  if (['once', 'until_done'].includes(raw.defaultLoopMode)) next.defaultLoopMode = raw.defaultLoopMode;
  if (raw.defaultMaxCycles !== undefined) {
    next.defaultMaxCycles = clampInt(raw.defaultMaxCycles, 1, 20, next.defaultMaxCycles);
  }
  if (typeof raw.quietHoursEnabled === 'boolean') next.quietHoursEnabled = raw.quietHoursEnabled;
  if (raw.quietHoursStart !== undefined) next.quietHoursStart = sanitizeHhmm(raw.quietHoursStart, next.quietHoursStart);
  if (raw.quietHoursEnd !== undefined) next.quietHoursEnd = sanitizeHhmm(raw.quietHoursEnd, next.quietHoursEnd);
  if (typeof raw.gitGuardEnabled === 'boolean') next.gitGuardEnabled = raw.gitGuardEnabled;
  if (typeof raw.lowQuotaWarningEnabled === 'boolean') next.lowQuotaWarningEnabled = raw.lowQuotaWarningEnabled;
  if (raw.lowQuotaWarningPct !== undefined) {
    next.lowQuotaWarningPct = clampInt(raw.lowQuotaWarningPct, 5, 50, next.lowQuotaWarningPct);
  }
  if (typeof raw.keepAwakeOn5h === 'boolean') next.keepAwakeOn5h = raw.keepAwakeOn5h;
  if (typeof raw.notifyOnResume === 'boolean') next.notifyOnResume = raw.notifyOnResume;
  if (typeof raw.notifyOnArm === 'boolean') next.notifyOnArm = raw.notifyOnArm;
  if (typeof raw.webhookEnabled === 'boolean') next.webhookEnabled = raw.webhookEnabled;
  if (['auto', 'telegram', 'discord', 'slack', 'ntfy', 'generic'].includes(raw.webhookType)) {
    next.webhookType = raw.webhookType;
  }
  if (raw.webhookUrl !== undefined) next.webhookUrl = sanitizeWebhookUrl(raw.webhookUrl, next.webhookUrl);
  if (typeof raw.webhookTelegramChatId === 'string') {
    next.webhookTelegramChatId = raw.webhookTelegramChatId.replace(/[\r\n]+/g, '').trim().slice(0, 128);
  }
  if (['auto', 'en', 'ru'].includes(raw.language)) next.language = raw.language;
  if (typeof raw.showInlineCheckbox === 'boolean') next.showInlineCheckbox = raw.showInlineCheckbox;

  if (raw.resetWidget === true || raw.widget === null) {
    next.widget = { ...DEFAULT_WIDGET_SETTINGS };
    next.showBothTimersInline = true;
  } else if (raw.widget && typeof raw.widget === 'object') {
    next.widget = sanitizeWidgetSettings(raw.widget, next.widget);
    if (raw.widget.showChip5h !== undefined || raw.widget.showChipWeekly !== undefined) {
      next.showBothTimersInline = Boolean(next.widget.showChip5h || next.widget.showChipWeekly);
    }
  }

  if (typeof raw.showBothTimersInline === 'boolean') {
    next.showBothTimersInline = raw.showBothTimersInline;
    // Keep legacy showBothTimersInline in sync when granular chip flags weren't explicitly provided.
    const hasGranularChips = Boolean(
      raw.widget && typeof raw.widget === 'object' &&
      (raw.widget.showChip5h !== undefined || raw.widget.showChipWeekly !== undefined),
    );
    if (!hasGranularChips && raw.resetWidget !== true && raw.widget !== null) {
      next.widget = {
        ...next.widget,
        showChip5h: raw.showBothTimersInline,
        showChipWeekly: raw.showBothTimersInline,
      };
    }
  }

  return next;
}

function cloneSettings(s) {
  return { ...s, widget: { ...s.widget } };
}

export function createSettingsStore(options = {}) {
  const filePath = options.filePath || join(getStateDir(options.env), 'settings.json');
  let cache = null;

  function read() {
    try {
      const text = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      cache = sanitizeSettings(JSON.parse(text), DEFAULT_SETTINGS);
      return cloneSettings(cache);
    } catch {
      cache = cache || cloneSettings(DEFAULT_SETTINGS);
      return cloneSettings(cache);
    }
  }

  function update(patch = {}) {
    const current = read();
    const next = sanitizeSettings(patch, current);
    try {
      mkdirSync(dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
      renameSync(tmp, filePath);
      cache = next;
    } catch {}
    return cloneSettings(next);
  }

  return { filePath, read, update };
}
