// Pure scheduling policies for Auto-Resume:
// quiet hours, wall-clock schedule parsing, priority ordering, sequential queue gating,
// initial quota timing resolution, and error signal freshness checks.

import { evaluateGroupBlocking, matchQuotaGroup } from './quota_tracker.mjs';

/**
 * Parses an "HH:MM" local wall-clock time string into minutes since midnight.
 * @param {string} str
 * @returns {number | null}
 */
export function parseHhmmMinutes(str) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(str || '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Checks whether `nowMs` falls within configured local quiet hours (supports overnight wrap).
 * @param {number} nowMs
 * @param {Record<string, any>} [settings={}]
 * @returns {boolean}
 */
export function isWithinQuietHours(nowMs, settings = {}) {
  if (!settings?.quietHoursEnabled) return false;
  const startMin = parseHhmmMinutes(settings.quietHoursStart);
  const endMin = parseHhmmMinutes(settings.quietHoursEnd);
  if (startMin === null || endMin === null || startMin === endMin) return false;
  const d = new Date(nowMs);
  const curMin = d.getHours() * 60 + d.getMinutes();
  if (startMin < endMin) {
    return curMin >= startMin && curMin < endMin;
  }
  return curMin >= startMin || curMin < endMin;
}

/**
 * Computes the epoch ms when the currently active quiet-hours window ends, or null if inactive.
 * @param {number} nowMs
 * @param {Record<string, any>} [settings={}]
 * @returns {number | null}
 */
export function getQuietHoursEndMs(nowMs, settings = {}) {
  if (!isWithinQuietHours(nowMs, settings)) return null;
  const endMin = parseHhmmMinutes(settings.quietHoursEnd);
  if (endMin === null) return null;
  const candidate = new Date(nowMs);
  candidate.setHours(Math.floor(endMin / 60), endMin % 60, 0, 0);
  if (candidate.getTime() <= nowMs) {
    candidate.setDate(candidate.getDate() + 1);
  }
  return candidate.getTime();
}

/**
 * Resolves scheduled launch inputs (`scheduledAtMs`, `scheduledAt`, `delayMinutes`, `scheduleTime`)
 * into a validated future epoch timestamp in milliseconds, or null if none provided.
 * @param {Record<string, any>} [input={}]
 * @param {number} [nowMs=Date.now()]
 * @returns {number | null}
 */
export function resolveScheduledAtMs(input = {}, nowMs = Date.now()) {
  if (!input || typeof input !== 'object') return null;
  const maxFutureMs = 14 * 24 * 60 * 60 * 1000;

  if (input.scheduledAtMs !== undefined && input.scheduledAtMs !== null && input.scheduledAtMs !== '') {
    const ms = Number(input.scheduledAtMs);
    if (Number.isFinite(ms) && ms > nowMs && ms - nowMs <= maxFutureMs) {
      return Math.round(ms);
    }
  }

  if (typeof input.scheduledAt === 'number' && Number.isFinite(input.scheduledAt)) {
    const ms = input.scheduledAt;
    if (ms > nowMs && ms - nowMs <= maxFutureMs) return Math.round(ms);
  } else if (typeof input.scheduledAt === 'string' && input.scheduledAt.trim()) {
    const raw = input.scheduledAt.trim();
    if (/^([01]\d|2[0-3]):([0-5]\d)$/.test(raw)) {
      input = { ...input, scheduleTime: raw };
    } else {
      const parsed = Date.parse(raw);
      if (Number.isFinite(parsed) && parsed > nowMs && parsed - nowMs <= maxFutureMs) {
        return Math.round(parsed);
      }
    }
  }

  if (input.delayMinutes !== undefined && input.delayMinutes !== null && input.delayMinutes !== '') {
    const mins = Number(input.delayMinutes);
    if (Number.isFinite(mins) && mins > 0) {
      const clamped = Math.max(1, Math.min(10_080, Math.round(mins)));
      return Math.round(nowMs + clamped * 60_000);
    }
  }

  if (typeof input.scheduleTime === 'string' && input.scheduleTime.trim()) {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(input.scheduleTime.trim());
    if (m) {
      const candidate = new Date(nowMs);
      candidate.setHours(Number(m[1]), Number(m[2]), 0, 0);
      if (candidate.getTime() <= nowMs + 10_000) {
        candidate.setDate(candidate.getDate() + 1);
      }
      return candidate.getTime();
    }
  }

  return null;
}

/**
 * Formats an epoch timestamp as local "HH:MM".
 * @param {number} ms
 * @returns {string}
 */
export function formatClockHhmm(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Russian pluralization for cycle counts ("1 цикл", "2 цикла", "5 циклов").
 * @param {number} n
 * @returns {string}
 */
export function formatCyclesRu(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} цикл`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} цикла`;
  return `${n} циклов`;
}

/**
 * Clamps loop cycle limit to [1, 20].
 * @param {unknown} value
 * @param {number} [fallback=3]
 * @returns {number}
 */
export function clampCycles(value, fallback = 3) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(20, n));
}

