import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { atomicWriteJsonSync, renameWithRetrySync } from '../sidecars/quota_auto_resume/fs_utils.mjs';
import { createSettingsStore, DEFAULT_SETTINGS, sanitizeCustomPromptPresets, sanitizeSettings } from '../sidecars/quota_auto_resume/settings.mjs';
import { buildSparklineSeries, computeBucketAnalytics, createQuotaTracker, normalizeQuotaGroups } from '../sidecars/quota_auto_resume/quota_tracker.mjs';
import { createConversationReader, extractUserInputFromStepPayload, inspectConversationDb } from '../sidecars/quota_auto_resume/conversation_reader.mjs';
import { createResumeScheduler, expandResumePrompt, resolveScheduledAtMs } from '../sidecars/quota_auto_resume/resume_scheduler.mjs';
import { checkLinuxAcPower, createWakeLock, parseAcPowerOutput } from '../sidecars/quota_auto_resume/wake_lock.mjs';
import { buildWebhookRequest } from '../sidecars/quota_auto_resume/notifier.mjs';
import { createSidecarRuntime } from '../sidecars/quota_auto_resume/server.mjs';
import { createSidebarHtml } from '../sidecars/quota_auto_resume/sidebar_ui.mjs';
import { startSelfReloadWatcher } from '../sidecars/quota_auto_resume/watchdog.mjs';
import { evaluateGracefulCheckpoint } from '../scripts/pre-invocation-hook.mjs';
import { createMcpHandler } from '../scripts/mcp-server.mjs';
import { runCli } from '../scripts/auto-resume-cli.mjs';

const CONV_1 = '11111111-1111-4111-8111-111111111111';
const CONV_2 = '22222222-2222-4222-8222-222222222222';

