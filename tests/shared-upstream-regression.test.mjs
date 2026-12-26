import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { inspectSharedFiles } from './lib/shared-upstream.mjs';

const workflow = '.github/workflows/tests.yml';
const source = 'src/main.mjs';
const readme = 'Public project\n';

function repository(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ssa-upstream-'));
  const root = path.join(temp, 'repo');
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  fs.mkdirSync(root);

  // Isolate both fixture commands and Git children launched by the inspector.
  const inherited = Object.entries(process.env).filter(([key]) => /^GIT_/i.test(key));
  const isolated = {
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(temp, 'empty-config'),
    GIT_CEILING_DIRECTORIES: temp, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '',
    GIT_NO_LAZY_FETCH: '1',
  };
  t.after(() => {
    for (const key of Object.keys(isolated)) delete process.env[key];
    for (const [key, value] of inherited) process.env[key] = value;
  });
  for (const [key] of inherited) delete process.env[key];
  Object.assign(process.env, isolated);

  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'protocol.allow=never',
    '-c', `core.hooksPath=${path.join(temp, 'no-hooks')}`, '-c', 'core.autocrlf=false',
    ...args,
  ], { cwd: root, encoding: 'utf8', timeout: 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (file, text) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  };
  git('init', '-q', '--template=', '--object-format=sha1');
  write('README.md', readme);
  write(workflow, 'name: tests\n');
  write(source, 'export const value = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'Public baseline');
  const base = git('rev-parse', 'HEAD');
  const pin = () => {
    write('PUBLIC_BASE', `${base}\n`);
    git('add', 'PUBLIC_BASE');
    git('commit', '-qm', 'Pin public baseline');
  };
  return { root, git, write, base, pin };
}

it('[P-4] an independent project needs no pin and new paths are allowed at every Git stage', (t) => {
  const { root, git, write, base, pin } = repository(t);
  assert.deepEqual(inspectSharedFiles(root), { base: null, issues: [] });
  const clean = (stage) => assert.deepEqual(inspectSharedFiles(root), { base, issues: [] }, stage);
  write('PUBLIC_BASE', `${base}\n`);
  clean('first pin before staging');
  git('add', 'PUBLIC_BASE');
  clean('first pin staged');
  pin();
  clean('pinned');
  for (const file of ['extra.md', 'new/extra.md', 'src/extra.mjs']) write(file, 'additional file\n');
  clean('untracked');
  git('add', '.');
  clean('staged');
  git('commit', '-qm', 'Add downstream files');
  clean('committed');
});

it('[P-4] a tracked pin must remain a regular index entry matching the working copy', (t) => {
  const { root, git, write, base, pin } = repository(t);
  // Both revisions are public ancestors with the same tree. Only the pin differs.
  git('commit', '--allow-empty', '-qm', 'Another public revision');
  const newer = git('rev-parse', 'HEAD');
  pin();
  const inspect = () => inspectSharedFiles(root);
  assert.deepEqual(inspect(), { base, issues: [] });

  git('rm', '--cached', '--', 'PUBLIC_BASE');
  assert.throws(inspect, /PUBLIC_BASE.*index/i);
  git('add', 'PUBLIC_BASE');
  write('PUBLIC_BASE', `${newer}\n`);
  assert.throws(inspect, /PUBLIC_BASE.*index/i);
  git('add', 'PUBLIC_BASE');
  assert.deepEqual(inspect(), { base: newer, issues: [] });
  write('PUBLIC_BASE', `${base}\n`);
  assert.throws(inspect, /PUBLIC_BASE.*index/i);

  // Use the original bytes but stage a link, including on hosts without symlink privileges.
  const blob = git('rev-parse', 'HEAD:PUBLIC_BASE');
  git('update-index', '--cacheinfo', `120000,${blob},PUBLIC_BASE`);
  assert.throws(inspect, /PUBLIC_BASE.*regular/i);
});

it('[P-4] a downstream commit cannot become the baseline for its own public file edits', (t) => {
  const { root, git, write, pin } = repository(t);
  pin();
  write('README.md', 'Downstream replacement\n');
  git('add', 'README.md');
  git('commit', '-qm', 'Change a protected path while keeping the pin');
  write('PUBLIC_BASE', `${git('rev-parse', 'HEAD')}\n`);
  git('add', 'PUBLIC_BASE');
  assert.throws(() => inspectSharedFiles(root), /PUBLIC_BASE.*contains PUBLIC_BASE/);
});

