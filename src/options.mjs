import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const flags = ['refineByAge', 'compactContext', 'windowsUserEnvironmentFallback'];

function readPrompt(dir, relative) {
  const fail = () => new Error('preferences.json: codexSeatPrompt must name a non-empty text file under prompts/ in this checkout');
  if (typeof relative !== 'string') throw fail();
  const parts = relative.split('/');
  if (parts.length < 2 || parts[0] !== 'prompts') throw fail();
  let file = dir;
  for (const [index, part] of parts.entries()) {
    // Never let a prompt include escape the checkout via '..', a drive name or a link.
    if (!part || part === '.' || part === '..' || /[\\:\0]/.test(part)) throw fail();
    file = path.join(file, part);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat || !(index === parts.length - 1 ? stat.isFile() : stat.isDirectory())) throw fail();
  }
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim();
  if (!text || text.includes('\0')) throw fail();
  return text;
}

export function readPreferences(dir = root) {
  const file = path.join(dir, 'preferences.json');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return {};
  if (!stat.isFile()) throw new Error('preferences.json must be a regular file');
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  let values;
  try {
    values = JSON.parse(text);
  } catch {
    throw new Error('preferences.json: invalid JSON');
  }
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new Error('preferences.json must contain an object');
  }
  for (const [key, value] of Object.entries(values)) {
    if (key === 'codexSeatPrompt') continue;
    if (!flags.includes(key)) throw new Error('preferences.json: unknown option ' + key);
    if (typeof value !== 'boolean') throw new Error('preferences.json: ' + key + ' must be true or false');
  }
  if (Object.hasOwn(values, 'codexSeatPrompt')) {
    values.codexSeatPrompt = readPrompt(dir, values.codexSeatPrompt);
  }
  return values;
}

// File preferences are stable for the process lifetime. Explicit environment
// overrides are read on each call, including the environment passed to a child.
const defaults = readPreferences();
export const codexSeatPrompt = defaults.codexSeatPrompt;

function enabled(env, name, fallback) {
  const value = env[name]?.trim().toLowerCase();
  return value ? value === '1' || value === 'true' : fallback === true;
}

export const timeRefineEnabled = () =>
  enabled(process.env, 'SPECIALIST_SUBAGENTS_REFINE_BY_AGE', defaults.refineByAge);
export const compactContextEnabled = () =>
  enabled(process.env, 'SPECIALIST_SUBAGENTS_COMPACT_CONTEXT', defaults.compactContext);
export const windowsUserEnvironmentFallbackEnabled = (env = process.env) =>
  enabled(env, 'SPECIALIST_SUBAGENTS_WINDOWS_USER_ENVIRONMENT_FALLBACK', defaults.windowsUserEnvironmentFallback);
