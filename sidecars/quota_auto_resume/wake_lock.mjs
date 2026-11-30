// OS Wake Lock (Keep Awake) helper while active 5-hour quota tasks are waiting.
// - Windows: SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) via hidden PowerShell helper
// - macOS:   caffeinate -i -w <pid>
// - Linux:   systemd-inhibit --what=idle ... sleep infinity

import { spawn } from 'node:child_process';

const WIN_WAKE_LOCK_PS = [
  "Add-Type -Namespace QAR -Name Power -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint esFlags);'",
  '[void][QAR.Power]::SetThreadExecutionState([uint32]2147483649)',
  'try { [void][Console]::In.ReadLine() } finally { [void][QAR.Power]::SetThreadExecutionState([uint32]2147483648) }',
].join('\n');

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

export function createWakeLock({ platform = process.platform, spawnImpl = spawn, pid = process.pid } = {}) {
  let child = null;
  let active = false;
  let disposed = false;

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

  function setActive(shouldBeActive) {
    if (shouldBeActive) return acquire();
    return release();
  }

  function dispose() {
    disposed = true;
    release();
  }

  return {
    acquire,
    release,
    setActive,
    dispose,
    isActive: () => active,
  };
}