// Helper to encode protobuf wire fields for realistic SQLite step_payload fixtures.
function pbVarint(n) {
  const bytes = [];
  let v = BigInt(n);
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function pbBytes(fieldNo, bufOrStr) {
  const data = Buffer.isBuffer(bufOrStr) ? bufOrStr : Buffer.from(String(bufOrStr), 'utf8');
  return Buffer.concat([pbVarint((fieldNo << 3) | 2), pbVarint(data.length), data]);
}

function makeSchedulerHarness(initialNowMs) {
  const dir = mkdtempSync(join(tmpdir(), 'qar-v2-'));
  let clock = initialNowMs;
  let currentGroups = [];
  let hookEvents = [];
  const localByConv = new Map();
  const sentMessages = [];
  const notifications = [];
  const wakeCalls = [];
  let wakeActive = false;

  const settingsStore = createSettingsStore({ filePath: join(dir, 'settings.json') });
  const quotaTracker = {
    getSnapshot: async () => ({ groups: currentGroups, cloudPaygo: false, fetchedAtMs: clock, source: 'ls' }),
    getCached: () => ({ groups: currentGroups, cloudPaygo: false, fetchedAtMs: clock, source: 'ls' }),
  };
  const conversationReader = {
    inspectLocal: id => localByConv.get(id) || null,
    readHookEvents: () => hookEvents,
    readConversationContext: () => null,
  };
  const wakeLock = {
    setActive: (v, opts) => {
      wakeActive = Boolean(v);
      wakeCalls.push({ active: Boolean(v), acOnly: Boolean(opts?.acOnly) });
    },
    isActive: () => wakeActive,
    getStatus: () => ({ active: wakeActive, acOnly: false, onAc: true, releasedForBattery: false }),
  };

  const scheduler = createResumeScheduler({
    quotaTracker,
    settingsStore,
    conversationReader,
    sendMessage: async (id, prompt, opts) => {
      sentMessages.push({ id, prompt, opts, atMs: clock });
      return { ok: true };
    },
    getConversationMeta: async id => ({ projectId: 'p1', title: `Task ${id.slice(0, 4)}`, runState: 'RUN_STATE_IDLE' }),
    notify: (title, body, meta) => notifications.push({ title, body, meta }),
    wakeLock,
    stateFilePath: join(dir, 'state.json'),
    now: () => clock,
  });

  return {
    dir,
    settingsStore,
    scheduler,
    sentMessages,
    notifications,
    wakeCalls,
    setNow: ms => { clock = ms; },
    setGroups: raw => { currentGroups = normalizeQuotaGroups(raw); },
    setHookEvents: evs => { hookEvents = evs; },
    setLocalSnap: (id, snap) => { localByConv.set(id, snap); },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

// ---------------------------------------------------------------------------
// 1. Auto-complete until_done loop on clean NO_TOOL_CALL + fullyIdle Stop hook
// ---------------------------------------------------------------------------
test('Item 1: Stop hook records normal_stop (NO_TOOL_CALL + fullyIdle) and scheduler auto-completes until_done loop with notification', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'qar-stop-ok-'));
  const hookPath = join(process.cwd(), 'scripts', 'quota-hook.mjs');

  try {
    const runHook = payload =>
      new Promise((resolve, reject) => {
        const child = execFile(process.execPath, [hookPath], {
          env: { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: stateDir },
        });
        let out = '';
        child.stdout.on('data', d => { out += d; });
        child.stdin.end(JSON.stringify(payload));
        child.on('error', reject);
        child.on('close', code => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}`))));
      });

    // fullyIdle: false must NOT record normal_stop
    await runHook({ conversationId: CONV_1, terminationReason: 'NO_TOOL_CALL', fullyIdle: false });
    const reader = createConversationReader({ stateDir, conversationDirs: [] });
    assert.equal(reader.readHookEvents().length, 0);

    // NO_TOOL_CALL + fullyIdle: true MUST record normal_stop
    const stdout = await runHook({
      conversationId: CONV_1,
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
      modelName: 'Gemini 4 Neon',
    });
    assert.deepEqual(JSON.parse(stdout.trim()), {});
    const events = reader.readHookEvents();
    assert.equal(events.length, 1);
    assert.equal(events[0].eventType, 'normal_stop');
    assert.equal(events[0].fullyIdle, true);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }

  // Scheduler integration: until_done completes after cycle 1 on clean stop
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_1 = T0 + 3600_000;
  const h = makeSchedulerHarness(T0);

  try {
    h.settingsStore.update({ language: 'ru', notifyOnResume: true });
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_1).toISOString() }] },
    ]);

    await h.scheduler.arm(CONV_1, {
      modelName: 'Gemini 4 Neon',
      title: 'Миграция БД',
      loopMode: 'until_done',
      maxCycles: 4,
    });

    // Pre-resume normal_stop must NOT close an active waiting task
    assert.equal(
      h.scheduler.observeNormalStop(CONV_1, { terminationReason: 'NO_TOOL_CALL', fullyIdle: true, recordedAtMs: T0 + 5000 }),
      false,
    );

    // Cycle 1 resumes -> task re-enters standby with cyclesCompleted = 1
    h.setNow(RESET_1 + 20_000);
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 1, resetTime: new Date(RESET_1 + 5 * 3600_000).toISOString() }] },
    ]);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 1);
    assert.equal(h.scheduler.getState().tasks[CONV_1].status, 'standby');
    assert.equal(h.scheduler.getState().tasks[CONV_1].cyclesCompleted, 1);

    // Stale normal_stop from BEFORE resume must be ignored
    assert.equal(
      h.scheduler.observeNormalStop(CONV_1, { terminationReason: 'NO_TOOL_CALL', fullyIdle: true, recordedAtMs: RESET_1 }),
      false,
    );
    assert.ok(h.scheduler.getState().tasks[CONV_1]);

    // Fresh normal_stop ingested via hook_events.json closes the loop cleanly!
    h.setNow(RESET_1 + 120_000);
    h.setHookEvents([
      {
        eventType: 'normal_stop',
        conversationId: CONV_1,
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: true,
        recordedAtMs: RESET_1 + 115_000,
      },
    ]);
    await h.scheduler.tick();

    assert.equal(h.scheduler.getState().tasks[CONV_1], undefined);
    const latestHist = h.scheduler.getState().history[0];
    assert.equal(latestHist.status, 'completed');
    assert.equal(latestHist.reason, 'loop_completed');
    assert.equal(latestHist.cycle, 1);

    const doneNotif = h.notifications.find(n => n.meta?.event === 'completed');
    assert.ok(doneNotif);
    assert.equal(doneNotif.title, 'Задача готова');
    assert.ok(doneNotif.body.includes('Миграция БД'));
    assert.ok(doneNotif.body.includes('1 цикл'));

    // Webhook formatting supports 'completed' event cleanly
    const dcReq = buildWebhookRequest('discord', 'Task Completed', 'Done', {
      url: 'https://discord.com/api/webhooks/1/2',
      event: 'completed',
    });
    assert.equal(JSON.parse(dcReq.body).embeds[0].color, 0x10b981);
    const ntfyReq = buildWebhookRequest('ntfy', 'Task Completed', 'Done', {
      url: 'https://ntfy.sh/test',
      event: 'completed',
    });
    assert.ok(ntfyReq.headers.Tags.includes('tada'));
  } finally {
    h.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 2. Graceful Checkpoint via PreInvocation hook
// ---------------------------------------------------------------------------
test('Item 2: PreInvocation hook injects Graceful Checkpoint systemMessage near 0% quota or low Burn Rate ETA', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET = T0 + 2 * 3600_000;
  const snapshot = {
    updatedAtMs: T0,
    groups: [
      {
        displayName: 'Gemini Models',
        shortName: 'Gemini',
        description: 'Models within this group: Gemini 4 Neon',
        modelsInGroup: ['gemini 4 neon'],
        buckets: [
          {
            window: '5h',
            remainingPct: 4,
            remainingFraction: 0.04,
            exhausted: false,
            resetAtMs: RESET,
            burnRate: { etaMinutes: 2, willExhaustBeforeReset: true },
          },
        ],
      },
      {
        displayName: 'Claude & GPT Models',
        shortName: 'Claude',
        description: 'Models within this group: Claude Opus 4.6',
        modelsInGroup: ['claude opus 4.6'],
        buckets: [
          {
            window: '5h',
            remainingPct: 80,
            remainingFraction: 0.8,
            exhausted: false,
            resetAtMs: RESET,
            burnRate: null,
          },
        ],
      },
    ],
  };

  // Matches Gemini (4% <= 5%) -> triggers systemMessage
  const hit = evaluateGracefulCheckpoint(
    { conversationId: CONV_1, modelName: 'Gemini 4 Neon' },
    { settings: DEFAULT_SETTINGS, snapshot, nowMs: T0 + 1000 },
  );
  assert.equal(hit.triggered, true);
  assert.ok(hit.systemMessage.includes('Graceful Checkpoint'));
  assert.ok(hit.systemMessage.includes('4%'));

  // Cooldown suppresses duplicate reminder in same tier
  const suppressed = evaluateGracefulCheckpoint(
    { conversationId: CONV_1, modelName: 'Gemini 4 Neon' },
    {
      settings: DEFAULT_SETTINGS,
      snapshot,
      checkpointState: { [hit.stateKey]: hit.nextStateEntry },
      nowMs: T0 + 30_000,
      cooldownMs: 120_000,
    },
  );
  assert.equal(suppressed.triggered, false);

  // Escalating from 'low' (4%) down to 'critical' (2%) bypasses cooldown!
  const criticalSnap = {
    updatedAtMs: T0 + 30_000,
    groups: [
      {
        ...snapshot.groups[0],
        buckets: [{ ...snapshot.groups[0].buckets[0], remainingPct: 2, remainingFraction: 0.02 }],
      },
    ],
  };
  const escalated = evaluateGracefulCheckpoint(
    { conversationId: CONV_1, modelName: 'Gemini 4 Neon' },
    {
      settings: DEFAULT_SETTINGS,
      snapshot: criticalSnap,
      checkpointState: { [hit.stateKey]: hit.nextStateEntry },
      nowMs: T0 + 35_000,
      cooldownMs: 120_000,
    },
  );
  assert.equal(escalated.triggered, true);
  assert.equal(escalated.nextStateEntry.tier, 'critical');

  // Matches healthy Claude (80%) -> does NOT trigger
  const healthy = evaluateGracefulCheckpoint(
    { conversationId: CONV_1, modelName: 'Claude Opus 4.6' },
    { settings: DEFAULT_SETTINGS, snapshot, nowMs: T0 + 1000 },
  );
  assert.equal(healthy.triggered, false);

  // Triggers via Burn Rate ETA (<= 3m) even when remainingPct > 5% (e.g. 12%)
  const etaSnapshot = {
    updatedAtMs: T0,
    groups: [
      {
        displayName: 'Gemini Models',
        shortName: 'Gemini',
        modelsInGroup: ['gemini 4 neon'],
        description: '',
        buckets: [
          {
            window: '5h',
            remainingPct: 12,
            remainingFraction: 0.12,
            exhausted: false,
            resetAtMs: RESET,
            burnRate: { etaMinutes: 2, willExhaustBeforeReset: true },
          },
        ],
      },
    ],
  };
  const etaHit = evaluateGracefulCheckpoint(
    { conversationId: CONV_1, modelName: 'Gemini 4 Neon' },
    { settings: { ...DEFAULT_SETTINGS, language: 'ru' }, snapshot: etaSnapshot, nowMs: T0 + 1000 },
  );
  assert.equal(etaHit.triggered, true);
  assert.ok(etaHit.systemMessage.includes('handoff'));

  // Placeholder modelName "auto" falls back to saved context.modelName instead of shadowing it
  const autoFallbackHealthy = evaluateGracefulCheckpoint(
    { conversationId: CONV_1, modelName: 'auto' },
    { settings: DEFAULT_SETTINGS, snapshot, context: { modelName: 'Claude Opus 4.6' }, nowMs: T0 + 1000 },
  );
  assert.equal(autoFallbackHealthy.triggered, false);
  const autoFallbackLow = evaluateGracefulCheckpoint(
    { conversationId: CONV_1, modelName: 'auto' },
    { settings: DEFAULT_SETTINGS, snapshot, context: { modelName: 'Gemini 4 Neon' }, nowMs: T0 + 1000 },
  );
  assert.equal(autoFallbackLow.triggered, true);

  // Disabled setting suppresses completely
  const disabled = evaluateGracefulCheckpoint(
    { conversationId: CONV_1, modelName: 'Gemini 4 Neon' },
    { settings: { ...DEFAULT_SETTINGS, gracefulCheckpointEnabled: false }, snapshot, nowMs: T0 + 1000 },
  );
  assert.equal(disabled.triggered, false);

  // Real spawned PreInvocation hook process end-to-end (official Antigravity injectSteps contract)
  const stateDir = mkdtempSync(join(tmpdir(), 'qar-preinv-'));
  try {
    writeFileSync(join(stateDir, 'quota_snapshot.json'), JSON.stringify({ ...snapshot, updatedAtMs: Date.now() }));
    const preHookPath = join(process.cwd(), 'scripts', 'pre-invocation-hook.mjs');
    const out = await new Promise((resolve, reject) => {
      const child = execFile(process.execPath, [preHookPath], {
        env: { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: stateDir },
      });
      let buf = '';
      child.stdout.on('data', d => { buf += d; });
      child.stdin.end(JSON.stringify({ conversationId: CONV_1, modelName: 'Gemini 4 Neon' }));
      child.on('error', reject);
      child.on('close', code => (code === 0 ? resolve(buf) : reject(new Error(`exit ${code}`))));
    });
    const parsed = JSON.parse(out.trim());
    assert.ok(Array.isArray(parsed.injectSteps) && parsed.injectSteps.length === 1);
    const injectedMsg = parsed.injectSteps[0]?.systemMessage?.systemMessage;
    assert.equal(typeof injectedMsg, 'string');
    assert.ok(injectedMsg.includes('Graceful Checkpoint'));
    assert.ok(existsSync(join(stateDir, 'checkpoint_state', `${CONV_1}.json`)));
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. Zero-dependency stdio MCP server (mcp_config.json + scripts/mcp-server.mjs)
// ---------------------------------------------------------------------------
test('Item 3: Built-in stdio MCP server exposes all 5 tools and controls live sidecar end-to-end', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qar-mcp-'));
  const env = { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: dir };
  const T0 = Date.now();
  const RESET_5H = T0 + 2 * 3600_000;
  const groups = normalizeQuotaGroups([
    { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.4, resetTime: new Date(RESET_5H).toISOString() }] },
  ]);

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
    sendMessage: async () => ({ ok: true }),
    desktopNotifyImpl: async () => true,
    wakeLock: { setActive: () => {}, isActive: () => false, getStatus: () => ({ active: false }), dispose: () => {} },
  });

  const control = await runtime.startControlServer();
  const mcpPath = join(process.cwd(), 'scripts', 'mcp-server.mjs');
  const child = spawn(process.execPath, [mcpPath], { env, stdio: ['pipe', 'pipe', 'pipe'] });

  const responses = [];
  let lineBuf = '';
  const waiters = new Map();
  child.stdout.on('data', chunk => {
    lineBuf += chunk.toString('utf8');
    let nl;
    while ((nl = lineBuf.indexOf('\n')) >= 0) {
      const line = lineBuf.slice(0, nl).trim();
      lineBuf = lineBuf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      responses.push(msg);
      const w = waiters.get(msg.id);
      if (w) {
        waiters.delete(msg.id);
        w(msg);
      }
    }
  });

  const sendRpc = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP timeout for ${method}`)), 4000);
      waiters.set(id, msg => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  try {
    const init = await sendRpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } });
    assert.equal(init.result.serverInfo.name, 'quota-auto-resume');
    assert.ok(init.result.capabilities.tools);

    // Notification must not produce a response
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

    const listTools = await sendRpc(2, 'tools/list');
    const names = listTools.result.tools.map(t => t.name).sort();
    assert.deepEqual(names, [
      'arm_all_limited',
      'arm_conversation',
      'bulk_queue_action',
      'disarm_conversation',
      'get_history',
      'get_quota_status',
      'get_settings',
      'list_conversations',
      'list_queue',
      'open_dashboard',
      'resume_now',
      'save_checkpoint',
      'update_settings',
      'update_task',
    ]);

    // Arm conversation with delayed schedule via MCP
    const armRes = await sendRpc(3, 'tools/call', {
      name: 'arm_conversation',
      arguments: { conversationId: CONV_1, resumePrompt: 'Finish MCP tests', delayMinutes: 20 },
    });
    assert.equal(armRes.result.isError, false);
    const armData = JSON.parse(armRes.result.content[0].text);
    assert.equal(armData.ok, true);
    assert.equal(armData.task.blockingWindow, 'scheduled');

    // List queue
    const qRes = await sendRpc(4, 'tools/call', { name: 'list_queue', arguments: {} });
    const qData = JSON.parse(qRes.result.content[0].text);
    assert.equal(qData.armedTasks.length, 1);
    assert.equal(qData.armedTasks[0].conversationId, CONV_1);

    // Update task + snooze
    const updRes = await sendRpc(5, 'tools/call', {
      name: 'update_task',
      arguments: { conversationId: CONV_1, resumePrompt: 'Updated via MCP', snoozeMinutes: 15 },
    });
    const updData = JSON.parse(updRes.result.content[0].text);
    assert.equal(updData.ok, true);
    assert.equal(updData.task.resumePrompt, 'Updated via MCP');
    assert.ok(updData.task.snoozedUntilMs > Date.now());

    // Get quota status
    const stRes = await sendRpc(6, 'tools/call', {
      name: 'get_quota_status',
      arguments: { conversationId: CONV_1 },
    });
    const stData = JSON.parse(stRes.result.content[0].text);
    assert.equal(stData.quotaGroups.length, 1);
    assert.equal(stData.active.isArmed, true);

    // Disarm conversation
    const disRes = await sendRpc(7, 'tools/call', {
      name: 'disarm_conversation',
      arguments: { conversationId: CONV_1 },
    });
    assert.equal(JSON.parse(disRes.result.content[0].text).ok, true);

    // Unknown method returns JSON-RPC -32601
    const badMethod = await sendRpc(8, 'nonexistent/method');
    assert.equal(badMethod.error.code, -32601);
  } finally {
    child.stdin.end();
    child.kill();
    await control.close();
  }

  // Offline fallback for get_quota_status when sidecar is stopped
  const offlineHandler = createMcpHandler({ env });
  const offResp = await offlineHandler.handleMessage({
    jsonrpc: '2.0',
    id: 99,
    method: 'tools/call',
    params: { name: 'get_quota_status', arguments: {} },
  });
  assert.equal(offResp.result.isError, false);
  assert.equal(JSON.parse(offResp.result.content[0].text).offline, true);

  // Content-Length framing with multi-byte UTF-8 Cyrillic payload
  const clChild = spawn(process.execPath, [mcpPath], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    const clReqBody = JSON.stringify({
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: { name: 'arm_conversation', arguments: { conversationId: CONV_1, resumePrompt: 'Допиши тесты' } },
    });
    const clFrame = `Content-Length: ${Buffer.byteLength(clReqBody, 'utf8')}\r\n\r\n${clReqBody}`;
    const clResp = await new Promise((resolve, reject) => {
      let buf = Buffer.alloc(0);
      const timer = setTimeout(() => reject(new Error('Content-Length MCP timeout')), 4000);
      clChild.stdout.on('data', chunk => {
        buf = Buffer.concat([buf, chunk]);
        const sep = buf.indexOf('\r\n\r\n');
        if (sep >= 0) {
          const m = /Content-Length:\s*(\d+)/i.exec(buf.subarray(0, sep).toString('ascii'));
          if (m && buf.length >= sep + 4 + Number(m[1])) {
            clearTimeout(timer);
            resolve(JSON.parse(buf.subarray(sep + 4, sep + 4 + Number(m[1])).toString('utf8')));
          }
        }
      });
      clChild.stdin.write(clFrame);
    });
    assert.equal(clResp.id, 42);
    assert.equal(clResp.result.isError, true, 'write tool returns structured MCP isError when sidecar is offline');
  } finally {
    clChild.stdin.end();
    clChild.kill();
  }

  rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 4. Scheduled launch (HH:MM / +N min), Snooze (+15m / +1h), Bulk actions
