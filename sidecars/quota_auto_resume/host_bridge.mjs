import { execFile } from 'node:child_process';
import { loopbackFetch } from './loopback_fetch.mjs';

export const isConversationId = value => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value);

/**
 * @param {string[]} args
 * @param {{ projectId?: string, timeout?: number, env?: Record<string, any>, execFileImpl?: Function }} [options]
 */
export function runAgentApi(args, { projectId = undefined, timeout = 15_000, env = process.env, execFileImpl = execFile } = {}) {
  const childEnv = { ...env };
  if (projectId) childEnv.ANTIGRAVITY_PROJECT_ID = projectId;
  const exe = env.ANTIGRAVITY_AGENTAPI_EXE;
  const file = exe || 'agentapi';
  const execArgs = exe ? ['agentapi', ...args] : args;
  return new Promise((resolve, reject) => {
    execFileImpl(
      file,
      execArgs,
      { encoding: 'utf8', env: childEnv, windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || err.message || 'agentapi failed').trim();
          reject(new Error(detail));
          return;
        }
        const out = String(stdout ?? '').trim();
        if (!out) return resolve({});
        try {
          resolve(JSON.parse(out));
        } catch {
          resolve({ raw: out });
        }
      },
    );
  });
}

export async function callConversationService(method, payload, { env = process.env, fetchImpl = loopbackFetch } = {}) {
  const addr = env.ANTIGRAVITY_LS_ADDRESS?.trim();
  const csrf = env.ANTIGRAVITY_CSRF_TOKEN?.trim();
  if (!addr || !csrf) return null;
  try {
    const res = await fetchImpl(`http://${addr}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: JSON.stringify(payload || {}),
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

export async function listConversations({
  pageSize = 30,
  pageToken = '',
  projectId = '',
  includeArchived = false,
  parentConversationId = undefined,
  env = process.env,
  fetchImpl = loopbackFetch,
} = {}) {
  const clampedSize = Math.max(1, Math.min(100, Math.round(Number(pageSize) || 30)));
  /** @type {Record<string, any>} */
  const body = {
    pageSize: clampedSize,
    includeArchived: Boolean(includeArchived),
  };
  if (typeof pageToken === 'string' && pageToken.trim()) body.pageToken = pageToken.trim();
  if (typeof projectId === 'string' && projectId.trim()) body.projectId = projectId.trim();
  if (typeof parentConversationId === 'string') body.parentConversationId = parentConversationId;

  const res = await callConversationService('ListConversations', body, { env, fetchImpl });
  if (!res || typeof res !== 'object' || !Array.isArray(res.conversations)) {
    return { ok: false, source: 'unavailable', conversations: [], nextPageToken: '' };
  }

  const conversations = [];
  for (const raw of res.conversations) {
    const c = raw?.conversation || raw;
    const conversationId = String(c?.id || c?.conversationId || '').trim();
    if (!isConversationId(conversationId)) continue;
    const updateTime = String(c?.state?.updateTime || c?.metadata?.createTime || '').trim();
    const parsedTime = updateTime ? Date.parse(updateTime) : NaN;
    conversations.push({
      conversationId,
      projectId: String(c?.metadata?.projectId || c?.projectId || '').trim(),
      title: String(c?.annotations?.title || c?.state?.summary || '').trim(),
      summary: String(c?.state?.summary || '').trim(),
      runState: String(c?.state?.runState || '').trim(),
      updateTime,
      updateTimeMs: Number.isFinite(parsedTime) ? parsedTime : 0,
      pinned: Boolean(c?.annotations?.pinned),
      starred: Boolean(c?.annotations?.starred),
      archived: Boolean(c?.annotations?.archived),
    });
  }

  return {
    ok: true,
    source: 'conversation_service',
    conversations,
    nextPageToken: typeof res.nextPageToken === 'string' ? res.nextPageToken : '',
  };
}

export async function getConversationInfo(conversationId, options = {}) {
  if (!isConversationId(conversationId)) return null;
  const conv = await callConversationService('GetConversation', { conversationId }, options);
  if (conv && typeof conv === 'object') {
    const c = conv.conversation || conv;
    return {
      conversationId,
      projectId: c?.metadata?.projectId || c?.projectId || '',
      title: c?.annotations?.title || c?.state?.summary || '',
      runState: c?.state?.runState || '',
      updateTime: c?.state?.updateTime || '',
    };
  }
  try {
    const meta = await runAgentApi(['get-conversation-metadata', conversationId], { ...options, timeout: 5000 });
    return {
      conversationId,
      projectId: meta?.metadata?.projectId || meta?.projectId || meta?.conversation?.metadata?.projectId || '',
      title: meta?.title || meta?.summary || meta?.metadata?.title || meta?.conversation?.annotations?.title || '',
      runState: meta?.state?.runState || '',
      updateTime: meta?.state?.updateTime || '',
    };
  } catch {
    return null;
  }
}

export async function sendResumeMessage(conversationId, prompt, { projectId = '', ...options } = {}) {
  if (!isConversationId(conversationId)) {
    throw new Error('Invalid conversationId');
  }
  const message = String(prompt || '').trim();
  if (!message) {
    throw new Error('Resume prompt cannot be empty');
  }
  return runAgentApi(['send-message', conversationId, message], {
    ...options,
    projectId: projectId || undefined,
    timeout: 20_000,
  });
}

// Replace synchronous sidecar_sdk host routes with async versions so conversation switches never block the loop.
export function installAsyncHostRoutes(app, options = {}) {
  app.api('/_sidecar/send-message', (data = {}) => {
    const args = ['send-message'];
    if (data.title) args.push('--title', data.title);
    args.push(data.conversationId, data.message);
    return runAgentApi(args, { ...options, projectId: data.projectId });
  }, 'POST');
  app.api('/_sidecar/new-conversation', (data = {}) =>
    runAgentApi(['new-conversation', '--model', data.model || 'flash', data.message], { ...options, projectId: data.projectId }), 'POST');
  app.api('/_sidecar/get-conversation-metadata', (data = {}) =>
    runAgentApi(['get-conversation-metadata', data.conversationId], options), 'POST');
}

export function installEpipeGuard(proc = process) {
  const isEpipe = err => err?.code === 'EPIPE';
  for (const stream of [proc.stdout, proc.stderr]) {
    stream?.on?.('error', err => { if (!isEpipe(err)) throw err; });
  }
  const fatal = err => {
    if (isEpipe(err)) return;
    try { console.error('[quota-auto-resume] fatal:', err); } catch {}
    proc.exit(1);
  };
  proc.on('uncaughtException', fatal);
  proc.on('unhandledRejection', fatal);
}
