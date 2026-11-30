import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSettingsStore } from '../sidecars/quota_auto_resume/settings.mjs';
import { computeBurnRate, createQuotaTracker, normalizeQuotaGroups } from '../sidecars/quota_auto_resume/quota_tracker.mjs';
import {
  createResumeScheduler,
  expandResumePrompt,
  getQuietHoursEndMs,
  isWithinQuietHours,
} from '../sidecars/quota_auto_resume/resume_scheduler.mjs';
import { captureGitBaseline, checkGitBaselineChanged } from '../sidecars/quota_auto_resume/git_guard.mjs';

const CONV_A = 'aaaaaaaa-1111-2222-3333-444444444444';
const CONV_B = 'bbbbbbbb-1111-2222-3333-444444444444';
const CONV_C = 'cccccccc-1111-2222-3333-444444444444';

function makeHarness(initialNowMs, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'qar-adv-'));
  let clock = initialNowMs;
  let currentGroups = [];
  const localByConv = new Map();
  const metaByConv = new Map();
  const sentMessages = [];
  const notifications = [];
  let wakeActive = false;
  const wakeCalls = [];

  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const quotaTracker = {
    getSnapshot: async () => ({ groups: currentGroups, cloudPaygo: false, fetchedAtMs: clock, source: 'ls' }),
    getCached: () => ({ groups: currentGroups, cloudPaygo: false, fetchedAtMs: clock, source: 'ls' }),
  };
  const conversationReader = {
    inspectLocal: id => localByConv.get(id) || null,
    readHookEvents: () => [],
  };
  const wakeLock = {
    setActive: v => { wakeActive = Boolean(v); wakeCalls.push(Boolean(v)); },
    isActive: () => wakeActive,
  };

  const scheduler = createResumeScheduler({
    quotaTracker,
    settingsStore,
    conversationReader,
    sendMessage: async (id, prompt, sendOpts) => {
      sentMessages.push({ id, prompt, opts: sendOpts, atMs: clock });
      return { ok: true };
    },
    getConversationMeta: async id => metaByConv.get(id) || { projectId: 'proj-1', title: `Chat ${id.slice(0, 4)}`, runState: 'RUN_STATE_IDLE' },
    notify: (title, body, meta) => notifications.push({ title, body, meta }),
    wakeLock,
    captureGitBaselineFn: opts.captureGitBaselineFn,
    checkGitBaselineChangedFn: opts.checkGitBaselineChangedFn,
    stateFilePath: join(dir, 'state.json'),
    now: () => clock,
  });

  return {
    dir,
    settingsStore,
    scheduler,
    sentMessages,
    notifications,
    wakeCalls,
    isWakeActive: () => wakeActive,
    setNow: ms => { clock = ms; },
    setGroups: raw => { currentGroups = normalizeQuotaGroups(raw); },
    setLocalSnap: (id, snap) => { localByConv.set(id, snap); },
    setConvMeta: (id, meta) => { metaByConv.set(id, meta); },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('priority reordering (up/down) controls queue order and sequential mode enforces RUN_STATE_IDLE + stagger', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET = T0 + 3600_000;
  const h = makeHarness(T0);

  try {
    h.settingsStore.update({
      queueMode: 'sequential',
      queueWaitForIdle: true,
      queueStaggerSec: 30,
      resetBufferSec: 10,
    });
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET).toISOString() }] },
    ]);

    await h.scheduler.arm(CONV_A, { modelName: 'Gemini 4 Neon', title: 'Task A' });
    await h.scheduler.arm(CONV_B, { modelName: 'Gemini 4 Neon', title: 'Task B' });
    await h.scheduler.arm(CONV_C, { modelName: 'Gemini 4 Neon', title: 'Task C' });

    // Move C up twice so priority order becomes C, A, B
    h.scheduler.reorderTask(CONV_C, 'up');
    h.scheduler.reorderTask(CONV_C, 'up');
    const orderedIds = h.scheduler.getOverview().armedTasks.map(t => t.conversationId);
    assert.deepEqual(orderedIds, [CONV_C, CONV_A, CONV_B]);

    // Move C down once -> A, C, B
    h.scheduler.reorderTask(CONV_C, 'down');
    assert.deepEqual(h.scheduler.getOverview().armedTasks.map(t => t.conversationId), [CONV_A, CONV_C, CONV_B]);

    // Quota refreshes after reset + buffer -> only CONV_A (highest priority) should launch!
    h.setNow(RESET + 20_000);
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 1, resetTime: new Date(RESET + 5 * 3600_000).toISOString() }] },
    ]);
    await h.scheduler.tick();

    assert.equal(h.sentMessages.length, 1);
    assert.equal(h.sentMessages[0].id, CONV_A);
    assert.equal(h.scheduler.getState().tasks[CONV_C].waitReason, 'queue_busy');

    // While CONV_A is still running, even after stagger (60s later), CONV_C must wait!
    h.setConvMeta(CONV_A, { title: 'Task A', runState: 'RUN_STATE_RUNNING' });
    h.setNow(RESET + 80_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 1);

    // CONV_A becomes IDLE, and >30s stagger already passed -> CONV_C launches!
    h.setConvMeta(CONV_A, { title: 'Task A', runState: 'RUN_STATE_IDLE' });
    h.setNow(RESET + 85_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 2);
    assert.equal(h.sentMessages[1].id, CONV_C);

    // 10s later: CONV_C is IDLE, but stagger (30s) has NOT elapsed yet -> CONV_B waits!
    h.setConvMeta(CONV_C, { title: 'Task C', runState: 'RUN_STATE_IDLE' });
    h.setNow(RESET + 95_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 2);
    assert.equal(h.scheduler.getState().tasks[CONV_B].waitReason, 'queue_stagger');

    // After 30s stagger elapses -> CONV_B launches!
    h.setNow(RESET + 120_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 3);
    assert.equal(h.sentMessages[2].id, CONV_B);
  } finally {
    h.cleanup();
  }
});

