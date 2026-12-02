import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  WIN_TOAST_PS,
  buildWebhookRequest,
  detectWebhookProvider,
  dispatchNotification,
  sendDesktopNotification,
  sendWebhookNotification,
} from '../sidecars/quota_auto_resume/notifier.mjs';
import { buildWakeLockCommand, createWakeLock } from '../sidecars/quota_auto_resume/wake_lock.mjs';
import {
  buildWidgetSharedScript,
  computeCheckInk,
  detectWidgetPreset,
  formatCountdown,
  formatDurationShort,
  mergeWidgetPatch,
  resolveWidgetLang,
} from '../sidecars/quota_auto_resume/widget_shared.mjs';
import {
  DEFAULT_SETTINGS,
  DEFAULT_WIDGET_SETTINGS,
  WIDGET_DENSITY_VALUES,
  WIDGET_PRESETS,
  sanitizeSettings,
} from '../sidecars/quota_auto_resume/settings.mjs';

test('sendDesktopNotification uses native WinRT Toast on Windows without NotifyIcon or Start-Sleep', async () => {
  assert.ok(WIN_TOAST_PS.includes('ToastNotificationManager'));
  assert.ok(WIN_TOAST_PS.includes('SecurityElement'));
  assert.equal(WIN_TOAST_PS.includes('NotifyIcon'), false);
  assert.equal(WIN_TOAST_PS.includes('Start-Sleep'), false);

  const calls = [];
  const fakeExec = (file, args, opts, cb) => {
    calls.push({ file, args, opts });
    cb(null, '', '');
  };

  const okWin = await sendDesktopNotification('Auto-Resume', 'Task resumed!', { platform: 'win32', execFileImpl: fakeExec });
  assert.equal(okWin, true);
  assert.equal(calls[0].file, 'powershell.exe');
  assert.ok(calls[0].args.includes('-EncodedCommand'));
  assert.equal(calls[0].opts.env.QAR_NOTIFY_TITLE, 'Auto-Resume');
  assert.equal(calls[0].opts.env.QAR_NOTIFY_BODY, 'Task resumed!');

  const okMac = await sendDesktopNotification('Title "A"', 'Body', { platform: 'darwin', execFileImpl: fakeExec });
  assert.equal(okMac, true);
  assert.equal(calls[1].file, 'osascript');
  assert.ok(calls[1].args[1].includes('Title \\"A\\"'));

  const okLinux = await sendDesktopNotification('Title', 'Body', { platform: 'linux', execFileImpl: fakeExec });
  assert.equal(okLinux, true);
  assert.equal(calls[2].file, 'notify-send');

  // Empty inputs short-circuit safely without spawning
  assert.equal(await sendDesktopNotification('', 'Body', { platform: 'win32', execFileImpl: fakeExec }), false);
  assert.equal(calls.length, 3);

  // XML 1.0 illegal control characters are stripped so WinRT XmlDocument.LoadXml never fails
  const okCtrl = await sendDesktopNotification('Auto\x07-Resume', 'Line\x001\x01ok', { platform: 'win32', execFileImpl: fakeExec });
  assert.equal(okCtrl, true);
  assert.equal(calls[3].opts.env.QAR_NOTIFY_TITLE, 'Auto-Resume');
  assert.equal(calls[3].opts.env.QAR_NOTIFY_BODY, 'Line1ok');

  // Explicit kill-switch suppresses notifications even with a custom executor
  assert.equal(
    await sendDesktopNotification('Auto-Resume', 'Suppressed', {
      platform: 'win32',
      execFileImpl: fakeExec,
      env: { QAR_DISABLE_DESKTOP_NOTIFICATIONS: '1' },
    }),
    false,
  );
  assert.equal(calls.length, 4);

  // Inside node --test (NODE_TEST_CONTEXT), calling with default real execFile never spawns a real OS toast
  assert.equal(await sendDesktopNotification('Auto-Resume', 'Should never spawn real OS toast'), false);
});

