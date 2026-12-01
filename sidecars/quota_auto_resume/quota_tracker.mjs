import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJsonSync } from './fs_utils.mjs';
import { loopbackFetch } from './loopback_fetch.mjs';
import { getStateDir } from './settings.mjs';

export const EXHAUSTED_THRESHOLD = 0.005; // <= 0.5% treated as exhausted (displays as 0%)
export const BURN_WINDOW_MS = 30 * 60 * 1000; // 30-minute rolling window for burn-rate estimation
export const HISTORY_RETENTION_MS = 72 * 60 * 60 * 1000; // 72-hour persistent ring buffer
const SPARKLINE_WINDOW_5H_MS = 24 * 60 * 60 * 1000;
const SPARKLINE_WINDOW_WEEKLY_MS = 72 * 60 * 60 * 1000;
const MIN_BURN_SPAN_MS = 60 * 1000; // Require at least 1 minute of history for stable estimates
const STALE_BURN_ACTIVITY_MS = 15 * 60 * 1000; // Ignore stale drops if quota hasn't moved for >15m
const MAX_SAMPLES_PER_BUCKET = 500;
const OLD_SAMPLE_MIN_SPACING_MS = 5 * 60 * 1000;
const HISTORY_FLUSH_INTERVAL_MS = 60_000;
const SNAPSHOT_FLUSH_INTERVAL_MS = 60_000;

/**
 * Estimates quota burn rate and time-to-exhaustion from a short rolling history
 * of quota samples (typically 15-30 minutes).
 * Returns null if quota is not actively depleting, already exhausted, or has insufficient data.
 */
export function computeBurnRate(samples = [], nowMs = Date.now(), resetAtMs = null) {
  if (!Array.isArray(samples) || samples.length < 2) return null;

  // Keep only samples within the rolling window and after any quota refresh (upward jump).
  const inWindow = samples.filter(s => s && Number.isFinite(s.atMs) && Number.isFinite(s.remainingFraction) && nowMs - s.atMs <= BURN_WINDOW_MS && s.atMs <= nowMs + 5000);
  if (inWindow.length < 2) return null;

  let startIdx = 0;
  for (let i = 1; i < inWindow.length; i++) {
    const prev = inWindow[i - 1];
    const cur = inWindow[i];
    const jumpedUp = cur.remainingFraction > prev.remainingFraction + 0.02;
    const resetRolled = Boolean(prev.resetAtMs && cur.resetAtMs && cur.resetAtMs > prev.resetAtMs + 10 * 60 * 1000);
    if (jumpedUp || resetRolled) {
      startIdx = i;
    }
  }

  const postReset = inWindow.slice(startIdx);
  if (postReset.length < 2) return null;

  // Trim any flat leading idle plateau before consumption actually started so 20m of idle 100%
  // does not dilute an active 5-minute burn rate by 5x.
  let burnStartIdx = 0;
  for (let i = 1; i < postReset.length; i++) {
    if (postReset[i].remainingFraction < postReset[i - 1].remainingFraction - 0.001) {
      burnStartIdx = i - 1;
      break;
    }
  }

  const active = postReset.slice(burnStartIdx);
  if (active.length < 2) return null;

  const first = active[0];
  const last = active[active.length - 1];
  if (last.remainingFraction <= EXHAUSTED_THRESHOLD) return null;

  const elapsedMs = last.atMs - first.atMs;
  if (elapsedMs < MIN_BURN_SPAN_MS) return null;

  const dropFraction = first.remainingFraction - last.remainingFraction;
  if (dropFraction < 0.005) return null;

  let lastDropAtMs = 0;
  for (let i = 1; i < active.length; i++) {
    if (active[i].remainingFraction < active[i - 1].remainingFraction - 0.001) {
      lastDropAtMs = active[i].atMs;
    }
  }
  if (!lastDropAtMs || nowMs - lastDropAtMs > STALE_BURN_ACTIVITY_MS) return null;

  const fractionPerMs = dropFraction / elapsedMs;
  if (!Number.isFinite(fractionPerMs) || fractionPerMs <= 0) return null;

  const etaMs = Math.round(last.remainingFraction / fractionPerMs);
  if (!Number.isFinite(etaMs) || etaMs <= 0) return null;

  const pctPerHour = Math.round(fractionPerMs * 3_600_000 * 1000) / 10;
  const pctPerMin = Math.round(fractionPerMs * 60_000 * 10_000) / 100;
  const etaMinutes = Math.max(1, Math.round(etaMs / 60_000));
  const effectiveResetAtMs = resetAtMs || last.resetAtMs || null;
  const estimatedDepletionAtMs = nowMs + etaMs;
  const willExhaustBeforeReset = Boolean(!effectiveResetAtMs || estimatedDepletionAtMs < effectiveResetAtMs);

  return {
    pctPerHour,
    pctPerMin,
    etaMs,
    etaMinutes,
    estimatedDepletionAtMs,
    willExhaustBeforeReset,
    sampleCount: active.length,
    windowMinutes: Math.max(1, Math.round(elapsedMs / 60_000)),
  };
}

