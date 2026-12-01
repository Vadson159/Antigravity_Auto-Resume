import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { classifyQuotaError } from './quota_errors.mjs';
import { getStateDir } from './settings.mjs';

function readVarint(buf, offset) {
  let val = 0n;
  let shift = 0n;
  let i = offset;
  while (i < buf.length && i - offset < 10) {
    const b = buf[i++];
    if (i - offset === 10 && b > 1) throw new RangeError('Invalid protobuf varint');
    val |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [Number(val), i];
    shift += 7n;
  }
  throw new RangeError('Truncated protobuf varint');
}

export function parsePbMap(buf) {
  const fields = new Map();
  let i = 0;
  while (i < buf.length) {
    try {
      const [tag, nextI] = readVarint(buf, i);
      i = nextI;
      const fn = tag >>> 3;
      const wt = tag & 7;
      if (fn === 0) break;
      if (!fields.has(fn)) fields.set(fn, []);
      if (wt === 0) {
        const [val, nI] = readVarint(buf, i);
        i = nI;
        fields.get(fn).push(val);
      } else if (wt === 2) {
        const [len, nI] = readVarint(buf, i);
        i = nI;
        if (len < 0 || i + len > buf.length) break;
        fields.get(fn).push(buf.subarray(i, i + len));
        i += len;
      } else if (wt === 5) {
        fields.get(fn).push(buf.subarray(i, i + 4));
        i += 4;
      } else if (wt === 1) {
        fields.get(fn).push(buf.subarray(i, i + 8));
        i += 8;
      } else {
        break;
      }
    } catch {
      break;
    }
  }
  return fields;
}

function parseTimestampMs(buf) {
  if (!buf || !Buffer.isBuffer(buf)) return 0;
  const parts = parsePbMap(buf);
  const sec = parts.get(1)?.[0] || 0;
  const nanos = parts.get(2)?.[0] || 0;
  return sec > 0 ? Math.round(sec * 1000 + nanos / 1e6) : 0;
}

const UUID_ONLY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BINARY_CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

function cleanExtractedText(raw) {
  if (typeof raw !== 'string') return '';
  if (BINARY_CTRL_RE.test(raw)) return '';
  const cleaned = raw.replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
  if (!cleaned || UUID_ONLY_RE.test(cleaned)) return '';
  return cleaned.slice(0, 400);
}

/**
 * Extracts user prompt text from a SQLite `steps.step_payload` protobuf blob (step_type = 14).
 * Real Antigravity DB layout: top field 19 (user_input) -> field 2 (full text) or repeated field 3 -> field 1 (text chunks).
 */
export function extractUserInputFromStepPayload(payloadBuf) {
  if (!payloadBuf) return '';
  const buf = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf);
  if (!buf.length) return '';

  const top = parsePbMap(buf);

  const uiBuf = top.get(19)?.[0];
  if (Buffer.isBuffer(uiBuf)) {
    const ui = parsePbMap(uiBuf);
    const directBuf = ui.get(2)?.[0];
    if (Buffer.isBuffer(directBuf)) {
      const text = cleanExtractedText(directBuf.toString('utf8'));
      if (text) return text;
    }
    const items = ui.get(3);
    if (Array.isArray(items) && items.length > 0) {
      const chunks = [];
      for (const itemBuf of items) {
        if (!Buffer.isBuffer(itemBuf)) continue;
        const item = parsePbMap(itemBuf);
        const chunkBuf = item.get(1)?.[0];
        if (Buffer.isBuffer(chunkBuf)) {
          const s = chunkBuf.toString('utf8');
          if (!BINARY_CTRL_RE.test(s)) chunks.push(s);
        }
      }
      const joined = cleanExtractedText(chunks.join(''));
      if (joined) return joined;
    }
  }

  // Fallback for direct user_input submessage payloads (e.g. minimal fixtures)
  for (const fieldNo of [2, 1]) {
    const candidate = top.get(fieldNo)?.[0];
    if (Buffer.isBuffer(candidate)) {
      const text = cleanExtractedText(candidate.toString('utf8'));
      if (text) return text;
    }
  }

  return '';
}

