// Process helpers shared by the ledger (store.mjs), the executor (exec.mjs) and the daemon.
// One place, so "is this pid alive" has one answer everywhere and "kill this seat" always means the
// whole tree, not just the runner script.

import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';

// Does a process with this pid exist? EPERM means it exists but belongs to someone we may not
// signal, which is still "alive". store.reconcileRunning used to read any error as "dead" while the
// daemon's own check read EPERM as "alive", so the same pid got two verdicts (2026-09-30 review).
// A recycled pid also reads as alive. Use runtimeIdentity to check the launch window.
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// Linux ps lstart combines a whole-second boot time and whole elapsed
// seconds. Comparing it with a millisecond spawn window can reject a living
// worker. Compare the kernel start tick on the same boot instead. Keep the
// machine's raw boot ID out of seat events.
function linuxBirth(pid) {
  if (process.platform !== 'linux' || !Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    // comm (field 2) can contain spaces and parentheses. Fields after
    // its closing parenthesis start at field 3, so field 22 is index 19.
    const end = stat.lastIndexOf(')');
    const ticks = stat.slice(end + 1).trim().split(/\s+/)[19];
    if (!boot || end < 0 || !/^\d+$/.test(ticks)) return null;
    return createHash('sha256').update(`${boot}:${pid}:${ticks}`).digest('hex');
  } catch { return null; }
}

export function workerStart(pid, earliest) {
  const latest = Date.now();
  const birth = linuxBirth(pid);
  return { pid, earliest, latest, ...(birth ? { birth } : {}) };
}

const queryProcess = promisify(execFile);
const queryOptions = { shell: false, windowsHide: true, timeout: 5000, maxBuffer: 1024, encoding: 'utf8' };
const startTimeCommand = `& {
  param([int]$targetId)
  $ErrorActionPreference = 'Stop'
  $p = [System.Diagnostics.Process]::GetProcessById($targetId)
  try { [Console]::WriteLine(([System.DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()) }
  finally { $p.Dispose() }
}`;

// LC_ALL=C, TZ=UTC0: "Wed Jun  4 11:22:33 2025". Round-trip to reject a
// mismatched weekday, invalid fields or a date silently normalized by Date.
function parseStartTime(text) {
  const fields = /^([A-Z][a-z]{2}) ([A-Z][a-z]{2}) +([0-9]{1,2}) ([0-9]{2}:[0-9]{2}:[0-9]{2}) ([0-9]{4})$/.exec(text);
  if (!fields) return null;
  const [, weekday, month, day, time, year] = fields;
  const utc = `${weekday}, ${day.padStart(2, '0')} ${month} ${year} ${time} GMT`;
  const date = new Date(utc);
  return date.toUTCString() === utc ? date.getTime() : null;
}

async function processStartTime(pid) {
  if (process.platform === 'win32') {
    const root = process.env.SystemRoot;
    if (!root || !/^[A-Za-z]:[\\/]/.test(root)) return null;
    const exe = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const { stdout } = await queryProcess(exe, [
      '-NoProfile', '-NonInteractive', '-Command', startTimeCommand, String(pid),
    ], { ...queryOptions, env: { SystemRoot: root, WINDIR: root } });
    const text = stdout.trim();
    return /^[0-9]+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : null;
  }
  const { stdout } = await queryProcess('/bin/ps', ['-p', String(pid), '-o', 'lstart='], {
    ...queryOptions, env: { LC_ALL: 'C', TZ: 'UTC0' },
  });
  return parseStartTime(stdout.trim());
}

// A pid may disappear during the query. If it still exists but its start time
// cannot be established, callers cannot safely attribute it to the old runtime.
export async function runtimeIdentity(pid, { earliest, latest, birth } = {}, probe = processStartTime) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) return 'unknown';
  if (!pidAlive(pid)) return 'gone';
  if (birth !== undefined) {
    if (typeof birth !== 'string' || !/^[0-9a-f]{64}$/.test(birth)) return 'unknown';
    const observed = linuxBirth(pid);
    if (!pidAlive(pid)) return 'gone';
    if (!observed) return 'unknown';
    return observed === birth ? 'same' : 'gone';
  }
  if (!Number.isFinite(latest) || latest <= 0) return 'unknown';
  if (earliest !== undefined && (!Number.isFinite(earliest) || earliest > latest)) return 'unknown';

  let started;
  try {
    started = await probe(pid);
  } catch (error) {
    // A cold PowerShell startup can exhaust the first five-second probe
    // under load. Retry a timed-out query once, never a permission failure.
    if (!pidAlive(pid)) return 'gone';
    if (error?.killed !== true && error?.code !== 'ETIMEDOUT') return 'unknown';
    try { started = await probe(pid); } catch { started = null; }
  }
  if (!pidAlive(pid)) return 'gone';
  if (started === null || started <= 0) return 'unknown';
  const outside = Math.max(0, started - latest, (earliest ?? started) - started);
  // Legacy Linux rows lack a kernel token. Two independently truncated
  // seconds can overlap the recorded window. Keep the slot, but never
  // signal a process based on an ambiguous match.
  if (process.platform === 'linux' && started < earliest && outside >= 1000 && outside < 2000) return 'unknown';
  // ps reports whole seconds. Windows returns milliseconds.
  return outside === 0 || (process.platform !== 'win32' && outside < 1000) ? 'same' : 'gone';
}

// Kill a runtime and everything it started. A seat's runtime is a node runner that starts the real
// work (codex, claude, a bash tool and whatever that runs) as grandchildren, so killing the pid alone
// leaves them running. Windows: taskkill /T walks the tree; stdio is ignored because a piped child
// dies with EPERM on this host (see exec.mjs). POSIX: the runtime was started as its own process
// group leader (exec.mjs passes detached only there), so the negative pid signals the whole group.
// Returns { ok, alreadyGone, detail }: ok means the tree is now gone (or was), detail says why not.
export async function killTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return { ok: false, alreadyGone: false, detail: `没有可用的 pid（${pid}）` };
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };
      let child;
      try {
        child = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } catch (err) {
        return done({ ok: false, alreadyGone: false, detail: `taskkill 退出码 ${err?.message ?? '未知'}` });
      }
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
        done({ ok: false, alreadyGone: false, detail: 'taskkill 超时（15s）' });
      }, 15000);
      timer.unref?.();
      child.on('error', (err) => {
        if (!pidAlive(pid)) return done({ ok: true, alreadyGone: true, detail: '' });
        done({ ok: false, alreadyGone: false, detail: `taskkill 退出码 ${err?.message ?? '未知'}` });
      });
      child.on('close', (code) => {
        if (code === 0) return done({ ok: true, alreadyGone: false, detail: '' });
        // taskkill exits 128 when there is no such process.
        if (code === 128 || !pidAlive(pid)) return done({ ok: true, alreadyGone: true, detail: '' });
        done({ ok: false, alreadyGone: false, detail: `taskkill 退出码 ${code ?? '未知'}` });
      });
    });
  }
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, 'SIGKILL');
      return { ok: true, alreadyGone: false, detail: '' };
    } catch (err) {
      if (err.code !== 'ESRCH') return { ok: false, alreadyGone: false, detail: err.message };
    }
  }
  return { ok: true, alreadyGone: true, detail: '' };
}
