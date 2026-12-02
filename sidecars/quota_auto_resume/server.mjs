// Quota Auto-Resume sidecar entrypoint.
// Coordinates:
// 1. 5-hour and weekly quota reset tracking (Language Server RPC + renderer backup + burn-rate analytics)
// 2. Persistent auto-resume scheduler (priority queue, sequential mode, loops, quiet hours, git guard, wake lock)
// 3. Inline chat checkbox injection ("Auto resume task after quota refresh") via CDP
// 4. Native Antigravity AUX_PANE dashboard UI via sidecar_sdk
// 5. Loopback-only authenticated control server for CLI / /auto-resume agent control

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteJsonSync } from './fs_utils.mjs';
import { createSettingsStore, getStateDir, maskSettingsSecrets } from './settings.mjs';
import { createQuotaTracker } from './quota_tracker.mjs';
import { createConversationReader, resolveConversationDirectories } from './conversation_reader.mjs';
import { createConversationDiscovery } from './conversation_discovery.mjs';
import { createResumeScheduler } from './resume_scheduler.mjs';
import { startChatInjector } from './chat_injector.mjs';
import { createSidebarHtml, UI_VERSION } from './sidebar_ui.mjs';
import { getConversationInfo, installAsyncHostRoutes, installEpipeGuard, listConversations, sendResumeMessage } from './host_bridge.mjs';
import { dispatchNotification, sendDesktopNotification } from './notifier.mjs';
import { createWakeLock } from './wake_lock.mjs';
import { startLsWatchdog, startSelfReloadWatcher } from './watchdog.mjs';
import { PLUGIN_VERSION } from './version.mjs';

const SCHEDULER_TICK_MS = 5000;
const MAX_CONTROL_BODY_BYTES = 64 * 1024;
const UI_HTML = createSidebarHtml();