test('loop mode (until_done) re-enters standby across cycles up to maxCycles and ignores stale pre-resume errors', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_1 = T0 + 3600_000;
  const RESET_2 = T0 + 6 * 3600_000;
  const h = makeHarness(T0);

  try {
    h.setLocalSnap(CONV_A, { latestUserStepIdx: 10, latestCompletedGenStepIdx: 9, hasQuotaError: true, errorStepIdx: 11 });
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_1).toISOString() }] },
    ]);

    const task = await h.scheduler.arm(CONV_A, {
      modelName: 'Gemini 4 Neon',
      loopMode: 'until_done',
      maxCycles: 2,
      resumePrompt: 'Continue cycle {cycle}: {lastTask}',
      lastUserInput: 'Build payment parser',
    });
    assert.equal(task.loopMode, 'until_done');
    assert.equal(task.maxCycles, 2);

    // Cycle 1 completes
    h.setNow(RESET_1 + 20_000);
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 1, resetTime: new Date(RESET_2).toISOString() }] },
    ]);
    await h.scheduler.tick();

    assert.equal(h.sentMessages.length, 1);
    assert.equal(h.sentMessages[0].prompt, 'Continue cycle 1: Build payment parser');

    // Task must re-enter standby with cyclesCompleted = 1
    const standbyTask = h.scheduler.getState().tasks[CONV_A];
    assert.ok(standbyTask);
    assert.equal(standbyTask.status, 'standby');
    assert.equal(standbyTask.cyclesCompleted, 1);
    assert.equal(standbyTask.quotaLimitReached, false);

    // Next tick with the SAME stale errorStepIdx=11 must NOT immediately re-activate standby!
    h.setNow(RESET_1 + 25_000);
    await h.scheduler.tick();
    assert.equal(h.scheduler.getState().tasks[CONV_A].status, 'standby');
    assert.equal(h.sentMessages.length, 1);

    // Conversation runs and hits a NEW quota error (errorStepIdx=15)
    const T_HIT2 = RESET_1 + 30 * 60_000;
    h.setNow(T_HIT2);
    h.setLocalSnap(CONV_A, {
      latestUserStepIdx: 14,
      latestCompletedGenStepIdx: 13,
      hasQuotaError: true,
      errorStepIdx: 15,
      quotaError: { isQuotaError: true, kind: 'quota_exhausted', diagnostic: '5h quota exhausted', resetAtMs: RESET_2, windowHint: '5h' },
    });
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_2).toISOString() }] },
    ]);
    await h.scheduler.tick();
    assert.equal(h.scheduler.getState().tasks[CONV_A].status, 'waiting');

    // Cycle 2 completes -> maxCycles=2 reached -> task finishes and is removed!
    h.setNow(RESET_2 + 20_000);
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 1, resetTime: new Date(RESET_2 + 5 * 3600_000).toISOString() }] },
    ]);
    await h.scheduler.tick();

    assert.equal(h.sentMessages.length, 2);
    assert.equal(h.sentMessages[1].prompt, 'Continue cycle 2: Build payment parser');
    assert.equal(h.scheduler.getState().tasks[CONV_A], undefined);

    // Stats & clearHistory check
    const overview = h.scheduler.getOverview();
    assert.equal(overview.stats.totalResumed, 2);
    assert.ok(overview.stats.totalSavedWaitMs > 0);
    h.scheduler.clearHistory();
    assert.equal(h.scheduler.getOverview().history.length, 0);
    assert.equal(h.scheduler.getOverview().stats.totalResumed, 2);
  } finally {
    h.cleanup();
  }
});

