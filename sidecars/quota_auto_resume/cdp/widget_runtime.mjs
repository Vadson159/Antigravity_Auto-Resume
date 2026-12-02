// Self-contained browser widget runtime injected into Antigravity renderer pages via CDP.
// Composes DOM/Fiber scanning (cdp/dom_scanner.mjs), Shadow DOM styles/i18n/templates
// (cdp/widget_assets.mjs), card renderer/listeners (cdp/widget_renderer.mjs),
// MutationObserver debounce controller (cdp/widget_observer.mjs), and shared styling/timer
// utilities (widget_shared.mjs).

import { createHash } from 'node:crypto';
import { DEFAULT_WIDGET_SETTINGS, WIDGET_DENSITY_VALUES, WIDGET_PRESETS } from '../settings.mjs';
import { buildWidgetSharedScript } from '../widget_shared.mjs';
import { DOM_SCANNER_FNS, classifyDomQuotaBanner } from './dom_scanner.mjs';
import { buildLauncherAssetsScript, LAUNCHER_FNS } from './launcher.mjs';
import { buildWidgetAssetsScript } from './widget_assets.mjs';
import { WIDGET_OBSERVER_FNS } from './widget_observer.mjs';
import { WIDGET_RENDERER_FNS } from './widget_renderer.mjs';

export { classifyDomQuotaBanner };

const INSTANCE_TS = Date.now();

function installAutoResumeRuntime(owner, hash, widgetMeta) {
  const prev = globalThis.__agyQuotaAutoResume;
  if (prev?.owner > owner) return 'superseded';
  prev?.dispose?.();

  const DEFAULTS = Object.assign({}, widgetMeta?.defaults || {});
  const PRESETS = widgetMeta?.presets || {};
  const DENSITIES = widgetMeta?.densities || {};
  const META = { defaults: DEFAULTS, presets: PRESETS, densities: DENSITIES };
  const PRESET_KEYS = Object.keys(PRESETS.default || {});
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

  const domObserver = createDomScanController({
    serverStateByConv,
    isDisposed: () => disposed,
    onDebouncedScan: () => {
      reconcileMounts(false);
      sidebarLauncher.reconcile();
    },
    fallbackRescanMs: 5000,
    mutationDebounceMs: 180,
    mutationMaxWaitMs: 1200,
  });

  function getActiveMainConversationId() {
    const pathId = typeof location !== 'undefined' ? (location.pathname.match(/\/c\/([0-9a-f-]{36})/i)?.[1] || '') : '';
    if (pathId) return pathId;
    const cached = domObserver.getCachedScan()?.paneSnapshots || [];
    const main = cached.find(p => p?.key?.startsWith('main:')) || cached[0];
    return main?.conversationId || '';
  }

  const sidebarLauncher = createSidebarLauncherController({
    queueAction,
    getActiveConversationId: getActiveMainConversationId,
  });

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

  const renderCtx = {
    I18N,
    serverStateByConv,
    optimisticArmed,
    optimisticLoop,
    optimisticPrompt,
    dismissedResumed,
    getEffectiveWidget,
    applyWidgetStyle,
    queueAction,
    applyLocalWidgetPatch,
    resetLocalWidget,
    removeMount,
    reconcileMounts,
    renderMountedWidgets,
  };

  function reconcileMounts(forceScan = false) {
    if (disposed) return { panes: [] };
    const nowMs = Date.now();
    const scan = domObserver.scanIfNeeded(nowMs, { forceScan });
    const entries = scan.entries || [];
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
        domObserver.markDirty(false);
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
      renderWidgetCard(m, serverView, nowMs, renderCtx);
    }

    return { panes: scan.paneSnapshots || [] };
  }

  // Lightweight 1s tick: updates countdown text only (NO DOM/Fiber scanning unless path or anchors broke).
  function renderMountedWidgets(nowMs = Date.now()) {
    if (disposed) return;
    if (domObserver.hasPathChanged()) {
      domObserver.markDirty(false);
      reconcileMounts(true);
      return;
    }

    for (const [paneKey, m] of [...mounts.entries()]) {
      if (!m.host?.isConnected || !m.anchor?.isConnected) {
        domObserver.markDirty(true);
        continue;
      }
      const serverView = serverStateByConv.get(m.conversationId);
      if (!serverView) {
        removeMount(paneKey);
        continue;
      }
      renderWidgetCard(m, serverView, nowMs, renderCtx);
    }
    sidebarLauncher.tick(nowMs);
  }

  const clockTimer = setInterval(() => renderMountedWidgets(Date.now()), 1000);

  const api = {
    owner,
    hash,
    getScanCount: () => domObserver.getScanCount(),
    readState(caller) {
      if (caller < owner) return 'superseded';
      const scan = domObserver.scanIfNeeded(Date.now(), { respectDebounceGap: true });
      sidebarLauncher.reconcile();
      return {
        owner,
        hash,
        path: typeof location !== 'undefined' ? location.pathname : '',
        panes: scan.paneSnapshots || [],
        drawerOpen: sidebarLauncher.isDrawerOpen(),
        activeConversationId: getActiveMainConversationId(),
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
    applyGlobalState(caller, state) {
      if (caller < owner) return 'superseded';
      if (disposed || !state || typeof state !== 'object') return false;
      sidebarLauncher.applyGlobalState(state);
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
      domObserver.dispose();
      sidebarLauncher.dispose();
      if (widgetFlushTimer) {
        clearTimeout(widgetFlushTimer);
        widgetFlushTimer = null;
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
  const launcherAssetsCode = buildLauncherAssetsScript();
  const fns = [...DOM_SCANNER_FNS, ...WIDGET_RENDERER_FNS, ...WIDGET_OBSERVER_FNS, ...LAUNCHER_FNS, installAutoResumeRuntime]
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
    .update(launcherAssetsCode)
    .update(fns)
    .update(widgetMetaJson)
    .digest('hex')
    .slice(0, 16);
  const code = `(()=>{const INSTANCE_TS=${Number(owner)};const WIDGET_META=${widgetMetaJson};if(globalThis.__agyQuotaAutoResume?.owner>INSTANCE_TS)return 'superseded';\n${sharedCode}\n${assetsCode}\n${launcherAssetsCode}\n${fns}\nreturn installAutoResumeRuntime(INSTANCE_TS,${JSON.stringify(hash)},WIDGET_META);})()`;
  return { code, hash };
}
