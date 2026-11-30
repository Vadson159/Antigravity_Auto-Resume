import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createSettingsStore } from '../sidecars/quota_auto_resume/settings.mjs';
import { normalizeQuotaGroups } from '../sidecars/quota_auto_resume/quota_tracker.mjs';
import { createResumeScheduler } from '../sidecars/quota_auto_resume/resume_scheduler.mjs';

const execFileAsync = promisify(execFile);
const CONV_ID = '11111111-2222-3333-4444-555555555555';

function makeHarness(initialNowMs) {
  const dir = mkdtempSync(join(tmpdir(), 'qar-test-'));
  let clock = initialNowMs;
  let currentGroups = [];
  let localSnap = null;
  let convMeta = { projectId: 'proj-1', title: 'Big Refactor', runState: 'RUN_STATE_IDLE' };
  const sentMessages = [];
  const notifications = [];
  let sendFailCount = 0;

  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const quotaTracker = {
    getSnapshot: async () => ({ groups: currentGroups, cloudPaygo: false, fetchedAtMs: clock, source: 'ls' }),
    getCached: () => ({ groups: currentGroups, cloudPaygo: false, fetchedAtMs: clock, source: 'ls' }),
  };
  const conversationReader = {
    inspectLocal: () => localSnap,
    readHookEvents: () => [],
  };

  const scheduler = createResumeScheduler({
    quotaTracker,
    settingsStore,
    conversationReader,
    sendMessage: async (id, prompt, opts) => {
      if (sendFailCount > 0) {
        sendFailCount--;
        throw new Error('transient send failure');
      }
      sentMessages.push({ id, prompt, opts, atMs: clock });
      return { ok: true };
    },
    getConversationMeta: async () => convMeta,
    notify: (title, body) => notifications.push({ title, body }),
    stateFilePath: join(dir, 'state.json'),
    now: () => clock,
  });

  return {
    dir,
    settingsStore,
    scheduler,
    sentMessages,
    notifications,
    setNow: ms => { clock = ms; },
    setGroups: raw => { currentGroups = normalizeQuotaGroups(raw); },
    setLocalSnap: snap => { localSnap = snap; },
    setConvMeta: meta => { convMeta = meta; },
    setSendFailCount: n => { sendFailCount = n; },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('arms on 5h quota limit, waits until reset + buffer, and auto-resumes once', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 2 * 3600_000;
  const RESET_WK = T0 + 4 * 86400_000;
  const h = makeHarness(T0);

  try {
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() },
          { window: 'weekly', remainingFraction: 0.6, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);

    const task = await h.scheduler.arm(CONV_ID, { modelName: 'Gemini 4 Neon (XHigh)' });
    assert.equal(task.armed, true);
    assert.equal(task.blockingWindow, '5h');
    assert.equal(task.targetResetAtMs, RESET_5H);

    // 1 hour later: still waiting
    h.setNow(T0 + 3600_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);

    // Simulate OS sleep waking up 30 minutes AFTER reset when 5h quota refreshed to 100%
    h.setNow(RESET_5H + 30 * 60_000);
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 1, resetTime: new Date(RESET_5H + 5 * 3600_000).toISOString() },
          { window: 'weekly', remainingFraction: 0.6, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    await h.scheduler.tick();

    assert.equal(h.sentMessages.length, 1);
    assert.equal(h.sentMessages[0].id, CONV_ID);
    assert.equal(h.sentMessages[0].prompt, 'Continue from where you left off.');
    assert.equal(Object.keys(h.scheduler.getState().tasks).length, 0);
    assert.equal(h.scheduler.getState().history[0].status, 'resumed');
    assert.equal(h.notifications.length, 1);

    // Subsequent ticks never double-send
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 1);
  } finally {
    h.cleanup();
  }
});

