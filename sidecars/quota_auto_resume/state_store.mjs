// Persistent state store for Auto-Resume scheduler tasks/history
// and Graceful Checkpoint handoff records.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJsonSync } from './fs_utils.mjs';
import { clampCycles } from './queue_policy.mjs';

export const MAX_HISTORY = 40;
export const MAX_HANDOFF_CHECKPOINTS = 64;
const VALID_PERSISTED_STATUSES = new Set(['standby', 'waiting', 'verifying', 'paused']);

/**
 * Normalizes a single persisted task loaded from state.json.
 * Crucially recovers tasks left stuck in `status === 'resuming'` after a crash/reload
 * so tick() does not skip them indefinitely.
 * @param {Record<string, any>} task
 * @param {number} fallbackPriority
 * @returns {{ nextFallbackPriority: number, recovered: boolean }}
 */
export function normalizeLoadedTask(task, fallbackPriority = 0) {
  let recovered = false;
  if (!Number.isFinite(task.scheduledAtMs) || task.scheduledAtMs <= 0) task.scheduledAtMs = null;
  if (!Number.isFinite(task.snoozedUntilMs) || task.snoozedUntilMs <= 0) task.snoozedUntilMs = null;
  if (typeof task.quotaLimitReached !== 'boolean') {
    task.quotaLimitReached = Boolean(task.armedWithExhaustedQuota || task.lastErrorText);
  }

  // Crash/reload recovery: a task persisted while `resuming` would be permanently skipped by tick().
  if (task.status === 'resuming' || !VALID_PERSISTED_STATUSES.has(task.status)) {
    if (task.status === 'resuming') recovered = true;
    task.status = task.quotaLimitReached || task.scheduledAtMs ? 'waiting' : 'standby';
    task.waitReason = '';
    if (recovered) {
      task.statusNote = '';
      task.nextAttemptAtMs = null;
    }
  }

  if (!task.quotaLimitReached && !task.scheduledAtMs) {
    task.status = 'standby';
    task.blockingWindow = 'none';
    task.targetResetAtMs = null;
    task.explicitResetAtMs = null;
    task.armedBucket5hResetAtMs = null;
    task.armedBucketWeeklyResetAtMs = null;
  } else if (!task.quotaLimitReached && task.scheduledAtMs) {
    if (task.status !== 'paused') task.status = 'waiting';
    task.blockingWindow = 'scheduled';
    task.targetResetAtMs = Math.max(task.scheduledAtMs, task.snoozedUntilMs || 0);
  }

  if (!Number.isFinite(task.explicitResetAtMs)) task.explicitResetAtMs = null;
  if (!Number.isFinite(task.armedBucket5hResetAtMs)) task.armedBucket5hResetAtMs = null;
  if (!Number.isFinite(task.armedBucketWeeklyResetAtMs)) task.armedBucketWeeklyResetAtMs = null;

  let nextFallbackPriority = fallbackPriority;
  if (!Number.isFinite(task.priority)) {
    task.priority = nextFallbackPriority++;
  } else {
    nextFallbackPriority = Math.max(nextFallbackPriority, task.priority + 1);
  }

  if (!['once', 'until_done'].includes(task.loopMode)) task.loopMode = 'once';
  task.maxCycles = clampCycles(task.maxCycles, 3);
  task.cyclesCompleted = Number.isFinite(task.cyclesCompleted) && task.cyclesCompleted >= 0
    ? Math.floor(task.cyclesCompleted)
    : 0;
  if (!Array.isArray(task.workspacePaths)) task.workspacePaths = [];
  if (!Array.isArray(task.gitBaseline)) task.gitBaseline = [];
  if (typeof task.lastUserInput !== 'string') task.lastUserInput = '';
  if (typeof task.waitReason !== 'string') task.waitReason = '';
  if (task.handoff && typeof task.handoff === 'object') {
    task.handoff = sanitizeHandoffCheckpoint(task.conversationId || '', task.handoff, task.handoff.savedAtMs || 0);
  } else {
    task.handoff = null;
  }

  return { nextFallbackPriority, recovered };
}

/**
 * Loads and normalizes scheduler state from disk.
 * @param {string} filePath
 * @returns {{ tasks: Record<string, any>, history: any[], dismissedErrors: Record<string, string>, stats: { totalResumed: number, totalSavedWaitMs: number }, lastResumedTask: any, _recoveredCount?: number }}
 */