/**
 * Computes usage analytics (total consumed %, reset count, min %) over a time window.
 */
export function computeBucketAnalytics(samples = [], nowMs = Date.now(), windowMs = SPARKLINE_WINDOW_5H_MS) {
  if (!Array.isArray(samples) || samples.length === 0) return null;
  const cutoff = nowMs - windowMs;
  const inWindow = samples.filter(
    s => s && Number.isFinite(s.atMs) && Number.isFinite(s.remainingFraction) && s.atMs >= cutoff && s.atMs <= nowMs + 5000,
  );
  if (inWindow.length < 2) return null;

  let consumedFraction = 0;
  let resets = 0;
  let minPct = 100;

  for (let i = 0; i < inWindow.length; i++) {
    const cur = inWindow[i];
    const pct = Number.isFinite(cur.remainingPct) ? cur.remainingPct : Math.round(cur.remainingFraction * 100);
    if (pct < minPct) minPct = pct;
    if (i === 0) continue;
    const prev = inWindow[i - 1];
    const jumpedUp = cur.remainingFraction > prev.remainingFraction + 0.05;
    const resetRolled = Boolean(prev.resetAtMs && cur.resetAtMs && cur.resetAtMs > prev.resetAtMs + 10 * 60 * 1000);
    if (jumpedUp || resetRolled) {
      resets++;
    } else if (cur.remainingFraction < prev.remainingFraction) {
      consumedFraction += prev.remainingFraction - cur.remainingFraction;
    }
  }

  const spanMs = Math.max(0, inWindow[inWindow.length - 1].atMs - inWindow[0].atMs);
  return {
    consumedPct: Math.round(consumedFraction * 100),
    resets,
    minPct,
    sampleCount: inWindow.length,
    spanHours: Math.round((spanMs / 3_600_000) * 10) / 10,
  };
}

/**
 * Downsamples persistent bucket history into a compact sparkline series [{ t, pct }].
 */
export function buildSparklineSeries(
  samples = [],
  nowMs = Date.now(),
  { windowMs = SPARKLINE_WINDOW_5H_MS, maxPoints = 32 } = {},
) {
  if (!Array.isArray(samples) || samples.length < 2) return [];
  const cutoff = nowMs - windowMs;
  const inWindow = samples.filter(
    s => s && Number.isFinite(s.atMs) && Number.isFinite(s.remainingFraction) && s.atMs >= cutoff && s.atMs <= nowMs + 5000,
  );
  if (inWindow.length < 2) return [];

  const toPoint = s => ({
    t: Math.round(s.atMs),
    pct: Number.isFinite(s.remainingPct) ? s.remainingPct : Math.round(s.remainingFraction * 100),
  });

  if (inWindow.length <= maxPoints) {
    return inWindow.map(toPoint);
  }

  const result = [toPoint(inWindow[0])];
  const innerCount = maxPoints - 2;
  const step = (inWindow.length - 2) / innerCount;
  for (let i = 0; i < innerCount; i++) {
    const start = 1 + Math.floor(i * step);
    const end = Math.min(inWindow.length - 1, 1 + Math.floor((i + 1) * step));
    let chosen = inWindow[start];
    let maxDev = -1;
    const prevPct = result[result.length - 1].pct;
    for (let j = start; j < end; j++) {
      const p = toPoint(inWindow[j]);
      const dev = Math.abs(p.pct - prevPct);
      if (dev > maxDev) {
        maxDev = dev;
        chosen = inWindow[j];
      }
    }
    result.push(toPoint(chosen));
  }
  result.push(toPoint(inWindow[inWindow.length - 1]));
  return result;
}

function parseResetMs(value) {
  if (!value) return null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  if (typeof value === 'object') {
    const sec = Number(value.seconds);
    const nanos = Number(value.nanos || 0);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.round(sec * 1000 + (Number.isFinite(nanos) ? nanos / 1e6 : 0));
    }
  }
  return null;
}

export function normalizeWindow(rawWindow, displayName = '') {
  const w = String(rawWindow || '').trim().toLowerCase();
  const d = String(displayName || '').trim().toLowerCase();
  if (w === '5h' || /5\s*h|five[- ]?hour/i.test(w) || /5\s*h|five[- ]?hour/i.test(d)) return '5h';
  if (w === 'weekly' || w === '7d' || /week/i.test(w) || /week/i.test(d)) return 'weekly';
  return w || 'unknown';
}

