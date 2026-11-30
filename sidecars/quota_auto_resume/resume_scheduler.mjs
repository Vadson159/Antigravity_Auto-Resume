import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { classifyQuotaError, parseResetTimeFromText } from './quota_errors.mjs';
import { checkQuotaReadyForResume, evaluateGroupBlocking, matchQuotaGroup } from './quota_tracker.mjs';
import { getStateDir } from './settings.mjs';
import { isConversationId } from './host_bridge.mjs';
import { captureGitBaseline, checkGitBaselineChanged } from './git_guard.mjs';

const MAX_HISTORY = 40;
const BASE_RETRY_DELAY_MS = 30_000;
const VERIFY_POLL_INTERVAL_MS = 30_000;
const RECENT_RESUMED_WINDOW_MS = 2 * 60 * 1000;
const IDLE_QUOTA_POLL_MS = 30_000;

function parseHhmmMinutes(str) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(str || '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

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

export function expandResumePrompt(template, context = {}) {
  const raw = String(template || '').trim();
  if (!raw) return 'Continue from where you left off.';

  const lastTask = String(context.lastUserInput || '').trim() || String(context.title || '').trim() || 'the current task';
  const replacements = {
    lasttask: lastTask,
    title: String(context.title || '').trim(),
    model: String(context.modelName || '').trim(),
    group: String(context.quotaGroupShort || context.quotaGroup || '').trim(),
    window: String(context.blockingWindow || '').trim(),
    cycle: String((Number(context.cyclesCompleted) || 0) + 1),
  };

  const expanded = raw
    .replace(/\{(lastTask|title|model|group|window|cycle)\}/gi, (_, key) => replacements[key.toLowerCase()] ?? '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  return expanded || 'Continue from where you left off.';
}

function clampCycles(value, fallback = 3) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(20, n));
}

function normalizeWorkspacePaths(paths) {
  if (!Array.isArray(paths)) return [];
  return [...new Set(paths.map(p => String(p || '').trim()).filter(Boolean))].slice(0, 5);
}