test('autoArmScope=5h_only skips weekly auto-arming and disarms auto-armed rollover to weekly', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 3600_000;
  const RESET_WK = T0 + 3 * 86400_000;
  const h = makeHarness(T0);

  try {
    h.settingsStore.update({ autoArmByDefault: true, autoArmScope: '5h_only' });

    // Weekly limit exhausted -> must NOT auto-arm
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 0.4, resetTime: new Date(RESET_5H).toISOString() },
          { window: 'weekly', remainingFraction: 0, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    await h.scheduler.observeQuotaHit(CONV_A, {
      errorText: 'Weekly quota limit reached.',
      modelName: 'Gemini 4 Neon',
      recordedAtMs: T0,
    });
    assert.equal(h.scheduler.getState().tasks[CONV_A], undefined);

    // 5h limit exhausted while weekly > 0 -> SHOULD auto-arm!
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() },
          { window: 'weekly', remainingFraction: 0.3, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    await h.scheduler.observeQuotaHit(CONV_B, {
      errorText: 'You have reached your 5-hour quota limit.',
      modelName: 'Gemini 4 Neon',
      recordedAtMs: T0 + 1000,
    });
    assert.ok(h.scheduler.getState().tasks[CONV_B]?.armed);

    // At 5h reset, weekly also drops to 0% -> auto-armed task disarms with weekly_limit_skipped
    h.setNow(RESET_5H + 20_000);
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
    assert.equal(h.scheduler.getState().tasks[CONV_B], undefined);
    assert.equal(h.scheduler.getState().history[0].reason, 'weekly_limit_skipped');
  } finally {
    h.cleanup();
  }
});