export function formatGroupShortName(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'Default';
  if (/^gemini\s+models$/i.test(s)) return 'Gemini';
  if (/^claude/i.test(s)) return 'Claude';
  return s;
}

export function normalizeQuotaGroups(rawGroups = []) {
  if (!Array.isArray(rawGroups)) return [];
  return rawGroups
    .map(g => {
      if (!g || typeof g !== 'object') return null;
      const displayName = String(g.displayName || '').trim();
      const description = String(g.description || '').trim();
      const descMatch = description.match(/models within this group:\s*((?:(?<=\d)\.(?=\d)|[^\r\n.])+)/i);
      const modelsInGroup = descMatch
        ? descMatch[1].split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
        : [];
      const buckets = (Array.isArray(g.buckets) ? g.buckets : [])
        .map(b => {
          if (!b || typeof b !== 'object') return null;
          const window = normalizeWindow(b.window, b.displayName);
          const rawFraction = b.remaining?.case === 'remainingFraction' ? b.remaining.value : b.remainingFraction;
          const remainingFraction = Number(rawFraction);
          if (!Number.isFinite(remainingFraction)) return null;
          const clamped = Math.max(0, Math.min(1, remainingFraction));
          const resetAtMs = parseResetMs(b.resetTime);
          return {
            window,
            displayName: String(b.displayName || (window === '5h' ? '5 Hours' : window === 'weekly' ? 'Weekly' : window)),
            remainingFraction: clamped,
            remainingPct: Math.round(clamped * 100),
            exhausted: clamped <= EXHAUSTED_THRESHOLD,
            resetAtMs,
            resetTime: resetAtMs ? new Date(resetAtMs).toISOString() : null,
          };
        })
        .filter(Boolean);

      const order = { '5h': 0, weekly: 1 };
      buckets.sort((a, b) => (order[a.window] ?? 9) - (order[b.window] ?? 9));

      const bucket5h = buckets.find(b => b.window === '5h') || null;
      const bucketWeekly = buckets.find(b => b.window === 'weekly') || null;

      return {
        displayName: displayName || 'Models',
        shortName: formatGroupShortName(displayName),
        description,
        modelsInGroup,
        buckets,
        bucket5h,
        bucketWeekly,
      };
    })
    .filter(Boolean);
}

/**
 * Computes the effective blocking window and reset timestamp for a quota group.
 * Key Antigravity rule: Weekly exhaustion overrides the 5-hour window!
 * If both 5h and weekly are exhausted, the task must wait for the later reset.
 */
export function evaluateGroupBlocking(group, nowMs = Date.now()) {
  if (!group) {
    return {
      isExhausted: false,
      blockingWindow: 'none',
      targetResetAtMs: null,
      bucket5h: null,
      bucketWeekly: null,
    };
  }
  const b5 = group.bucket5h || null;
  const bW = group.bucketWeekly || null;
  const exhausted5h = Boolean(b5 && b5.exhausted);
  const exhaustedWeekly = Boolean(bW && bW.exhausted);

  if (exhausted5h && exhaustedWeekly) {
    const t5 = b5.resetAtMs || 0;
    const tW = bW.resetAtMs || 0;
    const target = Math.max(t5, tW) || null;
    return {
      isExhausted: true,
      blockingWindow: 'both',
      targetResetAtMs: target,
      bucket5h: b5,
      bucketWeekly: bW,
    };
  }

  if (exhaustedWeekly) {
    return {
      isExhausted: true,
      blockingWindow: 'weekly',
      targetResetAtMs: bW.resetAtMs || null,
      bucket5h: b5,
      bucketWeekly: bW,
    };
  }

  if (exhausted5h) {
    return {
      isExhausted: true,
      blockingWindow: '5h',
      targetResetAtMs: b5.resetAtMs || null,
      bucket5h: b5,
      bucketWeekly: bW,
    };
  }

  // Neither is currently at 0% — pick the soonest upcoming reset (5h preferred) for display.
  const nextBucket = (b5?.resetAtMs && b5.resetAtMs > nowMs ? b5 : null)
    || (bW?.resetAtMs && bW.resetAtMs > nowMs ? bW : null)
    || b5
    || bW;
  return {
    isExhausted: false,
    blockingWindow: 'none',
    targetResetAtMs: nextBucket?.resetAtMs || null,
    bucket5h: b5,
    bucketWeekly: bW,
  };
}

/**
 * Matches a conversation's model name (or explicit preferred group) to a normalized quota group.
 */
