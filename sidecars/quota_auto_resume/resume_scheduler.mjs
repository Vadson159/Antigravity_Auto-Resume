import { dirname, join } from 'node:path';
import { atomicWriteJsonSync } from './fs_utils.mjs';
import { classifyQuotaError, parseResetTimeFromText } from './quota_errors.mjs';
import { checkQuotaReadyForResume, evaluateGroupBlocking, matchQuotaGroup } from './quota_tracker.mjs';
import { getStateDir } from './settings.mjs';
import { isConversationId } from './host_bridge.mjs';
import { captureGitBaseline, checkGitBaselineChanged } from './git_guard.mjs';
import { expandResumePrompt, formatHandoff } from './prompt_expander.mjs';
import {
  buildLocalErrorSignal,
  clampCycles,
  evaluateSequentialQueueGate,
  formatClockHhmm,
  formatCyclesRu,
  getQuietHoursEndMs,
  isFreshForStandby,
  isSignalActive,
  isWithinQuietHours,
  makeErrorKey,
  normalizeWorkspacePaths,
  resolveInitialTiming,
  resolveScheduledAtMs,
  sortTasksByPriority,
} from './queue_policy.mjs';
import {
  MAX_HISTORY,
  loadSchedulerState,
  readHandoffCheckpoint,
  saveHandoffCheckpoint,
  saveSchedulerState,
} from './state_store.mjs';

export {
  expandResumePrompt,
  formatHandoff,
  getQuietHoursEndMs,
  isWithinQuietHours,
  resolveScheduledAtMs,
};

const BASE_RETRY_DELAY_MS = 30_000;
const VERIFY_POLL_INTERVAL_MS = 30_000;
const RECENT_RESUMED_WINDOW_MS = 2 * 60 * 1000;
const IDLE_QUOTA_POLL_MS = 30_000;
const DEFAULT_WAKE_JUMP_THRESHOLD_MS = 60_000;
const DEFAULT_WAKE_GRACE_MS = 15_000;

/**
 * @param {{
 *   quotaTracker?: any,
 *   settingsStore?: any,
 *   conversationReader?: any,
 *   sendMessage?: Function,
 *   getConversationMeta?: Function,
 *   notify?: Function,
 *   wakeLock?: any,
 *   captureGitBaselineFn?: Function,
 *   checkGitBaselineChangedFn?: Function,
 *   writeJsonImpl?: Function,
 *   onError?: Function,
 *   stateFilePath?: string,
 *   env?: Record<string, any>,
 *   now?: () => number,
 *   wakeJumpThresholdMs?: number,
 *   wakeGraceMs?: number,
 * }} [options]
 */
