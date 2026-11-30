import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChatRuntimeBundle, classifyDomQuotaBanner } from '../sidecars/quota_auto_resume/chat_injector.mjs';
import { createSidebarHtml } from '../sidecars/quota_auto_resume/sidebar_ui.mjs';

test('buildChatRuntimeBundle produces syntactically valid self-contained JS', () => {
  const { code, hash } = buildChatRuntimeBundle(1234567890);
  assert.equal(typeof hash, 'string');
  assert.equal(hash.length, 16);
  // Verifies the serialized browser runtime parses cleanly without syntax errors.
  assert.doesNotThrow(() => new Function(code));
});

test('classifyDomQuotaBanner accepts genuine quota-limit alert banners and rejects plain chat prose', () => {
  const banner = classifyDomQuotaBanner(
    'You have reached your 5-hour quota limit for Gemini models. Quota resets in 2h 14m. Enable AI credit overages or switch model.',
    { hasErrorRoleOrTestId: true, hasActionButton: true, hasErrorStyleHint: true },
  );
  assert.equal(banner.match, true);
  assert.ok(banner.score >= 80);

  // Ordinary discussion mentioning "quota limit" without alert semantics should score low (< 45)
  const plainProse = classifyDomQuotaBanner(
    'In this architecture note we explain how the quota limit feature interacts with the scheduler and why weekly caps override shorter windows across long-running background sessions when multiple conversations are queued at once in a single workspace.',
    { hasErrorRoleOrTestId: false, hasActionButton: false, hasErrorStyleHint: false },
  );
  assert.ok(!plainProse.match || plainProse.score < 45);
});

test('createSidebarHtml includes preload.js, exact checkbox text, and syntactically valid studio script', () => {
  const html = createSidebarHtml();
  assert.ok(html.includes('<script src="/preload.js"></script>'));
  assert.ok(html.includes('Auto resume task after quota refresh'));
  assert.ok(html.includes('id="widget-studio"'));
  assert.ok(html.includes('id="preview-canvas"'));
  assert.ok(html.includes('id="btn-reset-widget"'));
  assert.ok(html.includes('data-wpreset="oled"'));
  assert.ok(html.includes('data-wpreset="glass"'));
  // Extract inline script block and verify zero syntax errors
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/);
  assert.ok(scriptMatch, 'sidebar HTML must contain inline script');
  const script = scriptMatch[1];
  assert.doesNotThrow(() => new Function(script));

  // Verify every static getElementById() call targets a real element ID in the HTML
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  const missingIds = [...script.matchAll(/getElementById\('([^']+)'\)/g)]
    .map(m => m[1])
    .filter(id => !htmlIds.has(id));
  assert.deepEqual(missingIds, [], 'all static getElementById calls must match HTML IDs');

  // Verify every slider has a matching #wval-<key> readout and every sub-tab has a #wpane-<key>
  for (const m of html.matchAll(/data-wrange="([^"]+)"/g)) {
    assert.ok(htmlIds.has('wval-' + m[1]), `missing value badge #wval-${m[1]}`);
  }
  for (const m of html.matchAll(/data-wtab="([^"]+)"/g)) {
    assert.ok(htmlIds.has('wpane-' + m[1]), `missing studio pane #wpane-${m[1]}`);
  }

  // Verify every data-i18n key exists in both EN and RU dictionaries
  const dictMatch = script.match(/const DICT = (\{[\s\S]*?\n    \});/);
  assert.ok(dictMatch, 'DICT must exist in sidebar script');
  const dict = new Function(`return (${dictMatch[1]})`)();
  for (const m of html.matchAll(/data-i18n="([^"]+)"/g)) {
    assert.ok(dict.en[m[1]], `missing EN i18n key: ${m[1]}`);
    assert.ok(dict.ru[m[1]], `missing RU i18n key: ${m[1]}`);
  }
});

