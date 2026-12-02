// Persistent Auto-Resume scheduler coordinator.
// Composes task lifecycle/CRUD (scheduler_tasks.mjs), quota/Stop-hook signal ingestion
// (scheduler_signals.mjs), resume execution & pre-launch gates (scheduler_execution.mjs),
// scheduling policies (queue_policy.mjs), and state persistence (state_store.mjs).

import { dirname, join } from 'node:path';
import { atomicWriteJsonSync } from './fs_utils.mjs';
import { captureGitBaseline, checkGitBaselineChanged } from './git_guard.mjs';
import { expandResumePrompt, formatHandoff } from './prompt_expander.mjs';
import {
  formatClockHhmm,
  getQuietHoursEndMs,
  isFreshForStandby,
  isSignalActive,
  isWithinQuietHours,
  resolveScheduledAtMs,
  sortTasksByPriority,
} from './queue_policy.mjs';
import { checkQuotaReadyForResume, evaluateGroupBlocking, matchQuotaGroup } from './quota_tracker.mjs';
import { createExecutionEngine } from './scheduler_execution.mjs';
import { createSignalProcessor } from './scheduler_signals.mjs';
import { createTaskManager } from './scheduler_tasks.mjs';
import { createSchedulerViews } from './scheduler_views.mjs';
import { getStateDir } from './settings.mjs';
import {
  MAX_HISTORY,
  loadSchedulerState,
  readHandoffCheckpoint,
  saveSchedulerState,
} from './state_store.mjs';

export {
  expandResumePrompt,
  formatHandoff,
  getQuietHoursEndMs,
  isWithinQuietHours,
  resolveScheduledAtMs,
};

const VERIFY_POLL_INTERVAL_MS = 30_000;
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

  // Persistent state: tasks, history, dismissedErrors, stats, lastResumedTask
  const loadedState = loadSchedulerState(filePath);
  const recoveredOnBoot = Boolean(loadedState._recoveredCount);
  delete loadedState._recoveredCount;
  const state = loadedState;

  // Runtime signals observed from hook_events, local SQLite DB, or CDP renderer DOM
  const observedQuotaHits = new Map(); // conversationId -> signal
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

  const taskManager = createTaskManager({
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
  });

  const signalProcessor = createSignalProcessor({
    state,
    observedQuotaHits,
    quotaTracker,
    settingsStore,
    conversationReader,
    captureGitBaselineFn,
    resolveLatestHandoff,
    pushHistory,
    saveState,
    updateWakeLock,
    notify,
    arm: taskManager.arm,
    now,
  });

  const executionEngine = createExecutionEngine({
    state,
    observedQuotaHits,
    quotaTracker,
    settingsStore,
    conversationReader,
    sendMessage,
    getConversationMeta,
    checkGitBaselineChangedFn,
    resolveLatestHandoff,
    pushHistory,
    saveState,
    updateWakeLock,
    notify,
    arm: taskManager.arm,
    now,
  });

  /**
   * Main wall-clock scheduler tick (safe across OS sleep/hibernation, with wake-from-sleep grace period).
   * @param {{ detectWakeJump?: boolean }} [opts]
   */
  async function tick(opts = {}) {
    if (ticking) return;
    ticking = true;
    try {
      await signalProcessor.ingestHookEvents();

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
            executionEngine.checkLowQuotaWarnings(idleSnap.groups, settings);
          }
        }
        return;
      }

      const bufferMs = (settings.resetBufferSec ?? 15) * 1000;
      const quotaSnapRef = { current: await quotaTracker.getSnapshot(clearedWakeGrace) };
      executionEngine.checkLowQuotaWarnings(quotaSnapRef.current.groups, settings);

      let launchedInTick = 0;

      for (const task of orderedTasks) {
        const convId = task.conversationId;
        if (!state.tasks[convId] || task.status === 'resuming') continue;

        // Backoff guard after a failed send attempt.
        if (task.nextAttemptAtMs && nowMs < task.nextAttemptAtMs) continue;

        // Paused by user or Git Guard (requires explicit unpause or Resume Now).
        if (task.status === 'paused') {
          if (task.quotaLimitReached) {
            const progressedReason = await executionEngine.checkManualProgression(task, nowMs);
            if (progressedReason) {
              taskManager.disarm(convId, progressedReason);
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

          const launched = await executionEngine.tryLaunchTask(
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
            await signalProcessor.activateStandbyTask(task, {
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
        const progressedReason = await executionEngine.checkManualProgression(task, nowMs);
        if (progressedReason) {
          taskManager.disarm(convId, progressedReason);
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
          taskManager.disarm(convId, 'weekly_limit_skipped');
          continue;
        }

        // Update live group / timer metadata (crucial when 5h resets while weekly is still 0%!).
        let changed = false;
        if (check.group && task.quotaGroup !== check.group.displayName) {
          task.quotaGroup = check.group.displayName;
          task.quotaGroupShort = check.group.shortName;
          changed = true;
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
                const launched = await executionEngine.tryLaunchTask(task, check, {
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

        const launched = await executionEngine.tryLaunchTask(task, check, {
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

  const views = createSchedulerViews({
    state,
    observedQuotaHits,
    quotaTracker,
    settingsStore,
    conversationReader,
    wakeLock,
    resolveLatestHandoff,
    getWakeGraceUntilMs: () => wakeGraceUntilMs,
    now,
  });

  return {
    ...taskManager,
    resumeNow: executionEngine.resumeNow,
    observeQuotaHit: signalProcessor.observeQuotaHit,
    observeNormalStop: signalProcessor.observeNormalStop,
    ingestHookEvents: signalProcessor.ingestHookEvents,
    tick,
    updateWakeLock,
    getConversationState: views.getConversationState,
    getOverview: views.getOverview,
    getObservedQuotaHits: () => observedQuotaHits,
    getState: () => state,
  };
}
