import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  createSettingsStore,
  DEFAULT_SETTINGS,
  isMaskedWebhookUrl,
  maskSettingsSecrets,
  maskWebhookUrl,
  sanitizeSettings,
} from '../sidecars/quota_auto_resume/settings.mjs';
import {
  getCheckpointStateDir,
  getConversationContextDir,
  getHookEventsDir,
  pruneOldJsonFilesSync,
  readCheckpointStateEntry,
  safeStateKey,
  writeCheckpointStateEntry,
  writeHookEvent,
} from '../sidecars/quota_auto_resume/hook_store.mjs';
import { createConversationReader } from '../sidecars/quota_auto_resume/conversation_reader.mjs';
import { listConversations } from '../sidecars/quota_auto_resume/host_bridge.mjs';
import { createConversationDiscovery } from '../sidecars/quota_auto_resume/conversation_discovery.mjs';
import { createResumeScheduler } from '../sidecars/quota_auto_resume/resume_scheduler.mjs';
import { createSidecarRuntime } from '../sidecars/quota_auto_resume/server.mjs';
import { createSidebarHtml } from '../sidecars/quota_auto_resume/sidebar_ui.mjs';
import { normalizeQuotaGroups } from '../sidecars/quota_auto_resume/quota_tracker.mjs';
import {
  buildWakeLockCommand,
  createWakeLock,
  parseWinWorkerLine,
} from '../sidecars/quota_auto_resume/wake_lock.mjs';
import { createMcpAppHtml, MCP_APP_MIME_TYPE, MCP_APP_URI } from '../sidecars/quota_auto_resume/mcp_app_ui.mjs';
import { createMcpHandler, MCP_RESOURCES, MCP_TOOLS } from '../scripts/mcp-server.mjs';
import { runCli } from '../scripts/auto-resume-cli.mjs';

const CONV_1 = '11111111-1111-4111-8111-111111111111';
const CONV_2 = '22222222-2222-4222-8222-222222222222';
const CONV_3 = '33333333-3333-4333-8333-333333333333';
const CONV_4 = '44444444-4444-4444-8444-444444444444';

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

function makeFakeElement(tag = 'div', ns = null) {
  const children = [];
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    tagName: String(tag).toUpperCase(),
    namespaceURI: ns,
    className: '',
    textContent: '',
    disabled: false,
    hidden: false,
    dataset: {},
    style: {
      _props: new Map(),
      setProperty(k, v) { this._props.set(k, v); },
      getPropertyValue(k) { return this._props.get(k) || ''; },
      removeProperty(k) { this._props.delete(k); },
    },
    children,
    set innerHTML(val) {
      this._innerHTML = String(val || '');
      if (this._innerHTML === '') children.length = 0;
    },
    get innerHTML() { return this._innerHTML || ''; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    append(...nodes) {
      for (const n of nodes) {
        if (n) children.push(n);
      }
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    trigger(ev) {
      for (const fn of listeners.get(ev) || []) fn({ target: this });
    },
    click() {
      if (this.disabled) return;
      for (const fn of listeners.get('click') || []) fn({ target: this });
    },
    getBoundingClientRect() {
      return { width: 520, height: 340 };
    },
  };
  return el;
}

function walkTree(node, fn) {
  if (!node || typeof node !== 'object') return;
  fn(node);
  for (const child of node.children || []) walkTree(child, fn);
}

// ---------------------------------------------------------------------------
// 1. MCP App UI (ui:// resource, MIME, entrypoints, postMessage bridge, CSP)
// ---------------------------------------------------------------------------
test('v4 Item 1: MCP App UI declares ui:// resource, inline/entrypoint tool metadata, structuredContent, and full SEP-1865 postMessage bridge', async () => {
  // 1a. Verify MCP resource metadata
  const uiResource = MCP_RESOURCES.find(r => r.uri === MCP_APP_URI);
  assert.ok(uiResource, 'MCP_RESOURCES must expose ui:// resource');
  assert.equal(uiResource.mimeType, 'text/html;profile=mcp-app');
  assert.equal(uiResource._meta?.ui?.prefersBorder, false);

  // 1b. Verify tool _meta linking (inline vs aux_pane/global entrypoints vs app-only)
  const toolByName = Object.fromEntries(MCP_TOOLS.map(t => [t.name, t]));
  assert.equal(toolByName.get_quota_status._meta?.ui?.resourceUri, MCP_APP_URI);
  assert.equal(toolByName.get_quota_status._meta?.['com.google.antigravity/ui'], undefined, 'get_quota_status should render inline in chat');
  assert.equal(toolByName.list_queue._meta?.ui?.resourceUri, MCP_APP_URI);
  assert.equal(toolByName.list_conversations._meta?.ui?.resourceUri, MCP_APP_URI);

  assert.equal(toolByName.open_dashboard._meta?.ui?.resourceUri, MCP_APP_URI);
  const entrypoints = toolByName.open_dashboard._meta?.['com.google.antigravity/ui']?.entrypoints || [];
  assert.deepEqual(entrypoints.map(e => e.type).sort(), ['aux_pane', 'global']);
  assert.ok(entrypoints.every(e => typeof e.title === 'string' && e.title.length > 0));

  assert.deepEqual(toolByName.bulk_queue_action._meta?.ui?.visibility, ['app']);

  // 1c. Verify self-contained CSP-safe HTML & valid JS
  const html = createMcpAppHtml();
  assert.ok(Buffer.byteLength(html, 'utf8') < 10 * 1024 * 1024);
  assert.equal(/<script\s+src=/i.test(html), false, 'MCP App must not load external scripts');
  assert.equal(/<link\s+[^>]*href=/i.test(html), false, 'MCP App must not load external stylesheets');
  assert.equal(/\blocalStorage\b/.test(html), false, 'MCP App must not rely on localStorage');
  assert.equal(/\bfetch\s*\(/.test(html), false, 'MCP App must use tools/call instead of fetch');
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/);
  assert.ok(scriptMatch);
  assert.doesNotThrow(() => new Function(scriptMatch[1]));

  // 1d. Live MCP server resource read + env override + structuredContent
  const dir = mkdtempSync(join(tmpdir(), 'qar-v4-mcpapp-'));
  const env = { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: dir };
  const T0 = Date.now();
  const RESET_5H = T0 + 2 * 3600_000;
  const groups = normalizeQuotaGroups([
    { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.45, resetTime: new Date(RESET_5H).toISOString() }] },
  ]);
  groups[0].buckets[0].sparkline = [
    { t: T0 - 3600_000, pct: 80 },
    { t: T0 - 1800_000, pct: 60 },
    { t: T0, pct: 45 },
  ];
  groups[0].buckets[0].analytics = { consumedPct: 35, resets: 1 };

  const runtime = createSidecarRuntime({
    env,
    quotaTracker: {
      getSnapshot: async () => ({ groups, cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
      getCached: () => ({ groups, cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
      observeRendererQuota: () => {},
      flushHistory: () => {},
    },
    conversationReader: { inspectLocal: () => null, readHookEvents: () => [], readConversationContext: () => null },
    listConversations: async () => ({ ok: true, source: 'conversation_service', conversations: [], nextPageToken: '' }),
    getConversationMeta: async id => ({ projectId: 'p1', title: `Chat ${id.slice(0, 4)}`, runState: 'RUN_STATE_IDLE' }),
    sendMessage: async () => ({ ok: true }),
    desktopNotifyImpl: async () => true,
    wakeLock: { setActive: () => {}, isActive: () => false, getStatus: () => ({ active: false }), dispose: () => {} },
  });

  const control = await runtime.startControlServer();
  try {
    const mcp = createMcpHandler({ env });
    const uiRead = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: MCP_APP_URI } });
    assert.equal(uiRead.result.contents[0].mimeType, MCP_APP_MIME_TYPE);
    assert.ok(uiRead.result.contents[0].text.includes('ui/initialize'));

    // Override HTML path via env var for fast iteration
    const customPath = join(dir, 'custom_app.html');
    writeFileSync(customPath, '<!DOCTYPE html><html><body>custom</body></html>');
    const mcpOverride = createMcpHandler({ env: { ...env, QUOTA_AUTO_RESUME_MCP_APP_HTML: customPath } });
    const customRead = await mcpOverride.handleMessage({ jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: MCP_APP_URI } });
    assert.ok(customRead.result.contents[0].text.includes('custom'));

    // open_dashboard works with {} empty arguments (entrypoint contract) and returns structuredContent
    const dashRes = await mcp.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'open_dashboard', arguments: {} } });
    assert.equal(dashRes.result.isError, false);
    assert.ok(dashRes.result.structuredContent);
    assert.equal(dashRes.result.structuredContent.quotaGroups.length, 1);
    assert.ok(dashRes.result.structuredContent.conversationsData);

    // Arm a task and invoke app-only bulk_queue_action (pause_all / unpause_all)
    await mcp.handleMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'arm_conversation', arguments: { conversationId: CONV_1 } } });
    const pauseAllRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'bulk_queue_action', arguments: { action: 'pause_all' } },
    });
    assert.equal(pauseAllRes.result.isError, false);
    assert.equal(pauseAllRes.result.structuredContent.pausedCount, 1);

    const unpauseAllRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'bulk_queue_action', arguments: { action: 'unpause_all' } },
    });
    assert.equal(unpauseAllRes.result.structuredContent.unpausedCount, 1);

    // list_queue includes quotaGroups + structuredContent for inline MCP App rendering
    const qRes = await mcp.handleMessage({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'list_queue', arguments: {} } });
    assert.equal(qRes.result.structuredContent.armedTasks.length, 1);
    assert.equal(qRes.result.structuredContent.quotaGroups.length, 1);
  } finally {
    await control.close();
    rmSync(dir, { recursive: true, force: true });
  }

  // 1e. Execute the real MCP App inline JS inside a mock iframe host harness!
  const shellEl = makeFakeElement('div');
  const docEl = makeFakeElement('html');
  const postedToHost = [];
  const hostWindow = { postMessage: msg => postedToHost.push(msg) };
  const messageListeners = [];
  const intervals = [];
  const fakeWindow = {
    parent: hostWindow,
    addEventListener(ev, fn) { if (ev === 'message') messageListeners.push(fn); },
  };
  const fakeDoc = {
    hidden: false,
    documentElement: docEl,
    getElementById: id => (id === 'app-shell' ? shellEl : null),
    createElement: tag => makeFakeElement(tag),
    createElementNS: (ns, tag) => makeFakeElement(tag, ns),
    querySelectorAll: () => [],
  };
  const deliverFromHost = (data, source = hostWindow) => {
    for (const fn of messageListeners) fn({ data, source });
  };

  const runApp = new Function(
    'window',
    'document',
    'navigator',
    'ResizeObserver',
    'setInterval',
    scriptMatch[1],
  );
  runApp(
    fakeWindow,
    fakeDoc,
    { language: 'en-US' },
    undefined,
    fn => { intervals.push(fn); return intervals.length; },
  );

  // App immediately sends ui/initialize!
  const initReq = postedToHost.find(m => m.method === 'ui/initialize');
  assert.ok(initReq, 'MCP App must send ui/initialize on boot');
  assert.equal(initReq.params.protocolVersion, '2026-01-26');

  // Messages from rogue non-parent source must be ignored
  deliverFromHost({ jsonrpc: '2.0', id: 777, method: 'ping' }, { rogue: true });
  assert.equal(postedToHost.some(m => m.id === 777), false);

  // Host replies to ui/initialize -> App applies host theme/vars and sends ui/notifications/initialized
  deliverFromHost({
    jsonrpc: '2.0',
    id: initReq.id,
    result: {
      hostCapabilities: { serverTools: {} },
      hostContext: {
        theme: 'light',
        locale: 'en-US',
        styles: { variables: { '--color-background-primary': '#fafafa', '--color-text-primary': '#111111' } },
      },
    },
  });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(docEl.dataset.theme, 'light');
  assert.equal(docEl.style.getPropertyValue('--color-background-primary'), '#fafafa');
  assert.ok(postedToHost.some(m => m.method === 'ui/notifications/initialized'));

  // Host sends ping -> App answers with empty result
  deliverFromHost({ jsonrpc: '2.0', id: 900, method: 'ping' });
  const pingReply = postedToHost.find(m => m.id === 900 && m.result);
  assert.ok(pingReply);

  // Host delivers tool-result with quota sparkline + armed task
  deliverFromHost({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: {
      isError: false,
      structuredContent: {
        quotaGroups: groups,
        quotaFetchedAtMs: T0,
        active: { conversationId: CONV_1, isArmed: true, task: { conversationId: CONV_1, title: 'Refactor API', status: 'waiting', targetResetAtMs: RESET_5H } },
        armedTasks: [
          { conversationId: CONV_1, title: 'Refactor API', status: 'waiting', quotaGroupShort: 'Gemini', targetResetAtMs: RESET_5H, loopMode: 'once' },
        ],
        stats: { totalResumed: 2, totalSavedWaitMs: 3600_000 },
      },
    },
  });

  // Verify sparkline SVG and action buttons were rendered safely into the DOM
  let foundSparkPolyline = false;
  const buttonsByText = new Map();
  walkTree(shellEl, node => {
    if (node.tagName === 'POLYLINE' && node.getAttribute('points')) foundSparkPolyline = true;
    if (node.tagName === 'BUTTON' && node.textContent) buttonsByText.set(node.textContent, node);
  });
  assert.equal(foundSparkPolyline, true, 'MCP App must render SVG sparkline polyline');
  assert.ok(buttonsByText.has('+15m'), 'MCP App must render Snooze +15m button');
  assert.ok(buttonsByText.has('Pause'), 'MCP App must render Pause button');
  assert.ok(buttonsByText.has('Resume now'), 'MCP App must render Resume now button');

  // Clicking Snooze +15m invokes tools/call(update_task, { conversationId, snoozeMinutes: 15 }) via postMessage!
  buttonsByText.get('+15m').click();
  const snoozeCall = postedToHost.find(m => m.method === 'tools/call' && m.params?.name === 'update_task');
  assert.ok(snoozeCall, 'Clicking +15m must invoke update_task via postMessage tools/call');
  assert.equal(snoozeCall.params.arguments.conversationId, CONV_1);
  assert.equal(snoozeCall.params.arguments.snoozeMinutes, 15);
});

