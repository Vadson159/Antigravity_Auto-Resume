// OS Wake Lock (Keep Awake) helper while active 5-hour quota tasks are waiting.
// Supports optional battery-aware mode ("AC power only") across Windows, macOS, and Linux.
// - Windows: Single long-lived PowerShell worker combining SetThreadExecutionState +
//            SystemEvents.PowerModeChanged + GetSystemPowerStatus (zero periodic process spawns!)
// - macOS:   caffeinate -i -w <pid> + pmset -g batt
// - Linux:   systemd-inhibit --what=idle ... sleep infinity + /sys/class/power_supply/*/online

import { execFile, spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT_WIN_SAFETY_INTERVAL_MS = 60_000;

export function buildWinWakeWorkerScript({ acOnly = false, safetyIntervalMs = DEFAULT_WIN_SAFETY_INTERVAL_MS } = {}) {
  const interval = Math.max(1000, Math.min(300_000, Math.round(Number(safetyIntervalMs) || DEFAULT_WIN_SAFETY_INTERVAL_MS)));
  const initFlag = acOnly ? '$true' : '$false';
  return [
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'using System.Threading;',
    'using Microsoft.Win32;',
    'public static class QarWakeWorker {',
    '  [StructLayout(LayoutKind.Sequential)]',
    '  public struct SPS { public byte AC; public byte Flag; public byte Pct; public byte SFlag; public int Life; public int Full; }',
    '  [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);',
    '  [DllImport("kernel32.dll")] public static extern bool GetSystemPowerStatus(out SPS s);',
    '  private static volatile bool _acOnly;',
    '  private static volatile bool _stopping;',
    '  private static int _forceEmit;',
    '  public static void Run(bool initialAcOnly, int safetyIntervalMs) {',
    '    _acOnly = initialAcOnly;',
    '    _stopping = false;',
    '    Interlocked.Exchange(ref _forceEmit, 1);',
    '    int lastOnAc = -2;',
    '    int lastLocked = -1;',
    '    var signal = new AutoResetEvent(false);',
    '    PowerModeChangedEventHandler onPower = (s, e) => { try { signal.Set(); } catch {} };',
    '    try { SystemEvents.PowerModeChanged += onPower; } catch {}',
    '    var stdinThread = new Thread(() => {',
    '      try {',
    '        string line;',
    '        while ((line = Console.In.ReadLine()) != null) {',
    '          string cmd = line.Trim().ToUpperInvariant();',
    '          if (cmd == "EXIT" || cmd == "QUIT") { _stopping = true; signal.Set(); return; }',
    '          if (cmd == "AC_ONLY=1") { _acOnly = true; Interlocked.Exchange(ref _forceEmit, 1); signal.Set(); }',
    '          else if (cmd == "AC_ONLY=0") { _acOnly = false; Interlocked.Exchange(ref _forceEmit, 1); signal.Set(); }',
    '          else if (cmd == "QUERY") { Interlocked.Exchange(ref _forceEmit, 1); signal.Set(); }',
    '        }',
    '      } catch {}',
    '      _stopping = true;',
    '      try { signal.Set(); } catch {}',
    '    });',
    '    stdinThread.IsBackground = true;',
    '    stdinThread.Start();',
    '    try {',
    '      while (!_stopping) {',
    '        SPS st;',
    '        int ac = GetSystemPowerStatus(out st) ? (int)st.AC : 255;',
    '        int onAc = (ac == 1) ? 1 : (ac == 0) ? 0 : -1;',
    '        bool hold = !_acOnly || onAc != 0;',
    '        int locked = hold ? 1 : 0;',
    '        bool force = Interlocked.Exchange(ref _forceEmit, 0) != 0;',
    '        if (locked != lastLocked || force) {',
    '          SetThreadExecutionState(hold ? 2147483649u : 2147483648u);',
    '        }',
    '        if (force || onAc != lastOnAc || locked != lastLocked) {',
    '          string pStr = onAc == 1 ? "ONLINE" : (onAc == 0 ? "OFFLINE" : "UNKNOWN");',
    '          Console.WriteLine("POWER:" + pStr + " LOCK:" + locked);',
    '          Console.Out.Flush();',
    '          lastOnAc = onAc;',
    '          lastLocked = locked;',
    '        }',
    '        if (_stopping) break;',
    '        signal.WaitOne(safetyIntervalMs);',
    '      }',
    '    } finally {',
    '      try { SystemEvents.PowerModeChanged -= onPower; } catch {}',
    '      try { SetThreadExecutionState(2147483648u); } catch {}',
    '      try { signal.Dispose(); } catch {}',
    '    }',
    '  }',
    '}',
    '"@',
    `[QarWakeWorker]::Run(${initFlag}, ${interval})`,
  ].join('\n');
}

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

/**
 * Parses a status line emitted by the long-lived Windows wake/power worker.
 * Example: `POWER:ONLINE LOCK:1` or `POWER:OFFLINE LOCK:0`.
 * @param {string} line
 * @returns {{ onAc: boolean | null, locked: boolean } | null}
 */
export function parseWinWorkerLine(line) {
  const m = /^POWER:(ONLINE|OFFLINE|UNKNOWN)\s+LOCK:(0|1)$/i.exec(String(line || '').trim());
  if (!m) return null;
  const p = m[1].toUpperCase();
  return {
    onAc: p === 'ONLINE' ? true : p === 'OFFLINE' ? false : null,
    locked: m[2] === '1',
  };
}

export function buildWakeLockCommand({
  platform = process.platform,
  pid = process.pid,
  acOnly = false,
  safetyIntervalMs = DEFAULT_WIN_SAFETY_INTERVAL_MS,
} = {}) {
  if (platform === 'win32') {
    const script = buildWinWakeWorkerScript({ acOnly, safetyIntervalMs });
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    return {
      command: 'powershell.exe',
      // -MTA is critical: PowerShell 5.1 defaults to STA, where .NET SystemEvents attaches
      // its hidden window to the main thread without spawning a message-pump thread, causing
      // WM_POWERBROADCAST (PowerModeChanged) to stall while blocked in WaitOne().
      args: ['-NoProfile', '-NonInteractive', '-MTA', '-EncodedCommand', encoded],
      options: {
        stdio: ['pipe', 'pipe', 'ignore'],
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
    const workerParsed = parseWinWorkerLine(lastLine);
    if (workerParsed) return workerParsed.onAc;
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

export function createWakeLock(options = {}) {
  const {
    platform = process.platform,
    spawnImpl = spawn,
    pid = process.pid,
    checkAcPowerImpl = checkAcPowerStatus,
    batteryPollMs = 30_000,
    now = Date.now,
    useWinEventWorker = undefined,
  } = options;

  // On Windows, default to the single long-lived PowerModeChanged + SetThreadExecutionState worker
  // (eliminating the 30s powershell.exe polling spawns) unless a test explicitly injects a custom checkAcPowerImpl.
  const hasCustomPowerCheck = Object.prototype.hasOwnProperty.call(options, 'checkAcPowerImpl')
    && checkAcPowerImpl !== checkAcPowerStatus;
  const winEventWorkerEnabled = useWinEventWorker !== undefined
    ? Boolean(useWinEventWorker && platform === 'win32')
    : (platform === 'win32' && !hasCustomPowerCheck);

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
  let stdoutBuf = '';
  let winConsecutiveFailures = 0;
  let winRetryAfterMs = 0;
  /** @type {Array<(onAc: boolean | null) => void>} */
  let pendingQueryResolvers = [];

  function resolvePendingQueries(onAc) {
    if (!pendingQueryResolvers.length) return;
    const list = pendingQueryResolvers;
    pendingQueryResolvers = [];
    for (const fn of list) {
      try { fn(onAc); } catch {}
    }
  }

  function stopPowerMonitor() {
    if (powerTimer) {
      clearInterval(powerTimer);
      powerTimer = null;
    }
  }

  function sendWinCommand(cmd) {
    if (platform !== 'win32' || !child?.stdin || child.stdin.destroyed) return false;
    try {
      if (typeof child.stdin.write === 'function') {
        child.stdin.write(`${cmd}\n`);
        return true;
      }
    } catch {}
    return false;
  }

  function handleWinStdoutChunk(chunk) {
    stdoutBuf += String(chunk || '');
    let nl;
    while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      const parsed = parseWinWorkerLine(line);
      if (!parsed) continue;
      winConsecutiveFailures = 0;
      winRetryAfterMs = 0;
      lastOnAc = parsed.onAc;
      lastPowerCheckAtMs = now();
      if (disposed || !desiredActive) {
        active = false;
        releasedForBattery = false;
      } else {
        active = parsed.locked;
        releasedForBattery = Boolean(acOnly && parsed.onAc === false && !parsed.locked);
      }
      resolvePendingQueries(lastOnAc);
    }
  }

  function release() {
    const proc = child;
    child = null;
    active = false;
    stdoutBuf = '';
    resolvePendingQueries(lastOnAc);
    if (!proc) return false;
    try {
      if (platform === 'win32' && proc.stdin && !proc.stdin.destroyed) {
        proc.stdin.end();
        const killTimer = setTimeout(() => {
          try { proc.kill(); } catch {}
        }, 1500);
        killTimer.unref?.();
        proc.once?.('exit', () => clearTimeout(killTimer));
      } else {
        proc.kill();
      }
    } catch {}
    return true;
  }

  function recordWinWorkerCrash() {
    if (!winEventWorkerEnabled || disposed || !desiredActive) return;
    winConsecutiveFailures = Math.min(10, winConsecutiveFailures + 1);
    const delayMs = Math.min(300_000, 30_000 * Math.pow(2, winConsecutiveFailures - 1));
    winRetryAfterMs = now() + delayMs;
  }

  function acquire(initialAcOnly = false) {
    if (disposed) return false;
    if (child) {
      if (winEventWorkerEnabled) {
        sendWinCommand(initialAcOnly ? 'AC_ONLY=1' : 'AC_ONLY=0');
        if (!initialAcOnly) {
          releasedForBattery = false;
          active = true;
        }
        return active;
      }
      if (active) return true;
    }
    if (winEventWorkerEnabled && winRetryAfterMs > 0 && now() < winRetryAfterMs) {
      return false;
    }

    const spec = buildWakeLockCommand({
      platform,
      pid,
      acOnly: winEventWorkerEnabled ? initialAcOnly : false,
    });
    try {
      const proc = spawnImpl(spec.command, spec.args, spec.options);
      if (!proc) return false;
      child = proc;
      stdoutBuf = '';
      // If starting in winEventWorker acOnly mode, wait for the worker's first POWER line
      // unless we already know we're on AC (prevents falsely reporting active while on battery).
      active = !(winEventWorkerEnabled && initialAcOnly && lastOnAc !== true);
      proc.unref?.();
      proc.stdin?.on?.('error', () => {});
      if (winEventWorkerEnabled && proc.stdout && typeof proc.stdout.on === 'function') {
        proc.stdout.on('data', chunk => {
          if (child === proc) handleWinStdoutChunk(chunk);
        });
        proc.stdout.on('error', () => {});
      }
      proc.on?.('error', () => {
        if (child === proc) {
          child = null;
          active = false;
          recordWinWorkerCrash();
          resolvePendingQueries(lastOnAc);
        }
      });
      proc.on?.('exit', () => {
        if (child === proc) {
          child = null;
          active = false;
          // release() clears child = null before terminating, so reaching this branch always
          // means an unexpected exit (crash, external signal kill, or broken stdin EOF).
          recordWinWorkerCrash();
          resolvePendingQueries(lastOnAc);
        }
      });
      return active;
    } catch {
      child = null;
      active = false;
      recordWinWorkerCrash();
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
    return acquire(false);
  }

  function refreshPowerState() {
    if (disposed || !desiredActive || !acOnly) return Promise.resolve(lastOnAc);

    if (winEventWorkerEnabled) {
      if (!child) acquire(true);
      if (!child?.stdout || typeof child.stdout.on !== 'function') {
        return Promise.resolve(lastOnAc);
      }
      return new Promise(resolve => {
        let settled = false;
        const done = val => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(val);
        };
        const timer = setTimeout(() => {
          pendingQueryResolvers = pendingQueryResolvers.filter(fn => fn !== done);
          done(lastOnAc);
        }, 6000);
        timer.unref?.();
        pendingQueryResolvers.push(done);
        sendWinCommand('QUERY');
      });
    }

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
          acquire(false);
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
    if (winEventWorkerEnabled) return; // Windows uses single event-driven worker instead of 30s spawns!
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

  function setActive(shouldBeActive, opts = {}) {
    if (disposed) return false;
    desiredActive = Boolean(shouldBeActive);
    const nextAcOnly = Boolean(opts?.acOnly);

    if (!desiredActive) {
      acOnly = nextAcOnly;
      releasedForBattery = false;
      winConsecutiveFailures = 0;
      winRetryAfterMs = 0;
      stopPowerMonitor();
      return release();
    }

    const switchedToAcOnly = nextAcOnly && !acOnly;
    const switchedFromAcOnly = !nextAcOnly && acOnly;
    acOnly = nextAcOnly;

    if (winEventWorkerEnabled) {
      stopPowerMonitor();
      if (!child) {
        return acquire(acOnly);
      }
      if (switchedToAcOnly) {
        sendWinCommand('AC_ONLY=1');
      } else if (switchedFromAcOnly) {
        releasedForBattery = false;
        active = true;
        sendWinCommand('AC_ONLY=0');
      }
      return active;
    }

    if (!acOnly) {
      releasedForBattery = false;
      stopPowerMonitor();
      return acquire(false);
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
      if (lastOnAc === true) {
        releasedForBattery = false;
        return acquire(false);
      }
      return active;
    }

    releasedForBattery = false;
    return acquire(false);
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
      mode: winEventWorkerEnabled ? 'win32_event_worker' : 'polled',
    }),
  };
}