export function resolveConversationDirectories(dataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR) {
  if (dataDir) {
    const root = resolve(dataDir);
    for (let dir = root; dir !== dirname(dir); dir = dirname(dir)) {
      if (basename(dir) === 'sidecar_data') return [join(dirname(dir), 'conversations')];
    }
    return [join(root, 'conversations')];
  }
  return ['antigravity', 'antigravity-ide', 'antigravity-cli'].map(product =>
    join(homedir(), '.gemini', product, 'conversations'));
}

export function inspectConversationDb(dbPath, nowMs = Date.now()) {
  if (!dbPath || !existsSync(dbPath)) return null;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    let latestUserRow = null;
    try {
      latestUserRow = db.prepare(
        'SELECT idx, step_payload, step_format FROM steps WHERE step_type = 14 AND status != 11 ORDER BY idx DESC LIMIT 1',
      ).get();
    } catch {
      latestUserRow = db.prepare(
        'SELECT idx FROM steps WHERE step_type = 14 AND status != 11 ORDER BY idx DESC LIMIT 1',
      ).get();
    }
    const latestUserStepIdx = latestUserRow?.idx ?? -1;
    const lastUserInput = latestUserRow?.step_payload && (!latestUserRow.step_format || latestUserRow.step_format === 0)
      ? extractUserInputFromStepPayload(latestUserRow.step_payload)
      : '';

    const latestStepRow = db.prepare('SELECT idx, step_type, status, metadata FROM steps ORDER BY idx DESC LIMIT 1').get();
    const latestStepIdx = latestStepRow?.idx ?? -1;
    const latestStepMeta = latestStepRow?.metadata ? parsePbMap(Buffer.from(latestStepRow.metadata)) : new Map();
    const latestStepAtMs = parseTimestampMs(latestStepMeta.get(8)?.[0] || latestStepMeta.get(7)?.[0] || latestStepMeta.get(1)?.[0]);

    const latestGenRows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx DESC LIMIT 5').all();
    let modelDisplayName = '';
    let activeQuotaError = null;
    let errorStepIdx = -1;

    for (const row of latestGenRows) {
      const top = parsePbMap(Buffer.from(row.data || []));
      if (!top.has(1)) continue;
      const m1 = parsePbMap(top.get(1)[0]);
      if (!modelDisplayName && Buffer.isBuffer(m1.get(21)?.[0])) {
        modelDisplayName = m1.get(21)[0].toString('utf8').trim();
      }

      // Check only the newest generation row for an active quota error.
      if (row === latestGenRows[0]) {
        const lastRetry = m1.get(17)?.at(-1);
        const retryErrBuf = lastRetry ? parsePbMap(lastRetry).get(3)?.[0] : null;
        const retryErrStr = Buffer.isBuffer(retryErrBuf) ? retryErrBuf.toString('utf8') : '';
        const classified = classifyQuotaError(retryErrStr, nowMs);
        if (classified.isQuotaError) {
          let lastStepIndex = -1;
          if (m1.has(20)) {
            for (const kvBuf of m1.get(20)) {
              const kv = parsePbMap(kvBuf);
              const k = kv.get(1)?.[0]?.toString('utf8');
              if (k === 'last_step_index' && kv.has(2)) {
                const n = Number(kv.get(2)[0].toString('utf8'));
                if (Number.isFinite(n)) lastStepIndex = n;
                break;
              }
            }
          }
          // Ignore stale errors from prior turns before the latest user message.
          const belongsToCurrentTurn = latestUserStepIdx < 0 || lastStepIndex < 0 || lastStepIndex >= latestUserStepIdx;
          if (belongsToCurrentTurn) {
            const stepIndices = [];
            for (const value of top.get(2) || []) {
              if (typeof value === 'number') stepIndices.push(value);
            }
            errorStepIdx = stepIndices.length ? Math.max(...stepIndices) : latestStepIdx;
            // Verify a newer completed generation didn't already succeed after this failed step.
            const resumedStep = db.prepare(
              'SELECT idx FROM steps WHERE idx > ? AND step_type = 15 AND status IN (3, 8) LIMIT 1',
            ).get(errorStepIdx);
            if (!resumedStep) {
              activeQuotaError = classified;
            }
          }
        }
      }
    }

    const latestCompletedGen = db.prepare(
      'SELECT idx, metadata FROM steps WHERE step_type = 15 AND status = 3 ORDER BY idx DESC LIMIT 1',
    ).get();
    const latestCompletedGenStepIdx = latestCompletedGen?.idx ?? -1;
    const latestCompletedGenAtMs = latestCompletedGen?.metadata
      ? parseTimestampMs(parsePbMap(Buffer.from(latestCompletedGen.metadata)).get(8)?.[0])
      : 0;

    return {
      modelDisplayName,
      lastUserInput,
      latestUserStepIdx,
      latestStepIdx,
      latestStepAtMs,
      latestCompletedGenStepIdx,
      latestCompletedGenAtMs,
      hasQuotaError: Boolean(activeQuotaError),
      quotaError: activeQuotaError,
      errorStepIdx,
    };
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch {}
  }
}

