#!/usr/bin/env node
// Zero-dependency syntax, manifest, version-sync, and bundle checker for Auto-Resume.
// Runs offline without npm dependencies (`npm run check`).

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildChatRuntimeBundle } from '../sidecars/quota_auto_resume/chat_injector.mjs';
import { createMcpAppHtml } from '../sidecars/quota_auto_resume/mcp_app_ui.mjs';
import { createSidebarHtml } from '../sidecars/quota_auto_resume/sidebar_ui.mjs';
import { PLUGIN_VERSION } from '../sidecars/quota_auto_resume/version.mjs';
import { SERVER_INFO } from './mcp-server.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Recursively collects files matching a regex under given root directories.
 * @param {string[]} dirs
 * @param {RegExp} pattern
 * @returns {string[]}
 */
function collectFiles(dirs, pattern) {
  const out = [];
  const walk = dir => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && entry.name !== 'node_modules') walk(full);
      } else if (pattern.test(entry.name)) {
        out.push(full);
      }
    }
  };
  for (const d of dirs) walk(join(ROOT, d));
  out.sort();
  return out;
}

function fail(message) {
  console.error(`[check] FAIL: ${message}`);
  process.exit(1);
}

// 1. Validate required manifests & version synchronization
const manifestPaths = [
  'plugin.json',
  'package.json',
  'hooks.json',
  'mcp_config.json',
  'jsconfig.json',
  'sidecars/quota_auto_resume/sidecar.json',
];

/** @type {Record<string, any>} */
const parsedManifests = {};
for (const rel of manifestPaths) {
  const full = join(ROOT, rel);
  if (!existsSync(full)) fail(`Missing required manifest: ${rel}`);
  try {
    parsedManifests[rel] = JSON.parse(readFileSync(full, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    fail(`Invalid JSON in ${rel}: ${err?.message || err}`);
  }
}

const pluginVer = String(parsedManifests['plugin.json']?.version || '').trim();
const pkgVer = String(parsedManifests['package.json']?.version || '').trim();
if (!pluginVer) fail('plugin.json is missing a non-empty version');
if (pluginVer !== pkgVer) {
  fail(`Version mismatch: plugin.json (${pluginVer}) !== package.json (${pkgVer})`);
}
if (PLUGIN_VERSION !== pluginVer) {
  fail(`Version mismatch: version.mjs (${PLUGIN_VERSION}) !== plugin.json (${pluginVer})`);
}
if (SERVER_INFO.version !== pluginVer) {
  fail(`Version mismatch: mcp-server.mjs (${SERVER_INFO.version}) !== plugin.json (${pluginVer})`);
}

// 2. Syntax-check every .mjs file via `node --check`
const mjsFiles = collectFiles(['scripts', 'sidecars', 'tests'], /\.mjs$/);
for (const file of mjsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    const detail = String(err?.stderr || err?.message || err).trim();
    fail(`Syntax error in ${relative(ROOT, file)}:\n${detail}`);
  }
}

// 3. Syntax-check every browser .js fragment under sidecars/quota_auto_resume/ui/
const browserJsFiles = collectFiles(['sidecars/quota_auto_resume/ui'], /\.js$/);
for (const file of browserJsFiles) {
  try {
    new Function(readFileSync(file, 'utf8'));
  } catch (err) {
    fail(`Syntax error in browser script ${relative(ROOT, file)}: ${err?.message || err}`);
  }
}

// 4. Verify assembled sidebar HTML inline script and CDP runtime bundle parse cleanly
const sidebarHtml = createSidebarHtml();
const scriptMatch = sidebarHtml.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/);
if (!scriptMatch) fail('Assembled sidebar HTML is missing inline <script> block');
try {
  new Function(scriptMatch[1]);
} catch (err) {
  fail(`Syntax error in assembled sidebar script: ${err?.message || err}`);
}

const bundle = buildChatRuntimeBundle(1);
try {
  new Function(bundle.code);
} catch (err) {
  fail(`Syntax error in assembled CDP runtime bundle: ${err?.message || err}`);
}

const mcpAppHtml = createMcpAppHtml();
const mcpAppBytes = Buffer.byteLength(mcpAppHtml, 'utf8');
if (!mcpAppHtml || mcpAppBytes >= 10 * 1024 * 1024) {
  fail(`Invalid MCP App HTML size: ${mcpAppBytes} bytes`);
}
const mcpScriptMatch = mcpAppHtml.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/);
if (!mcpScriptMatch) fail('Assembled MCP App HTML is missing inline <script> block');
try {
  new Function(mcpScriptMatch[1]);
} catch (err) {
  fail(`Syntax error in assembled MCP App script: ${err?.message || err}`);
}

console.log(
  `[check] OK: ${mjsFiles.length} ESM modules, ${browserJsFiles.length} browser scripts, ` +
    `${manifestPaths.length} manifests, sidebar + MCP App + CDP bundles verified (version ${pluginVer}).`,
);