function safeTokenEqual(provided, expected) {
  const a = Buffer.from(String(provided || ''), 'utf8');
  const b = Buffer.from(String(expected || ''), 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

export function createSidecarRuntime(options = {}) {
  const env = options.env || process.env;
  const settingsStore = options.settingsStore || createSettingsStore({ env });
  const quotaTracker = options.quotaTracker || createQuotaTracker({ env });
  const conversationDirs = resolveConversationDirectories(env.ANTIGRAVITY_EXECUTABLE_DATA_DIR);
  const conversationReader = options.conversationReader || createConversationReader({ conversationDirs, env });
  const wakeLock = options.wakeLock || createWakeLock();
  const desktopNotifyImpl = options.desktopNotifyImpl || ((title, body) => sendDesktopNotification(title, body, { env }));
  const fetchImpl = options.fetchImpl || fetch;

  const notify = (title, body, metaOpts = {}) =>
    dispatchNotification(title, body, {
      settings: settingsStore.read(),
      event: metaOpts?.event || 'info',
      meta: metaOpts?.meta || null,
      forceDesktop: Boolean(metaOpts?.forceDesktop),
      desktopNotifyImpl,
      fetchImpl,
    });

  const scheduler = createResumeScheduler({
    quotaTracker,
    settingsStore,
    conversationReader,
    sendMessage: options.sendMessage || ((convId, prompt, opts) => sendResumeMessage(convId, prompt, { ...opts, env })),
    getConversationMeta: options.getConversationMeta || (convId => getConversationInfo(convId, { env })),
    notify,
    wakeLock,
    env,
  });

  const listConversationsFn = options.listConversations || (opts => listConversations({ ...opts, env }));

  const discovery = createConversationDiscovery({
    listConversations: listConversationsFn,
    conversationReader,
    quotaTracker,
    getState: scheduler.getState,
    getObservedQuotaHits: scheduler.getObservedQuotaHits,
    ingestHookEvents: scheduler.ingestHookEvents,
    arm: scheduler.arm,
  });

  let chatInjector = null;
  const activeModelByConv = new Map();
  let cachedDrawerDiscovery = null;
  let lastDrawerDiscoveryMs = 0;

  async function refreshDrawerDiscovery(force = false) {
    const nowMs = Date.now();
    if (!force && cachedDrawerDiscovery && nowMs - lastDrawerDiscoveryMs < 12_000) {
      return cachedDrawerDiscovery;
    }
    try {
      cachedDrawerDiscovery = await discovery.discoverConversations({ limit: 20 });
      lastDrawerDiscoveryMs = Date.now();
    } catch {}
    return cachedDrawerDiscovery;
  }

  async function buildGlobalState({ drawerOpen = false, activeConversationId = '' } = {}) {
    const settings = settingsStore.read();
    const convId = String(activeConversationId || '').trim();
    const overview = scheduler.getOverview(convId, activeModelByConv.get(convId) || '');
    const armed = Array.isArray(overview.armedTasks) ? overview.armedTasks : [];
    const pausedCount = armed.filter(t => t.status === 'paused').length;
    const quotaSummary = (overview.quotaGroups || [])
      .slice(0, 2)
      .map(g => {
        const b5 = (g.buckets || []).find(b => b.window === '5h') || g.buckets?.[0];
        return b5 ? `${g.shortName || g.displayName} ${b5.remainingPct}%` : '';
      })
      .filter(Boolean)
      .join(' · ');

    const conversationsData = drawerOpen ? await refreshDrawerDiscovery(false) : cachedDrawerDiscovery;
    const armedSet = new Set(armed.map(t => t.conversationId));
    const limitedUnarmedCount = Array.isArray(conversationsData?.conversations)
      ? conversationsData.conversations.filter(c => c.hasQuotaError && !armedSet.has(c.conversationId)).length
      : 0;

    if (!drawerOpen) {
      return {
        showSidebarButton: settings.showSidebarButton !== false,
        language: settings.language || 'auto',
        armedCount: armed.length,
        pausedCount,
        limitedUnarmedCount,
        quotaSummary,
      };
    }

    const { nowMs: _omitNow, ...stableOverview } = overview;
    return {
      showSidebarButton: settings.showSidebarButton !== false,
      language: settings.language || 'auto',
      armedCount: armed.length,
      pausedCount,
      limitedUnarmedCount,
      quotaSummary,
      overview: {
        ...stableOverview,
        settings: maskSettingsSecrets(overview.settings),
      },
      conversationsData: conversationsData || null,
    };
  }

  function buildPaneViewState(conversationId, modelName = '') {
    if (modelName) activeModelByConv.set(conversationId, modelName);
    const settings = settingsStore.read();
    const convState = scheduler.getConversationState(conversationId, {
      modelName: modelName || activeModelByConv.get(conversationId) || '',
    });
    return {
      ...convState,
      showInlineCheckbox: settings.showInlineCheckbox !== false,
      showBothTimersInline: settings.showBothTimersInline !== false,
      defaultResumePrompt: settings.resumePrompt,
      defaultLoopMode: settings.defaultLoopMode || 'once',
      defaultMaxCycles: settings.defaultMaxCycles || 3,
      customPromptPresets: settings.customPromptPresets || [],
      language: settings.language || 'auto',
      widget: settings.widget,
    };
  }

  async function handleUserAction(action) {
    if (!action || typeof action !== 'object') return;
    if (action.type === 'update_widget' && action.widget && typeof action.widget === 'object') {
      settingsStore.update({ widget: action.widget });
      return;
    }
    if (action.type === 'reset_widget') {
      settingsStore.update({ resetWidget: true });
      return;
    }
    if (action.type === 'update_settings' && action.settings && typeof action.settings === 'object') {
      const updated = settingsStore.update(action.settings);
      scheduler.updateWakeLock(updated);
      return;
    }
    if (action.type === 'pause_all') {
      scheduler.pauseAllTasks();
      return;
    }
    if (action.type === 'unpause_all') {
      await scheduler.unpauseAllTasks({ includeGitGuard: Boolean(action.includeGitGuard) });
      return;
    }
    if (action.type === 'clear_queue') {
      scheduler.clearQueue('queue_cleared');
      return;
    }
    if (action.type === 'arm_all_limited') {
      await discovery.armAllQuotaLimited({});
      await refreshDrawerDiscovery(true);
      return;
    }
    if (action.type === 'refresh_quota') {
      await quotaTracker.getSnapshot(true);
      await scheduler.tick();
      return;
    }
    if (action.type === 'refresh_conversations') {
      await refreshDrawerDiscovery(true);
      return;
    }
    if (action.type === 'test_notification') {
      await dispatchNotification(
        'Auto-Resume',
        'Test notification — alerts and webhooks are configured correctly.',
        {
          settings: settingsStore.read(),
          event: 'test',
          forceDesktop: true,
          desktopNotifyImpl,
          fetchImpl,
        },
      );
      return;
    }
    const convId = action.conversationId;
    if (!convId) return;
    if (action.type === 'arm') {
      await scheduler.arm(convId, {
        projectId: action.projectId || '',
        title: action.title || '',
        modelName: action.modelName || activeModelByConv.get(convId) || '',
        quotaGroup: action.quotaGroup || '',
        resumePrompt: action.resumePrompt,
        loopMode: action.loopMode,
        maxCycles: action.maxCycles,
        lastUserInput: action.lastUserInput,
        workspacePaths: action.workspacePaths,
      });
    } else if (action.type === 'disarm') {
      scheduler.disarm(convId, 'user_unchecked');
    } else if (action.type === 'pause') {
      scheduler.pauseTask(convId);
    } else if (action.type === 'update_prompt') {
      if (scheduler.getState().tasks[convId]) {
        scheduler.updateTask(convId, { resumePrompt: action.resumePrompt });
      } else {
        settingsStore.update({ resumePrompt: action.resumePrompt });
      }
    } else if (action.type === 'toggle_loop') {
      const existing = scheduler.getState().tasks[convId];
      if (existing) {
        const nextMode = action.loopMode || (existing.loopMode === 'until_done' ? 'once' : 'until_done');
        scheduler.updateTask(convId, {
          loopMode: nextMode,
          ...(action.maxCycles !== undefined ? { maxCycles: action.maxCycles } : {}),
        });
      }
    } else if (action.type === 'unpause') {
      await scheduler.unpauseTask(convId);
    } else if (action.type === 'resume_now') {
      await scheduler.resumeNow(convId);
    } else if (action.type === 'snooze') {
      const minutes = Number(action.minutes ?? 15);
      if (scheduler.getState().tasks[convId]) {
        scheduler.snoozeTask(convId, minutes);
      } else {
        await scheduler.arm(convId, {
          modelName: action.modelName || activeModelByConv.get(convId) || '',
          resumePrompt: action.resumePrompt,
          delayMinutes: minutes,
        });
      }
    } else if (action.type === 'schedule') {
      const scheduleTime = String(action.scheduleTime || '').trim();
      if (!scheduleTime) return;
      if (scheduler.getState().tasks[convId]) {
        scheduler.updateTask(convId, { scheduleTime });
      } else {
        await scheduler.arm(convId, {
          modelName: action.modelName || activeModelByConv.get(convId) || '',
          resumePrompt: action.resumePrompt,
          scheduleTime,
        });
      }
    } else if (action.type === 'clear_schedule') {
      if (scheduler.getState().tasks[convId]) {
        scheduler.updateTask(convId, { clearSchedule: true });
      }
    }
  }

  async function handlePaneQuotaSignal(pane) {
    const errorText = pane.fiberError || pane.domBannerText || '';
    if (!errorText) return;
    await scheduler.observeQuotaHit(pane.conversationId, {
      errorText,
      modelName: pane.modelName || '',
      source: pane.fiberError ? 'renderer_fiber' : 'dom_banner',
    });
  }

  function createApiHandlers(getDefaults = () => ({ conversationId: '', projectId: '' })) {
    const resolveConvId = data => String(data?.conversationId || getDefaults().conversationId || '').trim();
    const resolveProjectId = (data, convId) => {
      const explicit = String(data?.projectId || '').trim();
      if (explicit) return explicit;
      const defaults = getDefaults();
      if (!data?.conversationId || (defaults.conversationId && convId === defaults.conversationId)) {
        return String(defaults.projectId || '').trim();
      }
      return '';
    };

    return {
      '/api/overview': async (data = {}) => {
        await quotaTracker.getSnapshot(false);
        const convId = resolveConvId(data);
        const overview = scheduler.getOverview(convId, activeModelByConv.get(convId) || '');
        return {
          uiVersion: UI_VERSION,
          pluginVersion: PLUGIN_VERSION,
          cdpStatus: chatInjector?.status?.() ?? 'unknown',
          ...overview,
        };
      },

      '/api/arm': async (data = {}) => {
        const convId = resolveConvId(data);
        const task = await scheduler.arm(convId, {
          projectId: resolveProjectId(data, convId),
          title: data.title || '',
          modelName: data.modelName || activeModelByConv.get(convId) || '',
          quotaGroup: data.quotaGroup || '',
          resumePrompt: data.resumePrompt,
          loopMode: data.loopMode,
          maxCycles: data.maxCycles,
          priority: data.priority,
          scheduledAtMs: data.scheduledAtMs,
          scheduledAt: data.scheduledAt,
          delayMinutes: data.delayMinutes,
          scheduleTime: data.scheduleTime,
          lastUserInput: data.lastUserInput,
          workspacePaths: data.workspacePaths,
        });
        void chatInjector?.tick?.();
        return { ok: true, task };
      },

      '/api/disarm': (data = {}) => {
        const convId = resolveConvId(data);
        const ok = scheduler.disarm(convId, data.reason || 'user_unchecked');
        void chatInjector?.tick?.();
        return { ok };
      },

      '/api/update-task': (data = {}) => {
        const convId = resolveConvId(data);
        const task = scheduler.updateTask(convId, data);
        void chatInjector?.tick?.();
        return { ok: Boolean(task), task };
      },

      '/api/reorder-task': (data = {}) => {
        const convId = resolveConvId(data);
        const target = data.direction ?? data.priority;
        const tasks = scheduler.reorderTask(convId, target);
        void chatInjector?.tick?.();
        return { ok: Boolean(tasks), armedTasks: tasks || [] };
      },

      '/api/snooze-task': (data = {}) => {
        const convId = resolveConvId(data);
        const task = scheduler.snoozeTask(convId, data.minutes ?? 15);
        void chatInjector?.tick?.();
        return { ok: Boolean(task), task };
      },

      '/api/pause-task': (data = {}) => {
        const convId = resolveConvId(data);
        const task = scheduler.pauseTask(convId);
        void chatInjector?.tick?.();
        return { ok: Boolean(task), task };
      },

      '/api/unpause-task': async (data = {}) => {
        const convId = resolveConvId(data);
        const task = await scheduler.unpauseTask(convId);
        void chatInjector?.tick?.();
        return { ok: Boolean(task), task };
      },

      '/api/pause-all': () => {
        const res = scheduler.pauseAllTasks();
        void chatInjector?.tick?.();
        return { ok: true, ...res };
      },

      '/api/unpause-all': async (data = {}) => {
        const res = await scheduler.unpauseAllTasks({ includeGitGuard: Boolean(data?.includeGitGuard) });
        void chatInjector?.tick?.();
        return { ok: true, ...res };
      },

      '/api/clear-queue': () => {
        const res = scheduler.clearQueue('queue_cleared');
        void chatInjector?.tick?.();
        return { ok: true, ...res };
      },

      '/api/conversations': async (data = {}) => {
        await quotaTracker.getSnapshot(false).catch(() => null);
        return discovery.discoverConversations({
          limit: data.limit,
          projectId: data.projectId !== undefined ? String(data.projectId || '') : '',
          onlyQuotaLimited: Boolean(data.onlyQuotaLimited),
          includeArchived: Boolean(data.includeArchived),
        });
      },

      '/api/arm-all-limited': async (data = {}) => {
        await quotaTracker.getSnapshot(false).catch(() => null);
        const res = await discovery.armAllQuotaLimited({
          projectId: data.projectId !== undefined ? String(data.projectId || '') : '',
          resumePrompt: data.resumePrompt,
          loopMode: data.loopMode,
          maxCycles: data.maxCycles,
          skipAlreadyArmed: data.skipAlreadyArmed !== false,
          limit: data.limit,
        });
        void chatInjector?.tick?.();
        return res;
      },

      '/api/arm-batch': async (data = {}) => {
        await quotaTracker.getSnapshot(false).catch(() => null);
        const res = await discovery.armBatch(Array.isArray(data.conversationIds) ? data.conversationIds : [], {
          projectId: data.projectId !== undefined ? String(data.projectId || '') : '',
          resumePrompt: data.resumePrompt,
          loopMode: data.loopMode,
          maxCycles: data.maxCycles,
          skipAlreadyArmed: data.skipAlreadyArmed !== false,
        });
        void chatInjector?.tick?.();
        return res;
      },

      '/api/clear-history': () => {
        scheduler.clearHistory();
        return { ok: true };
      },

      '/api/history': (data = {}) => {
        return {
          ok: true,
          ...scheduler.getHistory({
            limit: data.limit,
            conversationId: data.conversationId,
            status: data.status,
          }),
        };
      },

      '/api/save-checkpoint': (data = {}) => {
        const convId = resolveConvId(data);
        const checkpoint = scheduler.saveCheckpoint(convId, {
          done: data.done,
          nextStep: data.nextStep,
          files: data.files,
        });
        void chatInjector?.tick?.();
        return { ok: true, checkpoint };
      },

      '/api/resume-now': async (data = {}) => {
        const convId = resolveConvId(data);
        const res = await scheduler.resumeNow(convId);
        void chatInjector?.tick?.();
        return res;
      },

      '/api/refresh-quota': async () => {
        const snap = await quotaTracker.getSnapshot(true);
        await scheduler.tick();
        return { ok: true, quotaGroups: snap.groups, fetchedAtMs: snap.fetchedAtMs };
      },

      '/api/settings': (data = {}) => {
        const hasPatch = Boolean(data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length > 0);
        const result = hasPatch ? settingsStore.update(data) : settingsStore.read();
        if (hasPatch) {
          scheduler.updateWakeLock(result);
          void chatInjector?.tick?.();
        }
        return result;
      },

      '/api/test-notification': async () => {
        const res = await dispatchNotification(
          'Auto-Resume',
          'Test notification — alerts and webhooks are configured correctly.',
          {
            settings: settingsStore.read(),
            event: 'test',
            forceDesktop: true,
            desktopNotifyImpl,
            fetchImpl,
          },
        );
        return res;
      },
    };
  }

  async function startPanel(loadSdk = () => import('sidecar_sdk')) {
    if (!env.ANTIGRAVITY_SIDECAR_UI_TOKEN?.trim()) {
      console.error('[quota-auto-resume] sidebar disabled: missing ANTIGRAVITY_SIDECAR_UI_TOKEN');
      return null;
    }
    const { SidecarApp } = await loadSdk();
    const app = new SidecarApp();

    app.page('/', () => UI_HTML);
    app.page('/ui.html', () => UI_HTML);

    const handlers = createApiHandlers(() => ({
      conversationId: app.config?.conversationId || '',
      projectId: app.config?.projectId || '',
    }));

    for (const [route, handler] of Object.entries(handlers)) {
      app.api(route, handler, 'POST');
    }

    const ready = app.run();
    installAsyncHostRoutes(app, { env });
    await ready;
    return app;
  }

  async function startControlServer() {
    const token = randomBytes(32).toString('hex');
    const controlFilePath = join(getStateDir(env), 'control.json');
    const handlers = createApiHandlers();

    const server = createServer((req, res) => {
      const sendJson = (status, obj) => {
        const body = JSON.stringify(obj);
        res.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
        });
        res.end(body);
      };

      const authHeader = String(req.headers.authorization || '');
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const headerToken = bearer || String(req.headers['x-control-token'] || '').trim();
      if (!safeTokenEqual(headerToken, token)) {
        return sendJson(401, { ok: false, error: 'Unauthorized' });
      }
      if (req.method !== 'POST') {
        return sendJson(405, { ok: false, error: 'Method Not Allowed' });
      }

      const urlPath = (req.url || '').split('?')[0];
      const handler = handlers[urlPath];
      if (!handler) {
        return sendJson(404, { ok: false, error: 'Not Found' });
      }

      let size = 0;
      const chunks = [];
      let aborted = false;
      req.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_CONTROL_BODY_BYTES) {
          aborted = true;
          sendJson(413, { ok: false, error: 'Payload Too Large' });
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', async () => {
        if (aborted) return;
        let payload = {};
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (raw) {
          try {
            payload = JSON.parse(raw);
          } catch {
            return sendJson(400, { ok: false, error: 'Invalid JSON' });
          }
          if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return sendJson(400, { ok: false, error: 'JSON body must be an object' });
          }
        }
        try {
          const result = await handler(payload);
          sendJson(200, result);
        } catch (err) {
          sendJson(400, { ok: false, error: String(err?.message || err || 'Request failed') });
        }
      });
    });

    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', rejectListen);
        resolveListen(undefined);
      });
    });

    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    server.unref?.();

    const meta = { pid: process.pid, port, token, startedAtMs: Date.now() };
    try {
      atomicWriteJsonSync(controlFilePath, meta, { mode: 0o600 });
    } catch (err) {
      console.error('[quota-auto-resume] failed to write control.json:', err?.message || err);
    }

    const close = async () => {
      try {
        const current = JSON.parse(readFileSync(controlFilePath, 'utf8'));
        if (current?.pid === process.pid) {
          rmSync(controlFilePath, { force: true });
        }
      } catch {}
      await new Promise(resolveClose => server.close(() => resolveClose(undefined)));
    };

    return { port, token, controlFilePath, close };
  }

  function startBackgroundServices() {
    const productRoots = conversationDirs.map(dir => dirname(dir));
    chatInjector = startChatInjector({
      productRoots,
      env,
      buildPaneViewState,
      buildGlobalState,
      onUserAction: handleUserAction,
      onPaneQuotaSignal: handlePaneQuotaSignal,
      onRendererQuota: groups => quotaTracker.observeRendererQuota(groups),
    });

    let controlServer = null;
    let stopped = false;
    let controlServerPromise = null;
    if (options.enableControlServer !== false) {
      controlServerPromise = startControlServer()
        .then(async srv => {
          if (stopped) {
            await srv.close();
            return null;
          }
          controlServer = srv;
          return srv;
        })
        .catch(err => {
          console.error('[quota-auto-resume] control server error:', err?.message || err);
          return null;
        });
    }

    // Warm quota snapshot and start wall-clock scheduler loop.
    void quotaTracker.getSnapshot(false).then(() => scheduler.tick({ detectWakeJump: true })).catch(() => {});
    const schedTimer = setInterval(() => {
      void scheduler.tick({ detectWakeJump: true }).catch(err => console.error('[quota-auto-resume] tick error:', err?.message || err));
    }, SCHEDULER_TICK_MS);
    schedTimer.unref?.();

    return {
      stop: async () => {
        stopped = true;
        clearInterval(schedTimer);
        quotaTracker.flushHistory?.(true);
        wakeLock.dispose();
        if (controlServerPromise) await controlServerPromise.catch(() => {});
        await controlServer?.close?.();
        controlServer = null;
        await chatInjector?.stop();
      },
    };
  }

  return {
    settingsStore,
    quotaTracker,
    conversationReader,
    scheduler,
    discovery,
    wakeLock,
    buildGlobalState,
    handleUserAction,
    startPanel,
    startControlServer,
    startBackgroundServices,
  };
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  installEpipeGuard();
  const runtime = createSidecarRuntime();
  const bg = runtime.startBackgroundServices();

  let stopping = false;
  const shutdown = async reason => {
    if (stopping) return;
    stopping = true;
    stopReload();
    stopWatchdog();
    console.log('[quota-auto-resume] stopping:', reason);
    try { await bg.stop(); }
    finally { process.exit(0); }
  };

  const stopReload = startSelfReloadWatcher(dirname(fileURLToPath(import.meta.url)), () => void shutdown('plugin files updated'));
  const stopWatchdog = startLsWatchdog(process.env.ANTIGRAVITY_LS_ADDRESS, shutdown);
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => void shutdown(sig));

  if (process.env.ANTIGRAVITY_SIDECAR_WEB_PORT) {
    await runtime.startPanel();
  }
}
