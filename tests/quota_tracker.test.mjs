import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkQuotaReadyForResume,
  evaluateGroupBlocking,
  matchQuotaGroup,
  normalizeQuotaGroups,
} from '../sidecars/quota_auto_resume/quota_tracker.mjs';

const NOW = Date.parse('2026-11-30T15:00:00.000Z');
const IN_2H = new Date(NOW + 2 * 3600_000).toISOString();
const IN_4D = new Date(NOW + 4 * 86400_000).toISOString();

const RAW_GROUPS = [
  {
    displayName: 'Gemini Models',
    description: 'Models within this group: Gemini 4 Neon, Gemini 4 Hydrogen, Gemini 3.8 Flash.',
    buckets: [
      { window: '5h', displayName: '5 Hours', remainingFraction: 0, resetTime: IN_2H },
      { window: 'weekly', displayName: 'Weekly', remainingFraction: 0.45, resetTime: IN_4D },
    ],
  },
  {
    displayName: 'Claude & GPT Models',
    description: 'Models within this group: Claude Opus 4.6, Claude Sonnet 4.6, GPT-5.',
    buckets: [
      { window: '5h', displayName: '5 Hours', remainingFraction: 0.8, resetTime: IN_2H },
      { window: 'weekly', displayName: 'Weekly', remainingFraction: 0, resetTime: IN_4D },
    ],
  },
];

test('matches models to the right quota group', () => {
  const groups = normalizeQuotaGroups(RAW_GROUPS);
  assert.equal(matchQuotaGroup(groups, 'Gemini 4 Neon (XHigh)').shortName, 'Gemini');
  assert.equal(matchQuotaGroup(groups, 'Claude Opus 4.6 (High)').shortName, 'Claude');
});

test('5-hour exhaustion blocks on 5h reset when weekly has remaining quota', () => {
  const groups = normalizeQuotaGroups(RAW_GROUPS);
  const gemini = groups[0];
  const blocking = evaluateGroupBlocking(gemini, NOW);
  assert.equal(blocking.isExhausted, true);
  assert.equal(blocking.blockingWindow, '5h');
  assert.equal(blocking.targetResetAtMs, Date.parse(IN_2H));
});

test('weekly exhaustion overrides 5-hour remaining quota', () => {
  const groups = normalizeQuotaGroups(RAW_GROUPS);
  const claude = groups[1];
  const blocking = evaluateGroupBlocking(claude, NOW);
  assert.equal(blocking.isExhausted, true);
  assert.equal(blocking.blockingWindow, 'weekly');
  assert.equal(blocking.targetResetAtMs, Date.parse(IN_4D));
});

test('when both 5h and weekly are exhausted, waits for the later reset', () => {
  const groups = normalizeQuotaGroups([
    {
      displayName: 'Gemini Models',
      buckets: [
        { window: '5h', remainingFraction: 0, resetTime: IN_2H },
        { window: 'weekly', remainingFraction: 0, resetTime: IN_4D },
      ],
    },
  ]);
  const blocking = evaluateGroupBlocking(groups[0], NOW);
  assert.equal(blocking.blockingWindow, 'both');
  assert.equal(blocking.targetResetAtMs, Date.parse(IN_4D));
});

test('checkQuotaReadyForResume respects buffer and verifies backend flip > 0%', () => {
  const targetMs = Date.parse(IN_2H);
  // Still 0% even past reset + buffer -> NOT ready
  const stillZero = normalizeQuotaGroups([
    {
      displayName: 'Gemini Models',
      buckets: [
        { window: '5h', remainingFraction: 0, resetTime: IN_2H },
        { window: 'weekly', remainingFraction: 0.4, resetTime: IN_4D },
      ],
    },
  ]);
  const r1 = checkQuotaReadyForResume(stillZero, {
    quotaGroup: 'Gemini Models',
    previousBlockingWindow: '5h',
    previousTargetResetAtMs: targetMs,
    bufferMs: 15_000,
    nowMs: targetMs + 20_000,
  });
  assert.equal(r1.ready, false);
  assert.equal(r1.reason, 'awaiting_backend_refresh');

  // Refreshed to 100%, inside 15s buffer -> wait buffer
  const refreshed = normalizeQuotaGroups([
    {
      displayName: 'Gemini Models',
      buckets: [
        { window: '5h', remainingFraction: 1, resetTime: new Date(targetMs + 5 * 3600_000).toISOString() },
        { window: 'weekly', remainingFraction: 0.4, resetTime: IN_4D },
      ],
    },
  ]);
  const r2 = checkQuotaReadyForResume(refreshed, {
    quotaGroup: 'Gemini Models',
    previousBlockingWindow: '5h',
    previousTargetResetAtMs: targetMs,
    bufferMs: 15_000,
    nowMs: targetMs + 5_000,
  });
  assert.equal(r2.ready, false);
  assert.equal(r2.reason, 'waiting_buffer');

  // Refreshed and past buffer -> READY!
  const r3 = checkQuotaReadyForResume(refreshed, {
    quotaGroup: 'Gemini Models',
    previousBlockingWindow: '5h',
    previousTargetResetAtMs: targetMs,
    bufferMs: 15_000,
    nowMs: targetMs + 16_000,
  });
  assert.equal(r3.ready, true);
  assert.equal(r3.reason, 'quota_refreshed');
});

