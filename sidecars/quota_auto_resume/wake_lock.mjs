// OS Wake Lock (Keep Awake) helper while active 5-hour quota tasks are waiting.
// Supports optional battery-aware mode ("AC power only") across Windows, macOS, and Linux.
// - Windows: SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) + PowerStatus / GetSystemPowerStatus
// - macOS:   caffeinate -i -w <pid> + pmset -g batt
// - Linux:   systemd-inhibit --what=idle ... sleep infinity + /sys/class/power_supply/*/online

import { execFile, spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const WIN_WAKE_LOCK_PS = [
  "Add-Type -Namespace QAR -Name Power -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint esFlags);'",
  '[void][QAR.Power]::SetThreadExecutionState([uint32]2147483649)',
  'try { [void][Console]::In.ReadLine() } finally { [void][QAR.Power]::SetThreadExecutionState([uint32]2147483648) }',
].join('\n');

const WIN_AC_STATUS_PS = [
  'try {',
  '  Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop',
  '  Write-Output ([System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus)',
  '} catch {',
  '  Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class QarPowerStatus {',
  '  [StructLayout(LayoutKind.Sequential)]',
  '  public struct SPS { public byte AC; public byte Flag; public byte Pct; public byte SFlag; public int Life; public int Full; }',
  '  [DllImport("kernel32.dll")]',
  '  public static extern bool GetSystemPowerStatus(out SPS s);',
  '  public static int AcLine() { SPS s; return GetSystemPowerStatus(out s) ? (int)s.AC : -1; }',
  '}',
  '"@',
  '  Write-Output ([QarPowerStatus]::AcLine())',
  '}',
].join('\n');

const WIN_AC_STATUS_ENCODED = Buffer.from(WIN_AC_STATUS_PS, 'utf16le').toString('base64');

export function buildWakeLockCommand({ platform = process.platform, pid = process.pid } = {}) {
  if (platform === 'win32') {
    const encoded = Buffer.from(WIN_WAKE_LOCK_PS, 'utf16le').toString('base64');
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      options: {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
      },
    };
  }
  if (platform === 'darwin') {
    return {
      command: 'caffeinate',
      args: ['-i', '-w', String(pid)],
      options: {
        stdio: 'ignore',
      },
    };
  }
  return {
    command: 'systemd-inhibit',
    args: ['--what=idle', '--who=Auto-Resume', '--why=Waiting for 5h quota refresh', 'sleep', 'infinity'],
    options: {
      stdio: 'ignore',
    },
  };
}

export function parseAcPowerOutput(platform, stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;

  if (platform === 'win32') {
    const lastLine = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).pop() || '';
    if (/^online$/i.test(lastLine) || lastLine === '1') return true;
    if (/^offline$/i.test(lastLine) || lastLine === '0') return false;
    return null;
  }

  if (platform === 'darwin') {
    if (/AC\s+Power/i.test(text)) return true;
    if (/Battery\s+Power/i.test(text)) return false;
    return null;
  }

  return null;
}

export function checkLinuxAcPower({
  powerSupplyDir = '/sys/class/power_supply',
  readdirSyncImpl = readdirSync,
  readFileSyncImpl = readFileSync,
} = {}) {
  try {
    const entries = readdirSyncImpl(powerSupplyDir);
    if (!Array.isArray(entries) || entries.length === 0) {
      return { onAc: null, source: 'linux_no_supply' };
    }
    let foundMains = false;
    let mainsOnline = false;
    let batteryDischarging = false;
    let foundBattery = false;

    for (const name of entries) {
      const base = join(powerSupplyDir, String(name));
      let type = '';
      try {
        type = String(readFileSyncImpl(join(base, 'type'), 'utf8')).trim().toLowerCase();
      } catch {}

      if (type === 'mains' || type === 'ac' || type === 'usb' || /^ac\d*$/i.test(name) || /^adp\d*$/i.test(name)) {
        foundMains = true;
        try {
          const online = String(readFileSyncImpl(join(base, 'online'), 'utf8')).trim();
          if (online === '1') mainsOnline = true;
        } catch {}
      } else if (type === 'battery' || /^bat\d*$/i.test(name)) {
        foundBattery = true;
        try {
          const status = String(readFileSyncImpl(join(base, 'status'), 'utf8')).trim().toLowerCase();
          if (status === 'discharging') batteryDischarging = true;
        } catch {}
      }
    }

    if (mainsOnline) return { onAc: true, source: 'linux_sysfs' };
    if (foundMains) return { onAc: false, source: 'linux_sysfs' };
    if (foundBattery) return { onAc: !batteryDischarging, source: 'linux_battery_status' };
    return { onAc: null, source: 'linux_unknown' };
  } catch {
    return { onAc: null, source: 'linux_error' };
  }
}

export function checkAcPowerStatus({
  platform = process.platform,
  execFileImpl = execFile,
  readdirSyncImpl = readdirSync,
  readFileSyncImpl = readFileSync,
  powerSupplyDir = '/sys/class/power_supply',
  timeout = 4000,
} = {}) {
  if (platform === 'linux') {
    return Promise.resolve(checkLinuxAcPower({ powerSupplyDir, readdirSyncImpl, readFileSyncImpl }));
  }

  return new Promise(resolve => {
    if (platform === 'win32') {
      execFileImpl(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', WIN_AC_STATUS_ENCODED],
        { encoding: 'utf8', windowsHide: true, timeout },
        (err, stdout) => {
          if (err) return resolve({ onAc: null, source: 'win32_error' });
          resolve({ onAc: parseAcPowerOutput('win32', stdout), source: 'win32_power_status' });
        },
      );
      return;
    }
    if (platform === 'darwin') {
      execFileImpl('pmset', ['-g', 'batt'], { encoding: 'utf8', timeout }, (err, stdout) => {
        if (err) return resolve({ onAc: null, source: 'darwin_error' });
        resolve({ onAc: parseAcPowerOutput('darwin', stdout), source: 'darwin_pmset' });
      });
      return;
    }
    resolve({ onAc: null, source: 'unsupported' });
  });
}