export function createConversationReader(options = {}) {
  const dirs = options.conversationDirs || resolveConversationDirectories(options.dataDir);
  const stateDir = options.stateDir || getStateDir(options.env);
  const hookEventsPath = join(stateDir, 'hook_events.json');
  const contextPath = join(stateDir, 'conversation_context.json');
  const cache = new Map(); // dbPath -> { key, value }
  let hookCache = { mtimeMs: -1, size: -1, events: [] };
  let contextCache = { mtimeMs: -1, size: -1, map: {} };

  function findDbPath(conversationId) {
    if (!conversationId || !/^[0-9a-zA-Z_-]+$/.test(conversationId)) return null;
    for (const dir of dirs) {
      const candidate = join(dir, `${conversationId}.db`);
      if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
    }
    return null;
  }

  function inspectLocal(conversationId, nowMs = Date.now()) {
    const dbPath = findDbPath(conversationId);
    if (!dbPath) return null;
    try {
      const s = statSync(dbPath);
      const wal = statSync(dbPath + '-wal', { throwIfNoEntry: false });
      const key = `${s.mtimeMs}:${s.size}:${wal?.mtimeMs || 0}:${wal?.size || 0}`;
      const hit = cache.get(dbPath);
      if (hit && hit.key === key) return hit.value;
      const value = inspectConversationDb(dbPath, nowMs);
      cache.set(dbPath, { key, value });
      if (cache.size > 64) cache.delete(cache.keys().next().value);
      return value;
    } catch {
      return null;
    }
  }

  function readHookEvents() {
    try {
      const st = statSync(hookEventsPath, { throwIfNoEntry: false });
      if (!st?.isFile()) {
        hookCache = { mtimeMs: -1, size: -1, events: [] };
        return [];
      }
      if (st.mtimeMs !== hookCache.mtimeMs || st.size !== hookCache.size) {
        const raw = JSON.parse(readFileSync(hookEventsPath, 'utf8'));
        hookCache = {
          mtimeMs: st.mtimeMs,
          size: st.size,
          events: Array.isArray(raw?.events) ? raw.events : [],
        };
      }
      return hookCache.events;
    } catch {
      return [];
    }
  }

  function readConversationContext(conversationId) {
    if (!conversationId) return null;
    try {
      const st = statSync(contextPath, { throwIfNoEntry: false });
      if (!st?.isFile()) return null;
      if (st.mtimeMs !== contextCache.mtimeMs || st.size !== contextCache.size) {
        const parsed = JSON.parse(readFileSync(contextPath, 'utf8'));
        contextCache = {
          mtimeMs: st.mtimeMs,
          size: st.size,
          map: parsed?.conversations && typeof parsed.conversations === 'object' ? parsed.conversations : {},
        };
      }
      return contextCache.map[conversationId] || null;
    } catch {
      return null;
    }
  }

  return {
    conversationDirs: dirs,
    hookEventsPath,
    findDbPath,
    inspectLocal,
    readHookEvents,
    readConversationContext,
  };
}