test('checkQuotaReadyForResume never fires when quotaLimitReached is false even after timer reset', () => {
  const targetMs = Date.parse(IN_2H);
  const available = normalizeQuotaGroups([
    {
      displayName: 'Gemini Models',
      buckets: [
        { window: '5h', remainingFraction: 0.75, resetTime: IN_2H },
        { window: 'weekly', remainingFraction: 0.9, resetTime: IN_4D },
      ],
    },
  ]);

  const res = checkQuotaReadyForResume(available, {
    quotaGroup: 'Gemini Models',
    previousBlockingWindow: '5h',
    previousTargetResetAtMs: targetMs,
    quotaLimitReached: false,
    armedWithExhaustedQuota: false,
    bufferMs: 15_000,
    nowMs: targetMs + 60_000,
  });
  assert.equal(res.ready, false);
  assert.equal(res.reason, 'quota_not_exhausted');
  assert.equal(res.targetResetAtMs, null);

  // Without a reset timer and without prior 0% exhaustion, must also not fire blindly.
  const noTimer = checkQuotaReadyForResume(available, {
    quotaGroup: 'Gemini Models',
    previousBlockingWindow: '5h',
    previousTargetResetAtMs: null,
    quotaLimitReached: true,
    armedWithExhaustedQuota: false,
    bufferMs: 15_000,
    nowMs: targetMs + 60_000,
  });
  assert.equal(noTimer.ready, false);
  assert.equal(noTimer.reason, 'no_timer');
});

test('normalizeQuotaGroups preserves decimal model versions and full model lists in description', () => {
  const groups = normalizeQuotaGroups([
    {
      displayName: 'Gemini Models',
      description: 'Models within this group: Gemini 4 Neon, Gemini 4 Hydrogen, Gemini 3.8 Flash. Shared 5h/weekly pool.',
      buckets: [{ window: '5h', remainingFraction: 0.5, resetTime: IN_2H }],
    },
    {
      displayName: 'Claude & GPT Models',
      description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B',
      buckets: [{ window: '5h', remainingFraction: 0.7, resetTime: IN_2H }],
    },
    {
      displayName: 'Versioned Models',
      description: 'Models within this group: Model 1.2.3, Model 4.5.\nResets periodically.',
      buckets: [{ window: '5h', remainingFraction: 0.9, resetTime: IN_2H }],
    },
  ]);

  assert.deepEqual(groups[0].modelsInGroup, ['gemini 4 neon', 'gemini 4 hydrogen', 'gemini 3.8 flash']);
  assert.deepEqual(groups[1].modelsInGroup, ['claude opus 5.5', 'claude sonnet 5.5', 'gpt-oss 120b']);
  assert.deepEqual(groups[2].modelsInGroup, ['model 1.2.3', 'model 4.5']);

  assert.equal(matchQuotaGroup(groups, 'GPT-OSS 120B').displayName, 'Claude & GPT Models');
  assert.equal(matchQuotaGroup(groups, 'Claude Sonnet 5.5 (High)').displayName, 'Claude & GPT Models');
  assert.equal(matchQuotaGroup(groups, 'Gemini 3.8 Flash').displayName, 'Gemini Models');

  // Period after word followed by digit without space must still terminate sentence
  const tightPeriod = normalizeQuotaGroups([
    {
      displayName: 'Gemini Models',
      description: 'Models within this group: Gemini 3.8 Flash.5-hour window applies.',
      buckets: [{ window: '5h', remainingFraction: 0.5, resetTime: IN_2H }],
    },
  ]);
  assert.deepEqual(tightPeriod[0].modelsInGroup, ['gemini 3.8 flash']);

  // Hyphenated Stop-hook model slugs match space-separated decimal modelsInGroup entries
  const customGroups = normalizeQuotaGroups([
    { displayName: 'Group A', description: 'Models within this group: DeepSeek V3.1, Kimi K2.5', buckets: [{ window: '5h', remainingFraction: 1 }] },
    { displayName: 'Group B', description: 'Models within this group: Qwen 3.5 Coder, Llama 4.2', buckets: [{ window: '5h', remainingFraction: 1 }] },
  ]);
  assert.equal(matchQuotaGroup(customGroups, 'qwen-3.5-coder').displayName, 'Group B');
  assert.equal(matchQuotaGroup(customGroups, 'deepseek-v3.1').displayName, 'Group A');
});