export function matchQuotaGroup(groups, modelName = '', preferredGroup = '') {
  if (!Array.isArray(groups) || groups.length === 0) return null;

  if (preferredGroup) {
    const prefLower = preferredGroup.toLowerCase().trim();
    const exact = groups.find(
      g => g.displayName.toLowerCase() === prefLower || g.shortName.toLowerCase() === prefLower,
    );
    if (exact) return exact;
  }

  const rawModel = String(modelName || '').toLowerCase().trim();
  // Strip effort suffix e.g. "Gemini 4 Neon (XHigh)" -> "gemini 4 neon"
  const cleanModel = rawModel.replace(/\s*\([^)]*\)\s*$/, '').trim();
  const normToken = s => s.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  const normModel = normToken(cleanModel);

  if (cleanModel) {
    let best = null;
    let bestScore = -1;
    for (const g of groups) {
      let score = 0;
      const gName = String(g.displayName || '').toLowerCase();
      const gShort = String(g.shortName || '').toLowerCase();
      const gDesc = String(g.description || '').toLowerCase();

      if (
        (Array.isArray(g.modelsInGroup) ? g.modelsInGroup : []).some(m => {
          if (cleanModel.includes(m) || m.includes(cleanModel)) return true;
          const nm = normToken(m);
          return Boolean(nm && (normModel.includes(nm) || nm.includes(normModel)));
        })
      ) {
        score += 100;
      }
      if (gName && (cleanModel.includes(gName) || gName.includes(cleanModel))) {
        score += 80;
      }
      if (gShort && cleanModel.includes(gShort)) {
        score += 60;
      }
      if (gDesc && cleanModel.length >= 4 && gDesc.includes(cleanModel)) {
        score += 70;
      }

      // Family heuristics for Gemini / Claude / GPT / Argon / Carbon
      const hasArgon = /\bargon\b/.test(cleanModel);
      const hasCarbon = /\bcarbon\b/.test(cleanModel);
      const hasGemini = /\b(?:gemini|neon|hydrogen|flash|pro)\b/.test(cleanModel);
      const hasClaudeOrGpt = /\b(?:claude|sonnet|opus|haiku|gpt|codex|o[134])\b/.test(cleanModel);

      if (hasArgon && /argon/.test(gName + ' ' + gDesc)) score += 90;
      if (hasCarbon && /carbon/.test(gName + ' ' + gDesc)) score += 90;
      if (hasGemini && !hasArgon && !hasCarbon && /gemini/.test(gName)) score += 50;
      if (hasClaudeOrGpt && /claude|gpt|partner|third[- ]?party/.test(gName + ' ' + gDesc)) score += 65;

      // Slight tie-breaker toward currently exhausted groups when scores tie.
      if (score > 0 && evaluateGroupBlocking(g).isExhausted) score += 5;

      if (score > bestScore) {
        bestScore = score;
        best = g;
      }
    }
    if (best && bestScore > 0) return best;
  }

  // No model matched — prefer any currently exhausted group, otherwise first group.
  const exhausted = groups.find(g => evaluateGroupBlocking(g).isExhausted);
  return exhausted || groups[0];
}

/**
 * Checks whether a previously blocking quota group is now ready to resume.
 * Returns { ready, reason, blockingWindow, targetResetAtMs, group }.
 */
