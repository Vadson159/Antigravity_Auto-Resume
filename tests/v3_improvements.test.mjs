import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildChatRuntimeBundle } from '../sidecars/quota_auto_resume/chat_injector.mjs';
import { createSidebarHtml } from '../sidecars/quota_auto_resume/sidebar_ui.mjs';
import { createSidecarRuntime } from '../sidecars/quota_auto_resume/server.mjs';
import { createSettingsStore, DEFAULT_SETTINGS, sanitizeSettings, WEBHOOK_EVENT_KEYS } from '../sidecars/quota_auto_resume/settings.mjs';
import { dispatchNotification, isWebhookEventEnabled, sendWebhookNotification } from '../sidecars/quota_auto_resume/notifier.mjs';
import { normalizeQuotaGroups } from '../sidecars/quota_auto_resume/quota_tracker.mjs';
import { createResumeScheduler } from '../sidecars/quota_auto_resume/resume_scheduler.mjs';
import { buildPromptExpanderScript, expandResumePrompt, formatHandoff } from '../sidecars/quota_auto_resume/prompt_expander.mjs';
import { loadSchedulerState, readHandoffCheckpoint, saveHandoffCheckpoint } from '../sidecars/quota_auto_resume/state_store.mjs';
import { buildWidgetSharedScript } from '../sidecars/quota_auto_resume/widget_shared.mjs';
import { PLUGIN_VERSION } from '../sidecars/quota_auto_resume/version.mjs';
import { evaluateGracefulCheckpoint } from '../scripts/pre-invocation-hook.mjs';
import { createMcpHandler, MCP_RESOURCES, MCP_TOOLS, SERVER_INFO } from '../scripts/mcp-server.mjs';
import { runCli } from '../scripts/auto-resume-cli.mjs';

const CONV_1 = '11111111-1111-4111-8111-111111111111';
const CONV_2 = '22222222-2222-4222-8222-222222222222';

