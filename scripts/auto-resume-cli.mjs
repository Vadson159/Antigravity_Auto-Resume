#!/usr/bin/env node
// CLI client for controlling the running Auto-Resume sidecar (used by /auto-resume skill and terminals).
// Talks to the sidecar's authenticated loopback control server via <stateDir>/control.json,
// with safe read/settings offline fallback if the sidecar is not currently running.

import { readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loopbackFetch } from '../sidecars/quota_auto_resume/loopback_fetch.mjs';
import { isConversationId } from '../sidecars/quota_auto_resume/host_bridge.mjs';
import { createSettingsStore, getStateDir, maskSettingsSecrets } from '../sidecars/quota_auto_resume/settings.mjs';
import { saveHandoffCheckpoint } from '../sidecars/quota_auto_resume/state_store.mjs';
import { formatCountdown, formatDurationShort } from '../sidecars/quota_auto_resume/widget_shared.mjs';

const BOOLEAN_FLAGS = new Set(['json', 'help', 'limited']);
const MULTI_FLAGS = new Set(['workspace', 'file']);

export function parseArgv(argv = []) {
  const positionals = [];
  const flags = {};
  const setFlag = (key, value) => {
    if (MULTI_FLAGS.has(key)) {
      if (!Array.isArray(flags[key])) flags[key] = [];
      if (typeof value === 'string' && value.trim()) flags[key].push(value);
      return;
    }
    flags[key] = value;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i]);
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 2) {
        const key = arg.slice(2, eq);
        const val = arg.slice(eq + 1);
        setFlag(key, BOOLEAN_FLAGS.has(key) ? val !== 'false' : val);
      } else {
        const key = arg.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true;
        } else {
          const next = argv[i + 1];
          if (next !== undefined && !String(next).startsWith('--')) {
            setFlag(key, next);
            i++;
          } else {
            flags[key] = true;
          }
        }
      }
    } else {
      positionals.push(arg);
    }
  }
  return { command: positionals[0] || 'status', args: positionals.slice(1), flags };
}

export function parseSettingValue(raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw === 'null') return null;
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  if ((raw.startsWith('{') && raw.endsWith('}')) || (raw.startsWith('[') && raw.endsWith(']'))) {
    try {
      return JSON.parse(raw);
    } catch {}
  }
  return raw;
}

export function readControlEndpoint(env = process.env) {
  const filePath = join(getStateDir(env), 'control.json');
  try {
    const data = JSON.parse(readFileSync(filePath, 'utf8'));
    if (Number.isInteger(data?.port) && data.port > 0 && typeof data?.token === 'string' && data.token) {
      return data;
    }
  } catch {}
  return null;
}

export async function callSidecarControl(route, payload = {}, { env = process.env, fetchImpl = loopbackFetch } = {}) {
  const endpoint = readControlEndpoint(env);
  if (!endpoint) return { connected: false, error: 'sidecar_not_running' };
  try {
    const res = await fetchImpl(`http://127.0.0.1:${endpoint.port}${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${endpoint.token}`,
      },
      body: JSON.stringify(payload || {}),
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { connected: true, ok: false, status: res.status, error: body?.error || `HTTP ${res.status}`, data: body };
    }
    return { connected: true, ok: true, status: res.status, data: body };
  } catch (err) {
    return { connected: false, error: String(err?.message || err || 'connection_failed') };
  }
}

function readOfflineState(env = process.env) {
  const dir = getStateDir(env);
  let state = { tasks: {}, history: [], stats: { totalResumed: 0, totalSavedWaitMs: 0 } };
  try {
    state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8').replace(/^\uFEFF/, ''));
  } catch {}
  const settings = createSettingsStore({ env }).read();
  return { state, settings };
}

