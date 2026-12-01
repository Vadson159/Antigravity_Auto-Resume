// Single source of truth for the plugin version, read directly from plugin.json.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PLUGIN_JSON_PATH = resolve(PLUGIN_ROOT, 'plugin.json');

/**
 * Reads the plugin version from plugin.json.
 * @param {string} [manifestPath]
 * @returns {string}
 */
export function readPluginVersion(manifestPath = PLUGIN_JSON_PATH) {
  try {
    const raw = readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (typeof parsed?.version === 'string' && parsed.version.trim()) {
      return parsed.version.trim();
    }
  } catch {
    // Fallback below if manifest cannot be read.
  }
  return '0.0.0';
}

export const PLUGIN_VERSION = readPluginVersion();
