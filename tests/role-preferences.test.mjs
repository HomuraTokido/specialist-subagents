import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { copyService, FAKE_CLAUDE, isolatedEnv, startService, tempDir } from './lib/sandbox.mjs';

function directory(t) {
  const root = tempDir('ssa-role-preferences-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return root;
}

function setRoles(root, roles) {
  fs.writeFileSync(path.join(root, 'preferences.json'), JSON.stringify({ roles }));
}

function withSkill(args) {
  const expected = [...args];
  const memory = expected.indexOf('{memory}');
  assert.equal(expected[memory - 1], '--append-system-prompt');
  expected.splice(memory - 1, 0, '--append-system-prompt', '{skill}');
  return expected;
}

it('[R-1] Product preferences reach the registry, settings and first read-only dispatch', async (t) => {
  const scratch = directory(t);
  const calls = path.join(scratch, 'claude.jsonl');
  const backends = ['claude', 'grok', 'antigravity', 'deepseek'];
  const product = { preferredBackend: 'claude', preferredLevel: 'standard', backends, skillLoop: true, useSkill: true };
  const shared = (root) => ['roles.json', 'presets.json'].map(file => fs.readFileSync(path.join(root, file), 'utf8'));
  let original;
  const service = await startService({
    env: { SPECIALIST_CLAUDE_BIN: FAKE_CLAUDE, FAKE_CLAUDE_CALLS: calls, FAKE_CLAUDE_MODE_FILE: '', FAKE_BRAIN_LOG: '' },
    prepare(root) {
      original = shared(root);
      setRoles(root, { product });
    },
  });
  try {
    const base = JSON.parse(original[0]).product;
    assert.equal(base.skill_loop, false);
    assert.ok(!base.spawn.args.includes('{skill}'));
    assert.equal(JSON.parse(original[1]).best.product.kind, 'codex');

    const roles = await service.call('GET', '/roles');
    assert.equal(roles.status, 200, roles.text);
    const effective = roles.json.find(role => role.id === 'product');
    assert.deepEqual(effective.grant, ['read']);
    assert.deepEqual(effective.deny_intent, base.deny_intent);
    assert.equal(effective.skill_loop, true);
    assert.deepEqual(effective.spawn, { ...base.spawn, args: withSkill(base.spawn.args) });
    assert.deepEqual(effective.backends, backends);
    assert.deepEqual(effective.route.chain, backends);

    const presets = await service.call('GET', '/presets');
    assert.equal(presets.status, 200, presets.text);
    assert.deepEqual(presets.json.roleBackends.product, backends);
    assert.deepEqual(presets.json.settings.best.product, { kind: 'claude', level: 'standard' });
    const { model } = presets.json.settings.levels.claude.standard;
    const started = await service.call('POST', '/seat/start', {
      role: 'product', cwd: scratch, task: 'Review the acceptance criteria.',
    });
    assert.equal(started.status, 200, started.text);
    const { seat, initial_route } = started.json;
    assert.equal(initial_route.backend, 'claude');
    assert.equal(initial_route.level, 'standard');
    assert.equal(initial_route.model, model);
    assert.equal((await service.waitSeat(seat)).seat.state, 'done', service.log());

    const { args } = JSON.parse(fs.readFileSync(calls, 'utf8').split('\n')[0]);
    assert.equal(args[args.indexOf('--model') + 1], model);
    for (const flag of ['--tools', '--allowedTools']) {
      assert.deepEqual(args[args.indexOf(flag) + 1].split(',').sort(), ['Glob', 'Grep', 'Read']);
    }
    assert.deepEqual(shared(service.root), original);
  } finally {
    await service.stop();
  }
});

// Use separate module roots because preference defaults are loaded once per process.
for (const [option, loop, inject] of [['skillLoop', true, false], ['useSkill', false, true]]) {
  it(`[R-1] Product ${option} is independent and an existing role can omit its skill`, async (t) => {
    const root = directory(t);
    copyService(root);
    const base = JSON.parse(fs.readFileSync(path.join(root, 'roles.json'), 'utf8'));
    const roles = { product: { [option]: true }, explorer: { useSkill: false } };
    setRoles(root, roles);
    const load = file => import(pathToFileURL(path.join(root, 'src', file)).href);
    const { readPreferences } = await load('options.mjs');
    const { loadRoles } = await load('role-config.mjs');
    assert.deepEqual(readPreferences(root).roles, roles);
    const { product, explorer } = loadRoles(root);
    assert.equal(product.skill_loop, loop);
    const args = base.product.spawn.args;
    assert.deepEqual(product.spawn.args, inject ? withSkill(args) : args);
    assert.notEqual(explorer.skill_loop, false);
    assert.ok(!explorer.spawn.args.includes('{skill}'));
    assert.deepEqual(withSkill(explorer.spawn.args), base.explorer.spawn.args);
  });
}

it('[R-1] invalid role preferences fail startup before any attempt to listen', (t) => {
  const root = directory(t);
  copyService(root);
  const env = isolatedEnv(root);
  // A distinct exit code catches even a transient bind, without opening a socket.
  const startup = `
    import { Server } from 'node:net';
    Server.prototype.listen = () => process.exit(90);
    try {
      const { startDaemon } = await import('./src/daemon.mjs');
      await startDaemon({ port: 0 });
    } catch (err) {
      console.error(err.message);
      process.exitCode = 1;
    }
  `;
  for (const [role, override] of [
    ['missing_role', { skillLoop: true }],
    ['leader', { backends: ['claude', 'grok'] }],
    ['leader', { preferredBackend: 'grok' }],
    ['product', { spawn: { command: 'node', args: [] } }],
    ['product', { grant: ['read', 'write'] }],
    ['product', { preferredLevel: 'ultra' }],
    ['product', { skillLoop: 'false' }],
    ['product', { useSkill: 1 }],
  ]) {
    setRoles(root, { [role]: override });
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', startup], {
      cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 15000,
    });
    assert.ifError(result.error);
    const key = Object.keys(override)[0];
    const detail = `${role}.${key}: ${result.stderr}`;
    assert.notEqual(result.status, 90, detail);
    assert.equal(result.status, 1, detail);
    assert.ok(result.stderr.includes(role), detail);
    if (role !== 'missing_role') assert.ok(result.stderr.includes(key), detail);
  }
});
