// CDP chat injector: mounts a native-styled Shadow DOM checkbox
// ("Auto resume task after quota refresh") directly into Antigravity's
// quota-limit message in the chat canvas (with composer-dock fallback).
// Uses MutationObserver + debounce to avoid expensive per-tick DOM/Fiber scans,
// shares widget/timer utilities via widget_shared.mjs, and uses an isolated
// namespace (`__agyQuotaAutoResume`) so it coexists cleanly with agy-capsule.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loopbackFetch } from './loopback_fetch.mjs';
import { DEFAULT_WIDGET_SETTINGS, WIDGET_DENSITY_VALUES, WIDGET_PRESETS } from './settings.mjs';
import { buildWidgetSharedScript } from './widget_shared.mjs';

const TICK_INTERVAL_MS = 800;
const INSTANCE_TS = Date.now();
const PORT_FILE =
  process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort')
    : process.platform === 'win32'
      ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort')
      : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Antigravity', 'DevToolsActivePort');

// ---------------------------------------------------------------------------
// Functions below are serialized into the Antigravity Electron renderer page.
// They must remain completely self-contained (using only bundled helpers).
// ---------------------------------------------------------------------------

export function classifyDomQuotaBanner(text, meta = {}) {
  const raw = String(text || '').trim();
  if (raw.length < 14 || raw.length > 1400) return { match: false, score: 0 };

  const quotaRe = /reached\s+(?:your|the)\s+(?:[\w-]+\s+){0,3}(?:quota|usage\s+limit|limit)|quota\s*(?:exceeded|reached|limit|exhausted|depleted)|out\s+of\s+quota|exhausted\s+(?:your\s+)?(?:capacity|quota|limit)|usage\s+limit\s+(?:reached|exceeded|hit)|(?:5[-\s]?hour|five[-\s]?hour|weekly|baseline|model)\s+(?:quota|limit|rate\s+limit)|resource_exhausted|rate\s*limit(?:ed)?\s*(?:exceeded|reached)?|лимит\s+квот|квота\s+исчерпан|配额已用尽|额度已用尽|配额不足|额度耗尽/i;
  if (!quotaRe.test(raw)) return { match: false, score: 0 };

  let score = 10;
  if (/(?:you(?:'ve|\s+have)\s+reached|quota\s*(?:exceeded|exhausted|depleted)|out\s+of\s+quota|resource_exhausted|достигнут\s+лимит\s+квот|квота\s+исчерпан|配额已用尽|额度已用尽)/i.test(raw)) {
    score += 15;
  }
  if (meta.hasErrorRoleOrTestId) score += 45;
  if (meta.hasActionButton) score += 30;
  if (meta.hasErrorStyleHint) score += 20;
  if (/(?:resets?|refresh(?:es)?|try\s+again|available|сброс|обнов|重置|恢复)\s*(?:in|at|after)?|ai\s+credits?|overage|5[-\s]?h(?:our)?|weekly/i.test(raw)) {
    score += 10;
  }
  if (raw.length <= 320) score += 5;

  return { match: true, score };
}

function readModelLabelFromView(view) {
  const trigger = view?.querySelector('button[data-testid="model-selector-trigger"]');
  if (!trigger) return '';
  return String(trigger.textContent || '').replace(/\s+/g, ' ').trim();
}

function readLastStepErrorFromFiber(conversationId) {
  if (!conversationId) return '';
  const rootEl = document.getElementById('root') || document.body?.firstElementChild;
  if (!rootEl) return '';
  const fiberKey = Object.keys(rootEl).find(k => k.startsWith('__reactContainer$') || k.startsWith('__reactFiber$'));
  if (!fiberKey) return '';

  const errText = value => {
    if (!value) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'object') {
      return String(value.userErrorMessage || value.message || value.error || '');
    }
    return '';
  };

  const container = rootEl[fiberKey];
  const seen = new WeakSet();
  const queue = [container?.stateNode?.current ?? container];
  for (let i = 0; i < queue.length && i < 5000; i++) {
    const fiber = queue[i];
    if (!fiber || seen.has(fiber)) continue;
    seen.add(fiber);
    const ts = fiber.memoizedProps?.trajectorySlice;
    if (ts?.conversationId === conversationId) {
      const msg = errText(ts.lastStepError);
      if (msg) return msg;
      if (Array.isArray(ts.stepsInSlice) && ts.stepsInSlice.length) {
        const lastStep = ts.stepsInSlice[ts.stepsInSlice.length - 1];
        const retryInfos = lastStep?.metadata?.retryInfos;
        if (Array.isArray(retryInfos) && retryInfos.length) {
          const retryMsg = errText(retryInfos[retryInfos.length - 1]?.error ?? retryInfos[retryInfos.length - 1]);
          if (retryMsg) return retryMsg;
        }
      }
    }
    if (fiber.child) queue.push(fiber.child);
    if (fiber.sibling) queue.push(fiber.sibling);
  }
  return '';
}

async function readRendererQuotaGroups(view) {
  const button = view?.querySelector('button[data-testid="model-selector-trigger"]')
    || document.querySelector('button[data-testid="model-selector-trigger"]');
  if (!button) return null;
  const key = Object.keys(button).find(k => k.startsWith('__reactFiber$'));
  let client = null;
  for (let f = key && button[key]; f && !client; f = f.return) {
    const props = f.memoizedProps;
    const candidates = [props?.value, props];
    for (let dep = f.dependencies?.firstContext; dep; dep = dep.next) candidates.push(dep.memoizedValue);
    client = candidates.find(v => typeof v?.retrieveUserQuotaSummary === 'function') || null;
  }
  if (!client) return null;
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 5000); });
  try {
    const reply = await Promise.race([client.retrieveUserQuotaSummary(), timeout]);
    const groups = reply?.response?.groups ?? reply?.groups;
    if (!Array.isArray(groups)) return null;
    // Strip protobuf instances & BigInt fields so CDP Runtime.evaluate(returnByValue: true) never fails.
    const normalized = groups.flatMap(g => {
      if (!g || typeof g !== 'object') return [];
      const buckets = (Array.isArray(g.buckets) ? g.buckets : []).flatMap(b => {
        if (!b || typeof b !== 'object') return [];
        const rawFrac = b.remaining?.case === 'remainingFraction' ? b.remaining.value : b.remainingFraction;
        const fraction = Number(rawFrac);
        if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) return [];
        let ms = NaN;
        if (typeof b.resetTime === 'string') {
          ms = Date.parse(b.resetTime);
        } else if (b.resetTime && typeof b.resetTime === 'object') {
          const sec = Number(b.resetTime.seconds);
          const nanos = Number(b.resetTime.nanos || 0);
          if (Number.isFinite(sec) && sec > 0) ms = sec * 1000 + (Number.isFinite(nanos) ? nanos / 1e6 : 0);
        }
        return [{
          window: String(b.window || ''),
          displayName: String(b.displayName || ''),
          remainingFraction: fraction,
          resetTime: Number.isFinite(ms) && ms > 0 && ms < 4e12 ? new Date(ms).toISOString() : null,
        }];
      });
      return buckets.length ? [{
        displayName: String(g.displayName || ''),
        description: String(g.description || ''),
        buckets,
      }] : [];
    });
    return normalized.length ? normalized : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function findConversationViews() {
  const results = [];
  const pathId = location.pathname.match(/\/c\/([0-9a-f-]{36})/i)?.[1] || '';
  const seen = new Set();

  for (const el of document.querySelectorAll('[data-testid="conversation-view"], [data-testid="side-question-tab-conversation"]')) {
    if (!el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true })) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 120) continue;
    const attrId = el.getAttribute('data-cascade-id') || '';
    const validAttr = /^[0-9a-f-]{36}$/i.test(attrId) ? attrId : '';
    const isSide = el.matches('[data-testid="side-question-tab-conversation"]');
    const convId = validAttr || (!isSide ? pathId : '');
    if (!convId || seen.has(convId + '|' + (isSide ? 'side' : 'main'))) continue;
    seen.add(convId + '|' + (isSide ? 'side' : 'main'));
    results.push({
      key: `${isSide ? 'side' : 'main'}:${convId}`,
      conversationId: convId,
      isSide,
      view: el,
      modelName: readModelLabelFromView(el),
    });
  }
  return results;
}

