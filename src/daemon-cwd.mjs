// Only structured working directories cross the OS boundary. Free text, including
// examples of commands and the task itself, is always the caller's text.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const windowsAbsolute = /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i;

export function daemonCwd(cwd) {
  const target = process.env.SPECIALIST_SUBAGENTS_DAEMON_PLATFORM;
  if (cwd == null || cwd === '' || !target || target === process.platform) return cwd;
  if (target !== 'win32' || process.platform !== 'linux' || !/microsoft.*wsl2/i.test(os.release())) {
    throw new Error('Cross-OS cwd conversion requires a WSL2 MCP client and a win32 daemon.');
  }
  if (typeof cwd !== 'string' || /[\0\r\n]/.test(cwd)) throw new Error('cwd must be a single absolute path.');
  if (windowsAbsolute.test(cwd)) return cwd;
  if (!path.posix.isAbsolute(cwd) || cwd.includes('\\')) {
    throw new Error('Expected an absolute WSL directory or Windows path for cwd.');
  }

  // Resolve aliases in Linux before mapping the drive. A missing directory may
  // still have a seat in the roster, so allow the daemon to decide its validity.
  let source = cwd;
  try {
    source = fs.realpathSync.native(cwd);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let converted;
  try {
    converted = execFileSync('/usr/bin/wslpath', ['-w', source], {
      encoding: 'utf8', timeout: 3000, maxBuffer: 128 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    }).replace(/\r?\n$/, '');
  } catch {
    throw new Error('Could not translate cwd with wslpath -w. Check the WSL mount and its Windows path.');
  }
  if (!windowsAbsolute.test(converted) || /[\0\r\n]/.test(converted)) {
    throw new Error('wslpath did not return one absolute Windows directory.');
  }
  return converted;
}

// Windows drive paths are normally case-insensitive. A WSL share still has
// Linux directory semantics below its distribution name.
export function windowsDirectoryKey(real) {
  const share = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)(\\.*)?$/i.exec(real);
  return share ? '\\\\wsl.localhost\\' + share[1].toLowerCase() + (share[2] || '') : real.toLowerCase();
}
