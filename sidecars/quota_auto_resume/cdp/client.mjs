// CDP transport client for Quota Auto-Resume.
// Discovers the active Antigravity renderer target via DevToolsActivePort,
// maintains WebSocket connections, injects the self-contained widget runtime,
// and synchronizes state + user actions between the page and sidecar scheduler.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loopbackFetch } from '../loopback_fetch.mjs';
import { buildWidgetSharedScript } from '../widget_shared.mjs';
import { buildChatRuntimeBundle } from './widget_runtime.mjs';

const TICK_INTERVAL_MS = 800;
const INSTANCE_TS = Date.now();
const PORT_FILE =
  process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort')
    : process.platform === 'win32'
      ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort')
      : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Antigravity', 'DevToolsActivePort');

// Resolves and verifies the active Antigravity composer origin for this LS session.
export function createComposerOriginResolver(productRoots = [], env = process.env, now = Date.now) {
  let session = null;
  return async function composerOrigin() {
    const address = env.ANTIGRAVITY_LS_ADDRESS;
    const token = env.ANTIGRAVITY_CSRF_TOKEN;
    const match = /^(127\.0\.0\.1|localhost):([1-9]\d{0,4})$/.exec(address || '');
    if (!match || Number(match[2]) > 65535 || !token) {
      session = null;
      return null;
    }
    for (const root of productRoots) {
      let hub;
      try {
        hub = JSON.parse(readFileSync(join(root, 'daemon', 'hub_' + match[2] + '.json'), 'utf8'));
      } catch {
        continue;
      }
      if (hub?.httpPort !== Number(match[2]) || !Number.isInteger(hub.httpsPort) || hub.httpsPort < 1 || hub.httpsPort > 65535) {
        continue;
      }
      const origin = new URL('https://127.0.0.1:' + hub.httpsPort).origin;
      if (!session || session.address !== address || session.token !== token || session.origin !== origin || session.pid !== hub.pid) {
        session = { address, token, origin, pid: hub.pid, verified: false, retryAt: 0, delay: 4000 };
      }
      if (session.verified) return origin;
      if (now() < session.retryAt) return null;
      try {
        const res = await loopbackFetch(`http://${match[1]}:${match[2]}/healthz`, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
        });
        await res.body?.cancel();
        if (res.ok || res.status < 500) {
          session.verified = true;
          return origin;
        }
      } catch {}
      session.retryAt = now() + session.delay;
      session.delay = Math.min(60_000, session.delay * 2);
      return null;
    }
    session = null;
    return null;
  };
}

