#!/usr/bin/env node
// Antigravity PreInvocation lifecycle hook for Quota Auto-Resume.
// Injects a quiet Graceful Checkpoint systemMessage when the active quota group
// drops near zero (<= gracefulCheckpointPct or Burn Rate ETA <= gracefulCheckpointEtaMin),
// helping the agent wrap up its current atomic edit and leave a crisp handoff status.

import { readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteJsonSync } from '../sidecars/quota_auto_resume/fs_utils.mjs';
import { matchQuotaGroup } from '../sidecars/quota_auto_resume/quota_tracker.mjs';
import { createSettingsStore, getStateDir } from '../sidecars/quota_auto_resume/settings.mjs';

const SNAPSHOT_MAX_AGE_MS = 10 * 60 * 1000;
const DEFAULT_COOLDOWN_MS = 120_000;
const MAX_CHECKPOINT_ENTRIES = 64;

function readStdin() {
  return new Promise(resolvePromise => {
    const chunks = [];
    process.stdin.on('data', chunk => chunks.push(chunk));
    process.stdin.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => resolvePromise(''));
  });
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function pickCriticalBucket(group, pctThreshold, etaThresholdMin) {
  if (!group || !Array.isArray(group.buckets)) return null;
  let best = null;
  for (const b of group.buckets) {
    if (!b || b.exhausted) continue;
    const pct = Number(b.remainingPct);
    if (!Number.isFinite(pct) || pct <= 0) continue;

    const hitPct = pct <= pctThreshold;
    const etaMin = Number(b.burnRate?.etaMinutes);
    const hitEta = Boolean(
      b.burnRate?.willExhaustBeforeReset &&
      Number.isFinite(etaMin) &&
      etaMin > 0 &&
      etaMin <= etaThresholdMin,
    );
    if (!hitPct && !hitEta) continue;

    const score = (hitPct ? (pctThreshold - pct + 10) : 0) + (hitEta ? (etaThresholdMin - etaMin + 5) : 0);
    if (!best || score > best.score) {
      best = { bucket: b, hitPct, hitEta, score };
    }
  }
  return best;
}

/**
 * @param {Record<string, any>} [payload]
 * @param {{
 *   settings?: Record<string, any>,
 *   snapshot?: Record<string, any> | null,
 *   context?: Record<string, any> | null,
 *   task?: Record<string, any> | null,
 *   checkpointState?: Record<string, any>,
 *   nowMs?: number,
 *   cooldownMs?: number,
 * }} [options]
 */
