import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { atomicWriteJsonSync } from './fs_utils.mjs';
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

export const WEBHOOK_EVENT_KEYS = Object.freeze([
  'resumed',
  'completed',
  'failed',
  'low_quota',
  'git_guard_paused',
  'armed',
]);

export const DEFAULT_WEBHOOK_EVENTS = Object.freeze({
  resumed: true,
  completed: true,
  failed: true,
  low_quota: true,
  git_guard_paused: true,
  armed: false,
});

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
  gracefulCheckpointEnabled: true,
  gracefulCheckpointPct: 5,
  gracefulCheckpointEtaMin: 3,
  keepAwakeOn5h: false,
  keepAwakeAcOnly: false,
  notifyOnResume: true,
  notifyOnArm: false,
  webhookEnabled: false,
  webhookType: 'auto', // 'auto' | 'telegram' | 'discord' | 'slack' | 'ntfy' | 'generic'
  webhookUrl: '',
  webhookTelegramChatId: '',
  webhookEvents: DEFAULT_WEBHOOK_EVENTS,
  language: 'auto', // 'auto' | 'en' | 'ru'
  showInlineCheckbox: true,
  showSidebarButton: true,
  showBothTimersInline: true,
  customPromptPresets: Object.freeze([]),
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

const MASKED_WEBHOOK_RE = /(?:^|\/|:|\?|&|=|@|#|\/bot)\*{3}(?:$|\/|:|\?|&|#|@)/i;

/**
 * Masks secret tokens, paths, credentials, and query parameter values inside a webhook URL
 * while keeping the scheme, host, and recognizable provider route structure visible.
 * Always parses and re-masks every component so partial `***` placeholders cannot bypass masking.
 * @param {unknown} rawUrl
 * @returns {string}
 */
export function maskWebhookUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return '***';
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return '***';
  }

  const host = parsed.host;
  const lowerHost = parsed.hostname.toLowerCase();
  const authPrefix = parsed.username || parsed.password ? '***@' : '';
  const rawPath = parsed.pathname || '/';

  let maskedPath = '/';
  if (lowerHost === 'api.telegram.org' || /^\/bot[^/]+/i.test(rawPath)) {
    maskedPath = rawPath.replace(/^(\/bot)[^/]+(\/.*)?$/i, (_m, prefix, tail) => {
      const safeTail = tail && /^\/sendMessage$/i.test(tail) ? tail : (tail ? '/***' : '');
      return `${prefix}***${safeTail}`;
    });
    if (maskedPath === rawPath && rawPath !== '/' && !/^\/bot\*{3}(?:\/(?:sendMessage|\*{3}))?$/i.test(rawPath)) {
      maskedPath = '/***';
    }
  } else if (/^\/api\/webhooks\/[^/]+/i.test(rawPath)) {
    const segs = rawPath.split('/').filter(Boolean);
    // e.g. /api/webhooks/<id>/<token> -> /api/webhooks/***/***
    maskedPath = segs.length >= 4 ? '/api/webhooks/***/***' : '/api/webhooks/***';
  } else if (lowerHost === 'hooks.slack.com' && /^\/services\//i.test(rawPath)) {
    maskedPath = '/services/***/***/***';
  } else if (rawPath && rawPath !== '/') {
    maskedPath = '/***';
  }

  let maskedQuery = '';
  if (parsed.search && parsed.search.length > 1) {
    const parts = [];
    for (const seg of parsed.search.slice(1).split('&')) {
      if (!seg) continue;
      const eqIdx = seg.indexOf('=');
      if (eqIdx <= 0) {
        // Bare query token without `=` (e.g. ?MY_SECRET_KEY) must be masked completely.
        parts.push('***');
      } else {
        const rawKey = seg.slice(0, eqIdx);
        let decodedKey = rawKey;
        try {
          decodedKey = decodeURIComponent(rawKey.replace(/\+/g, ' '));
        } catch {}
        parts.push(`${encodeURIComponent(decodedKey)}=***`);
      }
    }
    maskedQuery = parts.length ? `?${parts.join('&')}` : '?***';
  }

  const maskedHash = parsed.hash && parsed.hash.length > 1 ? '#***' : '';
  return `${parsed.protocol}//${authPrefix}${host}${maskedPath}${maskedQuery}${maskedHash}`;
}

/**
 * Checks whether a webhook URL string is a fully masked placeholder produced by maskWebhookUrl().
 * Real URLs that merely happen to contain `***` in one component are NOT treated as placeholders.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isMaskedWebhookUrl(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed === '***') return true;
  if (!MASKED_WEBHOOK_RE.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    return maskWebhookUrl(trimmed) === parsed.href;
  } catch {
    return false;
  }
}

/**
 * Returns a copy of settings safe to expose to MCP clients / LLM tools / exports,
 * masking secrets inside `webhookUrl` while indicating whether a URL is configured.
 * @param {Record<string, any> | null | undefined} settings
 * @returns {Record<string, any>}
 */
export function maskSettingsSecrets(settings) {
  if (!settings || typeof settings !== 'object') return {};
  const rawUrl = typeof settings.webhookUrl === 'string' ? settings.webhookUrl.trim() : '';
  return {
    ...settings,
    webhookUrl: maskWebhookUrl(rawUrl),
    webhookUrlConfigured: Boolean(rawUrl),
  };
}

function sanitizeWebhookUrl(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().slice(0, 1000);
  if (trimmed === '') return '';
  if (isMaskedWebhookUrl(trimmed)) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return trimmed;
  } catch {}
  return fallback;
}