function findQuotaBannerAnchor(view, serverConfirmedQuotaError) {
  if (!view) return null;

  const ignoreClosest = [
    '[data-agy-auto-resume-host]',
    '[data-agy-capsule-main]',
    '#agy-capsule-host',
    '[data-testid="agent-input-box"]',
    '.agy-composer-footer',
    'pre',
    'code',
    'nav',
    'header',
  ].join(',');

  const userOrProseClosest = [
    '[data-testid*="user-message"]',
    '[data-role="user"]',
    '[data-message-author="user"]',
    '.prose',
    '.markdown-body',
    '[data-testid*="markdown"]',
  ].join(',');

  const errorSemanticRe = /error|quota|limit|warning|alert|banner|rate|overage|exhaust/i;
  const actionBtnRe = /retry|try\s+again|upgrade|switch\s+model|credits?|overage|settings|dismiss|повтор|настройк|обнов|重试|设置/i;

  const candidates = [];
  const viewRect = view.getBoundingClientRect();

  // Search block containers inside the conversation view.
  const elements = view.querySelectorAll('div, section, aside, article, [role="alert"]');
  for (const el of elements) {
    if (el.closest(ignoreClosest)) continue;
    if (el.childElementCount > 40) continue;
    if (!el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true })) continue;

    const r = el.getBoundingClientRect();
    if (r.width < 180 || r.height < 24 || r.height > 460) continue;
    if (r.height > viewRect.height * 0.65) continue;

    const testId = el.getAttribute('data-testid') || '';
    const role = el.getAttribute('role') || '';
    const cls = typeof el.className === 'string' ? el.className : '';
    const hasErrorRoleOrTestId = role === 'alert' || errorSemanticRe.test(testId);

    // Exclude ordinary user messages and markdown prose unless explicitly marked as alert/error.
    if (!hasErrorRoleOrTestId && el.closest(userOrProseClosest)) continue;

    const cloneText = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    const hasActionButton = Array.from(el.querySelectorAll('button, a')).some(btn =>
      actionBtnRe.test(String(btn.textContent || '').trim()),
    );
    const hasErrorStyleHint = /destructive|danger|error|warning|amber|red|yellow|orange|alert/i.test(cls);

    const check = classifyDomQuotaBanner(cloneText, {
      hasErrorRoleOrTestId,
      hasActionButton,
      hasErrorStyleHint,
    });
    if (!check.match) continue;

    const minScore = serverConfirmedQuotaError ? 20 : 45;
    if (check.score < minScore) continue;

    candidates.push({
      el,
      score: check.score,
      bottom: r.bottom,
      area: r.width * r.height,
      text: cloneText.slice(0, 320),
    });
  }

  if (!candidates.length) return null;

  // Prefer innermost matching card (remove ancestors that wrap another matching candidate).
  const leafCards = candidates.filter(c => !candidates.some(other => other !== c && c.el.contains(other.el)));
  const pool = leafCards.length ? leafCards : candidates;

  // Sort by closeness to the bottom of the transcript, then highest semantic score.
  pool.sort((a, b) => {
    const bottomDiff = b.bottom - a.bottom;
    if (Math.abs(bottomDiff) > 40) return bottomDiff;
    return b.score - a.score;
  });

  return pool[0];
}

