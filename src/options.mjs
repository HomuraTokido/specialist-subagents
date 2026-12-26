import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const flags = ['refineByAge', 'compactContext', 'windowsUserEnvironmentFallback'];

// Re-exported by presets.mjs so every reader accepts the same names.
export const KINDS = ['codex', 'grok', 'claude', 'antigravity', 'deepseek'];
export const LEVELS = ['standard', 'max'];

function validateRoles(roles) {
  if (!roles || typeof roles !== 'object' || Array.isArray(roles)) {
    throw new Error('preferences.json: roles must be an object keyed by registered role');
  }
  for (const [id, overrides] of Object.entries(roles)) {
    const at = 'preferences.json: roles.' + id;
    if (!id || ['__proto__', 'constructor', 'prototype'].includes(id)
        || !overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
      throw new Error(at + ' must be a role preference object');
    }
    for (const [key, value] of Object.entries(overrides)) {
      const field = at + '.' + key;
      switch (key) {
        case 'preferredBackend':
          if (!KINDS.includes(value)) throw new Error(field + ' must name a known backend');
          break;
        case 'preferredLevel':
          if (!LEVELS.includes(value)) throw new Error(field + ' must be standard or max');
          break;
        case 'backends':
          if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length
              || value.some(kind => !KINDS.includes(kind))) {
            throw new Error(field + ' must be a nonempty list of distinct known backends');
          }
          if (value.includes('deepseek') && value.at(-1) !== 'deepseek') {
            throw new Error(field + ': deepseek ends a fallback chain and must be last');
          }
          break;
        case 'skillLoop':
        case 'useSkill':
          if (typeof value !== 'boolean') throw new Error(field + ' must be true or false');
          break;
        default:
          throw new Error(field + ' is not an allowed role preference');
      }
    }
  }
}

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
    if (key === 'roles') {
      validateRoles(value);
      continue;
    }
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

export function rolePreferences(dir = root) {
  const values = path.resolve(dir) === path.resolve(root) ? defaults : readPreferences(dir);
  return values.roles ?? {};
}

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