export function createResumeScheduler({
  quotaTracker = undefined,
  settingsStore = undefined,
  conversationReader = undefined,
  sendMessage = undefined,
  getConversationMeta = undefined,
  notify = (_title, _body, _meta) => {},
  wakeLock = null,
  captureGitBaselineFn = captureGitBaseline,
  checkGitBaselineChangedFn = checkGitBaselineChanged,
  writeJsonImpl = atomicWriteJsonSync,
  onError = (msg, err) => {
    try { console.error(msg, err?.message || err); } catch {}
  },
  stateFilePath = undefined,
  env = process.env,
  now = Date.now,
  wakeJumpThresholdMs = DEFAULT_WAKE_JUMP_THRESHOLD_MS,
  wakeGraceMs = undefined,
} = {}) {
  const filePath = stateFilePath || join(getStateDir(env), 'state.json');
  const stateDir = stateFilePath ? dirname(stateFilePath) : getStateDir(env);
  const explicitWakeGrace = wakeGraceMs !== undefined && wakeGraceMs !== null;
  const configuredWakeGraceMs = explicitWakeGrace
    ? Math.max(0, Math.floor(Number(wakeGraceMs) || 0))
    : DEFAULT_WAKE_GRACE_MS;
  const autoDetectWakeJump = explicitWakeGrace ? configuredWakeGraceMs > 0 : now === Date.now;

  // Persistent state:
  // tasks: map of conversationId -> active/armed task record
  // history: recent completed/canceled/failed resume events
  // dismissedErrors: map of conversationId -> errorKey so autoArmByDefault doesn't re-arm after user unchecks
  // stats: lifetime cumulative counters (totalResumed, totalSavedWaitMs)
  // lastResumedTask: tracks last launched conversation for sequential queue mode
  const loadedState = loadSchedulerState(filePath);
  const recoveredOnBoot = Boolean(loadedState._recoveredCount);
  delete loadedState._recoveredCount;
  const state = loadedState;

  // Runtime signals observed from hook_events.json, local SQLite DB, or CDP renderer DOM
  const observedQuotaHits = new Map(); // conversationId -> signal
  const lowQuotaAlertedKeys = new Map(); // `${group}::${window}` -> resetKey
  let lastProcessedHookTime = 0;
  let lastIdleQuotaPollMs = 0;
  let lastTickMs = 0;
  let wakeGraceUntilMs = 0;
  let ticking = false;

  function saveState() {
    saveSchedulerState(filePath, state, { writeJsonImpl, onError });
  }

  if (recoveredOnBoot) {
    saveState();
  }

  function resolveLatestHandoff(conversationId, taskHandoff = null, minSavedAtMs = 0) {
    const isFresh = cp => Boolean(cp && (!minSavedAtMs || (cp.savedAtMs || 0) > minSavedAtMs));
    const diskRaw = readHandoffCheckpoint(stateDir, conversationId);
    const disk = isFresh(diskRaw) ? diskRaw : null;
    const local = isFresh(taskHandoff) ? taskHandoff : null;
    if (!disk) return local;
    if (!local) return disk;
    return (disk.savedAtMs || 0) >= (local.savedAtMs || 0) ? disk : local;
  }

  function saveCheckpoint(conversationId, input = {}) {
    if (!isConversationId(conversationId)) {
      throw new Error('Invalid conversationId');
    }
    const nowMs = now();
    const checkpoint = saveHandoffCheckpoint(stateDir, conversationId, input, {
      nowMs,
      writeJsonImpl,
    });
    const task = state.tasks[conversationId];
    if (task) {
      task.handoff = checkpoint;
      task.updatedAtMs = nowMs;
      saveState();
    }
    return checkpoint;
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
        (t.status === 'waiting' || t.status === 'verifying') &&
        ((t.quotaLimitReached && (t.blockingWindow === '5h' || t.blockingWindow === 'rate_limit')) ||
          Boolean(t.scheduledAtMs && t.scheduledAtMs - now() <= 6 * 3600_000)),
    );
    const shouldHold = Boolean(settings.keepAwakeOn5h && hasActive5hTask);
    wakeLock.setActive(shouldHold, { acOnly: Boolean(settings.keepAwakeAcOnly) });
    return shouldHold;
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
    const freshLastInput = effectiveSignal?.lastUserInput || savedCtx?.lastUserInput || local?.lastUserInput || '';
    if (freshLastInput) {
      task.lastUserInput = String(freshLastInput).trim().slice(0, 400);
    }
    const latestHandoff = resolveLatestHandoff(task.conversationId, task.handoff);
    if (latestHandoff) {
      task.handoff = latestHandoff;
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
    /** @type {Record<string, any>} */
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
   * Handles a clean normal agent stop (NO_TOOL_CALL + fullyIdle === true).
   * Closes an until_done loop task that is waiting in standby after >= 1 resume cycle,
   * moves it to history as "completed", and sends a Toast/Webhook notification.
   */
  function observeNormalStop(conversationId, signal = {}) {
    if (!isConversationId(conversationId)) return false;
    const reason = String(signal.terminationReason || '').trim().toUpperCase();
    if (reason !== 'NO_TOOL_CALL' || signal.fullyIdle !== true) return false;

    const task = state.tasks[conversationId];
    if (!task || task.loopMode !== 'until_done') return false;
    if (task.status !== 'standby' || task.quotaLimitReached) return false;
    if (!task.cyclesCompleted || task.cyclesCompleted <= 0) return false;

    const nowMs = now();
    const recordedAtMs = Number(signal.recordedAtMs) || nowMs;
    const lastResumedAt = Number(task.lastResumedAtMs) || 0;
    if (lastResumedAt > 0 && recordedAtMs < lastResumedAt) return false;

    delete state.tasks[conversationId];
    observedQuotaHits.delete(conversationId);

    const cycles = task.cyclesCompleted;
    const maxCycles = task.maxCycles || 3;
    const settings = settingsStore.read();

    pushHistory({
      conversationId,
      title: task.title,
      modelName: task.modelName,
      quotaGroup: task.quotaGroupShort || task.quotaGroup,
      blockingWindow: 'none',
      status: 'completed',
      reason: 'loop_completed',
      cycle: cycles,
      maxCycles,
      armedAtMs: task.armedAtMs,
      finishedAtMs: nowMs,
    });

    saveState();
    updateWakeLock(settings);

    if (settings.notifyOnResume !== false || (settings.webhookEnabled && settings.webhookUrl)) {
      const label = task.title || conversationId.slice(0, 8);
      const isRu = settings.language === 'ru';
      const title = isRu ? 'Задача готова' : 'Task Completed';
      const body = isRu
        ? `Задача «${label}» завершена за ${formatCyclesRu(cycles)}.`
        : `Task "${label}" completed in ${cycles} ${cycles === 1 ? 'cycle' : 'cycles'}.`;
      void notify(title, body, {
        event: 'completed',
        meta: {
          conversationId,
          title: task.title,
          cyclesCompleted: cycles,
          maxCycles,
        },
      });
    }

    return true;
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

    const explicitSchedule = resolveScheduledAtMs(opts, nowMs);
    const scheduledAtMs = explicitSchedule ?? (!timing.quotaLimitReached && prev?.scheduledAtMs && prev.scheduledAtMs > nowMs ? prev.scheduledAtMs : null);
    const isScheduledOnly = !timing.quotaLimitReached && Boolean(scheduledAtMs);
    const isStandby = !timing.quotaLimitReached && !scheduledAtMs;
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
      opts.lastUserInput || signal?.lastUserInput || savedCtx?.lastUserInput || localSnap?.lastUserInput || prev?.lastUserInput || '',
    ).trim().slice(0, 400);
    const handoff = resolveLatestHandoff(conversationId, prev?.handoff || null, prev?.lastResumedAtMs || 0);

    const effectiveTargetAtMs = isScheduledOnly
      ? scheduledAtMs
      : (timing.targetResetAtMs && scheduledAtMs
          ? Math.max(timing.targetResetAtMs, scheduledAtMs)
          : (timing.targetResetAtMs || scheduledAtMs || null));
    const snoozedUntilMs = timing.quotaLimitReached && scheduledAtMs && (!timing.targetResetAtMs || scheduledAtMs > timing.targetResetAtMs)
      ? scheduledAtMs
      : null;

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
      blockingWindow: isScheduledOnly ? 'scheduled' : timing.blockingWindow,
      targetResetAtMs: effectiveTargetAtMs,
      explicitResetAtMs: timing.explicitResetAtMs,
      scheduledAtMs: isScheduledOnly ? scheduledAtMs : null,
      snoozedUntilMs,
      armedBucket5hResetAtMs: timing.armedBucket5hResetAtMs,
      armedBucketWeeklyResetAtMs: timing.armedBucketWeeklyResetAtMs,
      quotaLimitReached: timing.quotaLimitReached,
      armedWithExhaustedQuota: timing.armedWithExhaustedQuota,
      resumePrompt,
      lastUserInput,
      handoff,
      workspacePaths,
      gitBaseline,
      gitWarning: null,
      gitWarnedAtMs: 0,
      waitReason: isScheduledOnly ? 'scheduled' : (snoozedUntilMs ? 'snoozed' : ''),
      armedAtMs: prev?.armedAtMs || nowMs,
      updatedAtMs: nowMs,
      baselineUserStepIdx: localSnap?.latestUserStepIdx ?? prev?.baselineUserStepIdx ?? -1,
      baselineCompletedGenStepIdx: localSnap?.latestCompletedGenStepIdx ?? prev?.baselineCompletedGenStepIdx ?? -1,
      errorStepIdx: localSnap?.errorStepIdx ?? signal?.errorStepIdx ?? prev?.errorStepIdx ?? -1,
      lastErrorText: signal?.diagnostic || localSnap?.quotaError?.diagnostic || (isStandby || isScheduledOnly ? '' : prev?.lastErrorText || ''),
      lastResumedAtMs: prev?.lastResumedAtMs || 0,
      lastResumedErrorStepIdx: prev?.lastResumedErrorStepIdx ?? -1,
      attempts: 0,
      nextAttemptAtMs: null,
      lastVerifyAtMs: 0,
      lastAttemptError: '',
      statusNote: isScheduledOnly
        ? `Scheduled for ${formatClockHhmm(scheduledAtMs)}`
        : (snoozedUntilMs ? `Snoozed until ${formatClockHhmm(snoozedUntilMs)}` : ''),
    };

    state.tasks[conversationId] = task;
    delete state.dismissedErrors[conversationId];
    saveState();
    updateWakeLock(settings);

    const shouldNotifyArm = Boolean(
      settings.notifyOnArm ||
      (settings.webhookEnabled && settings.webhookUrl && settings.webhookEvents?.armed === true),
    );
    if (shouldNotifyArm) {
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

    const nowMs = now();
    if (patch.clearSchedule === true || patch.scheduledAtMs === null || patch.scheduledAt === null) {
      task.scheduledAtMs = null;
      task.snoozedUntilMs = null;
      if (!task.quotaLimitReached) {
        if (task.status !== 'paused') task.status = 'standby';
        task.blockingWindow = 'none';
        task.targetResetAtMs = null;
        task.waitReason = task.status === 'paused' ? task.waitReason : '';
        task.statusNote = task.status === 'paused' ? task.statusNote : '';
      } else if (task.waitReason === 'snoozed' || task.waitReason === 'scheduled') {
        task.waitReason = '';
        task.statusNote = '';
      }
    } else {
      const schedMs = resolveScheduledAtMs(patch, nowMs);
      if (schedMs) {
        if (!task.quotaLimitReached) {
          task.scheduledAtMs = schedMs;
          task.snoozedUntilMs = null;
          task.blockingWindow = 'scheduled';
          task.targetResetAtMs = schedMs;
          if (task.status !== 'paused') {
            task.status = 'waiting';
            task.waitReason = 'scheduled';
            task.statusNote = `Scheduled for ${formatClockHhmm(schedMs)}`;
          }
        } else {
          task.snoozedUntilMs = schedMs;
          if (task.status !== 'paused') {
            task.status = 'waiting';
            task.waitReason = 'snoozed';
            task.statusNote = `Snoozed until ${formatClockHhmm(schedMs)}`;
          }
        }
      }
    }

    if (patch.snoozeMinutes !== undefined && Number.isFinite(Number(patch.snoozeMinutes)) && Number(patch.snoozeMinutes) > 0) {
      snoozeTask(conversationId, Number(patch.snoozeMinutes));
    }

    if (patch.paused === true) {
      task.status = 'paused';
      task.waitReason = 'user_paused';
      task.statusNote = 'Paused by user';
    } else if (patch.paused === false && task.status === 'paused' && task.waitReason === 'user_paused') {
      task.waitReason = task.snoozedUntilMs && task.snoozedUntilMs > nowMs
        ? 'snoozed'
        : (!task.quotaLimitReached && task.scheduledAtMs ? 'scheduled' : '');
      task.statusNote = task.waitReason === 'snoozed'
        ? `Snoozed until ${formatClockHhmm(task.snoozedUntilMs)}`
        : (task.waitReason === 'scheduled' ? `Scheduled for ${formatClockHhmm(task.scheduledAtMs)}` : '');
      task.status = task.quotaLimitReached || task.scheduledAtMs ? 'waiting' : 'standby';
    }

    if (patch.priority !== undefined && Number.isFinite(Number(patch.priority))) {
      reorderTask(conversationId, Number(patch.priority));
      updateWakeLock();
      return state.tasks[conversationId] || task;
    }
    task.updatedAtMs = nowMs;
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

  function snoozeTask(conversationId, minutes = 15) {
    const task = state.tasks[conversationId];
    if (!task) return null;
    const clampedMin = Math.max(1, Math.min(1440, Math.round(Number(minutes) || 15)));
    const nowMs = now();
    const baseMs = Math.max(
      nowMs,
      task.snoozedUntilMs || 0,
      task.scheduledAtMs || 0,
      task.quotaLimitReached ? (task.targetResetAtMs || 0) : 0,
    );
    const untilMs = baseMs + clampedMin * 60_000;
    if (!task.quotaLimitReached) {
      task.scheduledAtMs = untilMs;
      task.snoozedUntilMs = untilMs;
      task.blockingWindow = 'scheduled';
      task.targetResetAtMs = untilMs;
    } else {
      task.snoozedUntilMs = untilMs;
    }
    if (task.status !== 'paused' || task.waitReason === 'user_paused') {
      task.status = 'waiting';
      task.waitReason = 'snoozed';
      task.statusNote = `Snoozed until ${formatClockHhmm(untilMs)}`;
    }
    task.updatedAtMs = nowMs;
    saveState();
    updateWakeLock();
    return task;
  }

  function pauseTask(conversationId, reason = 'user_paused') {
    const task = state.tasks[conversationId];
    if (!task || task.status === 'resuming') return null;
    task.status = 'paused';
    task.waitReason = reason;
    task.statusNote = 'Paused by user';
    task.updatedAtMs = now();
    saveState();
    updateWakeLock();
    return task;
  }

  async function unpauseTask(conversationId) {
    const task = state.tasks[conversationId];
    if (!task) return null;
    if (Array.isArray(task.workspacePaths) && task.workspacePaths.length > 0) {
      task.gitBaseline = await captureGitBaselineFn(task.workspacePaths).catch(() => []);
    } else {
      task.gitBaseline = [];
    }
    const nowMs = now();
    task.gitWarning = null;
    task.gitWarnedAtMs = 0;
    if (task.snoozedUntilMs && task.snoozedUntilMs > nowMs) {
      task.waitReason = 'snoozed';
      task.statusNote = `Snoozed until ${formatClockHhmm(task.snoozedUntilMs)}`;
    } else if (!task.quotaLimitReached && task.scheduledAtMs) {
      task.waitReason = 'scheduled';
      task.statusNote = `Scheduled for ${formatClockHhmm(task.scheduledAtMs)}`;
    } else {
      task.waitReason = '';
      task.statusNote = '';
    }
    task.status = task.quotaLimitReached || task.scheduledAtMs ? 'waiting' : 'standby';
    task.updatedAtMs = nowMs;
    saveState();
    updateWakeLock();
    return task;
  }

  function pauseAllTasks() {
    const nowMs = now();
    let count = 0;
    for (const task of Object.values(state.tasks)) {
      if (!task || task.status === 'resuming' || task.status === 'paused') continue;
      task.status = 'paused';
      task.waitReason = 'user_paused';
      task.statusNote = 'Paused by user';
      task.updatedAtMs = nowMs;
      count++;
    }
    saveState();
    updateWakeLock();
    return { pausedCount: count, armedTasks: sortTasksByPriority(state.tasks) };
  }

  async function unpauseAllTasks({ includeGitGuard = false } = {}) {
    let count = 0;
    for (const task of Object.values(state.tasks)) {
      if (!task || task.status !== 'paused') continue;
      if (!includeGitGuard && task.waitReason === 'git_changed') continue;
      await unpauseTask(task.conversationId);
      count++;
    }
    return { unpausedCount: count, armedTasks: sortTasksByPriority(state.tasks) };
  }

  function clearQueue(reason = 'queue_cleared') {
    const tasks = sortTasksByPriority(state.tasks);
    const nowMs = now();
    for (const existing of tasks) {
      delete state.tasks[existing.conversationId];
      pushHistory({
        conversationId: existing.conversationId,
        title: existing.title,
        modelName: existing.modelName,
        quotaGroup: existing.quotaGroupShort || existing.quotaGroup,
        blockingWindow: existing.blockingWindow,
        status: 'canceled',
        reason,
        armedAtMs: existing.armedAtMs,
        finishedAtMs: nowMs,
      });
    }
    saveState();
    updateWakeLock();
    return { clearedCount: tasks.length };
  }

  function clearHistory() {
    state.history = [];
    saveState();
    return true;
  }

  function getHistory({ limit = MAX_HISTORY, conversationId = '', status = '' } = {}) {
    const maxItems = Math.max(1, Math.min(MAX_HISTORY, Math.floor(Number(limit) || MAX_HISTORY)));
    const convFilter = String(conversationId || '').trim();
    const statusFilter = String(status || '').trim();
    let items = Array.isArray(state.history) ? state.history : [];
    if (convFilter) items = items.filter(h => h?.conversationId === convFilter);
    if (statusFilter) items = items.filter(h => h?.status === statusFilter);
    return {
      history: items.slice(0, maxItems),
      totalCount: items.length,
      stats: {
        totalResumed: state.stats?.totalResumed || 0,
        totalSavedWaitMs: state.stats?.totalSavedWaitMs || 0,
      },
    };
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

    let effectiveLastInput = task.lastUserInput || '';
    if (!effectiveLastInput && conversationReader) {
      const ctx = conversationReader.readConversationContext?.(task.conversationId);
      const local = !ctx?.lastUserInput ? conversationReader.inspectLocal?.(task.conversationId, nowMs) : null;
      effectiveLastInput = String(ctx?.lastUserInput || local?.lastUserInput || '').trim().slice(0, 400);
      if (effectiveLastInput) task.lastUserInput = effectiveLastInput;
    }

    const effectiveHandoff = resolveLatestHandoff(task.conversationId, task.handoff, task.lastResumedAtMs || 0);
    task.handoff = effectiveHandoff;

    const rawTemplate = task.resumePrompt || settings.resumePrompt;
    const promptToSend = expandResumePrompt(rawTemplate, {
      ...task,
      lastUserInput: effectiveLastInput,
      handoff: effectiveHandoff,
      nowMs,
      pauseDurationMs: reason === 'manual_trigger' ? 0 : Math.max(0, nowMs - (task.armedAtMs || nowMs)),
      language: settings.language === 'ru' ? 'ru' : 'en',
    });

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
        task.scheduledAtMs = null;
        task.snoozedUntilMs = null;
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
        task.handoff = null;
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
        const winText = prevBlockingWindow === 'scheduled'
          ? 'scheduled timer'
          : prevBlockingWindow === 'weekly' || prevBlockingWindow === 'both'
            ? 'weekly quota reset'
            : '5h quota reset';
        void notify(
          'Auto-Resume',
          `Resumed "${task.title || task.conversationId.slice(0, 8)}" after ${winText}${cycleLabel}.`,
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
      if (ev.eventType === 'normal_stop') {
        observeNormalStop(ev.conversationId, ev);
      } else {
        await observeQuotaHit(ev.conversationId, { ...ev, source: 'stop_hook' });
      }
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
    const seqGate = await evaluateSequentialQueueGate({
      state,
      nowMs,
      settings,
      currentConvId: task.conversationId,
      launchedInTick,
      getConversationMeta,
      saveState,
    });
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
      /** @type {Record<string, any>} */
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
   * Main wall-clock scheduler tick (safe across OS sleep/hibernation, with wake-from-sleep grace period).
   * @param {{ detectWakeJump?: boolean }} [opts]
   */
  async function tick(opts = {}) {
    if (ticking) return;
    ticking = true;
    try {
      await ingestHookEvents();

      const nowMs = now();
      const settings = settingsStore.read();
      const shouldDetectWake = Boolean(opts?.detectWakeJump) || autoDetectWakeJump;
      const effectiveGraceMs = configuredWakeGraceMs > 0 ? configuredWakeGraceMs : DEFAULT_WAKE_GRACE_MS;

      if (
        shouldDetectWake &&
        effectiveGraceMs > 0 &&
        lastTickMs > 0 &&
        nowMs - lastTickMs > wakeJumpThresholdMs
      ) {
        wakeGraceUntilMs = Math.max(wakeGraceUntilMs, nowMs + effectiveGraceMs);
        lastTickMs = nowMs;
        // Kick off a fresh quota read so timers/buckets settle before grace window ends.
        await quotaTracker.getSnapshot(true).catch(() => null);
      } else {
        lastTickMs = nowMs;
      }

      const orderedTasks = sortTasksByPriority(state.tasks);

      if (wakeGraceUntilMs > 0 && nowMs < wakeGraceUntilMs) {
        let changed = false;
        const remainSec = Math.max(1, Math.ceil((wakeGraceUntilMs - nowMs) / 1000));
        const note = `System woke from sleep — waiting ${remainSec}s for network to settle`;
        for (const task of orderedTasks) {
          if (task && (task.status === 'waiting' || task.status === 'verifying')) {
            if (task.waitReason !== 'wake_grace' || task.statusNote !== note) {
              task.waitReason = 'wake_grace';
              task.statusNote = note;
              task.updatedAtMs = nowMs;
              changed = true;
            }
          }
        }
        if (changed) saveState();
        updateWakeLock(settings);
        return;
      }

      let clearedWakeGrace = false;
      if (wakeGraceUntilMs > 0 && nowMs >= wakeGraceUntilMs) {
        wakeGraceUntilMs = 0;
        clearedWakeGrace = true;
        for (const task of orderedTasks) {
          if (task && task.waitReason === 'wake_grace') {
            task.waitReason = '';
            task.statusNote = '';
            task.updatedAtMs = nowMs;
          }
        }
        saveState();
      }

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
      const quotaSnapRef = { current: await quotaTracker.getSnapshot(clearedWakeGrace) };
      checkLowQuotaWarnings(quotaSnapRef.current.groups, settings);

      let launchedInTick = 0;

      for (const task of orderedTasks) {
        const convId = task.conversationId;
        if (!state.tasks[convId] || task.status === 'resuming') continue;

        // Backoff guard after a failed send attempt.
        if (task.nextAttemptAtMs && nowMs < task.nextAttemptAtMs) continue;

        // Paused by user or Git Guard (requires explicit unpause or Resume Now).
        if (task.status === 'paused') {
          if (task.quotaLimitReached) {
            const progressedReason = await checkManualProgression(task, nowMs);
            if (progressedReason) {
              disarm(convId, progressedReason);
            }
          }
          continue;
        }

        // Standalone scheduled task (explicit HH:MM or +N min launch without quota exhaustion).
        if (!task.quotaLimitReached && task.scheduledAtMs) {
          const effectiveSchedule = Math.max(task.scheduledAtMs, task.snoozedUntilMs || 0);
          if (nowMs < effectiveSchedule) {
            const isSnoozed = Boolean(task.snoozedUntilMs && task.snoozedUntilMs >= task.scheduledAtMs);
            const nextWait = isSnoozed ? 'snoozed' : 'scheduled';
            const nextNote = isSnoozed
              ? `Snoozed until ${formatClockHhmm(effectiveSchedule)}`
              : `Scheduled for ${formatClockHhmm(effectiveSchedule)}`;
            if (
              task.status !== 'waiting' ||
              task.blockingWindow !== 'scheduled' ||
              task.targetResetAtMs !== effectiveSchedule ||
              task.waitReason !== nextWait ||
              task.statusNote !== nextNote
            ) {
              task.status = 'waiting';
              task.blockingWindow = 'scheduled';
              task.targetResetAtMs = effectiveSchedule;
              task.waitReason = nextWait;
              task.statusNote = nextNote;
              task.updatedAtMs = nowMs;
              saveState();
            }
            continue;
          }

          // Scheduled time reached: if the matched quota group is currently 0%, hand off to quota-wait.
          const matched = matchQuotaGroup(quotaSnapRef.current.groups, task.modelName, task.quotaGroup);
          const blocking = evaluateGroupBlocking(matched, nowMs);
          if (blocking.isExhausted) {
            task.quotaLimitReached = true;
            task.armedWithExhaustedQuota = true;
            task.scheduledAtMs = null;
            task.snoozedUntilMs = null;
            task.quotaGroup = matched.displayName;
            task.quotaGroupShort = matched.shortName;
            task.blockingWindow = blocking.blockingWindow;
            task.targetResetAtMs = blocking.targetResetAtMs;
            task.armedBucket5hResetAtMs = blocking.bucket5h?.resetAtMs || null;
            task.armedBucketWeeklyResetAtMs = blocking.bucketWeekly?.resetAtMs || null;
            task.waitReason = blocking.blockingWindow === 'weekly' || blocking.blockingWindow === 'both' ? 'weekly_blocked' : '';
            task.statusNote = '';
            task.updatedAtMs = nowMs;
            saveState();
            continue;
          }

          const launched = await tryLaunchTask(
            task,
            { ready: true, reason: 'scheduled_time' },
            { nowMs: now(), settings, launchedInTick, bufferMs, quotaSnapRef: null },
          );
          if (launched) launchedInTick++;
          continue;
        }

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

        // Honor active user Snooze floor before launching even if quota already refreshed.
        if (task.snoozedUntilMs) {
          if (nowMs < task.snoozedUntilMs) {
            const note = `Snoozed until ${formatClockHhmm(task.snoozedUntilMs)}`;
            if (task.status !== 'waiting' || task.waitReason !== 'snoozed' || task.statusNote !== note) {
              task.status = 'waiting';
              task.waitReason = 'snoozed';
              task.statusNote = note;
              task.updatedAtMs = nowMs;
              saveState();
            }
            continue;
          }
          task.snoozedUntilMs = null;
          if (task.waitReason === 'snoozed') {
            task.waitReason = '';
            task.statusNote = '';
          }
          task.updatedAtMs = nowMs;
          saveState();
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
    const rawTask = conversationId ? state.tasks[conversationId] || null : null;
    const handoff = conversationId ? resolveLatestHandoff(conversationId, rawTask?.handoff || null, rawTask?.lastResumedAtMs || 0) : null;
    const task = rawTask ? { ...rawTask, handoff } : null;
    const recentHistory = conversationId
      ? state.history.find(h => h.conversationId === conversationId && nowMs - (h.finishedAtMs || 0) < RECENT_RESUMED_WINDOW_MS) || null
      : null;

    const effectiveModel = modelName || task?.modelName || localSnap?.modelDisplayName || signal?.modelName || '';
    const matchedGroup = matchQuotaGroup(quotaSnap.groups, effectiveModel, task?.quotaGroup || '');
    const blocking = evaluateGroupBlocking(matchedGroup, nowMs);

    const hasQuotaError = Boolean(localSnap?.hasQuotaError || signal);

    const activeTaskTarget = task?.quotaLimitReached || task?.scheduledAtMs
      ? (Math.max(task.targetResetAtMs || 0, task.snoozedUntilMs || 0, task.scheduledAtMs || 0) || null)
      : null;
    const activeTaskWindow = (task?.quotaLimitReached || task?.scheduledAtMs) && task.blockingWindow && task.blockingWindow !== 'none'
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
      handoff,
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
    const armedTasks = sortTasksByPriority(state.tasks).map(task => {
      const latestHandoff = resolveLatestHandoff(task.conversationId, task.handoff || null, task.lastResumedAtMs || 0);
      return latestHandoff !== task.handoff ? { ...task, handoff: latestHandoff } : task;
    });
    return {
      nowMs,
      settings,
      quotaGroups: quotaSnap.groups,
      quotaSource: quotaSnap.source,
      quotaFetchedAtMs: quotaSnap.fetchedAtMs,
      cloudPaygo: quotaSnap.cloudPaygo,
      quietHoursActive,
      quietHoursEndAtMs,
      wakeGraceUntilMs: wakeGraceUntilMs > nowMs ? wakeGraceUntilMs : null,
      wakeLockActive: Boolean(wakeLock?.isActive?.()),
      wakeLockStatus: wakeLock?.getStatus?.() || {
        active: Boolean(wakeLock?.isActive?.()),
        acOnly: Boolean(settings.keepAwakeAcOnly),
        onAc: null,
        releasedForBattery: false,
      },
      stats: {
        totalResumed: state.stats?.totalResumed || 0,
        totalSavedWaitMs: state.stats?.totalSavedWaitMs || 0,
      },
      active: getConversationState(activeConversationId, { modelName: activeModelName }),
      armedTasks,
      history: state.history.slice(0, 20),
    };
  }

  return {
    arm,
    disarm,
    updateTask,
    reorderTask,
    snoozeTask,
    pauseTask,
    unpauseTask,
    pauseAllTasks,
    unpauseAllTasks,
    clearQueue,
    clearHistory,
    getHistory,
    saveCheckpoint,
    resumeNow,
    observeQuotaHit,
    observeNormalStop,
    tick,
    updateWakeLock,
    getConversationState,
    getOverview,
    getState: () => state,
  };
}