// ---------------------------------------------------------------------------
test('Item 4: Scheduled launch, Snooze stacking, and bulk pause-all / unpause-all / clear-queue work reliably', async () => {
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_5H = T0 + 3600_000;

  assert.equal(resolveScheduledAtMs({ delayMinutes: 30 }, T0), T0 + 30 * 60_000);
  const hhmmTarget = resolveScheduledAtMs({ scheduleTime: '23:45' }, new Date(2026, 10, 30, 15, 0, 0).getTime());
  assert.ok(hhmmTarget > new Date(2026, 10, 30, 15, 0, 0).getTime());

  const h = makeSchedulerHarness(T0);
  try {
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.75, resetTime: new Date(RESET_5H).toISOString() }] },
    ]);

    // 1. Standalone scheduled launch in 20 minutes (quota is NOT exhausted)
    const sched = await h.scheduler.arm(CONV_1, {
      modelName: 'Gemini 4 Neon',
      resumePrompt: 'Run nightly checks',
      delayMinutes: 20,
    });
    assert.equal(sched.status, 'waiting');
    assert.equal(sched.blockingWindow, 'scheduled');
    assert.equal(sched.scheduledAtMs, T0 + 20 * 60_000);

    // 10 min later -> still waiting
    h.setNow(T0 + 10 * 60_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);

    // Snooze +15m -> pushed to T0 + 35m!
    h.scheduler.snoozeTask(CONV_1, 15);
    assert.equal(h.scheduler.getState().tasks[CONV_1].snoozedUntilMs, T0 + 35 * 60_000);

    // At T0 + 25m -> still snoozed!
    h.setNow(T0 + 25 * 60_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 0);

    // At T0 + 36m -> fires scheduled launch!
    h.setNow(T0 + 36 * 60_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 1);
    assert.equal(h.sentMessages[0].prompt, 'Run nightly checks');
    assert.equal(h.scheduler.getState().history[0].reason, 'scheduled_time');

    // 1b. Scheduled task hitting 0% quota at fire time transitions to quota-wait instead of failing
    h.setNow(T0);
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.5, resetTime: new Date(RESET_5H).toISOString() }] },
    ]);
    await h.scheduler.arm(CONV_2, { modelName: 'Gemini 4 Neon', delayMinutes: 10 });
    h.setNow(T0 + 11 * 60_000);
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }] },
    ]);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 1, 'must not fire scheduled launch into 0% quota');
    assert.equal(h.scheduler.getState().tasks[CONV_2].quotaLimitReached, true);
    assert.equal(h.scheduler.getState().tasks[CONV_2].blockingWindow, '5h');
    h.scheduler.disarm(CONV_2, 'user_unchecked');

    // 1c. Quota-waiting task snoozed past reset waits for snooze floor even after quota refreshes
    h.setNow(T0);
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }] },
    ]);
    await h.scheduler.arm(CONV_1, { modelName: 'Gemini 4 Neon' });
    h.scheduler.snoozeTask(CONV_1, 15);
    assert.equal(h.scheduler.getState().tasks[CONV_1].snoozedUntilMs, RESET_5H + 15 * 60_000);
    h.setNow(RESET_5H + 5 * 60_000);
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 1, resetTime: new Date(RESET_5H + 5 * 3600_000).toISOString() }] },
    ]);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 1, 'snoozed quota task must wait until snoozedUntilMs');
    h.setNow(RESET_5H + 16 * 60_000);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 2);

    // 2. Bulk Pause All / Unpause All / Clear Queue (Git Guard pause stays protected by unpauseAll)
    h.setNow(T0);
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }] },
    ]);
    await h.scheduler.arm(CONV_1, { modelName: 'Gemini 4 Neon' });
    await h.scheduler.arm(CONV_2, { modelName: 'Gemini 4 Neon' });
    // Simulate CONV_2 already paused by Git Guard
    h.scheduler.getState().tasks[CONV_2].status = 'paused';
    h.scheduler.getState().tasks[CONV_2].waitReason = 'git_changed';

    const paused = h.scheduler.pauseAllTasks();
    assert.equal(paused.pausedCount, 1);
    assert.equal(h.scheduler.getState().tasks[CONV_1].status, 'paused');
    assert.equal(h.scheduler.getState().tasks[CONV_2].waitReason, 'git_changed');

    // Even when quota resets, paused tasks do NOT launch
    h.setNow(RESET_5H + 30_000);
    h.setGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 1, resetTime: new Date(RESET_5H + 5 * 3600_000).toISOString() }] },
    ]);
    await h.scheduler.tick();
    assert.equal(h.sentMessages.length, 2);

    // Unpause all restores user-paused CONV_1 while keeping Git-Guard-paused CONV_2 protected!
    const unpaused = await h.scheduler.unpauseAllTasks();
    assert.equal(unpaused.unpausedCount, 1);
    assert.equal(h.scheduler.getState().tasks[CONV_1].status, 'waiting');
    assert.equal(h.scheduler.getState().tasks[CONV_2].status, 'paused');

    const cleared = h.scheduler.clearQueue();
    assert.equal(cleared.clearedCount, 2);
    assert.equal(Object.keys(h.scheduler.getState().tasks).length, 0);
    assert.equal(h.scheduler.getState().history[0].reason, 'queue_cleared');
  } finally {
    h.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 5. Battery-aware Wake Lock
// ---------------------------------------------------------------------------
test('Item 5: Battery-aware Wake Lock parses OS power states and auto-releases when switched to battery', async () => {
  assert.equal(parseAcPowerOutput('win32', 'Online\r\n'), true);
  assert.equal(parseAcPowerOutput('win32', 'Offline\r\n'), false);
  assert.equal(parseAcPowerOutput('win32', '1\n'), true);
  assert.equal(parseAcPowerOutput('win32', '0\n'), false);
  assert.equal(parseAcPowerOutput('win32', 'Unknown'), null);
  assert.equal(parseAcPowerOutput('darwin', "Now drawing from 'AC Power'\n -InternalBattery-0 99%"), true);
  assert.equal(parseAcPowerOutput('darwin', "Now drawing from 'Battery Power'\n -InternalBattery-0 64%"), false);

  // Linux sysfs test with real temp directory
  const sysDir = mkdtempSync(join(tmpdir(), 'qar-sysfs-'));
  try {
    mkdirSync(join(sysDir, 'AC0'));
    writeFileSync(join(sysDir, 'AC0', 'type'), 'Mains\n');
    writeFileSync(join(sysDir, 'AC0', 'online'), '1\n');
    assert.equal(checkLinuxAcPower({ powerSupplyDir: sysDir }).onAc, true);

    writeFileSync(join(sysDir, 'AC0', 'online'), '0\n');
    assert.equal(checkLinuxAcPower({ powerSupplyDir: sysDir }).onAc, false);
  } finally {
    rmSync(sysDir, { recursive: true, force: true });
  }

  // Dynamic AC -> Battery -> AC lifecycle with mock spawner
  let onAcNow = false;
  const spawned = [];
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.stdin = { destroyed: false, end: () => { child.stdin.destroyed = true; } };
    child.kill = () => { child.killed = true; };
    child.unref = () => {};
    spawned.push(child);
    return child;
  };

  const lock = createWakeLock({
    platform: 'win32',
    spawnImpl: fakeSpawn,
    checkAcPowerImpl: async () => ({ onAc: onAcNow, source: 'mock' }),
    batteryPollMs: 0, // manual refreshPowerState in test
  });

  // Start on battery with acOnly: true -> must NOT acquire!
  lock.setActive(true, { acOnly: true });
  await lock.refreshPowerState();
  assert.equal(lock.isActive(), false);
  assert.equal(lock.getStatus().releasedForBattery, true);
  assert.equal(spawned.length, 0);

  // Plug in AC -> automatically acquires!
  onAcNow = true;
  await lock.refreshPowerState();
  assert.equal(lock.isActive(), true);
  assert.equal(lock.getStatus().releasedForBattery, false);
  assert.equal(spawned.length, 1);

  // Unplug charger -> automatically releases!
  onAcNow = false;
  await lock.refreshPowerState();
  assert.equal(lock.isActive(), false);
  assert.equal(lock.getStatus().releasedForBattery, true);
  assert.equal(spawned[0].stdin.destroyed, true);

  lock.dispose();
});