test('buildChatRuntimeBundle embeds widget presets and customization drawer controls', () => {
  const { code } = buildChatRuntimeBundle(1234567890);
  assert.ok(code.includes('WIDGET_META='));
  assert.ok(code.includes('data-qar-preset="oled"'));
  assert.ok(code.includes('data-qar-preset="glass"'));
  assert.ok(code.includes('data-qar-dtab="style"'));
  assert.ok(code.includes('update_widget'));
  assert.ok(code.includes('reset_widget'));

  // Verify every queried [data-qar="..."] and [data-qar-lbl="..."] exists in the widget template
  const tplIds = new Set([...code.matchAll(/data-qar="([^"]+)"/g)].map(m => m[1]));
  const queriedIds = [...code.matchAll(/querySelector\('\[data-qar="([^"]+)"\]'\)/g)].map(m => m[1]);
  const missingQar = queriedIds.filter(id => !tplIds.has(id));
  assert.deepEqual(missingQar, [], 'all data-qar selectors must match inline widget template');

  const lblIds = new Set([...code.matchAll(/data-qar-lbl="([^"]+)"/g)].map(m => m[1]));
  const setLblCalls = [...code.matchAll(/setLbl\('([^']+)'/g)].map(m => m[1]);
  const missingLbls = setLblCalls.filter(id => !lblIds.has(id));
  assert.deepEqual(missingLbls, [], 'all setLbl calls must match inline widget template');
});

test('runtime bundle sanitizes protobuf BigInt quota fields for CDP returnByValue', async () => {
  const { code } = buildChatRuntimeBundle(1234567890);
  // Extract readRendererQuotaGroups from the bundle and test it against a BigInt protobuf reply
  const fnMatch = code.match(/async function readRendererQuotaGroups[\s\S]*?\n\}\n/);
  assert.ok(fnMatch, 'readRendererQuotaGroups must exist in runtime bundle');
  const readRendererQuotaGroups = new Function(`return (${fnMatch[0]})`)();
  const fakeButton = {
    __reactFiber$test: {
      memoizedProps: {
        value: {
          retrieveUserQuotaSummary: async () => ({
            response: {
              groups: [
                {
                  displayName: 'Gemini Models',
                  description: 'Models within this group: Gemini 4 Neon',
                  buckets: [
                    {
                      window: '5h',
                      displayName: '5 Hours',
                      remaining: { case: 'remainingFraction', value: 0.5 },
                      resetTime: { seconds: 1796087400n, nanos: 0 },
                    },
                  ],
                },
              ],
            },
          }),
        },
      },
      return: null,
    },
  };
  const fakeView = { querySelector: () => fakeButton };
  const result = await readRendererQuotaGroups(fakeView);
  assert.ok(Array.isArray(result) && result.length === 1);
  // Must serialize cleanly with JSON.stringify (throws TypeError if any BigInt leaks through!)
  assert.doesNotThrow(() => JSON.stringify(result));
  assert.equal(result[0].buckets[0].remainingFraction, 0.5);
  assert.equal(result[0].buckets[0].resetTime, new Date(1796087400 * 1000).toISOString());
});

test('sidebar UI and chat injector share widget_shared helpers and expose all new UI controls', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const chatSrc = readFileSync(join(process.cwd(), 'sidecars', 'quota_auto_resume', 'chat_injector.mjs'), 'utf8');
  const sidebarSrc = readFileSync(join(process.cwd(), 'sidecars', 'quota_auto_resume', 'sidebar_ui.mjs'), 'utf8');

  // Shared logic must live in widget_shared.mjs, not be duplicated in both UI files
  assert.ok(chatSrc.includes("from './widget_shared.mjs'"));
  assert.ok(sidebarSrc.includes("from './widget_shared.mjs'"));
  assert.equal(chatSrc.includes('function computeCheckInk'), false);
  assert.equal(sidebarSrc.includes('function computeCheckInk'), false);
  assert.equal(chatSrc.includes('function mergeWidgetPatch'), false);
  assert.equal(sidebarSrc.includes('function mergeWidgetPatch'), false);

  const html = createSidebarHtml();
  for (const id of [
    'task-editor-box',
    'edit-task-group',
    'edit-task-prompt',
    'btn-clear-history',
    'history-stats',
    'btn-test-notify',
    'btn-theme-json',
    'theme-json-box',
    'btn-theme-import',
    'set-webhookUrl',
    'set-quietHoursEnabled',
    'set-gitGuardEnabled',
    'set-keepAwakeOn5h',
    'set-lowQuotaWarningPct',
    'default-prompt-presets',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `sidebar HTML must contain #${id}`);
  }
  // Explicitly verify NO alternative model suggestion UI was added (per task requirement)
  assert.equal(/alternative\s+model|альтернативн\S*\s+модел/i.test(html), false);
});