test('Quiet Hours handles overnight wrap, same-day ranges, and defers resume until window ends', async () => {
  // Construct deterministic local timestamps
  const atLocal = (hour, min) => {
    const d = new Date(2026, 10, 30, hour, min, 0, 0);
    return d.getTime();
  };

  const overnight = { quietHoursEnabled: true, quietHoursStart: '23:00', quietHoursEnd: '08:00' };
  assert.equal(isWithinQuietHours(atLocal(22, 59), overnight), false);
  assert.equal(isWithinQuietHours(atLocal(23, 0), overnight), true);
  assert.equal(isWithinQuietHours(atLocal(3, 15), overnight), true);
  assert.equal(isWithinQuietHours(atLocal(7, 59), overnight), true);
  assert.equal(isWithinQuietHours(atLocal(8, 0), overnight), false);
  assert.ok(getQuietHoursEndMs(atLocal(23, 30), overnight) > atLocal(23, 30));

  const sameDay = { quietHoursEnabled: true, quietHoursStart: '13:00', quietHoursEnd: '15:00' };
  assert.equal(isWithinQuietHours(atLocal(12, 59), sameDay), false);
  assert.equal(isWithinQuietHours(atLocal(14, 0), sameDay), true);
  assert.equal(isWithinQuietHours(atLocal(15, 0), sameDay), false);

  // Degenerate equal start/end must NOT lock permanently
  assert.equal(isWithinQuietHours(atLocal(14, 0), { quietHoursEnabled: true, quietHoursStart: '22:00', quietHoursEnd: '22:00' }), false);

  // Scheduler integration with quiet hours
  const T_ARM = atLocal(22, 0);
  const RESET = atLocal(23, 15);
  const h = makeHarness(T_ARM);
  try {
    h.settingsStore.update(overnight);
    h.setGroups([{ displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET).toISOString() }] }]);
    await h.scheduler.arm(CONV_A, { modelName: 'Gemini 4 Neon' });

    // Quota refreshes at 23:30 (inside quiet hours) -> must hold!
    h.setNow(atLocal(23, 30));
    h.setGroups([{ displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 1, resetTime: new Date(RESET + 5 * 3600_000).toISOString() }] }]);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);
    assert.equal(h.scheduler.getState().tasks[CONV_A].waitReason, 'quiet_hours');

    // Next morning 08:01 -> resumes automatically!
    const nextMorning = new Date(2026, 11, 1, 8, 1, 0, 0).getTime();
    h.setNow(nextMorning);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 1);
  } finally {
    h.cleanup();
  }
});

