#!/usr/bin/env node
// Zero-dependency stdio MCP server for Quota Auto-Resume.
// Wraps the sidecar's authenticated loopback control server (control.json) so agents and
// embedded MCP App UI cards (`ui://quota-auto-resume/dashboard.html`) can inspect quota
// timers/sparklines, discover quota-limited chats, save Graceful Checkpoints, and manage
// the auto-resume queue & settings without terminal commands or CDP flags.

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { callSidecarControl } from './auto-resume-cli.mjs';
import { createConversationDiscovery } from '../sidecars/quota_auto_resume/conversation_discovery.mjs';
import { createConversationReader, resolveConversationDirectories } from '../sidecars/quota_auto_resume/conversation_reader.mjs';
import { isConversationId } from '../sidecars/quota_auto_resume/host_bridge.mjs';
import { loopbackFetch } from '../sidecars/quota_auto_resume/loopback_fetch.mjs';
import { createMcpAppHtml, MCP_APP_MIME_TYPE, MCP_APP_URI } from '../sidecars/quota_auto_resume/mcp_app_ui.mjs';
import { createSettingsStore, getStateDir, maskSettingsSecrets } from '../sidecars/quota_auto_resume/settings.mjs';
import { MAX_HISTORY, saveHandoffCheckpoint } from '../sidecars/quota_auto_resume/state_store.mjs';
import { PLUGIN_VERSION } from '../sidecars/quota_auto_resume/version.mjs';

export { MCP_APP_MIME_TYPE, MCP_APP_URI };

export const SERVER_INFO = Object.freeze({
  name: 'quota-auto-resume',
  version: PLUGIN_VERSION,
});

const SUPPORTED_PROTOCOL_VERSION = '2024-11-05';

const INLINE_UI_META = Object.freeze({
  ui: Object.freeze({ resourceUri: MCP_APP_URI }),
  'ui/resourceUri': MCP_APP_URI,
});

const ENTRYPOINT_UI_META = Object.freeze({
  ui: Object.freeze({ resourceUri: MCP_APP_URI }),
  'ui/resourceUri': MCP_APP_URI,
  'com.google.antigravity/ui': Object.freeze({
    entrypoints: Object.freeze([
      Object.freeze({ type: 'aux_pane', title: 'Auto-Resume' }),
      Object.freeze({ type: 'global', title: 'Auto-Resume' }),
    ]),
  }),
});

const APP_ONLY_META = Object.freeze({
  ui: Object.freeze({ visibility: Object.freeze(['app']) }),
});

export const MCP_RESOURCES = Object.freeze([
  {
    uri: 'auto-resume://status',
    name: 'Auto-Resume Status',
    description:
      'Live 5-hour and weekly quota percentages, reset timers, burn-rate predictions, sparkline analytics, quiet hours, and wake lock status.',
    mimeType: 'application/json',
  },
  {
    uri: 'auto-resume://queue',
    name: 'Auto-Resume Queue',
    description: 'Priority-ordered list of armed and scheduled conversations along with queue mode and stats.',
    mimeType: 'application/json',
  },
  {
    uri: 'auto-resume://history',
    name: 'Auto-Resume History',
    description: 'Recent auto-resume completion, resume, cancellation, and failure events with lifetime wait-savings stats.',
    mimeType: 'application/json',
  },
  {
    uri: MCP_APP_URI,
    name: 'Auto-Resume Interactive Dashboard',
    description:
      'Interactive MCP App UI displaying 5-hour/weekly quota sparklines, live countdowns, and Arm/Snooze/Pause/Resume Now controls directly in chat without CDP.',
    mimeType: MCP_APP_MIME_TYPE,
    _meta: { ui: { prefersBorder: false } },
  },
]);

