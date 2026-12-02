import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildChatRuntimeBundle } from '../sidecars/quota_auto_resume/chat_injector.mjs';
import { createSidebarHtml } from '../sidecars/quota_auto_resume/sidebar_ui.mjs';
import { createSidecarRuntime } from '../sidecars/quota_auto_resume/server.mjs';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../sidecars/quota_auto_resume/settings.mjs';
import { normalizeQuotaGroups } from '../sidecars/quota_auto_resume/quota_tracker.mjs';

const CONV_1 = '11111111-1111-4111-8111-111111111111';

function makeMockNode(tag = 'div', attrs = {}) {
  const listeners = new Map();
  const children = [];
  const attrMap = new Map(Object.entries(attrs));
  const styleProps = new Map();
  const node = {
    tagName: String(tag).toUpperCase(),
    nodeType: 1,
    id: attrs.id || '',
    className: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    type: '',
    title: '',
    dataset: {},
    parentElement: null,
    isConnected: true,
    children,
    style: {
      setProperty(k, v) { styleProps.set(k, String(v)); },
      getPropertyValue(k) { return styleProps.get(k) || ''; },
    },
    classList: {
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
    },
    setAttribute(k, v) { attrMap.set(k, String(v)); },
    getAttribute(k) { return attrMap.get(k) ?? null; },
    hasAttribute(k) { return attrMap.has(k); },
    closest(sel) {
      for (let cur = this; cur; cur = cur.parentElement) {
        for (const attr of ['data-agy-auto-resume-host', 'data-agy-auto-resume-launcher', 'data-agy-auto-resume-drawer']) {
          if (sel.includes(attr) && cur.hasAttribute(attr)) return cur;
        }
      }
      return null;
    },
    append(...items) {
      for (const item of items) {
        if (item && typeof item === 'object') {
          item.parentElement = this;
          children.push(item);
        }
      }
    },
    appendChild(item) {
      this.append(item);
      return item;
    },
    insertBefore(item, ref) {
      if (!item) return item;
      item.parentElement = this;
      const idx = children.indexOf(ref);
      if (idx >= 0) children.splice(idx, 0, item);
      else children.push(item);
      return item;
    },
    insertAdjacentElement(pos, el) {
      if (pos === 'afterend' && this.parentElement) {
        el.parentElement = this.parentElement;
        const idx = this.parentElement.children.indexOf(this);
        if (idx >= 0) this.parentElement.children.splice(idx + 1, 0, el);
        else this.parentElement.children.push(el);
      }
      return el;
    },
    remove() {
      this.isConnected = false;
      if (this.parentElement) {
        const idx = this.parentElement.children.indexOf(this);
        if (idx >= 0) this.parentElement.children.splice(idx, 1);
        this.parentElement = null;
      }
    },
    attachShadow() {
      const shadow = makeMockNode('#shadow-root');
      shadow.activeElement = null;
      this.shadowRoot = shadow;
      return shadow;
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    click() {
      if (this.disabled) return;
      for (const fn of listeners.get('click') || []) fn({ target: this, currentTarget: this });
    },
    dispatch(ev) {
      for (const fn of listeners.get(ev) || []) fn({ target: this, currentTarget: this });
    },
    set innerHTML(val) {
      this._innerHTML = String(val || '');
      if (this._innerHTML === '') children.length = 0;
    },
    get innerHTML() { return this._innerHTML || ''; },
    get firstElementChild() { return children[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      const walk = n => {
        for (const c of n.children || []) {
          if (sel === '.d-pill' && String(c.className || '').split(/\s+/).includes('d-pill')) out.push(c);
          else if (sel === '[data-d-cd]' && c.dataset?.dCd) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) {
      let found = null;
      const walk = n => {
        if (found) return;
        for (const c of n.children || []) {
          if (sel === '[data-d-head-right]' && c.getAttribute('data-d-head-right')) { found = c; return; }
          if (sel === '[data-d-tabs]' && c.getAttribute('data-d-tabs')) { found = c; return; }
          walk(c);
          if (found) return;
        }
      };
      walk(this);
      return found;
    },
    focus() {},
    select() {},
  };
  return node;
}

function walkNodes(root, fn) {
  if (!root || typeof root !== 'object') return;
  fn(root);
  for (const c of root.children || []) walkNodes(c, fn);
  if (root.shadowRoot) walkNodes(root.shadowRoot, fn);
}

test('Redesigned 4-tab Sidebar UI exposes categorized settings and hides inactive sub-options cleanly', async () => {
  const html = createSidebarHtml();
  for (const id of [
    'tab-main',
    'tab-chats',
    'tab-widget',
    'tab-settings',
    'tab-limited-badge',
    'view-main',
    'view-chats',
    'view-widget',
    'view-settings',
    'settings-subtabs',
    'spane-general',
    'spane-safety',
    'spane-prompt',
    'spane-alerts',
    'btn-toggle-charts',
    'btn-toggle-schedule',
    'set-showSidebarButton',
    'row-default-cycles',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `redesigned sidebar HTML must include #${id}`);
  }

  // Settings default & sanitization for showSidebarButton
  assert.equal(DEFAULT_SETTINGS.showSidebarButton, true);
  assert.equal(sanitizeSettings({ showSidebarButton: false }, DEFAULT_SETTINGS).showSidebarButton, false);

  // Execute the sidebar script with inactive toggles and verify progressive disclosure hides child rows
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/);
  assert.ok(scriptMatch);
  const els = new Map();
  const getEl = id => {
    if (!els.has(id)) els.set(id, makeMockNode('div', { id }));
    return els.get(id);
  };
  let mockOverview = {
    settings: {
      ...DEFAULT_SETTINGS,
      autoArmByDefault: false,
      queueMode: 'parallel',
      defaultLoopMode: 'once',
      quietHoursEnabled: false,
      keepAwakeOn5h: false,
      lowQuotaWarningEnabled: false,
      gracefulCheckpointEnabled: false,
      webhookEnabled: false,
      showSidebarButton: true,
    },
    quotaGroups: [],
    armedTasks: [],
    history: [],
    stats: { totalResumed: 0, totalSavedWaitMs: 0 },
    active: { conversationId: CONV_1, isArmed: false, task: null },
  };
  const apiFetch = async path => {
    if (path === '/api/overview') return { json: async () => mockOverview };
    if (path === '/api/conversations') return { json: async () => ({ ok: true, conversations: [] }) };
    return { json: async () => ({ ok: true }) };
  };

  new Function('window', 'document', 'navigator', 'location', 'setInterval', 'setTimeout', 'clearTimeout', scriptMatch[1])(
    { sidecar: { conversationId: CONV_1, projectId: 'p1', fetch: apiFetch }, addEventListener: () => {} },
    {
      hidden: false,
      activeElement: null,
      getElementById: getEl,
      querySelectorAll: () => [],
      createElement: tag => makeMockNode(tag),
      createElementNS: (_ns, tag) => makeMockNode(tag),
      addEventListener: () => {},
    },
    { language: 'en-US' },
    { search: '', reload: () => {} },
    () => 1,
    (fn, ms) => setTimeout(fn, Math.min(ms || 0, 20)),
    clearTimeout,
  );
  await new Promise(r => setTimeout(r, 30));

  // All conditional sub-options must be HIDDEN when their parent switches are OFF!
  assert.equal(getEl('row-autoArmScope').hidden, true);
  assert.equal(getEl('row-default-cycles').hidden, true);
  assert.equal(getEl('row-seq-options').hidden, true);
  assert.equal(getEl('row-quiet-times').hidden, true);
  assert.equal(getEl('row-keepAwakeAcOnly').hidden, true);
  assert.equal(getEl('row-low-warn-pct').hidden, true);
  assert.equal(getEl('row-checkpoint-thresholds').hidden, true);
  assert.equal(getEl('webhook-config-box').hidden, true);
  assert.equal(getEl('active-schedule-row').hidden, true);
  assert.equal(getEl('set-showSidebarButton').checked, true);

  // Turning parents ON reveals every conditional sub-option cleanly
  mockOverview = {
    ...mockOverview,
    settings: {
      ...mockOverview.settings,
      autoArmByDefault: true,
      queueMode: 'sequential',
      defaultLoopMode: 'until_done',
      quietHoursEnabled: true,
      keepAwakeOn5h: true,
      lowQuotaWarningEnabled: true,
      gracefulCheckpointEnabled: true,
      webhookEnabled: true,
    },
  };
  getEl('btn-refresh-top').click();
  await new Promise(r => setTimeout(r, 30));

  assert.equal(getEl('row-autoArmScope').hidden, false);
  assert.equal(getEl('row-default-cycles').hidden, false);
  assert.equal(getEl('row-seq-options').hidden, false);
  assert.equal(getEl('row-quiet-times').hidden, false);
  assert.equal(getEl('row-keepAwakeAcOnly').hidden, false);
  assert.equal(getEl('row-low-warn-pct').hidden, false);
  assert.equal(getEl('row-checkpoint-thresholds').hidden, false);
  assert.equal(getEl('webhook-config-box').hidden, false);
});

test('Left-sidebar Auto-Resume launcher button mounts under Customizations, shows live queue badge, and opens drawer or focuses native tab', async () => {
  const { code } = buildChatRuntimeBundle(9876543210);
  const body = makeMockNode('body');
  const navList = makeMockNode('div');
  const autoBtn = makeMockNode('button');
  autoBtn.textContent = 'Automations';
  autoBtn.getBoundingClientRect = () => ({ left: 10, top: 80, width: 180, height: 32 });
  const customBtn = makeMockNode('button');
  customBtn.textContent = 'Customizations';
  customBtn.getBoundingClientRect = () => ({ left: 10, top: 116, width: 180, height: 32 });
  navList.append(autoBtn, customBtn);
  body.append(navList);

  let nativeTabEl = null;
  let nativeTabClicks = 0;

  const fakeDoc = {
    body,
    documentElement: body,
    getElementById: () => null,
    createElement: tag => makeMockNode(tag),
    createElementNS: (_ns, tag) => makeMockNode(tag),
    createTextNode: txt => ({ nodeType: 3, textContent: String(txt) }),
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: sel => {
      if (sel.includes('button')) {
        const list = [autoBtn, customBtn];
        if (nativeTabEl) list.push(nativeTabEl);
        return list;
      }
      return [];
    },
  };

  delete globalThis.__agyQuotaAutoResume;
  try {
    const installed = new Function(
      'document',
      'window',
      'location',
      'MutationObserver',
      'navigator',
      `return ${code}`,
    )(
      fakeDoc,
      { innerWidth: 1400, addEventListener: () => {}, removeEventListener: () => {} },
      { pathname: '/' },
      undefined,
      { language: 'en-US' },
    );
    assert.equal(installed, true);
    const api = globalThis.__agyQuotaAutoResume;

    // Initial readState mounts the sidebar launcher right after Customizations
    const st1 = api.readState(9876543210);
    assert.equal(st1.drawerOpen, false);
    assert.equal(navList.children.length, 3);
    const launcherHost = navList.children[2];
    assert.equal(launcherHost.getAttribute('data-agy-auto-resume-launcher'), 'sidebar');

    // Apply global state with 2 armed tasks -> badge shows "2"
    api.applyGlobalState(9876543210, {
      showSidebarButton: true,
      language: 'en',
      armedCount: 2,
      pausedCount: 0,
      limitedUnarmedCount: 0,
      quotaSummary: 'Gemini 100%',
    });
    let navBtn = null;
    let badgeEl = null;
    walkNodes(launcherHost, n => {
      if (n.className === 'qar-nav-btn') navBtn = n;
      if (n.className === 'qar-nav-badge') badgeEl = n;
    });
    assert.ok(navBtn && badgeEl);
    assert.equal(badgeEl.hidden, false);
    assert.equal(badgeEl.textContent, '2');
    assert.equal(badgeEl.dataset.tone, 'accent');

    // Clicking launcher when NO native Auto-Resume tab is open opens the slide-over drawer!
    navBtn.click();
    const st2 = api.readState(9876543210);
    assert.equal(st2.drawerOpen, true);
    assert.ok(st2.pendingActions.some(a => a.type === 'refresh_conversations'));
    const drawerHost = body.children.find(c => c.getAttribute('data-agy-auto-resume-drawer') === 'panel');
    assert.ok(drawerHost, 'clicking sidebar button must mount the slide-over drawer');

    // Clicking launcher again closes the drawer
    navBtn.click();
    assert.equal(api.readState(9876543210).drawerOpen, false);

    // When a native Auto-Resume tab IS already open in the right pane, clicking launcher focuses that tab instead!
    nativeTabEl = makeMockNode('button');
    nativeTabEl.textContent = 'Auto-Resume';
    nativeTabEl.getBoundingClientRect = () => ({ left: 680, top: 10, width: 110, height: 32 });
    nativeTabEl.addEventListener('click', () => { nativeTabClicks++; });
    navBtn.click();
    assert.equal(nativeTabClicks, 1, 'launcher must focus existing native Auto-Resume tab when present');
    assert.equal(api.readState(9876543210).drawerOpen, false);

    // Disabling showSidebarButton removes the sidebar button cleanly
    api.applyGlobalState(9876543210, {
      showSidebarButton: false,
      armedCount: 0,
      pausedCount: 0,
      limitedUnarmedCount: 0,
    });
    assert.equal(navList.children.length, 2, 'disabling showSidebarButton must unmount launcher cleanly');

    api.dispose();
  } finally {
    globalThis.__agyQuotaAutoResume?.dispose?.();
  }
});

test('Sidecar buildGlobalState masks webhook secrets, keeps CDP payload byte-stable, and handleUserAction executes drawer actions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qar-launcher-srv-'));
  const env = { ...process.env, QUOTA_AUTO_RESUME_STATE_DIR: dir };
  const T0 = Date.now();
  const groups = normalizeQuotaGroups([
    { displayName: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.8, resetTime: new Date(T0 + 3600_000).toISOString() }] },
  ]);
  let notifyCount = 0;

  try {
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
      desktopNotifyImpl: async () => { notifyCount++; return true; },
      wakeLock: { setActive: () => {}, isActive: () => false, getStatus: () => ({ active: false }), dispose: () => {} },
    });

    runtime.settingsStore.update({ webhookUrl: 'https://api.telegram.org/bot12345:TOP_SECRET_KEY/sendMessage' });
    await runtime.handleUserAction({ type: 'arm', conversationId: CONV_1, title: 'Drawer Task' });

    // Closed drawer returns compact summary only (no overview payload)
    const compact = await runtime.buildGlobalState({ drawerOpen: false });
    assert.equal(compact.armedCount, 1);
    assert.equal(compact.overview, undefined);
    assert.ok(compact.quotaSummary.includes('Gemini 80%'));

    // Open drawer returns full overview with webhookUrl masked and no volatile nowMs
    const fullA = await runtime.buildGlobalState({ drawerOpen: true, activeConversationId: CONV_1 });
    await new Promise(r => setTimeout(r, 15));
    const fullB = await runtime.buildGlobalState({ drawerOpen: true, activeConversationId: CONV_1 });
    assert.equal(JSON.stringify(fullA), JSON.stringify(fullB), 'open drawer globalState must stay byte-stable across ticks');
    assert.equal(JSON.stringify(fullA).includes('TOP_SECRET_KEY'), false, 'webhook secret must NEVER be pushed to renderer DOM');
    assert.equal(fullA.overview.settings.webhookUrl, 'https://api.telegram.org/bot***/sendMessage');

    // Drawer actions: pause, unpause_all, update_settings, test_notification, clear_queue
    await runtime.handleUserAction({ type: 'pause', conversationId: CONV_1 });
    assert.equal(runtime.scheduler.getState().tasks[CONV_1].status, 'paused');

    await runtime.handleUserAction({ type: 'unpause_all' });
    assert.notEqual(runtime.scheduler.getState().tasks[CONV_1].status, 'paused');

    await runtime.handleUserAction({ type: 'update_settings', settings: { queueMode: 'sequential', showSidebarButton: false } });
    assert.equal(runtime.settingsStore.read().queueMode, 'sequential');
    assert.equal(runtime.settingsStore.read().showSidebarButton, false);

    await runtime.handleUserAction({ type: 'test_notification' });
    assert.equal(notifyCount, 1);

    await runtime.handleUserAction({ type: 'clear_queue' });
    assert.equal(Object.keys(runtime.scheduler.getState().tasks).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