test('Git / Branch Guard detects real git commits & branch switches and pauses task until unpaused', async () => {
  const repoDir = mkdtempSync(join(tmpdir(), 'qar-git-'));
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET = T0 + 3600_000;
  const h = makeHarness(T0);

  try {
    const git = (...args) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', stdio: 'pipe' });
    git('init', '-b', 'main');
    git('config', 'user.name', 'Test User');
    git('config', 'user.email', 'test@example.com');
    writeFileSync(join(repoDir, 'a.txt'), 'v1\n');
    git('add', 'a.txt');
    git('commit', '-m', 'init');

    const base = await captureGitBaseline([repoDir]);
    assert.equal(base.length, 1);
    assert.equal(base[0].branch, 'main');
    assert.equal((await checkGitBaselineChanged(base)).changed, false);

    // Arm task with workspacePaths pointing to real git repo
    h.setGroups([{ displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET).toISOString() }] }]);
    await h.scheduler.arm(CONV_A, { modelName: 'Gemini 4 Neon', workspacePaths: [repoDir] });

    // User switches branch while task is waiting!
    git('checkout', '-b', 'feat/other');
    const branchCheck = await checkGitBaselineChanged(base);
    assert.equal(branchCheck.changed, true);
    assert.equal(branchCheck.reason, 'branch_changed');
    assert.equal(branchCheck.oldBranch, 'main');
    assert.equal(branchCheck.newBranch, 'feat/other');

    // Quota refreshes -> scheduler MUST pause task with warning instead of sending message!
    h.setNow(RESET + 30_000);
    h.setGroups([{ displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 1, resetTime: new Date(RESET + 5 * 3600_000).toISOString() }] }]);
    await h.scheduler.tick();

    assert.equal(h.sentMessages.length, 0);
    const paused = h.scheduler.getState().tasks[CONV_A];
    assert.equal(paused.status, 'paused');
    assert.equal(paused.waitReason, 'git_changed');
    assert.equal(paused.gitWarning.reason, 'branch_changed');
    assert.equal(h.notifications.length, 1);

    // Subsequent tick must NOT spam duplicate notifications
    await h.scheduler.tick();
    assert.equal(h.notifications.length, 1);

    // New commit detection check too
    const base2 = await captureGitBaseline([repoDir]);
    writeFileSync(join(repoDir, 'b.txt'), 'v2\n');
    git('add', 'b.txt');
    git('commit', '-m', 'second');
    const commitCheck = await checkGitBaselineChanged(base2);
    assert.equal(commitCheck.changed, true);
    assert.equal(commitCheck.reason, 'new_commits');

    // User clicks Continue (unpauseTask) -> accepts new baseline -> next tick resumes!
    await h.scheduler.unpauseTask(CONV_A);
    assert.equal(h.scheduler.getState().tasks[CONV_A].status, 'waiting');
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 1);
  } finally {
    h.cleanup();
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('Burn Rate prediction, early low-quota warning, Wake Lock lifecycle, and prompt templates', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 4 * 3600_000;

  // 1. Burn rate computation: 30% -> 20% over 10 minutes = 1%/min -> 20% left = ~20 min ETA
  const samples = [
    { atMs: T0, remainingFraction: 0.30, remainingPct: 30, resetAtMs: RESET_5H },
    { atMs: T0 + 5 * 60_000, remainingFraction: 0.25, remainingPct: 25, resetAtMs: RESET_5H },
    { atMs: T0 + 10 * 60_000, remainingFraction: 0.20, remainingPct: 20, resetAtMs: RESET_5H },
  ];
  const br = computeBurnRate(samples, T0 + 10 * 60_000, RESET_5H);
  assert.ok(br);
  assert.equal(br.etaMinutes, 20);
  assert.equal(br.pctPerHour, 60);
  assert.equal(br.willExhaustBeforeReset, true);

  // Upward refresh resets burn history
  const afterRefresh = [...samples, { atMs: T0 + 15 * 60_000, remainingFraction: 1.0, remainingPct: 100, resetAtMs: RESET_5H + 5 * 3600_000 }];
  assert.equal(computeBurnRate(afterRefresh, T0 + 15 * 60_000, RESET_5H + 5 * 3600_000), null);

  // Stale (>15m since last drop) returns null
  assert.equal(computeBurnRate(samples, T0 + 28 * 60_000, RESET_5H), null);

  // 2. Tracker records rolling samples via renderer observation
  let trackerClock = T0;
  const tracker = createQuotaTracker({ env: {}, now: () => trackerClock });
  tracker.observeRendererQuota([{ displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.40, resetTime: new Date(RESET_5H).toISOString() }] }]);
  trackerClock = T0 + 10 * 60_000;
  tracker.observeRendererQuota([{ displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.20, resetTime: new Date(RESET_5H).toISOString() }] }]);
  const snap = await tracker.getSnapshot(true);
  assert.equal(snap.groups[0].bucket5h.burnRate.etaMinutes, 10);

  // 3. Low-quota warning fires once per window + Wake Lock activates ONLY for active 5h waiting tasks
  const h = makeHarness(T0);
  try {
    h.settingsStore.update({ lowQuotaWarningEnabled: true, lowQuotaWarningPct: 15, keepAwakeOn5h: true });
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.12, resetTime: new Date(RESET_5H).toISOString() }] },
    ]);

    // Idle tick triggers low-quota warning once (even with 0 armed tasks!)
    await h.scheduler.tick();
    assert.equal(h.notifications.length, 1);
    assert.equal(h.notifications[0].meta.event, 'low_quota');
    assert.equal(h.isWakeActive(), false);

    // Second tick at 10% in same reset window does NOT duplicate alert
    h.setNow(T0 + 35_000);
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.10, resetTime: new Date(RESET_5H).toISOString() }] },
    ]);
    await h.scheduler.tick();
    assert.equal(h.notifications.length, 1);

    // Standby task does NOT acquire wake lock
    await h.scheduler.arm(CONV_A, { modelName: 'Gemini 4 Neon' });
    assert.equal(h.scheduler.getState().tasks[CONV_A].status, 'standby');
    assert.equal(h.isWakeActive(), false);

    // Active 5h waiting task ACQUIRES wake lock!
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }] },
    ]);
    await h.scheduler.arm(CONV_B, { modelName: 'Gemini 4 Neon' });
    assert.equal(h.isWakeActive(), true);

    // Disarming 5h task immediately RELEASES wake lock!
    h.scheduler.disarm(CONV_B, 'user_unchecked');
    assert.equal(h.isWakeActive(), false);
  } finally {
    h.cleanup();
  }

  // 4. Prompt template expansion edge cases
  assert.equal(
    expandResumePrompt('Continue: {lastTask} ({model}, {group}, #{cycle})', {
      lastUserInput: 'Fix auth middleware',
      modelName: 'Gemini 4',
      quotaGroupShort: 'Gemini',
      cyclesCompleted: 1,
    }),
    'Continue: Fix auth middleware (Gemini 4, Gemini, #2)',
  );
  assert.equal(expandResumePrompt('Work on {lastTask}', { title: 'My Chat' }), 'Work on My Chat');
  assert.equal(expandResumePrompt('Work on {lastTask}', {}), 'Work on the current task');
  assert.equal(expandResumePrompt('', {}), 'Continue from where you left off.');

  // 5. Burn rate trims leading flat idle plateau so 20m idle does not dilute an active 5m burn by 5x
  const plateauSamples = [
    { atMs: T0, remainingFraction: 1.0, remainingPct: 100, resetAtMs: RESET_5H },
    { atMs: T0 + 10 * 60_000, remainingFraction: 1.0, remainingPct: 100, resetAtMs: RESET_5H },
    { atMs: T0 + 20 * 60_000, remainingFraction: 1.0, remainingPct: 100, resetAtMs: RESET_5H },
    { atMs: T0 + 21 * 60_000, remainingFraction: 0.90, remainingPct: 90, resetAtMs: RESET_5H },
    { atMs: T0 + 25 * 60_000, remainingFraction: 0.50, remainingPct: 50, resetAtMs: RESET_5H },
  ];
  const brPlateau = computeBurnRate(plateauSamples, T0 + 25 * 60_000, RESET_5H);
  assert.ok(brPlateau);
  assert.equal(brPlateau.etaMinutes, 5);
});