export function createWakeLock({
  platform = process.platform,
  spawnImpl = spawn,
  pid = process.pid,
  checkAcPowerImpl = checkAcPowerStatus,
  batteryPollMs = 30_000,
  now = Date.now,
} = {}) {
  let child = null;
  let active = false;
  let disposed = false;
  let desiredActive = false;
  let acOnly = false;
  let lastOnAc = null;
  let lastPowerCheckAtMs = 0;
  let releasedForBattery = false;
  let powerTimer = null;
  let powerCheckInFlight = null;

  function stopPowerMonitor() {
    if (powerTimer) {
      clearInterval(powerTimer);
      powerTimer = null;
    }
  }

  function release() {
    const proc = child;
    child = null;
    active = false;
    if (!proc) return false;
    try {
      if (platform === 'win32' && proc.stdin && !proc.stdin.destroyed) {
        proc.stdin.end();
        const killTimer = setTimeout(() => {
          try { proc.kill(); } catch {}
        }, 1500);
        killTimer.unref?.();
      } else {
        proc.kill();
      }
    } catch {}
    return true;
  }

  function acquire() {
    if (disposed) return false;
    if (active && child) return true;
    const spec = buildWakeLockCommand({ platform, pid });
    try {
      const proc = spawnImpl(spec.command, spec.args, spec.options);
      if (!proc) return false;
      child = proc;
      active = true;
      proc.unref?.();
      proc.stdin?.on?.('error', () => {});
      proc.on?.('error', () => {
        if (child === proc) {
          child = null;
          active = false;
        }
      });
      proc.on?.('exit', () => {
        if (child === proc) {
          child = null;
          active = false;
        }
      });
      return true;
    } catch {
      child = null;
      active = false;
      return false;
    }
  }

  function applyPowerDecision(onAc) {
    lastOnAc = onAc;
    if (disposed || !desiredActive) {
      releasedForBattery = false;
      release();
      return false;
    }
    if (acOnly && onAc === false) {
      releasedForBattery = true;
      release();
      return false;
    }
    releasedForBattery = false;
    return acquire();
  }

  function refreshPowerState() {
    if (disposed || !desiredActive || !acOnly) return Promise.resolve(lastOnAc);
    if (powerCheckInFlight) return powerCheckInFlight;
    const p = Promise.resolve()
      .then(() => checkAcPowerImpl({ platform }))
      .then(res => {
        lastPowerCheckAtMs = now();
        const onAc = typeof res === 'boolean' ? res : (res?.onAc ?? null);
        applyPowerDecision(onAc);
        return onAc;
      })
      .catch(() => {
        lastPowerCheckAtMs = now();
        // Fail open if power status cannot be determined so desktops aren't broken.
        if (desiredActive && !disposed && lastOnAc !== false) {
          releasedForBattery = false;
          acquire();
        }
        return lastOnAc;
      })
      .finally(() => {
        if (powerCheckInFlight === p) powerCheckInFlight = null;
      });
    powerCheckInFlight = p;
    return p;
  }

  function startPowerMonitor() {
    if (powerTimer || disposed || batteryPollMs <= 0) return;
    powerTimer = setInterval(() => {
      if (!desiredActive || !acOnly || disposed) {
        stopPowerMonitor();
        return;
      }
      void refreshPowerState();
    }, batteryPollMs);
    powerTimer.unref?.();
  }

  function setActive(shouldBeActive, options = {}) {
    if (disposed) return false;
    desiredActive = Boolean(shouldBeActive);
    const nextAcOnly = Boolean(options?.acOnly);

    if (!desiredActive) {
      acOnly = nextAcOnly;
      releasedForBattery = false;
      stopPowerMonitor();
      return release();
    }

    const switchedToAcOnly = nextAcOnly && !acOnly;
    acOnly = nextAcOnly;

    if (!acOnly) {
      releasedForBattery = false;
      stopPowerMonitor();
      return acquire();
    }

    startPowerMonitor();
    const stale = !lastPowerCheckAtMs || now() - lastPowerCheckAtMs >= Math.min(batteryPollMs, 10_000);
    if (lastOnAc === false) {
      releasedForBattery = true;
      release();
      if (stale) void refreshPowerState();
      return false;
    }

    if (switchedToAcOnly || stale || lastOnAc === null) {
      void refreshPowerState();
      // If we already know we're on AC, acquire immediately; if unknown on first check,
      // wait for the fast async check so we don't briefly grab a wake lock on battery.
      if (lastOnAc === true) {
        releasedForBattery = false;
        return acquire();
      }
      return active;
    }

    releasedForBattery = false;
    return acquire();
  }

  function dispose() {
    disposed = true;
    desiredActive = false;
    releasedForBattery = false;
    stopPowerMonitor();
    release();
  }

  return {
    acquire,
    release,
    setActive,
    refreshPowerState,
    dispose,
    isActive: () => active,
    getStatus: () => ({
      active,
      desiredActive,
      acOnly,
      onAc: lastOnAc,
      releasedForBattery,
    }),
  };
}
