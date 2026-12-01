#!/usr/bin/env node
// Zero-dependency stdio MCP server for Quota Auto-Resume.
// Wraps the sidecar's authenticated loopback control server (control.json) so agents can
// inspect quota timers, read MCP resources, save Graceful Checkpoints, and manage the
// auto-resume queue & settings without terminal commands.

import { readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { callSidecarControl } from './auto-resume-cli.mjs';
import { isConversationId } from '../sidecars/quota_auto_resume/host_bridge.mjs';
import { loopbackFetch } from '../sidecars/quota_auto_resume/loopback_fetch.mjs';
import { createSettingsStore, getStateDir } from '../sidecars/quota_auto_resume/settings.mjs';
import { MAX_HISTORY, saveHandoffCheckpoint } from '../sidecars/quota_auto_resume/state_store.mjs';
import { PLUGIN_VERSION } from '../sidecars/quota_auto_resume/version.mjs';

export const SERVER_INFO = Object.freeze({
  name: 'quota-auto-resume',
  version: PLUGIN_VERSION,
});

const SUPPORTED_PROTOCOL_VERSION = '2024-11-05';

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
]);

export const MCP_TOOLS = Object.freeze([
  {
    name: 'get_quota_status',
    description:
      'Get current 5-hour and weekly quota percentages, reset countdown timers, burn-rate predictions, sparkline analytics, quiet hours, wake lock status, and optionally a specific conversation state.',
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
    description: 'List all conversations currently armed or scheduled in the Auto-Resume queue in priority order.',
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
    description: 'Read current Quota Auto-Resume plugin settings (queue mode, quiet hours, webhook config, checkpoint thresholds, presets, etc.).',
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
    description: 'Update one or more Quota Auto-Resume settings (validated & persisted immediately).',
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
        showBothTimersInline: { type: 'boolean' },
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

function readOfflineOverview(env = process.env) {
  const dir = getStateDir(env);
  const state = readJsonSafe(join(dir, 'state.json')) || { tasks: {}, history: [], stats: { totalResumed: 0, totalSavedWaitMs: 0 } };
  const snapshot = readJsonSafe(join(dir, 'quota_snapshot.json'));
  const settings = createSettingsStore({ env }).read();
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
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    isError: false,
  };
}

function errToolResult(message, extra = null) {
  const payload = extra ? { ok: false, error: message, ...extra } : { ok: false, error: message };
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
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
      return res.data;
    }
    return readOfflineOverview(env);
  }

  async function fetchQueueData() {
    const res = await call('/api/overview', {});
    if (res.connected && res.ok) {
      return {
        queueMode: res.data?.settings?.queueMode || 'parallel',
        quietHoursActive: Boolean(res.data?.quietHoursActive),
        wakeLockActive: Boolean(res.data?.wakeLockActive),
        wakeLockStatus: res.data?.wakeLockStatus || null,
        armedTasks: res.data?.armedTasks || [],
        stats: res.data?.stats || { totalResumed: 0, totalSavedWaitMs: 0 },
      };
    }
    const offline = readOfflineOverview(env);
    return {
      offline: true,
      queueMode: offline.settings?.queueMode || 'parallel',
      armedTasks: offline.armedTasks,
      stats: offline.stats,
    };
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

    if (name === 'get_history') {
      return okToolResult(await fetchHistoryData(params));
    }

    if (name === 'get_settings') {
      const res = await call('/api/settings', {});
      if (res.connected && res.ok) {
        return okToolResult(res.data);
      }
      return okToolResult({ offline: true, ...createSettingsStore({ env }).read() });
    }

    if (name === 'update_settings') {
      if (Object.keys(params).length === 0) {
        return errToolResult('No settings fields provided to update.');
      }
      const res = await call('/api/settings', params);
      if (res.connected) {
        if (!res.ok) return errToolResult(res.error || 'Failed to update settings', res.data);
        return okToolResult(res.data);
      }
      const updated = createSettingsStore({ env }).update(params);
      return okToolResult({ offline: true, ...updated });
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
