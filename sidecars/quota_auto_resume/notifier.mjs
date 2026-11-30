import { execFile } from 'node:child_process';

export const WIN_TOAST_PS = [
  '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
  '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
  '$t = [System.Security.SecurityElement]::Escape($env:QAR_NOTIFY_TITLE)',
  '$b = [System.Security.SecurityElement]::Escape($env:QAR_NOTIFY_BODY)',
  '$xml = New-Object Windows.Data.Xml.Dom.XmlDocument',
  '$xml.LoadXml("<toast><visual><binding template=\'ToastGeneric\'><text>$t</text><text>$b</text></binding></visual></toast>")',
  '$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)',
  "$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'",
  '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)',
].join('\n');

const WIN_TOAST_ENCODED = Buffer.from(WIN_TOAST_PS, 'utf16le').toString('base64');

function stripControlChars(value) {
  return String(value || '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
}

export function sendDesktopNotification(title, body, { platform = process.platform, execFileImpl = execFile } = {}) {
  const safeTitle = stripControlChars(title).slice(0, 120);
  const safeBody = stripControlChars(body).slice(0, 300);
  if (!safeTitle || !safeBody) return Promise.resolve(false);

  return new Promise(resolve => {
    if (platform === 'win32') {
      execFileImpl(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', WIN_TOAST_ENCODED],
        {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 8000,
          env: { ...process.env, QAR_NOTIFY_TITLE: safeTitle, QAR_NOTIFY_BODY: safeBody },
        },
        err => resolve(!err),
      );
      return;
    }
    if (platform === 'darwin') {
      const esc = s => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      execFileImpl(
        'osascript',
        ['-e', `display notification "${esc(safeBody)}" with title "${esc(safeTitle)}"`],
        { timeout: 6000 },
        err => resolve(!err),
      );
      return;
    }
    execFileImpl('notify-send', [safeTitle, safeBody], { timeout: 6000 }, err => resolve(!err));
  });
}

export function detectWebhookProvider(url, configuredType = 'auto') {
  if (configuredType && configuredType !== 'auto') {
    return configuredType;
  }
  const raw = String(url || '').trim().toLowerCase();
  if (!raw) return 'generic';
  if (/^https?:\/\/api\.telegram\.org\//i.test(raw)) return 'telegram';
  if (/^https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\//i.test(raw)) return 'discord';
  if (/^https?:\/\/hooks\.slack\.com\//i.test(raw)) return 'slack';
  if (/^https?:\/\/(?:[^/]+\.)?ntfy\.sh\//i.test(raw)) return 'ntfy';
  return 'generic';
}

function encodeHeaderValue(value) {
  const str = String(value || '').replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7e]*$/.test(str)) return str;
  return `=?UTF-8?B?${Buffer.from(str, 'utf8').toString('base64')}?=`;
}

function discordColorForEvent(event) {
  switch (event) {
    case 'resumed': return 0x22c55e;
    case 'failed': return 0xef4444;
    case 'low_quota': return 0xf59e0b;
    case 'git_guard_paused': return 0xf97316;
    default: return 0x06b6d4;
  }
}

function ntfyTagsForEvent(event) {
  switch (event) {
    case 'resumed': return 'white_check_mark,rocket';
    case 'failed': return 'x,warning';
    case 'low_quota': return 'hourglass,warning';
    case 'git_guard_paused': return 'octagonal_sign,git';
    default: return 'bell';
  }
}

export function buildWebhookRequest(provider, title, body, { url, chatId = '', event = 'info', meta = null } = {}) {
  const safeTitle = String(title || '').trim().slice(0, 160);
  const safeBody = String(body || '').trim().slice(0, 1000);

  if (provider === 'telegram') {
    let targetUrl = url;
    if (/^https?:\/\/api\.telegram\.org\/bot[^/?#]+\/?$/i.test(targetUrl)) {
      targetUrl = targetUrl.replace(/\/+$/, '') + '/sendMessage';
    }
    const payload = {
      text: `${safeTitle}\n${safeBody}`,
      disable_web_page_preview: true,
    };
    const trimmedChatId = String(chatId || '').trim();
    if (trimmedChatId) payload.chat_id = trimmedChatId;
    return {
      url: targetUrl,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    };
  }

  if (provider === 'discord') {
    return {
      url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embeds: [
          {
            title: safeTitle,
            description: safeBody,
            color: discordColorForEvent(event),
            timestamp: new Date().toISOString(),
          },
        ],
      }),
    };
  }

  if (provider === 'slack') {
    return {
      url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: `*${safeTitle}*\n${safeBody}`,
      }),
    };
  }

  if (provider === 'ntfy') {
    return {
      url,
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        Title: encodeHeaderValue(safeTitle),
        Priority: event === 'failed' || event === 'git_guard_paused' ? 'high' : 'default',
        Tags: ntfyTagsForEvent(event),
      },
      body: safeBody,
    };
  }

  return {
    url,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      source: 'quota-auto-resume',
      event,
      title: safeTitle,
      body: safeBody,
      timestamp: new Date().toISOString(),
      ...(meta && typeof meta === 'object' ? { meta } : {}),
    }),
  };
}

export async function sendWebhookNotification(
  title,
  body,
  {
    url = '',
    type = 'auto',
    chatId = '',
    event = 'info',
    meta = null,
    fetchImpl = fetch,
    timeoutMs = 6000,
  } = {},
) {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl) return { ok: false, provider: 'none', status: 0, error: 'missing_url' };
  let parsed;
  try {
    parsed = new URL(cleanUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, provider: 'none', status: 0, error: 'invalid_protocol' };
    }
  } catch {
    return { ok: false, provider: 'none', status: 0, error: 'invalid_url' };
  }

  const provider = detectWebhookProvider(cleanUrl, type);
  const req = buildWebhookRequest(provider, title, body, { url: cleanUrl, chatId, event, meta });

  try {
    const res = await fetchImpl(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return { ok: false, provider, status: res.status, error: `HTTP ${res.status}` };
    }
    return { ok: true, provider, status: res.status, error: '' };
  } catch (err) {
    return {
      ok: false,
      provider,
      status: 0,
      error: String(err?.message || err || 'request_failed').slice(0, 200),
    };
  }
}

export async function dispatchNotification(
  title,
  body,
  {
    settings = {},
    event = 'info',
    meta = null,
    forceDesktop = false,
    desktopNotifyImpl = sendDesktopNotification,
    fetchImpl = fetch,
  } = {},
) {
  const shouldDesktop =
    forceDesktop ||
    (event === 'armed'
      ? Boolean(settings.notifyOnArm)
      : event === 'low_quota'
        ? settings.lowQuotaWarningEnabled !== false
        : event === 'git_guard_paused'
          ? settings.gitGuardEnabled !== false
          : settings.notifyOnResume !== false);
  const shouldWebhook = Boolean(settings.webhookEnabled && settings.webhookUrl);

  const [desktopOk, webhookRes] = await Promise.all([
    shouldDesktop ? Promise.resolve(desktopNotifyImpl(title, body)).catch(() => false) : Promise.resolve(null),
    shouldWebhook
      ? sendWebhookNotification(title, body, {
          url: settings.webhookUrl,
          type: settings.webhookType || 'auto',
          chatId: settings.webhookTelegramChatId || '',
          event,
          meta,
          fetchImpl,
        })
      : Promise.resolve(null),
  ]);

  return {
    ok: Boolean(desktopOk || webhookRes?.ok),
    desktop: desktopOk,
    webhook: webhookRes,
  };
}
