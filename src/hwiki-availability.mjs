import fs from 'node:fs';
import path from 'node:path';

const windows = process.platform === 'win32';
const names = windows ? ['hwiki.exe', 'hwiki.cmd', 'hwiki.bat'] : ['hwiki'];

// Routing only needs to know whether the CLI is present. Never run a PATH
// candidate or include its location in the plan.
export function hwikiAvailable(env = process.env, cwd = process.cwd()) {
  if (env.SPECIALIST_NO_HOST_PATH === '1') return false;
  const search = env.PATH ?? (windows ? env.Path : undefined);
  for (const entry of (search ?? '').split(path.delimiter)) {
    const dir = windows ? entry.trim().replace(/^"(.*)"$/, '$1') : entry;
    // On Windows a rooted path can still depend on the current drive. Only
    // drive-qualified directories are eligible, excluding UNC and device paths.
    if (windows ? !/^[a-z]:[\\/]/i.test(dir) : !dir.startsWith('/') || dir.startsWith('//')) continue;
    if (!path.relative(cwd, dir)) continue;
    try {
      const resolved = fs.realpathSync.native(dir);
      if (!path.relative(cwd, resolved) || resolved.startsWith('\\\\')) continue;
    } catch {
      continue;
    }
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        if (!fs.statSync(file).isFile()) continue;
        if (!windows) fs.accessSync(file, fs.constants.X_OK);
        return true;
      } catch {
        // Missing or inaccessible candidates do not block later PATH entries.
      }
    }
  }
  return false;
}