// ---------------------------------------------------------------------------
// 2. Auto-Discovery & Bulk Queueing via ConversationService/ListConversations
// ---------------------------------------------------------------------------
test('v4 Item 2: ConversationService/ListConversations discovery detects quota-limited background chats and supports bulk queueing across sidecar, MCP, CLI & sidebar', async () => {
  // 2a. host_bridge.listConversations sends exact Connect headers & normalizes response
  const fetchCalls = [];
  const fakeFetch = async (url, init) => {
    fetchCalls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(
      JSON.stringify({
        conversations: [
          {
            id: CONV_1,
            metadata: { projectId: 'proj-a', createTime: '2026-12-01T10:00:00Z' },
            annotations: { title: 'Backend migration', pinned: true },
            state: { summary: 'Auto summary', runState: 'RUN_STATE_IDLE', updateTime: '2026-12-01T12:00:00Z' },
          },
          { id: 'not-a-uuid', state: {} },
        ],
        nextPageToken: 'tok-2',
      }),
      { status: 200 },
    );
  };
  const lsRes = await listConversations({
    pageSize: 250, // clamped to 100
    projectId: 'proj-a',
    env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:5387', ANTIGRAVITY_CSRF_TOKEN: 'csrf-secret' },
    fetchImpl: fakeFetch,
  });
  assert.equal(lsRes.ok, true);
  assert.equal(lsRes.conversations.length, 1);
  assert.equal(lsRes.conversations[0].title, 'Backend migration');
  assert.equal(lsRes.nextPageToken, 'tok-2');
  assert.equal(fetchCalls[0].url, 'http://127.0.0.1:5387/product.v1.ConversationService/ListConversations');
  assert.equal(fetchCalls[0].init.headers['Connect-Protocol-Version'], '1');
  assert.equal(fetchCalls[0].init.headers['x-antigravity-csrf-token'], 'csrf-secret');
  assert.equal(fetchCalls[0].body.pageSize, 100);

  // Unavailable LS degrades cleanly without throwing
  const noLs = await listConversations({ env: {}, fetchImpl: fakeFetch });
  assert.equal(noLs.ok, false);
  assert.deepEqual(noLs.conversations, []);

  // 2b. End-to-end discovery with real SQLite DB + Stop hook + running chat exclusion + bulk arming
  const stateDir = mkdtempSync(join(tmpdir(), 'qar-v4-disc-st-'));
  const convDir = mkdtempSync(join(tmpdir(), 'qar-v4-disc-db-'));
  const T0 = Date.now();
  const RESET_5H = T0 + 2 * 3600_000;
  try {
    // CONV_1 has a quota error recorded in its local SQLite DB
    const db1 = new DatabaseSync(join(convDir, `${CONV_1}.db`));
    db1.exec(`
      CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, metadata blob, step_payload blob, step_format integer NOT NULL DEFAULT 0);
      CREATE TABLE gen_metadata (idx integer PRIMARY KEY, data blob);
    `);
    db1.prepare('INSERT INTO steps (idx, step_type, status, step_payload, step_format) VALUES (?, ?, ?, ?, ?)')
      .run(1, 14, 3, pbBytes(19, pbBytes(2, 'Migrate billing tables')), 0);
    // gen_metadata: field 1 -> submsg { field 21: model, field 17: retry { field 3: quota error } }
    const genBlob = pbBytes(1, Buffer.concat([
      pbBytes(21, 'Gemini 4 Neon'),
      pbBytes(17, pbBytes(3, 'RESOURCE_EXHAUSTED: You have reached your 5-hour quota limit. Resets in 2h 0m.')),
    ]));
    db1.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(1, genBlob);
    db1.close();

    // CONV_2 has a quota error recorded via race-free Stop hook per-conversation file!
    writeHookEvent(stateDir, {
      eventType: 'quota_error',
      conversationId: CONV_2,
      kind: 'quota_exhausted',
      diagnostic: '5-hour quota exceeded',
      modelName: 'Claude Opus 4.6',
      recordedAtMs: T0 - 30_000,
    });

    const groups = normalizeQuotaGroups([
      { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }] },
      { displayName: 'Claude & GPT Models', buckets: [{ window: '5h', remainingFraction: 0, resetTime: new Date(RESET_5H).toISOString() }] },
    ]);
    const env = { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: stateDir };
    const reader = createConversationReader({ stateDir, conversationDirs: [convDir] });

    const runtime = createSidecarRuntime({
      env,
      conversationReader: reader,
      quotaTracker: {
        getSnapshot: async () => ({ groups, cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
        getCached: () => ({ groups, cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
        observeRendererQuota: () => {},
        flushHistory: () => {},
      },
      listConversations: async () => ({
        ok: true,
        source: 'conversation_service',
        nextPageToken: '',
        conversations: [
          { conversationId: CONV_3, projectId: 'p1', title: 'Healthy Idle Chat', runState: 'RUN_STATE_IDLE', updateTimeMs: T0 - 1000 },
          { conversationId: CONV_4, projectId: 'p1', title: 'Currently Running', runState: 'RUN_STATE_RUNNING', updateTimeMs: T0 - 500 },
          { conversationId: CONV_1, projectId: 'p1', title: 'DB Quota Hit Chat', runState: 'RUN_STATE_IDLE', updateTimeMs: T0 - 60_000 },
          { conversationId: CONV_2, projectId: 'p1', title: 'Hook Quota Hit Chat', runState: 'RUN_STATE_IDLE', updateTimeMs: T0 - 30_000 },
        ],
      }),
      getConversationMeta: async id => ({ projectId: 'p1', title: `Chat ${id.slice(0, 4)}`, runState: 'RUN_STATE_IDLE' }),
      sendMessage: async () => ({ ok: true }),
      desktopNotifyImpl: async () => true,
      wakeLock: { setActive: () => {}, isActive: () => false, getStatus: () => ({ active: false }), dispose: () => {} },
    });

    const control = await runtime.startControlServer();
    const mcp = createMcpHandler({ env });
    try {
      // Discover via MCP list_conversations -> quota-limited chats sorted FIRST!
      const listRes = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_conversations', arguments: {} } });
      const disc = listRes.result.structuredContent;
      assert.equal(disc.source, 'conversation_service');
      assert.equal(disc.conversations.length, 4);
      assert.equal(disc.quotaLimitedCount, 2);
      assert.equal(disc.quotaLimitedUnarmedCount, 2);
      // First two entries must be CONV_2 and CONV_1 (quota-limited unarmed)
      assert.deepEqual(
        disc.conversations.slice(0, 2).map(c => c.conversationId).sort(),
        [CONV_1, CONV_2].sort(),
      );

      // Bulk-arm all quota-limited chats via MCP arm_all_limited!
      const bulkRes = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'arm_all_limited', arguments: { loopMode: 'until_done', maxCycles: 4 } },
      });
      assert.equal(bulkRes.result.isError, false);
      assert.equal(bulkRes.result.structuredContent.armedCount, 2);
      assert.equal(bulkRes.result.structuredContent.skippedCount, 0);

      // Running arm_all_limited a second time skips already-armed chats cleanly (idempotent!)
      const bulkAgain = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'arm_all_limited', arguments: {} },
      });
      assert.equal(bulkAgain.result.structuredContent.armedCount, 0);
      assert.equal(bulkAgain.result.structuredContent.skippedCount, 2);

      // Batch arm a background non-limited chat (CONV_3) via /api/arm-batch (skips invalid IDs & already-armed CONV_1)
      const batchRes = await runtime.discovery.armBatch([CONV_3, CONV_1, 'bad-id']);
      assert.equal(batchRes.armedCount, 1);
      assert.equal(batchRes.skippedCount, 1);
      assert.ok(runtime.scheduler.getState().tasks[CONV_3]);

      // CLI `conversations --limited --json` and `arm-all-limited --json`
      const cliConvs = await runCli(['conversations', '--limited', '--json'], { env });
      assert.equal(cliConvs.exitCode, 0);
      assert.equal(JSON.parse(cliConvs.output).conversations.length, 2);

      const cliArmAll = await runCli(['arm-all-limited', '--json'], { env });
      assert.equal(cliArmAll.exitCode, 0);
      assert.equal(JSON.parse(cliArmAll.output).skippedCount, 2);
    } finally {
      await control.close();
    }

    // Sidebar UI contains discovery controls & matching i18n keys
    const sidebarHtml = createSidebarHtml();
    for (const id of ['recent-conv-list', 'btn-arm-all-limited', 'btn-arm-selected', 'btn-refresh-convs', 'conv-filter-picker']) {
      assert.ok(sidebarHtml.includes(`id="${id}"`), `sidebar HTML must include #${id}`);
    }
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(convDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3.1 Security: Secret masking in MCP get_settings, overview, resources & CLI
// ---------------------------------------------------------------------------
test('v4 Item 3.1: webhookUrl secrets are masked across MCP tools/resources and CLI while preserving updates', async () => {
  // Unit tests for maskWebhookUrl across every provider + query/auth edge cases
  assert.equal(maskWebhookUrl(''), '');
  assert.equal(maskWebhookUrl('not-a-url'), '***');
  assert.equal(
    maskWebhookUrl('https://api.telegram.org/bot123456789:AAH_SUPER_SECRET_TOKEN_XYZ/sendMessage'),
    'https://api.telegram.org/bot***/sendMessage',
  );
  assert.equal(
    maskWebhookUrl('https://api.telegram.org/bot123456789:AAH_SUPER_SECRET_TOKEN_XYZ'),
    'https://api.telegram.org/bot***',
  );
  assert.equal(
    maskWebhookUrl('https://discord.com/api/webhooks/111222333444/secretDiscordToken999'),
    'https://discord.com/api/webhooks/***/***',
  );
  assert.equal(
    maskWebhookUrl('https://hooks.slack.com/services/T01234/B56789/SecretSlackValue'),
    'https://hooks.slack.com/services/***/***/***',
  );
  assert.equal(
    maskWebhookUrl('https://ntfy.sh/my-private-secret-topic'),
    'https://ntfy.sh/***',
  );
  assert.equal(
    maskWebhookUrl('https://user:superpass@hooks.example.com/v1/notify/secret?api_key=abc123&mode=1#frag'),
    'https://***@hooks.example.com/***?api_key=***&mode=***#***',
  );
  assert.equal(isMaskedWebhookUrl('https://api.telegram.org/bot***/sendMessage'), true);
  assert.equal(isMaskedWebhookUrl('https://discord.com/api/webhooks/***/***'), true);
  assert.equal(isMaskedWebhookUrl('https://ntfy.sh/***'), true);
  assert.equal(isMaskedWebhookUrl('https://ntfy.sh/real-topic'), false);

  // sanitizeSettings preserves existing secret if a masked placeholder is echoed back!
  const realTgUrl = 'https://api.telegram.org/bot987654:SECRET_DO_NOT_LEAK/sendMessage';
  const sWithSecret = sanitizeSettings({ webhookUrl: realTgUrl }, DEFAULT_SETTINGS);
  assert.equal(sWithSecret.webhookUrl, realTgUrl);
  const sAfterEcho = sanitizeSettings({ webhookUrl: maskWebhookUrl(realTgUrl) }, sWithSecret);
  assert.equal(sAfterEcho.webhookUrl, realTgUrl, 'echoing masked URL must preserve real stored secret');
  const sCleared = sanitizeSettings({ webhookUrl: '' }, sWithSecret);
  assert.equal(sCleared.webhookUrl, '', 'empty string must still clear webhookUrl');

  // End-to-end MCP + CLI check: secret NEVER appears in get_settings, update_settings, get_quota_status, open_dashboard, auto-resume://status, or CLI!
  const dir = mkdtempSync(join(tmpdir(), 'qar-v4-mask-'));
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
    listConversations: async () => ({ ok: false, source: 'unavailable', conversations: [], nextPageToken: '' }),
    sendMessage: async () => ({ ok: true }),
    desktopNotifyImpl: async () => true,
    wakeLock: { setActive: () => {}, isActive: () => false, getStatus: () => ({ active: false }), dispose: () => {} },
  });

  const control = await runtime.startControlServer();
  const mcp = createMcpHandler({ env });
  try {
    // 1. Update webhookUrl via MCP -> response is masked, disk holds real URL
    const upd = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'update_settings', arguments: { webhookEnabled: true, webhookUrl: realTgUrl } },
    });
    assert.equal(upd.result.isError, false);
    assert.equal(upd.result.content[0].text.includes('SECRET_DO_NOT_LEAK'), false);
    assert.equal(upd.result.structuredContent.webhookUrl, 'https://api.telegram.org/bot***/sendMessage');
    assert.equal(upd.result.structuredContent.webhookUrlConfigured, true);
    assert.equal(runtime.settingsStore.read().webhookUrl, realTgUrl, 'stored settings must retain real URL');

    // 2. get_settings, get_quota_status, open_dashboard, auto-resume://status all mask webhookUrl
    const gs = await mcp.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_settings', arguments: {} } });
    assert.equal(gs.result.content[0].text.includes('SECRET_DO_NOT_LEAK'), false);
    assert.equal(gs.result.structuredContent.webhookUrl, 'https://api.telegram.org/bot***/sendMessage');

    const qs = await mcp.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_quota_status', arguments: {} } });
    assert.equal(qs.result.content[0].text.includes('SECRET_DO_NOT_LEAK'), false);
    assert.equal(qs.result.structuredContent.settings.webhookUrl, 'https://api.telegram.org/bot***/sendMessage');

    const od = await mcp.handleMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'open_dashboard', arguments: {} } });
    assert.equal(od.result.content[0].text.includes('SECRET_DO_NOT_LEAK'), false);

    const resStatus = await mcp.handleMessage({ jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: 'auto-resume://status' } });
    assert.equal(resStatus.result.contents[0].text.includes('SECRET_DO_NOT_LEAK'), false);

    // 3. Updating another setting OR echoing masked URL preserves the real secret!
    await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'update_settings', arguments: { webhookUrl: 'https://api.telegram.org/bot***/sendMessage', resetBufferSec: 20 } },
    });
    assert.equal(runtime.settingsStore.read().webhookUrl, realTgUrl);
    assert.equal(runtime.settingsStore.read().resetBufferSec, 20);

    // 4. CLI settings get & status --json also mask webhookUrl
    const cliSettings = await runCli(['settings', 'get'], { env });
    assert.equal(cliSettings.output.includes('SECRET_DO_NOT_LEAK'), false);
    assert.equal(JSON.parse(cliSettings.output).webhookUrl, 'https://api.telegram.org/bot***/sendMessage');

    const cliStatus = await runCli(['status', '--json'], { env });
    assert.equal(cliStatus.output.includes('SECRET_DO_NOT_LEAK'), false);
  } finally {
    await control.close();
  }

  // Offline MCP get_settings also masks secret
  const offGs = await mcp.handleMessage({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'get_settings', arguments: {} } });
  assert.equal(offGs.result.content[0].text.includes('SECRET_DO_NOT_LEAK'), false);
  assert.equal(offGs.result.structuredContent.webhookUrl, 'https://api.telegram.org/bot***/sendMessage');

  rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 3.2 Concurrency: Parallel Stop / PreInvocation hooks are completely race-free