/**
 * Deduplicates and caps workspace directory paths for Git Guard.
 * @param {unknown} paths
 * @returns {string[]}
 */
export function normalizeWorkspacePaths(paths) {
  if (!Array.isArray(paths)) return [];
  return [...new Set(paths.map(p => String(p || '').trim()).filter(Boolean))].slice(0, 5);
}

/**
 * Returns tasks ordered by priority ascending, then targetResetAtMs, then armedAtMs.
 * @param {Record<string, any>} tasksMap
 * @returns {Array<Record<string, any>>}
 */
export function sortTasksByPriority(tasksMap) {
  return Object.values(tasksMap || {}).sort((a, b) => {
    const pa = Number.isFinite(a?.priority) ? a.priority : Number.MAX_SAFE_INTEGER;
    const pb = Number.isFinite(b?.priority) ? b.priority : Number.MAX_SAFE_INTEGER;
    if (pa !== pb) return pa - pb;
    const ta = a?.targetResetAtMs || Infinity;
    const tb = b?.targetResetAtMs || Infinity;
    if (ta !== tb) return ta - tb;
    return (a?.armedAtMs || 0) - (b?.armedAtMs || 0);
  });
}

export function makeErrorKey(signal) {
  if (!signal) return '';
  return `${signal.errorStepIdx ?? ''}|${signal.kind || ''}|${signal.recordedAtMs ? Math.floor(signal.recordedAtMs / 60_000) : ''}`;
}

export function isSignalActive(signal, localSnap, nowMs) {
  if (!signal) return false;
  if (nowMs - (signal.recordedAtMs || 0) >= 24 * 60 * 60 * 1000) return false;
  if (
    localSnap &&
    !localSnap.hasQuotaError &&
    localSnap.latestCompletedGenAtMs > (signal.recordedAtMs || 0)
  ) {
    return false;
  }
  return true;
}

export function buildLocalErrorSignal(localSnap) {
  if (!localSnap?.hasQuotaError || !localSnap?.quotaError) return null;
  return {
    ...localSnap.quotaError,
    parsedResetAtMs: localSnap.quotaError.resetAtMs,
    errorStepIdx: localSnap.errorStepIdx,
  };
}

export function isFreshForStandby(task, signal, localSnap, nowMs) {
  const lastResumedAt = task?.lastResumedAtMs || 0;
  const lastErrStep = Number.isInteger(task?.lastResumedErrorStepIdx) ? task.lastResumedErrorStepIdx : -1;

  const signalIsFresh = Boolean(
    signal &&
    (!lastResumedAt || (signal.recordedAtMs || 0) > lastResumedAt),
  );

  const localIsFresh = Boolean(
    localSnap?.hasQuotaError &&
    (!lastResumedAt ||
      (Number.isInteger(localSnap.errorStepIdx) && localSnap.errorStepIdx > lastErrStep) ||
      (lastErrStep < 0 && nowMs - lastResumedAt > 15_000)),
  );

  return {
    any: signalIsFresh || localIsFresh,
    signal: signalIsFresh ? signal : null,
    local: localIsFresh ? localSnap : null,
  };
}

