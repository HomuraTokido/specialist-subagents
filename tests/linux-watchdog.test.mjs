import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { REPO, tempDir } from './lib/sandbox.mjs';

// Exercise unit rendering and failure recovery without talking to a service manager.
if (process.platform === 'linux') it('[G-2] watchdog install quotes paths and preserves a working unit on failure', (t) => {
  const home = tempDir('ssa-systemd-');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const tools = path.join(home, 'repo with 50% spaces', 'tools');
  const bin = path.join(home, 'node bin');
  fs.mkdirSync(tools, { recursive: true });
  fs.mkdirSync(bin);
  const script = 'install-watchdog-linux.sh';
  fs.copyFileSync(path.join(REPO, 'tools', script), path.join(tools, script));
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o700 });
  stub('npm', 'echo /test');
  stub('node', 'exit 99');
  stub('systemctl', 'echo "$*" >> "$HOME/calls"');
  stub('systemd-analyze', 'test "$1" = --user && test "$2" = verify && test -s "$3"');
  const env = { HOME: home, PATH: bin + ':/usr/bin:/bin', HTTPS_PROXY: 'https://example.invalid/a%20b' };
  const install = (...args) => spawnSync('/bin/bash', [script, ...args], {
    cwd: tools, env, encoding: 'utf8', timeout: 15000,
  });
  const target = path.join(home, '.config/systemd/user/specialist-subagents-watchdog.service');
  assert.match(install().stdout, /Usage/);
  assert.equal(install('--install', 'extra').status, 2);
  assert.ok(!fs.existsSync(target));
  const result = install('--install');
  assert.equal(result.status, 0, result.stderr);
  const unit = fs.readFileSync(target, 'utf8');
  assert.match(unit, /ExecStart="[^"]+node bin\/node" "[^"]+repo with 50%% spaces\/tools\/watchdog\.mjs"/);
  assert.match(unit, /Environment="HTTPS_PROXY=https:\/\/example.invalid\/a%%20b"/);
  assert.equal(fs.statSync(target).mode & 0o077, 0);
  const calls = () => fs.readFileSync(path.join(home, 'calls'), 'utf8');
  const first = calls();
  assert.match(first, /--user restart specialist-subagents-watchdog/);
  stub('systemd-analyze', 'exit 1');
  env.HTTPS_PROXY = 'https://example.invalid/different';
  assert.equal(install('--install').status, 1);
  assert.equal(fs.readFileSync(target, 'utf8'), unit);
  assert.equal(calls(), first);
});