// ---------------------------------------------------------------------------
test('v4 Item 3.2: Parallel Stop and PreInvocation hooks lose zero events, prevent path traversal, and stay backward-compatible with legacy files', async () => {
  // Path traversal protection
  const traversalKey = safeStateKey('../../etc/passwd');
  assert.equal(traversalKey.includes('..'), false);
  assert.equal(traversalKey.includes('/'), false);
  assert.ok(traversalKey.startsWith('h_'));
  assert.equal(safeStateKey(CONV_1), CONV_1);

  const stateDir = mkdtempSync(join(tmpdir(), 'qar-v4-race-'));
  const stopHookPath = join(process.cwd(), 'scripts', 'quota-hook.mjs');
  const preHookPath = join(process.cwd(), 'scripts', 'pre-invocation-hook.mjs');
  const spawnHook = (scriptPath, payload) =>
    new Promise((resolve, reject) => {
      const child = execFile(process.execPath, [scriptPath], {
        env: { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: stateDir },
      });
      let out = '';
      child.stdout.on('data', d => { out += d; });
      child.stdin.end(JSON.stringify(payload));
      child.on('error', reject);
      child.on('close', code => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}`))));
    });

  try {
    // 1. Fire 8 concurrent Stop hooks across 8 distinct conversations simultaneously!
    const convIds = Array.from({ length: 8 }, (_, i) => `${i + 1}1111111-1111-4111-8111-11111111111${i}`);
    await Promise.all(
      convIds.map((id, i) =>
        spawnHook(stopHookPath, {
          conversationId: id,
          terminationReason: 'ERROR',
          error: `RESOURCE_EXHAUSTED: You have reached your 5-hour quota limit. Resets in ${i + 1}h 0m.`,
          modelName: 'Gemini 4 Neon',
          lastUserInput: `Parallel task #${i}`,
          workspacePaths: [`/workspace/proj-${i}`],
        }),
      ),
    );

    const reader = createConversationReader({ stateDir, conversationDirs: [] });
    const events = reader.readHookEvents();
    assert.equal(events.length, 8, 'all 8 concurrent Stop hook events must be recorded without loss');
    for (let i = 0; i < convIds.length; i++) {
      const ctx = reader.readConversationContext(convIds[i]);
      assert.equal(ctx?.lastUserInput, `Parallel task #${i}`);
      assert.deepEqual(ctx?.workspacePaths, [`/workspace/proj-${i}`]);
    }
    assert.equal(readdirSync(getHookEventsDir(stateDir)).filter(f => f.endsWith('.json')).length, 8);
    assert.equal(readdirSync(getConversationContextDir(stateDir)).filter(f => f.endsWith('.json')).length, 8);

    // 2. Fire 6 concurrent PreInvocation hooks simultaneously!
    const T0 = Date.now();
    writeFileSync(
      join(stateDir, 'quota_snapshot.json'),
      JSON.stringify({
        updatedAtMs: T0,
        groups: [
          {
            displayName: 'Gemini Models',
            shortName: 'Gemini',
            modelsInGroup: ['gemini 4 neon'],
            buckets: [{ window: '5h', remainingPct: 3, remainingFraction: 0.03, exhausted: false, resetAtMs: T0 + 3600_000 }],
          },
        ],
      }),
    );
    const preIds = convIds.slice(0, 6);
    const preOuts = await Promise.all(
      preIds.map(id => spawnHook(preHookPath, { conversationId: id, modelName: 'Gemini 4 Neon' })),
    );
    for (const rawOut of preOuts) {
      const parsed = JSON.parse(rawOut.trim());
      assert.equal(parsed.injectSteps.length, 1);
    }
    assert.equal(readdirSync(getCheckpointStateDir(stateDir)).filter(f => f.endsWith('.json')).length, 6);
    for (const id of preIds) {
      assert.ok(readCheckpointStateEntry(stateDir, id)?.sentAtMs > 0);
    }

    // 3. Backward-compatible reading of legacy monolithic hook_events.json, conversation_context.json, checkpoint_state.json
    const legacyId = '99999999-9999-4999-8999-999999999999';
    writeFileSync(
      join(stateDir, 'hook_events.json'),
      JSON.stringify({
        updatedAtMs: T0,
        events: [{ eventType: 'quota_error', conversationId: legacyId, kind: 'quota_exhausted', recordedAtMs: T0 - 1000 }],
      }),
    );
    writeFileSync(
      join(stateDir, 'conversation_context.json'),
      JSON.stringify({
        updatedAtMs: T0,
        conversations: { [legacyId]: { conversationId: legacyId, lastUserInput: 'Legacy task', workspacePaths: ['/legacy'] } },
      }),
    );
    writeFileSync(
      join(stateDir, 'checkpoint_state.json'),
      JSON.stringify({
        updatedAtMs: T0,
        entries: { [legacyId]: { resetKey: 'k', tier: 'low', sentAtMs: T0 - 500 } },
      }),
    );
    assert.ok(reader.readHookEvents().some(e => e.conversationId === legacyId), 'must still read legacy hook_events.json');
    assert.equal(reader.readConversationContext(legacyId)?.lastUserInput, 'Legacy task');
    assert.equal(readCheckpointStateEntry(stateDir, legacyId)?.tier, 'low');

    // 4. Out-of-order / earlier-timestamp concurrent hook event is NOT dropped by scheduler ingestion!
    let clock = T0 + 10_000;
    let fakeEvents = [
      { eventType: 'quota_error', conversationId: CONV_2, kind: 'quota_exhausted', diagnostic: 'limit', recordedAtMs: T0 + 5000 },
    ];
    const sched = createResumeScheduler({
      quotaTracker: {
        getSnapshot: async () => ({ groups: [], cloudPaygo: false, fetchedAtMs: clock, source: 'none' }),
        getCached: () => ({ groups: [], cloudPaygo: false, fetchedAtMs: clock, source: 'none' }),
      },
      settingsStore: createSettingsStore({ filePath: join(stateDir, 'settings-ooo.json') }),
      conversationReader: { inspectLocal: () => null, readHookEvents: () => fakeEvents, readConversationContext: () => null },
      sendMessage: async () => ({ ok: true }),
      stateFilePath: join(stateDir, 'state-ooo.json'),
      now: () => clock,
    });
    sched.getState().dismissedErrors = {};
    // Tick 1 ingests CONV_2 at recordedAtMs = T0 + 5000
    await sched.tick();
    assert.ok(sched.getObservedQuotaHits().has(CONV_2));
    // Tick 2: CONV_1 finished writing slightly later with recordedAtMs = T0 + 4990 (< T0 + 5000)!
    fakeEvents = [
      ...fakeEvents,
      { eventType: 'quota_error', conversationId: CONV_1, kind: 'quota_exhausted', diagnostic: 'limit', recordedAtMs: T0 + 4990 },
    ];
    await sched.tick();
    assert.ok(sched.getObservedQuotaHits().has(CONV_1), 'per-conversation hook tracking must not drop out-of-order concurrent event');

    // 5. Pruning trims oldest .json files and leaves .tmp files untouched
    const pruneDir = join(stateDir, 'prune_test');
    mkdirSync(pruneDir, { recursive: true });
    for (let i = 0; i < 5; i++) {
      writeFileSync(join(pruneDir, `f${i}.json`), JSON.stringify({ i }));
    }
    writeFileSync(join(pruneDir, 'inflight.tmp'), '{}');
    pruneOldJsonFilesSync(pruneDir, 2);
    assert.equal(readdirSync(pruneDir).filter(f => f.endsWith('.json')).length, 2);
    assert.equal(existsSync(join(pruneDir, 'inflight.tmp')), true);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3.3 Wake Lock: Single long-lived event-driven Windows worker (no 30s spawns)
// ---------------------------------------------------------------------------
test('v4 Item 3.3: Windows Wake Lock combines PowerModeChanged + SetThreadExecutionState in a single worker with zero periodic spawns', async () => {
  const cmd = buildWakeLockCommand({ platform: 'win32', acOnly: true });
  assert.equal(cmd.command, 'powershell.exe');
  const decoded = Buffer.from(cmd.args[cmd.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
  assert.ok(decoded.includes('PowerModeChanged'));
  assert.ok(decoded.includes('GetSystemPowerStatus'));
  assert.ok(decoded.includes('SetThreadExecutionState'));
  assert.ok(decoded.includes('2147483649'));
  assert.ok(decoded.includes('2147483648'));
  assert.deepEqual(cmd.options.stdio, ['pipe', 'pipe', 'ignore']);

  assert.deepEqual(parseWinWorkerLine('POWER:ONLINE LOCK:1'), { onAc: true, locked: true });
  assert.deepEqual(parseWinWorkerLine('POWER:OFFLINE LOCK:0'), { onAc: false, locked: false });
  assert.deepEqual(parseWinWorkerLine('POWER:UNKNOWN LOCK:1'), { onAc: null, locked: true });
  assert.equal(parseWinWorkerLine('garbage'), null);

  // Mock Windows worker verifies single-process lifecycle across AC/battery transitions and mode toggles
  const spawned = [];
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.writes = [];
    child.stdin = {
      destroyed: false,
      write: data => { child.writes.push(String(data)); },
      end: () => { child.stdin.destroyed = true; },
      on: () => {},
    };
    child.kill = () => { child.killed = true; };
    child.unref = () => {};
    spawned.push(child);
    return child;
  };

  const lock = createWakeLock({
    platform: 'win32',
    spawnImpl: fakeSpawn,
    batteryPollMs: 50, // even with tiny poll interval, win32 event worker must NOT spawn extra processes!
  });

  assert.equal(lock.getStatus().mode, 'win32_event_worker');
  lock.setActive(true, { acOnly: true });
  assert.equal(spawned.length, 1);

  // Worker reports AC online -> lock active
  spawned[0].stdout.emit('data', 'POWER:ONLINE LOCK:1\n');
  assert.equal(lock.isActive(), true);
  assert.equal(lock.getStatus().onAc, true);
  assert.equal(lock.getStatus().releasedForBattery, false);

  // Repeated setActive ticks & waiting past batteryPollMs must NOT spawn another process!
  lock.setActive(true, { acOnly: true });
  await new Promise(r => setTimeout(r, 120));
  lock.setActive(true, { acOnly: true });
  assert.equal(spawned.length, 1, 'must never spawn periodic powershell.exe processes on Windows');

  // PowerModeChanged unplug -> worker emits POWER:OFFLINE LOCK:0 -> active becomes false without killing worker!
  spawned[0].stdout.emit('data', 'POWER:OFFLINE LOCK:0\n');
  assert.equal(lock.isActive(), false);
  assert.equal(lock.getStatus().onAc, false);
  assert.equal(lock.getStatus().releasedForBattery, true);
  assert.equal(spawned[0].stdin.destroyed, false, 'worker stays alive listening for AC plug-in');

  // PowerModeChanged plug-in -> worker emits POWER:ONLINE LOCK:1 -> active immediately becomes true!
  spawned[0].stdout.emit('data', 'POWER:ONLINE LOCK:1\n');
  assert.equal(lock.isActive(), true);
  assert.equal(lock.getStatus().releasedForBattery, false);
  assert.equal(spawned.length, 1);

  // Toggling acOnly=false sends AC_ONLY=0 over stdin (zero respawn!)
  lock.setActive(true, { acOnly: false });
  assert.ok(spawned[0].writes.includes('AC_ONLY=0\n'));
  assert.equal(spawned.length, 1);

  // Switching back to acOnly=true sends AC_ONLY=1 over stdin (zero respawn!)
  lock.setActive(true, { acOnly: true });
  assert.ok(spawned[0].writes.includes('AC_ONLY=1\n'));
  assert.equal(spawned.length, 1);

  // Disabling ends stdin cleanly
  lock.setActive(false);
  assert.equal(spawned[0].stdin.destroyed, true);
  assert.equal(lock.isActive(), false);
  lock.dispose();
});

// ---------------------------------------------------------------------------
// 3.4 Decomposition: Verify modular split and size reduction
// ---------------------------------------------------------------------------
test('v4 Item 3.4: resume_scheduler.mjs and cdp/widget_runtime.mjs are cleanly decomposed into logical submodules', () => {
  const root = process.cwd();
  const expectedFiles = [
    'sidecars/quota_auto_resume/hook_store.mjs',
    'sidecars/quota_auto_resume/scheduler_tasks.mjs',
    'sidecars/quota_auto_resume/scheduler_signals.mjs',
    'sidecars/quota_auto_resume/scheduler_execution.mjs',
    'sidecars/quota_auto_resume/scheduler_views.mjs',
    'sidecars/quota_auto_resume/conversation_discovery.mjs',
    'sidecars/quota_auto_resume/mcp_app_ui.mjs',
    'sidecars/quota_auto_resume/cdp/widget_renderer.mjs',
    'sidecars/quota_auto_resume/cdp/widget_observer.mjs',
  ];
  for (const rel of expectedFiles) {
    assert.ok(existsSync(join(root, rel)), `expected decomposed module: ${rel}`);
  }

  const schedLines = readFileSync(join(root, 'sidecars/quota_auto_resume/resume_scheduler.mjs'), 'utf8').split(/\r?\n/).length;
  const runtimeLines = readFileSync(join(root, 'sidecars/quota_auto_resume/cdp/widget_runtime.mjs'), 'utf8').split(/\r?\n/).length;
  assert.ok(schedLines < 650, `resume_scheduler.mjs should be decomposed (<650 lines), got ${schedLines}`);
  assert.ok(runtimeLines < 450, `cdp/widget_runtime.mjs should be decomposed (<450 lines), got ${runtimeLines}`);
});

test('v4 Edge Cases: MCP App read-only surface & list_conversations-only view, discovery local fallback, and real Windows wake worker', async () => {
  // 1. MCP App read-only surface (no serverTools capability) + list_conversations-only view
  const html = createMcpAppHtml();
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/);
  const shellEl = makeFakeElement('div');
  const docEl = makeFakeElement('html');
  const posted = [];
  const hostWin = { postMessage: m => posted.push(m) };
  const listeners = [];
  const fakeWin = { parent: hostWin, addEventListener: (ev, fn) => { if (ev === 'message') listeners.push(fn); } };
  const fakeDoc = {
    hidden: false,
    documentElement: docEl,
    getElementById: id => (id === 'app-shell' ? shellEl : null),
    createElement: tag => makeFakeElement(tag),
    createElementNS: (ns, tag) => makeFakeElement(tag, ns),
    querySelectorAll: () => [],
  };
  const deliver = data => { for (const fn of listeners) fn({ data, source: hostWin }); };
  new Function('window', 'document', 'navigator', 'ResizeObserver', 'setInterval', scriptMatch[1])(
    fakeWin,
    fakeDoc,
    { language: 'en-US' },
    undefined,
    () => 1,
  );
  const initReq = posted.find(m => m.method === 'ui/initialize');
  deliver({
    jsonrpc: '2.0',
    id: initReq.id,
    result: { hostCapabilities: {}, hostContext: { theme: 'dark', locale: 'en-US' } },
  });
  await new Promise(r => setTimeout(r, 10));
  deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: {
      isError: false,
      structuredContent: {
        conversations: [{ conversationId: CONV_1, title: 'Background Limited Chat', hasQuotaError: true, isArmed: false }],
        quotaLimitedCount: 1,
        quotaLimitedUnarmedCount: 1,
      },
    },
  });
  const texts = [];
  walkTree(shellEl, n => { if (n.textContent) texts.push(n.textContent); });
  assert.ok(texts.some(t => t.includes('Read-only preview')), 'read-only surface must display read-only notice');
  assert.ok(texts.some(t => t.includes('Background Limited Chat')));
  assert.equal(texts.some(t => t.includes('No subscription quota groups')), false, 'list_conversations-only view must not render empty quota box');

  // 2. Discovery local fallback surfaces Stop-hook quota-limited chat even when ListConversations is unavailable
  const dir = mkdtempSync(join(tmpdir(), 'qar-v4-fallback-'));
  try {
    writeHookEvent(dir, {
      eventType: 'quota_error',
      conversationId: CONV_2,
      kind: 'quota_exhausted',
      diagnostic: '5h quota exhausted',
      recordedAtMs: Date.now() - 5000,
    });
    const reader = createConversationReader({ stateDir: dir, conversationDirs: [] });
    const disc = createConversationDiscovery({
      listConversations: async () => ({ ok: false, source: 'unavailable', conversations: [], nextPageToken: '' }),
      conversationReader: reader,
      quotaTracker: { getCached: () => ({ groups: [] }) },
      getState: () => ({ tasks: {} }),
      arm: async () => ({}),
    });
    const res = await disc.discoverConversations({ limit: 10 });
    assert.equal(res.source, 'local_fallback');
    assert.equal(res.conversations.length, 1);
    assert.equal(res.conversations[0].conversationId, CONV_2);
    assert.equal(res.conversations[0].hasQuotaError, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // 3. Real Windows PowerShell single-worker smoke test (runs on Windows CI / local Windows)
  if (process.platform === 'win32') {
    const realLock = createWakeLock({ platform: 'win32' });
    try {
      realLock.setActive(true, { acOnly: true });
      const onAc = await realLock.refreshPowerState();
      assert.equal(realLock.getStatus().mode, 'win32_event_worker');
      assert.ok(onAc === true || onAc === false || onAc === null);
      if (onAc !== false) {
        assert.equal(realLock.isActive(), true);
      }
    } finally {
      realLock.dispose();
      assert.equal(realLock.isActive(), false);
    }
  }
});

