import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { grokBinary } from '../src/grok-binary.mjs';
import { grokBinary as modelBinary } from '../src/models.mjs';
import { detectEnvironment } from '../src/onboarding.mjs';
import { tempDir } from './lib/sandbox.mjs';

const windows = process.platform === 'win32';
const name = windows ? 'grok.exe' : 'grok';

function fixture(t) {
  const root = tempDir('ssa-grok-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'custom bin');
  const missing = path.join(root, 'absent');
  // Pin all other CLIs to missing files so discovery never launches a host lookup.
  const env = {
    HOME: home, USERPROFILE: home, PATH: bin,
    SPECIALIST_CODEX_JS: missing, SPECIALIST_CLAUDE_BIN: missing, SPECIALIST_AGY_BIN: missing,
  };
  function plant(dir, file = name) {
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, file);
    if (windows) {
      fs.copyFileSync(path.join(process.env.SystemRoot, 'System32', 'findstr.exe'), target, fs.constants.COPYFILE_EXCL);
    } else {
      fs.writeFileSync(target, '#!/bin/sh\necho GROK_FIXTURE_OK\n', { mode: 0o755, flag: 'wx' });
    }
    return target;
  }
  function expectBinary(input, expected) {
    assert.equal(grokBinary(input), expected);
    assert.equal(modelBinary(input, home), expected);
    const detected = detectEnvironment({ env: input, runtimePath: missing });
    assert.deepEqual(detected.subscriptionClis, expected ? ['grok'] : []);
  }
  return { root, home, bin, env, plant, expectBinary };
}

it('[W-2] Grok discovery uses PATH alone unless host lookup is disabled', (t) => {
  const { env, bin, plant, expectBinary } = fixture(t);
  const found = plant(bin);
  expectBinary(env, found);
  expectBinary({ ...env, SPECIALIST_NO_HOST_PATH: '1' }, null);
  if (windows) {
    const { PATH, ...rest } = env;
    expectBinary({ ...rest, Path: '"' + PATH + '"' }, found);
  }
});

it('[W-2] the resolved PATH fixture runs directly without a shell', (t) => {
  const { bin, env, plant } = fixture(t);
  const target = plant(bin);
  const resolved = grokBinary(env);
  assert.equal(resolved, target, 'only launch the fixture created for this test');
  // The copied findstr reads only our input. No file arguments or host CLI lookup.
  const result = spawnSync(resolved, windows ? ['/L', '/X', 'GROK_FIXTURE_OK'] : [], {
    cwd: bin, env, shell: false, windowsHide: true, timeout: 5000,
    encoding: 'utf8', input: windows ? 'ignored\r\nGROK_FIXTURE_OK\r\n' : undefined,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'GROK_FIXTURE_OK');
});

it('[W-2] the home install wins over PATH and a valid pin wins over both', (t) => {
  const { root, home, env, bin, plant, expectBinary } = fixture(t);
  plant(bin);
  const local = plant(path.join(home, '.grok', 'bin'));
  const pin = plant(path.join(root, 'pinned'), windows ? 'custom.ExE' : 'custom');
  for (const value of ['0', '1']) {
    const input = { ...env, SPECIALIST_NO_HOST_PATH: value };
    expectBinary(input, local);
    expectBinary({ ...input, SPECIALIST_GROK_BIN: ' ' + pin + ' ' }, pin);
  }
  const other = path.join(root, 'other');
  const injected = plant(path.join(other, '.grok', 'bin'));
  assert.equal(modelBinary(env, other), injected);
});

it('[W-2] an invalid Grok pin blocks both home and PATH fallback', (t) => {
  const { root, home, env, bin, plant, expectBinary } = fixture(t);
  plant(bin);
  plant(path.join(home, '.grok', 'bin'));
  const text = path.join(root, 'foo.txt');
  fs.writeFileSync(text, 'ordinary text', { mode: 0o644 });
  const directory = path.join(root, 'directory.exe');
  fs.mkdirSync(directory);
  for (const pin of ['', '   ', path.join(root, 'missing.exe'), directory, text]) {
    expectBinary({ ...env, SPECIALIST_GROK_BIN: pin }, null);
  }
});

it('[W-2] Grok skips directories and non-executable PATH candidates', (t) => {
  const { root, home, env, bin, plant, expectBinary } = fixture(t);
  fs.mkdirSync(path.join(home, '.grok', 'bin', name), { recursive: true });
  fs.mkdirSync(path.join(bin, name), { recursive: true });
  const invalid = path.join(root, 'invalid');
  if (windows) plant(invalid, 'grok.cmd');
  else fs.chmodSync(plant(invalid), 0o644);
  const search = [bin, invalid];
  expectBinary({ ...env, PATH: search.join(path.delimiter) }, null);
  const last = path.join(root, 'last');
  const found = plant(last);
  expectBinary({ ...env, PATH: [...search, last].join(path.delimiter) }, found);
});

it('[W-2] Grok never discovers a workspace file via an empty or relative PATH entry', (t) => {
  const { root, env, plant, expectBinary } = fixture(t);
  plant(root);
  const cwd = process.cwd();
  try {
    process.chdir(root);
    expectBinary({ ...env, PATH: ['', '.', ''].join(path.delimiter) }, null);
  } finally {
    process.chdir(cwd);
  }
});
