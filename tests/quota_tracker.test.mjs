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