test('regressions: updateTask group switch does not spuriously fire, loop preserves weekly window, and Stop hook context backfills UI-armed tasks', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 3600_000;
  const RESET_WK = T0 + 2 * 86400_000;
  const h = makeHarness(T0);

  try {
    h.settingsStore.update({ keepAwakeOn5h: true, notifyOnResume: true });
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }] },
      { displayName: 'Claude & GPT Models', buckets: [{ window: '5h', remainingFraction: 0.75, resetTime: new Date(RESET_5H).toISOString() }] },
    ]);

    // 1. Arm CONV_A on exhausted Gemini (0%), then switch quotaGroup to healthy Claude (75%) -> must NOT spuriously fire!
    await h.scheduler.arm(CONV_A, { modelName: 'Gemini 4 Neon', resumePrompt: 'Keep custom prompt' });
    assert.equal(h.scheduler.getState().tasks[CONV_A].armedWithExhaustedQuota, true);
    h.scheduler.updateTask(CONV_A, { quotaGroup: 'Claude & GPT Models', priority: 0 });
    const afterSwitch = h.scheduler.getState().tasks[CONV_A];
    assert.equal(afterSwitch.quotaGroup, 'Claude & GPT Models');
    assert.equal(afterSwitch.armedWithExhaustedQuota, false);
    assert.equal(afterSwitch.status, 'standby');
    assert.equal(h.isWakeActive(), false, 'wake lock releases even when priority is also updated');
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);

    // Re-arming without resumePrompt must preserve the existing custom prompt
    await h.scheduler.arm(CONV_A, { loopMode: 'until_done', maxCycles: 3 });
    assert.equal(h.scheduler.getState().tasks[CONV_A].resumePrompt, 'Keep custom prompt');

    // 2. Loop mode (until_done) resuming after a WEEKLY reset must report weekly (not 5h/none) in notification & meta!
    h.setGroups([
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remainingFraction: 0.5, resetTime: new Date(RESET_5H).toISOString() },
          { window: 'weekly', remainingFraction: 0, resetTime: new Date(RESET_WK).toISOString() },
        ],
      },
    ]);
    await h.scheduler.arm(CONV_B, { modelName: 'Gemini 4 Neon', loopMode: 'until_done', maxCycles: 3 });
    h.setNow(RESET_WK + 20_000);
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
    assert.equal(h.scheduler.getState().tasks[CONV_B].status, 'standby');
    const resumeNotif = h.notifications.find(n => n.meta?.event === 'resumed');
    assert.ok(resumeNotif);
    assert.equal(resumeNotif.meta.meta.blockingWindow, 'weekly');
    assert.ok(resumeNotif.body.includes('weekly'));

    // 3. observeQuotaHit arriving AFTER UI arming backfills workspacePaths, gitBaseline, and lastUserInput!
    const repoDir = mkdtempSync(join(tmpdir(), 'qar-backfill-'));
    try {
      const git = (...args) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', stdio: 'pipe' });
      git('init', '-b', 'main');
      git('config', 'user.name', 'Test');
      git('config', 'user.email', 'test@example.com');
      writeFileSync(join(repoDir, 'x.txt'), '1\n');
      git('add', 'x.txt');
      git('commit', '-m', 'init');

      h.setNow(T0);
      h.setGroups([{ displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }] }]);
      await h.scheduler.arm(CONV_C, { modelName: 'Gemini 4 Neon', resumePrompt: 'Do: {lastTask}' });
      assert.deepEqual(h.scheduler.getState().tasks[CONV_C].gitBaseline, []);

      // Stop hook arrives slightly later with workspacePaths & lastUserInput
      await h.scheduler.observeQuotaHit(CONV_C, {
        errorText: 'You have reached your 5-hour quota limit.',
        workspacePaths: [repoDir],
        lastUserInput: 'Refactor billing module',
        source: 'stop_hook',
        recordedAtMs: T0 + 500,
      });
      const enriched = h.scheduler.getState().tasks[CONV_C];
      assert.equal(enriched.lastUserInput, 'Refactor billing module');
      assert.equal(enriched.gitBaseline.length, 1);
      assert.equal(enriched.gitBaseline[0].branch, 'main');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  } finally {
    h.cleanup();
  }
});

