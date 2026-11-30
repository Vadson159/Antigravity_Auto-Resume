// Classifies quota/rate-limit errors and parses any reset timing hints from error messages.

const QUOTA_EXHAUSTED_RE = new RegExp(
  [
    'quota\\s*(?:exceeded|reached|limit|exhausted|depleted)',
    'reached\\s+(?:your|the)\\s+(?:[\\w-]+\\s+){0,3}(?:quota|usage\\s+limit|limit)',
    'out\\s+of\\s+quota',
    'exhausted\\s+(?:your\\s+)?(?:capacity|quota|limit)',
    'resource_exhausted.*(?:quota|capacity|billing|limit|window|reset)',
    '(?:free\\s+tier|daily|weekly|5[-\\s]?hour|five[-\\s]?hour|baseline|model)\\s+(?:quota|limit|rate\\s+limit)',
    'usage\\s+limit\\s+(?:reached|exceeded|hit)',
    'limit\\s+reached.*(?:reset|refresh|upgrade|credits|hours?|days?)',
    'лимит\\s+квот|квота\\s+исчерпан|превышен\\s+лимит\\s+квот',
    '配额已用尽|额度已用尽|配额不足|额度耗尽|达到.*(?:配额|额度)',
  ].join('|'),
  'i',
);

const RATE_LIMIT_RE = /rate\s*limit|too\s+many\s+requests|\b429\b|RateLimitError|RESOURCE_EXHAUSTED/i;

const WEEKLY_HINT_RE = /\bweekly\b|7[- ]?day|недельн|每周/i;
const FIVE_HOUR_HINT_RE = /\b5[- ]?h(?:ou)?r?s?\b|\bfive[- ]?hours?\b|5[- ]?час|5小时/i;

const DURATION_UNIT_PAT =
  'days?|d|д(?:н[а-яё]*|ен[а-яё]*)?|天|hours?|hrs?|h|час[а-яё]*|ч|小时|minutes?|mins?|m|мин[а-яё]*|м|分钟|seconds?|secs?|s|сек[а-яё]*|с|秒';
const DURATION_COMPOUND_SRC =
  `(?:\\d+(?:\\.\\d+)?[ \\t]*(?:${DURATION_UNIT_PAT}))+(?![A-Za-zА-Яа-яЁё0-9_])`;
const DURATION_SEP_SRC =
  `(?:[ \\t]*,[ \\t]*(?:(?:and|и)[ \\t]+)?|[ \\t]+(?:(?:and|и)[ \\t]+)?)`;
const LEADING_DURATION_RE = new RegExp(
  `^(${DURATION_COMPOUND_SRC}(?:${DURATION_SEP_SRC}${DURATION_COMPOUND_SRC})*)(?![A-Za-zА-Яа-яЁё0-9_])`,
  'i',
);
const DURATION_PART_RE = new RegExp(`(\\d+(?:\\.\\d+)?)[ \\t]*(${DURATION_UNIT_PAT})`, 'gi');
const RELATIVE_CUE_HEAD_RE =
  /(?<![A-Za-zА-Яа-яЁё0-9_])(?:resets?|refresh(?:es)?|try[ \t]+again|retry-after|retry|available|wait|сброс\S*|обнов\S*|повтор\S*|через|重置|恢复)(?:[ \t]+(?:again|for|in|after|about|approx\.?|approximately|around|через|примерно|около)|[ \t]*[:=~]){0,4}[ \t]*/gi;
const BARE_SEC_RE = /^(\d+(?:\.\d+)?)(?=$|[ \t]*(?:$|[\r\n.,;:!?)\]}({\[/—–-]))/;

function clampFutureMs(ms, nowMs) {
  if (!Number.isFinite(ms) || ms <= nowMs) return null;
  // Reject implausible dates (> 30 days ahead) from accidental text matches.
  if (ms - nowMs > 30 * 24 * 60 * 60 * 1000) return null;
  return Math.round(ms);
}

/**
 * Attempts to extract a reset timestamp (epoch ms) from an error string or banner text.
 * Supports:
 * - ISO-8601 timestamps (e.g. "2026-11-30T21:00:00Z")
 * - Relative durations (e.g. "resets in 4h 32m", "try again in 2d 3h", "retry in 45s", "через 2 ч 15 мин")
 * - Explicit wall-clock times (e.g. "resets at 19:30", "after 9:00 PM")
 */