test('rolls over cleanly to weekly reset if 5h resets while weekly is still 0%', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 3600_000;
  const RESET_WK = T0 + 2 * 86400_000;
  const h = makeHarness(T0);

  try {
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() },
          { window: 'weekly', remainingFraction: 0.01, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    await h.scheduler.arm(CONV_ID, { modelName: 'Gemini 4 Neon' });

    // At 5h reset, suppose weekly dropped to 0%
    h.setNow(RESET_5H + 30_000);
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 1, resetTime: new Date(RESET_5H + 5 * 3600_000).toISOString() },
          { window: 'weekly', remainingFraction: 0, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    await h.scheduler.tick();

    assert.equal(h.sentMessages.length, 0);
    const task = h.scheduler.getState().tasks[CONV_ID];
    assert.equal(task.blockingWindow, 'weekly');
    assert.equal(task.targetResetAtMs, RESET_WK);

    // When weekly finally refreshes -> resumes!
    h.setNow(RESET_WK + 30_000);
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 1, resetTime: new Date(RESET_WK + 5 * 3600_000).toISOString() },
          { window: 'weekly', remainingFraction: 1, resetTime: new Date(RESET_WK + 7 * 86400_000).toISOString() },
        ],
      },
    ]);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 1);
  } finally {
    h.cleanup();
  }
});

test('cancels armed auto-resume if user manually continued the conversation', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 3600_000;
  const h = makeHarness(T0);

  try {
    h.setLocalSnap({ latestUserStepIdx: 10, latestCompletedGenStepIdx: 9, hasQuotaError: true, errorStepIdx: 11 });
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }],
      },
    ]);
    await h.scheduler.arm(CONV_ID, { modelName: 'Gemini 4 Neon' });

    // User manually sends a new message (step 12) before quota resets
    h.setLocalSnap({ latestUserStepIdx: 12, latestCompletedGenStepIdx: 13, latestCompletedGenAtMs: T0 + 60_000, hasQuotaError: false });
    h.setNow(T0 + 120_000);
    await h.scheduler.tick();

    assert.equal(h.scheduler.getState().tasks[CONV_ID], undefined);
    assert.equal(h.scheduler.getState().history[0].status, 'canceled');
    assert.equal(h.scheduler.getState().history[0].reason, 'user_already_continued');
    assert.equal(h.sentMessages.length, 0);
  } finally {
    h.cleanup();
  }
});

test('retries transient send-message failures with backoff and succeeds', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 60_000;
  const h = makeHarness(T0);

  try {
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }] },
    ]);
    await h.scheduler.arm(CONV_ID, { modelName: 'Gemini 4 Neon' });

    h.setSendFailCount(1);
    h.setNow(RESET_5H + 20_000);
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 1, resetTime: new Date(RESET_5H + 5 * 3600_000).toISOString() }] },
    ]);
    await h.scheduler.tick();

    // First attempt failed -> scheduled retry 30s later
    assert.equal(h.sentMessages.length, 0);
    assert.equal(h.scheduler.getState().tasks[CONV_ID].attempts, 1);

    // 10s later -> still in backoff
    h.setNow(RESET_5H + 30_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);

    // 35s later -> retry succeeds!
    h.setNow(RESET_5H + 55_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 1);
    assert.equal(h.scheduler.getState().tasks[CONV_ID], undefined);
  } finally {
    h.cleanup();
  }
});