it('[P-4] deleting the pin cannot turn downstream history into an upstream baseline', (t) => {
  const { root, git, write, base, pin } = repository(t);
  pin();
  git('rm', '--', 'PUBLIC_BASE');
  write('README.md', 'Downstream replacement\n');
  git('add', 'README.md');
  git('commit', '-qm', 'Drop the pin and edit a protected file');
  const deletion = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-qm', 'Later downstream commit');
  const successor = git('rev-parse', 'HEAD');

  const inspect = () => inspectSharedFiles(root);
  const rejectPin = (id) => {
    write('PUBLIC_BASE', `${id}\n`);
    git('add', 'PUBLIC_BASE');
    assert.throws(inspect, /PUBLIC_BASE.*history/);
  };
  rejectPin(deletion);
  rejectPin(successor);
  git('commit', '-qm', 'Record the invalid pin on the downstream branch');

  // The independent branch stays clean until the marked history enters through the second parent.
  git('checkout', '-q', '--detach', base);
  assert.deepEqual(inspect(), { base: null, issues: [] });
  git('merge', '--no-ff', '--no-commit', successor);
  assert.throws(inspect, /Missing PUBLIC_BASE/);
  git('commit', '-qm', 'Merge history with a deleted pin');
  assert.throws(inspect, /Missing PUBLIC_BASE/);
  rejectPin(git('rev-parse', 'HEAD'));
});

it('[P-4] an unavailable local upstream cannot silently disable paired checks', (t) => {
  const { root, git, base, pin } = repository(t);
  pin();
  const inspect = () => inspectSharedFiles(root);
  git('config', '--local', 'remote.upstream.url', 'https://example.invalid/upstream.git');
  assert.deepEqual(inspect(), { base, issues: [] });

  const paired = path.join(path.dirname(root), 'paired');
  git('worktree', 'add', '-q', '--detach', paired, base);
  git('config', '--local', 'remote.upstream.url', paired);
  assert.deepEqual(inspect(), { base, issues: [] });
  git('worktree', 'remove', paired);
  const unavailable = () => assert.throws(inspect, (error) =>
    /PUBLIC_BASE.*local upstream/.test(error.message) && !error.message.includes(paired));
  unavailable();
  fs.writeFileSync(paired, 'not a directory\n');
  unavailable();
});

it('[P-4] an unmerged side commit becomes eligible during merge --no-commit', (t) => {
  const { root, git, write, base, pin } = repository(t);
  // Identical trees keep the ancestry check independent of file comparisons.
  git('commit', '--allow-empty', '-qm', 'Public update');
  const update = git('rev-parse', 'HEAD');
  git('checkout', '-q', '--detach', base);
  pin();
  const stage = (id) => {
    write('PUBLIC_BASE', `${id}\n`);
    git('add', 'PUBLIC_BASE');
  };
  stage(update);
  assert.throws(() => inspectSharedFiles(root), /PUBLIC_BASE.*history/);

  stage(base);
  git('merge', '--no-ff', '--no-commit', update);
  stage(update);
  assert.deepEqual(inspectSharedFiles(root), { base: update, issues: [] });
  git('commit', '-qm', 'Import public update');
  assert.deepEqual(inspectSharedFiles(root), { base: update, issues: [] });
});

it('[P-4] all upstream paths are protected in the working tree, index and committed tree', (t) => {
  const { root, git, write, base, pin } = repository(t);
  pin();
  const conflict = (file, change) => {
    const { issues } = inspectSharedFiles(root);
    assert.ok(issues.some(issue => issue.replaceAll('\\', '/').includes(file)), `${change}: ${file} (${issues.join(', ')})`);
  };

  write(workflow, 'name: changed workflow\n');
  conflict(workflow, 'edited workflow');
  fs.unlinkSync(path.join(root, workflow));
  conflict(workflow, 'deleted workflow');
  fs.mkdirSync(path.join(root, workflow));
  conflict(workflow, 'file replaced by a directory');
  fs.rmdirSync(path.join(root, workflow));
  git('restore', '--', workflow);

  git('mv', source, 'src/renamed.mjs');
  conflict(source, 'renamed source');
  git('mv', 'src/renamed.mjs', source);
  // Index mode changes also work on filesystems that lack a working-tree executable bit.
  git('update-index', '--chmod=+x', '--', source);
  conflict(source, 'executable bit only');
  git('update-index', '--chmod=-x', '--', source);
  assert.deepEqual(inspectSharedFiles(root), { base, issues: [] });

  write('README.md', 'Downstream documentation\n');
  conflict('README.md', 'working tree only');
  git('add', 'README.md');
  write('README.md', readme);
  conflict('README.md', 'index only with original working copy');
  git('restore', '--', 'README.md');
  git('commit', '-qm', 'Change upstream documentation');
  conflict('README.md', 'committed change with clean working tree');
});

it('[P-4] a tracked pin must remain present and name an available commit by full ID', (t) => {
  const { root, git, write, base, pin } = repository(t);
  pin();
  const rejected = (reason) => {
    let result;
    try {
      result = inspectSharedFiles(root);
    } catch (error) {
      assert.match(error.message, /PUBLIC_BASE/);
      return;
    }
    assert.ok(result.issues.length > 0, reason);
  };
  fs.unlinkSync(path.join(root, 'PUBLIC_BASE'));
  rejected('missing tracked PUBLIC_BASE');
  for (const value of ['HEAD', base.slice(0, 12), git('rev-parse', 'HEAD:README.md'), 'f'.repeat(40)]) {
    write('PUBLIC_BASE', `${value}\n`);
    git('add', 'PUBLIC_BASE');
    git('commit', '-qm', 'Invalid pin fixture');
    rejected(value);
  }
});
