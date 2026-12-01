import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loopbackFetch } from './loopback_fetch.mjs';

function collectWatchFiles(rootDir) {
  const files = [];
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && entry.name !== 'node_modules') walk(full);
      } else if (/\.(mjs|js|json|html|css)$/.test(entry.name)) {
        files.push(full);
      }
    }
  };
  walk(rootDir);
  files.sort();
  return files;
}

export function startSelfReloadWatcher(directory, onChanged, { pollMs = 1500, settleMs = 1500 } = {}) {
  const pluginDirectory = resolve(directory, '../..');
  const snapshot = () => {
    try {
      if (existsSync(join(pluginDirectory, '.update-in-progress'))) return null;
      const files = collectWatchFiles(directory);
      return JSON.stringify(
        [...files, join(pluginDirectory, 'plugin.json')].map(file => {
          const stat = statSync(file);
          return [file, stat.mtimeMs, stat.size];
        }),
      );
    } catch {
      return null;
    }
  };

  let baseline = snapshot();
  let pending = null;
  let changedAt = 0;

  const timer = setInterval(() => {
    const current = snapshot();
    if (current === null || current === baseline) { pending = null; return; }
    if (baseline === null) { baseline = current; return; }
    if (current !== pending) { pending = current; changedAt = Date.now(); return; }
    if (Date.now() - changedAt < settleMs) return;
    clearInterval(timer);
    onChanged();
  }, pollMs);

  timer.unref?.();
  return () => clearInterval(timer);
}

export function startLsWatchdog(lsAddress, onGone, { intervalMs = 15_000, maxFailures = 4 } = {}) {
  if (!lsAddress) return () => {};
  let failures = 0;
  let stopped = false;

  const timer = setInterval(async () => {
    if (stopped) return;
    try {
      const res = await loopbackFetch(`http://${lsAddress}/healthz`, { signal: AbortSignal.timeout(3000) });
      if (res.ok || res.status < 500) {
        failures = 0;
        return;
      }
      failures++;
    } catch {
      failures++;
    }
    if (failures >= maxFailures && !stopped) {
      stopped = true;
      clearInterval(timer);
      onGone('language server unreachable');
    }
  }, intervalMs);

  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
