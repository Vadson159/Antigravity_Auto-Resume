#!/usr/bin/env node
// Antigravity Stop lifecycle hook for Quota Auto-Resume.
// Records quota-exhaustion stop events and clean normal-stop completions
// (NO_TOOL_CALL + fullyIdle) so the sidecar can arm/auto-complete tasks even without CDP.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { atomicWriteJsonSync } from '../sidecars/quota_auto_resume/fs_utils.mjs';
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

  atomicWriteJsonSync(filePath, { updatedAtMs: Date.now(), events: trimmed });
}

function recordConversationContext(entry) {
  const filePath = join(stateDir(), 'conversation_context.json');
  let contexts = {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (parsed?.conversations && typeof parsed.conversations === 'object') {
      contexts = parsed.conversations;
    }
  } catch {}

  const prev = contexts[entry.conversationId] || {};
  contexts[entry.conversationId] = {
    conversationId: entry.conversationId,
    modelName: entry.modelName || prev.modelName || '',
    lastUserInput: entry.lastUserInput || prev.lastUserInput || '',
    workspacePaths: entry.workspacePaths.length ? entry.workspacePaths : (prev.workspacePaths || []),
    updatedAtMs: Date.now(),
  };

  // Cap stored contexts to MAX_EVENTS most recently updated conversations.
  const entries = Object.entries(contexts)
    .sort((a, b) => (b[1]?.updatedAtMs || 0) - (a[1]?.updatedAtMs || 0))
    .slice(0, MAX_EVENTS);
  const trimmed = Object.fromEntries(entries);

  atomicWriteJsonSync(filePath, { updatedAtMs: Date.now(), conversations: trimmed });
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
    const rawModelName = String(payload.modelName || '').trim();
    const modelName = /^(?:auto|default)$/i.test(rawModelName) ? '' : rawModelName;
    const lastUserInput = String(payload.lastUserInput || '').trim().slice(0, 400);
    const workspacePaths = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [];
    const fullyIdle = payload.fullyIdle === true;
    const classified = classifyQuotaError(errorText);

    if (conversationId && (workspacePaths.length > 0 || lastUserInput || modelName)) {
      try {
        recordConversationContext({ conversationId, modelName, lastUserInput, workspacePaths });
      } catch {
        // Never break the agent's Stop hook lifecycle on filesystem errors.
      }
    }

    const isErrorStop = /error/i.test(terminationReason) || classified.isQuotaError;
    if (conversationId && isErrorStop && classified.isQuotaError) {
      try {
        recordHookEvent({
          eventType: 'quota_error',
          conversationId,
          terminationReason,
          modelName,
          lastUserInput,
          workspacePaths,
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
    } else if (
      conversationId &&
      !isErrorStop &&
      !errorText &&
      terminationReason.toUpperCase() === 'NO_TOOL_CALL' &&
      fullyIdle
    ) {
      try {
        recordHookEvent({
          eventType: 'normal_stop',
          conversationId,
          terminationReason,
          fullyIdle: true,
          modelName,
          lastUserInput,
          workspacePaths,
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
