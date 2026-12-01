// Safe atomic JSON writes with short Windows-friendly renameSync retries.

import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const SLEEP_VIEW = new Int32Array(new SharedArrayBuffer(4));

export function sleepSync(ms) {
  const duration = Math.max(0, Math.floor(Number(ms) || 0));
  if (duration <= 0) return;
  try {
    Atomics.wait(SLEEP_VIEW, 0, 0, duration);
  } catch {
    const end = Date.now() + duration;
    while (Date.now() < end) {
      // fallback if Atomics.wait is disallowed
    }
  }
}

export function renameWithRetrySync(
  src,
  dest,
  { maxRetries = 3, baseDelayMs = 20, renameImpl = renameSync, sleepImpl = sleepSync } = {},
) {
  let attempt = 0;
  for (;;) {
    try {
      renameImpl(src, dest);
      return;
    } catch (err) {
      if (!RETRYABLE_RENAME_CODES.has(err?.code) || attempt >= maxRetries) {
        throw err;
      }
      attempt++;
      sleepImpl(baseDelayMs * attempt);
    }
  }
}

/**
 * @param {string} filePath
 * @param {any} data
 * @param {{ mode?: number, maxRetries?: number, baseDelayMs?: number, renameImpl?: (oldPath: string, newPath: string) => void, sleepImpl?: (ms: number) => void }} [options]
 */
export function atomicWriteJsonSync(
  filePath,
  data,
  { mode = undefined, maxRetries = 3, baseDelayMs = 20, renameImpl = renameSync, sleepImpl = sleepSync } = {},
) {
  mkdirSync(dirname(filePath), { recursive: true });
  const suffix = Math.random().toString(36).slice(2, 8);
  const tmp = `${filePath}.${process.pid}.${suffix}.tmp`;
  const payload = JSON.stringify(data, null, 2) + '\n';
  try {
    writeFileSync(tmp, payload, mode ? { encoding: 'utf8', mode } : 'utf8');
    renameWithRetrySync(tmp, filePath, { maxRetries, baseDelayMs, renameImpl, sleepImpl });
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {}
    throw err;
  }
}
