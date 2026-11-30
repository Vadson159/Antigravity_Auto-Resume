import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyQuotaError, parseResetTimeFromText } from '../sidecars/quota_auto_resume/quota_errors.mjs';

const NOW = Date.parse('2026-11-30T15:00:00.000Z');

test('classifies standard quota exhaustion messages', () => {
  const res = classifyQuotaError('You have reached your 5-hour quota limit. Resets in 2h 15m.', NOW);
  assert.equal(res.isQuotaError, true);
  assert.equal(res.kind, 'quota_exhausted');
  assert.equal(res.windowHint, '5h');
  assert.equal(res.resetAtMs, NOW + (2 * 3600 + 15 * 60) * 1000);
});

test('classifies weekly quota messages and extracts multi-day reset time', () => {
  const res = classifyQuotaError('Weekly quota limit reached. Quota resets in 3d 4h.', NOW);
  assert.equal(res.isQuotaError, true);
  assert.equal(res.kind, 'quota_exhausted');
  assert.equal(res.windowHint, 'weekly');
  assert.equal(res.resetAtMs, NOW + (3 * 86400 + 4 * 3600) * 1000);
});

test('classifies 429 rate-limited errors with retry-after seconds', () => {
  const res = classifyQuotaError('HTTP 429 Too Many Requests: retry in 45s', NOW);
  assert.equal(res.isQuotaError, true);
  assert.equal(res.kind, 'rate_limited');
  assert.equal(res.retryAfterSec, 45);
  assert.equal(res.resetAtMs, NOW + 45_000);
});

test('parses ISO-8601 reset timestamps from error messages', () => {
  const iso = '2026-11-30T20:00:00Z';
  const parsed = parseResetTimeFromText(`Model quota exhausted. Available again at ${iso}`, NOW);
  assert.equal(parsed.resetAtMs, Date.parse(iso));
});

test('parses Russian quota limit messages', () => {
  const res = classifyQuotaError('Достигнут лимит квоты. Сброс через 1 ч 30 мин', NOW);
  assert.equal(res.isQuotaError, true);
  assert.equal(res.kind, 'quota_exhausted');
  assert.equal(res.resetAtMs, NOW + 90 * 60 * 1000);
});

test('excludes user cancellation, auth errors, and context overflow', () => {
  assert.equal(classifyQuotaError('Request canceled by user', NOW).isQuotaError, false);
  assert.equal(classifyQuotaError('PERMISSION_DENIED 403 invalid api key', NOW).isQuotaError, false);
  assert.equal(classifyQuotaError('Prompt exceeds maximum context length', NOW).isQuotaError, false);
  assert.equal(classifyQuotaError('', NOW).isQuotaError, false);
});

test('parses compact Go-style durations without spaces (e.g. 2h50m56s and 2h49m0s)', () => {
  const full429 =
    'generating and executing: transport error (ResourceExhausted, HTTP 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h50m56s.: RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h50m56s.';
  const res1 = classifyQuotaError(full429, NOW);
  const expected1Sec = 2 * 3600 + 50 * 60 + 56;
  assert.equal(res1.isQuotaError, true);
  assert.equal(res1.kind, 'quota_exhausted');
  assert.equal(res1.retryAfterSec, expected1Sec);
  assert.equal(res1.resetAtMs, NOW + expected1Sec * 1000);
  assert.equal(res1.windowHint, '5h');

  const zeroSec429 =
    'RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h49m0s.';
  const res2 = classifyQuotaError(zeroSec429, NOW);
  const expected2Sec = 2 * 3600 + 49 * 60;
  assert.equal(res2.isQuotaError, true);
  assert.equal(res2.kind, 'quota_exhausted');
  assert.equal(res2.retryAfterSec, expected2Sec);
  assert.equal(res2.resetAtMs, NOW + expected2Sec * 1000);
  assert.equal(res2.windowHint, '5h');

  // Multi-day compact duration, fractional seconds, localized compact forms, and earlier non-duration cues
  const res3 = parseResetTimeFromText('Quota resets in 1d2h3m4s.', NOW);
  assert.equal(res3.retryAfterSec, 86400 + 2 * 3600 + 3 * 60 + 4);
  assert.equal(res3.windowHint, 'weekly');

  const res4 = parseResetTimeFromText('Please try again later. Resets in 2h48m59.5s.', NOW);
  assert.equal(res4.retryAfterSec, 2 * 3600 + 48 * 60 + 60);
  assert.equal(res4.resetAtMs, NOW + Math.round((2 * 3600 + 48 * 60 + 59.5) * 1000));

  const resRu = parseResetTimeFromText('Сброс через 2ч15м0с.', NOW);
  assert.equal(resRu.retryAfterSec, 2 * 3600 + 15 * 60);

  const resZh = parseResetTimeFromText('配额将在 2小时30分钟 后重置', NOW);
  assert.equal(resZh.retryAfterSec, null); // duration before cue
  const resZhAfter = parseResetTimeFromText('配额重置 2小时30分钟', NOW);
  assert.equal(resZhAfter.retryAfterSec, 2 * 3600 + 30 * 60);

  // Bare Retry-After header seconds
  const resBare = parseResetTimeFromText('HTTP 429 Too Many Requests. Retry-After: 45', NOW);
  assert.equal(resBare.retryAfterSec, 45);
  assert.equal(resBare.resetAtMs, NOW + 45_000);

  // Guard against false positives (milliseconds, zero duration, malformed alphanumeric tokens)
  assert.equal(parseResetTimeFromText('Retry in 500ms.', NOW).resetAtMs, null);
  assert.equal(parseResetTimeFromText('Resets in 0h0m0s.', NOW).resetAtMs, null);
  assert.equal(parseResetTimeFromText('Available in 10d20.', NOW).resetAtMs, null);
  assert.equal(parseResetTimeFromText('Available for gpt4m.', NOW).resetAtMs, null);
});
