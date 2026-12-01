// Self-contained browser widget runtime injected into Antigravity renderer pages via CDP.
// Composes DOM/Fiber scanning (cdp/dom_scanner.mjs), Shadow DOM styles/i18n/templates
// (cdp/widget_assets.mjs), and shared styling/timer utilities (widget_shared.mjs).

import { createHash } from 'node:crypto';
import { DEFAULT_WIDGET_SETTINGS, WIDGET_DENSITY_VALUES, WIDGET_PRESETS } from '../settings.mjs';
import { buildWidgetSharedScript } from '../widget_shared.mjs';
import { DOM_SCANNER_FNS, classifyDomQuotaBanner } from './dom_scanner.mjs';
import { buildWidgetAssetsScript } from './widget_assets.mjs';

export { classifyDomQuotaBanner };

const INSTANCE_TS = Date.now();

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
  const I18N = createWidgetI18n();

  let disposed = false;
  let nextActionId = 1;
  const pendingActions = [];
  const serverStateByConv = new Map(); // conversationId -> state payload pushed from sidecar
  const optimisticArmed = new Map(); // conversationId -> { armed, untilMs }
  const optimisticLoop = new Map(); // conversationId -> { loopMode, untilMs }
  const optimisticPrompt = new Map(); // conversationId -> { prompt, untilMs }
  const dismissedResumed = new Set(); // conversationId + finishedAtMs
  const mounts = new Map(); // paneKey -> mount state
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

  function formatHhmmForInput(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const d = new Date(ms);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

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
      draftScheduleTime: '',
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

    // Show compact resumed/completed confirmation badge if task just finished and no new quota error occurred.
    if (!isArmed && !viewState.hasQuotaError && (recent?.status === 'resumed' || recent?.status === 'completed')) {
      const dismissKey = `${convId}:${recent.finishedAtMs}`;
      if (!dismissedResumed.has(dismissKey)) {
        const clock = formatLocalResetClock(recent.finishedAtMs, nowMs, lang);
        const sig = `${recent.status}:${dismissKey}:${clock}:${lang}:${recent.cycle || 0}`;
        if (m.renderedSig === sig) return;
        m.renderedSig = sig;
        m.listenersWired = false;
        m.card.dataset.armed = 'false';
        m.card.dataset.status = 'resumed';
        m.card.innerHTML = '';
        const row = document.createElement('div');
        row.className = 'qar-resumed-row';
        const label = document.createElement('span');
        label.textContent = recent.status === 'completed'
          ? tr.completedTask(recent.cycle || 0)
          : tr.resumedAt(clock);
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
    const taskTimerMs = task?.snoozedUntilMs || task?.scheduledAtMs || null;
    const hasTimer = Boolean(taskTimerMs);

    const localizeTaskNote = t => {
      if (!t) return '';
      if (t.waitReason === 'git_changed' && t.gitWarning) {
        if (t.gitWarning.reason === 'branch_changed') {
          return tr.gitBranchLine(t.gitWarning.oldBranch || '?', t.gitWarning.newBranch || '?');
        }
        return tr.gitCommitsLine(String(t.gitWarning.oldCommit || '').slice(0, 7), String(t.gitWarning.newCommit || '').slice(0, 7));
      }
      if (t.waitReason === 'wake_grace') return tr.wakeGraceLine;
      if (t.waitReason === 'quiet_hours') {
        const endMatch = /(\d{2}:\d{2})/.exec(t.statusNote || '');
        return tr.quietLine(endMatch?.[1] || '');
      }
      if (t.waitReason === 'queue_busy') return tr.queueBusyLine;
      if (t.waitReason === 'queue_stagger') return tr.queueStaggerLine;
      if (t.waitReason === 'weekly_blocked') return tr.weeklyBlockedLine;
      if (t.waitReason === 'user_paused') return tr.userPausedLine;
      if (t.waitReason === 'scheduled') {
        const clk = t.scheduledAtMs ? formatLocalResetClock(t.scheduledAtMs, nowMs, lang) : '';
        return tr.scheduledLine(clk);
      }
      if (t.waitReason === 'snoozed') {
        const clk = t.snoozedUntilMs ? formatLocalResetClock(t.snoozedUntilMs, nowMs, lang) : '';
        return tr.snoozedLine(clk);
      }
      return t.statusNote || '';
    };

    const windowLabel =
      blockingWindow === 'scheduled'
        ? tr.winScheduled
        : blockingWindow === 'both'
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
      taskTimerMs,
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
      m.card.innerHTML = buildWidgetCardTemplate(swatchHtml);

      const cb = m.card.querySelector('[data-qar="checkbox"]');
      const drawerBtn = m.card.querySelector('[data-qar="toggle-drawer"]');
      const promptInput = m.card.querySelector('[data-qar="prompt-input"]');
      const loopBtn = m.card.querySelector('[data-qar="toggle-loop"]');
      const saveBtn = m.card.querySelector('[data-qar="save-prompt"]');
      const resumeNowBtn = m.card.querySelector('[data-qar="resume-now"]');
      const scheduleTimeInput = m.card.querySelector('[data-qar="schedule-time"]');
      const scheduleAtBtn = m.card.querySelector('[data-qar="schedule-at"]');
      const snooze15Btn = m.card.querySelector('[data-qar="snooze-15m"]');
      const snooze1hBtn = m.card.querySelector('[data-qar="snooze-1h"]');
      const clearScheduleBtn = m.card.querySelector('[data-qar="clear-schedule"]');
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

      scheduleTimeInput.addEventListener('input', () => {
        m.draftScheduleTime = scheduleTimeInput.value;
      });
      scheduleTimeInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          scheduleAtBtn.click();
        }
      });

      scheduleAtBtn.addEventListener('click', () => {
        const timeVal = (scheduleTimeInput.value || '').trim();
        if (!timeVal) return;
        m.draftScheduleTime = '';
        optimisticArmed.set(convId, { armed: true, untilMs: Date.now() + 4000 });
        queueAction({
          type: 'schedule',
          conversationId: convId,
          scheduleTime: timeVal,
          modelName: m.lastModelName || '',
          resumePrompt: m.draftPrompt || undefined,
        });
        m.renderedSig = '';
        renderMountedWidgets(Date.now());
      });

      const triggerSnooze = minutes => {
        m.draftScheduleTime = '';
        optimisticArmed.set(convId, { armed: true, untilMs: Date.now() + 4000 });
        queueAction({
          type: 'snooze',
          conversationId: convId,
          minutes,
          modelName: m.lastModelName || '',
          resumePrompt: m.draftPrompt || undefined,
        });
        m.renderedSig = '';
        renderMountedWidgets(Date.now());
      };

      snooze15Btn.addEventListener('click', () => triggerSnooze(15));
      snooze1hBtn.addEventListener('click', () => triggerSnooze(60));

      clearScheduleBtn.addEventListener('click', () => {
        m.draftScheduleTime = '';
        scheduleTimeInput.value = '';
        queueAction({ type: 'clear_schedule', conversationId: convId });
        m.renderedSig = '';
        renderMountedWidgets(Date.now());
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

      m.card.querySelector('[data-qar="schedule-label"]').textContent = tr.scheduleLabel;
      const scheduleTimeInput = m.card.querySelector('[data-qar="schedule-time"]');
      if (document.activeElement !== scheduleTimeInput && activeEl !== scheduleTimeInput && !m.draftScheduleTime) {
        const expectedTime = formatHhmmForInput(taskTimerMs);
        if (scheduleTimeInput.value !== expectedTime) scheduleTimeInput.value = expectedTime;
      }
      m.card.querySelector('[data-qar="schedule-at"]').textContent = tr.scheduleAt;
      m.card.querySelector('[data-qar="snooze-15m"]').textContent = tr.snooze15m;
      m.card.querySelector('[data-qar="snooze-1h"]').textContent = tr.snooze1h;
      const clearScheduleBtn = m.card.querySelector('[data-qar="clear-schedule"]');
      clearScheduleBtn.hidden = !hasTimer;
      clearScheduleBtn.textContent = tr.clearSchedule;

      const presetsWrap = m.card.querySelector('[data-qar="prompt-presets"]');
      const customPresets = Array.isArray(viewState.customPromptPresets) ? viewState.customPromptPresets : [];
      const presetSig = lang + '|' + JSON.stringify(customPresets);
      if (presetsWrap && m.lastPresetLang !== presetSig) {
        m.lastPresetLang = presetSig;
        presetsWrap.innerHTML = '';
        const list = [...(PROMPT_PRESETS[lang] || PROMPT_PRESETS.en), ...customPresets];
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
      const recentResumed = (serverView.recentHistory?.status === 'resumed' || serverView.recentHistory?.status === 'completed')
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

export function buildChatRuntimeBundle(owner = INSTANCE_TS, { sharedCode = buildWidgetSharedScript() } = {}) {
  const assetsCode = buildWidgetAssetsScript();
  const fns = [...DOM_SCANNER_FNS, installAutoResumeRuntime]
    .map(fn => fn.toString())
    .join('\n');

  const widgetMetaJson = JSON.stringify({
    defaults: DEFAULT_WIDGET_SETTINGS,
    presets: WIDGET_PRESETS,
    densities: WIDGET_DENSITY_VALUES,
  });
  const hash = createHash('sha256')
    .update(sharedCode)
    .update(assetsCode)
    .update(fns)
    .update(widgetMetaJson)
    .digest('hex')
    .slice(0, 16);
  const code = `(()=>{const INSTANCE_TS=${Number(owner)};const WIDGET_META=${widgetMetaJson};if(globalThis.__agyQuotaAutoResume?.owner>INSTANCE_TS)return 'superseded';\n${sharedCode}\n${assetsCode}\n${fns}\nreturn installAutoResumeRuntime(INSTANCE_TS,${JSON.stringify(hash)},WIDGET_META);})()`;
  return { code, hash };
}
