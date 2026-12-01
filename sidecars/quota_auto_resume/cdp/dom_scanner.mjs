// Self-contained DOM & React Fiber scanning functions injected into the Antigravity renderer.
// Each exported function must remain completely self-contained (zero closure/module refs)
// because buildChatRuntimeBundle serializes them via Function.prototype.toString().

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

export function readModelLabelFromView(view) {
  const trigger = view?.querySelector('button[data-testid="model-selector-trigger"]');
  if (!trigger) return '';
  return String(trigger.textContent || '').replace(/\s+/g, ' ').trim();
}

export function readLastStepErrorFromFiber(conversationId) {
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

export async function readRendererQuotaGroups(view) {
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

export function findConversationViews() {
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

export function findQuotaBannerAnchor(view, serverConfirmedQuotaError) {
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

export const DOM_SCANNER_FNS = Object.freeze([
  classifyDomQuotaBanner,
  readModelLabelFromView,
  readLastStepErrorFromFiber,
  readRendererQuotaGroups,
  findConversationViews,
  findQuotaBannerAnchor,
]);