function formatHumanStatus(overview) {
  const lines = [];
  const nowMs = overview.nowMs || Date.now();
  lines.push('=== Auto-Resume Status ===');
  if (overview.quietHoursActive) lines.push(`Quiet Hours: ACTIVE (until ${overview.settings?.quietHoursEnd || '?'})`);
  if (overview.wakeLockActive) lines.push('Wake Lock: ACTIVE');

  const groups = overview.quotaGroups || [];
  if (groups.length) {
    lines.push('\nQuota Timers:');
    for (const g of groups) {
      const bParts = (g.buckets || []).map(b => {
        const cd = b.resetAtMs ? formatCountdown(b.resetAtMs, nowMs, 'en') : '—';
        const burn = b.burnRate?.etaMinutes && b.burnRate.willExhaustBeforeReset ? ` (~${b.burnRate.etaMinutes}m left)` : '';
        return `${b.window}: ${b.remainingPct}% (${cd})${burn}`;
      });
      lines.push(`  - ${g.shortName || g.displayName}: ${bParts.join(' | ')}`);
    }
  } else {
    lines.push('\nQuota Timers: (unavailable / offline)');
  }

  const tasks = overview.armedTasks || [];
  lines.push(`\nArmed Queue (${tasks.length}, mode: ${overview.settings?.queueMode || 'parallel'}):`);
  if (!tasks.length) {
    lines.push('  (empty)');
  } else {
    tasks.forEach((t, i) => {
      const loopTag = t.loopMode === 'until_done' ? ` [∞ ${t.cyclesCompleted || 0}/${t.maxCycles || 3}]` : ' [1×]';
      const cd = t.targetResetAtMs ? ` reset in ${formatCountdown(t.targetResetAtMs, nowMs, 'en')}` : '';
      lines.push(`  ${i + 1}. ${t.title || t.conversationId} (${t.status}${cd})${loopTag} — prompt: "${t.resumePrompt}"`);
    });
  }

  if (overview.stats?.totalResumed) {
    lines.push(`\nStats: ${overview.stats.totalResumed} resumed, ${formatDurationShort(overview.stats.totalSavedWaitMs, 'en')} automated wait.`);
  }
  return lines.join('\n');
}

