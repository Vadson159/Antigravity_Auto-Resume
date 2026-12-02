// Read-only view projections for the Auto-Resume scheduler:
// per-conversation view state (inline widget & sidebar hero) and full dashboard overview.

import { getQuietHoursEndMs, isSignalActive, isWithinQuietHours, sortTasksByPriority } from './queue_policy.mjs';
import { evaluateGroupBlocking, matchQuotaGroup } from './quota_tracker.mjs';

const RECENT_RESUMED_WINDOW_MS = 2 * 60 * 1000;

/**
 * @param {{
 *   state: Record<string, any>,
 *   observedQuotaHits: Map<string, any>,
 *   quotaTracker: any,
 *   settingsStore: any,
 *   conversationReader: any,
 *   wakeLock: any,
 *   resolveLatestHandoff: Function,
 *   getWakeGraceUntilMs: () => number,
 *   now: () => number,
 * }} deps
 */
export function createSchedulerViews({
  state,
  observedQuotaHits,
  quotaTracker,
  settingsStore,
  conversationReader,
  wakeLock,
  resolveLatestHandoff,
  getWakeGraceUntilMs,
  now,
}) {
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
      projectId: task?.projectId || signal?.projectId || '',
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
    const wakeGraceUntilMs = getWakeGraceUntilMs();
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

  return { getConversationState, getOverview };
}