export function evaluateGracefulCheckpoint(
  payload = {},
  {
    settings = {},
    snapshot = null,
    context = null,
    task = null,
    checkpointState = {},
    nowMs = Date.now(),
    cooldownMs = DEFAULT_COOLDOWN_MS,
  } = {},
) {
  if (settings?.gracefulCheckpointEnabled === false) {
    return { systemMessage: null, nextStateEntry: null, triggered: false };
  }
  if (!snapshot || !Array.isArray(snapshot.groups) || snapshot.groups.length === 0) {
    return { systemMessage: null, nextStateEntry: null, triggered: false };
  }
  if (snapshot.updatedAtMs && nowMs - snapshot.updatedAtMs > SNAPSHOT_MAX_AGE_MS) {
    return { systemMessage: null, nextStateEntry: null, triggered: false };
  }

  const pctThreshold = Number.isFinite(Number(settings?.gracefulCheckpointPct))
    ? Math.max(1, Math.min(25, Math.round(Number(settings.gracefulCheckpointPct))))
    : 5;
  const etaThresholdMin = Number.isFinite(Number(settings?.gracefulCheckpointEtaMin))
    ? Math.max(1, Math.min(30, Math.round(Number(settings.gracefulCheckpointEtaMin))))
    : 3;

  const cleanModel = v => {
    const s = String(v || '').trim();
    return !s || /^(?:auto|default)$/i.test(s) ? '' : s;
  };
  const conversationId = String(payload?.conversationId || '').trim();
  const modelName = cleanModel(payload?.modelName)
    || cleanModel(payload?.model)
    || cleanModel(task?.modelName)
    || cleanModel(context?.modelName);
  const preferredGroup = String(payload?.quotaGroup || task?.quotaGroup || '').trim();

  let targetGroup = null;
  if (modelName || preferredGroup || snapshot.groups.length === 1) {
    targetGroup = matchQuotaGroup(snapshot.groups, modelName, preferredGroup);
  } else {
    // Multiple quota groups and unknown model: only warn if every group is critically low.
    const hits = snapshot.groups.map(g => ({ g, hit: pickCriticalBucket(g, pctThreshold, etaThresholdMin) }));
    if (hits.every(h => h.hit)) {
      hits.sort((a, b) => b.hit.score - a.hit.score);
      targetGroup = hits[0].g;
    }
  }

  const critical = pickCriticalBucket(targetGroup, pctThreshold, etaThresholdMin);
  if (!critical) {
    return { systemMessage: null, nextStateEntry: null, triggered: false };
  }

  const { bucket } = critical;
  const key = conversationId || '_global';
  const resetKey = `${targetGroup.displayName}::${bucket.window}::${bucket.resetAtMs || 0}`;
  const tier = bucket.remainingPct <= 2 ? 'critical' : 'low';
  const prev = checkpointState?.[key];

  if (
    prev &&
    prev.resetKey === resetKey &&
    prev.tier === tier &&
    cooldownMs > 0 &&
    nowMs - (prev.sentAtMs || 0) < cooldownMs
  ) {
    return { systemMessage: null, nextStateEntry: null, triggered: false };
  }

  const lang = settings?.language === 'ru' ? 'ru' : 'en';
  const groupName = targetGroup.shortName || targetGroup.displayName || 'Quota';
  const winLabel = bucket.window === 'weekly'
    ? (lang === 'ru' ? 'недельная' : 'weekly')
    : (lang === 'ru' ? '5ч' : '5h');
  const etaPart = bucket.burnRate?.willExhaustBeforeReset && bucket.burnRate.etaMinutes
    ? (lang === 'ru' ? `, ~${bucket.burnRate.etaMinutes} мин до 0%` : `, ~${bucket.burnRate.etaMinutes}m ETA`)
    : '';

  const convHint = conversationId ? ` (conversationId: "${conversationId}")` : '';
  const systemMessage = lang === 'ru'
    ? `[Auto-Resume Graceful Checkpoint] Квота ${groupName} (${winLabel}) почти исчерпана (${bucket.remainingPct}%${etaPart}). Аккуратно завершите текущую атомарную правку, оставьте файлы в рабочем состоянии и вызовите MCP-тул save_checkpoint({ conversationId, done, nextStep, files })${convHint} (или зафиксируйте краткий handoff-статус), чтобы переменная {handoff} при авто-возобновлении продолжила без потерь.`
    : `[Auto-Resume Graceful Checkpoint] Remaining ${winLabel} quota for ${groupName} is critically low (${bucket.remainingPct}%${etaPart}). Please finish your current atomic edit cleanly, keep files in a valid state, and call the save_checkpoint MCP tool with { conversationId, done, nextStep, files }${convHint} (or leave a concise handoff status note) so {handoff} on auto-resume can continue without losing context.`;

  return {
    triggered: true,
    systemMessage,
    stateKey: key,
    nextStateEntry: {
      resetKey,
      tier,
      remainingPct: bucket.remainingPct,
      sentAtMs: nowMs,
    },
  };
}

async function main() {
  const raw = await readStdin();
  let payload = {};
  try {
    payload = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    payload = {};
  }

  const dir = getStateDir(process.env);
  const settings = createSettingsStore({ env: process.env }).read();
  const snapshot = readJsonSafe(join(dir, 'quota_snapshot.json'));
  const convId = String(payload?.conversationId || '').trim();
  const contexts = convId ? readJsonSafe(join(dir, 'conversation_context.json')) : null;
  const state = convId ? readJsonSafe(join(dir, 'state.json')) : null;
  const checkpointFile = join(dir, 'checkpoint_state.json');
  const checkpointData = readJsonSafe(checkpointFile);
  const checkpointState = checkpointData?.entries && typeof checkpointData.entries === 'object'
    ? checkpointData.entries
    : {};

  const cooldownEnv = Number(process.env.QUOTA_AUTO_RESUME_CHECKPOINT_COOLDOWN_MS);
  const cooldownMs = Number.isFinite(cooldownEnv) && cooldownEnv >= 0 ? cooldownEnv : DEFAULT_COOLDOWN_MS;

  const result = evaluateGracefulCheckpoint(payload, {
    settings,
    snapshot,
    context: convId ? (contexts?.conversations?.[convId] || null) : null,
    task: convId ? (state?.tasks?.[convId] || null) : null,
    checkpointState,
    nowMs: Date.now(),
    cooldownMs,
  });

  if (result.triggered && result.systemMessage) {
    try {
      checkpointState[result.stateKey] = result.nextStateEntry;
      const entries = Object.entries(checkpointState)
        .sort((a, b) => (b[1]?.sentAtMs || 0) - (a[1]?.sentAtMs || 0))
        .slice(0, MAX_CHECKPOINT_ENTRIES);
      atomicWriteJsonSync(checkpointFile, { updatedAtMs: Date.now(), entries: Object.fromEntries(entries) });
    } catch {
      // Never break PreInvocation hook on state write failure.
    }
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: result.systemMessage,
            },
          },
        ],
      }) + '\n',
    );
    return;
  }

  process.stdout.write('{}\n');
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  main().catch(() => {
    process.stdout.write('{}\n');
  });
}