export function parseResetTimeFromText(text, nowMs = Date.now()) {
  const raw = String(text || '');
  if (!raw.trim()) return { resetAtMs: null, retryAfterSec: null, windowHint: null };

  const hasWeeklyHint = WEEKLY_HINT_RE.test(raw);
  const hasFiveHourHint = FIVE_HOUR_HINT_RE.test(raw);
  const windowHint = hasWeeklyHint
    ? 'weekly'
    : hasFiveHourHint
      ? '5h'
      : null;

  // 1. ISO-8601 timestamp
  const isoMatch = raw.match(/\b(20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))\b/);
  if (isoMatch) {
    const parsed = Date.parse(isoMatch[1]);
    const valid = clampFutureMs(parsed, nowMs);
    if (valid) return { resetAtMs: valid, retryAfterSec: Math.ceil((valid - nowMs) / 1000), windowHint };
  }

  // 2. Relative duration immediately following a reset/retry cue
  //    Supports spaced ("2h 15m"), comma/conjunction ("1 day, 2 hours, and 30 minutes"),
  //    and compact Go durations ("2h50m56s", "2h49m0s") without bleeding into later text.
  for (const cueMatch of raw.matchAll(RELATIVE_CUE_HEAD_RE)) {
    const tailStart = cueMatch.index + cueMatch[0].length;
    const tail = raw.slice(tailStart, tailStart + 96);
    const durMatch = tail.match(LEADING_DURATION_RE);
    if (durMatch) {
      let totalSec = 0;
      let matchedAny = false;
      let lastRank = 5;
      for (const m of durMatch[1].matchAll(DURATION_PART_RE)) {
        const value = Number(m[1]);
        if (!Number.isFinite(value) || value < 0) continue;
        const unit = m[2].toLowerCase();
        let rank = 0;
        let mult = 0;
        if (/^(?:days?|d|д|天)/.test(unit)) {
          rank = 4;
          mult = 86400;
        } else if (/^(?:hours?|hrs?|h|час|ч|小时)/.test(unit)) {
          rank = 3;
          mult = 3600;
        } else if (/^(?:minutes?|mins?|m|мин|м|分钟)/.test(unit)) {
          rank = 2;
          mult = 60;
        } else if (/^(?:seconds?|secs?|s|сек|с|秒)/.test(unit)) {
          rank = 1;
          mult = 1;
        }
        // Stop before a repeated or larger unit (e.g. "2h 50m, 5h limit" must not add 5h).
        if (rank >= lastRank) break;
        lastRank = rank;
        totalSec += value * mult;
        matchedAny = true;
      }
      if (matchedAny && totalSec > 0) {
        const resetAtMs = clampFutureMs(nowMs + totalSec * 1000, nowMs);
        if (resetAtMs) {
          // A parsed duration strictly > 6h overrides accidental "5h" matches inside e.g. "2d 5h".
          const effectiveWindowHint = hasWeeklyHint
            ? 'weekly'
            : totalSec > 6 * 3600
              ? 'weekly'
              : hasFiveHourHint || totalSec > 1800
                ? '5h'
                : null;
          return {
            resetAtMs,
            retryAfterSec: Math.ceil(totalSec),
            windowHint: effectiveWindowHint,
          };
        }
      }
    }

    // Bare "retry-after: 45" (require end-of-clause / punctuation after number so "500 ms" or "5 more minutes" are rejected)
    const bareSec = tail.match(BARE_SEC_RE);
    if (bareSec && /retry-after|retry[ \t]+in|wait/i.test(cueMatch[0])) {
      const sec = Number(bareSec[1]);
      if (Number.isFinite(sec) && sec > 0 && sec < 86400 * 14) {
        return {
          resetAtMs: Math.round(nowMs + sec * 1000),
          retryAfterSec: Math.ceil(sec),
          windowHint,
        };
      }
    }
  }

  // 3. Local wall-clock time like "resets at 21:30" or "at 9:15 PM"
  const clockMatch = raw.match(
    /(?:resets?|refresh(?:es)?|available|try\s+again|at|в)\s+(?:at\s+)?(\d{1,2}):(\d{2})(?:\s*(am|pm))?\b/i,
  );
  if (clockMatch) {
    let hour = Number(clockMatch[1]);
    const minute = Number(clockMatch[2]);
    const meridiem = clockMatch[3]?.toLowerCase();
    if (meridiem === 'pm' && hour >= 1 && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      const candidate = new Date(nowMs);
      candidate.setSeconds(0, 0);
      candidate.setHours(hour, minute, 0, 0);
      if (candidate.getTime() <= nowMs + 30_000) {
        candidate.setDate(candidate.getDate() + 1);
      }
      const resetAtMs = clampFutureMs(candidate.getTime(), nowMs);
      if (resetAtMs) {
        return {
          resetAtMs,
          retryAfterSec: Math.ceil((resetAtMs - nowMs) / 1000),
          windowHint,
        };
      }
    }
  }

  return { resetAtMs: null, retryAfterSec: null, windowHint };
}

/**
 * Classifies an error text into quota-related categories.
 * Returns { isQuotaError, kind, diagnostic, resetAtMs, retryAfterSec, windowHint }.
 */
export function classifyQuotaError(value = '', nowMs = Date.now()) {
  const text = String(value || '').trim();
  const diagnostic = text
    .replace(/https?:\/\/[^\s"'<>]+/g, '<API>')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 400);

  if (!text) {
    return {
      isQuotaError: false,
      kind: 'none',
      diagnostic: '',
      resetAtMs: null,
      retryAfterSec: null,
      windowHint: null,
    };
  }

  // Explicitly exclude user cancellations and non-quota failures.
  if (/\bcontext cancel(?:ed|led)\b|user cancel(?:led|ed)|cancel(?:led|ed) by user|AbortError/i.test(text)) {
    return { isQuotaError: false, kind: 'canceled', diagnostic, resetAtMs: null, retryAfterSec: null, windowHint: null };
  }
  if (/UNAUTHENTICATED|PERMISSION_DENIED|\b401\b|\b403\b|invalid api key|credentials expired/i.test(text)) {
    return { isQuotaError: false, kind: 'auth_error', diagnostic, resetAtMs: null, retryAfterSec: null, windowHint: null };
  }
  if (/context\s*(?:window|length|tokens?|limit).{0,35}(?:exceed|too long)|maximum context length/i.test(text)) {
    return { isQuotaError: false, kind: 'context_overflow', diagnostic, resetAtMs: null, retryAfterSec: null, windowHint: null };
  }

  const parsed = parseResetTimeFromText(text, nowMs);

  if (QUOTA_EXHAUSTED_RE.test(text)) {
    return {
      isQuotaError: true,
      kind: 'quota_exhausted',
      diagnostic,
      ...parsed,
    };
  }

  if (RATE_LIMIT_RE.test(text)) {
    return {
      isQuotaError: true,
      kind: 'rate_limited',
      diagnostic,
      ...parsed,
    };
  }

  return {
    isQuotaError: false,
    kind: 'other',
    diagnostic,
    resetAtMs: null,
    retryAfterSec: null,
    windowHint: null,
  };
}
