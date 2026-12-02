// Race-free per-conversation hook storage for Stop and PreInvocation lifecycle hooks.
// Stores one atomic JSON file per conversationId under dedicated subdirectories so
// concurrent hook executions across multiple chats never clobber each other via
// shared read-modify-write contention, while preserving backward-compatible fallback
// reads from legacy monolithic JSON files.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJsonSync } from './fs_utils.mjs';

export const MAX_HOOK_EVENTS = 100;
export const MAX_CONVERSATION_CONTEXTS = 100;
export const MAX_CHECKPOINT_ENTRIES = 64;

const SAFE_KEY_RE = /^[0-9a-zA-Z_-]{1,128}$/;
const WIN_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Converts an arbitrary conversation ID or state key into a safe filename stem
 * immune to path traversal, Windows reserved device names, and platform-illegal characters.
 * @param {string} rawId
 * @returns {string}
 */
export function safeStateKey(rawId) {
  const s = String(rawId || '').trim();
  if (!s) return '_empty';
  if (SAFE_KEY_RE.test(s) && !WIN_RESERVED_NAME_RE.test(s)) return s;
  return `h_${createHash('sha256').update(s).digest('hex').slice(0, 32)}`;
}

export function getHookEventsDir(stateDir) {
  return join(stateDir, 'hook_events');
}

export function getConversationContextDir(stateDir) {
  return join(stateDir, 'conversation_context');
}

export function getCheckpointStateDir(stateDir) {
  return join(stateDir, 'checkpoint_state');
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/**
 * Best-effort pruning of oldest `.json` files in a per-key directory once the count
 * exceeds `maxEntries`. Ignores `.tmp` files and transient ENOENT/EBUSY races.
 * @param {string} dirPath
 * @param {number} maxEntries
 */
export function pruneOldJsonFilesSync(dirPath, maxEntries) {
  if (!dirPath || !Number.isFinite(maxEntries) || maxEntries < 1) return;
  let names;
  try {
    names = readdirSync(dirPath).filter(name => typeof name === 'string' && name.endsWith('.json'));
  } catch {
    return;
  }
  if (names.length <= maxEntries) return;

  const entries = [];
  for (const name of names) {
    const full = join(dirPath, name);
    try {
      const st = statSync(full, { throwIfNoEntry: false });
      if (st?.isFile()) {
        entries.push({ full, mtimeMs: st.mtimeMs || 0 });
      }
    } catch {}
  }
  if (entries.length <= maxEntries) return;

  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const stale of entries.slice(maxEntries)) {
    try {
      rmSync(stale.full, { force: true });
    } catch {}
  }
}

/**
 * Atomically writes a Stop hook event to its own per-conversation file.
 * @param {string} stateDir
 * @param {Record<string, any>} event
 * @param {{ maxEntries?: number }} [options]
 * @returns {string}
 */
export function writeHookEvent(stateDir, event, { maxEntries = MAX_HOOK_EVENTS } = {}) {
  const convId = String(event?.conversationId || '').trim();
  if (!convId) throw new Error('Missing conversationId');
  const dir = getHookEventsDir(stateDir);
  const filePath = join(dir, `${safeStateKey(convId)}.json`);
  atomicWriteJsonSync(filePath, event);
  pruneOldJsonFilesSync(dir, maxEntries);
  return filePath;
}

/**
 * Atomically merges and persists conversation context for a single conversationId
 * without touching other conversations' files.
 * @param {string} stateDir
 * @param {{ conversationId: string, modelName?: string, lastUserInput?: string, workspacePaths?: string[] }} entry
 * @param {{ maxEntries?: number, nowMs?: number }} [options]
 * @returns {Record<string, any>}
 */
export function writeConversationContext(
  stateDir,
  entry,
  { maxEntries = MAX_CONVERSATION_CONTEXTS, nowMs = Date.now() } = {},
) {
  const convId = String(entry?.conversationId || '').trim();
  if (!convId) throw new Error('Missing conversationId');
  const dir = getConversationContextDir(stateDir);
  const filePath = join(dir, `${safeStateKey(convId)}.json`);

  let prev = readJsonSafe(filePath);
  if (!prev || typeof prev !== 'object') {
    const legacy = readJsonSafe(join(stateDir, 'conversation_context.json'));
    prev = legacy?.conversations?.[convId] || {};
  }

  const nextWorkspacePaths = Array.isArray(entry.workspacePaths) && entry.workspacePaths.length
    ? entry.workspacePaths
    : (Array.isArray(prev.workspacePaths) ? prev.workspacePaths : []);

  const merged = {
    conversationId: convId,
    modelName: entry.modelName || prev.modelName || '',
    lastUserInput: entry.lastUserInput || prev.lastUserInput || '',
    workspacePaths: nextWorkspacePaths,
    updatedAtMs: nowMs,
  };

  atomicWriteJsonSync(filePath, merged);
  pruneOldJsonFilesSync(dir, maxEntries);
  return merged;
}

/**
 * Reads the persisted PreInvocation Graceful Checkpoint cooldown entry for a key,
 * checking the per-conversation file first and falling back to legacy `checkpoint_state.json`.
 * @param {string} stateDir
 * @param {string} stateKey
 * @returns {Record<string, any> | null}
 */
export function readCheckpointStateEntry(stateDir, stateKey) {
  const key = String(stateKey || '_global').trim() || '_global';
  const perFile = join(getCheckpointStateDir(stateDir), `${safeStateKey(key)}.json`);
  const parsed = readJsonSafe(perFile);
  if (parsed && typeof parsed === 'object') return parsed;

  const legacy = readJsonSafe(join(stateDir, 'checkpoint_state.json'));
  const legacyEntry = legacy?.entries?.[key];
  return legacyEntry && typeof legacyEntry === 'object' ? legacyEntry : null;
}

/**
 * Atomically writes the PreInvocation Graceful Checkpoint cooldown entry for a key
 * to its own per-key file.
 * @param {string} stateDir
 * @param {string} stateKey
 * @param {Record<string, any>} entry
 * @param {{ maxEntries?: number }} [options]
 * @returns {string}
 */
export function writeCheckpointStateEntry(
  stateDir,
  stateKey,
  entry,
  { maxEntries = MAX_CHECKPOINT_ENTRIES } = {},
) {
  const key = String(stateKey || '_global').trim() || '_global';
  const dir = getCheckpointStateDir(stateDir);
  const filePath = join(dir, `${safeStateKey(key)}.json`);
  atomicWriteJsonSync(filePath, { stateKey: key, ...entry });
  pruneOldJsonFilesSync(dir, maxEntries);
  return filePath;
}