// ---------------------------------------------------------------------------
// 6. Persistent quota history ring-buffer + sparkline & analytics
// ---------------------------------------------------------------------------
test('Item 6: Quota tracker persists ring-buffer history for instant Burn Rate after restart & generates sparklines', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qar-hist-'));
  const historyPath = join(dir, 'quota_history.json');
  const snapshotPath = join(dir, 'quota_snapshot.json');
  const T0 = Date.parse('2026-11-30T15:00:00Z');
  const RESET_1 = T0 + 3 * 3600_000;
  const RESET_2 = RESET_1 + 5 * 3600_000;

  try {
    let clock = T0;
    const t1 = createQuotaTracker({
      env: {},
      historyFilePath: historyPath,
      snapshotFilePath: snapshotPath,
      now: () => clock,
    });

    // Burn from 100% -> 50% -> reset to 100% -> burn 40% -> 20% over 10 minutes
    t1.observeRendererQuota([{ displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 1.0, resetTime: new Date(RESET_1).toISOString() }] }]);
    clock = T0 + 60 * 60_000;
    t1.observeRendererQuota([{ displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.5, resetTime: new Date(RESET_1).toISOString() }] }]);
    clock = RESET_1 + 60_000;
    t1.observeRendererQuota([{ displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 1.0, resetTime: new Date(RESET_2).toISOString() }] }]);
    clock = RESET_1 + 10 * 60_000;
    t1.observeRendererQuota([{ displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.4, resetTime: new Date(RESET_2).toISOString() }] }]);
    clock = RESET_1 + 20 * 60_000;
    t1.observeRendererQuota([{ displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.2, resetTime: new Date(RESET_2).toISOString() }] }]);
    t1.flushHistory(true);

    assert.ok(existsSync(historyPath), 'quota_history.json must be written');
    assert.ok(existsSync(snapshotPath), 'quota_snapshot.json must be written');

    // Simulate sidecar restart: fresh tracker #2 loads persisted history immediately
    const t2 = createQuotaTracker({
      env: {},
      historyFilePath: historyPath,
      snapshotFilePath: snapshotPath,
      now: () => clock + 30_000,
    });
    t2.observeRendererQuota([{ displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.19, resetTime: new Date(RESET_2).toISOString() }] }]);
    const snap = await t2.getSnapshot(true);
    const b5 = snap.groups[0].bucket5h;

    assert.ok(b5.burnRate, 'Burn Rate must be immediately available after restart');
    assert.ok(b5.burnRate.etaMinutes > 0 && b5.burnRate.etaMinutes <= 15);
    assert.ok(Array.isArray(b5.sparkline) && b5.sparkline.length >= 4);
    assert.ok(b5.analytics.consumedPct >= 100, '24h analytics should sum drops across resets');
    assert.equal(b5.analytics.resets, 1);

    // Downsampling respects maxPoints cap
    const dense = Array.from({ length: 121 }, (_, i) => ({
      atMs: T0 + i * 60_000,
      remainingFraction: Math.max(0, 1 - i / 120),
      remainingPct: Math.max(0, Math.round((1 - i / 120) * 100)),
    }));
    const downsampled = buildSparklineSeries(dense, T0 + 120 * 60_000, { maxPoints: 24 });
    assert.equal(downsampled.length, 24);
    assert.equal(computeBucketAnalytics(dense, T0 + 120 * 60_000).consumedPct, 100);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 7. Custom prompt presets + extra variables + {lastTask} from SQLite
