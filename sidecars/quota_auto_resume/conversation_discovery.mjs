// Auto-discovery of recent & quota-limited background conversations via
// ConversationService/ListConversations enriched with local SQLite DB inspection,
// Stop-hook signals, and current scheduler state, plus one-click bulk queueing.

import { isConversationId } from './host_bridge.mjs';
import { isSignalActive } from './queue_policy.mjs';
import { evaluateGroupBlocking, matchQuotaGroup } from './quota_tracker.mjs';

/**
 * @param {{
 *   listConversations?: Function,
 *   conversationReader?: any,
 *   quotaTracker?: any,
 *   getState: () => Record<string, any>,
 *   getObservedQuotaHits?: () => Map<string, any>,
 *   ingestHookEvents?: () => Promise<any> | any,
 *   arm: Function,
 *   now?: () => number,
 * }} deps
 */
export function createConversationDiscovery({
  listConversations = async () => ({ ok: false, source: 'unavailable', conversations: [], nextPageToken: '' }),
  conversationReader = null,
  quotaTracker = null,
  getState,
  getObservedQuotaHits = () => new Map(),
  ingestHookEvents = null,
  arm,
  now = Date.now,
}) {
  /**
   * Lists recent conversations from ConversationService/ListConversations (plus any active
   * hook/observed quota-limited conversations), enriched with local DB quota-limit detection
   * and current queue status.
   * @param {{ limit?: number, projectId?: string, onlyQuotaLimited?: boolean, includeArchived?: boolean }} [opts]
   */
  async function discoverConversations(opts = {}) {
    if (typeof ingestHookEvents === 'function') {
      await Promise.resolve(ingestHookEvents()).catch(() => {});
    }
    const nowMs = now();
    const limit = Math.max(1, Math.min(50, Math.round(Number(opts.limit) || 25)));
    const projectFilter = String(opts.projectId || '').trim();
    const onlyQuotaLimited = Boolean(opts.onlyQuotaLimited);
    const includeArchived = Boolean(opts.includeArchived);
    const fetchPageSize = Math.min(100, Math.max(limit, 50));

    const lsRes = await Promise.resolve()
      .then(() =>
        listConversations({
          pageSize: fetchPageSize,
          projectId: projectFilter,
          includeArchived,
        }),
      )
      .catch(() => ({ ok: false, source: 'unavailable', conversations: [], nextPageToken: '' }));

    const quotaSnap = quotaTracker?.getCached?.() || { groups: [] };
    const state = getState?.() || { tasks: {} };
    const tasks = state.tasks || {};
    const observedMap = getObservedQuotaHits?.() || new Map();

    // Index latest Stop-hook quota_error and normal_stop events by conversationId.
    /** @type {Map<string, Record<string, any>>} */
    const hookByConv = new Map();
    /** @type {Map<string, number>} */
    const normalStopAtByConv = new Map();
    const hookEvents = conversationReader?.readHookEvents?.() || [];
    for (const ev of hookEvents) {
      if (!ev?.conversationId || !isConversationId(ev.conversationId)) continue;
      const ts = Number(ev.recordedAtMs) || 0;
      if (ev.eventType === 'normal_stop') {
        const prevNs = normalStopAtByConv.get(ev.conversationId) || 0;
        if (ts >= prevNs) normalStopAtByConv.set(ev.conversationId, ts);
        continue;
      }
      const prev = hookByConv.get(ev.conversationId);
      if (!prev || ts >= (Number(prev.recordedAtMs) || 0)) {
        hookByConv.set(ev.conversationId, ev);
      }
    }

    /** @type {Map<string, Record<string, any>>} */
    const candidates = new Map();

    for (const item of lsRes.conversations || []) {
      if (!item?.conversationId || !isConversationId(item.conversationId)) continue;
      candidates.set(item.conversationId, { ...item });
    }

    // Merge active observed quota hits and recent hook events that might not be on page 1 or when LS is unavailable.
    for (const [convId, sig] of observedMap.entries()) {
      if (!isConversationId(convId) || candidates.has(convId)) continue;
      if (projectFilter && sig?.projectId && sig.projectId !== projectFilter) continue;
      candidates.set(convId, {
        conversationId: convId,
        projectId: sig?.projectId || '',
        title: sig?.title || '',
        summary: '',
        runState: 'RUN_STATE_IDLE',
        updateTime: sig?.recordedAtMs ? new Date(sig.recordedAtMs).toISOString() : '',
        updateTimeMs: Number(sig?.recordedAtMs) || 0,
        pinned: false,
        starred: false,
        archived: false,
      });
    }
    for (const [convId, ev] of hookByConv.entries()) {
      if (!isConversationId(convId) || candidates.has(convId)) continue;
      if (projectFilter && ev?.projectId && ev.projectId !== projectFilter) continue;
      candidates.set(convId, {
        conversationId: convId,
        projectId: ev?.projectId || '',
        title: ev?.title || '',
        summary: '',
        runState: 'RUN_STATE_IDLE',
        updateTime: ev?.recordedAtMs ? new Date(ev.recordedAtMs).toISOString() : '',
        updateTimeMs: Number(ev?.recordedAtMs) || 0,
        pinned: false,
        starred: false,
        archived: false,
      });
    }

    const enriched = [];
    for (const base of candidates.values()) {
      const convId = base.conversationId;
      const localSnap = conversationReader?.inspectLocal?.(convId, nowMs) || null;
      const savedCtx = conversationReader?.readConversationContext?.(convId) || null;
      const rawObserved = observedMap.get(convId) || null;
      const rawHook = hookByConv.get(convId) || null;
      const bestSignal = rawObserved && rawHook
        ? ((Number(rawObserved.recordedAtMs) || 0) >= (Number(rawHook.recordedAtMs) || 0) ? rawObserved : rawHook)
        : (rawObserved || rawHook);
      const normalStopAt = normalStopAtByConv.get(convId) || 0;
      const supersededByNormalStop = Boolean(
        normalStopAt > 0 && bestSignal && normalStopAt >= (Number(bestSignal.recordedAtMs) || 0),
      );
      const activeSignal = !supersededByNormalStop && isSignalActive(bestSignal, localSnap, nowMs) ? bestSignal : null;

      const task = tasks[convId] || null;
      const isRunning = base.runState === 'RUN_STATE_RUNNING';
      const localSuperseded = Boolean(
        normalStopAt > 0 && localSnap?.hasQuotaError && localSnap.latestStepAtMs > 0 && normalStopAt > localSnap.latestStepAtMs,
      );
      const hasLocalQuotaErr = Boolean(localSnap?.hasQuotaError && !localSuperseded);
      const hasSignalQuotaErr = Boolean(activeSignal);
      const hasQuotaError = Boolean(!isRunning && (hasLocalQuotaErr || hasSignalQuotaErr));

      const modelName = String(
        task?.modelName || localSnap?.modelDisplayName || activeSignal?.modelName || savedCtx?.modelName || '',
      ).trim();
      const matchedGroup = matchQuotaGroup(quotaSnap.groups || [], modelName, task?.quotaGroup || '');
      const blocking = evaluateGroupBlocking(matchedGroup, nowMs);

      const targetResetAtMs =
        (task?.quotaLimitReached || task?.scheduledAtMs
          ? Math.max(task.targetResetAtMs || 0, task.snoozedUntilMs || 0, task.scheduledAtMs || 0) || null
          : null) ??
        (blocking.isExhausted ? blocking.targetResetAtMs : null) ??
        activeSignal?.parsedResetAtMs ??
        localSnap?.quotaError?.resetAtMs ??
        blocking.targetResetAtMs ??
        null;

      const blockingWindow =
        (task?.quotaLimitReached && task.blockingWindow && task.blockingWindow !== 'none' ? task.blockingWindow : null) ||
        (blocking.isExhausted ? blocking.blockingWindow : null) ||
        activeSignal?.windowHint ||
        localSnap?.quotaError?.windowHint ||
        'none';

      const lastUserInput = String(
        task?.lastUserInput || localSnap?.lastUserInput || activeSignal?.lastUserInput || savedCtx?.lastUserInput || '',
      ).trim().slice(0, 200);

      const updateTimeMs = Math.max(
        Number(base.updateTimeMs) || 0,
        Number(localSnap?.latestStepAtMs) || 0,
        Number(activeSignal?.recordedAtMs) || 0,
      );

      enriched.push({
        conversationId: convId,
        projectId: base.projectId || task?.projectId || '',
        title: base.title || task?.title || lastUserInput.slice(0, 64) || convId.slice(0, 8),
        runState: base.runState || '',
        updateTime: base.updateTime || (updateTimeMs ? new Date(updateTimeMs).toISOString() : ''),
        updateTimeMs,
        pinned: Boolean(base.pinned),
        starred: Boolean(base.starred),
        modelName,
        quotaGroup: matchedGroup?.displayName || task?.quotaGroup || '',
        quotaGroupShort: matchedGroup?.shortName || task?.quotaGroupShort || '',
        hasQuotaError,
        blockingWindow,
        targetResetAtMs,
        errorDiagnostic: String(
          localSnap?.quotaError?.diagnostic || activeSignal?.diagnostic || task?.lastErrorText || '',
        ).slice(0, 200),
        lastUserInput,
        workspacePaths: Array.isArray(savedCtx?.workspacePaths)
          ? savedCtx.workspacePaths
          : (Array.isArray(activeSignal?.workspacePaths) ? activeSignal.workspacePaths : []),
        isArmed: Boolean(task?.armed),
        taskStatus: task?.status || null,
      });
    }

    // Sort: quota-limited unarmed chats first, then quota-limited armed, then most recently updated.
    enriched.sort((a, b) => {
      const rank = item => {
        if (item.hasQuotaError && !item.isArmed) return 0;
        if (item.hasQuotaError && item.isArmed) return 1;
        if (item.isArmed) return 2;
        return 3;
      };
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      return (b.updateTimeMs || 0) - (a.updateTimeMs || 0);
    });

    const filtered = onlyQuotaLimited ? enriched.filter(c => c.hasQuotaError) : enriched;
    const limited = filtered.slice(0, limit);

    return {
      ok: true,
      source: lsRes.ok ? 'conversation_service' : 'local_fallback',
      conversations: limited,
      totalCount: filtered.length,
      quotaLimitedCount: enriched.filter(c => c.hasQuotaError).length,
      quotaLimitedUnarmedCount: enriched.filter(c => c.hasQuotaError && !c.isArmed).length,
      nextPageToken: lsRes.nextPageToken || '',
    };
  }

  /**
   * Arms all discovered conversations currently stopped on a quota limit.
   * @param {{ projectId?: string, resumePrompt?: string, loopMode?: string, maxCycles?: number, skipAlreadyArmed?: boolean, limit?: number }} [opts]
   */
  async function armAllQuotaLimited(opts = {}) {
    const skipAlreadyArmed = opts.skipAlreadyArmed !== false;
    const discovered = await discoverConversations({
      limit: opts.limit || 50,
      projectId: opts.projectId || '',
      onlyQuotaLimited: true,
    });

    const tasks = [];
    const errors = [];
    let skippedCount = 0;

    for (const conv of discovered.conversations) {
      if (skipAlreadyArmed && conv.isArmed) {
        skippedCount++;
        continue;
      }
      try {
        const task = await arm(conv.conversationId, {
          projectId: conv.projectId || opts.projectId || '',
          title: conv.title || '',
          modelName: conv.modelName || '',
          quotaGroup: conv.quotaGroup || '',
          lastUserInput: conv.lastUserInput || '',
          workspacePaths: conv.workspacePaths || [],
          ...(typeof opts.resumePrompt === 'string' && opts.resumePrompt.trim() ? { resumePrompt: opts.resumePrompt } : {}),
          ...(opts.loopMode ? { loopMode: opts.loopMode } : {}),
          ...(opts.maxCycles !== undefined ? { maxCycles: opts.maxCycles } : {}),
        });
        tasks.push(task);
      } catch (err) {
        errors.push({ conversationId: conv.conversationId, error: String(err?.message || err) });
      }
    }

    return {
      ok: true,
      source: discovered.source,
      armedCount: tasks.length,
      skippedCount,
      failedCount: errors.length,
      tasks,
      errors,
    };
  }

  /**
   * Arms an explicit list of conversation IDs (e.g. selected background chats from the sidebar picker).
   * @param {string[]} conversationIds
   * @param {{ projectId?: string, resumePrompt?: string, loopMode?: string, maxCycles?: number, skipAlreadyArmed?: boolean }} [opts]
   */
  async function armBatch(conversationIds = [], opts = {}) {
    const uniqueIds = [...new Set((Array.isArray(conversationIds) ? conversationIds : []).map(id => String(id || '').trim()))]
      .filter(id => isConversationId(id))
      .slice(0, 50);

    const skipAlreadyArmed = opts.skipAlreadyArmed !== false;
    const state = getState?.() || { tasks: {} };
    const existingTasks = state.tasks || {};

    // Try to enrich titles/projectIds/models from a single ListConversations call when possible.
    const discovered = uniqueIds.length > 0
      ? await discoverConversations({ limit: 50, projectId: opts.projectId || '' }).catch(() => ({ conversations: [] }))
      : { conversations: [] };
    const metaById = new Map((discovered.conversations || []).map(c => [c.conversationId, c]));

    const tasks = [];
    const errors = [];
    let skippedCount = 0;

    for (const convId of uniqueIds) {
      if (skipAlreadyArmed && existingTasks[convId]) {
        skippedCount++;
        continue;
      }
      const meta = metaById.get(convId);
      try {
        const task = await arm(convId, {
          projectId: meta?.projectId || opts.projectId || '',
          title: meta?.title || '',
          modelName: meta?.modelName || '',
          quotaGroup: meta?.quotaGroup || '',
          lastUserInput: meta?.lastUserInput || '',
          workspacePaths: meta?.workspacePaths || [],
          ...(typeof opts.resumePrompt === 'string' && opts.resumePrompt.trim() ? { resumePrompt: opts.resumePrompt } : {}),
          ...(opts.loopMode ? { loopMode: opts.loopMode } : {}),
          ...(opts.maxCycles !== undefined ? { maxCycles: opts.maxCycles } : {}),
        });
        tasks.push(task);
      } catch (err) {
        errors.push({ conversationId: convId, error: String(err?.message || err) });
      }
    }

    return {
      ok: true,
      armedCount: tasks.length,
      skippedCount,
      failedCount: errors.length,
      tasks,
      errors,
    };
  }

  return {
    discoverConversations,
    armAllQuotaLimited,
    armBatch,
  };
}