test('Stop hook normal turn caches conversation context for UI-armed Git Guard & {lastTask}, and git_guard handles unborn/detached repos', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'qar-ctx-'));
  const repoDir = mkdtempSync(join(tmpdir(), 'qar-git2-'));
  const { execFile } = await import('node:child_process');
  const { pathToFileURL } = await import('node:url');
  const { createConversationReader } = await import('../sidecars/quota_auto_resume/conversation_reader.mjs');

  try {
    const git = (...args) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', stdio: 'pipe' });
    git('init', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.com');

    // Unborn repo (0 commits) via file:/// URI
    const unbornBase = await captureGitBaseline([pathToFileURL(repoDir).href]);
    assert.equal(unbornBase.length, 1);
    assert.equal(unbornBase[0].branch, 'main');
    assert.equal(unbornBase[0].commit, '(initial)');

    // First commit triggers new_commits
    writeFileSync(join(repoDir, 'f.txt'), 'a\n');
    git('add', 'f.txt');
    git('commit', '-m', 'c1');
    const c1Check = await checkGitBaselineChanged(unbornBase);
    assert.equal(c1Check.changed, true);
    assert.equal(c1Check.reason, 'new_commits');

    // Detached HEAD triggers branch_changed
    const b1 = await captureGitBaseline([repoDir]);
    const sha = git('rev-parse', 'HEAD').trim();
    git('checkout', '--detach', sha);
    const detCheck = await checkGitBaselineChanged(b1);
    assert.equal(detCheck.changed, true);
    assert.equal(detCheck.reason, 'branch_changed');
    assert.equal(detCheck.newBranch, '(detached)');

    // Normal non-error Stop hook records conversation_context.json (not hook_events.json)
    const hookPath = join(process.cwd(), 'scripts', 'quota-hook.mjs');
    const child = execFile(process.execPath, [hookPath], {
      env: { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: stateDir },
    });
    child.stdin.end(JSON.stringify({
      conversationId: CONV_A,
      terminationReason: 'NORMAL',
      modelName: 'Gemini 4 Neon',
      lastUserInput: 'Implement caching layer',
      workspacePaths: [repoDir],
    }));
    await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', code => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
    });

    const reader = createConversationReader({ stateDir, conversationDirs: [] });
    assert.equal(reader.readHookEvents().length, 0);
    const ctx = reader.readConversationContext(CONV_A);
    assert.equal(ctx.lastUserInput, 'Implement caching layer');
    assert.deepEqual(ctx.workspacePaths, [repoDir]);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  }
});