// ---------------------------------------------------------------------------
test('Item 7: Custom prompt presets, new template variables, and SQLite step_type=14 {lastTask} extraction', async () => {
  // 1. Custom presets sanitization
  const cleaned = sanitizeCustomPromptPresets([
    { id: 'my-1', label: '  Run tests \n ', prompt: 'Run npm test' },
    { id: 'my-1', label: 'Duplicate ID', prompt: 'Should deduplicate id' },
    { id: 'bad', label: '', prompt: 'Missing label ignored' },
  ]);
  assert.equal(cleaned.length, 2);
  assert.equal(cleaned[0].label, 'Run tests');
  assert.notEqual(cleaned[0].id, cleaned[1].id);

  const sanitized = sanitizeSettings({ customPromptPresets: cleaned }, DEFAULT_SETTINGS);
  assert.equal(sanitized.customPromptPresets.length, 2);

  // 2. New template variables: {pauseDuration}, {branch}, {remainingCycles}
  const expanded = expandResumePrompt(
    'Resume {lastTask} on {branch} after {pauseDuration} (cycle {cycle}, left {remainingCycles})',
    {
      lastUserInput: 'Fix webhook retries',
      gitBaseline: [{ branch: 'feat/v2' }],
      armedAtMs: 1_000_000,
      nowMs: 1_000_000 + 95 * 60_000,
      loopMode: 'until_done',
      cyclesCompleted: 1,
      maxCycles: 4,
      language: 'en',
    },
  );
  assert.equal(expanded, 'Resume Fix webhook retries on feat/v2 after 1h 35m (cycle 2, left 2)');

  // 3. Direct SQLite step_type = 14 protobuf extraction (both field 19->2 and fallback 19->3->1)
  const payloadDirect = pbBytes(19, pbBytes(2, 'Refactor authentication middleware and add unit tests'));
  assert.equal(extractUserInputFromStepPayload(payloadDirect), 'Refactor authentication middleware and add unit tests');

  const payloadChunks = pbBytes(19, Buffer.concat([
    pbBytes(3, pbBytes(1, 'Build sparkline ')),
    pbBytes(3, pbBytes(1, 'SVG component')),
  ]));
  assert.equal(extractUserInputFromStepPayload(payloadChunks), 'Build sparkline SVG component');

  // Build real SQLite DB matching Antigravity's schema and verify scheduler picks {lastTask} without Stop hook!
  const convDir = mkdtempSync(join(tmpdir(), 'qar-sql-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'qar-sql-st-'));
  try {
    const dbPath = join(convDir, `${CONV_1}.db`);
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE steps (
        idx integer PRIMARY KEY,
        step_type integer NOT NULL DEFAULT 0,
        status integer NOT NULL DEFAULT 0,
        metadata blob,
        step_payload blob,
        step_format integer NOT NULL DEFAULT 0
      );
      CREATE TABLE gen_metadata (idx integer PRIMARY KEY, data blob);
    `);
    db.prepare('INSERT INTO steps (idx, step_type, status, step_payload, step_format) VALUES (?, ?, ?, ?, ?)')
      .run(5, 14, 3, payloadDirect, 0);
    db.close();

    const snap = inspectConversationDb(dbPath);
    assert.equal(snap.lastUserInput, 'Refactor authentication middleware and add unit tests');

    // End-to-end with scheduler: arm & resume without any Stop hook -> {lastTask} expands from SQLite!
    const reader = createConversationReader({ conversationDirs: [convDir], stateDir });
    const settingsStore = createSettingsStore({ filePath: join(stateDir, 'settings.json') });
    const T0 = Date.parse('2026-11-30T15:00:00Z');
    const sent = [];
    const scheduler = createResumeScheduler({
      quotaTracker: {
        getSnapshot: async () => ({ groups: [], cloudPaygo: false, fetchedAtMs: T0, source: 'none' }),
        getCached: () => ({ groups: [], cloudPaygo: false, fetchedAtMs: T0, source: 'none' }),
      },
      settingsStore,
      conversationReader: reader,
      sendMessage: async (id, prompt) => { sent.push({ id, prompt }); return { ok: true }; },
      stateFilePath: join(stateDir, 'state.json'),
      now: () => T0,
    });
    await scheduler.arm(CONV_1, { resumePrompt: 'Continue: {lastTask}' });
    await scheduler.resumeNow(CONV_1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].prompt, 'Continue: Refactor authentication middleware and add unit tests');
  } finally {
    rmSync(convDir, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 8, 9, 10: Caching I/O, Modular Split, FS Retries + Error Logging + plugin.json
// ---------------------------------------------------------------------------
test('Items 8, 9, 10: settings mtime/size cache, modular files, renameSync retries, error logging, and plugin metadata', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qar-fs-'));
  try {
    // Item 8: settings.json cached by mtimeMs/size (no redundant readFileSync calls)
    const settingsPath = join(dir, 'settings.json');
    let readCount = 0;
    const store = createSettingsStore({
      filePath: settingsPath,
      readFileSyncImpl: (...args) => {
        readCount++;
        return readFileSync(...args);
      },
    });
    store.update({ resetBufferSec: 25 });
    readCount = 0;
    for (let i = 0; i < 10; i++) {
      assert.equal(store.read().resetBufferSec, 25);
    }
    assert.equal(readCount, 0, 'cached settings must not re-read disk when mtimeMs and size are unchanged');

    // External modification changes size -> cache invalidates and reads once
    writeFileSync(settingsPath, JSON.stringify({ resetBufferSec: 45, language: 'ru' }, null, 2));
    assert.equal(store.read().resetBufferSec, 45);
    assert.equal(readCount, 1);
    assert.equal(store.read().resetBufferSec, 45);
    assert.equal(readCount, 1);

    // Item 10: renameWithRetrySync retries transient Windows EPERM / EBUSY
    let attempts = 0;
    const sleeps = [];
    renameWithRetrySync('a.tmp', 'a.json', {
      maxRetries: 3,
      baseDelayMs: 10,
      sleepImpl: ms => sleeps.push(ms),
      renameImpl: () => {
        attempts++;
        if (attempts === 1) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        if (attempts === 2) throw Object.assign(new Error('perm'), { code: 'EPERM' });
      },
    });
    assert.equal(attempts, 3);
    assert.deepEqual(sleeps, [10, 20]);

    // Non-retryable error fails immediately without sleeping
    assert.throws(
      () => renameWithRetrySync('a.tmp', 'a.json', {
        renameImpl: () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
        sleepImpl: () => { throw new Error('should not sleep'); },
      }),
      { code: 'ENOENT' },
    );

    // atomicWriteJsonSync cleans up tmp file on permanent rename failure
    const failPath = join(dir, 'fail.json');
    assert.throws(() => {
      atomicWriteJsonSync(failPath, { a: 1 }, {
        maxRetries: 1,
        baseDelayMs: 1,
        sleepImpl: () => {},
        renameImpl: () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); },
      });
    });
    const leftoverTmps = readdirSync(dir).filter(f => f.endsWith('.tmp'));
    assert.deepEqual(leftoverTmps, [], 'failed atomicWriteJsonSync must clean up temp file');

    // settingsStore.update() and scheduler saveState() log errors instead of silent catch
    const logged = [];
    const errStore = createSettingsStore({
      filePath: join(dir, 'err-settings.json'),
      writeJsonImpl: () => { throw new Error('disk_full'); },
      onError: (msg, err) => logged.push(`${msg} ${err.message}`),
    });
    errStore.update({ resetBufferSec: 30 });
    assert.ok(logged.some(m => m.includes('disk_full')));

    const schedLogged = [];
    const errSched = createResumeScheduler({
      quotaTracker: { getSnapshot: async () => ({ groups: [], source: 'none' }), getCached: () => ({ groups: [], source: 'none' }) },
      settingsStore: store,
      conversationReader: { inspectLocal: () => null, readHookEvents: () => [] },
      sendMessage: async () => ({ ok: true }),
      writeJsonImpl: () => { throw new Error('state_write_failed'); },
      onError: (msg, err) => schedLogged.push(`${msg} ${err.message}`),
      stateFilePath: join(dir, 'err-state.json'),
    });
    errSched.clearHistory();
    assert.ok(schedLogged.some(m => m.includes('state_write_failed')));

    // Item 9: modular files exist & facades are concise; sidebar uses 4s backend sync + 1s local tick
    const root = process.cwd();
    for (const rel of [
      'sidecars/quota_auto_resume/ui/sidebar.html',
      'sidecars/quota_auto_resume/ui/sidebar.css',
      'sidecars/quota_auto_resume/ui/sidebar.js',
      'sidecars/quota_auto_resume/ui/i18n.mjs',
      'sidecars/quota_auto_resume/cdp/client.mjs',
      'sidecars/quota_auto_resume/cdp/widget_runtime.mjs',
      'mcp_config.json',
      'scripts/mcp-server.mjs',
      'scripts/pre-invocation-hook.mjs',
    ]) {
      assert.ok(existsSync(join(root, rel)), `expected split/new file: ${rel}`);
    }
    const sidebarFacadeLines = readFileSync(join(root, 'sidecars/quota_auto_resume/sidebar_ui.mjs'), 'utf8').split(/\r?\n/).length;
    const chatFacadeLines = readFileSync(join(root, 'sidecars/quota_auto_resume/chat_injector.mjs'), 'utf8').split(/\r?\n/).length;
    assert.ok(sidebarFacadeLines < 80, `sidebar_ui.mjs should be a small assembler, got ${sidebarFacadeLines} lines`);
    assert.ok(chatFacadeLines < 40, `chat_injector.mjs should be a small facade, got ${chatFacadeLines} lines`);

    const html = createSidebarHtml();
    assert.ok(html.includes('BACKEND_SYNC_MS = 4000'));
    assert.ok(html.includes('LOCAL_TICK_MS = 1000'));
    for (const id of [
      'btn-pause-all',
      'btn-clear-queue',
      'active-schedule-time',
      'btn-schedule-at',
      'set-keepAwakeAcOnly',
      'set-gracefulCheckpointEnabled',
      'custom-preset-label',
      'btn-add-preset',
    ]) {
      assert.ok(html.includes(`id="${id}"`), `sidebar HTML must include #${id}`);
    }

    // Item 10: plugin.json has author (name + url), repository, homepage; mcp_config.json uses ${PLUGIN_ROOT}
    const manifest = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
    assert.ok(manifest.author && manifest.author.name);
    assert.ok(typeof manifest.author.url === 'string' && manifest.author.url.startsWith('https://'));
    assert.ok(typeof manifest.repository === 'string' && manifest.repository.startsWith('https://'));
    assert.ok(typeof manifest.homepage === 'string' && manifest.homepage.startsWith('https://'));
    const mcpCfg = JSON.parse(readFileSync(join(root, 'mcp_config.json'), 'utf8'));
    assert.equal(mcpCfg.mcpServers['quota-auto-resume'].args[0], '${PLUGIN_ROOT}/scripts/mcp-server.mjs');

    // Item 9: watchdog detects nested ui/ file changes
    const watchRoot = join(dir, 'plug', 'sidecars', 'mod');
    mkdirSync(join(watchRoot, 'ui'), { recursive: true });
    writeFileSync(join(dir, 'plug', 'plugin.json'), '{}');
    writeFileSync(join(watchRoot, 'ui', 'sidebar.css'), 'body{}');
    let reloadFired = false;
    const stopWatch = startSelfReloadWatcher(watchRoot, () => { reloadFired = true; }, { pollMs: 40, settleMs: 60 });
    try {
      await new Promise(r => setTimeout(r, 70));
      writeFileSync(join(watchRoot, 'ui', 'sidebar.css'), 'body{color:red}');
      await new Promise(r => setTimeout(r, 260));
      assert.equal(reloadFired, true, 'watchdog must detect changes inside ui/ subdirectory');
    } finally {
      stopWatch();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// CLI end-to-end test for new commands (snooze, pause-all, unpause-all, clear-queue, --in)
// ---------------------------------------------------------------------------
test('CLI supports --in scheduled launch, snooze, pause-all, unpause-all, and clear-queue', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qar-cli-v2-'));
  const env = { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: dir };
  const runtime = createSidecarRuntime({
    env,
    quotaTracker: {
      getSnapshot: async () => ({ groups: [], cloudPaygo: false, fetchedAtMs: Date.now(), source: 'none' }),
      getCached: () => ({ groups: [], cloudPaygo: false, fetchedAtMs: Date.now(), source: 'none' }),
      observeRendererQuota: () => {},
      flushHistory: () => {},
    },
    conversationReader: { inspectLocal: () => null, readHookEvents: () => [], readConversationContext: () => null },
    getConversationMeta: async () => ({ projectId: 'p1', title: 'CLI Chat', runState: 'RUN_STATE_IDLE' }),
    sendMessage: async () => ({ ok: true }),
    desktopNotifyImpl: async () => true,
    wakeLock: { setActive: () => {}, isActive: () => false, getStatus: () => ({ active: false }), dispose: () => {} },
  });

  const control = await runtime.startControlServer();
  try {
    const arm = await runCli(['arm', CONV_1, '--in', '25', '--prompt', 'Scheduled CLI', '--json'], { env });
    assert.equal(arm.exitCode, 0);
    assert.equal(JSON.parse(arm.output).task.blockingWindow, 'scheduled');

    const snz = await runCli(['snooze', CONV_1, '15', '--json'], { env });
    assert.equal(snz.exitCode, 0);
    assert.equal(JSON.parse(snz.output).ok, true);

    const pAll = await runCli(['pause-all', '--json'], { env });
    assert.equal(pAll.exitCode, 0);
    assert.equal(JSON.parse(pAll.output).pausedCount, 1);

    const uAll = await runCli(['unpause-all', '--json'], { env });
    assert.equal(uAll.exitCode, 0);
    assert.equal(JSON.parse(uAll.output).unpausedCount, 1);

    const clr = await runCli(['clear-queue', '--json'], { env });
    assert.equal(clr.exitCode, 0);
    assert.equal(JSON.parse(clr.output).clearedCount, 1);
  } finally {
    await control.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