test('v4 Security & Concurrency Regressions: secret-masking bypasses, Windows reserved keys, same-ID hook contention, discovery freshness, cross-project batch, MCP App handshake ordering & Windows -MTA backoff', async () => {
  // 1. Secret masking must NEVER be bypassed by partial *** in query/path/hash, and must mask bare query tokens
  const bypass1 = maskWebhookUrl('https://api.telegram.org/bot123456:REAL_TG_SECRET/sendMessage?debug=***');
  assert.equal(bypass1.includes('REAL_TG_SECRET'), false);
  assert.equal(bypass1, 'https://api.telegram.org/bot***/sendMessage?debug=***');

  const bypass2 = maskWebhookUrl('https://user:REAL_PASS@example.com/***');
  assert.equal(bypass2.includes('REAL_PASS'), false);
  assert.equal(bypass2, 'https://***@example.com/***');

  const bypass3 = maskWebhookUrl('https://discord.com/api/webhooks/111222/REAL_DISCORD_SECRET#***');
  assert.equal(bypass3.includes('REAL_DISCORD_SECRET'), false);
  assert.equal(bypass3, 'https://discord.com/api/webhooks/***/***#***');

  const bareQuery = maskWebhookUrl('https://hooks.example.com/notify?MY_RAW_API_KEY_SECRET');
  assert.equal(bareQuery.includes('MY_RAW_API_KEY_SECRET'), false);
  assert.equal(bareQuery, 'https://hooks.example.com/***?***');
  assert.equal(maskWebhookUrl(bareQuery), bareQuery, 'maskWebhookUrl must be idempotent');

  // Real URL that happens to include *** in a non-secret query param must NOT be rejected by sanitizeSettings
  const newRealUrl = 'https://api.telegram.org/bot999888:BRAND_NEW_SECRET/sendMessage?tag=***';
  assert.equal(isMaskedWebhookUrl(newRealUrl), false);
  assert.equal(isMaskedWebhookUrl(bypass1), true);
  const prevSettings = sanitizeSettings({ webhookUrl: 'https://ntfy.sh/old-secret' }, DEFAULT_SETTINGS);
  const updatedSettings = sanitizeSettings({ webhookUrl: newRealUrl }, prevSettings);
  assert.equal(updatedSettings.webhookUrl, newRealUrl);

  // 2. Windows reserved device names must be hashed by safeStateKey
  for (const reserved of ['CON', 'con', 'PRN', 'AUX', 'NUL', 'COM1', 'LPT9']) {
    const key = safeStateKey(reserved);
    assert.ok(key.startsWith('h_'), `reserved name ${reserved} must be hashed, got ${key}`);
  }

  // 3. Same-conversationId concurrent Stop hook writes (6 processes racing on the same file)
  const dir = mkdtempSync(join(tmpdir(), 'qar-v4-reg-'));
  const stopHookPath = join(process.cwd(), 'scripts', 'quota-hook.mjs');
  const spawnStop = payload =>
    new Promise((resolve, reject) => {
      const child = execFile(process.execPath, [stopHookPath], {
        env: { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: dir },
      });
      let out = '';
      child.stdout.on('data', d => { out += d; });
      child.stdin.end(JSON.stringify(payload));
      child.on('error', reject);
      child.on('close', code => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}`))));
    });

  try {
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        spawnStop({
          conversationId: CONV_1,
          terminationReason: 'ERROR',
          error: `429 Too Many Requests: Your quota will reset after ${i + 1}h0m0s.`,
          modelName: 'Gemini 4 Neon',
          lastUserInput: `Same-conv race #${i}`,
          workspacePaths: ['/ws/shared'],
        }),
      ),
    );
    const savedSame = JSON.parse(readFileSync(join(dir, 'hook_events', `${CONV_1}.json`), 'utf8'));
    assert.equal(savedSame.conversationId, CONV_1);
    assert.equal(savedSame.eventType, 'quota_error');

    // 4. Discovery & armAllQuotaLimited on Stop-hook 429 BEFORE tick() (group > 0%) arms WAITING, not standby!
    //    AND normal_stop clears stale quota hit so completed background chat is NOT falsely armed!
    const T0 = Date.now();
    const RESET_429 = T0 + 90 * 60_000;
    const discDir = mkdtempSync(join(tmpdir(), 'qar-v4-reg-disc-'));
    try {
      // CONV_2 has a Stop-hook 429 individual limit while LS group still has 60% remaining
      writeHookEvent(discDir, {
        eventType: 'quota_error',
        conversationId: CONV_2,
        kind: 'rate_limited',
        diagnostic: '429 rate limit resets in 1h 30m',
        parsedResetAtMs: RESET_429,
        windowHint: '5h',
        modelName: 'Gemini 4 Neon',
        recordedAtMs: T0 - 15_000,
      });
      // CONV_3 previously hit quota in observedQuotaHits, then finished cleanly with normal_stop!
      writeHookEvent(discDir, {
        eventType: 'normal_stop',
        conversationId: CONV_3,
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: true,
        recordedAtMs: T0 - 5_000,
      });

      const healthyGroups = normalizeQuotaGroups([
        { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.6, resetTime: new Date(T0 + 3 * 3600_000).toISOString() }] },
      ]);
      const seenPageSizes = [];
      const env = { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: discDir };
      const runtime = createSidecarRuntime({
        env,
        conversationReader: createConversationReader({ stateDir: discDir, conversationDirs: [] }),
        quotaTracker: {
          getSnapshot: async () => ({ groups: healthyGroups, cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
          getCached: () => ({ groups: healthyGroups, cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
          observeRendererQuota: () => {},
          flushHistory: () => {},
        },
        listConversations: async opts => {
          seenPageSizes.push(opts.pageSize);
          const all = [
            { conversationId: CONV_2, projectId: 'proj-B', title: '429 Limited Background', runState: 'RUN_STATE_IDLE', updateTimeMs: T0 - 15_000 },
            { conversationId: CONV_3, projectId: 'proj-B', title: 'Completed After Limit', runState: 'RUN_STATE_IDLE', updateTimeMs: T0 - 5_000 },
            { conversationId: CONV_4, projectId: 'proj-B', title: 'Cross-Project Chat', runState: 'RUN_STATE_IDLE', updateTimeMs: T0 - 2_000 },
          ];
          const filtered = opts.projectId ? all.filter(c => c.projectId === opts.projectId) : all;
          return { ok: true, source: 'conversation_service', conversations: filtered, nextPageToken: '' };
        },
        getConversationMeta: async () => null,
        sendMessage: async () => ({ ok: true }),
        desktopNotifyImpl: async () => true,
        wakeLock: { setActive: () => {}, isActive: () => false, getStatus: () => ({ active: false }), dispose: () => {} },
      });

      // Seed stale observed quota hit on CONV_3 BEFORE normal_stop is ingested
      await runtime.scheduler.observeQuotaHit(CONV_3, {
        kind: 'quota_exhausted',
        diagnostic: 'old 5h limit',
        recordedAtMs: T0 - 60_000,
      });
      assert.ok(runtime.scheduler.getObservedQuotaHits().has(CONV_3));

      // Without calling scheduler.tick() first, run armAllQuotaLimited!
      const bulkRes = await runtime.discovery.armAllQuotaLimited({ limit: 10 });
      assert.equal(seenPageSizes[0], 50, 'onlyQuotaLimited must expand pageSize to >= 50 so limited chats are not truncated');
      assert.equal(bulkRes.armedCount, 1, 'only CONV_2 should be armed (CONV_3 completed via normal_stop)');
      const armed2 = runtime.scheduler.getState().tasks[CONV_2];
      assert.equal(armed2.status, 'waiting', 'Stop-hook 429 chat must enter waiting immediately, not standby');
      assert.equal(armed2.quotaLimitReached, true);
      assert.equal(armed2.targetResetAtMs, RESET_429);
      assert.equal(runtime.scheduler.getObservedQuotaHits().has(CONV_3), false, 'normal_stop must clear stale observedQuotaHits');

      // Cross-project /api/arm-batch via mock sidebar panel (panel open on proj-A, selected chat is in proj-B!)
      const envWithToken = { ...env, ANTIGRAVITY_SIDECAR_UI_TOKEN: 'tok' };
      const panelRuntime = createSidecarRuntime({
        env: envWithToken,
        conversationReader: createConversationReader({ stateDir: discDir, conversationDirs: [] }),
        quotaTracker: {
          getSnapshot: async () => ({ groups: healthyGroups, cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
          getCached: () => ({ groups: healthyGroups, cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
          observeRendererQuota: () => {},
          flushHistory: () => {},
        },
        listConversations: async opts => {
          const all = [{ conversationId: CONV_4, projectId: 'proj-B', title: 'Cross-Project Chat', runState: 'RUN_STATE_IDLE', updateTimeMs: T0 - 2_000 }];
          return { ok: true, source: 'conversation_service', conversations: opts.projectId ? all.filter(c => c.projectId === opts.projectId) : all, nextPageToken: '' };
        },
        getConversationMeta: async () => null,
        sendMessage: async () => ({ ok: true }),
        desktopNotifyImpl: async () => true,
        wakeLock: { setActive: () => {}, isActive: () => false, getStatus: () => ({ active: false }), dispose: () => {} },
      });
      const panelRoutes = new Map();
      await panelRuntime.startPanel(async () => ({
        SidecarApp: class {
          constructor() {
            this.config = { conversationId: CONV_1, projectId: 'proj-A' };
          }
          page() {}
          api(route, fn) { panelRoutes.set(route, fn); }
          async run() {}
        },
      }));
      const batchRes = await panelRoutes.get('/api/arm-batch')({ conversationIds: [CONV_4] });
      assert.equal(batchRes.armedCount, 1);
      assert.equal(panelRuntime.scheduler.getState().tasks[CONV_4].projectId, 'proj-B', 'cross-project batch arm must preserve target chat projectId');
      assert.equal(panelRuntime.scheduler.getState().tasks[CONV_4].title, 'Cross-Project Chat');

      // Offline MCP list_conversations falls back to local hook_events instead of always returning empty []
      const mcpOffline = createMcpHandler({ env });
      const offList = await mcpOffline.handleMessage({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'list_conversations', arguments: { onlyQuotaLimited: true } },
      });
      assert.equal(offList.result.structuredContent.offline, true);
      assert.equal(offList.result.structuredContent.conversations.some(c => c.conversationId === CONV_2), true);
    } finally {
      rmSync(discDir, { recursive: true, force: true });
    }

    // 5. MCP App: NO premature size-changed before initialized, respects maxHeight, handles ui/resource-teardown, auto-scans empty dashboard
    const html = createMcpAppHtml();
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/);
    const shellEl = makeFakeElement('div');
    shellEl.getBoundingClientRect = () => ({ width: 500, height: 650 });
    const docEl = makeFakeElement('html');
    const posted = [];
    const hostWin = { postMessage: m => posted.push(m) };
    const listeners = [];
    const fakeWin = { parent: hostWin, addEventListener: (ev, fn) => { if (ev === 'message') listeners.push(fn); } };
    const fakeDoc = {
      hidden: false,
      documentElement: docEl,
      getElementById: id => (id === 'app-shell' ? shellEl : null),
      createElement: tag => makeFakeElement(tag),
      createElementNS: (ns, tag) => makeFakeElement(tag, ns),
      querySelectorAll: () => [],
    };
    const deliver = data => { for (const fn of listeners) fn({ data, source: hostWin }); };
    new Function('window', 'document', 'navigator', 'ResizeObserver', 'setInterval', 'clearInterval', scriptMatch[1])(
      fakeWin,
      fakeDoc,
      { language: 'en-US' },
      undefined,
      () => 1,
      () => {},
    );
    assert.equal(posted.some(m => m.method === 'ui/notifications/size-changed'), false, 'must NOT send size-changed before ui/initialize completes');
    const initReq = posted.find(m => m.method === 'ui/initialize');
    deliver({
      jsonrpc: '2.0',
      id: initReq.id,
      result: {
        hostCapabilities: { serverTools: {} },
        hostContext: { theme: 'dark', locale: 'en-US', containerDimensions: { maxHeight: 500 } },
      },
    });
    await new Promise(r => setTimeout(r, 10));
    const initIdx = posted.findIndex(m => m.method === 'ui/notifications/initialized');
    const sizeIdx = posted.findIndex(m => m.method === 'ui/notifications/size-changed');
    assert.ok(initIdx >= 0 && sizeIdx > initIdx, 'size-changed must be sent AFTER ui/notifications/initialized');
    assert.equal(posted[sizeIdx].params.height, 500, 'size-changed must respect containerDimensions.maxHeight');

    // Empty inline dashboard (no activeId, no armedTasks) auto-scans recent chats once
    deliver({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: { isError: false, structuredContent: { quotaGroups: [], armedTasks: [] } },
    });
    await new Promise(r => setTimeout(r, 10));
    assert.ok(
      posted.some(m => m.method === 'tools/call' && m.params?.name === 'list_conversations'),
      'empty inline dashboard should auto-scan recent chats once so Arm buttons appear immediately',
    );

    // ui/resource-teardown returns clean {} response
    deliver({ jsonrpc: '2.0', id: 901, method: 'ui/resource-teardown', params: {} });
    assert.ok(posted.some(m => m.id === 901 && m.result && !m.error));

    // 6. Windows Wake Lock: -MTA flag, Interlocked.Exchange, and crash-loop exponential backoff
    const winCmd = buildWakeLockCommand({ platform: 'win32', acOnly: true });
    assert.ok(winCmd.args.includes('-MTA'), 'Windows worker MUST launch PowerShell in -MTA mode so SystemEvents pumps WM_POWERBROADCAST');
    const decodedPs = Buffer.from(winCmd.args[winCmd.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
    assert.ok(decodedPs.includes('Interlocked.Exchange'), 'C# worker must use atomic Interlocked.Exchange for _forceEmit');

    let fakeNow = 1_000_000;
    let spawnCount = 0;
    const crashingSpawn = () => {
      spawnCount++;
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stdin = { destroyed: false, write: () => {}, end: () => {}, on: () => {} };
      child.kill = () => {};
      child.unref = () => {};
      // Simulate immediate startup crash (e.g. ConstrainedLanguageMode blocking Add-Type)
      queueMicrotask(() => child.emit('exit', 1));
      return child;
    };
    const backoffLock = createWakeLock({
      platform: 'win32',
      spawnImpl: crashingSpawn,
      now: () => fakeNow,
    });
    backoffLock.setActive(true, { acOnly: true });
    await new Promise(r => setTimeout(r, 10));
    assert.equal(spawnCount, 1);
    // Repeated 5s ticks during 30s backoff must NOT respawn powershell.exe!
    fakeNow += 5_000;
    backoffLock.setActive(true, { acOnly: true });
    fakeNow += 10_000;
    backoffLock.setActive(true, { acOnly: true });
    assert.equal(spawnCount, 1, 'crash backoff must prevent 5-second powershell.exe respawn loops');
    // Advancing past 30s backoff allows one retry
    fakeNow += 20_000;
    backoffLock.setActive(true, { acOnly: true });
    assert.equal(spawnCount, 2);
    backoffLock.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. Round-2 Polish Regressions: Sidebar sync & error handling, Discovery top-50,
//    MCP App empty-scan & projectId, Windows Wake Lock signal-kill backoff, README sync
// ---------------------------------------------------------------------------
test('v4 Regressions (Round 2): sidebar Recent Conversations sync + addBtn catch, discovery top-50 bubbling, MCP App empty-scan + projectId, Win wake lock code===null backoff & README sync', async () => {
  // --- 1. Sidebar render(data) syncs Recent Conversations on disarm & language switch, and addBtn catches errors ---
  const sidebarHtml = createSidebarHtml();
  const sbScriptMatch = sidebarHtml.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/);
  assert.ok(sbScriptMatch, 'sidebar HTML must contain inline script');

  const sbElements = new Map();
  const makeSbEl = (tag = 'div', id = '') => {
    const el = makeFakeElement(tag);
    el.id = id;
    el.value = '';
    el.checked = false;
    el.placeholder = '';
    el.classList = {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (this._set.has(c)) this._set.delete(c);
          else this._set.add(c);
        } else if (force) {
          this._set.add(c);
        } else {
          this._set.delete(c);
        }
      },
      contains(c) { return this._set.has(c); },
    };
    el.focus = () => {};
    el.select = () => {};
    el.clickAsync = async () => {
      if (el.disabled) return;
      el.click();
      await new Promise(r => setTimeout(r, 20));
    };
    return el;
  };
  const getSbEl = id => {
    if (!sbElements.has(id)) sbElements.set(id, makeSbEl('div', id));
    return sbElements.get(id);
  };

  let overviewState = {
    settings: { language: 'en', customPromptPresets: [], widget: {} },
    quotaGroups: [],
    armedTasks: [
      { conversationId: CONV_1, title: 'Chat One', status: 'waiting', quotaGroupShort: 'Gemini' },
    ],
    history: [],
    stats: { totalResumed: 0, totalSavedWaitMs: 0 },
    active: { conversationId: CONV_1, isArmed: true, task: { conversationId: CONV_1, status: 'waiting' } },
  };
  let convApiCalls = 0;
  let armBehavior = 'ok'; // 'ok' | 'reject' | 'false'
  const apiFetch = async (path, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    if (path === '/api/overview') {
      return { json: async () => overviewState };
    }
    if (path === '/api/conversations') {
      convApiCalls++;
      return {
        json: async () => ({
          ok: true,
          source: 'conversation_service',
          conversations: [
            { conversationId: CONV_1, projectId: 'p1', title: 'Chat One', hasQuotaError: true, isArmed: true, updateTimeMs: Date.now() - 1000 },
            { conversationId: CONV_2, projectId: 'p2', title: 'Chat Two', hasQuotaError: true, isArmed: false, updateTimeMs: Date.now() - 2000 },
          ],
        }),
      };
    }
    if (path === '/api/disarm') {
      overviewState = {
        ...overviewState,
        armedTasks: overviewState.armedTasks.filter(t => t.conversationId !== body.conversationId),
        active: { conversationId: CONV_1, isArmed: false, task: null },
      };
      return { json: async () => ({ ok: true }) };
    }
    if (path === '/api/arm') {
      if (armBehavior === 'reject') throw new Error('network down');
      if (armBehavior === 'false') return { json: async () => ({ ok: false, error: 'invalid' }) };
      return { json: async () => ({ ok: true, task: { conversationId: body.conversationId } }) };
    }
    return { json: async () => ({ ok: true }) };
  };

  const fakeSbDoc = {
    hidden: false,
    activeElement: null,
    getElementById: id => getSbEl(id),
    querySelectorAll: () => [],
    createElement: tag => makeSbEl(tag),
    createElementNS: (_ns, tag) => makeSbEl(tag),
    addEventListener: () => {},
  };
  const fakeSbWin = {
    sidecar: {
      conversationId: CONV_1,
      projectId: 'p1',
      fetch: apiFetch,
    },
    addEventListener: () => {},
  };

  let unhandledErr = null;
  const onUnhandled = err => { unhandledErr = err; };
  process.on('unhandledRejection', onUnhandled);
  try {
    new Function(
      'window',
      'document',
      'navigator',
      'location',
      'setInterval',
      'setTimeout',
      'clearTimeout',
      sbScriptMatch[1],
    )(
      fakeSbWin,
      fakeSbDoc,
      { language: 'en-US' },
      { search: '', reload: () => {} },
      () => 1,
      (fn, ms) => setTimeout(fn, Math.min(ms || 0, 50)),
      clearTimeout,
    );
    await new Promise(r => setTimeout(r, 30));

    // Initial state: CONV_1 is Queued, CONV_2 has + Queue, Queue all quota-limited (1)
    assert.equal(convApiCalls, 1);
    assert.equal(getSbEl('btn-arm-all-limited').textContent, 'Queue all quota-limited (1)');
    const collectRecentTexts = () => {
      const out = [];
      walkTree(getSbEl('recent-conv-list'), n => { if (n.textContent) out.push(n.textContent); });
      return out;
    };
    assert.ok(collectRecentTexts().includes('Queued'));
    assert.ok(collectRecentTexts().includes('+ Queue'));

    // Click Cancel on CONV_1 in armed queue -> triggers /api/disarm + refresh() (NO /api/conversations poll!)
    let cancelBtn = null;
    walkTree(getSbEl('armed-list'), n => {
      if (n.tagName === 'BUTTON' && n.textContent === 'Cancel') cancelBtn = n;
    });
    assert.ok(cancelBtn, 'armed-list must render Cancel button');
    await cancelBtn.clickAsync();

    assert.equal(convApiCalls, 1, 'disarm must NOT require a new /api/conversations poll to sync Recent Conversations');
    assert.equal(getSbEl('btn-arm-all-limited').textContent, 'Queue all quota-limited (2)', 'arm-all count must update immediately on disarm');
    assert.equal(collectRecentTexts().includes('Queued'), false, 'Queued badge must disappear immediately after disarm');

    // Switch language to RU via overview update (simulate refresh after settings change)
    overviewState = {
      ...overviewState,
      settings: { ...overviewState.settings, language: 'ru' },
    };
    // Trigger refresh via btn-refresh-top click (calls /api/refresh-quota + refresh(), NOT /api/conversations)
    await getSbEl('btn-refresh-top').clickAsync();
    assert.equal(convApiCalls, 1);
    assert.equal(getSbEl('btn-arm-all-limited').textContent, 'Поставить все с лимитом (2)', 'language switch must immediately re-render Recent Conversations');
    assert.ok(collectRecentTexts().includes('+ В очередь'));

    // Click + В очередь when /api/arm REJECTS -> must catch cleanly, show error feedback, and re-enable button
    armBehavior = 'reject';
    let addBtn = null;
    walkTree(getSbEl('recent-conv-list'), n => {
      if (!addBtn && n.tagName === 'BUTTON' && n.textContent === '+ В очередь') addBtn = n;
    });
    assert.ok(addBtn, 'must find + В очередь button');
    await addBtn.clickAsync();
    assert.equal(unhandledErr, null, 'addBtn error must be caught without unhandledRejection');
    assert.equal(addBtn.disabled, false, 'addBtn must be re-enabled after rejection');
    assert.equal(getSbEl('conv-bulk-feedback').hidden, false);
    assert.ok(getSbEl('conv-bulk-feedback').className.includes('err'));
    assert.equal(getSbEl('conv-bulk-feedback').textContent, 'Ошибка');

    // Click + В очередь when /api/arm returns { ok: false } -> also shows error feedback cleanly
    armBehavior = 'false';
    getSbEl('conv-bulk-feedback').hidden = true;
    await addBtn.clickAsync();
    assert.equal(addBtn.disabled, false);
    assert.equal(getSbEl('conv-bulk-feedback').hidden, false);
    assert.ok(getSbEl('conv-bulk-feedback').className.includes('err'));
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }

  // --- 2. Discovery always fetches >= 50 so quota-limited chats at positions 26-50 bubble to top ---
  const seenDiscoveryPageSizes = [];
  const thirtyFifthId = '00000000-0000-4000-8000-000000000030';
  const thirtyFiveConvs = Array.from({ length: 35 }, (_, idx) => {
    const n = idx + 1;
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    return {
      conversationId: id,
      projectId: 'proj-main',
      title: `Conversation #${n}`,
      runState: 'RUN_STATE_IDLE',
      updateTimeMs: 1_700_000_000_000 - n * 1000,
    };
  });
  const top50Discovery = createConversationDiscovery({
    listConversations: async opts => {
      seenDiscoveryPageSizes.push(opts.pageSize);
      return {
        ok: true,
        source: 'conversation_service',
        conversations: thirtyFiveConvs.slice(0, opts.pageSize),
        nextPageToken: '',
      };
    },
    conversationReader: {
      readHookEvents: () => [],
      readConversationContext: () => null,
      inspectLocal: convId =>
        convId === thirtyFifthId
          ? {
              hasQuotaError: true,
              latestStepAtMs: 1_700_000_000_000 - 30_000,
              modelDisplayName: 'Gemini 4 Neon',
              quotaError: { kind: 'quota_exhausted', diagnostic: '5h limit hit', windowHint: '5h', resetAtMs: null },
            }
          : null,
    },
    quotaTracker: { getCached: () => ({ groups: [] }) },
    getState: () => ({ tasks: {} }),
    arm: async () => ({}),
  });
  const regularDisc = await top50Discovery.discoverConversations({ limit: 25, onlyQuotaLimited: false });
  assert.equal(seenDiscoveryPageSizes[0], 50, 'regular discovery (limit=25, onlyQuotaLimited=false) must fetch pageSize=50');
  assert.equal(regularDisc.conversations.length, 25);
  assert.equal(regularDisc.conversations[0].conversationId, thirtyFifthId, 'quota-limited chat at position #30 must bubble to index 0');
  assert.equal(regularDisc.conversations[0].hasQuotaError, true);
  assert.equal(regularDisc.quotaLimitedCount, 1);
  assert.equal(regularDisc.quotaLimitedUnarmedCount, 1);

  // --- 3. MCP App empty-scan wording, limitedUnarmed in list-only mode, & arm_conversation projectId ---
  const armTool = MCP_TOOLS.find(t => t.name === 'arm_conversation');
  assert.equal(armTool?.inputSchema?.properties?.projectId?.type, 'string', 'arm_conversation schema must accept optional projectId');

  // End-to-end MCP arm_conversation preserves projectId when GetConversation returns null
  const mcpDir = mkdtempSync(join(tmpdir(), 'qar-v4-r2-mcp-'));
  const mcpEnv = { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: mcpDir };
  const mcpRuntime = createSidecarRuntime({
    env: mcpEnv,
    quotaTracker: {
      getSnapshot: async () => ({ groups: [], cloudPaygo: false, fetchedAtMs: Date.now(), source: 'none' }),
      getCached: () => ({ groups: [], cloudPaygo: false, fetchedAtMs: Date.now(), source: 'none' }),
      observeRendererQuota: () => {},
      flushHistory: () => {},
    },
    conversationReader: { inspectLocal: () => null, readHookEvents: () => [], readConversationContext: () => null },
    listConversations: async () => ({ ok: true, source: 'conversation_service', conversations: [], nextPageToken: '' }),
    getConversationMeta: async () => null,
    sendMessage: async () => ({ ok: true }),
    desktopNotifyImpl: async () => true,
    wakeLock: { setActive: () => {}, isActive: () => false, getStatus: () => ({ active: false }), dispose: () => {} },
  });
  const mcpControl = await mcpRuntime.startControlServer();
  try {
    const mcp = createMcpHandler({ env: mcpEnv });
    const armRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'arm_conversation', arguments: { conversationId: CONV_4, projectId: 'proj-cross', title: 'Cross Chat' } },
    });
    assert.equal(armRes.result.isError, false);
    assert.equal(mcpRuntime.scheduler.getState().tasks[CONV_4].projectId, 'proj-cross');
  } finally {
    await mcpControl.close();
    rmSync(mcpDir, { recursive: true, force: true });
  }

  // Execute real MCP App HTML to verify noChats vs noChatsFound (EN/RU), limitedUnarmed, and + Queue projectId
  const appHtml = createMcpAppHtml();
  const appScript = appHtml.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/)[1];
  const appShell = makeFakeElement('div');
  const appDocEl = makeFakeElement('html');
  const appPosted = [];
  const appHost = { postMessage: m => appPosted.push(m) };
  const appListeners = [];
  const appDeliver = data => { for (const fn of appListeners) fn({ data, source: appHost }); };
  new Function('window', 'document', 'navigator', 'ResizeObserver', 'setInterval', 'clearInterval', appScript)(
    { parent: appHost, addEventListener: (ev, fn) => { if (ev === 'message') appListeners.push(fn); } },
    {
      hidden: false,
      documentElement: appDocEl,
      getElementById: id => (id === 'app-shell' ? appShell : null),
      createElement: tag => makeFakeElement(tag),
      createElementNS: (ns, tag) => makeFakeElement(tag, ns),
      querySelectorAll: () => [],
    },
    { language: 'en-US' },
    undefined,
    () => 1,
    () => {},
  );
  const appInit = appPosted.find(m => m.method === 'ui/initialize');
  appDeliver({
    jsonrpc: '2.0',
    id: appInit.id,
    result: { hostCapabilities: { serverTools: {} }, hostContext: { theme: 'dark', locale: 'en-US' } },
  });
  await new Promise(r => setTimeout(r, 10));

  const getAppTexts = () => {
    const t = [];
    walkTree(appShell, n => { if (n.textContent) t.push(n.textContent); });
    return t;
  };

  // (a) Before scanning chats (has active conversation, so auto-scan does not fire) -> shows noChats ("Click \"Scan chats\"...")
  appDeliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: {
      isError: false,
      structuredContent: {
        quotaGroups: [],
        armedTasks: [],
        active: { conversationId: CONV_1, isArmed: false },
      },
    },
  });
  assert.ok(getAppTexts().some(t => t.includes('Click "Scan chats"')), 'before scan must prompt user to click Scan chats');

  // (b) After open_dashboard / list_conversations returns empty array -> shows noChatsFound ("No recent background conversations found.")
  appDeliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: {
      isError: false,
      structuredContent: {
        quotaGroups: [],
        armedTasks: [],
        active: { conversationId: CONV_1, isArmed: false },
        conversationsData: { ok: true, conversations: [] },
      },
    },
  });
  assert.ok(getAppTexts().some(t => t.includes('No recent background conversations found.')), 'scanned-empty must show noChatsFound');
  assert.equal(getAppTexts().some(t => t.includes('Click "Scan chats"')), false);

  // (c) Russian localization for scanned-empty
  appDeliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { locale: 'ru-RU' } });
  assert.ok(getAppTexts().some(t => t.includes('Недавние фоновые диалоги не найдены.')));
  appDeliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { locale: 'en-US' } });

  // (d) Click + Queue on a cross-project background chat -> passes c.projectId to arm_conversation!
  appDeliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: {
      isError: false,
      structuredContent: {
        quotaGroups: [],
        armedTasks: [{ conversationId: CONV_1, title: 'Already Armed', status: 'waiting' }],
        conversationsData: {
          ok: true,
          conversations: [
            { conversationId: CONV_1, projectId: 'proj-A', title: 'Already Armed', hasQuotaError: true, isArmed: true },
            { conversationId: CONV_2, projectId: 'proj-B', title: 'Cross-Proj Background', hasQuotaError: true, isArmed: false },
          ],
        },
      },
    },
  });
  let queueAddBtn = null;
  walkTree(appShell, n => {
    if (n.tagName === 'BUTTON' && n.textContent === '+ Queue') queueAddBtn = n;
  });
  assert.ok(queueAddBtn, 'must render + Queue button for unarmed conversation');
  queueAddBtn.click();
  const armCall = appPosted.find(m => m.method === 'tools/call' && m.params?.name === 'arm_conversation');
  assert.ok(armCall, 'clicking + Queue must call arm_conversation');
  assert.equal(armCall.params.arguments.conversationId, CONV_2);
  assert.equal(armCall.params.arguments.projectId, 'proj-B', '+ Queue must forward projectId for cross-project chats');

  // (e) In conversations-only mode (list_conversations without state.data), Queue all quota-limited count excludes already-armed chats
  const listOnlyShell = makeFakeElement('div');
  const listOnlyPosted = [];
  const listOnlyHost = { postMessage: m => listOnlyPosted.push(m) };
  const listOnlyListeners = [];
  const listOnlyDeliver = data => { for (const fn of listOnlyListeners) fn({ data, source: listOnlyHost }); };
  new Function('window', 'document', 'navigator', 'ResizeObserver', 'setInterval', 'clearInterval', appScript)(
    { parent: listOnlyHost, addEventListener: (ev, fn) => { if (ev === 'message') listOnlyListeners.push(fn); } },
    {
      hidden: false,
      documentElement: makeFakeElement('html'),
      getElementById: id => (id === 'app-shell' ? listOnlyShell : null),
      createElement: tag => makeFakeElement(tag),
      createElementNS: (ns, tag) => makeFakeElement(tag, ns),
      querySelectorAll: () => [],
    },
    { language: 'en-US' },
    undefined,
    () => 1,
    () => {},
  );
  const loInit = listOnlyPosted.find(m => m.method === 'ui/initialize');
  listOnlyDeliver({
    jsonrpc: '2.0',
    id: loInit.id,
    result: { hostCapabilities: { serverTools: {} }, hostContext: { theme: 'dark', locale: 'en-US' } },
  });
  await new Promise(r => setTimeout(r, 10));
  listOnlyDeliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: {
      isError: false,
      structuredContent: {
        conversations: [
          { conversationId: CONV_1, projectId: 'proj-A', title: 'Already Armed', hasQuotaError: true, isArmed: true },
          { conversationId: CONV_2, projectId: 'proj-B', title: 'Needs Queue', hasQuotaError: true, isArmed: false },
        ],
      },
    },
  });
  const loButtons = [];
  walkTree(listOnlyShell, n => { if (n.tagName === 'BUTTON') loButtons.push(n.textContent); });
  assert.ok(loButtons.includes('Queue all quota-limited (1)'), 'list-only mode must exclude already-armed chats from Queue all count');

  // --- 4. Windows Wake Lock backoff triggers when an already-ready worker is killed externally (code === null) ---
  let wlNow = 2_000_000;
  const wlChildren = [];
  const wlSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdin = { destroyed: false, write: () => {}, end: () => { child.stdin.destroyed = true; }, on: () => {} };
    child.kill = () => {};
    child.unref = () => {};
    wlChildren.push(child);
    return child;
  };
  const sigLock = createWakeLock({ platform: 'win32', spawnImpl: wlSpawn, now: () => wlNow });
  sigLock.setActive(true, { acOnly: true });
  assert.equal(wlChildren.length, 1);
  // Worker starts cleanly and becomes ready
  wlChildren[0].stdout.emit('data', 'POWER:ONLINE LOCK:1\n');
  assert.equal(sigLock.isActive(), true);
  // External signal / AV kills the ready worker -> exit(null, 'SIGKILL')
  wlChildren[0].emit('exit', null, 'SIGKILL');
  assert.equal(sigLock.isActive(), false);
  // Subsequent ticks inside 30s backoff must NOT respawn
  wlNow += 5_000;
  sigLock.setActive(true, { acOnly: true });
  wlNow += 15_000;
  sigLock.setActive(true, { acOnly: true });
  assert.equal(wlChildren.length, 1, 'external signal kill (code === null) of ready worker must trigger backoff');
  // After 30s backoff expires, retry spawns once
  wlNow += 15_000;
  sigLock.setActive(true, { acOnly: true });
  assert.equal(wlChildren.length, 2);
  // Intentional release() followed by exit(null) must NOT trigger backoff
  sigLock.setActive(false);
  wlChildren[1].emit('exit', null, 'SIGTERM');
  sigLock.setActive(true, { acOnly: true });
  assert.equal(wlChildren.length, 3, 'intentional release() must not trigger crash backoff');
  sigLock.dispose();

  // --- 5. README.md & README.ru.md stay synchronized with MCP tools/resources and decomposed modules ---
  assert.equal(MCP_TOOLS.length, 14);
  assert.equal(MCP_RESOURCES.length, 4);
  for (const readmeName of ['README.md', 'README.ru.md']) {
    const text = readFileSync(join(process.cwd(), readmeName), 'utf8');
    for (const needle of [
      'ui://quota-auto-resume/dashboard.html',
      'ListConversations',
      'hook_store.mjs',
      'conversation_discovery.mjs',
      'mcp_app_ui.mjs',
      'scheduler_tasks.mjs',
      'scheduler_signals.mjs',
      'scheduler_execution.mjs',
      'scheduler_views.mjs',
      'widget_renderer.mjs',
      'widget_observer.mjs',
      '14',
      '4',
    ]) {
      assert.ok(text.includes(needle), `${readmeName} must document ${needle}`);
    }
  }
});

