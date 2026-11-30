// Git / Branch Guard: captures git branch & HEAD commit for workspacePaths at arm time
// and detects branch switches or new commits made while an armed task was waiting.

import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function normalizeWorkspacePath(raw) {
  if (typeof raw !== 'string') return '';
  let p = raw.trim();
  if (!p) return '';
  if (p.startsWith('file://')) {
    try {
      p = fileURLToPath(p);
    } catch {
      return '';
    }
  }
  return resolve(p);
}

export function parseGitPorcelainV2Branch(stdout) {
  const lines = String(stdout || '').split(/\r?\n/);
  let commit = '';
  let branch = '';
  for (const line of lines) {
    if (line.startsWith('# branch.oid ')) {
      commit = line.slice('# branch.oid '.length).trim();
    } else if (line.startsWith('# branch.head ')) {
      branch = line.slice('# branch.head '.length).trim();
    }
    if (commit && branch) break;
  }
  if (!commit && !branch) return null;
  return { branch, commit };
}

function runGitCmd(args, { execFileImpl, timeout }) {
  return new Promise(resolvePromise => {
    execFileImpl(
      'git',
      args,
      { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 64 * 1024 },
      (err, stdout) => {
        if (err) {
          resolvePromise(null);
          return;
        }
        resolvePromise(String(stdout || '').trim());
      },
    );
  });
}

export async function inspectGitPath(rawPath, { execFileImpl = execFile, existsSyncImpl = existsSync, statSyncImpl = statSync, timeout = 2500 } = {}) {
  const normalized = normalizeWorkspacePath(rawPath);
  if (!normalized) return null;

  let targetDir = normalized;
  try {
    if (!existsSyncImpl(targetDir)) return null;
    const st = statSyncImpl(targetDir);
    if (!st.isDirectory()) targetDir = dirname(targetDir);
  } catch {
    return null;
  }

  // Read only .git/HEAD and its target ref (O(1), never scans working tree files or hits maxBuffer).
  const [symBranch, headCommit] = await Promise.all([
    runGitCmd(['-C', targetDir, 'symbolic-ref', '--short', 'HEAD'], { execFileImpl, timeout }),
    runGitCmd(['-C', targetDir, 'rev-parse', '--verify', 'HEAD'], { execFileImpl, timeout }),
  ]);

  if (!symBranch && !headCommit) return null;
  return {
    path: targetDir,
    branch: symBranch || '(detached)',
    commit: headCommit || '(initial)',
  };
}

export async function captureGitBaseline(workspacePaths = [], options = {}) {
  if (!Array.isArray(workspacePaths) || workspacePaths.length === 0) return [];
  const uniquePaths = [];
  const seen = new Set();
  for (const raw of workspacePaths) {
    const p = normalizeWorkspacePath(raw);
    if (!p) continue;
    const key = process.platform === 'win32' ? p.toLowerCase() : p;
    if (seen.has(key)) continue;
    seen.add(key);
    uniquePaths.push(p);
    if (uniquePaths.length >= 5) break;
  }

  const results = [];
  for (const p of uniquePaths) {
    const info = await inspectGitPath(p, options);
    if (info) results.push(info);
  }
  return results;
}

export async function checkGitBaselineChanged(baseline = [], options = {}) {
  if (!Array.isArray(baseline) || baseline.length === 0) {
    return { changed: false };
  }

  for (const entry of baseline) {
    if (!entry?.path) continue;
    const current = await inspectGitPath(entry.path, options);
    if (!current) continue;
    const branchChanged = Boolean(entry.branch && current.branch && current.branch !== entry.branch);
    const commitChanged = Boolean(entry.commit && current.commit && current.commit !== entry.commit);
    if (branchChanged || commitChanged) {
      return {
        changed: true,
        path: entry.path,
        reason: branchChanged ? 'branch_changed' : 'new_commits',
        oldBranch: entry.branch,
        newBranch: current.branch,
        oldCommit: entry.commit,
        newCommit: current.commit,
      };
    }
  }

  return { changed: false };
}