export function checkQuotaReadyForResume(groups, {
  quotaGroup = '',
  modelName = '',
  previousBlockingWindow = '5h',
  previousTargetResetAtMs = null,
  armedBucketResetAtMs = null,
  armedBucket5hResetAtMs = null,
  armedBucketWeeklyResetAtMs = null,
  minTargetResetAtMs = null,
  quotaLimitReached = true,
  armedWithExhaustedQuota = true,
  bufferMs = 15_000,
  verifyQuota = true,
  nowMs = Date.now(),
} = {}) {
  const group = matchQuotaGroup(groups, modelName, quotaGroup);

  // Never resume automatically if no quota limit has actually been reached.
  if (!quotaLimitReached) {
    return {
      ready: false,
      reason: 'quota_not_exhausted',
      blockingWindow: 'none',
      targetResetAtMs: null,
      group,
    };
  }

  // Fallback when no live quota groups are available: rely strictly on the target timer.
  if (!group) {
    if (!previousTargetResetAtMs) {
      return { ready: false, reason: 'no_timer', blockingWindow: previousBlockingWindow, targetResetAtMs: null, group: null };
    }
    if (nowMs >= previousTargetResetAtMs + bufferMs) {
      return { ready: true, reason: 'timer_elapsed_unverified', blockingWindow: 'none', targetResetAtMs: previousTargetResetAtMs, group: null };
    }
    return { ready: false, reason: 'waiting_timer', blockingWindow: previousBlockingWindow, targetResetAtMs: previousTargetResetAtMs, group: null };
  }

  const state = evaluateGroupBlocking(group, nowMs);

  // Weekly exhaustion ALWAYS blocks even if 5h just refreshed!
  if (state.isExhausted) {
    // Preserve an explicit future individual-quota timer floor if the LS group bucket resets earlier.
    const stateReset = state.targetResetAtMs && state.targetResetAtMs > nowMs ? state.targetResetAtMs : null;
    const explicitFloor = Math.max(
      minTargetResetAtMs && minTargetResetAtMs > nowMs ? minTargetResetAtMs : 0,
      !armedWithExhaustedQuota && previousTargetResetAtMs && previousTargetResetAtMs > nowMs ? previousTargetResetAtMs : 0,
    ) || null;
    const futureReset = stateReset && explicitFloor
      ? Math.max(stateReset, explicitFloor)
      : (stateReset || explicitFloor || previousTargetResetAtMs);
    // If verifyQuota is disabled AND the original target timer + buffer has elapsed, still honor weekly override if weekly is 0%.
    if (
      !verifyQuota &&
      previousTargetResetAtMs &&
      nowMs >= previousTargetResetAtMs + bufferMs &&
      (!minTargetResetAtMs || nowMs >= minTargetResetAtMs + bufferMs) &&
      state.blockingWindow !== 'weekly' &&
      state.blockingWindow !== 'both'
    ) {
      return { ready: true, reason: 'timer_elapsed_override', blockingWindow: 'none', targetResetAtMs: previousTargetResetAtMs, group };
    }
    return {
      ready: false,
      reason: state.blockingWindow === 'weekly' || state.blockingWindow === 'both'
        ? 'weekly_still_exhausted'
        : (previousTargetResetAtMs && nowMs >= previousTargetResetAtMs + bufferMs ? 'awaiting_backend_refresh' : 'still_exhausted'),
      blockingWindow: state.blockingWindow,
      targetResetAtMs: futureReset,
      group,
    };
  }

  // Without either a confirmed 0% exhaustion or an explicit reset target, never fire blindly.
  if (!previousTargetResetAtMs && !armedWithExhaustedQuota) {
    return {
      ready: false,
      reason: 'no_timer',
      blockingWindow: previousBlockingWindow,
      targetResetAtMs: null,
      group,
    };
  }

  // The group now reports remainingFraction > 0 on BOTH 5h and weekly!
  // If we had an explicit timer that hasn't elapsed yet, only fire early when:
  // - the LS bucket was genuinely exhausted (0%) at arm time (armedWithExhaustedQuota === true),
  // - any explicit individual 429 reset floor (minTargetResetAtMs) has already elapsed, AND
  // - for every previously blocking window ('5h', 'weekly', or 'both'), the corresponding LS bucket
  //   is present AND either its resetTime genuinely rolled forward (> 30m past arm-time & target reset)
  //   OR its remainingFraction jumped >= 5% (early reset / clock skew).
  // Tasks armed from a 429/individual quota error while the LS bucket stayed > 0%
  // (armedWithExhaustedQuota === false) must wait strictly until previousTargetResetAtMs + bufferMs.
  const effectiveTarget = Math.max(previousTargetResetAtMs || 0, minTargetResetAtMs || 0) || null;
  if (effectiveTarget && nowMs < effectiveTarget) {
    const floorBlocking = Boolean(minTargetResetAtMs && nowMs < minTargetResetAtMs);
    if (armedWithExhaustedQuota && !floorBlocking) {
      const isBucketRefreshedEarly = (bucket, baselineResetAtMs) => {
        if (!bucket) return false;
        const rolledForward = Boolean(
          bucket.resetAtMs &&
          baselineResetAtMs &&
          bucket.resetAtMs > baselineResetAtMs + 30 * 60 * 1000,
        );
        const clearlyRefreshed = bucket.remainingFraction >= 0.05;
        return rolledForward || clearlyRefreshed;
      };

      let earlyReady = false;
      if (previousBlockingWindow === '5h') {
        const base5h = Math.max(effectiveTarget, armedBucket5hResetAtMs || armedBucketResetAtMs || 0);
        earlyReady = isBucketRefreshedEarly(group.bucket5h, base5h);
      } else if (previousBlockingWindow === 'weekly') {
        const baseWeekly = Math.max(effectiveTarget, armedBucketWeeklyResetAtMs || armedBucketResetAtMs || 0);
        earlyReady = isBucketRefreshedEarly(group.bucketWeekly, baseWeekly);
      } else if (previousBlockingWindow === 'both') {
        // Require BOTH 5h and weekly buckets to exist and show early refresh; never fall back from missing weekly to 5h.
        const base5h = armedBucket5hResetAtMs || armedBucketResetAtMs || effectiveTarget;
        const baseWeekly = armedBucketWeeklyResetAtMs || armedBucketResetAtMs || effectiveTarget;
        earlyReady = isBucketRefreshedEarly(group.bucket5h, base5h)
          && isBucketRefreshedEarly(group.bucketWeekly, baseWeekly);
      }

      if (earlyReady) {
        return { ready: true, reason: 'quota_refreshed_early', blockingWindow: 'none', targetResetAtMs: effectiveTarget, group };
      }
    }
    return {
      ready: false,
      reason: 'waiting_timer',
      blockingWindow: previousBlockingWindow,
      targetResetAtMs: effectiveTarget,
      group,
    };
  }

  // Timer elapsed (or no timer) and remainingFraction > 0 -> respect bufferMs after targetResetAtMs.
  if (effectiveTarget && nowMs < effectiveTarget + bufferMs) {
    return {
      ready: false,
      reason: 'waiting_buffer',
      blockingWindow: previousBlockingWindow,
      targetResetAtMs: effectiveTarget,
      group,
    };
  }

  return { ready: true, reason: 'quota_refreshed', blockingWindow: 'none', targetResetAtMs: effectiveTarget, group };
}