test('webhook provider detection, request formatting (Telegram/Discord/Slack/ntfy/Generic), and Cyrillic safety', async () => {
  assert.equal(detectWebhookProvider('https://api.telegram.org/bot123:ABC/sendMessage'), 'telegram');
  assert.equal(detectWebhookProvider('https://discord.com/api/webhooks/1/abc'), 'discord');
  assert.equal(detectWebhookProvider('https://hooks.slack.com/services/T0/B0/X'), 'slack');
  assert.equal(detectWebhookProvider('https://ntfy.sh/my-topic'), 'ntfy');
  assert.equal(detectWebhookProvider('https://example.com/hook'), 'generic');
  assert.equal(detectWebhookProvider('https://custom.ntfy.local/topic', 'ntfy'), 'ntfy');

  // Telegram payload includes chat_id and auto-appends /sendMessage if omitted on base bot URL
  const tgReq = buildWebhookRequest('telegram', 'Auto-Resume', 'Resumed!', {
    url: 'https://api.telegram.org/bot123:ABC',
    chatId: '-10012345',
  });
  assert.equal(tgReq.url, 'https://api.telegram.org/bot123:ABC/sendMessage');
  const tgBody = JSON.parse(tgReq.body);
  assert.equal(tgBody.chat_id, '-10012345');
  assert.ok(tgBody.text.includes('Resumed!'));

  // Discord embed color changes for failed event
  const dcReq = buildWebhookRequest('discord', 'Failed', 'Error msg', {
    url: 'https://discord.com/api/webhooks/1/2',
    event: 'failed',
  });
  const dcBody = JSON.parse(dcReq.body);
  assert.equal(dcBody.embeds[0].color, 0xef4444);

  // Slack format
  const slReq = buildWebhookRequest('slack', 'Title', 'Body', { url: 'https://hooks.slack.com/services/a/b/c' });
  assert.equal(JSON.parse(slReq.body).text, '*Title*\nBody');

  // ntfy encodes non-ASCII Cyrillic Title using RFC 2047 UTF-8 Base64 so HTTP header is strictly ASCII
  const ntfyReq = buildWebhookRequest('ntfy', 'Авто-возобновление', 'Задача продолжена', {
    url: 'https://ntfy.sh/test',
    event: 'resumed',
  });
  assert.ok(/^[\x20-\x7e]+$/.test(ntfyReq.headers.Title));
  assert.ok(ntfyReq.headers.Title.startsWith('=?UTF-8?B?'));
  assert.equal(ntfyReq.body, 'Задача продолжена');

  // Rejects unsafe protocols
  const badProto = await sendWebhookNotification('T', 'B', { url: 'file:///etc/passwd' });
  assert.equal(badProto.ok, false);
  assert.equal(badProto.error, 'invalid_protocol');

  // dispatchNotification invokes both desktop and webhook
  const webhookCalls = [];
  const fakeFetch = async (url, init) => {
    webhookCalls.push({ url, init });
    return new Response('ok', { status: 200 });
  };
  let desktopCalled = false;
  const res = await dispatchNotification('Auto-Resume', 'Done', {
    settings: {
      notifyOnResume: true,
      webhookEnabled: true,
      webhookType: 'auto',
      webhookUrl: 'https://ntfy.sh/qar-test',
    },
    event: 'resumed',
    desktopNotifyImpl: async () => { desktopCalled = true; return true; },
    fetchImpl: fakeFetch,
  });
  assert.equal(res.ok, true);
  assert.equal(desktopCalled, true);
  assert.equal(res.webhook.ok, true);
  assert.equal(res.webhook.provider, 'ntfy');
  assert.equal(webhookCalls.length, 1);

  // low_quota and git_guard_paused still trigger desktop alerts even when notifyOnResume is false
  let lowQuotaDesktop = false;
  await dispatchNotification('Low Quota', '10%', {
    settings: { notifyOnResume: false, lowQuotaWarningEnabled: true },
    event: 'low_quota',
    desktopNotifyImpl: async () => { lowQuotaDesktop = true; return true; },
  });
  assert.equal(lowQuotaDesktop, true);

  let gitGuardDesktop = false;
  await dispatchNotification('Git Guard', 'Branch changed', {
    settings: { notifyOnResume: false, gitGuardEnabled: true },
    event: 'git_guard_paused',
    desktopNotifyImpl: async () => { gitGuardDesktop = true; return true; },
  });
  assert.equal(gitGuardDesktop, true);
});

