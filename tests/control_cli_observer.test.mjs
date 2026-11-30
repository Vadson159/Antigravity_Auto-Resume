import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSidecarRuntime } from '../sidecars/quota_auto_resume/server.mjs';
import { normalizeQuotaGroups } from '../sidecars/quota_auto_resume/quota_tracker.mjs';
import { buildChatRuntimeBundle } from '../sidecars/quota_auto_resume/chat_injector.mjs';
import { runCli } from '../scripts/auto-resume-cli.mjs';

const CONV_1 = '11111111-aaaa-bbbb-cccc-111111111111';
const CONV_2 = '22222222-aaaa-bbbb-cccc-222222222222';

test('sidecar loopback control server authenticates requests and supports full CLI agent control end-to-end', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qar-ctrl-'));
  const env = { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: dir };
  const T0 = Date.now();
  const RESET_5H = T0 + 2 * 3600_000;
  const groups = normalizeQuotaGroups([
    { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }] },
    { displayName: 'Claude & GPT Models', buckets: [{ window: '5h', remainingFraction: 0.7, resetTime: new Date(RESET_5H).toISOString() }] },
  ]);

  let testNotifyHits = 0;
  const runtime = createSidecarRuntime({
    env,
    quotaTracker: {
      getSnapshot: async () => ({ groups, cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
      getCached: () => ({ groups, cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
      observeRendererQuota: () => {},
    },
    conversationReader: {
      inspectLocal: () => null,
      readHookEvents: () => [],
    },
    getConversationMeta: async id => ({ projectId: 'p1', title: `Conv ${id.slice(0, 4)}`, runState: 'RUN_STATE_IDLE' }),
    sendMessage: async () => ({ ok: true }),
    desktopNotifyImpl: async () => { testNotifyHits++; return true; },
    wakeLock: { setActive: () => {}, isActive: () => false, dispose: () => {} },
  });

  const control = await runtime.startControlServer();
  try {
    assert.ok(control.port > 0);
    assert.ok(existsSync(control.controlFilePath));

    // Unauthorized request must be rejected with 401
    const unauth = await fetch(`http://127.0.0.1:${control.port}/api/overview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-token' },
      body: '{}',
    });
    assert.equal(unauth.status, 401);

    // Non-object JSON body must be rejected with 400
    const badBody = await fetch(`http://127.0.0.1:${control.port}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${control.token}` },
      body: '[1,2,3]',
    });
    assert.equal(badBody.status, 400);

    // Boolean flag --json before positional conversationId must NOT swallow conversationId
    const jsonFirstArm = await runCli(['arm', '--json', CONV_1, '--prompt', 'Initial'], { env });
    assert.equal(jsonFirstArm.exitCode, 0);
    assert.equal(JSON.parse(jsonFirstArm.output).task.conversationId, CONV_1);

    // settings set missing value must return non-zero exit code
    const badSet = await runCli(['settings', 'set', 'queueMode'], { env });
    assert.equal(badSet.exitCode, 1);

    // 1. CLI arm conversation with custom prompt & loop mode
    const armRes = await runCli(
      ['arm', CONV_1, '--prompt', 'Допиши тесты', '--loop', 'until_done', '--max-cycles', '4', '--json'],
      { env },
    );
    assert.equal(armRes.exitCode, 0);
    const armed = JSON.parse(armRes.output);
    assert.equal(armed.ok, true);
    assert.equal(armed.task.resumePrompt, 'Допиши тесты');
    assert.equal(armed.task.loopMode, 'until_done');
    assert.equal(armed.task.maxCycles, 4);

    // 2. CLI arm second conversation and reorder it above CONV_1
    const arm2 = await runCli(['arm', CONV_2, '--prompt', 'Second task', '--json'], { env });
    assert.equal(arm2.exitCode, 0);
    const reorderRes = await runCli(['reorder', CONV_2, 'up', '--json'], { env });
    assert.equal(reorderRes.exitCode, 0);
    const reordered = JSON.parse(reorderRes.output);
    assert.deepEqual(reordered.armedTasks.map(t => t.conversationId), [CONV_2, CONV_1]);

    // 3. CLI update task quotaGroup & prompt
    const updRes = await runCli(
      ['update', CONV_1, '--group', 'Claude & GPT Models', '--prompt', 'Continue: {lastTask}', '--json'],
      { env },
    );
    assert.equal(updRes.exitCode, 0);
    const updated = JSON.parse(updRes.output);
    assert.equal(updated.task.quotaGroup, 'Claude & GPT Models');
    assert.equal(updated.task.resumePrompt, 'Continue: {lastTask}');

    // 4. CLI settings set & status check
    const setRes = await runCli(['settings', 'set', 'queueMode', 'sequential', '--json'], { env });
    assert.equal(setRes.exitCode, 0);
    assert.equal(JSON.parse(setRes.output).queueMode, 'sequential');

    const statusRes = await runCli(['status', '--conversation', CONV_1, '--json'], { env });
    assert.equal(statusRes.exitCode, 0);
    const statusObj = JSON.parse(statusRes.output);
    assert.equal(statusObj.armedTasks.length, 2);
    assert.equal(statusObj.settings.queueMode, 'sequential');

    // 5. CLI test-notify invokes desktop notification
    const notifyRes = await runCli(['test-notify', '--json'], { env });
    assert.equal(notifyRes.exitCode, 0);
    assert.equal(testNotifyHits, 1);

    // 6. CLI disarm
    const disarmRes = await runCli(['disarm', CONV_2, '--json'], { env });
    assert.equal(disarmRes.exitCode, 0);
    assert.equal(JSON.parse(disarmRes.output).ok, true);
  } finally {
    await control.close();
  }

  // Control file is cleaned up on close, and offline CLI status still reads persisted state.json
  assert.equal(existsSync(control.controlFilePath), false);
  const offlineRes = await runCli(['status', '--json'], { env });
  assert.equal(offlineRes.exitCode, 0);
  const offlineData = JSON.parse(offlineRes.output);
  assert.equal(offlineData.offline, true);
  assert.equal(offlineData.armedTasks.length, 1);
  assert.equal(offlineData.armedTasks[0].conversationId, CONV_1);

  rmSync(dir, { recursive: true, force: true });
});

test('chat_injector runtime uses MutationObserver + debounce instead of scanning DOM every tick', async () => {
  const { code } = buildChatRuntimeBundle(9999999999);

  // Build minimal mock browser globals to execute the bundled runtime in isolation
  const observers = [];
  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.disconnected = false;
      this.observed = null;
      observers.push(this);
    }
    observe(target, opts) { this.observed = { target, opts }; }
    disconnect() { this.disconnected = true; }
    trigger(records) { if (!this.disconnected) this.cb(records); }
  }

  const fakeRoot = { id: 'root' };
  const fakeDoc = {
    body: fakeRoot,
    documentElement: fakeRoot,
    getElementById: id => (id === 'root' ? fakeRoot : null),
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  const fakeWindow = {
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeLocation = { pathname: '/c/' + CONV_1 };

  const runner = new Function(
    'document',
    'window',
    'location',
    'MutationObserver',
    'navigator',
    `return ${code}`,
  );

  // Ensure clean global slot
  delete globalThis.__agyQuotaAutoResume;
  try {
    const installed = runner(fakeDoc, fakeWindow, fakeLocation, FakeMutationObserver, { language: 'en-US' });
    assert.equal(installed, true);
    assert.equal(observers.length, 1, 'runtime must register a MutationObserver');
    assert.ok(observers[0].observed);

    const api = globalThis.__agyQuotaAutoResume;
    assert.ok(api);

    // First readState performs initial DOM scan (scanCount -> 1)
    api.readState(9999999999);
    assert.equal(api.getScanCount(), 1);

    // Repeated readState calls with NO DOM mutations must NOT re-scan!
    api.readState(9999999999);
    api.readState(9999999999);
    api.readState(9999999999);
    assert.equal(api.getScanCount(), 1);

    // Mutations originating from our own host element must be ignored!
    observers[0].trigger([
      {
        type: 'childList',
        target: { nodeType: 1, closest: sel => sel.includes('data-agy-auto-resume-host') },
        addedNodes: [],
        removedNodes: [],
      },
    ]);
    await new Promise(r => setTimeout(r, 240));
    assert.equal(api.getScanCount(), 1);

    // Burst of 5 external DOM mutations should debounce into a SINGLE rescan!
    for (let i = 0; i < 5; i++) {
      observers[0].trigger([
        {
          type: 'childList',
          target: { nodeType: 1, closest: () => null },
          addedNodes: [{ nodeType: 1, hasAttribute: () => false }],
          removedNodes: [],
        },
      ]);
    }
    await new Promise(r => setTimeout(r, 240));
    assert.equal(api.getScanCount(), 2);

    // Continuous streaming mutations every 50ms for 320ms must be trailing-debounced (no mid-stream scan AND no double-scan with readState)
    for (let i = 0; i < 6; i++) {
      observers[0].trigger([
        {
          type: 'characterData',
          target: { nodeType: 3 },
          addedNodes: [],
          removedNodes: [],
        },
      ]);
      // Calling readState mid-stream while debounce is active must NOT bypass debounce or double-scan!
      api.readState(9999999999);
      await new Promise(r => setTimeout(r, 50));
    }
    assert.equal(api.getScanCount(), 2, 'continuous streaming mutations must defer scan via trailing debounce');
    await new Promise(r => setTimeout(r, 240));
    assert.equal(api.getScanCount(), 3, 'exactly ONE rescan fires once mutations settle');

    api.dispose();
    assert.equal(observers[0].disconnected, true);
    assert.equal(globalThis.__agyQuotaAutoResume, undefined);
  } finally {
    globalThis.__agyQuotaAutoResume?.dispose?.();
  }
});