test('v4 Regressions (Round 3 Review): sidebar DOM stability/in-flight lock/refresh catch, cross-project panel /api/arm projectId isolation, MCP App offline recovery & read-only/malformed handling, and Win wake lock unexpected exit(0) backoff', async () => {
  // --- 1. Sidebar DOM stability on 4s polls & checkbox toggles, in-flight + Queue lock, loading-state i18n, and btn-refresh-top catch ---
  const sidebarHtml = createSidebarHtml();
  assert.equal(
    /<[^>]*id="recent-conv-list"[^>]*data-i18n=/i.test(sidebarHtml),
    false,
    '#recent-conv-list must NOT have data-i18n (prevents applyI18n() from clobbering list rows on 4s polls)',
  );
  const sbScript = sidebarHtml.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/)[1];

  const sbElements = new Map();
  const makeSbEl = (tag = 'div', id = '') => {
    const el = makeFakeElement(tag);
    el.id = id;
    el.value = '';
    el.checked = false;
    el.placeholder = '';
    el.classList = {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (this._set.has(c)) this._set.delete(c);
          else this._set.add(c);
        } else if (force) this._set.add(c);
        else this._set.delete(c);
      },
      contains(c) { return this._set.has(c); },
    };
    el.focus = () => {};
    el.select = () => {};
    el._listeners = new Map();
    const origAdd = el.addEventListener.bind(el);
    el.addEventListener = (ev, fn) => {
      if (!el._listeners.has(ev)) el._listeners.set(ev, []);
      el._listeners.get(ev).push(fn);
      origAdd(ev, fn);
    };
    el.dispatch = ev => {
      for (const fn of el._listeners.get(ev) || []) fn({ target: el, currentTarget: el });
    };
    el.querySelectorAll = sel => {
      const out = [];
      walkTree(el, n => {
        if (sel === '.conv-select-check' && String(n.className || '').split(/\s+/).includes('conv-select-check')) out.push(n);
        else if (sel === '[data-conv-arm-id]' && n.dataset?.convArmId) out.push(n);
      });
      return out;
    };
    return el;
  };
  const getSbEl = id => {
    if (!sbElements.has(id)) sbElements.set(id, makeSbEl('div', id));
    return sbElements.get(id);
  };

  let overviewState = {
    settings: { language: 'ru', customPromptPresets: [], widget: {} },
    quotaGroups: [],
    armedTasks: [],
    history: [],
    stats: { totalResumed: 0, totalSavedWaitMs: 0 },
    active: { conversationId: CONV_1, isArmed: false, task: null },
  };
  let releaseConvs = null;
  let releaseArm = null;
  let refreshQuotaReject = false;
  let intervals = [];
  const fixedTs = Date.now() - 120_000;
  const apiFetch = async path => {
    if (path === '/api/overview') return { json: async () => overviewState };
    if (path === '/api/conversations') {
      if (releaseConvs === null) {
        await new Promise(resolve => { releaseConvs = resolve; });
      }
      return {
        json: async () => ({
          ok: true,
          source: 'conversation_service',
          conversations: [
            { conversationId: CONV_2, projectId: 'p2', title: 'Stable Chat', hasQuotaError: true, isArmed: false, updateTimeMs: fixedTs },
          ],
        }),
      };
    }
    if (path === '/api/arm') {
      await new Promise(resolve => { releaseArm = resolve; });
      return { json: async () => ({ ok: false, error: 'boom' }) };
    }
    if (path === '/api/refresh-quota') {
      if (refreshQuotaReject) throw new Error('offline');
      return { json: async () => ({ ok: true }) };
    }
    return { json: async () => ({ ok: true }) };
  };

  let unhandled = null;
  const onUnhandled = err => { unhandled = err; };
  process.on('unhandledRejection', onUnhandled);
  try {
    new Function(
      'window',
      'document',
      'navigator',
      'location',
      'setInterval',
      'setTimeout',
      'clearTimeout',
      sbScript,
    )(
      { sidecar: { conversationId: CONV_1, projectId: 'p1', fetch: apiFetch }, addEventListener: () => {} },
      {
        hidden: false,
        activeElement: null,
        getElementById: id => getSbEl(id),
        querySelectorAll: () => [],
        createElement: tag => makeSbEl(tag),
        createElementNS: (_ns, tag) => makeSbEl(tag),
        addEventListener: () => {},
      },
      { language: 'en-US' },
      { search: '', reload: () => {} },
      (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
      (fn, ms) => setTimeout(fn, Math.min(ms || 0, 20)),
      clearTimeout,
    );
    await new Promise(r => setTimeout(r, 20));

    // Before /api/conversations resolves, loading text already reflects RU from overviewState!
    assert.equal(getSbEl('recent-conv-list').textContent, 'Поиск недавних диалогов…');

    // Now resolve /api/conversations
    releaseConvs();
    await new Promise(r => setTimeout(r, 20));

    const firstRow = getSbEl('recent-conv-list').children[0];
    assert.ok(firstRow, 'recent-conv-list must render row');
    let checkbox = null;
    let addBtn = null;
    walkTree(firstRow, n => {
      if (n.tagName === 'INPUT') checkbox = n;
      if (n.tagName === 'BUTTON' && n.dataset?.convArmId === CONV_2) addBtn = n;
    });
    assert.ok(checkbox && addBtn);

    // Toggling checkbox updates btn-arm-selected WITHOUT tearing down the DOM row or checkbox!
    checkbox.checked = true;
    checkbox.dispatch('change');
    assert.equal(getSbEl('recent-conv-list').children[0], firstRow, 'checkbox toggle must NOT tear down row DOM');
    assert.equal(getSbEl('btn-arm-selected').hidden, false);
    assert.equal(getSbEl('btn-arm-selected').textContent, 'В очередь выбранные (1)');

    // Clicking + Queue disables button; an intervening 4s poll MUST keep row identity & button disabled!
    addBtn.click();
    assert.equal(addBtn.disabled, true);
    const poll4s = intervals.find(i => i.ms === 4000);
    assert.ok(poll4s, '4s backend sync interval must be registered');
    poll4s.fn();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(getSbEl('recent-conv-list').children[0], firstRow, 'unchanged 4s poll must NOT destroy row DOM');
    assert.equal(addBtn.disabled, true, 'in-flight + Queue button must stay disabled across 4s poll');

    // Complete /api/arm with { ok: false } -> button re-enables and error feedback appears
    releaseArm();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(addBtn.disabled, false);
    assert.equal(getSbEl('conv-bulk-feedback').hidden, false);

    // btn-refresh-top rejecting must NOT trigger unhandledRejection
    refreshQuotaReject = true;
    getSbEl('btn-refresh-top').click();
    await new Promise(r => setTimeout(r, 25));
    assert.equal(unhandled, null, 'btn-refresh-top error must be caught cleanly');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }

  // --- 2. Panel /api/arm must NOT poison a cross-project background chat with the panel's projectId ---
  const panelDir = mkdtempSync(join(tmpdir(), 'qar-v4-r3-panel-'));
  try {
    const panelRuntime = createSidecarRuntime({
      env: { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: panelDir, ANTIGRAVITY_SIDECAR_UI_TOKEN: 'tok' },
      conversationReader: { inspectLocal: () => null, readHookEvents: () => [], readConversationContext: () => null },
      quotaTracker: {
        getSnapshot: async () => ({ groups: [], cloudPaygo: false, fetchedAtMs: Date.now(), source: 'none' }),
        getCached: () => ({ groups: [], cloudPaygo: false, fetchedAtMs: Date.now(), source: 'none' }),
        observeRendererQuota: () => {},
        flushHistory: () => {},
      },
      listConversations: async () => ({ ok: true, source: 'conversation_service', conversations: [], nextPageToken: '' }),
      getConversationMeta: async id =>
        id === CONV_4
          ? { conversationId: CONV_4, projectId: 'proj-B', title: 'Background B', runState: 'RUN_STATE_IDLE' }
          : { conversationId: id, projectId: 'proj-A', title: 'Current A', runState: 'RUN_STATE_IDLE' },
      sendMessage: async () => ({ ok: true }),
      desktopNotifyImpl: async () => true,
      wakeLock: { setActive: () => {}, isActive: () => false, getStatus: () => ({ active: false }), dispose: () => {} },
    });
    const routes = new Map();
    await panelRuntime.startPanel(async () => ({
      SidecarApp: class {
        constructor() { this.config = { conversationId: CONV_1, projectId: 'proj-A' }; }
        page() {}
        api(r, fn) { routes.set(r, fn); }
        async run() {}
      },
    }));
    // Arming background chat CONV_4 with empty projectId (e.g. Stop-hook fallback) must resolve proj-B, NOT proj-A!
    await routes.get('/api/arm')({ conversationId: CONV_4, projectId: '', title: 'Background B' });
    assert.equal(panelRuntime.scheduler.getState().tasks[CONV_4].projectId, 'proj-B');
    // Arming panel's own conversation CONV_1 without explicit projectId still inherits proj-A
    await routes.get('/api/arm')({ conversationId: CONV_1 });
    assert.equal(panelRuntime.scheduler.getState().tasks[CONV_1].projectId, 'proj-A');
  } finally {
    rmSync(panelDir, { recursive: true, force: true });
  }

  // --- 3. MCP App UI: sticky offline recovery, read-only empty message, malformed scan payload, and active-card projectId ---
  const appScript = createMcpAppHtml().match(/<script>([\s\S]*?)<\/script>\s*<\/body>/)[1];
  const mountApp = (hostCapabilities, locale = 'en-US') => {
    const shell = makeFakeElement('div');
    const posted = [];
    const host = { postMessage: m => posted.push(m) };
    const listeners = [];
    const deliver = data => { for (const fn of listeners) fn({ data, source: host }); };
    new Function('window', 'document', 'navigator', 'ResizeObserver', 'setInterval', 'clearInterval', appScript)(
      { parent: host, addEventListener: (ev, fn) => { if (ev === 'message') listeners.push(fn); } },
      {
        hidden: false,
        documentElement: makeFakeElement('html'),
        getElementById: id => (id === 'app-shell' ? shell : null),
        createElement: tag => makeFakeElement(tag),
        createElementNS: (ns, tag) => makeFakeElement(tag, ns),
        querySelectorAll: () => [],
      },
      { language: locale },
      undefined,
      () => 1,
      () => {},
    );
    const initReq = posted.find(m => m.method === 'ui/initialize');
    deliver({ jsonrpc: '2.0', id: initReq.id, result: { hostCapabilities, hostContext: { theme: 'dark', locale } } });
    const texts = () => {
      const out = [];
      walkTree(shell, n => { if (n.textContent) out.push(n.textContent); });
      return out;
    };
    return { shell, posted, deliver, texts };
  };

  // 3a. Offline -> Online recovery clears sticky offline badge & allows auto-scan; Online -> Offline clears Awake pill
  const appA = mountApp({ serverTools: {} });
  await new Promise(r => setTimeout(r, 10));
  appA.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { isError: false, structuredContent: { offline: true, quotaGroups: [], armedTasks: [] } },
  });
  assert.ok(appA.texts().includes('Sidecar offline'));
  appA.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { isError: false, structuredContent: { quotaGroups: [], armedTasks: [], wakeLockActive: true } },
  });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(appA.texts().includes('Sidecar offline'), false, 'online refresh must clear sticky offline flag');
  assert.ok(appA.texts().includes('Awake'));
  assert.ok(appA.posted.some(m => m.method === 'tools/call' && m.params?.name === 'list_conversations'), 'recovering online must unblock auto-scan');
  // Returning to offline must clear stale Awake pill
  appA.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { isError: false, structuredContent: { offline: true, quotaGroups: [], armedTasks: [] } },
  });
  assert.ok(appA.texts().includes('Sidecar offline'));
  assert.equal(appA.texts().includes('Awake'), false, 'going offline must clear stale wakeLockActive pill');

  // 3b. Read-only surface without conversationsData shows read-only hint, NOT "Click Scan chats"
  const appRo = mountApp({}, 'en-US');
  await new Promise(r => setTimeout(r, 10));
  appRo.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { isError: false, structuredContent: { quotaGroups: [], armedTasks: [] } },
  });
  assert.equal(appRo.texts().some(t => t.includes('Click "Scan chats"')), false, 'read-only view must not mention hidden Scan chats button');
  assert.ok(appRo.texts().some(t => t.includes('list_conversations')));
  appRo.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { locale: 'ru-RU' } });
  assert.ok(appRo.texts().some(t => t.includes('Вызовите list_conversations')));

  // 3c. Malformed list_conversations response ({ ok: false, error: 'rpc err' }) shows error toast & preserves unscanned prompt
  const appErr = mountApp({ serverTools: {} });
  await new Promise(r => setTimeout(r, 10));
  appErr.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { isError: false, structuredContent: { quotaGroups: [], armedTasks: [], active: { conversationId: CONV_1, isArmed: false } } },
  });
  let scanBtn = null;
  walkTree(appErr.shell, n => { if (n.tagName === 'BUTTON' && n.textContent === 'Scan chats') scanBtn = n; });
  assert.ok(scanBtn);
  scanBtn.click();
  const scanReq = appErr.posted.find(m => m.method === 'tools/call' && m.params?.name === 'list_conversations');
  assert.ok(scanReq);
  appErr.deliver({
    jsonrpc: '2.0',
    id: scanReq.id,
    result: { isError: false, structuredContent: { ok: false, error: 'LS timeout' } },
  });
  await new Promise(r => setTimeout(r, 10));
  assert.ok(appErr.texts().includes('LS timeout'), 'malformed scan failure must display error toast');
  assert.ok(appErr.texts().some(t => t.includes('Click "Scan chats"')), 'failed scan must not falsely switch to noChatsFound');

  // 3d. Active card Arm button resolves projectId from conversationsData when active/task lack projectId
  appErr.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: {
      isError: false,
      structuredContent: {
        quotaGroups: [],
        armedTasks: [],
        active: { conversationId: CONV_2, isArmed: false },
        conversationsData: {
          ok: true,
          conversations: [{ conversationId: CONV_2, projectId: 'proj-from-disc', title: 'Discovered Active', hasQuotaError: true, isArmed: false }],
        },
      },
    },
  });
  let activeArmBtn = null;
  walkTree(appErr.shell, n => { if (n.tagName === 'BUTTON' && n.textContent === 'Arm') activeArmBtn = n; });
  assert.ok(activeArmBtn);
  activeArmBtn.click();
  const activeArmReq = appErr.posted.find(m => m.method === 'tools/call' && m.params?.name === 'arm_conversation');
  assert.equal(activeArmReq?.params?.arguments?.conversationId, CONV_2);
  assert.equal(activeArmReq?.params?.arguments?.projectId, 'proj-from-disc');

  // --- 4. Windows Wake Lock: unexpected exit(0) of ready worker also triggers backoff ---
  let wlNow = 5_000_000;
  const wlProcs = [];
  const wlLock = createWakeLock({
    platform: 'win32',
    spawnImpl: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stdin = { destroyed: false, write: () => {}, end: () => { child.stdin.destroyed = true; }, on: () => {} };
      child.kill = () => {};
      child.unref = () => {};
      wlProcs.push(child);
      return child;
    },
    now: () => wlNow,
  });
  wlLock.setActive(true, { acOnly: true });
  wlProcs[0].stdout.emit('data', 'POWER:ONLINE LOCK:1\n');
  assert.equal(wlLock.isActive(), true);
  // Unexpected exit(0) (e.g. broken stdin pipe EOF without release()) -> must trigger 30s backoff!
  wlProcs[0].emit('exit', 0);
  assert.equal(wlLock.isActive(), false);
  wlNow += 10_000;
  wlLock.setActive(true, { acOnly: true });
  assert.equal(wlProcs.length, 1, 'unexpected exit(0) while desiredActive must trigger backoff');
  wlNow += 25_000;
  wlLock.setActive(true, { acOnly: true });
  assert.equal(wlProcs.length, 2, 'retry should proceed once 30s backoff elapses');
  wlLock.dispose();
});

