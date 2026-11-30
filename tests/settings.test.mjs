import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_SETTINGS,
  DEFAULT_WIDGET_SETTINGS,
  WIDGET_DENSITY_VALUES,
  WIDGET_PRESETS,
  createSettingsStore,
  sanitizeSettings,
  sanitizeWidgetSettings,
} from '../sidecars/quota_auto_resume/settings.mjs';

test('sanitizeWidgetSettings applies named presets and preserves non-visual flags', () => {
  const base = sanitizeWidgetSettings({
    visibilityMode: 'always',
    placement: 'composer-below',
    widgetLanguage: 'ru',
    showChipWeekly: false,
    customLabel: 'Авто-продолжение',
  });
  assert.equal(base.preset, 'default');

  const oled = sanitizeWidgetSettings({ preset: 'oled' }, base);
  assert.equal(oled.preset, 'oled');
  assert.equal(oled.bgColor, WIDGET_PRESETS.oled.bgColor);
  assert.equal(oled.paddingY, WIDGET_PRESETS.oled.paddingY);
  // Non-visual preferences stay untouched when switching visual preset
  assert.equal(oled.visibilityMode, 'always');
  assert.equal(oled.placement, 'composer-below');
  assert.equal(oled.widgetLanguage, 'ru');
  assert.equal(oled.showChipWeekly, false);
  assert.equal(oled.customLabel, 'Авто-продолжение');

  // Tweaking a visual parameter switches preset to custom
  const tweaked = sanitizeWidgetSettings({ borderRadius: 18 }, oled);
  assert.equal(tweaked.preset, 'custom');
  assert.equal(tweaked.borderRadius, 18);

  // Returning to exact preset values detects oled again
  const restored = sanitizeWidgetSettings({ borderRadius: WIDGET_PRESETS.oled.borderRadius }, tweaked);
  assert.equal(restored.preset, 'oled');
});

test('sanitizeWidgetSettings clamps numeric ranges and rejects unsafe color/string values', () => {
  const sanitized = sanitizeWidgetSettings({
    accentColor: 'red; background:url(x)',
    bgColor: '#gggggg',
    bgOpacity: 999,
    armedTint: -20,
    borderOpacity: 150,
    borderWidth: 12,
    blurPx: 80,
    borderRadius: -5,
    fontSize: 13.7, // rounds to 0.5 -> 13.5
    paddingY: 1,
    paddingX: 50,
    maxWidthPct: 10,
    align: 'invalid',
    layout: 'grid',
    placement: 'floating',
    visibilityMode: 'never',
    widgetLanguage: 'de',
    customLabel: '  Line1\nLine2  ' + 'x'.repeat(120),
  });

  assert.equal(sanitized.accentColor, DEFAULT_WIDGET_SETTINGS.accentColor);
  assert.equal(sanitized.bgColor, DEFAULT_WIDGET_SETTINGS.bgColor);
  assert.equal(sanitized.bgOpacity, 100);
  assert.equal(sanitized.armedTint, 0);
  assert.equal(sanitized.borderOpacity, 100);
  assert.equal(sanitized.borderWidth, 3);
  assert.equal(sanitized.blurPx, 24);
  assert.equal(sanitized.borderRadius, 0);
  assert.equal(sanitized.fontSize, 13.5);
  assert.equal(sanitized.paddingY, 4);
  assert.equal(sanitized.paddingX, 24);
  assert.equal(sanitized.maxWidthPct, 40);
  assert.equal(sanitized.align, 'center');
  assert.equal(sanitized.layout, 'standard');
  assert.equal(sanitized.placement, 'auto');
  assert.equal(sanitized.visibilityMode, 'contextual');
  assert.equal(sanitized.widgetLanguage, 'en');
  assert.equal(sanitized.customLabel.includes('\n'), false);
  assert.equal(sanitized.customLabel.length, 80);
});

test('sanitizeWidgetSettings expands density shortcut unless explicit padding/font provided', () => {
  const compact = sanitizeWidgetSettings({ density: 'compact' });
  assert.equal(compact.paddingY, WIDGET_DENSITY_VALUES.compact.paddingY);
  assert.equal(compact.paddingX, WIDGET_DENSITY_VALUES.compact.paddingX);
  assert.equal(compact.fontSize, WIDGET_DENSITY_VALUES.compact.fontSize);

  const customCompact = sanitizeWidgetSettings({ density: 'compact', fontSize: 15 });
  assert.equal(customCompact.density, 'compact');
  assert.equal(customCompact.fontSize, 15);
  assert.equal(customCompact.paddingY, DEFAULT_WIDGET_SETTINGS.paddingY);
});

test('sanitizeSettings keeps legacy showBothTimersInline synced and supports resetWidget', () => {
  const legacyOff = sanitizeSettings({ showBothTimersInline: false }, DEFAULT_SETTINGS);
  assert.equal(legacyOff.showBothTimersInline, false);
  assert.equal(legacyOff.widget.showChip5h, false);
  assert.equal(legacyOff.widget.showChipWeekly, false);

  const only5h = sanitizeSettings({ widget: { showChip5h: true } }, legacyOff);
  assert.equal(only5h.widget.showChip5h, true);
  assert.equal(only5h.widget.showChipWeekly, false);
  assert.equal(only5h.showBothTimersInline, true);

  const reset = sanitizeSettings({ resetWidget: true }, sanitizeSettings({ widget: { preset: 'glass', customLabel: 'Hi' } }));
  assert.deepEqual(reset.widget, DEFAULT_WIDGET_SETTINGS);
  assert.equal(reset.showBothTimersInline, true);
});

test('createSettingsStore deep-merges partial widget patches on disk without clobbering', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qar-settings-'));
  try {
    const store = createSettingsStore({ filePath: join(dir, 'settings.json') });
    store.update({ widget: { preset: 'glass' } });
    store.update({ widget: { accentColor: '#10b981', visibilityMode: 'always' } });

    const loaded = store.read();
    assert.equal(loaded.widget.blurPx, WIDGET_PRESETS.glass.blurPx);
    assert.equal(loaded.widget.borderRadius, WIDGET_PRESETS.glass.borderRadius);
    assert.equal(loaded.widget.accentColor, '#10b981');
    assert.equal(loaded.widget.visibilityMode, 'always');
    assert.equal(loaded.widget.preset, 'custom');

    store.update({ resetWidget: true });
    assert.deepEqual(store.read().widget, DEFAULT_WIDGET_SETTINGS);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