test('Stop hook records quota exhaustion event and returns empty JSON object', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qar-hook-'));
  try {
    const hookPath = join(process.cwd(), 'scripts', 'quota-hook.mjs');
    const payload = JSON.stringify({
      conversationId: CONV_ID,
      terminationReason: 'ERROR',
      error: 'RESOURCE_EXHAUSTED: You have reached your 5-hour quota limit. Resets in 3h 10m.',
      modelName: 'gemini-4-neon',
      lastUserInput: 'Finish migrating the tests',
    });

    const child = execFile(process.execPath, [hookPath], {
      env: { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: dir },
    });
    child.stdin.end(payload);
    const stdout = await new Promise((resolve, reject) => {
      let out = '';
      child.stdout.on('data', d => { out += d; });
      child.on('error', reject);
      child.on('close', code => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}`))));
    });

    assert.deepEqual(JSON.parse(stdout.trim()), {});

    const { readFileSync } = await import('node:fs');
    const saved = JSON.parse(readFileSync(join(dir, 'hook_events.json'), 'utf8'));
    assert.equal(saved.events.length, 1);
    assert.equal(saved.events[0].conversationId, CONV_ID);
    assert.equal(saved.events[0].kind, 'quota_exhausted');
    assert.equal(saved.events[0].windowHint, '5h');
    assert.ok(saved.events[0].parsedResetAtMs > Date.now());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('autoArmByDefault arms on quota hit and respects manual uncheck for the same error', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 3600_000;
  const h = makeHarness(T0);

  try {
    h.settingsStore.update({ autoArmByDefault: true });
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }] },
    ]);

    await h.scheduler.observeQuotaHit(CONV_ID, {
      errorText: 'You have reached your 5-hour quota limit.',
      modelName: 'Gemini 4 Neon',
      errorStepIdx: 12,
      recordedAtMs: T0,
    });
    assert.ok(h.scheduler.getState().tasks[CONV_ID]?.armed);

    // User unchecks the checkbox -> must NOT immediately re-arm for the same error
    h.scheduler.disarm(CONV_ID, 'user_unchecked');
    assert.equal(h.scheduler.getState().tasks[CONV_ID], undefined);

    await h.scheduler.observeQuotaHit(CONV_ID, {
      errorText: 'You have reached your 5-hour quota limit.',
      modelName: 'Gemini 4 Neon',
      errorStepIdx: 12,
      recordedAtMs: T0 + 1000,
    });
    assert.equal(h.scheduler.getState().tasks[CONV_ID], undefined);

    // Non-quota error is ignored completely
    const ignored = await h.scheduler.observeQuotaHit(CONV_ID, {
      errorText: 'Request canceled by user',
      recordedAtMs: T0 + 2000,
    });
    assert.equal(ignored, null);
  } finally {
    h.cleanup();
  }
});

test('arming when quota is NOT exhausted enters standby and never sends a message on timer resets', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 2 * 3600_000;
  const RESET_WK = T0 + 4 * 86400_000;
  const h = makeHarness(T0);

  try {
    h.setLocalSnap({ latestUserStepIdx: 4, latestCompletedGenStepIdx: 5, latestCompletedGenAtMs: T0 - 5000, hasQuotaError: false });
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 0.75, resetTime: new Date(RESET_5H).toISOString() },
          { window: 'weekly', remainingFraction: 0.9, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    const task = await h.scheduler.arm(CONV_ID, { modelName: 'Gemini 4 Neon' });
    assert.equal(task.armed, true);
    assert.equal(task.status, 'standby');
    assert.equal(task.quotaLimitReached, false);
    assert.equal(task.armedWithExhaustedQuota, false);
    assert.equal(task.targetResetAtMs, null);

    // Working in the chat while in standby must NOT disarm the pre-armed checkbox.
    h.setConvMeta({ projectId: 'proj-1', title: 'Big Refactor', runState: 'RUN_STATE_RUNNING' });
    h.setLocalSnap({ latestUserStepIdx: 6, latestCompletedGenStepIdx: 7, latestCompletedGenAtMs: T0 + 60_000, hasQuotaError: false });
    h.setNow(T0 + 120_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);
    assert.equal(h.scheduler.getState().tasks[CONV_ID]?.status, 'standby');

    // Conversation becomes idle; 5h timer expires and rolls over to 100% -> MUST NOT send any message!
    h.setConvMeta({ projectId: 'proj-1', title: 'Big Refactor', runState: 'RUN_STATE_IDLE' });
    h.setNow(RESET_5H + 30_000);
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 1, resetTime: new Date(RESET_5H + 5 * 3600_000).toISOString() },
          { window: 'weekly', remainingFraction: 0.9, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);
    assert.equal(h.scheduler.getState().tasks[CONV_ID]?.status, 'standby');

    // Weekly timer expires too -> still MUST NOT send any message!
    h.setNow(RESET_WK + 30_000);
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 1, resetTime: null },
          { window: 'weekly', remainingFraction: 1, resetTime: null },
        ],
      },
    ]);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);
    assert.equal(h.scheduler.getState().tasks[CONV_ID]?.status, 'standby');
  } finally {
    h.cleanup();
  }
});

test('standby task activates when its conversation hits quota and resumes once after refresh', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 2 * 3600_000;
  const RESET_WK = T0 + 4 * 86400_000;
  const h = makeHarness(T0);

  try {
    h.setLocalSnap({ latestUserStepIdx: 4, latestCompletedGenStepIdx: 5, latestCompletedGenAtMs: T0 - 10_000, hasQuotaError: false });
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 0.6, resetTime: new Date(RESET_5H).toISOString() },
          { window: 'weekly', remainingFraction: 0.8, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);

    // Pre-arm before quota runs out -> enters standby (even with autoArmByDefault = false)
    const task = await h.scheduler.arm(CONV_ID, { modelName: 'Gemini 4 Neon' });
    assert.equal(task.status, 'standby');
    assert.equal(task.quotaLimitReached, false);

    // User starts a new turn; later this conversation hits 5h quota limit (0%)
    const T_HIT = T0 + 30 * 60_000;
    h.setNow(T_HIT);
    h.setLocalSnap({ latestUserStepIdx: 6, latestCompletedGenStepIdx: 5, latestCompletedGenAtMs: T0 - 10_000, hasQuotaError: true, errorStepIdx: 7 });
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() },
          { window: 'weekly', remainingFraction: 0.8, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);

    await h.scheduler.observeQuotaHit(CONV_ID, {
      errorText: 'You have reached your 5-hour quota limit.',
      modelName: 'Gemini 4 Neon',
      source: 'stop_hook',
      recordedAtMs: T_HIT,
    });

    const active = h.scheduler.getState().tasks[CONV_ID];
    assert.equal(active.status, 'waiting');
    assert.equal(active.quotaLimitReached, true);
    assert.equal(active.armedWithExhaustedQuota, true);
    assert.equal(active.blockingWindow, '5h');
    assert.equal(active.targetResetAtMs, RESET_5H);
    assert.equal(active.baselineUserStepIdx, 6);

    // Before reset -> still waiting
    h.setNow(RESET_5H - 60_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);

    // After 5h reset + buffer with quota refreshed -> resumes once!
    h.setNow(RESET_5H + 20_000);
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 1, resetTime: new Date(RESET_5H + 5 * 3600_000).toISOString() },
          { window: 'weekly', remainingFraction: 0.8, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 1);
    assert.equal(h.scheduler.getState().tasks[CONV_ID], undefined);
  } finally {
    h.cleanup();
  }
});

test('standby task on an idle chat does not fire when another chat exhausts global quota', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 2 * 3600_000;
  const h = makeHarness(T0);

  try {
    h.setLocalSnap({ latestUserStepIdx: 2, latestCompletedGenStepIdx: 3, latestCompletedGenAtMs: T0 - 5000, hasQuotaError: false });
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [{ window: '5h', remainingFraction: 0.5, resetTime: new Date(RESET_5H).toISOString() }],
      },
    ]);
    await h.scheduler.arm(CONV_ID, { modelName: 'Gemini 4 Neon' });

    // Another chat exhausts global 5h quota to 0%, while CONV_ID itself has NO quota error.
    h.setNow(T0 + 30 * 60_000);
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }],
      },
    ]);
    await h.scheduler.tick();
    assert.equal(h.scheduler.getState().tasks[CONV_ID]?.status, 'standby');

    // Global 5h quota resets back to 100% -> CONV_ID must NOT receive any message!
    h.setNow(RESET_5H + 30_000);
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [{ window: '5h', remainingFraction: 1, resetTime: new Date(RESET_5H + 5 * 3600_000).toISOString() }],
      },
    ]);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);
    assert.equal(h.scheduler.getState().tasks[CONV_ID]?.status, 'standby');
  } finally {
    h.cleanup();
  }
});

test('stale polled DOM quota banner after a newer completed generation does not activate standby', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 2 * 3600_000;
  const h = makeHarness(T0);

  try {
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [{ window: '5h', remainingFraction: 0.8, resetTime: new Date(RESET_5H).toISOString() }],
      },
    ]);

    // Old DOM banner observed at T0
    await h.scheduler.observeQuotaHit(CONV_ID, {
      errorText: 'You have reached your 5-hour quota limit.',
      source: 'dom_banner',
    });

    // Later at T0 + 5m, a newer generation completed cleanly (no active quota error)
    const T_GEN = T0 + 5 * 60_000;
    h.setNow(T_GEN + 10_000);
    h.setLocalSnap({ latestUserStepIdx: 10, latestCompletedGenStepIdx: 11, latestCompletedGenAtMs: T_GEN, hasQuotaError: false });

    // Pre-arming now enters standby because the old banner is stale and quota > 0%
    const task = await h.scheduler.arm(CONV_ID, { modelName: 'Gemini 4 Neon' });
    assert.equal(task.status, 'standby');
    assert.equal(task.quotaLimitReached, false);

    // Repeated CDP polling of the exact same stale DOM banner must NOT activate standby
    h.setNow(T_GEN + 20_000);
    await h.scheduler.observeQuotaHit(CONV_ID, {
      errorText: 'You have reached your 5-hour quota limit.',
      source: 'dom_banner',
    });
    assert.equal(h.scheduler.getState().tasks[CONV_ID]?.status, 'standby');

    // After 5h timer reset -> zero messages sent
    h.setNow(RESET_5H + 30_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);
  } finally {
    h.cleanup();
  }
});

test('standby task activates via local DB quota error in tick and waits for weekly reset', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 2 * 3600_000;
  const RESET_WK = T0 + 3 * 86400_000;
  const h = makeHarness(T0);

  try {
    h.setLocalSnap({ latestUserStepIdx: 4, latestCompletedGenStepIdx: 5, latestCompletedGenAtMs: T0 - 5000, hasQuotaError: false });
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 0.5, resetTime: new Date(RESET_5H).toISOString() },
          { window: 'weekly', remainingFraction: 0.05, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    await h.scheduler.arm(CONV_ID, { modelName: 'Gemini 4 Neon' });
    assert.equal(h.scheduler.getState().tasks[CONV_ID]?.status, 'standby');

    // Local SQLite DB reports a quota error and weekly hits 0%
    h.setNow(T0 + 20 * 60_000);
    h.setLocalSnap({
      latestUserStepIdx: 6,
      latestCompletedGenStepIdx: 5,
      latestCompletedGenAtMs: T0 - 5000,
      hasQuotaError: true,
      errorStepIdx: 7,
      quotaError: { isQuotaError: true, kind: 'quota_exhausted', diagnostic: 'Weekly quota reached', resetAtMs: RESET_WK, windowHint: 'weekly' },
    });
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 0.4, resetTime: new Date(RESET_5H).toISOString() },
          { window: 'weekly', remainingFraction: 0, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    await h.scheduler.tick();

    const active = h.scheduler.getState().tasks[CONV_ID];
    assert.equal(active.status, 'waiting');
    assert.equal(active.quotaLimitReached, true);
    assert.equal(active.blockingWindow, 'weekly');
    assert.equal(active.targetResetAtMs, RESET_WK);

    // 5h resets while weekly is still 0% -> must NOT fire
    h.setNow(RESET_5H + 30_000);
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 1, resetTime: new Date(RESET_5H + 5 * 3600_000).toISOString() },
          { window: 'weekly', remainingFraction: 0, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);

    // Weekly resets -> resumes!
    h.setNow(RESET_WK + 30_000);
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 1, resetTime: new Date(RESET_WK + 5 * 3600_000).toISOString() },
          { window: 'weekly', remainingFraction: 1, resetTime: new Date(RESET_WK + 7 * 86400_000).toISOString() },
        ],
      },
    ]);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 1);
  } finally {
    h.cleanup();
  }
});

test('legacy state file without quotaLimitReached normalizes non-exhausted armed task to standby', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 60_000;
  const dir = mkdtempSync(join(tmpdir(), 'qar-legacy-'));
  const statePath = join(dir, 'state.json');

  try {
    writeFileSync(statePath, JSON.stringify({
      tasks: {
        [CONV_ID]: {
          conversationId: CONV_ID,
          armed: true,
          status: 'waiting',
          modelName: 'Gemini 4 Neon',
          quotaGroup: 'Gemini Models',
          blockingWindow: '5h',
          targetResetAtMs: RESET_5H,
          armedWithExhaustedQuota: false,
          lastErrorText: '',
          resumePrompt: 'Continue from where you left off.',
          armedAtMs: T0 - 10_000,
          updatedAtMs: T0 - 10_000,
        },
      },
      history: [],
      dismissedErrors: {},
    }));

    const sent = [];
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    const groups = normalizeQuotaGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.8, resetTime: new Date(RESET_5H).toISOString() }] },
    ]);
    const scheduler = createResumeScheduler({
      quotaTracker: {
        getSnapshot: async () => ({ groups, cloudPaygo: false, fetchedAtMs: RESET_5H + 30_000, source: 'ls' }),
        getCached: () => ({ groups, cloudPaygo: false, fetchedAtMs: RESET_5H + 30_000, source: 'ls' }),
      },
      settingsStore,
      conversationReader: { inspectLocal: () => null, readHookEvents: () => [] },
      sendMessage: async (id, prompt) => { sent.push({ id, prompt }); },
      stateFilePath: statePath,
      now: () => RESET_5H + 30_000,
    });

    assert.equal(scheduler.getState().tasks[CONV_ID]?.status, 'standby');
    assert.equal(scheduler.getState().tasks[CONV_ID]?.quotaLimitReached, false);
    await scheduler.tick();
    assert.equal(sent.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('autoArmByDefault on 429 individual quota error with compact duration waits until parsed reset + buffer without premature spam', async () => {
  const T0 = Date.parse('2026-11-30T22:10:00Z');
  const EXPECTED_SEC = 2 * 3600 + 50 * 60 + 56;
  const INDIVIDUAL_RESET = T0 + EXPECTED_SEC * 1000;
  const LS_BUCKET_RESET = T0 + 4 * 3600_000 + 50 * 60_000; // > 30m after INDIVIDUAL_RESET
  const RESET_WK = T0 + 4 * 86400_000;
  const h = makeHarness(T0);

  try {
    h.settingsStore.update({ autoArmByDefault: true, resetBufferSec: 15 });
    h.setGroups([
      {
        displayName: 'Gemini Models',
        description: 'Models within this group: Gemini 4 Neon, Gemini 4 Hydrogen, Gemini 3.8 Flash',
        buckets: [
          { window: '5h', remainingFraction: 0.65, resetTime: new Date(LS_BUCKET_RESET).toISOString() },
          { window: 'weekly', remainingFraction: 0.85, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);

    await h.scheduler.observeQuotaHit(CONV_ID, {
      errorText:
        'RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h50m56s.',
      modelName: 'gemini-4-neon-xhigh',
      source: 'stop_hook',
      recordedAtMs: T0,
    });

    const armed = h.scheduler.getState().tasks[CONV_ID];
    assert.ok(armed);
    assert.equal(armed.status, 'waiting');
    assert.equal(armed.armedWithExhaustedQuota, false);
    assert.equal(armed.targetResetAtMs, INDIVIDUAL_RESET);

    // Repeated 5s ticks immediately after arming must NOT fire prematurely
    for (const offsetMs of [5_000, 10_000, 60_000, 3600_000]) {
      h.setNow(T0 + offsetMs);
      await h.scheduler.tick();
      assert.equal(h.sentMessages.length, 0);
      assert.equal(h.scheduler.getState().tasks[CONV_ID]?.status, 'waiting');
    }

    // Even if the unrelated LS 5h bucket rolls forward mid-wait, must still wait for INDIVIDUAL_RESET
    h.setNow(T0 + 2 * 3600_000);
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 1, resetTime: new Date(LS_BUCKET_RESET + 5 * 3600_000).toISOString() },
          { window: 'weekly', remainingFraction: 0.85, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);

    // Inside 15s buffer after INDIVIDUAL_RESET -> still waiting
    h.setNow(INDIVIDUAL_RESET + 5_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);

    // Past INDIVIDUAL_RESET + 15s buffer -> resumes exactly once!
    h.setNow(INDIVIDUAL_RESET + 16_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 1);
    assert.equal(h.scheduler.getState().tasks[CONV_ID], undefined);
    assert.equal(h.scheduler.getState().history[0].reason, 'quota_refreshed');
  } finally {
    h.cleanup();
  }
});

test('Stop hook parses real compact 429 durations including 0s trailing seconds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qar-hook-compact-'));
  try {
    const hookPath = join(process.cwd(), 'scripts', 'quota-hook.mjs');
    const payload = JSON.stringify({
      conversationId: CONV_ID,
      terminationReason: 'ERROR',
      error:
        'generating and executing: transport error (ResourceExhausted, HTTP 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h49m0s.',
      modelName: 'gemini-4-neon-xhigh',
    });

    const beforeMs = Date.now();
    const child = execFile(process.execPath, [hookPath], {
      env: { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: dir },
    });
    child.stdin.end(payload);
    await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', code => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
    });

    const { readFileSync } = await import('node:fs');
    const saved = JSON.parse(readFileSync(join(dir, 'hook_events.json'), 'utf8'));
    assert.equal(saved.events.length, 1);
    assert.equal(saved.events[0].retryAfterSec, 2 * 3600 + 49 * 60);
    assert.equal(saved.events[0].windowHint, '5h');
    assert.ok(saved.events[0].parsedResetAtMs >= beforeMs + (2 * 3600 + 49 * 60) * 1000 - 1000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('observeQuotaHit reparses compact duration when pre-existing hook event has kind set and parsedResetAtMs null, and preserves individual reset floor across earlier LS exhaustion', async () => {
  const T0 = Date.parse('2026-11-30T22:10:00Z');
  const EXPECTED_IND_RESET = T0 + (2 * 3600 + 49 * 60) * 1000;
  const EARLIER_LS_RESET = T0 + 60 * 60_000; // LS 5h resets 1h49m BEFORE individual quota!
  const RESET_WK = T0 + 4 * 86400_000;
  const h = makeHarness(T0 + 5_000);

  try {
    h.settingsStore.update({ autoArmByDefault: true, resetBufferSec: 15 });
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 0.4, resetTime: new Date(EARLIER_LS_RESET).toISOString() },
          { window: 'weekly', remainingFraction: 0.9, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);

    // Pre-fix hook event already has kind='quota_exhausted' but parsedResetAtMs=null
    await h.scheduler.observeQuotaHit(CONV_ID, {
      kind: 'quota_exhausted',
      diagnostic:
        'RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h49m0s.',
      parsedResetAtMs: null,
      windowHint: null,
      modelName: 'gemini-4-neon-xhigh',
      source: 'stop_hook',
      recordedAtMs: T0,
    });

    const armed = h.scheduler.getState().tasks[CONV_ID];
    assert.ok(armed);
    assert.equal(armed.targetResetAtMs, EXPECTED_IND_RESET);
    assert.equal(armed.explicitResetAtMs, EXPECTED_IND_RESET);
    assert.equal(armed.armedWithExhaustedQuota, false);

    // 10m later, another chat exhausts the LS 5h bucket (which resets EARLIER than EXPECTED_IND_RESET)
    h.setNow(T0 + 10 * 60_000);
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 0, resetTime: new Date(EARLIER_LS_RESET).toISOString() },
          { window: 'weekly', remainingFraction: 0.9, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    await h.scheduler.tick();
    assert.equal(h.scheduler.getState().tasks[CONV_ID].targetResetAtMs, EXPECTED_IND_RESET);
    assert.equal(h.sentMessages.length, 0);

    // At EARLIER_LS_RESET + 30s, LS 5h bucket resets to 100%, but individual quota STILL has > 1h48m left -> must NOT fire early!
    h.setNow(EARLIER_LS_RESET + 30_000);
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 1, resetTime: new Date(EARLIER_LS_RESET + 5 * 3600_000).toISOString() },
          { window: 'weekly', remainingFraction: 0.9, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);
    assert.equal(h.scheduler.getState().tasks[CONV_ID]?.status, 'waiting');

    // Past EXPECTED_IND_RESET + 15s buffer -> resumes once!
    h.setNow(EXPECTED_IND_RESET + 20_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 1);
    assert.equal(h.scheduler.getState().tasks[CONV_ID], undefined);
  } finally {
    h.cleanup();
  }
});