test('v4 MCP App Settings, Widget Studio, and Activity tabs work end-to-end across MCP server and iframe UI', async () => {
  // 1. MCP Server backend: update_settings (widget, resetWidget, customPromptPresets) & bulk_queue_action (clear_history, test_notification)
  const dir = mkdtempSync(join(tmpdir(), 'qar-v4-mcp-settings-'));
  const env = { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: dir };
  const T0 = Date.now();
  const notified = [];
  const runtime = createSidecarRuntime({
    env,
    quotaTracker: {
      getSnapshot: async () => ({ groups: [], cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
      getCached: () => ({ groups: [], cloudPaygo: false, fetchedAtMs: T0, source: 'ls' }),
      observeRendererQuota: () => {},
      flushHistory: () => {},
    },
    conversationReader: { inspectLocal: () => null, readHookEvents: () => [], readConversationContext: () => null },
    listConversations: async () => ({ ok: true, source: 'conversation_service', conversations: [], nextPageToken: '' }),
    getConversationMeta: async id => ({ projectId: 'p1', title: `Chat ${id.slice(0, 4)}`, runState: 'RUN_STATE_IDLE' }),
    sendMessage: async () => ({ ok: true }),
    desktopNotifyImpl: async payload => {
      notified.push(payload);
      return true;
    },
    wakeLock: { setActive: () => {}, isActive: () => false, getStatus: () => ({ active: false }), dispose: () => {} },
  });
  const control = await runtime.startControlServer();
  try {
    const mcp = createMcpHandler({ env });

    const updWidget = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'update_settings',
        arguments: {
          widget: { preset: 'oled', customLabel: 'Resume after reset' },
          customPromptPresets: [{ id: 'p_1', label: 'Ship it', prompt: 'Finish tests and summarize.' }],
        },
      },
    });
    assert.equal(updWidget.result.isError, false);
    assert.equal(updWidget.result.structuredContent.widget.preset, 'oled');
    assert.equal(updWidget.result.structuredContent.widget.customLabel, 'Resume after reset');
    assert.equal(updWidget.result.structuredContent.customPromptPresets.length, 1);
    assert.equal(updWidget.result.structuredContent.customPromptPresets[0].label, 'Ship it');

    const resetWidget = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'update_settings', arguments: { resetWidget: true } },
    });
    assert.equal(resetWidget.result.isError, false);
    assert.equal(resetWidget.result.structuredContent.widget.preset, 'default');
    assert.equal(resetWidget.result.structuredContent.widget.customLabel, '');

    const testNotifyRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'bulk_queue_action', arguments: { action: 'test_notification' } },
    });
    assert.equal(testNotifyRes.result.isError, false);
    assert.equal(testNotifyRes.result.structuredContent.ok, true);
    assert.equal(notified.length, 1);

    // Seed a history entry via resume_now and clear it via bulk_queue_action(clear_history)
    await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'resume_now', arguments: { conversationId: CONV_1 } },
    });
    const beforeHist = await mcp.handleMessage({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_history', arguments: {} } });
    assert.ok(beforeHist.result.structuredContent.history.length >= 1);

    const clearHist = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'bulk_queue_action', arguments: { action: 'clear_history' } },
    });
    assert.equal(clearHist.result.isError, false);
    const afterHist = await mcp.handleMessage({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'get_history', arguments: {} } });
    assert.equal(afterHist.result.structuredContent.history.length, 0);
  } finally {
    await control.close();
    rmSync(dir, { recursive: true, force: true });
  }

  // 2. Real MCP App HTML iframe test: Monitor · Activity · Widget · Settings tabs & controls
  const html = createMcpAppHtml();
  const script = html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/)[1];
  const shell = makeFakeElement('div');
  const posted = [];
  const host = { postMessage: m => posted.push(m) };
  const listeners = [];
  const deliver = data => { for (const fn of listeners) fn({ data, source: host }); };

  new Function('window', 'document', 'navigator', 'ResizeObserver', 'setInterval', 'clearInterval', script)(
    { parent: host, addEventListener: (ev, fn) => { if (ev === 'message') listeners.push(fn); } },
    {
      hidden: false,
      documentElement: makeFakeElement('html'),
      getElementById: id => (id === 'app-shell' ? shell : null),
      createElement: tag => makeFakeElement(tag),
      createElementNS: (ns, tag) => makeFakeElement(tag, ns),
      querySelectorAll: () => [],
    },
    { language: 'en-US' },
    undefined,
    () => 1,
    () => {},
  );

  const initReq = posted.find(m => m.method === 'ui/initialize');
  deliver({
    jsonrpc: '2.0',
    id: initReq.id,
    result: { hostCapabilities: { serverTools: {} }, hostContext: { theme: 'dark', locale: 'en-US' } },
  });
  await new Promise(r => setTimeout(r, 10));

  const findButton = (text, classContains = '') => {
    let found = null;
    walkTree(shell, n => {
      if (!found && n.tagName === 'BUTTON' && n.textContent === text && (!classContains || String(n.className).includes(classContains))) {
        found = n;
      }
    });
    return found;
  };
  const allTexts = () => {
    const out = [];
    walkTree(shell, n => { if (n.textContent) out.push(n.textContent); });
    return out;
  };

  // Deliver overview payload WITHOUT settings first -> opening Settings lazily requests get_settings
  deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: {
      isError: false,
      structuredContent: {
        quotaGroups: [],
        armedTasks: [],
        history: [
          { conversationId: CONV_1, title: 'Shipped API', status: 'resumed', quotaGroup: 'Gemini', reason: '5h reset', finishedAtMs: T0 - 60_000 },
        ],
        stats: { totalResumed: 1, totalSavedWaitMs: 600_000 },
        conversationsData: { ok: true, conversations: [] },
      },
    },
  });

  // Verify all 4 navigation tabs exist
  assert.ok(findButton('Monitor', 'app-tab'));
  assert.ok(findButton('Activity', 'app-tab'));
  assert.ok(findButton('Widget', 'app-tab'));
  assert.ok(findButton('Settings', 'app-tab'));

  const baseSettings = {
    autoArmByDefault: false,
    autoArmScope: 'all',
    verifyQuotaBeforeResume: true,
    resetBufferSec: 15,
    defaultLoopMode: 'once',
    defaultMaxCycles: 3,
    showSidebarButton: true,
    showInlineCheckbox: true,
    language: 'auto',
    queueMode: 'parallel',
    queueWaitForIdle: true,
    queueStaggerSec: 15,
    quietHoursEnabled: false,
    quietHoursStart: '23:00',
    quietHoursEnd: '08:00',
    gitGuardEnabled: true,
    keepAwakeOn5h: false,
    keepAwakeAcOnly: false,
    lowQuotaWarningEnabled: true,
    lowQuotaWarningPct: 15,
    gracefulCheckpointEnabled: true,
    gracefulCheckpointPct: 5,
    gracefulCheckpointEtaMin: 3,
    resumePrompt: 'Continue from where you left off.',
    customPromptPresets: [],
    notifyOnResume: true,
    notifyOnArm: false,
    webhookEnabled: false,
    webhookType: 'auto',
    webhookUrl: '',
    webhookTelegramChatId: '',
    webhookEvents: { resumed: true, completed: true, failed: true, low_quota: true, git_guard_paused: true, armed: false },
    widget: {
      preset: 'default',
      accentColor: '#38bdf8',
      bgColor: '',
      bgOpacity: 92,
      armedTint: 8,
      borderOpacity: 85,
      borderWidth: 1,
      blurPx: 0,
      borderRadius: 10,
      layout: 'standard',
      density: 'normal',
      fontSize: 12.5,
      paddingY: 10,
      paddingX: 12,
      maxWidthPct: 100,
      align: 'center',
      showCountdown: true,
      showPulseDot: true,
      showStatusLine: true,
      showChip5h: true,
      showChipWeekly: true,
      showOptionsButton: true,
      placement: 'auto',
      visibilityMode: 'contextual',
      widgetLanguage: 'en',
      customLabel: '',
    },
  };

  // Switch to Settings -> triggers lazy get_settings
  findButton('Settings', 'app-tab').click();
  const getSetReq = posted.find(m => m.method === 'tools/call' && m.params?.name === 'get_settings');
  assert.ok(getSetReq, 'opening Settings without loaded settings must call get_settings');
  deliver({ jsonrpc: '2.0', id: getSetReq.id, result: { isError: false, structuredContent: baseSettings } });
  await new Promise(r => setTimeout(r, 10));

  // Verify 4 settings sub-tabs and General controls
  assert.ok(findButton('General', 'subtab'));
  assert.ok(findButton('Queue & Guards', 'subtab'));
  assert.ok(findButton('Prompt', 'subtab'));
  assert.ok(findButton('Alerts', 'subtab'));
  assert.ok(allTexts().includes('Auto-arm on quota limit'));

  // Clicking 30s buffer preset sends update_settings({ resetBufferSec: 30 })
  findButton('30s', 'seg-opt').click();
  const bufCall = posted.find(m => m.method === 'tools/call' && m.params?.name === 'update_settings' && m.params?.arguments?.resetBufferSec === 30);
  assert.ok(bufCall, 'clicking 30s in Settings must call update_settings({ resetBufferSec: 30 })');
  deliver({ jsonrpc: '2.0', id: bufCall.id, result: { isError: false, structuredContent: { ...baseSettings, resetBufferSec: 30 } } });
  await new Promise(r => setTimeout(r, 10));

  // Switch to Queue & Guards -> click 1 by 1 -> reveals sequential pacing sub-row
  findButton('Queue & Guards', 'subtab').click();
  assert.ok(findButton('1 by 1', 'seg-opt'));
  findButton('1 by 1', 'seg-opt').click();
  const seqCall = posted.find(m => m.method === 'tools/call' && m.params?.name === 'update_settings' && m.params?.arguments?.queueMode === 'sequential');
  assert.ok(seqCall);
  deliver({ jsonrpc: '2.0', id: seqCall.id, result: { isError: false, structuredContent: { ...baseSettings, queueMode: 'sequential' } } });
  await new Promise(r => setTimeout(r, 10));
  assert.ok(allTexts().includes('Wait idle'), 'sequential mode must reveal Wait idle sub-control');

  // Switch to Prompt -> verify prompt presets & variables
  findButton('Prompt', 'subtab').click();
  assert.ok(findButton('{handoff}', 'chip'));
  assert.ok(findButton('Save prompt'));

  // Switch to Alerts sub-tab and click Test notification
  findButton('Alerts', 'subtab').click();
  assert.ok(findButton('Test notification'));
  findButton('Test notification').click();
  const testNotifCall = posted.find(m => m.method === 'tools/call' && m.params?.name === 'bulk_queue_action' && m.params?.arguments?.action === 'test_notification');
  assert.ok(testNotifCall, 'clicking Test notification must call bulk_queue_action(test_notification)');
  deliver({ jsonrpc: '2.0', id: testNotifCall.id, result: { isError: false, structuredContent: { ok: true } } });
  await new Promise(r => setTimeout(r, 10));

  // Switch to Widget tab -> Live preview + OLED preset + Reset
  findButton('Widget', 'app-tab').click();
  assert.ok(findButton('OLED', 'preset-btn'));
  assert.ok(findButton('↺ Reset'));
  let previewHost = null;
  walkTree(shell, n => { if (n.className === 'pw-host') previewHost = n; });
  assert.ok(previewHost, 'Widget tab must render live preview host');
  assert.equal(previewHost.style.getPropertyValue('--pw-accent'), '#38bdf8');

  findButton('OLED', 'preset-btn').click();
  const oledCall = posted.find(m => m.method === 'tools/call' && m.params?.name === 'update_settings' && m.params?.arguments?.widget?.preset === 'oled');
  assert.ok(oledCall, 'clicking OLED preset must call update_settings({ widget: { preset: "oled" } })');
  deliver({
    jsonrpc: '2.0',
    id: oledCall.id,
    result: { isError: false, structuredContent: { ...baseSettings, widget: { ...baseSettings.widget, preset: 'oled', bgColor: '#050507' } } },
  });
  await new Promise(r => setTimeout(r, 10));

  findButton('↺ Reset').click();
  const resetCall = posted.find(m => m.method === 'tools/call' && m.params?.name === 'update_settings' && m.params?.arguments?.resetWidget === true);
  assert.ok(resetCall, 'clicking Reset must call update_settings({ resetWidget: true })');
  deliver({ jsonrpc: '2.0', id: resetCall.id, result: { isError: false, structuredContent: baseSettings } });
  await new Promise(r => setTimeout(r, 10));

  // Switch to Activity tab -> history item + Clear button
  findButton('Activity', 'app-tab').click();
  assert.ok(allTexts().includes('Shipped API'));
  assert.ok(findButton('Clear'));
  findButton('Clear').click();
  const clearHistCall = posted.find(m => m.method === 'tools/call' && m.params?.name === 'bulk_queue_action' && m.params?.arguments?.action === 'clear_history');
  assert.ok(clearHistCall, 'clicking Clear in Activity must call bulk_queue_action(clear_history)');

  // Russian locale localizes all 4 primary tabs
  deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { locale: 'ru-RU' } });
  assert.ok(findButton('Монитор', 'app-tab'));
  assert.ok(findButton('История', 'app-tab'));
  assert.ok(findButton('Виджет', 'app-tab'));
  assert.ok(findButton('Настройки', 'app-tab'));
});
