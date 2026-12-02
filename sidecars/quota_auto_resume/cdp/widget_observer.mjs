// Self-contained MutationObserver + trailing-debounce DOM scan controller
// serialized into the CDP browser runtime bundle via Function.prototype.toString().

export function createDomScanController({
  serverStateByConv,
  isDisposed,
  onDebouncedScan,
  fallbackRescanMs = 5000,
  mutationDebounceMs = 180,
  mutationMaxWaitMs = 1200,
}) {
  let domDirty = true;
  let firstDirtyAtMs = 0;
  let lastDomScanMs = 0;
  let lastPathname = typeof location !== 'undefined' ? location.pathname : '';
  let cachedScan = { entries: [], paneSnapshots: [] };
  let scanDebounceTimer = null;
  let scanCount = 0;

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

  function scheduleDebouncedScan() {
    if (isDisposed()) return;
    const nowMs = Date.now();
    if (!firstDirtyAtMs) firstDirtyAtMs = nowMs;
    const remainingMaxWait = Math.max(0, mutationMaxWaitMs - (nowMs - firstDirtyAtMs));
    const delay = Math.min(mutationDebounceMs, remainingMaxWait);
    if (scanDebounceTimer) {
      clearTimeout(scanDebounceTimer);
      scanDebounceTimer = null;
    }
    scanDebounceTimer = setTimeout(() => {
      scanDebounceTimer = null;
      if (!isDisposed()) onDebouncedScan();
    }, delay);
  }

  function isOwnMutation(record) {
    if (!record) return false;
    const ownSel = '[data-agy-auto-resume-host], [data-agy-auto-resume-launcher], [data-agy-auto-resume-drawer]';
    const isOwnEl = n =>
      n?.nodeType === 1 &&
      Boolean(
        n.hasAttribute?.('data-agy-auto-resume-host') ||
        n.hasAttribute?.('data-agy-auto-resume-launcher') ||
        n.hasAttribute?.('data-agy-auto-resume-drawer'),
      );
    const target = record.target;
    if (target?.nodeType === 1 && target.closest?.(ownSel)) return true;
    if (record.type === 'childList') {
      const nodes = [...(record.addedNodes || []), ...(record.removedNodes || [])];
      if (nodes.length > 0 && nodes.every(isOwnEl)) {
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
        if (isDisposed()) return;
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

  function hasPathChanged() {
    return typeof location !== 'undefined' && location.pathname !== lastPathname;
  }

  function scanIfNeeded(nowMs = Date.now(), { forceScan = false, respectDebounceGap = false } = {}) {
    const pathChanged = hasPathChanged();
    const dirtyReady = respectDebounceGap
      ? (domDirty && !scanDebounceTimer && nowMs - lastDomScanMs >= mutationDebounceMs)
      : (domDirty && !scanDebounceTimer);
    if (forceScan || scanCount === 0 || pathChanged || nowMs - lastDomScanMs >= fallbackRescanMs || dirtyReady) {
      runDomScan(nowMs);
    }
    return cachedScan;
  }

  function markDirty(schedule = false) {
    domDirty = true;
    if (schedule) scheduleDebouncedScan();
  }

  function dispose() {
    if (scanDebounceTimer) {
      clearTimeout(scanDebounceTimer);
      scanDebounceTimer = null;
    }
    try { mutationObserver?.disconnect(); } catch {}
    if (typeof window !== 'undefined' && window.removeEventListener) {
      window.removeEventListener('popstate', onNavChange);
      window.removeEventListener('hashchange', onNavChange);
    }
  }

  return {
    runDomScan,
    scanIfNeeded,
    scheduleDebouncedScan,
    markDirty,
    hasPathChanged,
    getScanCount: () => scanCount,
    getCachedScan: () => cachedScan,
    dispose,
  };
}

export const WIDGET_OBSERVER_FNS = Object.freeze([
  createDomScanController,
]);
