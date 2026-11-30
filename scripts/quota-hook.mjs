#!/usr/bin/env node
// Antigravity Stop lifecycle hook for Quota Auto-Resume.
// Records quota-exhaustion stop events so the sidecar immediately knows which
// conversations paused due to quota limits (works even without CDP).

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { classifyQuotaError } from '../sidecars/quota_auto_resume/quota_errors.mjs';

const MAX_EVENTS = 100;

function stateDir() {
  return process.env.QUOTA_AUTO_RESUME_STATE_DIR || join(homedir(), '.gemini', 'config', 'quota-auto-resume');
}

function readStdin() {
  return new Promise(resolve => {
    const chunks = [];
    process.stdin.on('data', chunk => chunks.push(chunk));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => resolve(''));
  });
}

function recordHookEvent(event) {
  const filePath = join(stateDir(), 'hook_events.json');
  let existing = [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (Array.isArray(parsed?.events)) existing = parsed.events;
  } catch {}

  const filtered = existing.filter(e => e?.conversationId !== event.conversationId);
  filtered.unshift(event);
  const trimmed = filtered.slice(0, MAX_EVENTS);

  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ updatedAtMs: Date.now(), events: trimmed }, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

async function main() {
  const raw = await readStdin();
  let payload = null;
  try {
    payload = raw.trim() ? JSON.parse(raw) : null;
  } catch {
    payload = null;
  }

  if (payload && typeof payload === 'object') {
    const conversationId = String(payload.conversationId || '').trim();
    const terminationReason = String(payload.terminationReason || '').trim();
    const errorText = String(payload.error || '').trim();
    const classified = classifyQuotaError(errorText);

    const isErrorStop = /error/i.test(terminationReason) || classified.isQuotaError;
    if (conversationId && isErrorStop && classified.isQuotaError) {
      try {
        recordHookEvent({
          conversationId,
          terminationReason,
          modelName: String(payload.modelName || '').trim(),
          lastUserInput: String(payload.lastUserInput || '').slice(0, 400),
          workspacePaths: Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [],
          kind: classified.kind,
          diagnostic: classified.diagnostic,
          parsedResetAtMs: classified.resetAtMs,
          retryAfterSec: classified.retryAfterSec,
          windowHint: classified.windowHint,
          recordedAtMs: Date.now(),
        });
      } catch {
        // Never break the agent's Stop hook lifecycle on filesystem errors.
      }
    }
  }

  // Always allow the agent to stop normally; the sidecar resumes after quota refresh.
  process.stdout.write('{}\n');
}

main().catch(() => {
  process.stdout.write('{}\n');
});