export function createQuotaTracker(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || loopbackFetch;
  const now = options.now || Date.now;
  const ttlMs = options.ttlMs ?? 5000;
  const onError = options.onError || ((msg, err) => {
    try { console.error(msg, err?.message || err); } catch {}
  });

  const shouldPersist = options.persistHistory !== false && Boolean(
    options.historyFilePath ||
    options.stateDir ||
    options.env === undefined ||
    options.env === process.env ||
    options.env?.QUOTA_AUTO_RESUME_STATE_DIR,
  );
  const resolvedStateDir = shouldPersist ? (options.stateDir || getStateDir(env)) : null;
  const historyFilePath = options.historyFilePath || (resolvedStateDir ? join(resolvedStateDir, 'quota_history.json') : null);
  const snapshotFilePath = options.snapshotFilePath || (resolvedStateDir ? join(resolvedStateDir, 'quota_snapshot.json') : null);

  let cached = { groups: [], cloudPaygo: false, fetchedAtMs: 0, source: 'none' };
  let rendererFallback = null;
  let inFlight = null;
  let historyDirty = false;
  let lastHistoryFlushMs = 0;
  let lastSnapshotFlushMs = 0;
  let lastSnapshotSig = '';
  const sampleHistory = new Map(); // `${group.displayName}::${bucket.window}` -> [{ atMs, remainingFraction, remainingPct, resetAtMs }]

  function pruneAndCompactBucket(arr, ts) {
    const cutoff = ts - HISTORY_RETENTION_MS;
    while (arr.length > 2 && arr[0].atMs < cutoff) arr.shift();

    // Compact older samples (> BURN_WINDOW_MS + 5m) to keep ring-buffer lightweight while preserving transitions.
    const recentCutoff = ts - BURN_WINDOW_MS - 5 * 60_000;
    if (arr.length > 60) {
      const compacted = [];
      for (let i = 0; i < arr.length; i++) {
        const cur = arr[i];
        if (cur.atMs >= recentCutoff || compacted.length === 0 || i === arr.length - 1) {
          compacted.push(cur);
          continue;
        }
        const prev = compacted[compacted.length - 1];
        const pctDelta = Math.abs((cur.remainingPct ?? 0) - (prev.remainingPct ?? 0));
        const resetChanged = Boolean(prev.resetAtMs && cur.resetAtMs && Math.abs(cur.resetAtMs - prev.resetAtMs) > 10 * 60_000);
        if (pctDelta >= 2 || resetChanged || cur.atMs - prev.atMs >= OLD_SAMPLE_MIN_SPACING_MS) {
          compacted.push(cur);
        }
      }
      arr.length = 0;
      arr.push(...compacted);
    }

    if (arr.length > MAX_SAMPLES_PER_BUCKET) {
      arr.splice(0, arr.length - MAX_SAMPLES_PER_BUCKET);
    }
  }

  function loadHistory() {
    if (!historyFilePath) return;
    try {
      const parsed = JSON.parse(readFileSync(historyFilePath, 'utf8').replace(/^\uFEFF/, ''));
      const buckets = parsed?.buckets && typeof parsed.buckets === 'object' ? parsed.buckets : null;
      if (!buckets) return;
      const ts = now();
      for (const [key, list] of Object.entries(buckets)) {
        if (!Array.isArray(list)) continue;
        const cleaned = [];
        for (const pt of list) {
          if (!pt || typeof pt !== 'object') continue;
          const atMs = Number(pt.atMs);
          const remainingFraction = Number(pt.remainingFraction);
          if (!Number.isFinite(atMs) || !Number.isFinite(remainingFraction)) continue;
          if (ts - atMs > HISTORY_RETENTION_MS || atMs > ts + 60_000) continue;
          const clamped = Math.max(0, Math.min(1, remainingFraction));
          cleaned.push({
            atMs: Math.round(atMs),
            remainingFraction: clamped,
            remainingPct: Number.isFinite(Number(pt.remainingPct)) ? Math.round(Number(pt.remainingPct)) : Math.round(clamped * 100),
            resetAtMs: Number.isFinite(Number(pt.resetAtMs)) && Number(pt.resetAtMs) > 0 ? Math.round(Number(pt.resetAtMs)) : null,
          });
        }
        cleaned.sort((a, b) => a.atMs - b.atMs);
        pruneAndCompactBucket(cleaned, ts);
        if (cleaned.length > 0) {
          sampleHistory.set(key, cleaned);
        }
      }
    } catch {}
  }

  function flushHistory(force = false) {
    if (!historyFilePath) return false;
    if (!force && !historyDirty) return false;
    const ts = now();
    if (!force && lastHistoryFlushMs > 0 && ts - lastHistoryFlushMs < HISTORY_FLUSH_INTERVAL_MS) {
      return false;
    }
    try {
      const buckets = {};
      for (const [key, arr] of sampleHistory.entries()) {
        if (arr.length > 0) buckets[key] = arr;
      }
      atomicWriteJsonSync(historyFilePath, {
        version: 1,
        updatedAtMs: ts,
        retentionHours: Math.round(HISTORY_RETENTION_MS / 3_600_000),
        buckets,
      });
      historyDirty = false;
      lastHistoryFlushMs = ts;
      return true;
    } catch (err) {
      onError('[quota-auto-resume] failed to save quota history:', err);
      return false;
    }
  }

  function persistSnapshot(enrichedGroups, ts, source) {
    if (!snapshotFilePath || !Array.isArray(enrichedGroups) || enrichedGroups.length === 0) return;
    const sig = enrichedGroups
      .map(g => `${g.displayName}:${(g.buckets || []).map(b => `${b.window}=${b.remainingPct}/${b.resetAtMs || 0}/${b.burnRate?.etaMinutes || ''}`).join(',')}`)
      .join('|');
    if (sig === lastSnapshotSig && ts - lastSnapshotFlushMs < SNAPSHOT_FLUSH_INTERVAL_MS) {
      return;
    }
    try {
      const compactGroups = enrichedGroups.map(g => ({
        displayName: g.displayName,
        shortName: g.shortName,
        description: g.description,
        modelsInGroup: g.modelsInGroup,
        buckets: (g.buckets || []).map(b => ({
          window: b.window,
          displayName: b.displayName,
          remainingFraction: b.remainingFraction,
          remainingPct: b.remainingPct,
          exhausted: b.exhausted,
          resetAtMs: b.resetAtMs,
          burnRate: b.burnRate || null,
        })),
      }));
      atomicWriteJsonSync(snapshotFilePath, {
        updatedAtMs: ts,
        source,
        groups: compactGroups,
      });
      lastSnapshotSig = sig;
      lastSnapshotFlushMs = ts;
    } catch (err) {
      onError('[quota-auto-resume] failed to save quota snapshot:', err);
    }
  }

  loadHistory();

  function recordSamples(groups, ts) {
    if (!Array.isArray(groups) || !groups.length) return;
    let significantChange = false;
    for (const g of groups) {
      if (!g || !Array.isArray(g.buckets)) continue;
      for (const b of g.buckets) {
        if (!b || !b.window) continue;
        const key = `${g.displayName}::${b.window}`;
        let arr = sampleHistory.get(key);
        if (!arr) {
          arr = [];
          sampleHistory.set(key, arr);
        }
        const point = {
          atMs: ts,
          remainingFraction: b.remainingFraction,
          remainingPct: b.remainingPct,
          resetAtMs: b.resetAtMs || null,
        };
        const prev = arr[arr.length - 1];
        if (prev) {
          const jumpedUp = point.remainingFraction > prev.remainingFraction + 0.02;
          const resetRolled = Boolean(prev.resetAtMs && point.resetAtMs && point.resetAtMs > prev.resetAtMs + 10 * 60 * 1000);
          const changed = Math.abs(point.remainingFraction - prev.remainingFraction) >= 0.001 || point.resetAtMs !== prev.resetAtMs;
          if (!changed && ts - prev.atMs < 30_000) {
            continue;
          }
          if (jumpedUp || resetRolled || Math.abs(point.remainingPct - prev.remainingPct) >= 1) {
            significantChange = true;
          }
        } else {
          significantChange = true;
        }
        arr.push(point);
        pruneAndCompactBucket(arr, ts);
        historyDirty = true;
      }
    }
    if (historyDirty) {
      flushHistory(significantChange);
    }
  }

  function enrichGroupsWithBurnRate(groups, ts) {
    if (!Array.isArray(groups) || !groups.length) return [];
    return groups.map(g => {
      const buckets = (g.buckets || []).map(b => {
        const key = `${g.displayName}::${b.window}`;
        const history = sampleHistory.get(key) || [];
        const burnRate = computeBurnRate(history, ts, b.resetAtMs);
        const winMs = b.window === 'weekly' ? SPARKLINE_WINDOW_WEEKLY_MS : SPARKLINE_WINDOW_5H_MS;
        const sparkline = buildSparklineSeries(history, ts, { windowMs: winMs, maxPoints: 32 });
        const analytics = computeBucketAnalytics(history, ts, SPARKLINE_WINDOW_5H_MS);
        return { ...b, burnRate, sparkline, analytics };
      });
      return {
        ...g,
        buckets,
        bucket5h: buckets.find(b => b.window === '5h') || null,
        bucketWeekly: buckets.find(b => b.window === 'weekly') || null,
      };
    });
  }

  function observeRendererQuota(rawGroups) {
    if (!Array.isArray(rawGroups)) return;
    const ts = now();
    const groups = normalizeQuotaGroups(rawGroups);
    recordSamples(groups, ts);
    const enriched = enrichGroupsWithBurnRate(groups, ts);
    rendererFallback = { groups: enriched, fetchedAtMs: ts, source: 'renderer' };
    persistSnapshot(enriched, ts, 'renderer');
  }

  async function fetchFromLanguageServer() {
    const lsAddr = env.ANTIGRAVITY_LS_ADDRESS?.trim();
    const csrf = env.ANTIGRAVITY_CSRF_TOKEN?.trim();
    if (!lsAddr || !csrf) return null;

    const callRpc = method => fetchImpl(`http://${lsAddr}/exa.language_server_pb.LanguageServerService/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-codeium-csrf-token': csrf },
      body: '{}',
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });

    try {
      const res = await callRpc('RetrieveUserQuotaSummary');
      if (!res.ok) return null;
      const data = await res.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
      const rawGroups = data?.response?.groups ?? data?.groups;
      const ts = now();
      const groups = normalizeQuotaGroups(Array.isArray(rawGroups) ? rawGroups : []);
      recordSamples(groups, ts);
      let cloudPaygo = false;
      if (groups.length === 0) {
        try {
          const statusRes = await callRpc('GetUserStatus');
          if (statusRes.ok) {
            const statusData = await statusRes.json();
            cloudPaygo = statusData?.userStatus?.userTier?.id === 'agy-business-paygo-tier';
          }
        } catch {}
      }
      const enriched = enrichGroupsWithBurnRate(groups, ts);
      persistSnapshot(enriched, ts, 'ls');
      return { groups: enriched, cloudPaygo, fetchedAtMs: ts, source: 'ls' };
    } catch {
      return null;
    }
  }

  async function getSnapshot(force = false) {
    const ts = now();
    if (!force && cached.fetchedAtMs > 0 && ts - cached.fetchedAtMs < ttlMs) {
      return { ...cached, groups: enrichGroupsWithBurnRate(cached.groups, ts) };
    }
    if (inFlight && !force) return inFlight;

    const promise = (async () => {
      const ls = await fetchFromLanguageServer();
      if (ls && (ls.groups.length > 0 || ls.cloudPaygo)) {
        cached = ls;
        return cached;
      }
      if (rendererFallback && now() - rendererFallback.fetchedAtMs < 120_000) {
        const curTs = now();
        cached = {
          ...rendererFallback,
          groups: enrichGroupsWithBurnRate(rendererFallback.groups, curTs),
          cloudPaygo: false,
        };
        return cached;
      }
      if (ls) {
        cached = ls;
        return cached;
      }
      return cached;
    })();

    inFlight = promise;
    try {
      return await promise;
    } finally {
      if (inFlight === promise) inFlight = null;
    }
  }

  function getCached() {
    const ts = now();
    if (!cached.groups.length) return cached;
    return { ...cached, groups: enrichGroupsWithBurnRate(cached.groups, ts) };
  }

  return {
    getSnapshot,
    getCached,
    observeRendererQuota,
    flushHistory,
    getBurnHistory: () => Object.fromEntries([...sampleHistory.entries()].map(([k, v]) => [k, v.slice()])),
  };
}