function installAutoResumeRuntime(owner, hash, widgetMeta) {
  const prev = globalThis.__agyQuotaAutoResume;
  if (prev?.owner > owner) return 'superseded';
  prev?.dispose?.();

  const DEFAULTS = Object.assign({
    preset: 'default',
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
    showCountdown: true,
    showPulseDot: true,
    showStatusLine: true,
    showChip5h: true,
    showChipWeekly: true,
    showOptionsButton: true,
    placement: 'auto',
    visibilityMode: 'contextual',
    widgetLanguage: 'en',
    customLabel: '',
  }, widgetMeta?.defaults || {});
  const PRESETS = widgetMeta?.presets || {};
  const DENSITIES = widgetMeta?.densities || {};
  const META = { defaults: DEFAULTS, presets: PRESETS, densities: DENSITIES };
  const PRESET_KEYS = Object.keys(PRESETS.default || {});
  const FALLBACK_RESCAN_MS = 5000;
  const MUTATION_DEBOUNCE_MS = 180;
  const MUTATION_MAX_WAIT_MS = 1200;

  const I18N = {
    en: {
      defaultLabel: 'Auto resume task after quota refresh',
      options: 'Options',
      tabResume: 'Resume',
      tabStyle: 'Customize',
      reset: 'Reset',
      promptPlaceholder: 'Resume prompt (supports {lastTask})...',
      save: 'Save',
      resumeNow: 'Resume now',
      unpause: 'Continue',
      loopOnce: '1× Once',
      loopUntilDone: '∞ Loop',
      resuming: 'Resuming…',
      verifying: 'Verifying…',
      pausedBadge: 'Paused',
      resumingLine: 'Resuming task now…',
      verifyingLine: 'Reset reached — verifying quota refresh…',
      quietLine: end => `Quiet hours active — resumes after ${end || 'window'}`,
      queueBusyLine: 'Queued — waiting for previous chat to finish',
      queueStaggerLine: 'Queued — waiting stagger delay',
      weeklyBlockedLine: 'Weekly quota exhausted; waiting for weekly reset',
      gitBranchLine: (o, n) => `Paused: git branch changed (${o} → ${n})`,
      gitCommitsLine: (o, n) => `Paused: new git commits (${o} → ${n})`,
      standbyLine: grp => `Armed — will resume only if quota runs out${grp ? ` (${grp})` : ''}`,
      waitingTarget: (win, grp, clock) => `Waiting for ${win} reset${grp ? ` (${grp})` : ''} · ~${clock}`,
      waitingGeneric: grp => `Armed — waiting for quota refresh${grp ? ` (${grp})` : ''}`,
      idleTarget: (win, cd, clock, grp) => `${win} quota resets in ${cd} (~${clock})${grp ? ` · ${grp}` : ''}`,
      idleGeneric: grp => `Will track 5h & weekly quota refresh${grp ? ` (${grp})` : ''}`,
      resumedAt: clock => `✓ Auto-resumed after quota refresh at ${clock}`,
      dismiss: 'Dismiss',
      win5h: '5h',
      winWeekly: 'Weekly',
      winBoth: '5h + Weekly',
      winRate: 'Rate limit',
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
      promptPlaceholder: 'Промпт продолжения (поддерживает {lastTask})...',
      save: 'Сохранить',
      resumeNow: 'Запустить',
      unpause: 'Продолжить',
      loopOnce: '1× Раз',
      loopUntilDone: '∞ Цикл',
      resuming: 'Запуск…',
      verifying: 'Проверка…',
      pausedBadge: 'Пауза',
      resumingLine: 'Возобновляю задачу…',
      verifyingLine: 'Сброс достигнут — проверяю обновление квоты…',
      quietLine: end => `Окно тишины — запуск после ${end || 'окончания'}`,
      queueBusyLine: 'В очереди — ждёт завершения предыдущего чата',
      queueStaggerLine: 'В очереди — пауза между запусками',
      weeklyBlockedLine: 'Недельная квота исчерпана; ожидание недельного сброса',
      gitBranchLine: (o, n) => `Пауза: сменилась git-ветка (${o} → ${n})`,
      gitCommitsLine: (o, n) => `Пауза: появились новые коммиты (${o} → ${n})`,
      standbyLine: grp => `Включено — сработает только при лимите${grp ? ` (${grp})` : ''}`,
      waitingTarget: (win, grp, clock) => `Ожидание сброса (${win})${grp ? ` · ${grp}` : ''} · ~${clock}`,
      waitingGeneric: grp => `Включено — ожидание обновления квоты${grp ? ` (${grp})` : ''}`,
      idleTarget: (win, cd, clock, grp) => `Сброс квоты (${win}) через ${cd} (~${clock})${grp ? ` · ${grp}` : ''}`,
      idleGeneric: grp => `Отслеживание 5ч и недельной квоты${grp ? ` (${grp})` : ''}`,
      resumedAt: clock => `✓ Возобновлено после сброса квоты в ${clock}`,
      dismiss: 'Скрыть',
      win5h: '5ч',
      winWeekly: 'нед.',
      winBoth: '5ч + нед.',
      winRate: 'лимит',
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

  let disposed = false;
  let nextActionId = 1;
  const pendingActions = [];
  const serverStateByConv = new Map(); // conversationId -> state payload pushed from sidecar
  const optimisticArmed = new Map(); // conversationId -> { armed, untilMs }
  const optimisticLoop = new Map(); // conversationId -> { loopMode, untilMs }
  const optimisticPrompt = new Map(); // conversationId -> { prompt, untilMs }
  const dismissedResumed = new Set(); // conversationId + finishedAtMs
  const mounts = new Map(); // paneKey -> { host, card, mode, anchor, expanded, drawerTab, draftPrompt, conversationId, styleSig, renderedSig, listenersWired, lastPresetLang }
  let optimisticWidget = null; // { values, untilMs }
  let pendingWidgetPatch = null;
  let widgetFlushTimer = null;
  let cachedRendererQuota = null;
  let lastQuotaReadMs = 0;
  let readingQuota = false;

  // MutationObserver-driven DOM scan state (trailing debounce + max-wait cap)
  let domDirty = true;
  let firstDirtyAtMs = 0;
  let lastDomScanMs = 0;
  let lastPathname = typeof location !== 'undefined' ? location.pathname : '';
  let cachedScan = { entries: [], paneSnapshots: [] };
  let scanDebounceTimer = null;
  let scanCount = 0;

  function getEffectiveWidget(viewState) {
    const nowMs = Date.now();
    if (optimisticWidget && optimisticWidget.untilMs > nowMs) {
      return optimisticWidget.values;
    }
    const base = Object.assign({}, DEFAULTS, viewState?.widget || {});
    if (viewState?.showBothTimersInline === false && !viewState?.widget) {
      base.showChip5h = false;
      base.showChipWeekly = false;
    }
    return base;
  }

  function queueAction(action) {
    const id = nextActionId++;
    pendingActions.push({ id, ts: Date.now(), ...action });
    return id;
  }

  function flushPendingWidgetPatch() {
    if (widgetFlushTimer) {
      clearTimeout(widgetFlushTimer);
      widgetFlushTimer = null;
    }
    if (!pendingWidgetPatch) return;
    const patch = pendingWidgetPatch;
    pendingWidgetPatch = null;
    queueAction({ type: 'update_widget', widget: patch });
  }

  function applyLocalWidgetPatch(convId, patch, immediate = false) {
    const current = getEffectiveWidget(serverStateByConv.get(convId));
    const next = mergeWidgetPatch(current, patch, META);
    optimisticWidget = { values: next, untilMs: Date.now() + 3500 };
    const mergedPending = Object.assign({}, pendingWidgetPatch || {});
    if (patch.preset && PRESETS[patch.preset]) {
      for (const k of PRESET_KEYS) delete mergedPending[k];
    }
    if (patch.density && DENSITIES[patch.density] && patch.paddingY === undefined && patch.paddingX === undefined && patch.fontSize === undefined) {
      delete mergedPending.paddingY;
      delete mergedPending.paddingX;
      delete mergedPending.fontSize;
    }
    pendingWidgetPatch = Object.assign(mergedPending, patch);
    if (immediate) {
      flushPendingWidgetPatch();
    } else {
      if (widgetFlushTimer) clearTimeout(widgetFlushTimer);
      widgetFlushTimer = setTimeout(flushPendingWidgetPatch, 140);
    }
    reconcileMounts(true);
  }

  function resetLocalWidget() {
    if (widgetFlushTimer) {
      clearTimeout(widgetFlushTimer);
      widgetFlushTimer = null;
    }
    pendingWidgetPatch = null;
    optimisticWidget = { values: Object.assign({}, DEFAULTS), untilMs: Date.now() + 3500 };
    queueAction({ type: 'reset_widget' });
    reconcileMounts(true);
  }

  const WIDGET_CSS = `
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

  function applyWidgetStyle(m, cfg) {
    const styleSig = JSON.stringify([
      cfg.accentColor, cfg.bgColor, cfg.bgOpacity, cfg.armedTint,
      cfg.borderOpacity, cfg.borderWidth, cfg.blurPx, cfg.borderRadius,
      cfg.layout, cfg.density, cfg.fontSize, cfg.paddingY, cfg.paddingX,
      cfg.maxWidthPct, cfg.align, cfg.preset,
    ]);
    if (m.styleSig === styleSig) return;
    m.styleSig = styleSig;
    applyWidgetCssVars(m.host, m.card, cfg, '--qar-');
  }

  function removeMount(paneKey) {
    const m = mounts.get(paneKey);
    if (!m) return;
    try { m.host.remove(); } catch {}
    mounts.delete(paneKey);
  }

  function placeHost(host, anchorEl, mode) {
    if (mode === 'banner-inside') {
      anchorEl.appendChild(host);
    } else if (mode === 'banner-after' || mode === 'composer-below') {
      anchorEl.insertAdjacentElement('afterend', host);
    } else {
      anchorEl.insertAdjacentElement('beforebegin', host);
    }
  }

  function ensureMount(paneKey, anchorEl, mode, conversationId) {
    let m = mounts.get(paneKey);
    if (m && m.host.isConnected && m.anchor === anchorEl && m.mode === mode && m.conversationId === conversationId) {
      return m;
    }
    // Relocate existing host cleanly when switching placement mode on the same conversation so drawer state stays intact.
    if (m && m.conversationId === conversationId) {
      m.anchor = anchorEl;
      m.mode = mode;
      m.host.setAttribute('data-mount-mode', mode);
      placeHost(m.host, anchorEl, mode);
      return m;
    }
    removeMount(paneKey);

    const host = document.createElement('div');
    host.setAttribute('data-agy-auto-resume-host', paneKey);
    host.setAttribute('data-agy-auto-resume-ver', '3');
    host.setAttribute('data-mount-mode', mode);
    host.setAttribute('translate', 'no');

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = WIDGET_CSS;
    const card = document.createElement('div');
    card.className = 'qar-card';
    shadow.append(style, card);

    placeHost(host, anchorEl, mode);

    m = {
      host,
      card,
      anchor: anchorEl,
      mode,
      conversationId,
      expanded: false,
      drawerTab: 'resume',
      draftPrompt: '',
      styleSig: '',
      renderedSig: '',
      listenersWired: false,
      lastPresetLang: '',
    };
    mounts.set(paneKey, m);
    return m;
  }

  function renderWidget(m, viewState, nowMs) {
    const convId = m.conversationId;
    const cfg = getEffectiveWidget(viewState);
    const lang = resolveWidgetLang(cfg, viewState.language);
    const tr = I18N[lang] || I18N.en;
    applyWidgetStyle(m, cfg);

    const opt = optimisticArmed.get(convId);
    const isArmed = opt && opt.untilMs > nowMs ? opt.armed : Boolean(viewState.isArmed);
    const task = viewState.task || null;
    const recent = viewState.recentHistory || null;

    // Show compact resumed confirmation badge if task was just auto-resumed and no new quota error occurred.
    if (!isArmed && !viewState.hasQuotaError && recent?.status === 'resumed') {
      const dismissKey = `${convId}:${recent.finishedAtMs}`;
      if (!dismissedResumed.has(dismissKey)) {
        const clock = formatLocalResetClock(recent.finishedAtMs, nowMs, lang);
        const sig = `resumed:${dismissKey}:${clock}:${lang}`;
        if (m.renderedSig === sig) return;
        m.renderedSig = sig;
        m.listenersWired = false;
        m.card.dataset.armed = 'false';
        m.card.dataset.status = 'resumed';
        m.card.innerHTML = '';
        const row = document.createElement('div');
        row.className = 'qar-resumed-row';
        const label = document.createElement('span');
        label.textContent = tr.resumedAt(clock);
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'qar-btn';
        closeBtn.textContent = tr.dismiss;
        closeBtn.addEventListener('click', () => {
          dismissedResumed.add(dismissKey);
          if (getEffectiveWidget(serverStateByConv.get(convId)).visibilityMode === 'always') {
            m.renderedSig = '';
            reconcileMounts(true);
          } else {
            removeMount(m.host.getAttribute('data-agy-auto-resume-host'));
          }
        });
        row.append(label, closeBtn);
        m.card.append(row);
        return;
      } else if (cfg.visibilityMode !== 'always') {
        removeMount(m.host.getAttribute('data-agy-auto-resume-host'));
        return;
      }
    }

    const hasLimitNow = Boolean(viewState.hasQuotaError || viewState.groupExhausted);
    const status = task?.status || (isArmed ? (hasLimitNow ? 'waiting' : 'standby') : 'idle');
    const isPaused = status === 'paused';
    const optLoop = optimisticLoop.get(convId);
    const loopMode = (optLoop && optLoop.untilMs > nowMs ? optLoop.loopMode : null) || task?.loopMode || viewState.defaultLoopMode || 'once';
    const maxCycles = task?.maxCycles || viewState.defaultMaxCycles || 3;
    const cyclesCompleted = task?.cyclesCompleted || 0;
    const targetResetAtMs = viewState.targetResetAtMs || null;
    const countdown = targetResetAtMs ? formatCountdown(targetResetAtMs, nowMs, lang) : '';
    const clock = targetResetAtMs ? formatLocalResetClock(targetResetAtMs, nowMs, lang) : '';
    const groupShort = viewState.matchedGroup?.shortName || task?.quotaGroupShort || '';
    const blockingWindow = viewState.blockingWindow || '5h';
    const b5 = viewState.bucket5h || null;
    const bW = viewState.bucketWeekly || null;
    const optPrompt = optimisticPrompt.get(convId);
    const serverPrompt = task?.resumePrompt || viewState.defaultResumePrompt || 'Continue from where you left off.';
    const currentPrompt = m.draftPrompt || (optPrompt && optPrompt.untilMs > nowMs ? optPrompt.prompt : serverPrompt);

    const localizeTaskNote = t => {
      if (!t) return '';
      if (t.waitReason === 'git_changed' && t.gitWarning) {
        if (t.gitWarning.reason === 'branch_changed') {
          return tr.gitBranchLine(t.gitWarning.oldBranch || '?', t.gitWarning.newBranch || '?');
        }
        return tr.gitCommitsLine(String(t.gitWarning.oldCommit || '').slice(0, 7), String(t.gitWarning.newCommit || '').slice(0, 7));
      }
      if (t.waitReason === 'quiet_hours') {
        const endMatch = /(\d{2}:\d{2})/.exec(t.statusNote || '');
        return tr.quietLine(endMatch?.[1] || '');
      }
      if (t.waitReason === 'queue_busy') return tr.queueBusyLine;
      if (t.waitReason === 'queue_stagger') return tr.queueStaggerLine;
      if (t.waitReason === 'weekly_blocked') return tr.weeklyBlockedLine;
      return t.statusNote || '';
    };

    const windowLabel =
      blockingWindow === 'both'
        ? tr.winBoth
        : blockingWindow === 'weekly'
          ? tr.winWeekly
          : blockingWindow === 'rate_limit'
            ? tr.winRate
            : tr.win5h;

    const localizedNote = localizeTaskNote(task);
    let statusLine = '';
    if (isPaused) {
      statusLine = localizedNote || tr.pausedBadge;
    } else if (status === 'resuming') {
      statusLine = tr.resumingLine;
    } else if (status === 'verifying') {
      statusLine = tr.verifyingLine;
    } else if (status === 'standby') {
      statusLine = tr.standbyLine(groupShort);
    } else if (isArmed) {
      statusLine = localizedNote
        ? localizedNote
        : targetResetAtMs
          ? tr.waitingTarget(windowLabel, groupShort, clock)
          : tr.waitingGeneric(groupShort);
    } else {
      statusLine = targetResetAtMs
        ? tr.idleTarget(windowLabel, countdown, clock, groupShort)
        : tr.idleGeneric(groupShort);
    }

    const labelText = cfg.customLabel || tr.defaultLabel;
    const sig = JSON.stringify([
      isArmed, status, loopMode, maxCycles, cyclesCompleted, countdown, clock, statusLine, m.expanded, m.drawerTab, lang, labelText,
      b5?.remainingPct, b5?.resetAtMs ? Math.floor((b5.resetAtMs - nowMs) / 1000) : null,
      bW?.remainingPct, bW?.resetAtMs ? Math.floor((bW.resetAtMs - nowMs) / 60000) : null,
      cfg.preset, cfg.accentColor, cfg.bgColor, cfg.bgOpacity, cfg.borderOpacity, cfg.blurPx,
      cfg.borderRadius, cfg.layout, cfg.density, cfg.fontSize, cfg.maxWidthPct, cfg.align,
      cfg.showCountdown, cfg.showPulseDot, cfg.showStatusLine, cfg.showChip5h, cfg.showChipWeekly,
      cfg.showOptionsButton, cfg.placement, cfg.visibilityMode, cfg.widgetLanguage,
    ]);
    if (m.renderedSig === sig) return;
    m.renderedSig = sig;

    m.card.dataset.armed = String(isArmed);
    m.card.dataset.status = status;

    // Build stable DOM once, then patch text/state so inputs/sliders/focus are never disrupted.
    if (!m.listenersWired || !m.card.querySelector('[data-qar="checkbox"]')) {
      m.listenersWired = true;
      m.lastPresetLang = '';
      const swatchHtml = ACCENT_SWATCHES.map(hex =>
        `<button type="button" class="qar-swatch" data-qar-accent="${hex}" style="background:${hex}" title="${hex}"></button>`,
      ).join('');
      m.card.innerHTML = `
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

      const cb = m.card.querySelector('[data-qar="checkbox"]');
      const drawerBtn = m.card.querySelector('[data-qar="toggle-drawer"]');
      const promptInput = m.card.querySelector('[data-qar="prompt-input"]');
      const loopBtn = m.card.querySelector('[data-qar="toggle-loop"]');
      const saveBtn = m.card.querySelector('[data-qar="save-prompt"]');
      const resumeNowBtn = m.card.querySelector('[data-qar="resume-now"]');
      const unpauseBtn = m.card.querySelector('[data-qar="unpause-btn"]');
      const resetStyleBtn = m.card.querySelector('[data-qar="reset-style"]');

      cb.addEventListener('change', () => {
        const checked = cb.checked;
        optimisticArmed.set(convId, { armed: checked, untilMs: Date.now() + 4000 });
        if (checked) {
          queueAction({
            type: 'arm',
            conversationId: convId,
            modelName: m.lastModelName || '',
            resumePrompt: m.draftPrompt || undefined,
          });
        } else {
          queueAction({ type: 'disarm', conversationId: convId });
        }
        renderMountedWidgets(Date.now());
      });

      drawerBtn.addEventListener('click', () => {
        m.expanded = !m.expanded;
        m.renderedSig = '';
        renderMountedWidgets(Date.now());
      });

      for (const tabBtn of m.card.querySelectorAll('[data-qar-dtab]')) {
        tabBtn.addEventListener('click', () => {
          m.drawerTab = tabBtn.getAttribute('data-qar-dtab') || 'resume';
          m.renderedSig = '';
          renderMountedWidgets(Date.now());
        });
      }

      promptInput.addEventListener('input', () => {
        m.draftPrompt = promptInput.value;
      });

      loopBtn.addEventListener('click', () => {
        const st = serverStateByConv.get(convId);
        const optL = optimisticLoop.get(convId);
        const curMode = (optL && optL.untilMs > Date.now() ? optL.loopMode : null) || st?.task?.loopMode || st?.defaultLoopMode || 'once';
        const nextMode = curMode === 'until_done' ? 'once' : 'until_done';
        optimisticLoop.set(convId, { loopMode: nextMode, untilMs: Date.now() + 4000 });
        if (st?.task) {
          queueAction({ type: 'toggle_loop', conversationId: convId, loopMode: nextMode });
        } else {
          optimisticArmed.set(convId, { armed: true, untilMs: Date.now() + 4000 });
          queueAction({
            type: 'arm',
            conversationId: convId,
            modelName: m.lastModelName || '',
            resumePrompt: m.draftPrompt || undefined,
            loopMode: nextMode,
          });
        }
        m.renderedSig = '';
        renderMountedWidgets(Date.now());
      });

      saveBtn.addEventListener('click', () => {
        const text = promptInput.value.trim();
        if (!text) return;
        m.draftPrompt = '';
        optimisticPrompt.set(convId, { prompt: text, untilMs: Date.now() + 4000 });
        queueAction({ type: 'update_prompt', conversationId: convId, resumePrompt: text });
        m.expanded = false;
        m.renderedSig = '';
        renderMountedWidgets(Date.now());
      });

      resumeNowBtn.addEventListener('click', () => {
        queueAction({ type: 'resume_now', conversationId: convId });
      });

      unpauseBtn.addEventListener('click', () => {
        queueAction({ type: 'unpause', conversationId: convId });
      });

      resetStyleBtn.addEventListener('click', () => {
        resetLocalWidget();
      });

      for (const btn of m.card.querySelectorAll('[data-qar-preset]')) {
        btn.addEventListener('click', () => {
          applyLocalWidgetPatch(convId, { preset: btn.getAttribute('data-qar-preset') }, true);
        });
      }
      for (const btn of m.card.querySelectorAll('[data-qar-layout]')) {
        btn.addEventListener('click', () => {
          applyLocalWidgetPatch(convId, { layout: btn.getAttribute('data-qar-layout') }, true);
        });
      }
      for (const btn of m.card.querySelectorAll('[data-qar-density]')) {
        btn.addEventListener('click', () => {
          applyLocalWidgetPatch(convId, { density: btn.getAttribute('data-qar-density') }, true);
        });
      }
      for (const btn of m.card.querySelectorAll('[data-qar-accent]')) {
        btn.addEventListener('click', () => {
          applyLocalWidgetPatch(convId, { accentColor: btn.getAttribute('data-qar-accent') }, true);
        });
      }
      const accentPicker = m.card.querySelector('[data-qar="accent-picker"]');
      accentPicker.addEventListener('input', () => {
        applyLocalWidgetPatch(convId, { accentColor: accentPicker.value }, false);
      });
      accentPicker.addEventListener('change', () => {
        applyLocalWidgetPatch(convId, { accentColor: accentPicker.value }, true);
      });
      for (const btn of m.card.querySelectorAll('[data-qar-bg]')) {
        btn.addEventListener('click', () => {
          applyLocalWidgetPatch(convId, { bgColor: btn.getAttribute('data-qar-bg') || '' }, true);
        });
      }
      const bgPicker = m.card.querySelector('[data-qar="bg-picker"]');
      bgPicker.addEventListener('input', () => {
        applyLocalWidgetPatch(convId, { bgColor: bgPicker.value }, false);
      });
      bgPicker.addEventListener('change', () => {
        applyLocalWidgetPatch(convId, { bgColor: bgPicker.value }, true);
      });

      for (const rng of m.card.querySelectorAll('[data-qar-range]')) {
        const key = rng.getAttribute('data-qar-range');
        rng.addEventListener('input', () => {
          applyLocalWidgetPatch(convId, { [key]: Number(rng.value) }, false);
        });
        rng.addEventListener('change', () => {
          applyLocalWidgetPatch(convId, { [key]: Number(rng.value) }, true);
        });
      }

      for (const btn of m.card.querySelectorAll('[data-qar-toggle]')) {
        const key = btn.getAttribute('data-qar-toggle');
        btn.addEventListener('click', () => {
          const cur = getEffectiveWidget(serverStateByConv.get(convId));
          applyLocalWidgetPatch(convId, { [key]: !cur[key] }, true);
        });
      }

      for (const btn of m.card.querySelectorAll('[data-qar-vis]')) {
        btn.addEventListener('click', () => {
          applyLocalWidgetPatch(convId, { visibilityMode: btn.getAttribute('data-qar-vis') }, true);
        });
      }
      for (const btn of m.card.querySelectorAll('[data-qar-place]')) {
        btn.addEventListener('click', () => {
          applyLocalWidgetPatch(convId, { placement: btn.getAttribute('data-qar-place') }, true);
        });
      }
      for (const btn of m.card.querySelectorAll('[data-qar-lang]')) {
        btn.addEventListener('click', () => {
          applyLocalWidgetPatch(convId, { widgetLanguage: btn.getAttribute('data-qar-lang') }, true);
        });
      }
    }

    const activeEl = m.card.getRootNode().activeElement;
    const cb = m.card.querySelector('[data-qar="checkbox"]');
    if (cb.checked !== isArmed) cb.checked = isArmed;
    m.card.querySelector('[data-qar="label-text"]').textContent = labelText;

    const cdWrap = m.card.querySelector('[data-qar="countdown"]');
    const cdDot = m.card.querySelector('[data-qar="countdown-dot"]');
    const cdText = m.card.querySelector('[data-qar="countdown-text"]');
    const showCd = Boolean(
      cfg.showCountdown &&
      isArmed &&
      status !== 'standby' &&
      (countdown || status === 'verifying' || status === 'resuming' || isPaused),
    );
    cdWrap.hidden = !showCd;
    cdWrap.dataset.paused = String(isPaused);
    cdDot.hidden = !cfg.showPulseDot || isPaused;
    if (showCd) {
      cdText.textContent = isPaused
        ? tr.pausedBadge
        : status === 'resuming'
          ? tr.resuming
          : status === 'verifying'
            ? tr.verifying
            : countdown;
    }

    const unpauseBtn = m.card.querySelector('[data-qar="unpause-btn"]');
    unpauseBtn.hidden = !isPaused;
    unpauseBtn.textContent = tr.unpause;

    const drawerBtn = m.card.querySelector('[data-qar="toggle-drawer"]');
    drawerBtn.hidden = !cfg.showOptionsButton;
    drawerBtn.textContent = `${tr.options} ${m.expanded ? '▴' : '▾'}`;

    const statusEl = m.card.querySelector('[data-qar="status-line"]');
    statusEl.hidden = !cfg.showStatusLine;
    statusEl.textContent = statusLine;

    const chipLoop = m.card.querySelector('[data-qar="chip-loop"]');
    const showLoopChip = Boolean(isArmed && loopMode === 'until_done');
    chipLoop.hidden = !showLoopChip;
    if (showLoopChip) {
      chipLoop.textContent = `∞ ${cyclesCompleted}/${maxCycles}`;
    }

    const chip5h = m.card.querySelector('[data-qar="chip-5h"]');
    const show5h = Boolean(cfg.showChip5h && b5);
    if (show5h) {
      chip5h.hidden = false;
      chip5h.dataset.exhausted = String(Boolean(b5.exhausted));
      const r5 = b5.resetAtMs ? formatCountdown(b5.resetAtMs, nowMs, lang) : '';
      chip5h.textContent = `${tr.chip5h}: ${b5.remainingPct}%${r5 ? ` · ${r5}` : ''}`;
    } else {
      chip5h.hidden = true;
    }

    const chipW = m.card.querySelector('[data-qar="chip-weekly"]');
    const showW = Boolean(cfg.showChipWeekly && bW);
    if (showW) {
      chipW.hidden = false;
      chipW.dataset.exhausted = String(Boolean(bW.exhausted));
      const rW = bW.resetAtMs ? formatCountdown(bW.resetAtMs, nowMs, lang) : '';
      chipW.textContent = `${tr.chipWeekly}: ${bW.remainingPct}%${rW ? ` · ${rW}` : ''}`;
    } else {
      chipW.hidden = true;
    }

    const metaEl = m.card.querySelector('[data-qar="meta"]');
    metaEl.hidden = !(cfg.showStatusLine || showLoopChip || show5h || showW);

    const drawer = m.card.querySelector('[data-qar="drawer"]');
    drawer.hidden = !m.expanded || !cfg.showOptionsButton;
    if (!drawer.hidden) {
      const resumeTabBtn = m.card.querySelector('[data-qar-dtab="resume"]');
      const styleTabBtn = m.card.querySelector('[data-qar-dtab="style"]');
      resumeTabBtn.textContent = tr.tabResume;
      styleTabBtn.textContent = tr.tabStyle;
      resumeTabBtn.classList.toggle('active', m.drawerTab !== 'style');
      styleTabBtn.classList.toggle('active', m.drawerTab === 'style');

      m.card.querySelector('[data-qar-pane="resume"]').hidden = m.drawerTab === 'style';
      m.card.querySelector('[data-qar-pane="style"]').hidden = m.drawerTab !== 'style';

      const resetBtn = m.card.querySelector('[data-qar="reset-style"]');
      resetBtn.hidden = m.drawerTab !== 'style';
      resetBtn.textContent = `↺ ${tr.reset}`;

      const promptInput = m.card.querySelector('[data-qar="prompt-input"]');
      promptInput.placeholder = tr.promptPlaceholder;
      if (document.activeElement !== promptInput && activeEl !== promptInput) {
        if (promptInput.value !== currentPrompt) promptInput.value = currentPrompt;
      }

      const loopBtn = m.card.querySelector('[data-qar="toggle-loop"]');
      loopBtn.textContent = loopMode === 'until_done' ? `${tr.loopUntilDone} (${maxCycles})` : tr.loopOnce;
      loopBtn.classList.toggle('active', loopMode === 'until_done');

      m.card.querySelector('[data-qar="save-prompt"]').textContent = tr.save;
      m.card.querySelector('[data-qar="resume-now"]').textContent = tr.resumeNow;

      const presetsWrap = m.card.querySelector('[data-qar="prompt-presets"]');
      if (presetsWrap && m.lastPresetLang !== lang) {
        m.lastPresetLang = lang;
        presetsWrap.innerHTML = '';
        const list = PROMPT_PRESETS[lang] || PROMPT_PRESETS.en;
        for (const item of list) {
          const pill = document.createElement('button');
          pill.type = 'button';
          pill.className = 'qar-pill';
          pill.textContent = item.label;
          pill.addEventListener('click', () => {
            m.draftPrompt = '';
            optimisticPrompt.set(convId, { prompt: item.prompt, untilMs: Date.now() + 4000 });
            promptInput.value = item.prompt;
            queueAction({ type: 'update_prompt', conversationId: convId, resumePrompt: item.prompt });
          });
          presetsWrap.append(pill);
        }
      }

      if (m.drawerTab === 'style') {
        const setLbl = (k, v) => {
          const el = m.card.querySelector(`[data-qar-lbl="${k}"]`);
          if (el && el.textContent !== v) el.textContent = v;
        };
        setLbl('preset', tr.preset);
        setLbl('layout', tr.layout);
        setLbl('accent', tr.accent);
        setLbl('bg', tr.bg);
        setLbl('opacity', tr.opacity);
        setLbl('border', tr.border);
        setLbl('radius', tr.radius);
        setLbl('font', tr.font);
        setLbl('width', tr.width);
        setLbl('blur', tr.blur);
        setLbl('elements', tr.elements);
        setLbl('display', tr.display);

        for (const btn of m.card.querySelectorAll('[data-qar-preset]')) {
          btn.classList.toggle('active', btn.getAttribute('data-qar-preset') === cfg.preset);
        }
        const layStd = m.card.querySelector('[data-qar-layout="standard"]');
        const layInl = m.card.querySelector('[data-qar-layout="inline"]');
        layStd.textContent = tr.twoRows;
        layInl.textContent = tr.oneRow;
        layStd.classList.toggle('active', cfg.layout === 'standard');
        layInl.classList.toggle('active', cfg.layout === 'inline');

        for (const [k, txt] of [['compact', tr.compact], ['normal', tr.normal], ['cozy', tr.cozy]]) {
          const b = m.card.querySelector(`[data-qar-density="${k}"]`);
          b.textContent = txt;
          b.classList.toggle('active', cfg.density === k);
        }

        const isSwatch = ACCENT_SWATCHES.includes(cfg.accentColor);
        for (const sw of m.card.querySelectorAll('[data-qar-accent]')) {
          sw.classList.toggle('active', sw.getAttribute('data-qar-accent') === cfg.accentColor);
        }
        const accWrap = m.card.querySelector('[data-qar="accent-pick-wrap"]');
        const accPicker = m.card.querySelector('[data-qar="accent-picker"]');
        accWrap.classList.toggle('active', !isSwatch);
        accWrap.style.background = !isSwatch ? cfg.accentColor : 'transparent';
        accWrap.style.color = !isSwatch ? computeCheckInk(cfg.accentColor) : '';
        if (activeEl !== accPicker) accPicker.value = cfg.accentColor || '#38bdf8';

        const bgAutoBtn = m.card.querySelector('[data-qar-bg=""]');
        const bgOledBtn = m.card.querySelector('[data-qar-bg="#050507"]');
        bgAutoBtn.textContent = tr.bgAuto;
        bgAutoBtn.classList.toggle('active', !cfg.bgColor);
        bgOledBtn.classList.toggle('active', cfg.bgColor === '#050507');
        const bgWrap = m.card.querySelector('[data-qar="bg-pick-wrap"]');
        const bgPicker = m.card.querySelector('[data-qar="bg-picker"]');
        const isCustomBg = Boolean(cfg.bgColor && cfg.bgColor !== '#050507');
        bgWrap.classList.toggle('active', isCustomBg);
        bgWrap.style.background = isCustomBg ? cfg.bgColor : 'transparent';
        bgWrap.style.color = isCustomBg ? computeCheckInk(cfg.bgColor) : '';
        if (activeEl !== bgPicker) bgPicker.value = cfg.bgColor || '#18181b';

        const units = { bgOpacity: '%', borderOpacity: '%', borderRadius: 'px', fontSize: 'px', maxWidthPct: '%', blurPx: 'px' };
        for (const rng of m.card.querySelectorAll('[data-qar-range]')) {
          const key = rng.getAttribute('data-qar-range');
          if (activeEl !== rng) rng.value = String(cfg[key]);
          const valEl = m.card.querySelector(`[data-qar-val="${key}"]`);
          if (valEl) valEl.textContent = `${cfg[key]}${units[key] || ''}`;
        }

        for (const [k, txt] of [
          ['showCountdown', tr.elTimer],
          ['showPulseDot', tr.elDot],
          ['showStatusLine', tr.elStatus],
          ['showChip5h', tr.el5h],
          ['showChipWeekly', tr.elWeekly],
        ]) {
          const b = m.card.querySelector(`[data-qar-toggle="${k}"]`);
          b.textContent = txt;
          b.classList.toggle('active', Boolean(cfg[k]));
        }

        const visCtx = m.card.querySelector('[data-qar-vis="contextual"]');
        const visAll = m.card.querySelector('[data-qar-vis="always"]');
        visCtx.textContent = tr.showOnLimit;
        visAll.textContent = tr.showAlways;
        visCtx.classList.toggle('active', cfg.visibilityMode === 'contextual');
        visAll.classList.toggle('active', cfg.visibilityMode === 'always');

        for (const [k, txt] of [['auto', tr.posAuto], ['composer', tr.posAbove], ['composer-below', tr.posBelow]]) {
          const b = m.card.querySelector(`[data-qar-place="${k}"]`);
          b.textContent = txt;
          b.classList.toggle('active', cfg.placement === k);
        }

        for (const b of m.card.querySelectorAll('[data-qar-lang]')) {
          const l = b.getAttribute('data-qar-lang');
          if (l === 'follow') b.textContent = tr.langAuto;
          b.classList.toggle('active', cfg.widgetLanguage === l);
        }
      }
    }
  }

  function runDomScan(nowMs = Date.now()) {
    if (scanDebounceTimer) {
      clearTimeout(scanDebounceTimer);
      scanDebounceTimer = null;
    }
    scanCount++;
    domDirty = false;
    firstDirtyAtMs = 0;
    lastDomScanMs = nowMs;
    lastPathname = typeof location !== 'undefined' ? location.pathname : '';

    const views = findConversationViews();
    const entries = [];
    const paneSnapshots = [];

    for (const v of views) {
      const serverView = serverStateByConv.get(v.conversationId) || null;
      const serverHasError = Boolean(serverView?.hasQuotaError);
      const fiberError = readLastStepErrorFromFiber(v.conversationId);
      const bannerMatch = findQuotaBannerAnchor(v.view, serverHasError || Boolean(fiberError));

      entries.push({ ...v, bannerMatch });
      paneSnapshots.push({
        key: v.key,
        conversationId: v.conversationId,
        modelName: v.modelName,
        fiberError: fiberError ? fiberError.slice(0, 400) : '',
        domBannerText: bannerMatch ? bannerMatch.text : '',
        hasDomBanner: Boolean(bannerMatch),
      });
    }

    cachedScan = { entries, paneSnapshots };
    return cachedScan;
  }

  function reconcileMounts(forceScan = false) {
    if (disposed) return { panes: [] };
    const nowMs = Date.now();
    const pathChanged = typeof location !== 'undefined' && location.pathname !== lastPathname;
    if (
      forceScan ||
      scanCount === 0 ||
      pathChanged ||
      nowMs - lastDomScanMs >= FALLBACK_RESCAN_MS ||
      (domDirty && !scanDebounceTimer)
    ) {
      runDomScan(nowMs);
    }

    const entries = cachedScan.entries || [];
    const activeKeys = new Set(entries.map(v => v.key));
    for (const key of [...mounts.keys()]) {
      if (!activeKeys.has(key)) removeMount(key);
    }

    // Periodically read renderer quota as a backup source.
    if (entries.length && !readingQuota && nowMs - lastQuotaReadMs >= 20_000) {
      readingQuota = true;
      readRendererQuotaGroups(entries[0].view)
        .then(groups => { if (groups) cachedRendererQuota = { groups, atMs: Date.now() }; })
        .finally(() => { readingQuota = false; lastQuotaReadMs = Date.now(); });
    }

    for (const v of entries) {
      if (!v.view?.isConnected) {
        domDirty = true;
        continue;
      }
      const serverView = serverStateByConv.get(v.conversationId) || null;
      if (!serverView || serverView.showInlineCheckbox === false) {
        if (serverView?.showInlineCheckbox === false) removeMount(v.key);
        continue;
      }

      const cfg = getEffectiveWidget(serverView);
      const recentResumed = serverView.recentHistory?.status === 'resumed'
        && !dismissedResumed.has(`${v.conversationId}:${serverView.recentHistory.finishedAtMs}`);

      const shouldShow =
        cfg.visibilityMode === 'always' ||
        Boolean(v.bannerMatch) ||
        serverView.hasQuotaError ||
        serverView.isArmed ||
        recentResumed;

      if (!shouldShow) {
        removeMount(v.key);
        continue;
      }

      let anchorEl = null;
      let mode = 'composer';
      const inputBox = v.view.querySelector('[data-testid="agent-input-box"]');

      if (cfg.placement === 'composer') {
        if (inputBox) {
          anchorEl = inputBox;
          mode = 'composer';
        }
      } else if (cfg.placement === 'composer-below') {
        if (inputBox) {
          anchorEl = inputBox;
          mode = 'composer-below';
        }
      } else if (v.bannerMatch?.el?.isConnected) {
        const display = getComputedStyle(v.bannerMatch.el).display;
        const flexDir = getComputedStyle(v.bannerMatch.el).flexDirection;
        anchorEl = v.bannerMatch.el;
        mode = display === 'flex' && flexDir === 'row' ? 'banner-after' : 'banner-inside';
      } else if (inputBox) {
        anchorEl = inputBox;
        mode = 'composer';
      }

      if (!anchorEl) {
        removeMount(v.key);
        continue;
      }

      const m = ensureMount(v.key, anchorEl, mode, v.conversationId);
      m.lastModelName = v.modelName;
      renderWidget(m, serverView, nowMs);
    }

    return { panes: cachedScan.paneSnapshots || [] };
  }

  // Lightweight 1s tick: updates countdown text only (NO DOM/Fiber scanning unless path or anchors broke).
  function renderMountedWidgets(nowMs = Date.now()) {
    if (disposed) return;
    const pathChanged = typeof location !== 'undefined' && location.pathname !== lastPathname;
    if (pathChanged) {
      domDirty = true;
      reconcileMounts(true);
      return;
    }

    for (const [paneKey, m] of [...mounts.entries()]) {
      if (!m.host?.isConnected || !m.anchor?.isConnected) {
        domDirty = true;
        scheduleDebouncedScan();
        continue;
      }
      const serverView = serverStateByConv.get(m.conversationId);
      if (!serverView) {
        removeMount(paneKey);
        continue;
      }
      renderWidget(m, serverView, nowMs);
    }
  }

  function scheduleDebouncedScan() {
    if (disposed) return;
    const nowMs = Date.now();
    if (!firstDirtyAtMs) firstDirtyAtMs = nowMs;
    const remainingMaxWait = Math.max(0, MUTATION_MAX_WAIT_MS - (nowMs - firstDirtyAtMs));
    const delay = Math.min(MUTATION_DEBOUNCE_MS, remainingMaxWait);
    if (scanDebounceTimer) {
      clearTimeout(scanDebounceTimer);
      scanDebounceTimer = null;
    }
    scanDebounceTimer = setTimeout(() => {
      scanDebounceTimer = null;
      if (!disposed) reconcileMounts(false);
    }, delay);
  }

  function isOwnMutation(record) {
    if (!record) return false;
    const target = record.target;
    if (target?.nodeType === 1 && target.closest?.('[data-agy-auto-resume-host]')) return true;
    if (record.type === 'childList') {
      const nodes = [...(record.addedNodes || []), ...(record.removedNodes || [])];
      if (nodes.length > 0 && nodes.every(n => n?.nodeType === 1 && n.hasAttribute?.('data-agy-auto-resume-host'))) {
        return true;
      }
    }
    return false;
  }

  let mutationObserver = null;
  if (typeof MutationObserver === 'function') {
    const observeTarget = document.getElementById('root') || document.body || document.documentElement;
    if (observeTarget) {
      mutationObserver = new MutationObserver(records => {
        if (disposed) return;
        for (const r of records) {
          if (!isOwnMutation(r)) {
            domDirty = true;
            scheduleDebouncedScan();
            break;
          }
        }
      });
      try {
        mutationObserver.observe(observeTarget, { childList: true, subtree: true, characterData: true });
      } catch {}
    }
  }

  const onNavChange = () => {
    domDirty = true;
    scheduleDebouncedScan();
  };
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('popstate', onNavChange);
    window.addEventListener('hashchange', onNavChange);
  }

  const clockTimer = setInterval(() => renderMountedWidgets(Date.now()), 1000);

  const api = {
    owner,
    hash,
    getScanCount: () => scanCount,
    readState(caller) {
      if (caller < owner) return 'superseded';
      const nowMs = Date.now();
      const pathChanged = typeof location !== 'undefined' && location.pathname !== lastPathname;
      const shouldScanNow =
        scanCount === 0 ||
        pathChanged ||
        nowMs - lastDomScanMs >= FALLBACK_RESCAN_MS ||
        (domDirty && !scanDebounceTimer && nowMs - lastDomScanMs >= MUTATION_DEBOUNCE_MS);
      if (shouldScanNow) {
        runDomScan(nowMs);
      }
      return {
        owner,
        hash,
        path: typeof location !== 'undefined' ? location.pathname : '',
        panes: cachedScan.paneSnapshots || [],
        pendingActions: pendingActions.slice(),
        rendererQuota: cachedRendererQuota,
      };
    },
    ackActions(caller, upToId) {
      if (caller < owner) return 'superseded';
      while (pendingActions.length && pendingActions[0].id <= upToId) {
        pendingActions.shift();
      }
      return true;
    },
    applyStates(caller, statesByConv) {
      if (caller < owner) return 'superseded';
      if (disposed || !statesByConv || typeof statesByConv !== 'object') return false;
      for (const [convId, st] of Object.entries(statesByConv)) {
        serverStateByConv.set(convId, st);
        const opt = optimisticArmed.get(convId);
        if (opt && Boolean(st?.isArmed) === opt.armed) {
          optimisticArmed.delete(convId);
        }
        const optL = optimisticLoop.get(convId);
        if (optL && st?.task?.loopMode === optL.loopMode) {
          optimisticLoop.delete(convId);
        }
        const optP = optimisticPrompt.get(convId);
        if (optP && (st?.task?.resumePrompt === optP.prompt || st?.defaultResumePrompt === optP.prompt)) {
          optimisticPrompt.delete(convId);
        }
        if (optimisticWidget && !pendingWidgetPatch && !pendingActions.some(a => a.type === 'update_widget' || a.type === 'reset_widget')) {
          if (st?.widget && JSON.stringify(st.widget) === JSON.stringify(optimisticWidget.values)) {
            optimisticWidget = null;
          }
        }
      }
      reconcileMounts(false);
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearInterval(clockTimer);
      if (scanDebounceTimer) {
        clearTimeout(scanDebounceTimer);
        scanDebounceTimer = null;
      }
      if (widgetFlushTimer) {
        clearTimeout(widgetFlushTimer);
        widgetFlushTimer = null;
      }
      try { mutationObserver?.disconnect(); } catch {}
      if (typeof window !== 'undefined' && window.removeEventListener) {
        window.removeEventListener('popstate', onNavChange);
        window.removeEventListener('hashchange', onNavChange);
      }
      for (const key of [...mounts.keys()]) removeMount(key);
      if (globalThis.__agyQuotaAutoResume === api) {
        delete globalThis.__agyQuotaAutoResume;
      }
    },
  };

  globalThis.__agyQuotaAutoResume = api;
  return true;
}