test('checkQuotaReadyForResume does not fire quota_refreshed_early when armedWithExhaustedQuota is false', () => {
  const individualResetMs = NOW + (2 * 3600 + 50 * 60 + 56) * 1000;
  const longerBucketResetMs = NOW + 4 * 3600_000 + 50 * 60_000; // > 30m past individualResetMs
  const healthyGroup = normalizeQuotaGroups([
    {
      displayName: 'Gemini Models',
      buckets: [
        { window: '5h', remainingFraction: 0.6, resetTime: new Date(longerBucketResetMs).toISOString() },
        { window: 'weekly', remainingFraction: 0.9, resetTime: IN_4D },
      ],
    },
  ]);

  // First tick right after arming from 429/individual quota error -> must wait for timer, NOT quota_refreshed_early!
  const earlyTick = checkQuotaReadyForResume(healthyGroup, {
    quotaGroup: 'Gemini Models',
    previousBlockingWindow: '5h',
    previousTargetResetAtMs: individualResetMs,
    quotaLimitReached: true,
    armedWithExhaustedQuota: false,
    bufferMs: 15_000,
    nowMs: NOW + 5_000,
  });
  assert.equal(earlyTick.ready, false);
  assert.equal(earlyTick.reason, 'waiting_timer');

  // Even for rate_limit window with a short 45s retry timer while 5h bucket is hours away
  const rateLimitTick = checkQuotaReadyForResume(healthyGroup, {
    quotaGroup: 'Gemini Models',
    previousBlockingWindow: 'rate_limit',
    previousTargetResetAtMs: NOW + 45_000,
    quotaLimitReached: true,
    armedWithExhaustedQuota: false,
    bufferMs: 15_000,
    nowMs: NOW + 5_000,
  });
  assert.equal(rateLimitTick.ready, false);
  assert.equal(rateLimitTick.reason, 'waiting_timer');

  // At individualResetMs + 5s (still inside 15s buffer) -> waiting_buffer
  const inBuffer = checkQuotaReadyForResume(healthyGroup, {
    quotaGroup: 'Gemini Models',
    previousBlockingWindow: '5h',
    previousTargetResetAtMs: individualResetMs,
    quotaLimitReached: true,
    armedWithExhaustedQuota: false,
    bufferMs: 15_000,
    nowMs: individualResetMs + 5_000,
  });
  assert.equal(inBuffer.ready, false);
  assert.equal(inBuffer.reason, 'waiting_buffer');

  // Past individualResetMs + bufferMs -> READY!
  const afterBuffer = checkQuotaReadyForResume(healthyGroup, {
    quotaGroup: 'Gemini Models',
    previousBlockingWindow: '5h',
    previousTargetResetAtMs: individualResetMs,
    quotaLimitReached: true,
    armedWithExhaustedQuota: false,
    bufferMs: 15_000,
    nowMs: individualResetMs + 15_000,
  });
  assert.equal(afterBuffer.ready, true);
  assert.equal(afterBuffer.reason, 'quota_refreshed');

  // Contrast: when armedWithExhaustedQuota IS true (bucket was 0%) and bucket rolls forward early -> quota_refreshed_early
  const exhaustedRefreshedEarly = checkQuotaReadyForResume(healthyGroup, {
    quotaGroup: 'Gemini Models',
    previousBlockingWindow: '5h',
    previousTargetResetAtMs: individualResetMs,
    quotaLimitReached: true,
    armedWithExhaustedQuota: true,
    bufferMs: 15_000,
    nowMs: individualResetMs - 60_000,
  });
  assert.equal(exhaustedRefreshedEarly.ready, true);
  assert.equal(exhaustedRefreshedEarly.reason, 'quota_refreshed_early');
});

