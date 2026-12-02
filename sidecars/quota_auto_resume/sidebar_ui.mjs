// Sidecar AUX_PANE dashboard UI assembler for Auto-Resume.
// Composes static assets (ui/sidebar.html, ui/sidebar.css, ui/sidebar_core.js,
// ui/widget_studio.js, ui/sidebar.js, ui/i18n.mjs) with shared helpers from
// widget_shared.mjs and prompt_expander.mjs — zero bundler or npm deps.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_WIDGET_SETTINGS, WIDGET_DENSITY_VALUES, WIDGET_PRESETS } from './settings.mjs';
import { buildWidgetSharedScript } from './widget_shared.mjs';
import { buildPromptExpanderScript } from './prompt_expander.mjs';
import { serializeSidebarDictScript } from './ui/i18n.mjs';

export const UI_VERSION = 11;

const UI_DIR = join(dirname(fileURLToPath(import.meta.url)), 'ui');

const LOGO_SVG = `<svg width="20" height="20" viewBox="0 0 128 128" fill="none" aria-hidden="true">
  <defs>
    <linearGradient id="qarLogoGrad" x1="16" y1="14" x2="112" y2="114" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#3B82F6"/>
      <stop offset="52%" stop-color="#06B6D4"/>
      <stop offset="100%" stop-color="#10B981"/>
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="112" height="112" rx="30" fill="url(#qarLogoGrad)"/>
  <path d="M91 60A28 28 0 1 0 85.5 81" stroke="#FFFFFF" stroke-width="9.5" stroke-linecap="round"/>
  <path d="M92.5 42V61.5H73" stroke="#FFFFFF" stroke-width="9.5" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M56 50.5C56 48.8 57.9 47.8 59.3 48.8L77 61.2C78.2 62 78.2 64 77 64.8L59.3 77.2C57.9 78.2 56 77.2 56 75.5V50.5Z" fill="#FFFFFF"/>
</svg>`;

const WIDGET_META_JSON = JSON.stringify({
  defaults: DEFAULT_WIDGET_SETTINGS,
  presets: WIDGET_PRESETS,
  densities: WIDGET_DENSITY_VALUES,
}).replace(/</g, '\\u003c');

const WIDGET_SHARED_JS = buildWidgetSharedScript();
const PROMPT_EXPANDER_JS = buildPromptExpanderScript();
const DICT_JS = serializeSidebarDictScript();
const SIDEBAR_HTML_TPL = readFileSync(join(UI_DIR, 'sidebar.html'), 'utf8');
const SIDEBAR_CSS = readFileSync(join(UI_DIR, 'sidebar.css'), 'utf8');
const SIDEBAR_JS = ['sidebar_core.js', 'widget_studio.js', 'sidebar.js']
  .map(file => readFileSync(join(UI_DIR, file), 'utf8'))
  .join('\n');

export function createSidebarHtml() {
  return SIDEBAR_HTML_TPL
    .replace('{{LOGO_SVG}}', () => LOGO_SVG)
    .replace('{{SIDEBAR_CSS}}', () => SIDEBAR_CSS)
    .replace('{{UI_VERSION}}', () => String(UI_VERSION))
    .replace('{{WIDGET_META_JSON}}', () => WIDGET_META_JSON)
    .replace('{{WIDGET_SHARED_JS}}', () => WIDGET_SHARED_JS)
    .replace('{{PROMPT_EXPANDER_JS}}', () => PROMPT_EXPANDER_JS)
    .replace('{{DICT_JS}}', () => DICT_JS)
    .replace('{{SIDEBAR_JS}}', () => SIDEBAR_JS);
}
