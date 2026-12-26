// A Windows watchdog can predate a user-level environment change. Resolve the
// missing key only for the installed Gemini CLI, never for the whole service.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { windowsUserEnvironmentFallbackEnabled } from './options.mjs';

function windowsUserKey(env) {
  if (!env.SystemRoot) return '';
  const reg = path.join(env.SystemRoot, 'System32', 'reg.exe');
  const result = spawnSync(reg, ['query', 'HKCU\\Environment', '/v', 'GEMINI_API_KEY'], {
    windowsHide: true, timeout: 1500, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (result.status !== 0) return '';
  return result.stdout.match(/^\s*GEMINI_API_KEY\s+REG_SZ\s+(\S+)\s*$/im)?.[1] ?? '';
}

export function agyEnv(bin, {
  env = process.env, platform = process.platform, home = os.homedir(), userKey = windowsUserKey,
} = {}) {
  if (!windowsUserEnvironmentFallbackEnabled(env)) return env;
  if (env.GEMINI_API_KEY?.trim() || platform !== 'win32' || env.SPECIALIST_NO_HOST_PATH === '1'
      || env.SPECIALIST_AGY_BIN !== undefined || env.GOOGLE_GEMINI_BASE_URL) return env;
  const installed = [path.join(home, '.local', 'bin', 'agy.exe'), path.join(home, 'AppData', 'Local', 'agy', 'bin', 'agy.exe')];
  const target = bin ?? installed.find((file) => fs.existsSync(file));
  if (!installed.includes(target)) return env;
  try {
    const file = path.join(home, '.gemini', 'antigravity-cli', 'settings.json');
    const settings = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (settings.modelProvider !== 'gemini') return env;
    const key = userKey(env)?.trim();
    return key ? { ...env, GEMINI_API_KEY: key } : env;
  } catch {
    // Let agy report the normal configuration error. Never print credentials.
    return env;
  }
}

export function geminiKeyAvailable() {
  return Boolean(agyEnv()?.GEMINI_API_KEY?.trim());
}