export function startChatInjector(options = {}) {
  const owner = options.instanceTs ?? INSTANCE_TS;
  const bundle = buildChatRuntimeBundle(owner, { sharedCode: buildWidgetSharedScript() });
  const now = options.now || Date.now;
  const composerOrigin = options.composerOrigin ?? createComposerOriginResolver(options.productRoots, options.env, now);

  const sockets = new Map();
  let cachedTargets = [];
  let lastListAt = 0;
  let stopped = false;
  let busy = false;
  let cdpState = 'unknown'; // 'unknown' | 'missing' | 'unreachable' | 'unverified' | 'ok'
  let lastLogMsg = '';

  const logOnce = msg => {
    if (lastLogMsg !== msg) {
      lastLogMsg = msg;
      console.error('[quota-auto-resume:cdp]', msg);
    }
  };

  const retire = (entry, id) => {
    if (entry.closed) return;
    entry.closed = true;
    for (const cb of entry.pending.values()) cb(undefined);
    entry.pending.clear();
    try { entry.ws.close(); } catch {}
    if (sockets.get(id) === entry) sockets.delete(id);
  };

  const command = (entry, method, params) => new Promise(resolve => {
    if (entry.ws.readyState !== 1) return resolve(undefined);
    const id = entry.nextId++;
    const timer = setTimeout(() => { entry.pending.delete(id); resolve(undefined); }, 3000);
    entry.pending.set(id, msg => { clearTimeout(timer); resolve(msg?.result); });
    try {
      entry.ws.send(JSON.stringify({ id, method, params }));
    } catch {
      clearTimeout(timer);
      entry.pending.delete(id);
      resolve(undefined);
    }
  });

  const evaluate = async (entry, context, expression) => {
    if (!context || context !== entry.context) return undefined;
    return (await command(entry, 'Runtime.evaluate', {
      uniqueContextId: context,
      expression,
      returnByValue: true,
    }))?.result?.value;
  };

  const connect = async target => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const entry = {
      ws,
      pending: new Map(),
      nextId: 1,
      context: null,
      frameId: null,
      origin: new URL(target.url).origin,
      lastPushJson: '',
      lastGlobalPushJson: '',
    };
    await new Promise((resolve, reject) => {
      const fail = msg => { clearTimeout(timer); retire(entry, target.id); reject(new Error(msg)); };
      const timer = setTimeout(() => fail('ws timeout'), 3000);
      ws.onopen = () => { clearTimeout(timer); resolve(undefined); };
      ws.onerror = () => fail('ws error');
    });
    if (stopped) { retire(entry, target.id); throw new Error('stopped'); }
    ws.onmessage = event => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.method === 'Runtime.executionContextCreated') {
          const ctx = msg.params.context;
          if (ctx.auxData?.isDefault && ctx.auxData.frameId === entry.frameId) {
            entry.context = ctx.origin === entry.origin ? ctx.uniqueId : null;
            entry.lastPushJson = '';
            entry.lastGlobalPushJson = '';
          }
        } else if (
          msg.method === 'Runtime.executionContextsCleared' ||
          (msg.method === 'Runtime.executionContextDestroyed' && msg.params.executionContextUniqueId === entry.context)
        ) {
          entry.context = null;
        }
        const cb = entry.pending.get(msg.id);
        if (cb) { entry.pending.delete(msg.id); cb(msg); }
      } catch {}
    };
    ws.onerror = ws.onclose = () => retire(entry, target.id);
    sockets.set(target.id, entry);

    const tree = await command(entry, 'Page.getFrameTree', {});
    entry.frameId = tree?.frameTree?.frame?.id;
    if (!entry.frameId || !(await command(entry, 'Runtime.enable', {}))) {
      retire(entry, target.id);
      throw new Error('failed to initialize CDP runtime');
    }
    return entry;
  };

  const listPages = async () => {
    if (lastListAt && now() - lastListAt < 4000) return cachedTargets;
    let port;
    try {
      port = readFileSync(options.portFile || PORT_FILE, 'utf8').split(/\r?\n/)[0].trim();
    } catch {
      cdpState = 'missing';
      return [];
    }
    try {
      if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
        throw new Error('invalid CDP port');
      }
      const res = await loopbackFetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(3000),
        redirect: 'error',
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const targets = await res.json();
      const origin = await composerOrigin();
      const wsOrigin = new URL('ws://127.0.0.1:' + Number(port)).origin;
      cachedTargets = targets.filter(t => {
        if (!origin || t?.type !== 'page' || typeof t.id !== 'string' || !t.id) return false;
        if (!URL.canParse(t.url) || new URL(t.url).origin !== origin) return false;
        if (!URL.canParse(t.webSocketDebuggerUrl)) return false;
        const ws = new URL(t.webSocketDebuggerUrl);
        return ws.origin === wsOrigin && ws.pathname === '/devtools/page/' + t.id;
      });
      lastListAt = now();
      cdpState = origin ? 'ok' : 'unverified';
      const ids = new Set(cachedTargets.map(t => t.id));
      for (const [id, entry] of sockets) {
        if (!ids.has(id) || entry.origin !== origin) retire(entry, id);
      }
      return cachedTargets;
    } catch (err) {
      cdpState = 'unreachable';
      logOnce('CDP unavailable: ' + err.message);
      return [];
    }
  };

  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const targets = await listPages();
      for (const target of targets) {
        if (stopped) break;
        try {
          const entry = sockets.get(target.id) || (await connect(target));
          const ctx = entry.context;
          if (!ctx) continue;

          const run = expr => evaluate(entry, ctx, expr);
          let state = await run(`globalThis.__agyQuotaAutoResume?.readState(${owner})??null`);
          if (state === undefined || stopped) continue;
          if (state === 'superseded') return await stop();
          if (state?.owner !== owner || state.hash !== bundle.hash) {
            const installed = await run(bundle.code);
            if (installed === 'superseded') return await stop();
            if (!installed || stopped) continue;
            entry.lastPushJson = '';
            entry.lastGlobalPushJson = '';
            state = await run(`globalThis.__agyQuotaAutoResume?.readState(${owner})??null`);
            if (state === undefined || stopped) continue;
          }
          if (!state || state.owner !== owner) continue;

          // Forward renderer quota backup if present.
          if (state.rendererQuota?.groups?.length) {
            options.onRendererQuota?.(state.rendererQuota.groups);
          }

          // Process any user clicks from the inline checkbox.
          if (Array.isArray(state.pendingActions) && state.pendingActions.length) {
            let maxId = 0;
            for (const act of state.pendingActions) {
              maxId = Math.max(maxId, Number(act.id) || 0);
              try {
                await options.onUserAction?.(act);
              } catch {}
            }
            if (maxId > 0) {
              await run(`globalThis.__agyQuotaAutoResume?.ackActions(${owner},${maxId})??false`);
            }
            entry.lastPushJson = '';
            entry.lastGlobalPushJson = '';
          }

          // Feed observed DOM/fiber quota errors into the scheduler and build per-pane UI state.
          const statesByConv = {};
          for (const pane of state.panes || []) {
            if (!pane?.conversationId) continue;
            if (pane.fiberError || pane.domBannerText) {
              await options.onPaneQuotaSignal?.(pane);
            }
            const viewState = options.buildPaneViewState?.(pane.conversationId, pane.modelName);
            if (viewState) statesByConv[pane.conversationId] = viewState;
          }

          const pushJson = JSON.stringify(statesByConv);
          if (pushJson !== entry.lastPushJson) {
            const ok = await run(`globalThis.__agyQuotaAutoResume?.applyStates(${owner},${pushJson})??false`);
            if (ok) entry.lastPushJson = pushJson;
          }

          // Push global launcher badge state (and full overview when the slide-over drawer is open).
          if (typeof options.buildGlobalState === 'function') {
            const globalState = await options.buildGlobalState({
              drawerOpen: Boolean(state.drawerOpen),
              activeConversationId: String(state.activeConversationId || ''),
            });
            if (globalState) {
              const globalJson = JSON.stringify(globalState);
              if (globalJson !== entry.lastGlobalPushJson) {
                const ok = await run(`globalThis.__agyQuotaAutoResume?.applyGlobalState(${owner},${globalJson})??false`);
                if (ok) entry.lastGlobalPushJson = globalJson;
              }
            }
          }
          lastLogMsg = '';
        } catch (err) {
          const entry = sockets.get(target.id);
          if (entry) retire(entry, target.id);
          logOnce(`target ${target.id}: ${err.message}`);
        }
      }
    } finally {
      busy = false;
    }
  };

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    await Promise.all(
      [...sockets].map(async ([id, entry]) => {
        try {
          await evaluate(entry, entry.context, `globalThis.__agyQuotaAutoResume?.owner===${owner}&&globalThis.__agyQuotaAutoResume.dispose()`);
        } finally {
          retire(entry, id);
        }
      }),
    );
  };

  const timer = setInterval(tick, TICK_INTERVAL_MS);
  timer.unref?.();

  return {
    tick,
    stop,
    status: () => cdpState,
  };
}