export const MCP_TOOLS = Object.freeze([
  {
    name: 'get_quota_status',
    description:
      'Get current 5-hour and weekly quota percentages, reset countdown timers, burn-rate predictions, sparkline analytics, quiet hours, wake lock status, and optionally a specific conversation state. Renders an interactive MCP App card inline in chat.',
    _meta: INLINE_UI_META,
    annotations: {
      title: 'Get Quota Status',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: {
          type: 'string',
          description: 'Optional conversation UUID to include active auto-resume status for.',
        },
        refresh: {
          type: 'boolean',
          description: 'If true, force-refreshes quota timers from the Antigravity Language Server before returning.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_queue',
    description:
      'List all conversations currently armed or scheduled in the Auto-Resume queue in priority order. Renders an interactive MCP App card inline in chat.',
    _meta: INLINE_UI_META,
    annotations: {
      title: 'List Auto-Resume Queue',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'open_dashboard',
    description:
      'Open the interactive Auto-Resume MCP App dashboard (quota sparklines, armed queue, and quota-limited chat discovery) in the side pane or full-page view without requiring CDP.',
    _meta: ENTRYPOINT_UI_META,
    annotations: {
      title: 'Open Auto-Resume Dashboard',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: {
          type: 'string',
          description: 'Optional conversation UUID to highlight in the dashboard.',
        },
        refresh: {
          type: 'boolean',
          description: 'If true, force-refreshes quota timers before opening.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_conversations',
    description:
      'Discover recent interactive conversations via ConversationService/ListConversations, highlighting background chats currently stopped on a quota limit.',
    _meta: INLINE_UI_META,
    annotations: {
      title: 'List Recent Conversations',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum number of recent conversations to inspect (default 25).',
        },
        projectId: {
          type: 'string',
          description: 'Optional project ID filter.',
        },
        onlyQuotaLimited: {
          type: 'boolean',
          description: 'If true, return only conversations currently stopped on a quota limit.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'arm_all_limited',
    description:
      'Bulk-arm all discovered recent conversations that are currently stopped on a quota limit and not yet in the Auto-Resume queue.',
    annotations: {
      title: 'Queue All Quota-Limited Chats',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID filter.' },
        resumePrompt: { type: 'string', description: 'Optional custom resume prompt for newly armed chats.' },
        loopMode: { type: 'string', enum: ['once', 'until_done'], description: 'Optional loop mode override.' },
        maxCycles: { type: 'integer', minimum: 1, maximum: 20, description: 'Optional max cycles in until_done mode.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'arm_conversation',
    description:
      'Arm a conversation for automatic resume after quota refresh, or schedule a delayed launch at HH:MM / after N minutes.',
    annotations: {
      title: 'Arm Conversation',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      required: ['conversationId'],
      properties: {
        conversationId: { type: 'string', description: 'Conversation UUID to arm.' },
        projectId: { type: 'string', description: 'Optional project ID (preserves project context for cross-project background chats).' },
        resumePrompt: {
          type: 'string',
          description:
            'Custom prompt to send on resume (supports {lastTask}, {handoff}, {branch}, {pauseDuration}, {cycle}, {remainingCycles}).',
        },
        quotaGroup: { type: 'string', description: 'Optional quota group name (e.g. "Gemini Models", "Claude & GPT Models").' },
        modelName: { type: 'string', description: 'Optional model display name.' },
        title: { type: 'string', description: 'Optional conversation title.' },
        loopMode: { type: 'string', enum: ['once', 'until_done'], description: 'Single resume (once) or repeat until done (until_done).' },
        maxCycles: { type: 'integer', minimum: 1, maximum: 20, description: 'Maximum cycles in until_done loop mode.' },
        priority: { type: 'integer', minimum: 0, description: 'Optional 0-based queue priority.' },
        scheduleTime: { type: 'string', description: 'Optional local wall-clock time HH:MM for delayed launch.' },
        delayMinutes: { type: 'integer', minimum: 1, maximum: 10080, description: 'Optional delay in minutes for scheduled launch.' },
        scheduledAtMs: { type: 'number', description: 'Optional epoch timestamp in ms for scheduled launch.' },
        workspacePaths: { type: 'array', items: { type: 'string' }, description: 'Optional workspace paths for Git / Branch Guard.' },
        lastUserInput: { type: 'string', description: 'Optional last user task summary for {lastTask}.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'disarm_conversation',
    description: 'Cancel / disarm automatic resume for a conversation.',
    annotations: {
      title: 'Disarm Conversation',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      required: ['conversationId'],
      properties: {
        conversationId: { type: 'string', description: 'Conversation UUID to disarm.' },
        reason: { type: 'string', description: 'Optional cancellation reason.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'update_task',
    description:
      'Update an armed task in the queue: change prompt, quota group, loop mode, max cycles, priority, snooze by N minutes, reschedule, or pause/unpause.',
    annotations: {
      title: 'Update Queued Task',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      required: ['conversationId'],
      properties: {
        conversationId: { type: 'string', description: 'Conversation UUID of the armed task.' },
        resumePrompt: { type: 'string', description: 'Updated resume prompt (supports {lastTask}, {handoff}, {branch}, etc.).' },
        quotaGroup: { type: 'string', description: 'Updated quota group.' },
        loopMode: { type: 'string', enum: ['once', 'until_done'], description: 'Updated loop mode.' },
        maxCycles: { type: 'integer', minimum: 1, maximum: 20, description: 'Updated max cycles.' },
        priority: { type: 'integer', minimum: 0, description: 'Updated 0-based priority index.' },
        snoozeMinutes: { type: 'integer', minimum: 1, maximum: 1440, description: 'Delay task execution by N minutes.' },
        scheduleTime: { type: 'string', description: 'Schedule / reschedule at local HH:MM.' },
        delayMinutes: { type: 'integer', minimum: 1, maximum: 10080, description: 'Schedule / reschedule N minutes from now.' },
        clearSchedule: { type: 'boolean', description: 'If true, clears any scheduled / snoozed timer.' },
        paused: { type: 'boolean', description: 'Pause (true) or unpause (false) this task.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'bulk_queue_action',
    description: 'App-only bulk action (pause/unpause/clear queue, clear history, or send test notification) invoked by the interactive MCP App UI.',
    _meta: APP_ONLY_META,
    annotations: {
      title: 'Bulk Queue Action',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['pause_all', 'unpause_all', 'clear_queue', 'clear_history', 'test_notification'] },
        includeGitGuard: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'resume_now',
    description: 'Trigger an immediate resume message for a conversation (arms first if not already queued).',
    annotations: {
      title: 'Resume Conversation Now',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      required: ['conversationId'],
      properties: {
        conversationId: { type: 'string', description: 'Conversation UUID to resume immediately.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_history',
    description: 'Get recent auto-resume history events (resumed, completed, canceled, failed) and cumulative wait-savings stats.',
    annotations: {
      title: 'Get Auto-Resume History',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: MAX_HISTORY, description: 'Maximum number of history entries to return.' },
        conversationId: { type: 'string', description: 'Optional conversation UUID filter.' },
        status: { type: 'string', enum: ['resumed', 'completed', 'canceled', 'failed'], description: 'Optional status filter.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_settings',
    description:
      'Read current Quota Auto-Resume plugin settings (queue mode, quiet hours, webhook config with secrets masked, checkpoint thresholds, presets, etc.).',
    annotations: {
      title: 'Get Auto-Resume Settings',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'update_settings',
    description: 'Update one or more Quota Auto-Resume settings (validated & persisted immediately; returned webhookUrl is masked).',
    annotations: {
      title: 'Update Auto-Resume Settings',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        autoArmByDefault: { type: 'boolean' },
        autoArmScope: { type: 'string', enum: ['all', '5h_only'] },
        resumePrompt: { type: 'string' },
        resetBufferSec: { type: 'integer', minimum: 0, maximum: 300 },
        verifyQuotaBeforeResume: { type: 'boolean' },
        maxRetries: { type: 'integer', minimum: 1, maximum: 10 },
        queueMode: { type: 'string', enum: ['parallel', 'sequential'] },
        queueWaitForIdle: { type: 'boolean' },
        queueStaggerSec: { type: 'integer', minimum: 0, maximum: 600 },
        defaultLoopMode: { type: 'string', enum: ['once', 'until_done'] },
        defaultMaxCycles: { type: 'integer', minimum: 1, maximum: 20 },
        quietHoursEnabled: { type: 'boolean' },
        quietHoursStart: { type: 'string', description: 'Local HH:MM start time.' },
        quietHoursEnd: { type: 'string', description: 'Local HH:MM end time.' },
        gitGuardEnabled: { type: 'boolean' },
        lowQuotaWarningEnabled: { type: 'boolean' },
        lowQuotaWarningPct: { type: 'integer', minimum: 5, maximum: 50 },
        gracefulCheckpointEnabled: { type: 'boolean' },
        gracefulCheckpointPct: { type: 'integer', minimum: 1, maximum: 25 },
        gracefulCheckpointEtaMin: { type: 'integer', minimum: 1, maximum: 30 },
        keepAwakeOn5h: { type: 'boolean' },
        keepAwakeAcOnly: { type: 'boolean' },
        notifyOnResume: { type: 'boolean' },
        notifyOnArm: { type: 'boolean' },
        webhookEnabled: { type: 'boolean' },
        webhookType: { type: 'string', enum: ['auto', 'telegram', 'discord', 'slack', 'ntfy', 'generic'] },
        webhookUrl: { type: 'string' },
        webhookTelegramChatId: { type: 'string' },
        webhookEvents: {
          type: 'object',
          properties: {
            resumed: { type: 'boolean' },
            completed: { type: 'boolean' },
            failed: { type: 'boolean' },
            low_quota: { type: 'boolean' },
            git_guard_paused: { type: 'boolean' },
            armed: { type: 'boolean' },
          },
          additionalProperties: false,
        },
        language: { type: 'string', enum: ['auto', 'en', 'ru'] },
        showInlineCheckbox: { type: 'boolean' },
        showSidebarButton: { type: 'boolean' },
        showBothTimersInline: { type: 'boolean' },
        customPromptPresets: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              prompt: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
        widget: { type: 'object', description: 'Partial inline chat widget style, layout, element, or display patch.' },
        resetWidget: { type: 'boolean', description: 'If true, resets inline chat widget settings to defaults.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'save_checkpoint',
    description:
      'Save a Graceful Checkpoint handoff note (completed work, exact next step, and touched files) for a conversation so the {handoff} variable is populated when Auto-Resume continues.',
    annotations: {
      title: 'Save Graceful Checkpoint',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      required: ['conversationId'],
      properties: {
        conversationId: { type: 'string', description: 'Conversation UUID for this checkpoint.' },
        done: { type: 'string', description: 'Concise summary of what has already been completed.' },
        nextStep: { type: 'string', description: 'Exact next step to execute once quota refreshes.' },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of relevant or recently modified file paths.',
        },
      },
      additionalProperties: false,
    },
  },
]);

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function maskOverviewSecrets(overview) {
  if (!overview || typeof overview !== 'object') return overview;
  if (!overview.settings || typeof overview.settings !== 'object') return overview;
  return {
    ...overview,
    settings: maskSettingsSecrets(overview.settings),
  };
}

function readOfflineOverview(env = process.env) {
  const dir = getStateDir(env);
  const state = readJsonSafe(join(dir, 'state.json')) || { tasks: {}, history: [], stats: { totalResumed: 0, totalSavedWaitMs: 0 } };
  const snapshot = readJsonSafe(join(dir, 'quota_snapshot.json'));
  const settings = maskSettingsSecrets(createSettingsStore({ env }).read());
  const armedTasks = Object.values(state.tasks || {}).sort((a, b) => {
    const pa = Number.isFinite(a?.priority) ? a.priority : Number.MAX_SAFE_INTEGER;
    const pb = Number.isFinite(b?.priority) ? b.priority : Number.MAX_SAFE_INTEGER;
    if (pa !== pb) return pa - pb;
    return (a?.targetResetAtMs || Infinity) - (b?.targetResetAtMs || Infinity);
  });
  return {
    offline: true,
    pluginVersion: PLUGIN_VERSION,
    nowMs: Date.now(),
    quotaGroups: Array.isArray(snapshot?.groups) ? snapshot.groups : [],
    quotaFetchedAtMs: snapshot?.updatedAtMs || 0,
    settings,
    armedTasks,
    history: Array.isArray(state.history) ? state.history.slice(0, MAX_HISTORY) : [],
    stats: state.stats || { totalResumed: 0, totalSavedWaitMs: 0 },
  };
}

function filterHistoryPayload(allHistory, stats, { limit = MAX_HISTORY, conversationId = '', status = '' } = {}, extra = {}) {
  const maxItems = Math.max(1, Math.min(MAX_HISTORY, Math.floor(Number(limit) || MAX_HISTORY)));
  const convFilter = String(conversationId || '').trim();
  const statusFilter = String(status || '').trim();
  let items = Array.isArray(allHistory) ? allHistory : [];
  if (convFilter) items = items.filter(h => h?.conversationId === convFilter);
  if (statusFilter) items = items.filter(h => h?.status === statusFilter);
  return {
    ...extra,
    history: items.slice(0, maxItems),
    totalCount: items.length,
    stats: stats || { totalResumed: 0, totalSavedWaitMs: 0 },
  };
}

function okToolResult(data) {
  const structured = data && typeof data === 'object' && !Array.isArray(data) ? data : { data };
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    structuredContent: structured,
    isError: false,
  };
}

function errToolResult(message, extra = null) {
  const payload = extra ? { ok: false, error: message, ...extra } : { ok: false, error: message };
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: true,
  };
}

export function createMcpHandler({ env = process.env, fetchImpl = loopbackFetch } = {}) {
  const call = (route, payload = {}) => callSidecarControl(route, payload, { env, fetchImpl });

  async function fetchStatusData(params = {}) {
    if (params.refresh === true) {
      await call('/api/refresh-quota', {});
    }
    const res = await call('/api/overview', params.conversationId ? { conversationId: params.conversationId } : {});
    if (res.connected && res.ok) {
      return maskOverviewSecrets(res.data);
    }
    return readOfflineOverview(env);
  }

  async function fetchQueueData() {
    const res = await call('/api/overview', {});
    if (res.connected && res.ok) {
      return {
        nowMs: res.data?.nowMs || Date.now(),
        language: res.data?.settings?.language || 'auto',
        queueMode: res.data?.settings?.queueMode || 'parallel',
        quietHoursActive: Boolean(res.data?.quietHoursActive),
        wakeLockActive: Boolean(res.data?.wakeLockActive),
        wakeLockStatus: res.data?.wakeLockStatus || null,
        quotaGroups: Array.isArray(res.data?.quotaGroups) ? res.data.quotaGroups : [],
        quotaFetchedAtMs: res.data?.quotaFetchedAtMs || 0,
        armedTasks: res.data?.armedTasks || [],
        stats: res.data?.stats || { totalResumed: 0, totalSavedWaitMs: 0 },
      };
    }
    const offline = readOfflineOverview(env);
    return {
      offline: true,
      nowMs: offline.nowMs,
      language: offline.settings?.language || 'auto',
      queueMode: offline.settings?.queueMode || 'parallel',
      quotaGroups: offline.quotaGroups,
      quotaFetchedAtMs: offline.quotaFetchedAtMs,
      armedTasks: offline.armedTasks,
      stats: offline.stats,
    };
  }

  async function fetchConversationsData(params = {}) {
    const res = await call('/api/conversations', {
      ...(params.limit !== undefined ? { limit: params.limit } : {}),
      ...(params.projectId ? { projectId: params.projectId } : {}),
      ...(params.onlyQuotaLimited ? { onlyQuotaLimited: true } : {}),
    });
    if (res.connected && res.ok) {
      return res.data;
    }
    try {
      const dir = getStateDir(env);
      const state = readJsonSafe(join(dir, 'state.json')) || { tasks: {} };
      const snapshot = readJsonSafe(join(dir, 'quota_snapshot.json'));
      const reader = createConversationReader({
        stateDir: dir,
        conversationDirs: resolveConversationDirectories(env.ANTIGRAVITY_EXECUTABLE_DATA_DIR),
        env,
      });
      const discovery = createConversationDiscovery({
        listConversations: async () => ({ ok: false, source: 'unavailable', conversations: [], nextPageToken: '' }),
        conversationReader: reader,
        quotaTracker: { getCached: () => ({ groups: Array.isArray(snapshot?.groups) ? snapshot.groups : [] }) },
        getState: () => state,
        arm: async () => {
          throw new Error('Sidecar offline');
        },
      });
      const localRes = await discovery.discoverConversations({
        limit: params.limit,
        projectId: params.projectId,
        onlyQuotaLimited: Boolean(params.onlyQuotaLimited),
      });
      return {
        ...localRes,
        offline: true,
      };
    } catch {
      return {
        ok: true,
        offline: true,
        source: 'offline',
        conversations: [],
        totalCount: 0,
        quotaLimitedCount: 0,
        quotaLimitedUnarmedCount: 0,
        nextPageToken: '',
      };
    }
  }

  async function fetchHistoryData(params = {}) {
    const res = await call('/api/history', {
      ...(params.limit !== undefined ? { limit: params.limit } : {}),
      ...(params.conversationId ? { conversationId: params.conversationId } : {}),
      ...(params.status ? { status: params.status } : {}),
    });
    if (res.connected && res.ok) {
      return res.data;
    }
    const offline = readOfflineOverview(env);
    return filterHistoryPayload(offline.history, offline.stats, params, { offline: true });
  }

  async function invokeTool(name, args = {}) {
    /** @type {Record<string, any>} */
    const params = args && typeof args === 'object' && !Array.isArray(args) ? args : {};

    if (name === 'get_quota_status') {
      return okToolResult(await fetchStatusData(params));
    }

    if (name === 'list_queue') {
      return okToolResult(await fetchQueueData());
    }

    if (name === 'open_dashboard') {
      const [statusData, conversationsData] = await Promise.all([
        fetchStatusData(params),
        fetchConversationsData({ limit: 20 }),
      ]);
      return okToolResult({
        ...statusData,
        conversationsData,
      });
    }

    if (name === 'list_conversations') {
      return okToolResult(await fetchConversationsData(params));
    }

    if (name === 'arm_all_limited') {
      const res = await call('/api/arm-all-limited', params);
      if (!res.connected) return errToolResult('Auto-Resume sidecar is not running.');
      if (!res.ok) return errToolResult(res.error || 'Failed to arm quota-limited conversations', res.data);
      return okToolResult(res.data);
    }

    if (name === 'get_history') {
      return okToolResult(await fetchHistoryData(params));
    }

    if (name === 'get_settings') {
      const res = await call('/api/settings', {});
      if (res.connected && res.ok) {
        return okToolResult(maskSettingsSecrets(res.data));
      }
      return okToolResult({ offline: true, ...maskSettingsSecrets(createSettingsStore({ env }).read()) });
    }

    if (name === 'update_settings') {
      if (Object.keys(params).length === 0) {
        return errToolResult('No settings fields provided to update.');
      }
      const res = await call('/api/settings', params);
      if (res.connected) {
        if (!res.ok) return errToolResult(res.error || 'Failed to update settings', res.data);
        return okToolResult(maskSettingsSecrets(res.data));
      }
      const updated = createSettingsStore({ env }).update(params);
      return okToolResult({ offline: true, ...maskSettingsSecrets(updated) });
    }

    if (name === 'arm_conversation') {
      const conversationId = String(params.conversationId || '').trim();
      if (!conversationId) return errToolResult('Missing required argument: conversationId');
      const res = await call('/api/arm', { ...params, conversationId });
      if (!res.connected) return errToolResult('Auto-Resume sidecar is not running.');
      if (!res.ok) return errToolResult(res.error || 'Failed to arm conversation', res.data);
      return okToolResult(res.data);
    }

    if (name === 'disarm_conversation') {
      const conversationId = String(params.conversationId || '').trim();
      if (!conversationId) return errToolResult('Missing required argument: conversationId');
      const res = await call('/api/disarm', {
        conversationId,
        ...(typeof params.reason === 'string' ? { reason: params.reason } : {}),
      });
      if (!res.connected) return errToolResult('Auto-Resume sidecar is not running.');
      if (!res.ok) return errToolResult(res.error || 'Failed to disarm conversation', res.data);
      return okToolResult(res.data);
    }

    if (name === 'update_task') {
      const conversationId = String(params.conversationId || '').trim();
      if (!conversationId) return errToolResult('Missing required argument: conversationId');
      if (params.paused === false) {
        const unpauseRes = await call('/api/unpause-task', { conversationId });
        if (!unpauseRes.connected) return errToolResult('Auto-Resume sidecar is not running.');
        if (!unpauseRes.ok || !unpauseRes.data?.ok) return errToolResult(unpauseRes.error || 'Task not found', unpauseRes.data);
        const rest = { ...params };
        delete rest.paused;
        delete rest.conversationId;
        if (Object.keys(rest).length === 0) return okToolResult(unpauseRes.data);
        const res = await call('/api/update-task', { ...rest, conversationId });
        if (!res.connected) return errToolResult('Auto-Resume sidecar is not running.');
        if (!res.ok || !res.data?.ok) return errToolResult(res.error || 'Task not found', res.data);
        return okToolResult(res.data);
      }
      const res = await call('/api/update-task', { ...params, conversationId });
      if (!res.connected) return errToolResult('Auto-Resume sidecar is not running.');
      if (!res.ok || !res.data?.ok) return errToolResult(res.error || 'Task not found', res.data);
      return okToolResult(res.data);
    }

    if (name === 'bulk_queue_action') {
      const action = String(params.action || '').trim();
      const route =
        action === 'pause_all'
          ? '/api/pause-all'
          : action === 'unpause_all'
            ? '/api/unpause-all'
            : action === 'clear_queue'
              ? '/api/clear-queue'
              : action === 'clear_history'
                ? '/api/clear-history'
                : action === 'test_notification'
                  ? '/api/test-notification'
                  : '';
      if (!route) {
        return errToolResult('Invalid action (expected pause_all, unpause_all, clear_queue, clear_history, or test_notification)');
      }
      const res = await call(route, action === 'unpause_all' ? { includeGitGuard: Boolean(params.includeGitGuard) } : {});
      if (!res.connected) return errToolResult('Auto-Resume sidecar is not running.');
      if (!res.ok) return errToolResult(res.error || 'Bulk queue action failed', res.data);
      return okToolResult(res.data);
    }

    if (name === 'resume_now') {
      const conversationId = String(params.conversationId || '').trim();
      if (!conversationId) return errToolResult('Missing required argument: conversationId');
      const res = await call('/api/resume-now', { conversationId });
      if (!res.connected) return errToolResult('Auto-Resume sidecar is not running.');
      if (!res.ok || res.data?.ok === false) {
        return errToolResult(res.data?.error || res.error || 'Failed to resume conversation', res.data);
      }
      return okToolResult(res.data);
    }

    if (name === 'save_checkpoint') {
      const conversationId = String(params.conversationId || '').trim();
      if (!conversationId) return errToolResult('Missing required argument: conversationId');
      if (!isConversationId(conversationId)) return errToolResult('Invalid conversationId (UUID required)');
      const payload = {
        conversationId,
        done: params.done,
        nextStep: params.nextStep,
        files: params.files,
      };
      const res = await call('/api/save-checkpoint', payload);
      if (res.connected) {
        if (!res.ok || !res.data?.ok) {
          return errToolResult(res.error || res.data?.error || 'Failed to save checkpoint', res.data);
        }
        return okToolResult(res.data);
      }
      try {
        const checkpoint = saveHandoffCheckpoint(getStateDir(env), conversationId, payload);
        return okToolResult({ ok: true, offline: true, checkpoint });
      } catch (err) {
        return errToolResult(String(err?.message || err || 'Failed to save checkpoint'));
      }
    }

    return errToolResult(`Unknown tool: ${name}`);
  }

  async function readResource(uri) {
    if (uri === 'auto-resume://status') {
      const data = await fetchStatusData({});
      return {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
      };
    }
    if (uri === 'auto-resume://queue') {
      const data = await fetchQueueData();
      return {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
      };
    }
    if (uri === 'auto-resume://history') {
      const data = await fetchHistoryData({});
      return {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
      };
    }
    if (uri === MCP_APP_URI) {
      let html = '';
      const overridePath = String(env.QUOTA_AUTO_RESUME_MCP_APP_HTML || '').trim();
      if (overridePath && existsSync(overridePath)) {
        try {
          html = readFileSync(overridePath, 'utf8');
        } catch {}
      }
      if (!html) html = createMcpAppHtml();
      return {
        contents: [
          {
            uri: MCP_APP_URI,
            mimeType: MCP_APP_MIME_TYPE,
            text: html,
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      };
    }
    return null;
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
      return {
        jsonrpc: '2.0',
        id: msg?.id ?? null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }

    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id');
    const method = msg.method;

    // Notifications do not receive a JSON-RPC response.
    if (!hasId) {
      return null;
    }

    if (method === 'initialize') {
      const clientVersion = typeof msg.params?.protocolVersion === 'string' && msg.params.protocolVersion.trim()
        ? msg.params.protocolVersion.trim()
        : SUPPORTED_PROTOCOL_VERSION;
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: clientVersion,
          capabilities: { tools: {}, resources: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id: msg.id, result: {} };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: { tools: MCP_TOOLS },
      };
    }

    if (method === 'tools/call') {
      const toolName = String(msg.params?.name || '').trim();
      const toolArgs = msg.params?.arguments || {};
      const result = await invokeTool(toolName, toolArgs);
      return { jsonrpc: '2.0', id: msg.id, result };
    }

    if (method === 'resources/list') {
      return { jsonrpc: '2.0', id: msg.id, result: { resources: MCP_RESOURCES } };
    }

    if (method === 'resources/templates/list') {
      return { jsonrpc: '2.0', id: msg.id, result: { resourceTemplates: [] } };
    }

    if (method === 'resources/read') {
      const uri = String(msg.params?.uri || '').trim();
      if (!uri) {
        return {
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32602, message: 'Missing required param: uri' },
        };
      }
      const res = await readResource(uri);
      if (!res) {
        return {
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32002, message: `Resource not found: ${uri}` },
        };
      }
      return { jsonrpc: '2.0', id: msg.id, result: res };
    }

    if (method === 'prompts/list') {
      return { jsonrpc: '2.0', id: msg.id, result: { prompts: [] } };
    }

    return {
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: `Method not found: ${String(method || '')}` },
    };
  }

  return { handleMessage, invokeTool, readResource };
}

export function startStdioMcpServer({
  input = process.stdin,
  output = process.stdout,
  env = process.env,
  fetchImpl = loopbackFetch,
} = {}) {
  const handler = createMcpHandler({ env, fetchImpl });
  let buffer = Buffer.alloc(0);
  let framing = 'newline'; // 'newline' | 'content-length'
  let chain = Promise.resolve();

  function writeResponse(resp) {
    if (!resp) return;
    const json = JSON.stringify(resp);
    if (framing === 'content-length') {
      const byteLen = Buffer.byteLength(json, 'utf8');
      output.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      output.write(json + '\n');
    }
  }

  function enqueueRaw(rawText) {
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(rawText);
      } catch {
        writeResponse({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        });
        return;
      }
      try {
        const resp = await handler.handleMessage(msg);
        if (resp) writeResponse(resp);
      } catch (err) {
        if (msg && Object.prototype.hasOwnProperty.call(msg, 'id')) {
          writeResponse({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32603, message: String(err?.message || err || 'Internal error') },
          });
        }
      }
    });
  }

  function drainBuffer() {
    while (buffer.length > 0) {
      // Skip leading CR/LF whitespace when looking for next message.
      let trimStart = 0;
      while (trimStart < buffer.length && (buffer[trimStart] === 0x0a || buffer[trimStart] === 0x0d)) {
        trimStart++;
      }
      if (trimStart > 0) buffer = buffer.subarray(trimStart);
      if (buffer.length === 0) break;

      const headSample = buffer.subarray(0, Math.min(buffer.length, 32)).toString('ascii');
      if (/^Content-Length:/i.test(headSample)) {
        const crlfEnd = buffer.indexOf('\r\n\r\n');
        const lfEnd = buffer.indexOf('\n\n');
        let headerEnd = -1;
        let sepLen = 4;
        if (crlfEnd >= 0 && (lfEnd < 0 || crlfEnd <= lfEnd)) {
          headerEnd = crlfEnd;
          sepLen = 4;
        } else if (lfEnd >= 0) {
          headerEnd = lfEnd;
          sepLen = 2;
        }
        if (headerEnd < 0) break;
        const headerText = buffer.subarray(0, headerEnd).toString('ascii');
        const m = /Content-Length:\s*(\d+)/i.exec(headerText);
        if (!m) {
          buffer = buffer.subarray(headerEnd + sepLen);
          continue;
        }
        const contentLen = Number(m[1]);
        const bodyStart = headerEnd + sepLen;
        if (buffer.length < bodyStart + contentLen) break;
        framing = 'content-length';
        const bodyText = buffer.subarray(bodyStart, bodyStart + contentLen).toString('utf8');
        buffer = buffer.subarray(bodyStart + contentLen);
        enqueueRaw(bodyText);
      } else {
        const nlIdx = buffer.indexOf(0x0a);
        if (nlIdx < 0) break;
        const line = buffer.subarray(0, nlIdx).toString('utf8').trim();
        buffer = buffer.subarray(nlIdx + 1);
        if (line) enqueueRaw(line);
      }
    }
  }

  input.on('data', chunk => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    buffer = Buffer.concat([buffer, buf]);
    drainBuffer();
  });

  input.on('end', () => {
    const trailing = buffer.toString('utf8').trim();
    buffer = Buffer.alloc(0);
    if (trailing && !/^Content-Length:/i.test(trailing)) {
      enqueueRaw(trailing);
    }
  });

  return { handler };
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  process.stdout.on('error', err => {
    if (err?.code !== 'EPIPE') process.exit(1);
  });
  startStdioMcpServer();
}