export function sanitizeWebhookEvents(raw, base = DEFAULT_WEBHOOK_EVENTS) {
  const next = {
    ...DEFAULT_WEBHOOK_EVENTS,
    ...(base && typeof base === 'object' ? base : {}),
  };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const key of WEBHOOK_EVENT_KEYS) {
      if (typeof raw[key] === 'boolean') next[key] = raw[key];
    }
  }
  const clean = {};
  for (const key of WEBHOOK_EVENT_KEYS) {
    clean[key] = Boolean(next[key]);
  }
  return clean;
}

export function sanitizeCustomPromptPresets(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < raw.length && out.length < 20; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const label = String(item.label || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 40);
    const prompt = String(item.prompt || '').trim().slice(0, 2000);
    if (!label || !prompt) continue;
    let id = String(item.id || '')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 48);
    if (!id) id = `custom_${out.length + 1}`;
    if (seen.has(id)) {
      let suffix = 2;
      while (seen.has(`${id}_${suffix}`)) suffix++;
      id = `${id}_${suffix}`;
    }
    seen.add(id);
    out.push({ id, label, prompt });
  }
  return out;
}

export function sanitizeWidgetSettings(raw, base = DEFAULT_WIDGET_SETTINGS) {
  if (raw === null) return { ...DEFAULT_WIDGET_SETTINGS };

  /** @type {Record<string, any>} */
  const baseWidget = {
    ...DEFAULT_WIDGET_SETTINGS,
    ...(base && typeof base === 'object' ? base : {}),
  };
  /** @type {Record<string, any>} */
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
  /** @type {Record<string, any>} */
  const next = {
    ...DEFAULT_SETTINGS,
    ...base,
    webhookEvents: sanitizeWebhookEvents(undefined, base?.webhookEvents || DEFAULT_WEBHOOK_EVENTS),
    customPromptPresets: sanitizeCustomPromptPresets(base?.customPromptPresets || []),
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
  if (typeof raw.gracefulCheckpointEnabled === 'boolean') next.gracefulCheckpointEnabled = raw.gracefulCheckpointEnabled;
  if (raw.gracefulCheckpointPct !== undefined) {
    next.gracefulCheckpointPct = clampInt(raw.gracefulCheckpointPct, 1, 25, next.gracefulCheckpointPct);
  }
  if (raw.gracefulCheckpointEtaMin !== undefined) {
    next.gracefulCheckpointEtaMin = clampInt(raw.gracefulCheckpointEtaMin, 1, 30, next.gracefulCheckpointEtaMin);
  }
  if (typeof raw.keepAwakeOn5h === 'boolean') next.keepAwakeOn5h = raw.keepAwakeOn5h;
  if (typeof raw.keepAwakeAcOnly === 'boolean') next.keepAwakeAcOnly = raw.keepAwakeAcOnly;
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
  if (raw.webhookEvents && typeof raw.webhookEvents === 'object' && !Array.isArray(raw.webhookEvents)) {
    next.webhookEvents = sanitizeWebhookEvents(raw.webhookEvents, next.webhookEvents);
  }
  if (['auto', 'en', 'ru'].includes(raw.language)) next.language = raw.language;
  if (typeof raw.showInlineCheckbox === 'boolean') next.showInlineCheckbox = raw.showInlineCheckbox;
  if (typeof raw.showSidebarButton === 'boolean') next.showSidebarButton = raw.showSidebarButton;
  if (Array.isArray(raw.customPromptPresets)) {
    next.customPromptPresets = sanitizeCustomPromptPresets(raw.customPromptPresets);
  }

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
  return {
    ...s,
    webhookEvents: sanitizeWebhookEvents(s.webhookEvents, DEFAULT_WEBHOOK_EVENTS),
    customPromptPresets: Array.isArray(s.customPromptPresets)
      ? s.customPromptPresets.map(p => ({ ...p }))
      : [],
    widget: { ...s.widget },
  };
}

export function createSettingsStore(options = {}) {
  const filePath = options.filePath || join(getStateDir(options.env), 'settings.json');
  const readFileSyncImpl = options.readFileSyncImpl || readFileSync;
  const statSyncImpl = options.statSyncImpl || statSync;
  const writeJsonImpl = options.writeJsonImpl || atomicWriteJsonSync;
  const onError = options.onError || ((msg, err) => {
    try { console.error(msg, err?.message || err); } catch {}
  });

  let cache = null;
  let cachedMtimeMs = -1;
  let cachedSize = -1;
  let cachedMissing = false;

  function read() {
    try {
      const st = statSyncImpl(filePath, { throwIfNoEntry: false });
      if (!st || !st.isFile()) {
        cachedMissing = true;
        cachedMtimeMs = -1;
        cachedSize = -1;
        cache = cache || cloneSettings(DEFAULT_SETTINGS);
        return cloneSettings(cache);
      }
      if (cache && !cachedMissing && st.mtimeMs === cachedMtimeMs && st.size === cachedSize) {
        return cloneSettings(cache);
      }
      const text = readFileSyncImpl(filePath, 'utf8').replace(/^\uFEFF/, '');
      cache = sanitizeSettings(JSON.parse(text), DEFAULT_SETTINGS);
      cachedMtimeMs = st.mtimeMs;
      cachedSize = st.size;
      cachedMissing = false;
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
      writeJsonImpl(filePath, next);
      cache = next;
      cachedMissing = false;
      const st = statSyncImpl(filePath, { throwIfNoEntry: false });
      if (st?.isFile()) {
        cachedMtimeMs = st.mtimeMs;
        cachedSize = st.size;
      } else {
        cachedMtimeMs = -1;
        cachedSize = -1;
      }
    } catch (err) {
      onError('[quota-auto-resume] failed to save settings:', err);
    }
    return cloneSettings(next);
  }

  return { filePath, read, update };
}