// ---------------------------------------------------------------------------
// 1. Inline widget Snooze / Schedule UI & sidecar handleUserAction wiring
// ---------------------------------------------------------------------------
test('v3 Item 1: Inline chat widget exposes Snooze (+15m/+1h) and Schedule (HH:MM/Clear) controls wired to sidecar', async () => {
  const { code } = buildChatRuntimeBundle(1234567890);
  for (const attr of [
    'data-qar="schedule-label"',
    'data-qar="schedule-time"',
    'data-qar="schedule-at"',
    'data-qar="snooze-15m"',
    'data-qar="snooze-1h"',
    'data-qar="clear-schedule"',
  ]) {
    assert.ok(code.includes(attr), `inline widget bundle must include ${attr}`);
  }
  assert.ok(code.includes("type: 'snooze'"));
  assert.ok(code.includes("type: 'schedule'"));
  assert.ok(code.includes("type: 'clear_schedule'"));

  const dir = mkdtempSync(join(tmpdir(), 'qar-v3-inline-'));
  const env = { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: dir };
  try {
    const runtime = createSidecarRuntime({
      env,
      quotaTracker: {
        getSnapshot: async () => ({ groups: [], cloudPaygo: false, fetchedAtMs: Date.now(), source: 'none' }),
        getCached: () => ({ groups: [], cloudPaygo: false, fetchedAtMs: Date.now(), source: 'none' }),
        observeRendererQuota: () => {},
        flushHistory: () => {},
      },
      conversationReader: { inspectLocal: () => null, readHookEvents: () => [], readConversationContext: () => null },
      getConversationMeta: async () => ({ projectId: 'p1', title: 'Inline Chat', runState: 'RUN_STATE_IDLE' }),
      sendMessage: async () => ({ ok: true }),
      desktopNotifyImpl: async () => true,
      wakeLock: { setActive: () => {}, isActive: () => false, getStatus: () => ({ active: false }), dispose: () => {} },
    });

    // Snooze +15m on an unarmed conversation arms it as scheduled
    await runtime.handleUserAction({ type: 'snooze', conversationId: CONV_1, minutes: 15, resumePrompt: 'Widget snooze test' });
    let task = runtime.scheduler.getState().tasks[CONV_1];
    assert.ok(task);
    assert.equal(task.blockingWindow, 'scheduled');
    assert.equal(task.resumePrompt, 'Widget snooze test');
    const firstTarget = task.scheduledAtMs;
    assert.ok(firstTarget > Date.now() + 10 * 60_000);

    // Snooze +1h stacks on top of existing scheduled target
    await runtime.handleUserAction({ type: 'snooze', conversationId: CONV_1, minutes: 60 });
    task = runtime.scheduler.getState().tasks[CONV_1];
    assert.equal(task.snoozedUntilMs, firstTarget + 60 * 60_000);

    // Schedule at explicit HH:MM updates schedule cleanly
    await runtime.handleUserAction({ type: 'schedule', conversationId: CONV_1, scheduleTime: '23:55' });
    task = runtime.scheduler.getState().tasks[CONV_1];
    assert.equal(task.blockingWindow, 'scheduled');
    assert.equal(new Date(task.scheduledAtMs).getHours(), 23);
    assert.equal(new Date(task.scheduledAtMs).getMinutes(), 55);

    // Clear timer removes schedule and falls back to standby
    await runtime.handleUserAction({ type: 'clear_schedule', conversationId: CONV_1 });
    task = runtime.scheduler.getState().tasks[CONV_1];
    assert.equal(task.scheduledAtMs, null);
    assert.equal(task.snoozedUntilMs, null);
    assert.equal(task.status, 'standby');

    // Schedule directly on a previously unarmed conversation
    await runtime.handleUserAction({ type: 'schedule', conversationId: CONV_2, scheduleTime: '23:30' });
    assert.equal(runtime.scheduler.getState().tasks[CONV_2]?.blockingWindow, 'scheduled');

    // Edge cases: empty scheduleTime / unarmed clear_schedule do not throw
    await runtime.handleUserAction({ type: 'schedule', conversationId: CONV_2, scheduleTime: '' });
    await runtime.handleUserAction({ type: 'clear_schedule', conversationId: '33333333-3333-4333-8333-333333333333' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. Upgraded MCP server: annotations, resources, new tools, single version
// ---------------------------------------------------------------------------
test('v3 Item 2: MCP server exposes annotations, resources, new tools (resume_now/get_history/settings/save_checkpoint), and synced version', async () => {
  const manifest = JSON.parse(readFileSync(join(process.cwd(), 'plugin.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'));
  assert.equal(PLUGIN_VERSION, manifest.version);
  assert.equal(pkg.version, manifest.version);
  assert.equal(SERVER_INFO.version, manifest.version);

  // Every MCP tool must carry valid ToolAnnotations
  const readOnlyTools = new Set([
    'get_quota_status',
    'list_queue',
    'open_dashboard',
    'list_conversations',
    'get_history',
    'get_settings',
  ]);
  for (const tool of MCP_TOOLS) {
    assert.ok(tool.annotations && typeof tool.annotations === 'object', `tool ${tool.name} missing annotations`);
    assert.equal(typeof tool.annotations.title, 'string');
    assert.equal(tool.annotations.readOnlyHint, readOnlyTools.has(tool.name), `readOnlyHint mismatch on ${tool.name}`);
    assert.equal(typeof tool.annotations.idempotentHint, 'boolean');
    assert.equal(typeof tool.annotations.destructiveHint, 'boolean');
    assert.equal(tool.annotations.openWorldHint, false);
  }
  assert.deepEqual(
    MCP_RESOURCES.map(r => r.uri),
    ['auto-resume://status', 'auto-resume://queue', 'auto-resume://history', 'ui://quota-auto-resume/dashboard.html'],
  );

  const dir = mkdtempSync(join(tmpdir(), 'qar-v3-mcp-'));
  const env = { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: dir };
  const sent = [];
  const T0 = Date.now();
  const groups = normalizeQuotaGroups([
    { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.65, resetTime: new Date(T0 + 3600_000).toISOString() }] },
  ]);

  const desktopToasts = [];
  const runtime = createSidecarRuntime({
    env,
    quotaTracker: {
      getSnapshot: async () => ({ groups, cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
      getCached: () => ({ groups, cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
      observeRendererQuota: () => {},
      flushHistory: () => {},
    },
    conversationReader: { inspectLocal: () => null, readHookEvents: () => [], readConversationContext: () => null },
    getConversationMeta: async id => ({ projectId: 'p1', title: `Chat ${id.slice(0, 4)}`, runState: 'RUN_STATE_IDLE' }),
    sendMessage: async (id, prompt) => { sent.push({ id, prompt }); return { ok: true }; },
    desktopNotifyImpl: async (title, body) => { desktopToasts.push({ title, body }); return true; },
    wakeLock: { setActive: () => {}, isActive: () => false, getStatus: () => ({ active: false }), dispose: () => {} },
  });

  const control = await runtime.startControlServer();
  const mcp = createMcpHandler({ env });

  try {
    // initialize advertises tools + resources and plugin.json version
    const init = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(init.result.serverInfo.version, manifest.version);
    assert.ok(init.result.capabilities.tools);
    assert.ok(init.result.capabilities.resources);

    // resources/list + resources/templates/list
    const resList = await mcp.handleMessage({ jsonrpc: '2.0', id: 2, method: 'resources/list' });
    assert.equal(resList.result.resources.length, 4);
    const tplList = await mcp.handleMessage({ jsonrpc: '2.0', id: 3, method: 'resources/templates/list' });
    assert.deepEqual(tplList.result.resourceTemplates, []);

    // update_settings + get_settings (partial webhookEvents merge!)
    const emptyUpd = await mcp.handleMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'update_settings', arguments: {} } });
    assert.equal(emptyUpd.result.isError, true);

    const updSettings = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'update_settings', arguments: { queueMode: 'sequential', webhookEvents: { armed: true, low_quota: false } } },
    });
    assert.equal(updSettings.result.isError, false);
    const updatedSettingsObj = JSON.parse(updSettings.result.content[0].text);
    assert.equal(updatedSettingsObj.queueMode, 'sequential');
    assert.equal(updatedSettingsObj.webhookEvents.armed, true);
    assert.equal(updatedSettingsObj.webhookEvents.low_quota, false);
    assert.equal(updatedSettingsObj.webhookEvents.resumed, true);

    const getSettings = await mcp.handleMessage({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'get_settings', arguments: {} } });
    assert.equal(JSON.parse(getSettings.result.content[0].text).queueMode, 'sequential');

    // save_checkpoint -> arm -> resume_now -> verify {handoff} was sent!
    const cpRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'save_checkpoint',
        arguments: {
          conversationId: CONV_1,
          done: 'Extracted queue_policy.mjs',
          nextStep: 'Run integration tests',
          files: ['sidecars/quota_auto_resume/queue_policy.mjs'],
        },
      },
    });
    assert.equal(cpRes.result.isError, false);
    assert.equal(JSON.parse(cpRes.result.content[0].text).checkpoint.nextStep, 'Run integration tests');

    await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'arm_conversation',
        arguments: { conversationId: CONV_1, resumePrompt: 'Continue from checkpoint: {handoff}' },
      },
    });

    // Read auto-resume://queue and auto-resume://status resources
    const qResource = await mcp.handleMessage({ jsonrpc: '2.0', id: 9, method: 'resources/read', params: { uri: 'auto-resume://queue' } });
    const qPayload = JSON.parse(qResource.result.contents[0].text);
    assert.equal(qPayload.armedTasks.length, 1);
    assert.equal(qPayload.armedTasks[0].handoff.nextStep, 'Run integration tests');

    const stResource = await mcp.handleMessage({ jsonrpc: '2.0', id: 10, method: 'resources/read', params: { uri: 'auto-resume://status' } });
    const stPayload = JSON.parse(stResource.result.contents[0].text);
    assert.equal(stPayload.pluginVersion, manifest.version);
    assert.equal(stPayload.quotaGroups.length, 1);

    // resume_now triggers immediate resume with expanded {handoff}
    const nowRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'resume_now', arguments: { conversationId: CONV_1 } },
    });
    assert.equal(nowRes.result.isError, false);
    assert.equal(sent.length, 1);
    assert.equal(
      sent[0].prompt,
      'Continue from checkpoint: Done: Extracted queue_policy.mjs | Next: Run integration tests | Files: sidecars/quota_auto_resume/queue_policy.mjs',
    );
    assert.equal(desktopToasts.length, 1);
    assert.equal(desktopToasts[0].title, 'Auto-Resume');
    assert.equal(desktopToasts[0].body, 'Resumed "Chat 1111" manually.');

    // get_history tool + auto-resume://history resource
    const histRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'get_history', arguments: { status: 'resumed', limit: 5 } },
    });
    const histPayload = JSON.parse(histRes.result.content[0].text);
    assert.equal(histPayload.history.length, 1);
    assert.equal(histPayload.history[0].conversationId, CONV_1);
    assert.equal(histPayload.stats.totalResumed, 1);

    const hResource = await mcp.handleMessage({ jsonrpc: '2.0', id: 13, method: 'resources/read', params: { uri: 'auto-resume://history' } });
    assert.equal(JSON.parse(hResource.result.contents[0].text).history.length, 1);

    // Error handling for invalid/missing resource URIs
    const missingUri = await mcp.handleMessage({ jsonrpc: '2.0', id: 14, method: 'resources/read', params: {} });
    assert.equal(missingUri.error.code, -32602);
    const unknownUri = await mcp.handleMessage({ jsonrpc: '2.0', id: 15, method: 'resources/read', params: { uri: 'auto-resume://nope' } });
    assert.equal(unknownUri.error.code, -32002);
  } finally {
    await control.close();
  }

  // Offline fallbacks for save_checkpoint, get_history, get_settings, update_settings
  const offCp = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 16,
    method: 'tools/call',
    params: { name: 'save_checkpoint', arguments: { conversationId: CONV_2, done: 'Offline step', nextStep: 'Next offline' } },
  });
  assert.equal(offCp.result.isError, false);
  assert.equal(JSON.parse(offCp.result.content[0].text).offline, true);
  assert.equal(readHandoffCheckpoint(dir, CONV_2)?.done, 'Offline step');

  const badCp = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 17,
    method: 'tools/call',
    params: { name: 'save_checkpoint', arguments: { conversationId: 'not-a-uuid', done: 'x' } },
  });
  assert.equal(badCp.result.isError, true);

  const offHist = await mcp.handleMessage({ jsonrpc: '2.0', id: 18, method: 'tools/call', params: { name: 'get_history', arguments: {} } });
  assert.equal(JSON.parse(offHist.result.content[0].text).offline, true);
  assert.equal(JSON.parse(offHist.result.content[0].text).history.length, 1);

  const offSettingsUpd = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 19,
    method: 'tools/call',
    params: { name: 'update_settings', arguments: { resetBufferSec: 42 } },
  });
  assert.equal(JSON.parse(offSettingsUpd.result.content[0].text).resetBufferSec, 42);

  rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 4. Bug fixes: stuck `resuming` crash recovery, wake-from-sleep grace period
