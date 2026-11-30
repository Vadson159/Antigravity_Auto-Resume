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