function sortTasksByPriority(tasksMap) {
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

export function createResumeScheduler({
  quotaTracker,
  settingsStore,
  conversationReader,
  sendMessage,
  getConversationMeta,
  notify = () => {},
  wakeLock = null,
  captureGitBaselineFn = captureGitBaseline,
  checkGitBaselineChangedFn = checkGitBaselineChanged,
  stateFilePath,
  env = process.env,
  now = Date.now,
} = {}) {
  const filePath = stateFilePath || join(getStateDir(env), 'state.json');

  // Persistent state:
  // tasks: map of conversationId -> active/armed task record
  // history: recent completed/canceled/failed resume events
  // dismissedErrors: map of conversationId -> errorKey so autoArmByDefault doesn't re-arm after user unchecks
  // stats: lifetime cumulative counters (totalResumed, totalSavedWaitMs)
  // lastResumedTask: tracks last launched conversation for sequential queue mode
  let state = loadState();
  // Runtime signals observed from hook_events.json, local SQLite DB, or CDP renderer DOM
  const observedQuotaHits = new Map(); // conversationId -> signal
  const lowQuotaAlertedKeys = new Map(); // `${group}::${window}` -> resetKey
  let lastProcessedHookTime = 0;
  let lastIdleQuotaPollMs = 0;
  let ticking = false;

  function loadState() {
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
      const tasks = parsed?.tasks && typeof parsed.tasks === 'object' ? parsed.tasks : {};
      let fallbackPriority = 0;
      for (const task of Object.values(tasks)) {
        if (!task || typeof task !== 'object') continue;
        if (typeof task.quotaLimitReached !== 'boolean') {
          task.quotaLimitReached = Boolean(task.armedWithExhaustedQuota || task.lastErrorText);
        }
        if (!task.quotaLimitReached) {
          task.status = 'standby';
          task.blockingWindow = 'none';
          task.targetResetAtMs = null;
          task.explicitResetAtMs = null;
          task.armedBucket5hResetAtMs = null;
          task.armedBucketWeeklyResetAtMs = null;
        }
        if (!Number.isFinite(task.explicitResetAtMs)) task.explicitResetAtMs = null;
        if (!Number.isFinite(task.armedBucket5hResetAtMs)) task.armedBucket5hResetAtMs = null;
        if (!Number.isFinite(task.armedBucketWeeklyResetAtMs)) task.armedBucketWeeklyResetAtMs = null;
        if (!Number.isFinite(task.priority)) {
          task.priority = fallbackPriority++;
        } else {
          fallbackPriority = Math.max(fallbackPriority, task.priority + 1);
        }
        if (!['once', 'until_done'].includes(task.loopMode)) task.loopMode = 'once';
        task.maxCycles = clampCycles(task.maxCycles, 3);
        task.cyclesCompleted = Number.isFinite(task.cyclesCompleted) && task.cyclesCompleted >= 0 ? Math.floor(task.cyclesCompleted) : 0;
        if (!Array.isArray(task.workspacePaths)) task.workspacePaths = [];
        if (!Array.isArray(task.gitBaseline)) task.gitBaseline = [];
        if (typeof task.lastUserInput !== 'string') task.lastUserInput = '';
        if (typeof task.waitReason !== 'string') task.waitReason = '';
      }

      const history = Array.isArray(parsed?.history) ? parsed.history.slice(0, MAX_HISTORY) : [];
      let stats = parsed?.stats && typeof parsed.stats === 'object'
        ? {
            totalResumed: Math.max(0, Math.floor(Number(parsed.stats.totalResumed) || 0)),
            totalSavedWaitMs: Math.max(0, Math.floor(Number(parsed.stats.totalSavedWaitMs) || 0)),
          }
        : null;

      if (!stats) {
        let totalResumed = 0;
        let totalSavedWaitMs = 0;
        for (const h of history) {
          if (h?.status === 'resumed') {
            totalResumed++;
            if (h.reason !== 'manual_trigger' && h.finishedAtMs && h.armedAtMs) {
              totalSavedWaitMs += Math.max(0, h.finishedAtMs - h.armedAtMs);
            }
          }
        }
        stats = { totalResumed, totalSavedWaitMs };
      }

      return {
        tasks,
        history,
        dismissedErrors: parsed?.dismissedErrors && typeof parsed.dismissedErrors === 'object' ? parsed.dismissedErrors : {},
        stats,
        lastResumedTask: parsed?.lastResumedTask && typeof parsed.lastResumedTask === 'object' ? parsed.lastResumedTask : null,
      };
    } catch {
      return {
        tasks: {},
        history: [],
        dismissedErrors: {},
        stats: { totalResumed: 0, totalSavedWaitMs: 0 },
        lastResumedTask: null,
      };
    }
  }

  function saveState() {
    try {
      mkdirSync(dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
      renameSync(tmp, filePath);
    } catch {}
  }

  function pushHistory(entry) {
    state.history = [
      entry,
      ...state.history.filter(h => !(h.conversationId === entry.conversationId && h.finishedAtMs === entry.finishedAtMs)),
    ].slice(0, MAX_HISTORY);
  }

  function updateWakeLock(settings = settingsStore.read()) {
    if (!wakeLock) return false;
    const hasActive5hTask = Object.values(state.tasks).some(
      t =>
        t &&
        t.quotaLimitReached &&
        (t.status === 'waiting' || t.status === 'verifying') &&
        (t.blockingWindow === '5h' || t.blockingWindow === 'rate_limit'),
    );
    const shouldHold = Boolean(settings.keepAwakeOn5h && hasActive5hTask);
    wakeLock.setActive(shouldHold);
    return shouldHold;
  }

  function makeErrorKey(signal) {
    if (!signal) return '';
    return `${signal.errorStepIdx ?? ''}|${signal.kind || ''}|${signal.recordedAtMs ? Math.floor(signal.recordedAtMs / 60_000) : ''}`;
  }

  function isSignalActive(signal, localSnap, nowMs) {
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

  function buildLocalErrorSignal(localSnap) {
    if (!localSnap?.hasQuotaError || !localSnap?.quotaError) return null;
    return {
      ...localSnap.quotaError,
      parsedResetAtMs: localSnap.quotaError.resetAtMs,
      errorStepIdx: localSnap.errorStepIdx,
    };
  }

  function isFreshForStandby(task, signal, localSnap, nowMs) {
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

  function resolveInitialTiming({ quotaGroups, modelName, preferredGroup, signal, nowMs }) {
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

  function checkLowQuotaWarnings(groups, settings) {
    if (!settings?.lowQuotaWarningEnabled || !Array.isArray(groups) || !groups.length) return;
    const thresholdPct = settings.lowQuotaWarningPct ?? 15;

    for (const g of groups) {
      if (!g || !Array.isArray(g.buckets)) continue;
      for (const b of g.buckets) {
        if (!b || !b.window) continue;
        const mapKey = `${g.displayName}::${b.window}`;
        const resetKey = `${b.resetAtMs || 'none'}`;

        // Clear alert state once quota refills well above threshold or rolls to a new reset window.
        if (b.remainingPct > thresholdPct + 5) {
          lowQuotaAlertedKeys.delete(mapKey);
          continue;
        }
        if (b.exhausted || b.remainingPct <= 0) {
          continue;
        }
        if (b.remainingPct <= thresholdPct) {
          if (lowQuotaAlertedKeys.get(mapKey) === resetKey) continue;
          lowQuotaAlertedKeys.set(mapKey, resetKey);

          const winLabel = b.window === 'weekly' ? 'Weekly' : b.window === '5h' ? '5h' : b.displayName;
          const etaPart = b.burnRate?.etaMinutes && b.burnRate.willExhaustBeforeReset
            ? ` (~${b.burnRate.etaMinutes}m left at current pace)`
            : '';
          void notify(
            'Low Quota Warning',
            `${g.shortName || g.displayName} ${winLabel} quota is at ${b.remainingPct}%${etaPart}.`,
            {
              event: 'low_quota',
              meta: {
                quotaGroup: g.shortName || g.displayName,
                window: b.window,
                remainingPct: b.remainingPct,
                burnRate: b.burnRate || null,
              },
            },
          );
        }
      }
    }
  }

  /**
   * Transitions a pre-armed standby task into active waiting once its conversation actually hits a quota limit.
   */
  async function activateStandbyTask(task, { signal = null, localSnap = null, quotaSnap = null, nowMs = now() } = {}) {
    if (!task || task.quotaLimitReached) return false;
    const freshQuota = quotaSnap || await quotaTracker.getSnapshot(true);
    const local = localSnap ?? (conversationReader?.inspectLocal(task.conversationId, nowMs) || null);
    const effectiveSignal = signal || buildLocalErrorSignal(local);
    const freshModel = String(effectiveSignal?.modelName || local?.modelDisplayName || '').trim();
    const effectiveModel = freshModel || String(task.modelName || '').trim();
    const modelChanged = Boolean(freshModel && task.modelName && freshModel.toLowerCase() !== task.modelName.toLowerCase());

    const timing = resolveInitialTiming({
      quotaGroups: freshQuota.groups,
      modelName: effectiveModel,
      preferredGroup: modelChanged ? '' : (task.quotaGroup || ''),
      signal: effectiveSignal,
      nowMs,
    });
    if (!timing.quotaLimitReached) return false;

    const savedCtx = conversationReader?.readConversationContext?.(task.conversationId) || null;
    const mergedWorkspacePaths = normalizeWorkspacePaths([
      ...(effectiveSignal?.workspacePaths || []),
      ...(task.workspacePaths || []),
      ...(savedCtx?.workspacePaths || []),
    ]);
    if (mergedWorkspacePaths.length > 0) {
      task.workspacePaths = mergedWorkspacePaths;
      task.gitBaseline = await captureGitBaselineFn(mergedWorkspacePaths).catch(() => []);
    }
    const freshLastInput = effectiveSignal?.lastUserInput || savedCtx?.lastUserInput || '';
    if (freshLastInput) {
      task.lastUserInput = String(freshLastInput).trim().slice(0, 400);
    }

    task.modelName = effectiveModel;
    task.quotaGroup = timing.quotaGroup || task.quotaGroup;
    task.quotaGroupShort = timing.quotaGroupShort || task.quotaGroupShort;
    task.blockingWindow = timing.blockingWindow;
    task.targetResetAtMs = timing.targetResetAtMs;
    task.explicitResetAtMs = timing.explicitResetAtMs;
    task.armedBucket5hResetAtMs = timing.armedBucket5hResetAtMs;
    task.armedBucketWeeklyResetAtMs = timing.armedBucketWeeklyResetAtMs;
    task.quotaLimitReached = true;
    task.armedWithExhaustedQuota = timing.armedWithExhaustedQuota;
    task.status = 'waiting';
    task.armedAtMs = nowMs;
    task.updatedAtMs = nowMs;
    task.baselineUserStepIdx = local?.latestUserStepIdx ?? -1;
    task.baselineCompletedGenStepIdx = local?.latestCompletedGenStepIdx ?? -1;
    task.errorStepIdx = local?.errorStepIdx ?? effectiveSignal?.errorStepIdx ?? -1;
    task.lastErrorText = effectiveSignal?.diagnostic || local?.quotaError?.diagnostic || task.lastErrorText || '';
    task.statusNote = '';
    task.waitReason = '';
    task.gitWarning = null;
    task.gitWarnedAtMs = 0;
    saveState();
    updateWakeLock();
    return true;
  }

  /**
   * Records a quota-limit observation from the Stop hook, local DB, or renderer DOM/fiber.
   */
  async function observeQuotaHit(conversationId, signal = {}) {
    if (!isConversationId(conversationId)) return null;
    const nowMs = now();
    const baseText = signal.errorText || signal.diagnostic || '';
    const refNowMs = signal.recordedAtMs || nowMs;
    const classified = signal.kind
      ? { isQuotaError: true, ...signal }
      : classifyQuotaError(baseText, refNowMs);
    if (!classified.isQuotaError) return null;
    const reparsed = signal.kind && (!signal.parsedResetAtMs || !signal.windowHint) && baseText
      ? parseResetTimeFromText(baseText, refNowMs)
      : null;

    const prev = observedQuotaHits.get(conversationId);
    const diagnostic = classified.diagnostic || signal.diagnostic || '';
    const source = signal.source || 'unknown';
    // Preserve first-seen timestamp for repeated polling of the same DOM/fiber error so stale banners don't stay perpetually fresh.
    const samePolledSignal = Boolean(
      !signal.recordedAtMs &&
      prev &&
      prev.source === source &&
      prev.diagnostic === diagnostic,
    );

    const workspacePaths = normalizeWorkspacePaths(signal.workspacePaths);
    const normalized = {
      conversationId,
      kind: classified.kind || 'quota_exhausted',
      diagnostic,
      modelName: String(signal.modelName || '').trim(),
      projectId: String(signal.projectId || '').trim(),
      title: String(signal.title || '').trim(),
      lastUserInput: String(signal.lastUserInput || '').trim().slice(0, 400),
      workspacePaths,
      parsedResetAtMs: signal.parsedResetAtMs || classified.resetAtMs || reparsed?.resetAtMs || null,
      windowHint: signal.windowHint || classified.windowHint || reparsed?.windowHint || null,
      errorStepIdx: Number.isInteger(signal.errorStepIdx) ? signal.errorStepIdx : null,
      source,
      recordedAtMs: signal.recordedAtMs || (samePolledSignal ? prev.recordedAtMs : nowMs),
    };

    const merged = {
      ...prev,
      ...normalized,
      modelName: normalized.modelName || prev?.modelName || '',
      projectId: normalized.projectId || prev?.projectId || '',
      title: normalized.title || prev?.title || '',
      lastUserInput: normalized.lastUserInput || prev?.lastUserInput || '',
      workspacePaths: normalized.workspacePaths.length ? normalized.workspacePaths : (prev?.workspacePaths || []),
      parsedResetAtMs: normalized.parsedResetAtMs || prev?.parsedResetAtMs || null,
      windowHint: normalized.windowHint || prev?.windowHint || null,
    };
    observedQuotaHits.set(conversationId, merged);

    const localSnap = conversationReader?.inspectLocal(conversationId, nowMs) || null;
    if (!isSignalActive(merged, localSnap, nowMs)) {
      return merged;
    }

    const existingTask = state.tasks[conversationId];
    if (existingTask) {
      let enriched = false;
      if (merged.title && !existingTask.title) {
        existingTask.title = merged.title;
        enriched = true;
      }
      if (merged.lastUserInput && !existingTask.lastUserInput) {
        existingTask.lastUserInput = merged.lastUserInput;
        enriched = true;
      }
      if (merged.workspacePaths.length > 0) {
        const combinedPaths = normalizeWorkspacePaths([
          ...(existingTask.workspacePaths || []),
          ...merged.workspacePaths,
        ]);
        if (combinedPaths.length !== (existingTask.workspacePaths || []).length) {
          existingTask.workspacePaths = combinedPaths;
          enriched = true;
        }
        if (!Array.isArray(existingTask.gitBaseline) || existingTask.gitBaseline.length === 0) {
          existingTask.gitBaseline = await captureGitBaselineFn(combinedPaths).catch(() => []);
          enriched = true;
        }
      }
      if (enriched) {
        existingTask.updatedAtMs = nowMs;
        saveState();
      }
    }
    if (existingTask && !existingTask.quotaLimitReached) {
      const freshness = isFreshForStandby(existingTask, merged, localSnap, nowMs);
      if (freshness.any) {
        await activateStandbyTask(existingTask, { signal: freshness.signal || merged, localSnap, nowMs });
      }
      return merged;
    }

    // If autoArmByDefault is enabled, automatically arm unless the user explicitly unchecked this error
    // or autoArmScope === '5h_only' and the blocking limit is weekly.
    const settings = settingsStore.read();
    const errorKey = makeErrorKey(merged);
    if (
      settings.autoArmByDefault &&
      !existingTask &&
      state.dismissedErrors[conversationId] !== errorKey
    ) {
      if (settings.autoArmScope === '5h_only') {
        const snap = await quotaTracker.getSnapshot(false);
        const preview = resolveInitialTiming({
          quotaGroups: snap.groups,
          modelName: merged.modelName || localSnap?.modelDisplayName || '',
          signal: merged,
          nowMs,
        });
        const isWeeklyLimit =
          preview.blockingWindow === 'weekly' ||
          preview.blockingWindow === 'both' ||
          merged.windowHint === 'weekly' ||
          localSnap?.quotaError?.windowHint === 'weekly';
        if (isWeeklyLimit) {
          return merged;
        }
      }

      await arm(conversationId, {
        modelName: merged.modelName,
        projectId: merged.projectId,
        title: merged.title,
        lastUserInput: merged.lastUserInput,
        workspacePaths: merged.workspacePaths,
        autoArmed: true,
      });
    }

    return merged;
  }

  /**
   * Arms auto-resume for a conversation (triggered by checking the inline or sidebar checkbox).
   */
  async function arm(conversationId, opts = {}) {
    if (!isConversationId(conversationId)) {
      throw new Error('Invalid conversationId');
    }
    const nowMs = now();
    const settings = settingsStore.read();
    const quotaSnap = await quotaTracker.getSnapshot(false);
    const localSnap = conversationReader?.inspectLocal(conversationId, nowMs) || null;
    const savedCtx = conversationReader?.readConversationContext?.(conversationId) || null;
    const rawSignal = observedQuotaHits.get(conversationId) || null;
    const signal = isSignalActive(rawSignal, localSnap, nowMs) ? rawSignal : null;

    let meta = null;
    if ((!opts.projectId && !signal?.projectId) || (!opts.title && !signal?.title)) {
      meta = await getConversationMeta?.(conversationId).catch(() => null);
    }

    const prev = state.tasks[conversationId];
    const modelName = String(
      opts.modelName || localSnap?.modelDisplayName || signal?.modelName || savedCtx?.modelName || prev?.modelName || '',
    ).trim();

    const timing = resolveInitialTiming({
      quotaGroups: quotaSnap.groups,
      modelName,
      preferredGroup: opts.quotaGroup || prev?.quotaGroup || '',
      signal: signal || buildLocalErrorSignal(localSnap),
      nowMs,
    });

    const isStandby = !timing.quotaLimitReached;
    const resumePrompt = String(
      opts.resumePrompt || prev?.resumePrompt || settings.resumePrompt || 'Continue from where you left off.',
    ).trim();

    const existingPriorities = Object.values(state.tasks)
      .filter(t => t && t.conversationId !== conversationId && Number.isFinite(t.priority))
      .map(t => t.priority);
    const nextPriority = existingPriorities.length ? Math.max(...existingPriorities) + 1 : 0;
    const priority = Number.isFinite(Number(opts.priority))
      ? Math.max(0, Math.floor(Number(opts.priority)))
      : (prev && Number.isFinite(prev.priority) ? prev.priority : nextPriority);

    const loopMode = ['once', 'until_done'].includes(opts.loopMode)
      ? opts.loopMode
      : (prev?.loopMode || settings.defaultLoopMode || 'once');
    const maxCycles = opts.maxCycles !== undefined
      ? clampCycles(opts.maxCycles, settings.defaultMaxCycles || 3)
      : (prev?.maxCycles || settings.defaultMaxCycles || 3);

    const workspacePaths = normalizeWorkspacePaths([
      ...(opts.workspacePaths || []),
      ...(signal?.workspacePaths || []),
      ...(savedCtx?.workspacePaths || []),
      ...(prev?.workspacePaths || []),
    ]);
    const gitBaseline = workspacePaths.length > 0
      ? await captureGitBaselineFn(workspacePaths).catch(() => [])
      : (prev?.gitBaseline || []);
    const lastUserInput = String(
      opts.lastUserInput || signal?.lastUserInput || savedCtx?.lastUserInput || prev?.lastUserInput || '',
    ).trim().slice(0, 400);

    const task = {
      conversationId,
      projectId: String(opts.projectId || signal?.projectId || meta?.projectId || prev?.projectId || '').trim(),
      title: String(opts.title || signal?.title || meta?.title || prev?.title || '').trim(),
      armed: true,
      status: isStandby ? 'standby' : 'waiting',
      autoArmed: Boolean(opts.autoArmed),
      priority,
      loopMode,
      maxCycles,
      cyclesCompleted: prev?.cyclesCompleted || 0,
      modelName,
      quotaGroup: timing.quotaGroup,
      quotaGroupShort: timing.quotaGroupShort,
      blockingWindow: timing.blockingWindow,
      targetResetAtMs: timing.targetResetAtMs,
      explicitResetAtMs: timing.explicitResetAtMs,
      armedBucket5hResetAtMs: timing.armedBucket5hResetAtMs,
      armedBucketWeeklyResetAtMs: timing.armedBucketWeeklyResetAtMs,
      quotaLimitReached: timing.quotaLimitReached,
      armedWithExhaustedQuota: timing.armedWithExhaustedQuota,
      resumePrompt,
      lastUserInput,
      workspacePaths,
      gitBaseline,
      gitWarning: null,
      gitWarnedAtMs: 0,
      waitReason: '',
      armedAtMs: prev?.armedAtMs || nowMs,
      updatedAtMs: nowMs,
      baselineUserStepIdx: localSnap?.latestUserStepIdx ?? prev?.baselineUserStepIdx ?? -1,
      baselineCompletedGenStepIdx: localSnap?.latestCompletedGenStepIdx ?? prev?.baselineCompletedGenStepIdx ?? -1,
      errorStepIdx: localSnap?.errorStepIdx ?? signal?.errorStepIdx ?? prev?.errorStepIdx ?? -1,
      lastErrorText: signal?.diagnostic || localSnap?.quotaError?.diagnostic || (isStandby ? '' : prev?.lastErrorText || ''),
      lastResumedAtMs: prev?.lastResumedAtMs || 0,
      lastResumedErrorStepIdx: prev?.lastResumedErrorStepIdx ?? -1,
      attempts: 0,
      nextAttemptAtMs: null,
      lastVerifyAtMs: 0,
      lastAttemptError: '',
      statusNote: '',
    };

    state.tasks[conversationId] = task;
    delete state.dismissedErrors[conversationId];
    saveState();
    updateWakeLock(settings);

    if (settings.notifyOnArm) {
      const label = task.title || conversationId.slice(0, 8);
      if (isStandby) {
        void notify('Auto-Resume Armed', `Will auto-resume "${label}" only if quota runs out.`, {
          event: 'armed',
          meta: { conversationId, status: 'standby' },
        });
      } else {
        const targetStr = task.targetResetAtMs
          ? new Date(task.targetResetAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          : 'quota refresh';
        void notify('Auto-Resume Armed', `Will resume "${label}" after ${targetStr}.`, {
          event: 'armed',
          meta: { conversationId, status: 'waiting', targetResetAtMs: task.targetResetAtMs },
        });
      }
    }

    return task;
  }

  /**
   * Disarms (cancels) auto-resume for a conversation.
   */
  function disarm(conversationId, reason = 'user_unchecked') {
    if (!isConversationId(conversationId)) return false;
    const existing = state.tasks[conversationId];
    const signal = observedQuotaHits.get(conversationId);

    if (reason === 'user_unchecked' && signal) {
      state.dismissedErrors[conversationId] = makeErrorKey(signal);
    }

    if (!existing) {
      saveState();
      return false;
    }

    delete state.tasks[conversationId];
    if (reason !== 'user_unchecked') {
      pushHistory({
        conversationId,
        title: existing.title,
        modelName: existing.modelName,
        quotaGroup: existing.quotaGroupShort || existing.quotaGroup,
        blockingWindow: existing.blockingWindow,
        status: 'canceled',
        reason,
        armedAtMs: existing.armedAtMs,
        finishedAtMs: now(),
      });
    }
    saveState();
    updateWakeLock();
    return true;
  }

  function updateTask(conversationId, patch = {}) {
    const task = state.tasks[conversationId];
    if (!task) return null;
    if (typeof patch.resumePrompt === 'string' && patch.resumePrompt.trim()) {
      task.resumePrompt = patch.resumePrompt.trim().slice(0, 2000);
    }
    if (['once', 'until_done'].includes(patch.loopMode)) {
      task.loopMode = patch.loopMode;
    }
    if (patch.maxCycles !== undefined) {
      task.maxCycles = clampCycles(patch.maxCycles, task.maxCycles || 3);
    }
    if (typeof patch.quotaGroup === 'string' && patch.quotaGroup.trim()) {
      const snap = quotaTracker.getCached();
      const groupChanged = patch.quotaGroup.trim().toLowerCase() !== String(task.quotaGroup || '').trim().toLowerCase()
        && patch.quotaGroup.trim().toLowerCase() !== String(task.quotaGroupShort || '').trim().toLowerCase();
      const matched = matchQuotaGroup(snap.groups, task.modelName, patch.quotaGroup);
      if (matched) {
        const blocking = evaluateGroupBlocking(matched, now());
        task.quotaGroup = matched.displayName;
        task.quotaGroupShort = matched.shortName;
        if (blocking.isExhausted) {
          task.quotaLimitReached = true;
          task.armedWithExhaustedQuota = true;
          task.armedBucket5hResetAtMs = blocking.bucket5h?.resetAtMs || null;
          task.armedBucketWeeklyResetAtMs = blocking.bucketWeekly?.resetAtMs || null;
          if (task.status === 'standby') task.status = 'waiting';
          task.blockingWindow = blocking.blockingWindow;
          task.targetResetAtMs = blocking.targetResetAtMs;
        } else if (groupChanged) {
          // Never carry the old group's exhaustion flag onto a healthy group (prevents spurious quota_refreshed_early).
          task.armedWithExhaustedQuota = false;
          task.armedBucket5hResetAtMs = blocking.bucket5h?.resetAtMs || null;
          task.armedBucketWeeklyResetAtMs = blocking.bucketWeekly?.resetAtMs || null;
          if (!task.lastErrorText) {
            task.quotaLimitReached = false;
            if (task.status !== 'paused') task.status = 'standby';
            task.blockingWindow = 'none';
            task.targetResetAtMs = null;
            task.explicitResetAtMs = null;
          } else {
            task.targetResetAtMs = task.explicitResetAtMs && task.explicitResetAtMs > now()
              ? Math.max(task.explicitResetAtMs, blocking.targetResetAtMs || 0)
              : (blocking.targetResetAtMs || null);
            task.blockingWindow = blocking.bucket5h?.resetAtMs === blocking.targetResetAtMs
              ? '5h'
              : blocking.bucketWeekly?.resetAtMs === blocking.targetResetAtMs
                ? 'weekly'
                : '5h';
          }
        }
      } else {
        task.quotaGroup = patch.quotaGroup.trim().slice(0, 120);
        task.quotaGroupShort = task.quotaGroup;
      }
    }
    if (patch.priority !== undefined && Number.isFinite(Number(patch.priority))) {
      reorderTask(conversationId, Number(patch.priority));
      updateWakeLock();
      return state.tasks[conversationId] || task;
    }
    task.updatedAtMs = now();
    saveState();
    updateWakeLock();
    return task;
  }

  function reorderTask(conversationId, directionOrIndex) {
    const ordered = sortTasksByPriority(state.tasks);
    const idx = ordered.findIndex(t => t.conversationId === conversationId);
    if (idx < 0) return null;

    let targetIdx = idx;
    if (directionOrIndex === 'up') {
      targetIdx = Math.max(0, idx - 1);
    } else if (directionOrIndex === 'down') {
      targetIdx = Math.min(ordered.length - 1, idx + 1);
    } else if (Number.isFinite(Number(directionOrIndex))) {
      targetIdx = Math.max(0, Math.min(ordered.length - 1, Math.floor(Number(directionOrIndex))));
    }

    const [moved] = ordered.splice(idx, 1);
    ordered.splice(targetIdx, 0, moved);
    const nowMs = now();
    ordered.forEach((t, i) => {
      t.priority = i;
      t.updatedAtMs = nowMs;
    });
    saveState();
    return ordered;
  }

  async function unpauseTask(conversationId) {
    const task = state.tasks[conversationId];
    if (!task) return null;
    if (Array.isArray(task.workspacePaths) && task.workspacePaths.length > 0) {
      task.gitBaseline = await captureGitBaselineFn(task.workspacePaths).catch(() => []);
    } else {
      task.gitBaseline = [];
    }
    task.gitWarning = null;
    task.gitWarnedAtMs = 0;
    task.waitReason = '';
    task.statusNote = '';
    task.status = task.quotaLimitReached ? 'waiting' : 'standby';
    task.updatedAtMs = now();
    saveState();
    updateWakeLock();
    return task;
  }

  function clearHistory() {
    state.history = [];
    saveState();
    return true;
  }

  async function executeResume(task, reason = 'quota_refreshed') {
    const nowMs = now();
    const settings = settingsStore.read();
    task.status = 'resuming';
    task.waitReason = '';
    task.gitWarning = null;
    task.updatedAtMs = nowMs;
    task.attempts = (task.attempts || 0) + 1;
    saveState();

    const rawTemplate = task.resumePrompt || settings.resumePrompt;
    const promptToSend = expandResumePrompt(rawTemplate, task);

    try {
      await sendMessage(task.conversationId, promptToSend, {
        projectId: task.projectId,
      });

      const finishedAtMs = now();
      const waitMs = reason === 'manual_trigger' ? 0 : Math.max(0, finishedAtMs - (task.armedAtMs || finishedAtMs));
      const completedCycle = (task.cyclesCompleted || 0) + 1;
      const maxCycles = task.loopMode === 'until_done' ? clampCycles(task.maxCycles, settings.defaultMaxCycles || 3) : 1;
      const shouldContinueLoop = task.loopMode === 'until_done' && completedCycle < maxCycles;
      const prevBlockingWindow = task.blockingWindow;

      state.stats = state.stats || { totalResumed: 0, totalSavedWaitMs: 0 };
      state.stats.totalResumed += 1;
      if (waitMs > 0) state.stats.totalSavedWaitMs += waitMs;
      state.lastResumedTask = {
        conversationId: task.conversationId,
        resumedAtMs: finishedAtMs,
        idleConfirmed: false,
      };

      observedQuotaHits.delete(task.conversationId);

      pushHistory({
        conversationId: task.conversationId,
        title: task.title,
        modelName: task.modelName,
        quotaGroup: task.quotaGroupShort || task.quotaGroup,
        blockingWindow: prevBlockingWindow,
        resumePrompt: promptToSend,
        status: 'resumed',
        reason,
        cycle: completedCycle,
        maxCycles,
        waitMs,
        armedAtMs: task.armedAtMs,
        finishedAtMs,
      });

      if (shouldContinueLoop) {
        task.cyclesCompleted = completedCycle;
        task.status = 'standby';
        task.quotaLimitReached = false;
        task.armedWithExhaustedQuota = false;
        task.blockingWindow = 'none';
        task.targetResetAtMs = null;
        task.explicitResetAtMs = null;
        task.armedBucket5hResetAtMs = null;
        task.armedBucketWeeklyResetAtMs = null;
        task.attempts = 0;
        task.nextAttemptAtMs = null;
        task.lastAttemptError = '';
        task.lastErrorText = '';
        task.statusNote = '';
        task.waitReason = '';
        task.gitWarning = null;
        task.gitWarnedAtMs = 0;
        task.lastResumedAtMs = finishedAtMs;
        task.lastResumedErrorStepIdx = Number.isInteger(task.errorStepIdx) ? task.errorStepIdx : -1;
        task.updatedAtMs = finishedAtMs;
      } else {
        delete state.tasks[task.conversationId];
      }

      saveState();
      updateWakeLock(settings);

      if (settings.notifyOnResume || (settings.webhookEnabled && settings.webhookUrl)) {
        const cycleLabel = task.loopMode === 'until_done' ? ` (cycle ${completedCycle}/${maxCycles})` : '';
        const winText = prevBlockingWindow === 'weekly' || prevBlockingWindow === 'both' ? 'weekly' : '5h';
        void notify(
          'Auto-Resume',
          `Resumed "${task.title || task.conversationId.slice(0, 8)}" after ${winText} quota reset${cycleLabel}.`,
          {
            event: 'resumed',
            meta: {
              conversationId: task.conversationId,
              title: task.title,
              blockingWindow: prevBlockingWindow,
              cycle: completedCycle,
              maxCycles,
              waitMs,
              loopRemaining: shouldContinueLoop,
            },
          },
        );
      }
      return {
        ok: true,
        status: 'resumed',
        finishedAtMs,
        cycle: completedCycle,
        maxCycles,
        rearmedStandby: shouldContinueLoop,
      };
    } catch (err) {
      const errMsg = String(err?.message || err || 'send-message failed').slice(0, 300);
      task.lastAttemptError = errMsg;
      task.updatedAtMs = now();
      if (task.attempts < settings.maxRetries) {
        const delayMs = BASE_RETRY_DELAY_MS * Math.pow(2, Math.max(0, task.attempts - 1));
        task.status = 'waiting';
        task.nextAttemptAtMs = task.updatedAtMs + delayMs;
        task.statusNote = `Retry ${task.attempts}/${settings.maxRetries} scheduled after error: ${errMsg}`;
        saveState();
        updateWakeLock(settings);
        return { ok: false, retrying: true, error: errMsg };
      }

      delete state.tasks[task.conversationId];
      pushHistory({
        conversationId: task.conversationId,
        title: task.title,
        modelName: task.modelName,
        quotaGroup: task.quotaGroupShort || task.quotaGroup,
        blockingWindow: task.blockingWindow,
        status: 'failed',
        reason: errMsg,
        armedAtMs: task.armedAtMs,
        finishedAtMs: now(),
      });
      saveState();
      updateWakeLock(settings);

      if (settings.notifyOnResume || (settings.webhookEnabled && settings.webhookUrl)) {
        void notify('Auto-Resume Failed', `Could not resume "${task.title || task.conversationId.slice(0, 8)}": ${errMsg}`, {
          event: 'failed',
          meta: { conversationId: task.conversationId, title: task.title, error: errMsg },
        });
      }
      return { ok: false, retrying: false, error: errMsg };
    }
  }

  async function resumeNow(conversationId) {
    if (!isConversationId(conversationId)) throw new Error('Invalid conversationId');
    let task = state.tasks[conversationId];
    if (!task) {
      task = await arm(conversationId);
    }
    return executeResume(task, 'manual_trigger');
  }

  async function ingestHookEvents() {
    if (!conversationReader) return;
    const events = conversationReader.readHookEvents();
    for (const ev of events) {
      if (!ev?.conversationId || !ev.recordedAtMs) continue;
      if (ev.recordedAtMs <= lastProcessedHookTime) continue;
      await observeQuotaHit(ev.conversationId, { ...ev, source: 'stop_hook' });
    }
    const maxTs = events.reduce((m, e) => Math.max(m, Number(e?.recordedAtMs) || 0), lastProcessedHookTime);
    lastProcessedHookTime = maxTs;
  }

  async function checkManualProgression(task, nowMs) {
    // 1. Check local SQLite conversation DB for new user messages or completed generations.
    const local = conversationReader?.inspectLocal(task.conversationId, nowMs);
    if (local) {
      if (task.baselineUserStepIdx >= 0 && local.latestUserStepIdx > task.baselineUserStepIdx) {
        return 'user_already_continued';
      }
      if (
        !local.hasQuotaError &&
        task.baselineCompletedGenStepIdx >= 0 &&
        local.latestCompletedGenStepIdx > task.baselineCompletedGenStepIdx &&
        local.latestCompletedGenAtMs > task.armedAtMs
      ) {
        return 'generation_already_resumed';
      }
    }

    // 2. Check ConversationService runState.
    if (getConversationMeta) {
      const meta = await getConversationMeta(task.conversationId).catch(() => null);
      if (meta?.title && !task.title) task.title = meta.title;
      if (meta?.projectId && !task.projectId) task.projectId = meta.projectId;
      if (meta?.runState === 'RUN_STATE_RUNNING') {
        return 'conversation_already_running';
      }
    }

    return null;
  }

  async function checkSequentialQueueGate(nowMs, settings, currentConvId, launchedInTick) {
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
      saveState();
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
    saveState();
    return { blocked: false };
  }

  async function tryLaunchTask(task, check, { nowMs, settings, launchedInTick, bufferMs, quotaSnapRef }) {
    // 1. Quiet Hours check (before hitting uncached quota RPC so overnight quiet hours don't spam LS RPCs)
    if (isWithinQuietHours(nowMs, settings)) {
      const note = `Quiet hours active — will resume after ${settings.quietHoursEnd}`;
      if (task.status !== 'waiting' || task.waitReason !== 'quiet_hours' || task.statusNote !== note) {
        task.status = 'waiting';
        task.waitReason = 'quiet_hours';
        task.statusNote = note;
        task.updatedAtMs = nowMs;
        saveState();
      }
      return false;
    }

    // 2. Sequential queue gate (RUN_STATE_IDLE / stagger delay) before uncached quota RPC
    const seqGate = await checkSequentialQueueGate(nowMs, settings, task.conversationId, launchedInTick);
    if (seqGate.blocked) {
      if (task.status !== 'waiting' || task.waitReason !== seqGate.waitReason || task.statusNote !== seqGate.statusNote) {
        task.status = 'waiting';
        task.waitReason = seqGate.waitReason;
        task.statusNote = seqGate.statusNote;
        task.updatedAtMs = nowMs;
        saveState();
      }
      return false;
    }

    // 3. Git / Branch Guard check
    if (settings.gitGuardEnabled !== false && Array.isArray(task.gitBaseline) && task.gitBaseline.length > 0) {
      const gitCheck = await checkGitBaselineChangedFn(task.gitBaseline).catch(() => ({ changed: false }));
      if (gitCheck?.changed) {
        const shortOld = String(gitCheck.oldCommit || '').slice(0, 7);
        const shortNew = String(gitCheck.newCommit || '').slice(0, 7);
        const note = gitCheck.reason === 'branch_changed'
          ? `Paused: git branch changed (${gitCheck.oldBranch} → ${gitCheck.newBranch})`
          : `Paused: new git commits (${shortOld} → ${shortNew})`;
        task.status = 'paused';
        task.waitReason = 'git_changed';
        task.gitWarning = gitCheck;
        task.statusNote = note;
        task.updatedAtMs = nowMs;
        if (!task.gitWarnedAtMs) {
          task.gitWarnedAtMs = nowMs;
          void notify(
            'Auto-Resume Paused (Git Guard)',
            `"${task.title || task.conversationId.slice(0, 8)}": ${note}`,
            {
              event: 'git_guard_paused',
              meta: { conversationId: task.conversationId, ...gitCheck },
            },
          );
        }
        saveState();
        updateWakeLock(settings);
        return false;
      }
    }

    // 4. Authoritative uncached quota verification right before firing
    let effectiveReason = check.reason;
    if (quotaSnapRef && settings.verifyQuotaBeforeResume !== false && quotaSnapRef.current?.source !== 'none') {
      quotaSnapRef.current = await quotaTracker.getSnapshot(true);
      const freshCheck = checkQuotaReadyForResume(quotaSnapRef.current.groups, {
        quotaGroup: task.quotaGroup,
        modelName: task.modelName,
        previousBlockingWindow: task.blockingWindow,
        previousTargetResetAtMs: task.targetResetAtMs,
        armedBucket5hResetAtMs: task.armedBucket5hResetAtMs || null,
        armedBucketWeeklyResetAtMs: task.armedBucketWeeklyResetAtMs || null,
        minTargetResetAtMs: task.explicitResetAtMs || null,
        quotaLimitReached: true,
        armedWithExhaustedQuota: Boolean(task.armedWithExhaustedQuota),
        bufferMs,
        verifyQuota: true,
        nowMs: now(),
      });
      if (!freshCheck.ready) {
        task.blockingWindow = freshCheck.blockingWindow || task.blockingWindow;
        if (freshCheck.targetResetAtMs) task.targetResetAtMs = freshCheck.targetResetAtMs;
        task.status = freshCheck.reason === 'awaiting_backend_refresh' ? 'verifying' : 'waiting';
        task.lastVerifyAtMs = now();
        task.updatedAtMs = now();
        saveState();
        return false;
      }
      effectiveReason = freshCheck.reason;
    }

    await executeResume(task, effectiveReason);
    return true;
  }

  /**
   * Main wall-clock scheduler tick (safe across OS sleep/hibernation).
   */
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      await ingestHookEvents();

      const nowMs = now();
      const settings = settingsStore.read();
      const orderedTasks = sortTasksByPriority(state.tasks);

      if (orderedTasks.length === 0) {
        updateWakeLock(settings);
        if (nowMs - lastIdleQuotaPollMs >= IDLE_QUOTA_POLL_MS) {
          lastIdleQuotaPollMs = nowMs;
          const idleSnap = await quotaTracker.getSnapshot(false).catch(() => null);
          if (idleSnap?.groups?.length) {
            checkLowQuotaWarnings(idleSnap.groups, settings);
          }
        }
        return;
      }

      const bufferMs = (settings.resetBufferSec ?? 15) * 1000;
      const quotaSnapRef = { current: await quotaTracker.getSnapshot(false) };
      checkLowQuotaWarnings(quotaSnapRef.current.groups, settings);

      let launchedInTick = 0;

      for (const task of orderedTasks) {
        const convId = task.conversationId;
        if (!state.tasks[convId] || task.status === 'resuming') continue;

        // Backoff guard after a failed send attempt.
        if (task.nextAttemptAtMs && nowMs < task.nextAttemptAtMs) continue;

        // Pre-armed task while quota has NOT been reached yet: never auto-send on timer resets.
        // Only activate into active waiting if THIS conversation actually hits a quota limit.
        if (!task.quotaLimitReached) {
          const localSnap = conversationReader?.inspectLocal(convId, nowMs) || null;
          const rawSignal = observedQuotaHits.get(convId) || null;
          const activeSignal = isSignalActive(rawSignal, localSnap, nowMs) ? rawSignal : null;
          const freshness = isFreshForStandby(task, activeSignal, localSnap, nowMs);
          if (freshness.any) {
            await activateStandbyTask(task, {
              signal: freshness.signal,
              localSnap: freshness.local || localSnap,
              nowMs,
            });
            continue;
          }

          let changed = false;
          const matched = matchQuotaGroup(quotaSnapRef.current.groups, task.modelName, task.quotaGroup);
          if (matched && task.quotaGroup !== matched.displayName) {
            task.quotaGroup = matched.displayName;
            task.quotaGroupShort = matched.shortName;
            changed = true;
          }
          if (task.status !== 'standby' || task.blockingWindow !== 'none' || task.targetResetAtMs !== null || task.statusNote !== '' || task.waitReason !== '') {
            task.status = 'standby';
            task.blockingWindow = 'none';
            task.targetResetAtMs = null;
            task.statusNote = '';
            task.waitReason = '';
            changed = true;
          }
          if (changed) {
            task.updatedAtMs = nowMs;
            saveState();
          }
          continue;
        }

        // Cancel if user manually resumed / continued the conversation.
        const progressedReason = await checkManualProgression(task, nowMs);
        if (progressedReason) {
          disarm(convId, progressedReason);
          continue;
        }

        // Paused by Git Guard (requires explicit user unpause or Resume Now).
        if (task.status === 'paused') {
          continue;
        }

        let check = checkQuotaReadyForResume(quotaSnapRef.current.groups, {
          quotaGroup: task.quotaGroup,
          modelName: task.modelName,
          previousBlockingWindow: task.blockingWindow,
          previousTargetResetAtMs: task.targetResetAtMs,
          armedBucket5hResetAtMs: task.armedBucket5hResetAtMs || null,
          armedBucketWeeklyResetAtMs: task.armedBucketWeeklyResetAtMs || null,
          minTargetResetAtMs: task.explicitResetAtMs || null,
          quotaLimitReached: true,
          armedWithExhaustedQuota: Boolean(task.armedWithExhaustedQuota),
          bufferMs,
          verifyQuota: settings.verifyQuotaBeforeResume !== false,
          nowMs,
        });

        // If auto-armed with 5h-only policy and quota rolled over to weekly, disarm cleanly.
        if (
          task.autoArmed &&
          settings.autoArmScope === '5h_only' &&
          (check.blockingWindow === 'weekly' || check.blockingWindow === 'both')
        ) {
          disarm(convId, 'weekly_limit_skipped');
          continue;
        }

        // Update live group / timer metadata (crucial when 5h resets while weekly is still 0%!).
        let changed = false;
        if (check.group) {
          if (task.quotaGroup !== check.group.displayName) {
            task.quotaGroup = check.group.displayName;
            task.quotaGroupShort = check.group.shortName;
            changed = true;
          }
        }
        const isExhaustedReason =
          check.reason === 'still_exhausted' ||
          check.reason === 'weekly_still_exhausted' ||
          check.reason === 'awaiting_backend_refresh';
        if (!task.armedWithExhaustedQuota && isExhaustedReason) {
          task.armedWithExhaustedQuota = true;
          if (check.group?.bucket5h?.resetAtMs) task.armedBucket5hResetAtMs = check.group.bucket5h.resetAtMs;
          if (check.group?.bucketWeekly?.resetAtMs) task.armedBucketWeeklyResetAtMs = check.group.bucketWeekly.resetAtMs;
          changed = true;
        } else if (isExhaustedReason && check.group) {
          if (!task.armedBucket5hResetAtMs && check.group.bucket5h?.resetAtMs) {
            task.armedBucket5hResetAtMs = check.group.bucket5h.resetAtMs;
            changed = true;
          }
          if (!task.armedBucketWeeklyResetAtMs && check.group.bucketWeekly?.resetAtMs) {
            task.armedBucketWeeklyResetAtMs = check.group.bucketWeekly.resetAtMs;
            changed = true;
          }
        }
        if (check.blockingWindow && check.blockingWindow !== 'none' && task.blockingWindow !== check.blockingWindow) {
          task.blockingWindow = check.blockingWindow;
          changed = true;
        }
        if (check.targetResetAtMs && check.targetResetAtMs !== task.targetResetAtMs) {
          task.targetResetAtMs = check.targetResetAtMs;
          changed = true;
        }

        if (!check.ready) {
          if (check.reason === 'awaiting_backend_refresh') {
            task.status = 'verifying';
            task.waitReason = '';
            task.statusNote = 'Reset time reached; verifying quota refresh...';
            changed = true;
            // Force-refresh quota periodically while verifying backend flip.
            if (nowMs - (task.lastVerifyAtMs || 0) >= VERIFY_POLL_INTERVAL_MS) {
              task.lastVerifyAtMs = nowMs;
              quotaSnapRef.current = await quotaTracker.getSnapshot(true);
              check = checkQuotaReadyForResume(quotaSnapRef.current.groups, {
                quotaGroup: task.quotaGroup,
                modelName: task.modelName,
                previousBlockingWindow: task.blockingWindow,
                previousTargetResetAtMs: task.targetResetAtMs,
                armedBucket5hResetAtMs: task.armedBucket5hResetAtMs || null,
                armedBucketWeeklyResetAtMs: task.armedBucketWeeklyResetAtMs || null,
                minTargetResetAtMs: task.explicitResetAtMs || null,
                quotaLimitReached: true,
                armedWithExhaustedQuota: Boolean(task.armedWithExhaustedQuota),
                bufferMs,
                verifyQuota: settings.verifyQuotaBeforeResume !== false,
                nowMs: now(),
              });
              if (check.ready) {
                const launched = await tryLaunchTask(task, check, {
                  nowMs: now(),
                  settings,
                  launchedInTick,
                  bufferMs,
                  quotaSnapRef: null, // Already force-refreshed right above
                });
                if (launched) launchedInTick++;
                continue;
              }
            }
          } else {
            if (task.status !== 'waiting') {
              task.status = 'waiting';
              changed = true;
            }
            const nextWaitReason = check.reason === 'weekly_still_exhausted' ? 'weekly_blocked' : '';
            if (task.waitReason !== nextWaitReason) {
              task.waitReason = nextWaitReason;
              changed = true;
            }
            const note = check.reason === 'weekly_still_exhausted'
              ? 'Weekly quota exhausted; waiting for weekly reset'
              : check.reason === 'waiting_buffer'
                ? `Quota reset; waiting ${settings.resetBufferSec}s buffer`
                : '';
            if (task.statusNote !== note) {
              task.statusNote = note;
              changed = true;
            }
          }
          if (changed) {
            task.updatedAtMs = nowMs;
            saveState();
          }
          continue;
        }

        const launched = await tryLaunchTask(task, check, {
          nowMs: now(),
          settings,
          launchedInTick,
          bufferMs,
          quotaSnapRef,
        });
        if (launched) launchedInTick++;
      }

      updateWakeLock(settings);
    } finally {
      ticking = false;
    }
  }

  /**
   * Returns a complete view for a single conversation (used by both the inline chat injector and sidebar).
   */
  function getConversationState(conversationId, { modelName = '' } = {}) {
    const nowMs = now();
    const quotaSnap = quotaTracker.getCached();
    const localSnap = conversationId ? conversationReader?.inspectLocal(conversationId, nowMs) : null;
    const rawSignal = conversationId ? observedQuotaHits.get(conversationId) : null;
    const signal = isSignalActive(rawSignal, localSnap, nowMs) ? rawSignal : null;
    const task = conversationId ? state.tasks[conversationId] || null : null;
    const recentHistory = conversationId
      ? state.history.find(h => h.conversationId === conversationId && nowMs - (h.finishedAtMs || 0) < RECENT_RESUMED_WINDOW_MS) || null
      : null;

    const effectiveModel = modelName || task?.modelName || localSnap?.modelDisplayName || signal?.modelName || '';
    const matchedGroup = matchQuotaGroup(quotaSnap.groups, effectiveModel, task?.quotaGroup || '');
    const blocking = evaluateGroupBlocking(matchedGroup, nowMs);

    const hasQuotaError = Boolean(localSnap?.hasQuotaError || signal);

    const activeTaskTarget = task?.quotaLimitReached ? task.targetResetAtMs : null;
    const activeTaskWindow = task?.quotaLimitReached && task.blockingWindow && task.blockingWindow !== 'none'
      ? task.blockingWindow
      : null;

    const targetResetAtMs = activeTaskTarget
      ?? (blocking.isExhausted ? blocking.targetResetAtMs : null)
      ?? signal?.parsedResetAtMs
      ?? localSnap?.quotaError?.resetAtMs
      ?? blocking.targetResetAtMs
      ?? null;

    const blockingWindow = activeTaskWindow
      || (blocking.isExhausted ? blocking.blockingWindow : null)
      || signal?.windowHint
      || localSnap?.quotaError?.windowHint
      || (blocking.bucket5h?.resetAtMs === targetResetAtMs ? '5h' : blocking.bucketWeekly?.resetAtMs === targetResetAtMs ? 'weekly' : 'unknown');

    return {
      conversationId: conversationId || '',
      hasQuotaError,
      groupExhausted: blocking.isExhausted,
      isArmed: Boolean(task?.armed),
      task,
      recentHistory,
      modelName: effectiveModel,
      matchedGroup,
      blockingWindow,
      targetResetAtMs,
      bucket5h: blocking.bucket5h,
      bucketWeekly: blocking.bucketWeekly,
      errorDiagnostic: localSnap?.quotaError?.diagnostic || signal?.diagnostic || task?.lastErrorText || '',
    };
  }

  function getOverview(activeConversationId = '', activeModelName = '') {
    const nowMs = now();
    const quotaSnap = quotaTracker.getCached();
    const settings = settingsStore.read();
    const quietHoursActive = isWithinQuietHours(nowMs, settings);
    const quietHoursEndAtMs = quietHoursActive ? getQuietHoursEndMs(nowMs, settings) : null;
    return {
      nowMs,
      settings,
      quotaGroups: quotaSnap.groups,
      quotaSource: quotaSnap.source,
      quotaFetchedAtMs: quotaSnap.fetchedAtMs,
      cloudPaygo: quotaSnap.cloudPaygo,
      quietHoursActive,
      quietHoursEndAtMs,
      wakeLockActive: Boolean(wakeLock?.isActive?.()),
      stats: {
        totalResumed: state.stats?.totalResumed || 0,
        totalSavedWaitMs: state.stats?.totalSavedWaitMs || 0,
      },
      active: getConversationState(activeConversationId, { modelName: activeModelName }),
      armedTasks: sortTasksByPriority(state.tasks),
      history: state.history.slice(0, 20),
    };
  }

  return {
    arm,
    disarm,
    updateTask,
    reorderTask,
    unpauseTask,
    clearHistory,
    resumeNow,
    observeQuotaHit,
    tick,
    updateWakeLock,
    getConversationState,
    getOverview,
    getState: () => state,
  };
}