test('wake_lock selects platform-specific command and manages lifecycle cleanly', () => {
  const winCmd = buildWakeLockCommand({ platform: 'win32' });
  assert.equal(winCmd.command, 'powershell.exe');
  const decoded = Buffer.from(winCmd.args[winCmd.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
  assert.ok(decoded.includes('SetThreadExecutionState'));
  assert.ok(decoded.includes('2147483649'));
  assert.ok(decoded.includes('2147483648'));

  const macCmd = buildWakeLockCommand({ platform: 'darwin', pid: 4242 });
  assert.equal(macCmd.command, 'caffeinate');
  assert.deepEqual(macCmd.args, ['-i', '-w', '4242']);

  const linuxCmd = buildWakeLockCommand({ platform: 'linux' });
  assert.equal(linuxCmd.command, 'systemd-inhibit');

  // Lifecycle test with mock child process
  const spawned = [];
  const fakeSpawn = (cmd, args) => {
    const child = new EventEmitter();
    child.cmd = cmd;
    child.args = args;
    child.killed = false;
    child.stdinEnded = false;
    child.stdin = { destroyed: false, end: () => { child.stdinEnded = true; child.stdin.destroyed = true; } };
    child.kill = () => { child.killed = true; };
    child.unref = () => {};
    spawned.push(child);
    return child;
  };

  const lock = createWakeLock({ platform: 'win32', spawnImpl: fakeSpawn });
  assert.equal(lock.isActive(), false);
  lock.setActive(true);
  assert.equal(lock.isActive(), true);
  assert.equal(spawned.length, 1);

  // Idempotent second acquire does NOT spawn another process
  lock.setActive(true);
  assert.equal(spawned.length, 1);

  // Release on Windows ends stdin cleanly
  lock.setActive(false);
  assert.equal(lock.isActive(), false);
  assert.equal(spawned[0].stdinEnded, true);

  // Unexpected child exit resets active state
  lock.setActive(true);
  assert.equal(spawned.length, 2);
  spawned[1].emit('exit', 1);
  assert.equal(lock.isActive(), false);

  // Dispose prevents further re-acquisition
  lock.dispose();
  assert.equal(lock.setActive(true), false);
});

test('widget_shared helpers and buildWidgetSharedScript work cleanly with zero duplication', () => {
  assert.equal(computeCheckInk('#ffffff'), '#09090b');
  assert.equal(computeCheckInk('#050507'), '#ffffff');
  assert.equal(computeCheckInk('invalid'), '#ffffff');

  const meta = { defaults: DEFAULT_WIDGET_SETTINGS, presets: WIDGET_PRESETS, densities: WIDGET_DENSITY_VALUES };
  const merged = mergeWidgetPatch(DEFAULT_WIDGET_SETTINGS, { preset: 'glass' }, meta);
  assert.equal(merged.preset, 'glass');
  assert.equal(merged.blurPx, WIDGET_PRESETS.glass.blurPx);
  assert.equal(detectWidgetPreset(merged, WIDGET_PRESETS), 'glass');

  const now = Date.parse('2026-11-30T15:00:00Z');
  assert.equal(formatCountdown(now + 3665_000, now, 'en'), '1h 01m 05s');
  assert.equal(formatCountdown(now + 3665_000, now, 'ru'), '1ч 01м 05с');
  assert.equal(formatDurationShort(90 * 60_000, 'en'), '1h 30m');
  assert.equal(formatDurationShort(90 * 60_000, 'ru'), '1ч 30м');
  assert.equal(resolveWidgetLang({ widgetLanguage: 'follow' }, 'auto', 'ru-RU'), 'ru');

  const script = buildWidgetSharedScript();
  const exported = new Function(`${script}\nreturn { ACCENT_SWATCHES, BG_SWATCHES, PROMPT_PRESETS, computeCheckInk, detectWidgetPreset, mergeWidgetPatch, formatCountdown, formatDurationShort, formatLocalResetClock, resolveWidgetLang };`)();
  assert.ok(Array.isArray(exported.ACCENT_SWATCHES) && exported.ACCENT_SWATCHES.length >= 5);
  assert.ok(exported.PROMPT_PRESETS.ru.some(p => p.prompt.includes('{lastTask}')));
  assert.equal(exported.computeCheckInk('#38bdf8'), '#ffffff');
  assert.equal(exported.computeCheckInk('#facc15'), '#09090b');
});

test('sanitizeSettings validates and clamps all new queue, quiet hours, warning, and webhook fields', () => {
  const s = sanitizeSettings({
    autoArmScope: '5h_only',
    queueMode: 'sequential',
    queueWaitForIdle: false,
    queueStaggerSec: 9999,
    defaultLoopMode: 'until_done',
    defaultMaxCycles: 50,
    quietHoursEnabled: true,
    quietHoursStart: '22:30',
    quietHoursEnd: 'invalid-time',
    gitGuardEnabled: false,
    lowQuotaWarningEnabled: true,
    lowQuotaWarningPct: 2,
    keepAwakeOn5h: true,
    webhookEnabled: true,
    webhookType: 'telegram',
    webhookUrl: 'javascript:alert(1)',
    webhookTelegramChatId: ' 12345\n ',
  }, DEFAULT_SETTINGS);

  assert.equal(s.autoArmScope, '5h_only');
  assert.equal(s.queueMode, 'sequential');
  assert.equal(s.queueWaitForIdle, false);
  assert.equal(s.queueStaggerSec, 600);
  assert.equal(s.defaultLoopMode, 'until_done');
  assert.equal(s.defaultMaxCycles, 20);
  assert.equal(s.quietHoursEnabled, true);
  assert.equal(s.quietHoursStart, '22:30');
  assert.equal(s.quietHoursEnd, DEFAULT_SETTINGS.quietHoursEnd);
  assert.equal(s.gitGuardEnabled, false);
  assert.equal(s.lowQuotaWarningPct, 5);
  assert.equal(s.keepAwakeOn5h, true);
  assert.equal(s.webhookType, 'telegram');
  assert.equal(s.webhookUrl, '');
  assert.equal(s.webhookTelegramChatId, '12345');

  const validUrl = sanitizeSettings({ webhookUrl: 'https://ntfy.sh/my-alerts' }, s);
  assert.equal(validUrl.webhookUrl, 'https://ntfy.sh/my-alerts');
});