// ---------------------------------------------------------------------------
test('v3 Item 4a: loadState recovers tasks stuck in status=resuming after crash/reload so tick() resumes cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qar-v3-recover-'));
  const statePath = join(dir, 'state.json');
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 - 60_000; // already passed

  try {
    // Simulate a crash that left one quota-exhausted task and one standby task persisted as status='resuming'
    writeFileSync(
      statePath,
      JSON.stringify({
        tasks: {
          [CONV_1]: {
            conversationId: CONV_1,
            title: 'Crashed Mid-Resume',
            armed: true,
            status: 'resuming',
            quotaLimitReached: true,
            armedWithExhaustedQuota: true,
            quotaGroup: 'Gemini Models',
            blockingWindow: '5h',
            targetResetAtMs: RESET_5H,
            resumePrompt: 'Recover and continue',
            armedAtMs: T0 - 3600_000,
          },
          [CONV_2]: {
            conversationId: CONV_2,
            title: 'Crashed Standby',
            armed: true,
            status: 'resuming',
            quotaLimitReached: false,
            scheduledAtMs: null,
            resumePrompt: 'Wait',
            armedAtMs: T0 - 1000,
          },
        },
        history: [],
        dismissedErrors: {},
        stats: { totalResumed: 0, totalSavedWaitMs: 0 },
      }),
    );

    const directLoaded = loadSchedulerState(statePath);
    assert.equal(directLoaded.tasks[CONV_1].status, 'waiting');
    assert.equal(directLoaded.tasks[CONV_2].status, 'standby');
    assert.equal(directLoaded._recoveredCount, 2);

    const sent = [];
    const groups = normalizeQuotaGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 1, resetTime: new Date(T0 + 5 * 3600_000).toISOString() }] },
    ]);
    const scheduler = createResumeScheduler({
      quotaTracker: {
        getSnapshot: async () => ({ groups, cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
        getCached: () => ({ groups, cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
      },
      settingsStore: createSettingsStore({ filePath: join(dir, 'settings.json') }),
      conversationReader: { inspectLocal: () => null, readHookEvents: () => [], readConversationContext: () => null },
      sendMessage: async (id, prompt) => { sent.push({ id, prompt }); return { ok: true }; },
      getConversationMeta: async () => ({ projectId: 'p1', title: 'Crashed Mid-Resume', runState: 'RUN_STATE_IDLE' }),
      stateFilePath: statePath,
      now: () => T0,
    });

    // Recovered state is normalized immediately on boot AND persisted to disk
    assert.equal(scheduler.getState().tasks[CONV_1].status, 'waiting');
    const persisted = JSON.parse(readFileSync(statePath, 'utf8'));
    assert.equal(persisted.tasks[CONV_1].status, 'waiting');

    // tick() resumes CONV_1 cleanly instead of skipping it forever!
    await scheduler.tick();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, CONV_1);
    assert.equal(sent[0].prompt, 'Recover and continue');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v3 Item 4b: Wake-from-sleep grace period defers launch after clock jump > 60s and resumes once settled', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qar-v3-wake-'));
  let clock = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = clock + 2 * 3600_000;
  let currentGroups = normalizeQuotaGroups([
    { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }] },
  ]);
  const sent = [];
  let forceRefreshCalls = 0;

  try {
    const scheduler = createResumeScheduler({
      quotaTracker: {
        getSnapshot: async force => {
          if (force) forceRefreshCalls++;
          return { groups: currentGroups, cloudPaygo: false, fetchedAtMs: clock, source: 'ls' };
        },
        getCached: () => ({ groups: currentGroups, cloudPaygo: false, fetchedAtMs: clock, source: 'ls' }),
      },
      settingsStore: createSettingsStore({ filePath: join(dir, 'settings.json') }),
      conversationReader: { inspectLocal: () => null, readHookEvents: () => [], readConversationContext: () => null },
      sendMessage: async (id, prompt) => { sent.push({ id, prompt, atMs: clock }); return { ok: true }; },
      getConversationMeta: async () => ({ projectId: 'p1', title: 'Wake Test', runState: 'RUN_STATE_IDLE' }),
      stateFilePath: join(dir, 'state.json'),
      now: () => clock,
      wakeGraceMs: 15_000,
    });

    await scheduler.arm(CONV_1, { modelName: 'Gemini 4 Neon' });
    await scheduler.tick(); // baseline tick at T0
    assert.equal(sent.length, 0);

    // Small 50s jump (<= 60s) does NOT trigger wake grace
    clock += 50_000;
    await scheduler.tick();
    assert.equal(scheduler.getOverview().wakeGraceUntilMs, null);

    // Simulate OS sleep waking up 2h 05m later (jump > 60_000ms) with quota refreshed to 100%
    clock = RESET_5H + 5 * 60_000;
    currentGroups = normalizeQuotaGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 1, resetTime: new Date(RESET_5H + 5 * 3600_000).toISOString() }] },
    ]);
    await scheduler.tick();

    // Must hold off during 15s grace window and trigger a force quota refresh
    assert.equal(sent.length, 0, 'must NOT fire immediately on first wake tick');
    assert.ok(forceRefreshCalls >= 1, 'wake must force-refresh quota snapshot');
    assert.equal(scheduler.getState().tasks[CONV_1].waitReason, 'wake_grace');
    assert.equal(scheduler.getOverview().wakeGraceUntilMs, clock + 15_000);

    // 10 seconds after wake -> still inside 15s grace period
    clock += 10_000;
    await scheduler.tick();
    assert.equal(sent.length, 0);

    // 16 seconds after wake -> grace window elapsed, task launches cleanly!
    clock += 6_000;
    await scheduler.tick();
    assert.equal(sent.length, 1);
    assert.equal(scheduler.getOverview().wakeGraceUntilMs, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4c & 4d. Webhook retries (backoff + 429 Retry-After + non-retryable 4xx) & Event Filters
// ---------------------------------------------------------------------------
test('v3 Item 4c & 4d: Webhook retries on transient failures, skips 4xx, and filters events cleanly', async () => {
  // 1. Retries transient 503 + network error and succeeds on 3rd attempt
  let calls = 0;
  const sleeps = [];
  const resRetry = await sendWebhookNotification('Auto-Resume', 'Resumed', {
    url: 'https://ntfy.sh/test-retry',
    event: 'resumed',
    maxRetries: 2,
    retryDelayMs: 10,
    sleepImpl: async ms => { sleeps.push(ms); },
    fetchImpl: async () => {
      calls++;
      if (calls === 1) return new Response('unavailable', { status: 503 });
      if (calls === 2) throw new Error('ECONNRESET');
      return new Response('ok', { status: 200 });
    },
  });
  assert.equal(resRetry.ok, true);
  assert.equal(resRetry.attempts, 3);
  assert.deepEqual(sleeps, [10, 20]);

  // 2. HTTP 429 honors Retry-After header
  let rlCalls = 0;
  const rlSleeps = [];
  const res429 = await sendWebhookNotification('Auto-Resume', 'Resumed', {
    url: 'https://example.com/hook',
    maxRetries: 1,
    retryDelayMs: 100,
    sleepImpl: async ms => { rlSleeps.push(ms); },
    fetchImpl: async () => {
      rlCalls++;
      if (rlCalls === 1) return new Response('slow down', { status: 429, headers: { 'Retry-After': '2' } });
      return new Response('ok', { status: 200 });
    },
  });
  assert.equal(res429.ok, true);
  assert.deepEqual(rlSleeps, [2000]);

  // 3. Non-retryable 401 fails immediately without retrying or sleeping
  let badAuthCalls = 0;
  const res401 = await sendWebhookNotification('Auto-Resume', 'Resumed', {
    url: 'https://example.com/hook',
    maxRetries: 3,
    retryDelayMs: 50,
    sleepImpl: async () => { throw new Error('must not sleep on 401'); },
    fetchImpl: async () => {
      badAuthCalls++;
      return new Response('unauthorized', { status: 401 });
    },
  });
  assert.equal(res401.ok, false);
  assert.equal(res401.status, 401);
  assert.equal(res401.attempts, 1);
  assert.equal(badAuthCalls, 1);

  // 4. Settings sanitization & partial webhookEvents merging
  assert.deepEqual(WEBHOOK_EVENT_KEYS, ['resumed', 'completed', 'failed', 'low_quota', 'git_guard_paused', 'armed']);
  const s1 = sanitizeSettings({ webhookEvents: { low_quota: false, armed: true } }, DEFAULT_SETTINGS);
  assert.equal(s1.webhookEvents.low_quota, false);
  assert.equal(s1.webhookEvents.armed, true);
  assert.equal(s1.webhookEvents.resumed, true);
  const s2 = sanitizeSettings({ webhookEvents: { failed: false } }, s1);
  assert.equal(s2.webhookEvents.armed, true, 'partial webhookEvents patch must preserve prior flags');
  assert.equal(s2.webhookEvents.failed, false);

  // 5. dispatchNotification respects webhookEvents filter while always allowing test events
  const deliveredEvents = [];
  const fakeFetch = async (_url, init) => {
    deliveredEvents.push(JSON.parse(init.body).event);
    return new Response('ok', { status: 200 });
  };
  const whSettings = sanitizeSettings({
    notifyOnResume: false,
    notifyOnArm: false,
    webhookEnabled: true,
    webhookType: 'generic',
    webhookUrl: 'https://example.com/hook',
    webhookEvents: { resumed: true, completed: false, failed: true, low_quota: false, git_guard_paused: false, armed: true },
  });

  assert.equal(isWebhookEventEnabled(whSettings, 'resumed'), true);
  assert.equal(isWebhookEventEnabled(whSettings, 'low_quota'), false);
  assert.equal(isWebhookEventEnabled(whSettings, 'armed'), true);
  assert.equal(isWebhookEventEnabled(whSettings, 'test'), true);

  await dispatchNotification('T', 'B', { settings: whSettings, event: 'low_quota', desktopNotifyImpl: async () => false, fetchImpl: fakeFetch });
  await dispatchNotification('T', 'B', { settings: whSettings, event: 'resumed', desktopNotifyImpl: async () => false, fetchImpl: fakeFetch });
  await dispatchNotification('T', 'B', { settings: whSettings, event: 'armed', desktopNotifyImpl: async () => false, fetchImpl: fakeFetch });
  await dispatchNotification('T', 'B', { settings: whSettings, event: 'test', desktopNotifyImpl: async () => false, fetchImpl: fakeFetch });
  assert.deepEqual(deliveredEvents, ['resumed', 'armed', 'test']);
});

// ---------------------------------------------------------------------------
// 5. Graceful Checkpoint -> {handoff} closed loop + PreInvocation hint + CLI
// ---------------------------------------------------------------------------
test('v3 Item 5: PreInvocation hook recommends save_checkpoint and {handoff} expands cleanly across EN/RU/empty cases', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const snapshot = {
    updatedAtMs: T0,
    groups: [
      {
        displayName: 'Gemini Models',
        shortName: 'Gemini',
        modelsInGroup: ['gemini 4 neon'],
        buckets: [{ window: '5h', remainingPct: 3, remainingFraction: 0.03, exhausted: false, resetAtMs: T0 + 3600_000 }],
      },
    ],
  };

  const enHint = evaluateGracefulCheckpoint(
    { conversationId: CONV_1, modelName: 'Gemini 4 Neon' },
    { settings: { ...DEFAULT_SETTINGS, language: 'en' }, snapshot, nowMs: T0 + 1000 },
  );
  assert.equal(enHint.triggered, true);
  assert.ok(enHint.systemMessage.includes('save_checkpoint'));
  assert.ok(enHint.systemMessage.includes('{handoff}'));
  assert.ok(enHint.systemMessage.includes(CONV_1));

  const ruHint = evaluateGracefulCheckpoint(
    { conversationId: CONV_1, modelName: 'Gemini 4 Neon' },
    { settings: { ...DEFAULT_SETTINGS, language: 'ru' }, snapshot, nowMs: T0 + 1000 },
  );
  assert.equal(ruHint.triggered, true);
  assert.ok(ruHint.systemMessage.includes('save_checkpoint'));
  assert.ok(ruHint.systemMessage.includes('{handoff}'));

  // Handoff formatting EN & RU & empty fallback
  const cp = { done: 'Implemented retry logic', nextStep: 'Add unit tests', files: ['notifier.mjs', 'settings.mjs'] };
  assert.equal(formatHandoff(cp, 'en'), 'Done: Implemented retry logic | Next: Add unit tests | Files: notifier.mjs, settings.mjs');
  assert.equal(formatHandoff(cp, 'ru'), 'Сделано: Implemented retry logic | Следующий шаг: Add unit tests | Файлы: notifier.mjs, settings.mjs');
  assert.equal(expandResumePrompt('Continue: {handoff}', { handoff: cp, language: 'en' }), 'Continue: Done: Implemented retry logic | Next: Add unit tests | Files: notifier.mjs, settings.mjs');
  assert.equal(expandResumePrompt('{handoff}', { handoff: null }), 'Continue from where you left off.');

  // Save checkpoint offline BEFORE arming, then CLI checkpoint + scheduler arm + resumeNow picks it up!
  const dir = mkdtempSync(join(tmpdir(), 'qar-v3-cp-'));
  const env = { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: dir };
  try {
    const cliRes = await runCli(
      ['checkpoint', CONV_1, '--done', 'Step A done', '--next', 'Run Step B', '--files', 'a.mjs,b.mjs', '--json'],
      { env },
    );
    assert.equal(cliRes.exitCode, 0);
    assert.equal(JSON.parse(cliRes.output).checkpoint.files.length, 2);

    const saved = saveHandoffCheckpoint(dir, CONV_2, { done: 'Pre-arm work', nextStep: 'Finish tests', files: ['x.mjs'] });
    assert.equal(saved.done, 'Pre-arm work');

    const sent = [];
    const scheduler = createResumeScheduler({
      quotaTracker: {
        getSnapshot: async () => ({ groups: [], cloudPaygo: false, fetchedAtMs: T0, source: 'none' }),
        getCached: () => ({ groups: [], cloudPaygo: false, fetchedAtMs: T0, source: 'none' }),
      },
      settingsStore: createSettingsStore({ filePath: join(dir, 'settings.json') }),
      conversationReader: { inspectLocal: () => null, readHookEvents: () => [], readConversationContext: () => null },
      sendMessage: async (id, prompt) => { sent.push({ id, prompt }); return { ok: true }; },
      stateFilePath: join(dir, 'state.json'),
      now: () => T0,
    });
    await scheduler.arm(CONV_2, { resumePrompt: 'Resume ({handoff})' });
    await scheduler.resumeNow(CONV_2);
    assert.equal(sent[0].prompt, 'Resume (Done: Pre-arm work | Next: Finish tests | Files: x.mjs)');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3 & 6. Live prompt preview in Task Editor UI + Modular split + CI + scripts/check.mjs
// ---------------------------------------------------------------------------
test('v3 Items 3 & 6: Sidebar includes live prompt preview, webhook event checkboxes, modular split, macOS CI, and check.mjs passes', async () => {
  const html = createSidebarHtml();
  for (const needle of [
    'id="edit-prompt-preview-box"',
    'id="edit-prompt-preview"',
    'id="edit-prompt-preview-meta"',
    'data-insert-edit="{handoff}"',
    'data-insert-default="{handoff}"',
    'id="webhook-events-grid"',
    'data-whevent="resumed"',
    'data-whevent="completed"',
    'data-whevent="failed"',
    'data-whevent="low_quota"',
    'data-whevent="git_guard_paused"',
    'data-whevent="armed"',
    'function updateEditPromptPreview',
    'function expandResumePrompt',
    'function formatHandoff',
  ]) {
    assert.ok(html.includes(needle), `sidebar HTML must include ${needle}`);
  }

  // Browser-serialized prompt expander matches Node expander 1:1
  const browserFn = new Function(
    `${buildWidgetSharedScript()}\n${buildPromptExpanderScript()}\nreturn { expandResumePrompt, formatHandoff };`,
  )();
  const ctx = {
    lastUserInput: 'Fix auth bug',
    gitBaseline: [{ branch: 'feat/preview' }],
    armedAtMs: 1_000_000,
    nowMs: 1_000_000 + 45 * 60_000,
    loopMode: 'until_done',
    cyclesCompleted: 1,
    maxCycles: 5,
    handoff: { done: 'Patched parser', nextStep: 'Add edge tests', files: ['parser.mjs'] },
    language: 'en',
  };
  const tpl = 'Continue {lastTask} on {branch} ({pauseDuration}, left {remainingCycles}): {handoff}';
  assert.equal(browserFn.expandResumePrompt(tpl, ctx), expandResumePrompt(tpl, ctx));

  // Verify decomposed files & CI configuration
  const root = process.cwd();
  for (const rel of [
    'sidecars/quota_auto_resume/prompt_expander.mjs',
    'sidecars/quota_auto_resume/queue_policy.mjs',
    'sidecars/quota_auto_resume/state_store.mjs',
    'sidecars/quota_auto_resume/version.mjs',
    'sidecars/quota_auto_resume/cdp/dom_scanner.mjs',
    'sidecars/quota_auto_resume/cdp/widget_assets.mjs',
    'sidecars/quota_auto_resume/ui/sidebar_core.js',
    'sidecars/quota_auto_resume/ui/widget_studio.js',
    'scripts/check.mjs',
    'jsconfig.json',
    'types/env.d.ts',
  ]) {
    assert.ok(existsSync(join(root, rel)), `expected modular/tooling file: ${rel}`);
  }

  const ciYml = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.ok(ciYml.includes('macos-latest'), 'CI matrix must include macos-latest');
  assert.ok(ciYml.includes('npm run check'), 'CI must run npm run check');
  assert.ok(ciYml.includes('npm run typecheck'), 'CI must run npm run typecheck');

  // Execute scripts/check.mjs end-to-end
  const checkOut = await new Promise((resolve, reject) => {
    execFile(process.execPath, [join(root, 'scripts', 'check.mjs')], (err, stdout, stderr) => {
      if (err) reject(new Error(`${err.message}\n${stderr}`));
      else resolve(stdout);
    });
  });
  assert.ok(checkOut.includes('[check] OK:'));
});

test('v3 Edge Cases: armed webhook fires without desktop toast, detectWakeJump option + backward clock jump, live checkpoint updates armed task', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qar-v3-edge-'));
  let clock = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = clock + 3600_000;
  let currentGroups = normalizeQuotaGroups([
    { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }] },
  ]);

  let desktopHits = 0;
  const webhookEventsSent = [];
  const sent = [];

  try {
    const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
    settingsStore.update({
      notifyOnArm: false,
      notifyOnResume: true,
      webhookEnabled: true,
      webhookType: 'generic',
      webhookUrl: 'https://example.com/hook',
      webhookEvents: { armed: true, resumed: false, completed: true, failed: true, low_quota: false, git_guard_paused: true },
    });

    const notify = (title, body, metaOpts = {}) =>
      dispatchNotification(title, body, {
        settings: settingsStore.read(),
        event: metaOpts?.event || 'info',
        meta: metaOpts?.meta || null,
        desktopNotifyImpl: async () => { desktopHits++; return true; },
        fetchImpl: async (_url, init) => {
          webhookEventsSent.push(JSON.parse(init.body).event);
          return new Response('ok', { status: 200 });
        },
        webhookRetryDelayMs: 1,
      });

    const scheduler = createResumeScheduler({
      quotaTracker: {
        getSnapshot: async () => ({ groups: currentGroups, cloudPaygo: false, fetchedAtMs: clock, source: 'ls' }),
        getCached: () => ({ groups: currentGroups, cloudPaygo: false, fetchedAtMs: clock, source: 'ls' }),
      },
      settingsStore,
      conversationReader: { inspectLocal: () => null, readHookEvents: () => [], readConversationContext: () => null },
      sendMessage: async (id, prompt) => { sent.push({ id, prompt }); return { ok: true }; },
      getConversationMeta: async () => ({ projectId: 'p1', title: 'Edge Chat', runState: 'RUN_STATE_IDLE' }),
      notify,
      stateFilePath: join(dir, 'state.json'),
      now: () => clock,
    });

    // Arming with notifyOnArm=false & webhookEvents.armed=true sends webhook ONLY (no desktop toast)
    await scheduler.arm(CONV_1, { modelName: 'Gemini 4 Neon', resumePrompt: 'Resume: {handoff}' });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(desktopHits, 0);
    assert.deepEqual(webhookEventsSent, ['armed']);

    // Saving checkpoint on ALREADY armed task updates task.handoff immediately
    scheduler.saveCheckpoint(CONV_1, {
      done: ['Part 1', 'Part 2'],
      nextStep: 'Finish Part 3',
      files: 'src/a.mjs, src/b.mjs',
    });
    assert.deepEqual(scheduler.getState().tasks[CONV_1].handoff.files, ['src/a.mjs', 'src/b.mjs']);
    assert.equal(scheduler.getState().tasks[CONV_1].handoff.done, 'Part 1; Part 2');

    // Baseline tick with detectWakeJump: true (simulating server.mjs setInterval)
    await scheduler.tick({ detectWakeJump: true });

    // Backward clock jump (e.g. NTP adjustment) must NOT trigger wake grace
    clock -= 120_000;
    await scheduler.tick({ detectWakeJump: true });
    assert.equal(scheduler.getOverview().wakeGraceUntilMs, null);

    // Forward sleep jump > 60s triggers wake grace
    clock = RESET_5H + 30_000;
    currentGroups = normalizeQuotaGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 1, resetTime: new Date(RESET_5H + 5 * 3600_000).toISOString() }] },
    ]);
    await scheduler.tick({ detectWakeJump: true });
    assert.equal(sent.length, 0);
    assert.equal(scheduler.getState().tasks[CONV_1].waitReason, 'wake_grace');

    // After 15s grace settles -> launches with updated {handoff}, desktop toast fires (notifyOnResume=true),
    // and webhook does NOT fire for 'resumed' because webhookEvents.resumed=false!
    clock += 16_000;
    await scheduler.tick({ detectWakeJump: true });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].prompt, 'Resume: Done: Part 1; Part 2 | Next: Finish Part 3 | Files: src/a.mjs, src/b.mjs');
    assert.equal(desktopHits, 1);
    assert.deepEqual(webhookEventsSent, ['armed']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v3 Regression: until_done loop does not replay stale Cycle 1 {handoff} on Cycle 2 unless a newer checkpoint is saved', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qar-v3-handoff-loop-'));
  let clock = Date.parse('2026-11-30T15:00:00Z');
  const sent = [];
  try {
    const scheduler = createResumeScheduler({
      quotaTracker: {
        getSnapshot: async () => ({ groups: [], cloudPaygo: false, fetchedAtMs: clock, source: 'none' }),
        getCached: () => ({ groups: [], cloudPaygo: false, fetchedAtMs: clock, source: 'none' }),
      },
      settingsStore: createSettingsStore({ filePath: join(dir, 'settings.json') }),
      conversationReader: { inspectLocal: () => null, readHookEvents: () => [], readConversationContext: () => null },
      sendMessage: async (id, prompt) => { sent.push({ id, prompt }); return { ok: true }; },
      stateFilePath: join(dir, 'state.json'),
      now: () => clock,
    });

    scheduler.saveCheckpoint(CONV_1, { done: 'Cycle 1 edits', nextStep: 'Run cycle 1 tests', files: ['a.mjs'] });
    await scheduler.arm(CONV_1, {
      loopMode: 'until_done',
      maxCycles: 3,
      resumePrompt: 'Continue. {handoff}',
    });

    // Cycle 1 consumes checkpoint saved before Cycle 1 resume
    clock += 1000;
    await scheduler.resumeNow(CONV_1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].prompt, 'Continue. Done: Cycle 1 edits | Next: Run cycle 1 tests | Files: a.mjs');
    assert.equal(scheduler.getOverview(CONV_1).active.handoff, null, 'consumed Cycle 1 handoff must not leak into Cycle 2 standby');

    // Cycle 2 without a new checkpoint must NOT replay Cycle 1 handoff
    clock += 5000;
    await scheduler.resumeNow(CONV_1);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].prompt, 'Continue.');

    // Saving a fresh checkpoint AFTER Cycle 2 resume IS picked up on Cycle 3
    clock += 2000;
    scheduler.saveCheckpoint(CONV_1, { done: 'Cycle 2 fixes', nextStep: 'Finalize PR', files: ['b.mjs'] });
    assert.equal(scheduler.getOverview(CONV_1).active.handoff?.nextStep, 'Finalize PR');
    clock += 1000;
    await scheduler.resumeNow(CONV_1);
    assert.equal(sent.length, 3);
    assert.equal(sent[2].prompt, 'Continue. Done: Cycle 2 fixes | Next: Finalize PR | Files: b.mjs');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