export function loadSchedulerState(filePath) {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    const tasks = parsed?.tasks && typeof parsed.tasks === 'object' ? parsed.tasks : {};
    let fallbackPriority = 0;
    let recoveredCount = 0;
    for (const task of Object.values(tasks)) {
      if (!task || typeof task !== 'object') continue;
      const res = normalizeLoadedTask(task, fallbackPriority);
      fallbackPriority = res.nextFallbackPriority;
      if (res.recovered) recoveredCount++;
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
      ...(recoveredCount > 0 ? { _recoveredCount: recoveredCount } : {}),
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

/**
 * Persists scheduler state atomically.
 * @param {string} filePath
 * @param {Record<string, any>} state
 * @param {{ writeJsonImpl?: Function, onError?: Function }} [options]
 */
export function saveSchedulerState(
  filePath,
  state,
  {
    writeJsonImpl = atomicWriteJsonSync,
    onError = (msg, err) => {
      try { console.error(msg, err?.message || err); } catch {}
    },
  } = {},
) {
  try {
    writeJsonImpl(filePath, {
      tasks: state.tasks,
      history: state.history,
      dismissedErrors: state.dismissedErrors,
      stats: state.stats,
      lastResumedTask: state.lastResumedTask,
    });
  } catch (err) {
    onError('[quota-auto-resume] failed to save state:', err);
  }
}

/**
 * Sanitizes a Graceful Checkpoint handoff record.
 * @param {string} conversationId
 * @param {Record<string, any>} [input={}]
 * @param {number} [nowMs=Date.now()]
 * @returns {{ conversationId: string, done: string, nextStep: string, files: string[], savedAtMs: number } | null}
 */
export function sanitizeHandoffCheckpoint(conversationId, input = {}, nowMs = Date.now()) {
  if (!input || typeof input !== 'object') return null;
  const rawDone = Array.isArray(input.done)
    ? input.done.map(v => String(v || '').trim()).filter(Boolean).join('; ')
    : String(input.done || '');
  const done = rawDone.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1000);

  const nextStep = String(input.nextStep || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1000);

  let files = [];
  if (Array.isArray(input.files)) {
    files = input.files.map(f => String(f || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 260)).filter(Boolean);
  } else if (typeof input.files === 'string' && input.files.trim()) {
    files = input.files
      .split(/[\r\n,]+/)
      .map(f => f.trim().slice(0, 260))
      .filter(Boolean);
  }
  files = [...new Set(files)].slice(0, 20);

  if (!done && !nextStep && files.length === 0) return null;
  return {
    conversationId: String(conversationId || input.conversationId || '').trim(),
    done,
    nextStep,
    files,
    savedAtMs: Number.isFinite(Number(input.savedAtMs)) && Number(input.savedAtMs) > 0
      ? Math.round(Number(input.savedAtMs))
      : nowMs,
  };
}

export function getHandoffCheckpointsPath(stateDir) {
  return join(stateDir, 'handoff_checkpoints.json');
}

function readCheckpointsMap(filePath) {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    return parsed?.checkpoints && typeof parsed.checkpoints === 'object' ? parsed.checkpoints : {};
  } catch {
    return {};
  }
}

/**
 * Reads the latest saved Graceful Checkpoint handoff for a conversation.
 * @param {string} stateDir
 * @param {string} conversationId
 * @returns {{ conversationId: string, done: string, nextStep: string, files: string[], savedAtMs: number } | null}
 */
export function readHandoffCheckpoint(stateDir, conversationId) {
  const convId = String(conversationId || '').trim();
  if (!stateDir || !convId) return null;
  const map = readCheckpointsMap(getHandoffCheckpointsPath(stateDir));
  const raw = map[convId];
  return raw ? sanitizeHandoffCheckpoint(convId, raw, raw.savedAtMs || 0) : null;
}

/**
 * Persists a Graceful Checkpoint handoff for a conversation atomically.
 * @param {string} stateDir
 * @param {string} conversationId
 * @param {Record<string, any>} input
 * @param {{ nowMs?: number, writeJsonImpl?: Function }} [options]
 */
export function saveHandoffCheckpoint(
  stateDir,
  conversationId,
  input = {},
  { nowMs = Date.now(), writeJsonImpl = atomicWriteJsonSync } = {},
) {
  const convId = String(conversationId || '').trim();
  if (!convId) throw new Error('Missing conversationId');
  const checkpoint = sanitizeHandoffCheckpoint(convId, { ...input, savedAtMs: nowMs }, nowMs);
  if (!checkpoint) {
    throw new Error('Checkpoint must include at least one of: done, nextStep, or files');
  }
  const filePath = getHandoffCheckpointsPath(stateDir);
  const map = readCheckpointsMap(filePath);
  map[convId] = checkpoint;
  const trimmedEntries = Object.entries(map)
    .sort((a, b) => (Number(b[1]?.savedAtMs) || 0) - (Number(a[1]?.savedAtMs) || 0))
    .slice(0, MAX_HANDOFF_CHECKPOINTS);
  writeJsonImpl(filePath, {
    updatedAtMs: nowMs,
    checkpoints: Object.fromEntries(trimmedEntries),
  });
  return checkpoint;
}
