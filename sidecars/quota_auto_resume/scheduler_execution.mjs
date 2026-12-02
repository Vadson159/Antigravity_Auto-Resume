// Resume execution, pre-launch gates (Quiet Hours, Sequential Queue, Git Guard,
// Authoritative Quota Verification), manual progression checks, and low-quota warnings.

import { isConversationId } from './host_bridge.mjs';
import { expandResumePrompt } from './prompt_expander.mjs';
import { clampCycles, evaluateSequentialQueueGate, isWithinQuietHours } from './queue_policy.mjs';
import { checkQuotaReadyForResume } from './quota_tracker.mjs';

const BASE_RETRY_DELAY_MS = 30_000;

/**
 * @param {{
 *   state: Record<string, any>,
 *   observedQuotaHits: Map<string, any>,
 *   quotaTracker: any,
 *   settingsStore: any,
 *   conversationReader: any,
 *   sendMessage?: Function,
 *   getConversationMeta?: Function,
 *   checkGitBaselineChangedFn: Function,
 *   resolveLatestHandoff: Function,
 *   pushHistory: Function,
 *   saveState: Function,
 *   updateWakeLock: Function,
 *   notify: Function,
 *   arm: Function,
 *   now: () => number,
 * }} deps
 */
export function createExecutionEngine({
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
  arm,
  now,
}) {
  const lowQuotaAlertedKeys = new Map(); // `${group}::${window}` -> resetKey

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
        const reasonText = reason === 'manual_trigger'
          ? 'manually'
          : `after ${
              prevBlockingWindow === 'scheduled'
                ? 'scheduled timer'
                : prevBlockingWindow === 'weekly' || prevBlockingWindow === 'both'
                  ? 'weekly quota reset'
                  : '5h quota reset'
            }`;
        void notify(
          'Auto-Resume',
          `Resumed "${task.title || task.conversationId.slice(0, 8)}" ${reasonText}${cycleLabel}.`,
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

  return {
    checkLowQuotaWarnings,
    executeResume,
    resumeNow,
    checkManualProgression,
    tryLaunchTask,
  };
}