export function buildChatRuntimeBundle(owner = INSTANCE_TS) {
  const sharedCode = buildWidgetSharedScript();
  const fns = [
    classifyDomQuotaBanner,
    readModelLabelFromView,
    readLastStepErrorFromFiber,
    readRendererQuotaGroups,
    findConversationViews,
    findQuotaBannerAnchor,
    installAutoResumeRuntime,
  ]
    .map(fn => fn.toString())
    .join('\n');

  const widgetMetaJson = JSON.stringify({
    defaults: DEFAULT_WIDGET_SETTINGS,
    presets: WIDGET_PRESETS,
    densities: WIDGET_DENSITY_VALUES,
  });
  const hash = createHash('sha256').update(sharedCode).update(fns).update(widgetMetaJson).digest('hex').slice(0, 16);
  const code = `(()=>{const INSTANCE_TS=${Number(owner)};const WIDGET_META=${widgetMetaJson};if(globalThis.__agyQuotaAutoResume?.owner>INSTANCE_TS)return 'superseded';\n${sharedCode}\n${fns}\nreturn installAutoResumeRuntime(INSTANCE_TS,${JSON.stringify(hash)},WIDGET_META);})()`;
  return { code, hash };
}

// Resolves and verifies the active Antigravity composer origin for this LS session.
export function createComposerOriginResolver(productRoots = [], env = process.env, now = Date.now) {
  let session = null;
  return async function composerOrigin() {
    const address = env.ANTIGRAVITY_LS_ADDRESS;
    const token = env.ANTIGRAVITY_CSRF_TOKEN;
    const match = /^(127\.0\.0\.1|localhost):([1-9]\d{0,4})$/.exec(address || '');
    if (!match || Number(match[2]) > 65535 || !token) {
      session = null;
      return null;
    }
    for (const root of productRoots) {
      let hub;
      try {
        hub = JSON.parse(readFileSync(join(root, 'daemon', 'hub_' + match[2] + '.json'), 'utf8'));
      } catch {
        continue;
      }
      if (hub?.httpPort !== Number(match[2]) || !Number.isInteger(hub.httpsPort) || hub.httpsPort < 1 || hub.httpsPort > 65535) {
        continue;
      }
      const origin = new URL('https://127.0.0.1:' + hub.httpsPort).origin;
      if (!session || session.address !== address || session.token !== token || session.origin !== origin || session.pid !== hub.pid) {
        session = { address, token, origin, pid: hub.pid, verified: false, retryAt: 0, delay: 4000 };
      }
      if (session.verified) return origin;
      if (now() < session.retryAt) return null;
      try {
        const res = await loopbackFetch(`http://${match[1]}:${match[2]}/healthz`, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
        });
        await res.body?.cancel();
        if (res.ok || res.status < 500) {
          session.verified = true;
          return origin;
        }
      } catch {}
      session.retryAt = now() + session.delay;
      session.delay = Math.min(60_000, session.delay * 2);
      return null;
    }
    session = null;
    return null;
  };
}

