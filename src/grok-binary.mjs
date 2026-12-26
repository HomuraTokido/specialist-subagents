import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const windows = process.platform === 'win32';
const name = windows ? 'grok.exe' : 'grok';

function executable(file) {
  if (windows && path.extname(file).toLowerCase() !== '.exe') return false;
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (!windows) fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Resolve once to an absolute path so spawn cannot look up a different binary by name.
export function grokBinary(env = process.env, home = (windows && env.USERPROFILE) || env.HOME || os.homedir()) {
  if (Object.hasOwn(env, 'SPECIALIST_GROK_BIN')) {
    const pin = env.SPECIALIST_GROK_BIN;
    if (typeof pin !== 'string' || !pin.trim()) return null;
    const file = path.resolve(pin.trim());
    return executable(file) ? file : null;
  }
  const local = path.resolve(home, '.grok', 'bin', name);
  if (executable(local)) return local;
  if (env.SPECIALIST_NO_HOST_PATH === '1') return null;

  // where.exe also searches the working directory. Only consider explicit PATH
  // directories, never empty entries or paths relative to the task's workspace.
  const searchPath = env.PATH ?? (windows ? env.Path : undefined);
  for (const entry of (searchPath ?? '').split(path.delimiter)) {
    const dir = windows ? entry.trim().replace(/^"(.*)"$/, '$1') : entry;
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, name);
    if (executable(file)) return file;
  }
  return null;
}