export async function runCli(argv = [], { env = process.env, fetchImpl = loopbackFetch } = {}) {
  const { command, args, flags } = parseArgv(argv);
  const asJson = Boolean(flags.json);
  const call = (route, payload) => callSidecarControl(route, payload, { env, fetchImpl });

  if (command === 'help' || flags.help) {
    const usage = [
      'Usage: auto-resume-cli.mjs <command> [args] [options]',
      '',
      'Commands:',
      '  status [--conversation <id>] [--json]                 Show timers, burn rates, queue & status',
      '  list [--json]                                         List armed conversations in priority order',
      '  conversations [--limited] [--limit N] [--json]        Discover recent & quota-limited conversations',
      '  arm-all-limited [--prompt "..."] [--loop ...]         Queue all discovered quota-limited conversations',
      '  arm <conversationId> [--prompt "..."] [--group "..."] Arm conversation for auto-resume',
      '      [--loop once|until_done] [--max-cycles N] [--at HH:MM | --in <min>] [--model "..."] [--workspace <path>]',
      '  disarm <conversationId>                               Cancel auto-resume for conversation',
      '  update <conversationId> [--prompt "..."] [--group "..."] [--loop ...] [--max-cycles N] [--priority N] [--at HH:MM | --in <min>]',
      '  snooze <conversationId> <minutes>                     Delay a queued task by N minutes',
      '  reorder <conversationId> <up|down|N>                  Change queue priority order',
      '  pause-all | unpause-all | clear-queue                 Bulk actions across the armed queue',
      '  unpause <conversationId>                              Accept git changes or resume a paused task',
      '  resume-now <conversationId>                           Trigger resume immediately',
      '  checkpoint <conversationId> --done "..." --next "..." Save Graceful Checkpoint for {handoff}',
      '      [--files "a.mjs,b.mjs"] [--file <path>]',
      '  refresh                                               Force-refresh quota timers',
      '  clear-history                                         Clear recent activity log',
      '  test-notify                                           Send a test desktop + webhook alert',
      '  settings [get | set <key> <value>]                    Read or update plugin settings',
    ].join('\n');
    return { exitCode: 0, output: asJson ? JSON.stringify({ usage }) : usage };
  }

  if (command === 'status' || command === 'list') {
    const convId = typeof flags.conversation === 'string' ? flags.conversation : (args[0] || '');
    const res = await call('/api/overview', convId ? { conversationId: convId } : {});
    if (res.connected && res.ok) {
      const safeOverview = res.data?.settings
        ? { ...res.data, settings: maskSettingsSecrets(res.data.settings) }
        : res.data;
      const data = command === 'list' ? { armedTasks: safeOverview.armedTasks || [] } : safeOverview;
      return {
        exitCode: 0,
        output: asJson ? JSON.stringify(data, null, 2) : formatHumanStatus(safeOverview),
        data,
      };
    }
    // Offline fallback
    const offline = readOfflineState(env);
    const armedTasks = Object.values(offline.state.tasks || {}).sort((a, b) => {
      const pa = Number.isFinite(a?.priority) ? a.priority : Number.MAX_SAFE_INTEGER;
      const pb = Number.isFinite(b?.priority) ? b.priority : Number.MAX_SAFE_INTEGER;
      if (pa !== pb) return pa - pb;
      return (a?.targetResetAtMs || Infinity) - (b?.targetResetAtMs || Infinity);
    });
    const overview = {
      offline: true,
      nowMs: Date.now(),
      settings: maskSettingsSecrets(offline.settings),
      quotaGroups: [],
      armedTasks,
      history: offline.state.history || [],
      stats: offline.state.stats || { totalResumed: 0, totalSavedWaitMs: 0 },
    };
    const data = command === 'list' ? { offline: true, armedTasks } : overview;
    return {
      exitCode: 0,
      output: asJson ? JSON.stringify(data, null, 2) : formatHumanStatus(overview),
      data,
    };
  }

  if (command === 'conversations') {
    const payload = {
      ...(flags.limit !== undefined ? { limit: Number(flags.limit) } : {}),
      ...(typeof flags.project === 'string' ? { projectId: flags.project } : {}),
      ...(flags.limited ? { onlyQuotaLimited: true } : {}),
    };
    const res = await call('/api/conversations', payload);
    if (!res.connected) {
      return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Auto-Resume sidecar is not running.' }) };
    }
    const items = Array.isArray(res.data?.conversations) ? res.data.conversations : [];
    const lines = [
      `Recent conversations (${items.length}, quota-limited: ${res.data?.quotaLimitedCount || 0}):`,
      ...items.map((c, i) => {
        const tag = c.hasQuotaError ? ' [QUOTA LIMIT]' : '';
        const armedTag = c.isArmed ? ' [QUEUED]' : '';
        return `  ${i + 1}. ${c.title || c.conversationId}${tag}${armedTag} (${c.conversationId})`;
      }),
    ];
    return {
      exitCode: res.ok ? 0 : 1,
      output: asJson ? JSON.stringify(res.data, null, 2) : lines.join('\n'),
      data: res.data,
    };
  }

  if (command === 'arm-all-limited') {
    const payload = {
      ...(typeof flags.project === 'string' ? { projectId: flags.project } : {}),
      ...(typeof flags.prompt === 'string' ? { resumePrompt: flags.prompt } : {}),
      ...(typeof flags.loop === 'string' ? { loopMode: flags.loop } : {}),
      ...(flags['max-cycles'] !== undefined ? { maxCycles: Number(flags['max-cycles']) } : {}),
    };
    const res = await call('/api/arm-all-limited', payload);
    if (!res.connected) {
      return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Auto-Resume sidecar is not running.' }) };
    }
    return {
      exitCode: res.ok ? 0 : 1,
      output: asJson
        ? JSON.stringify(res.data, null, 2)
        : `Armed ${res.data?.armedCount || 0} quota-limited conversation(s) (skipped ${res.data?.skippedCount || 0}).`,
      data: res.data,
    };
  }

  if (command === 'arm') {
    const conversationId = args[0] || flags.conversation || '';
    if (!conversationId) {
      return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Missing conversationId' }) };
    }
    const workspaces = Array.isArray(flags.workspace)
      ? flags.workspace.filter(Boolean)
      : (typeof flags.workspace === 'string' && flags.workspace ? [flags.workspace] : []);
    const payload = {
      conversationId,
      ...(typeof flags.title === 'string' ? { title: flags.title } : {}),
      ...(typeof flags.prompt === 'string' ? { resumePrompt: flags.prompt } : {}),
      ...(typeof flags.group === 'string' ? { quotaGroup: flags.group } : {}),
      ...(typeof flags.model === 'string' ? { modelName: flags.model } : {}),
      ...(typeof flags.project === 'string' ? { projectId: flags.project } : {}),
      ...(typeof flags.loop === 'string' ? { loopMode: flags.loop } : {}),
      ...(flags['max-cycles'] !== undefined ? { maxCycles: Number(flags['max-cycles']) } : {}),
      ...(flags.priority !== undefined ? { priority: Number(flags.priority) } : {}),
      ...(typeof flags.at === 'string' ? { scheduleTime: flags.at } : {}),
      ...(flags.in !== undefined ? { delayMinutes: Number(flags.in) } : {}),
      ...(typeof flags['last-task'] === 'string' ? { lastUserInput: flags['last-task'] } : {}),
      ...(workspaces.length ? { workspacePaths: workspaces } : {}),
    };
    const res = await call('/api/arm', payload);
    if (!res.connected) {
      return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Auto-Resume sidecar is not running.' }) };
    }
    return {
      exitCode: res.ok ? 0 : 1,
      output: asJson
        ? JSON.stringify(res.data, null, 2)
        : res.ok
          ? `Armed ${conversationId} (${res.data.task?.status || 'armed'}, loop=${res.data.task?.loopMode || 'once'})`
          : `Error: ${res.error}`,
      data: res.data,
    };
  }

  if (command === 'disarm') {
    const conversationId = args[0] || flags.conversation || '';
    if (!conversationId) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Missing conversationId' }) };
    const res = await call('/api/disarm', { conversationId });
    if (!res.connected) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Auto-Resume sidecar is not running.' }) };
    return {
      exitCode: res.ok ? 0 : 1,
      output: asJson ? JSON.stringify(res.data, null, 2) : res.data?.ok ? `Disarmed ${conversationId}` : `Not armed: ${conversationId}`,
      data: res.data,
    };
  }

  if (command === 'update') {
    const conversationId = args[0] || flags.conversation || '';
    if (!conversationId) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Missing conversationId' }) };
    const payload = {
      conversationId,
      ...(typeof flags.prompt === 'string' ? { resumePrompt: flags.prompt } : {}),
      ...(typeof flags.group === 'string' ? { quotaGroup: flags.group } : {}),
      ...(typeof flags.loop === 'string' ? { loopMode: flags.loop } : {}),
      ...(flags['max-cycles'] !== undefined ? { maxCycles: Number(flags['max-cycles']) } : {}),
      ...(flags.priority !== undefined ? { priority: Number(flags.priority) } : {}),
      ...(typeof flags.at === 'string' ? { scheduleTime: flags.at } : {}),
      ...(flags.in !== undefined ? { delayMinutes: Number(flags.in) } : {}),
    };
    const res = await call('/api/update-task', payload);
    if (!res.connected) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Auto-Resume sidecar is not running.' }) };
    return {
      exitCode: res.ok && res.data?.ok ? 0 : 1,
      output: asJson ? JSON.stringify(res.data, null, 2) : res.data?.ok ? `Updated ${conversationId}` : `Task not found: ${conversationId}`,
      data: res.data,
    };
  }

  if (command === 'snooze') {
    const conversationId = args[0] || flags.conversation || '';
    const minutes = Number(args[1] ?? flags.minutes ?? 15);
    if (!conversationId) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Usage: snooze <conversationId> <minutes>' }) };
    const res = await call('/api/snooze-task', { conversationId, minutes });
    if (!res.connected) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Auto-Resume sidecar is not running.' }) };
    return {
      exitCode: res.ok && res.data?.ok ? 0 : 1,
      output: asJson ? JSON.stringify(res.data, null, 2) : res.data?.ok ? `Snoozed ${conversationId} (+${minutes}m)` : `Task not found: ${conversationId}`,
      data: res.data,
    };
  }

  if (command === 'pause-all' || command === 'unpause-all' || command === 'clear-queue') {
    const route = command === 'pause-all' ? '/api/pause-all' : command === 'unpause-all' ? '/api/unpause-all' : '/api/clear-queue';
    const res = await call(route, {});
    if (!res.connected) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Auto-Resume sidecar is not running.' }) };
    return {
      exitCode: res.ok ? 0 : 1,
      output: asJson ? JSON.stringify(res.data, null, 2) : JSON.stringify(res.data),
      data: res.data,
    };
  }

  if (command === 'reorder') {
    const conversationId = args[0] || '';
    const dir = args[1] || flags.direction || flags.priority;
    if (!conversationId || dir === undefined) {
      return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Usage: reorder <conversationId> <up|down|index>' }) };
    }
    const payload = dir === 'up' || dir === 'down'
      ? { conversationId, direction: dir }
      : { conversationId, priority: Number(dir) };
    const res = await call('/api/reorder-task', payload);
    if (!res.connected) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Auto-Resume sidecar is not running.' }) };
    return {
      exitCode: res.ok && res.data?.ok ? 0 : 1,
      output: asJson ? JSON.stringify(res.data, null, 2) : res.data?.ok ? `Reordered ${conversationId}` : `Error: ${res.error || 'not found'}`,
      data: res.data,
    };
  }

  if (command === 'unpause') {
    const conversationId = args[0] || flags.conversation || '';
    if (!conversationId) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Missing conversationId' }) };
    const res = await call('/api/unpause-task', { conversationId });
    if (!res.connected) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Auto-Resume sidecar is not running.' }) };
    return {
      exitCode: res.ok && res.data?.ok ? 0 : 1,
      output: asJson ? JSON.stringify(res.data, null, 2) : res.data?.ok ? `Unpaused ${conversationId}` : `Task not found: ${conversationId}`,
      data: res.data,
    };
  }

  if (command === 'resume-now') {
    const conversationId = args[0] || flags.conversation || '';
    if (!conversationId) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Missing conversationId' }) };
    const res = await call('/api/resume-now', { conversationId });
    if (!res.connected) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Auto-Resume sidecar is not running.' }) };
    return {
      exitCode: res.ok && res.data?.ok ? 0 : 1,
      output: asJson ? JSON.stringify(res.data, null, 2) : JSON.stringify(res.data),
      data: res.data,
    };
  }

  if (command === 'checkpoint') {
    const conversationId = args[0] || flags.conversation || '';
    if (!conversationId || !isConversationId(conversationId)) {
      return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Missing or invalid conversationId' }) };
    }
    const files = [
      ...(Array.isArray(flags.file) ? flags.file : []),
      ...(typeof flags.files === 'string' ? flags.files.split(',').map(s => s.trim()).filter(Boolean) : []),
    ];
    const payload = {
      conversationId,
      done: typeof flags.done === 'string' ? flags.done : '',
      nextStep: typeof flags.next === 'string' ? flags.next : (typeof flags['next-step'] === 'string' ? flags['next-step'] : ''),
      files,
    };
    const res = await call('/api/save-checkpoint', payload);
    if (res.connected) {
      return {
        exitCode: res.ok && res.data?.ok ? 0 : 1,
        output: asJson ? JSON.stringify(res.data, null, 2) : res.ok ? `Saved checkpoint for ${conversationId}` : `Error: ${res.error}`,
        data: res.data,
      };
    }
    try {
      const checkpoint = saveHandoffCheckpoint(getStateDir(env), conversationId, payload);
      const data = { ok: true, offline: true, checkpoint };
      return {
        exitCode: 0,
        output: asJson ? JSON.stringify(data, null, 2) : `Saved checkpoint (offline) for ${conversationId}`,
        data,
      };
    } catch (err) {
      return { exitCode: 1, output: JSON.stringify({ ok: false, error: String(err?.message || err) }) };
    }
  }

  if (command === 'refresh') {
    const res = await call('/api/refresh-quota', {});
    if (!res.connected) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Auto-Resume sidecar is not running.' }) };
    return {
      exitCode: res.ok ? 0 : 1,
      output: asJson ? JSON.stringify(res.data, null, 2) : `Refreshed ${res.data?.quotaGroups?.length || 0} quota groups.`,
      data: res.data,
    };
  }

  if (command === 'clear-history') {
    const res = await call('/api/clear-history', {});
    if (!res.connected) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Auto-Resume sidecar is not running.' }) };
    return {
      exitCode: res.ok ? 0 : 1,
      output: asJson ? JSON.stringify(res.data, null, 2) : 'History cleared.',
      data: res.data,
    };
  }

  if (command === 'test-notify') {
    const res = await call('/api/test-notification', {});
    if (!res.connected) return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Auto-Resume sidecar is not running.' }) };
    return {
      exitCode: res.ok && res.data?.ok ? 0 : 1,
      output: asJson ? JSON.stringify(res.data, null, 2) : JSON.stringify(res.data),
      data: res.data,
    };
  }

  if (command === 'settings') {
    const sub = args[0] || 'get';
    if (sub === 'set') {
      if (args[1] === undefined || args[2] === undefined) {
        return { exitCode: 1, output: JSON.stringify({ ok: false, error: 'Usage: settings set <key> <value>' }) };
      }
      const key = args[1];
      const val = parseSettingValue(args[2]);
      const patch = { [key]: val };
      const res = await call('/api/settings', patch);
      if (res.connected && res.ok) {
        const masked = maskSettingsSecrets(res.data);
        return { exitCode: 0, output: JSON.stringify(masked, null, 2), data: masked };
      }
      const updated = maskSettingsSecrets(createSettingsStore({ env }).update(patch));
      return { exitCode: 0, output: JSON.stringify(updated, null, 2), data: updated };
    }
    const res = await call('/api/settings', {});
    if (res.connected && res.ok) {
      const masked = maskSettingsSecrets(res.data);
      return { exitCode: 0, output: JSON.stringify(masked, null, 2), data: masked };
    }
    const current = maskSettingsSecrets(createSettingsStore({ env }).read());
    return { exitCode: 0, output: JSON.stringify(current, null, 2), data: current };
  }

  return { exitCode: 1, output: `Unknown command: ${command}. Run with --help for usage.` };
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  runCli(process.argv.slice(2))
    .then(res => {
      if (res.output) process.stdout.write(res.output + '\n');
      process.exit(res.exitCode || 0);
    })
    .catch(err => {
      process.stderr.write(String(err?.message || err) + '\n');
      process.exit(1);
    });
}
