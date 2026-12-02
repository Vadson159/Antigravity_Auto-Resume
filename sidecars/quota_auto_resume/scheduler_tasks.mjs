// Task lifecycle & queue CRUD operations for Auto-Resume scheduler:
// arm, disarm, updateTask, reorderTask, snoozeTask, pause/unpause (single & bulk),
// clearQueue, history management, and Graceful Checkpoint handoff persistence.

import { isConversationId } from './host_bridge.mjs';
import { evaluateGroupBlocking, matchQuotaGroup } from './quota_tracker.mjs';
import {
  buildLocalErrorSignal,
  clampCycles,
  formatClockHhmm,
  isSignalActive,
  makeErrorKey,
  normalizeWorkspacePaths,
  resolveInitialTiming,
  resolveScheduledAtMs,
  sortTasksByPriority,
} from './queue_policy.mjs';
import { MAX_HISTORY, saveHandoffCheckpoint } from './state_store.mjs';

/**
 * @param {{
 *   state: Record<string, any>,
 *   observedQuotaHits: Map<string, any>,
 *   stateDir: string,
 *   quotaTracker: any,
 *   settingsStore: any,
 *   conversationReader: any,
 *   getConversationMeta?: Function,
 *   captureGitBaselineFn: Function,
 *   writeJsonImpl: Function,
 *   resolveLatestHandoff: Function,
 *   pushHistory: Function,
 *   saveState: Function,
 *   updateWakeLock: Function,
 *   notify: Function,
 *   now: () => number,
 * }} deps
 */
export function createTaskManager({
  state,
  observedQuotaHits,
  stateDir,
  quotaTracker,
  settingsStore,
  conversationReader,
  getConversationMeta,
  captureGitBaselineFn,
  writeJsonImpl,
  resolveLatestHandoff,
  pushHistory,
  saveState,
  updateWakeLock,
  notify,
  now,
}) {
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

  /**
   * Arms auto-resume for a conversation (triggered by checking the inline/sidebar checkbox, MCP, CLI, or bulk discovery).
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

  return {
    saveCheckpoint,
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
  };
}
