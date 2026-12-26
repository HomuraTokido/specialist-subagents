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
  ], { cwd: root, encoding: 'utf8', timeout: 15000, windowsHide: true }).trim();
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
  pin();
  const clean = (stage) => assert.deepEqual(inspectSharedFiles(root), { base, issues: [] }, stage);
  clean('pinned');
  for (const file of ['extra.md', 'new/extra.md', 'src/extra.mjs']) write(file, 'additional file\n');
  clean('untracked');
  git('add', '.');
  clean('staged');
  git('commit', '-qm', 'Add downstream files');
  clean('committed');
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

it('[P-4] a tracked pin cannot disappear, name a ref or point to a missing commit', (t) => {
  const { root, git, write, pin } = repository(t);
  pin();
  const rejected = (reason) => {
    let result;
    try {
      result = inspectSharedFiles(root);
    } catch (error) {
      assert.ok(error instanceof Error);
      return;
    }
    assert.ok(result.issues.length > 0, reason);
  };
  fs.unlinkSync(path.join(root, 'PUBLIC_BASE'));
  rejected('missing tracked PUBLIC_BASE');
  for (const value of ['HEAD', 'f'.repeat(40)]) {
    write('PUBLIC_BASE', `${value}\n`);
    git('add', 'PUBLIC_BASE');
    git('commit', '-qm', 'Invalid pin fixture');
    rejected(value);
  }
});
