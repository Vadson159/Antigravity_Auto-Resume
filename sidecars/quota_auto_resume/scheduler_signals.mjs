// Quota-limit signal observation, standby task activation, clean normal-stop
// loop completion, and per-conversation Stop hook event ingestion.

import { isConversationId } from './host_bridge.mjs';
import { classifyQuotaError, parseResetTimeFromText } from './quota_errors.mjs';
import {
  buildLocalErrorSignal,
  formatCyclesRu,
  isFreshForStandby,
  isSignalActive,
  makeErrorKey,
  normalizeWorkspacePaths,
  resolveInitialTiming,
} from './queue_policy.mjs';

/**
 * @param {{
 *   state: Record<string, any>,
 *   observedQuotaHits: Map<string, any>,
 *   quotaTracker: any,
 *   settingsStore: any,
 *   conversationReader: any,
 *   captureGitBaselineFn: Function,
 *   resolveLatestHandoff: Function,
 *   pushHistory: Function,
 *   saveState: Function,
 *   updateWakeLock: Function,
 *   notify: Function,
 *   arm: Function,
 *   now: () => number,
 * }} deps
 */
export function createSignalProcessor({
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
  arm,
  now,
}) {
  // Track processed hook timestamps per conversationId (not a single global scalar) so
  // concurrent Stop hooks finishing out-of-order or in the same millisecond never drop events.
  /** @type {Map<string, { recordedAtMs: number, sig: string }>} */
  const lastProcessedHookByConv = new Map();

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

    const nowMs = now();
    const recordedAtMs = Number(signal.recordedAtMs) || nowMs;
    const observed = observedQuotaHits.get(conversationId);
    if (observed && recordedAtMs >= (Number(observed.recordedAtMs) || 0)) {
      observedQuotaHits.delete(conversationId);
    }

    const task = state.tasks[conversationId];
    if (!task || task.loopMode !== 'until_done') return false;
    if (task.status !== 'standby' || task.quotaLimitReached) return false;
    if (!task.cyclesCompleted || task.cyclesCompleted <= 0) return false;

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

  async function ingestHookEvents() {
    if (!conversationReader) return;
    const events = conversationReader.readHookEvents();
    for (const ev of events) {
      const convId = ev?.conversationId;
      const recordedAtMs = Number(ev?.recordedAtMs) || 0;
      if (!convId || !recordedAtMs) continue;
      const sig = `${ev.eventType || ''}:${ev.kind || ''}:${ev.terminationReason || ''}`;
      const prev = lastProcessedHookByConv.get(convId);
      if (prev && (recordedAtMs < prev.recordedAtMs || (recordedAtMs === prev.recordedAtMs && sig === prev.sig))) {
        continue;
      }
      lastProcessedHookByConv.set(convId, { recordedAtMs, sig });
      if (ev.eventType === 'normal_stop') {
        observeNormalStop(convId, ev);
      } else {
        await observeQuotaHit(convId, { ...ev, source: 'stop_hook' });
      }
    }
    if (lastProcessedHookByConv.size > 256) {
      const oldestKey = lastProcessedHookByConv.keys().next().value;
      if (oldestKey) lastProcessedHookByConv.delete(oldestKey);
    }
  }

  return {
    activateStandbyTask,
    observeQuotaHit,
    observeNormalStop,
    ingestHookEvents,
  };
}