test('checkQuotaReadyForResume guards bucket baseline rollover, missing weekly bucket, and both-window Sunday-night edge cases', () => {
  const target2h = NOW + 2 * 3600_000;
  const bucket4h = NOW + 4 * 3600_000;

  // Even when armedWithExhaustedQuota=true, if bucket resetAtMs did NOT roll forward from arm time
  // and remainingFraction is still tiny (2% < 5%), must NOT fire quota_refreshed_early.
  const barelyAboveZero = normalizeQuotaGroups([
    {
      displayName: 'Gemini Models',
      buckets: [
        { window: '5h', remainingFraction: 0.02, resetTime: new Date(bucket4h).toISOString() },
        { window: 'weekly', remainingFraction: 0.8, resetTime: IN_4D },
      ],
    },
  ]);
  const noRoll = checkQuotaReadyForResume(barelyAboveZero, {
    quotaGroup: 'Gemini Models',
    previousBlockingWindow: '5h',
    previousTargetResetAtMs: target2h,
    armedBucketResetAtMs: bucket4h,
    quotaLimitReached: true,
    armedWithExhaustedQuota: true,
    bufferMs: 15_000,
    nowMs: NOW + 10_000,
  });
  assert.equal(noRoll.ready, false);
  assert.equal(noRoll.reason, 'waiting_timer');

  // If that same bucket genuinely rolls forward > 30m past its arm-time resetAtMs -> quota_refreshed_early
  const rolledForward = normalizeQuotaGroups([
    {
      displayName: 'Gemini Models',
      buckets: [
        { window: '5h', remainingFraction: 0.02, resetTime: new Date(bucket4h + 5 * 3600_000).toISOString() },
        { window: 'weekly', remainingFraction: 0.8, resetTime: IN_4D },
      ],
    },
  ]);
  const didRoll = checkQuotaReadyForResume(rolledForward, {
    quotaGroup: 'Gemini Models',
    previousBlockingWindow: '5h',
    previousTargetResetAtMs: target2h,
    armedBucketResetAtMs: bucket4h,
    quotaLimitReached: true,
    armedWithExhaustedQuota: true,
    bufferMs: 15_000,
    nowMs: NOW + 10_000,
  });
  assert.equal(didRoll.ready, true);
  assert.equal(didRoll.reason, 'quota_refreshed_early');

  // Sunday night (previousBlockingWindow='both'): weekly resets in 1h, 5h resets in 4h (target=4h).
  // When weekly resets to 100% at +1h05m while 5h is still only 2% (unrolled), must keep waiting.
  const sundayPartial = normalizeQuotaGroups([
    {
      displayName: 'Gemini Models',
      buckets: [
        { window: '5h', remainingFraction: 0.02, resetTime: new Date(bucket4h).toISOString() },
        { window: 'weekly', remainingFraction: 1, resetTime: new Date(NOW + 7 * 86400_000 + 3600_000).toISOString() },
      ],
    },
  ]);
  const sundayWait = checkQuotaReadyForResume(sundayPartial, {
    quotaGroup: 'Gemini Models',
    previousBlockingWindow: 'both',
    previousTargetResetAtMs: bucket4h,
    armedBucket5hResetAtMs: bucket4h,
    armedBucketWeeklyResetAtMs: NOW + 3600_000,
    quotaLimitReached: true,
    armedWithExhaustedQuota: true,
    bufferMs: 15_000,
    nowMs: NOW + 3600_000 + 300_000,
  });
  assert.equal(sundayWait.ready, false);
  assert.equal(sundayWait.reason, 'waiting_timer');

  // Once BOTH 5h and weekly refresh early -> quota_refreshed_early
  const sundayBothRefreshed = normalizeQuotaGroups([
    {
      displayName: 'Gemini Models',
      buckets: [
        { window: '5h', remainingFraction: 1, resetTime: new Date(bucket4h + 5 * 3600_000).toISOString() },
        { window: 'weekly', remainingFraction: 1, resetTime: new Date(NOW + 7 * 86400_000 + 3600_000).toISOString() },
      ],
    },
  ]);
  const sundayReady = checkQuotaReadyForResume(sundayBothRefreshed, {
    quotaGroup: 'Gemini Models',
    previousBlockingWindow: 'both',
    previousTargetResetAtMs: bucket4h,
    armedBucket5hResetAtMs: bucket4h,
    armedBucketWeeklyResetAtMs: NOW + 3600_000,
    quotaLimitReached: true,
    armedWithExhaustedQuota: true,
    bufferMs: 15_000,
    nowMs: bucket4h - 120_000,
  });
  assert.equal(sundayReady.ready, true);
  assert.equal(sundayReady.reason, 'quota_refreshed_early');

  // Partial snapshot missing bucketWeekly must NEVER fall back to bucket5h for weekly or both windows
  const missingWeekly = normalizeQuotaGroups([
    {
      displayName: 'Gemini Models',
      buckets: [{ window: '5h', remainingFraction: 1, resetTime: new Date(NOW + 5 * 3600_000).toISOString() }],
    },
  ]);
  for (const win of ['weekly', 'both']) {
    const res = checkQuotaReadyForResume(missingWeekly, {
      quotaGroup: 'Gemini Models',
      previousBlockingWindow: win,
      previousTargetResetAtMs: Date.parse(IN_4D),
      quotaLimitReached: true,
      armedWithExhaustedQuota: true,
      bufferMs: 15_000,
      nowMs: NOW + 3600_000,
    });
    assert.equal(res.ready, false);
    assert.equal(res.reason, 'waiting_timer');
  }
});