export function resolveInitialTiming({ quotaGroups = [], modelName = '', preferredGroup = '', signal = null, nowMs = Date.now() } = {}) {
  const matchedGroup = matchQuotaGroup(quotaGroups, modelName || signal?.modelName || '', preferredGroup || '');
  const blocking = evaluateGroupBlocking(matchedGroup, nowMs);
  const hasSignalError = Boolean(signal && signal.isQuotaError !== false);
  const quotaLimitReached = Boolean(blocking.isExhausted || hasSignalError);

  if (!quotaLimitReached) {
    return {
      quotaGroup: matchedGroup?.displayName || preferredGroup || '',
      quotaGroupShort: matchedGroup?.shortName || preferredGroup || '',
      blockingWindow: 'none',
      targetResetAtMs: null,
      explicitResetAtMs: null,
      armedBucket5hResetAtMs: blocking.bucket5h?.resetAtMs || null,
      armedBucketWeeklyResetAtMs: blocking.bucketWeekly?.resetAtMs || null,
      quotaLimitReached: false,
      armedWithExhaustedQuota: false,
      bucket5h: blocking.bucket5h,
      bucketWeekly: blocking.bucketWeekly,
    };
  }

  let blockingWindow = 'unknown';
  let targetResetAtMs = null;
  let explicitResetAtMs = null;

  if (blocking.isExhausted) {
    blockingWindow = blocking.blockingWindow;
    targetResetAtMs = blocking.targetResetAtMs;
  } else if (signal?.parsedResetAtMs && signal.parsedResetAtMs > nowMs) {
    blockingWindow = signal.windowHint || (signal.kind === 'rate_limited' ? 'rate_limit' : '5h');
    targetResetAtMs = signal.parsedResetAtMs;
    explicitResetAtMs = signal.parsedResetAtMs;
  } else if (blocking.targetResetAtMs && blocking.targetResetAtMs > nowMs) {
    // Genuine quota error observed before LS quota API flipped to 0%: use soonest bucket reset.
    blockingWindow = blocking.bucket5h?.resetAtMs === blocking.targetResetAtMs ? '5h' : 'weekly';
    targetResetAtMs = blocking.targetResetAtMs;
  } else if (signal?.windowHint) {
    blockingWindow = signal.windowHint;
  }

  return {
    quotaGroup: matchedGroup?.displayName || preferredGroup || '',
    quotaGroupShort: matchedGroup?.shortName || preferredGroup || '',
    blockingWindow,
    targetResetAtMs,
    explicitResetAtMs,
    armedBucket5hResetAtMs: blocking.bucket5h?.resetAtMs || null,
    armedBucketWeeklyResetAtMs: blocking.bucketWeekly?.resetAtMs || null,
    quotaLimitReached: true,
    armedWithExhaustedQuota: blocking.isExhausted,
    bucket5h: blocking.bucket5h,
    bucketWeekly: blocking.bucketWeekly,
  };
}

/**
 * Evaluates sequential queue pacing (1-by-1 mode: previous chat RUN_STATE_IDLE + stagger seconds).
 * @param {Object} opts
 * @param {Record<string, any>} opts.state
 * @param {number} opts.nowMs
 * @param {Record<string, any>} opts.settings
 * @param {string} opts.currentConvId
 * @param {number} opts.launchedInTick
 * @param {Function} [opts.getConversationMeta]
 * @param {Function} [opts.saveState]
 * @returns {Promise<{ blocked: boolean, waitReason?: string, statusNote?: string }>}
 */
export async function evaluateSequentialQueueGate({
  state,
  nowMs,
  settings,
  currentConvId,
  launchedInTick,
  getConversationMeta,
  saveState,
}) {
  if (settings.queueMode !== 'sequential') return { blocked: false };
  if (launchedInTick > 0) {
    return {
      blocked: true,
      waitReason: 'queue_busy',
      statusNote: 'Queued (sequential mode — waiting for previous task)',
    };
  }

  const last = state.lastResumedTask;
  if (!last || !last.resumedAtMs) return { blocked: false };

  if (
    settings.queueWaitForIdle !== false &&
    !last.idleConfirmed &&
    last.conversationId &&
    last.conversationId !== currentConvId &&
    getConversationMeta
  ) {
    const meta = await getConversationMeta(last.conversationId).catch(() => null);
    if (meta?.runState === 'RUN_STATE_RUNNING') {
      return {
        blocked: true,
        waitReason: 'queue_busy',
        statusNote: 'Queued — previous conversation is still running',
      };
    }
    last.idleConfirmed = true;
    saveState?.();
  }

  const staggerMs = (settings.queueStaggerSec ?? 15) * 1000;
  if (staggerMs > 0) {
    const remainingMs = last.resumedAtMs + staggerMs - nowMs;
    if (remainingMs > 0) {
      return {
        blocked: true,
        waitReason: 'queue_stagger',
        statusNote: `Queued — stagger delay (${Math.ceil(remainingMs / 1000)}s)`,
      };
    }
  }

  state.lastResumedTask = null;
  saveState?.();
  return { blocked: false };
}