export function startChatInjector(options = {}) {
  const owner = options.instanceTs ?? INSTANCE_TS;
  const bundle = buildChatRuntimeBundle(owner);
  const now = options.now || Date.now;
  const composerOrigin = options.composerOrigin ?? createComposerOriginResolver(options.productRoots, options.env, now);

  const sockets = new Map();
  let cachedTargets = [];
  let lastListAt = 0;
  let stopped = false;
  let busy = false;
  let cdpState = 'unknown'; // 'unknown' | 'missing' | 'unreachable' | 'unverified' | 'ok'
  let lastLogMsg = '';

  const logOnce = msg => {
    if (lastLogMsg !== msg) {
      lastLogMsg = msg;
      console.error('[quota-auto-resume:cdp]', msg);
    }
  };

  const retire = (entry, id) => {
    if (entry.closed) return;
    entry.closed = true;
    for (const cb of entry.pending.values()) cb(undefined);
    entry.pending.clear();
    try { entry.ws.close(); } catch {}
    if (sockets.get(id) === entry) sockets.delete(id);
  };

  const command = (entry, method, params) => new Promise(resolve => {
    if (entry.ws.readyState !== 1) return resolve(undefined);
    const id = entry.nextId++;
    const timer = setTimeout(() => { entry.pending.delete(id); resolve(undefined); }, 3000);
    entry.pending.set(id, msg => { clearTimeout(timer); resolve(msg?.result); });
    try {
      entry.ws.send(JSON.stringify({ id, method, params }));
    } catch {
      clearTimeout(timer);
      entry.pending.delete(id);
      resolve(undefined);
    }
  });

  const evaluate = async (entry, context, expression) => {
    if (!context || context !== entry.context) return undefined;
    return (await command(entry, 'Runtime.evaluate', {
      uniqueContextId: context,
      expression,
      returnByValue: true,
    }))?.result?.value;
  };

  const connect = async target => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const entry = { ws, pending: new Map(), nextId: 1, context: null, frameId: null, origin: new URL(target.url).origin, lastPushJson: '' };
    await new Promise((resolve, reject) => {
      const fail = msg => { clearTimeout(timer); retire(entry, target.id); reject(new Error(msg)); };
      const timer = setTimeout(() => fail('ws timeout'), 3000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => fail('ws error');
    });
    if (stopped) { retire(entry, target.id); throw new Error('stopped'); }
    ws.onmessage = event => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.method === 'Runtime.executionContextCreated') {
          const ctx = msg.params.context;
          if (ctx.auxData?.isDefault && ctx.auxData.frameId === entry.frameId) {
            entry.context = ctx.origin === entry.origin ? ctx.uniqueId : null;
            entry.lastPushJson = '';
          }
        } else if (
          msg.method === 'Runtime.executionContextsCleared' ||
          (msg.method === 'Runtime.executionContextDestroyed' && msg.params.executionContextUniqueId === entry.context)
        ) {
          entry.context = null;
        }
        const cb = entry.pending.get(msg.id);
        if (cb) { entry.pending.delete(msg.id); cb(msg); }
      } catch {}
    };
    ws.onerror = ws.onclose = () => retire(entry, target.id);
    sockets.set(target.id, entry);

    const tree = await command(entry, 'Page.getFrameTree', {});
    entry.frameId = tree?.frameTree?.frame?.id;
    if (!entry.frameId || !(await command(entry, 'Runtime.enable', {}))) {
      retire(entry, target.id);
      throw new Error('failed to initialize CDP runtime');
    }
    return entry;
  };

  const listPages = async () => {
    if (lastListAt && now() - lastListAt < 4000) return cachedTargets;
    let port;
    try {
      port = readFileSync(options.portFile || PORT_FILE, 'utf8').split(/\r?\n/)[0].trim();
    } catch {
      cdpState = 'missing';
      return [];
    }
    try {
      if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
        throw new Error('invalid CDP port');
      }
      const res = await loopbackFetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(3000),
        redirect: 'error',
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const targets = await res.json();
      const origin = await composerOrigin();
      const wsOrigin = new URL('ws://127.0.0.1:' + Number(port)).origin;
      cachedTargets = targets.filter(t => {
        if (!origin || t?.type !== 'page' || typeof t.id !== 'string' || !t.id) return false;
        if (!URL.canParse(t.url) || new URL(t.url).origin !== origin) return false;
        if (!URL.canParse(t.webSocketDebuggerUrl)) return false;
        const ws = new URL(t.webSocketDebuggerUrl);
        return ws.origin === wsOrigin && ws.pathname === '/devtools/page/' + t.id;
      });
      lastListAt = now();
      cdpState = origin ? 'ok' : 'unverified';
      const ids = new Set(cachedTargets.map(t => t.id));
      for (const [id, entry] of sockets) {
        if (!ids.has(id) || entry.origin !== origin) retire(entry, id);
      }
      return cachedTargets;
    } catch (err) {
      cdpState = 'unreachable';
      logOnce('CDP unavailable: ' + err.message);
      return [];
    }
  };

  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const targets = await listPages();
      for (const target of targets) {
        if (stopped) break;
        try {
          const entry = sockets.get(target.id) || (await connect(target));
          const ctx = entry.context;
          if (!ctx) continue;

          const run = expr => evaluate(entry, ctx, expr);
          let state = await run(`globalThis.__agyQuotaAutoResume?.readState(${owner})??null`);
          if (state === undefined || stopped) continue;
          if (state === 'superseded') return await stop();
          if (state?.owner !== owner || state.hash !== bundle.hash) {
            const installed = await run(bundle.code);
            if (installed === 'superseded') return await stop();
            if (!installed || stopped) continue;
            entry.lastPushJson = '';
            state = await run(`globalThis.__agyQuotaAutoResume?.readState(${owner})??null`);
            if (state === undefined || stopped) continue;
          }
          if (!state || state.owner !== owner) continue;

          // Forward renderer quota backup if present.
          if (state.rendererQuota?.groups?.length) {
            options.onRendererQuota?.(state.rendererQuota.groups);
          }

          // Process any user clicks from the inline checkbox.
          if (Array.isArray(state.pendingActions) && state.pendingActions.length) {
            let maxId = 0;
            for (const act of state.pendingActions) {
              maxId = Math.max(maxId, Number(act.id) || 0);
              try {
                await options.onUserAction?.(act);
              } catch {}
            }
            if (maxId > 0) {
              await run(`globalThis.__agyQuotaAutoResume?.ackActions(${owner},${maxId})??false`);
            }
            entry.lastPushJson = '';
          }

          // Feed observed DOM/fiber quota errors into the scheduler and build per-pane UI state.
          const statesByConv = {};
          for (const pane of state.panes || []) {
            if (!pane?.conversationId) continue;
            if (pane.fiberError || pane.domBannerText) {
              await options.onPaneQuotaSignal?.(pane);
            }
            const viewState = options.buildPaneViewState?.(pane.conversationId, pane.modelName);
            if (viewState) statesByConv[pane.conversationId] = viewState;
          }

          const pushJson = JSON.stringify(statesByConv);
          if (pushJson !== entry.lastPushJson) {
            const ok = await run(`globalThis.__agyQuotaAutoResume?.applyStates(${owner},${pushJson})??false`);
            if (ok) entry.lastPushJson = pushJson;
          }
          lastLogMsg = '';
        } catch (err) {
          const entry = sockets.get(target.id);
          if (entry) retire(entry, target.id);
          logOnce(`target ${target.id}: ${err.message}`);
        }
      }
    } finally {
      busy = false;
    }
  };

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    await Promise.all(
      [...sockets].map(async ([id, entry]) => {
        try {
          await evaluate(entry, entry.context, `globalThis.__agyQuotaAutoResume?.owner===${owner}&&globalThis.__agyQuotaAutoResume.dispose()`);
        } finally {
          retire(entry, id);
        }
      }),
    );
  };

  const timer = setInterval(tick, TICK_INTERVAL_MS);
  timer.unref?.();

  return {
    tick,
    stop,
    status: () => cdpState,
  };
}
