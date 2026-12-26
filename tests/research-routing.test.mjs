import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { hwikiAvailable } from '../src/hwiki-availability.mjs';
import { planFor } from '../src/presets.mjs';
import { FAKE_CLAUDE, REPO, startService, tempDir } from './lib/sandbox.mjs';

const windows = process.platform === 'win32';
const role = 'web_researcher';
const best = { mode: 'best', max: false };
const pinned = { mode: 'codex', max: true };
const settings = JSON.parse(fs.readFileSync(path.join(REPO, 'presets.json'), 'utf8'));
const kinds = (plan) => plan.chain.map((step) => step.kind);

function fixture(t) {
  const root = tempDir('ssa-research-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'mock bin');
  fs.mkdirSync(bin);
  const env = { PATH: bin };
  function plant(name = windows ? 'hwiki.cmd' : 'hwiki') {
    const file = path.join(bin, name);
    fs.writeFileSync(file, '', { mode: 0o755 });
    return file;
  }
  return { root, bin, env, plant };
}

it('[B-2][R-1] hwiki lookup uses only absolute local PATH directories and executable files', (t) => {
  const { root, bin, env, plant } = fixture(t);
  assert.equal(hwikiAvailable(env), false);
  if (windows) {
    for (const extension of ['exe', 'cmd', 'bat']) {
      const file = plant('hwiki.' + extension);
      assert.equal(hwikiAvailable({ Path: '"' + bin + '"' }), true);
      fs.unlinkSync(file);
    }
  } else {
    const file = plant();
    fs.chmodSync(file, 0o644);
    assert.equal(hwikiAvailable(env), false);
    fs.chmodSync(file, 0o755);
    assert.equal(hwikiAvailable({ PATH: '/' + bin }), false, 'skip double-slash roots');
  }
  plant();
  assert.equal(hwikiAvailable(env), true);
  assert.equal(hwikiAvailable({ ...env, SPECIALIST_NO_HOST_PATH: '1' }), false);
  assert.equal(hwikiAvailable(env, bin), false, 'even an absolute entry for cwd is ignored');
  assert.equal(hwikiAvailable({ PATH: ['', '.', path.relative(root, bin)].join(path.delimiter) }, root), false);
  assert.equal(hwikiAvailable({ PATH: [path.join(root, 'missing'), bin].join(path.delimiter) }), true);
});

it('[B-2][R-1] native search, explicit Codex and quota reordering remain available without hwiki', (t) => {
  const { env, plant } = fixture(t);
  const options = { env, network: true, level: 'max' };
  const plan = planFor(role, settings, best, options);
  assert.deepEqual(kinds(plan), ['antigravity', 'codex', 'grok', 'claude', 'deepseek']);
  assert.doesNotMatch(plan.notes.join(' '), /Hwiki/i);
  assert.equal(planFor(role, settings, pinned, options).chain[0].kind, 'codex');
  const health = { codex: { ok: true, quota: { fiveHour: 100, weekly: 10 } } };
  assert.deepEqual(kinds(planFor(role, settings, pinned, { ...options, health })),
    ['grok', 'claude', 'antigravity', 'codex', 'deepseek']);
  plant();
  assert.deepEqual(planFor(role, settings, best, { ...options, env: { ...env, SPECIALIST_NO_HOST_PATH: '1' } }), plan);
});

it('[B-2][R-1] Hwiki write-back filters preferred, pinned and fallback backends before health sorting', (t) => {
  const { env, plant } = fixture(t);
  plant();
  const preferred = structuredClone(settings);
  preferred.best[role] = { kind: 'grok', level: 'max' };
  const normal = planFor(role, settings, best, { env });
  assert.deepEqual(kinds(normal), ['antigravity', 'claude', 'deepseek']);
  assert.match(normal.notes.join(' '), /Hwiki/);
  assert.ok(!normal.notes.join(' ').includes(env.PATH));
  for (const choice of [best, pinned, { mode: 'grok', max: true }]) {
    const plan = planFor(role, preferred, choice, { env });
    assert.deepEqual(kinds(plan), ['claude', 'antigravity', 'deepseek']);
    assert.ok(plan.chain.every((step) => step.level === 'max'));
  }
  const backends = ['grok', 'antigravity', 'codex', 'claude'];
  const health = { antigravity: { ok: false, reason: 'quota', until: 200 } };
  const reordered = planFor(role, preferred, pinned, { env, backends, level: 'standard', health, nowMs: 100 });
  assert.deepEqual(kinds(reordered), ['claude', 'antigravity']);
  assert.ok(reordered.chain.every((step) => step.level === 'standard'));
  assert.deepEqual(kinds(planFor(role, settings, pinned, { env, backends: ['codex', 'deepseek', 'claude'] })), ['deepseek']);
  assert.deepEqual(kinds(planFor('coder', settings, pinned, { env, backends, network: true })),
    ['codex', 'grok', 'antigravity', 'claude']);
  for (const allowed of [[], ['codex'], ['grok', 'codex']]) {
    const empty = planFor(role, settings, best, { env, backends: allowed });
    assert.deepEqual(empty.chain, []);
    assert.match(empty.notes.join(' '), /Hwiki/);
  }
});

it('[B-2][R-1] /roles reports no eligible backend and /seat/start refuses before opening a seat', async (t) => {
  const { bin, plant } = fixture(t);
  plant();
  const service = await startService({
    env: { PATH: bin, ...(windows ? { Path: bin } : {}), SPECIALIST_NO_HOST_PATH: '0', SPECIALIST_SUBAGENTS_LANG: 'zh' },
    prepare(root) {
      fs.writeFileSync(path.join(root, 'preferences.json'), JSON.stringify({
        roles: { [role]: { backends: ['codex', 'grok'], preferredBackend: 'codex' } },
      }));
    },
  });
  try {
    const roles = await service.call('GET', '/roles');
    assert.equal(roles.status, 200);
    const { route } = roles.json.find((entry) => entry.id === role);
    assert.equal(route.primary, null);
    assert.deepEqual(route.chain, []);
    assert.match(route.notes.join(' '), /写回 Hwiki/);
    assert.ok(!route.notes.join(' ').includes(bin));
    const before = (await service.call('GET', '/seats')).json;
    const refused = await service.call('POST', '/seat/start', { role, domain: 'routing-test', task: 'research', level: 'max' });
    assert.equal(refused.status, 400);
    assert.match(refused.json.error, /写回 Hwiki/);
    assert.ok(!refused.json.error.includes(bin));
    assert.deepEqual((await service.call('GET', '/seats')).json, before);
  } finally { await service.stop(); }
});

it('[B-2][R-1] a write-back capable route is shown and actually used by the web role', async (t) => {
  const { bin, plant, root } = fixture(t);
  plant();
  const calls = path.join(root, 'claude.jsonl');
  const search = [bin, path.dirname(process.execPath)].join(path.delimiter);
  const service = await startService({
    env: {
      PATH: search, ...(windows ? { Path: search } : {}), SPECIALIST_NO_HOST_PATH: '0',
      SPECIALIST_CLAUDE_BIN: FAKE_CLAUDE, FAKE_CLAUDE_CALLS: calls, FAKE_CLAUDE_MODE_FILE: '', FAKE_BRAIN_LOG: '',
    },
    prepare(dir) {
      fs.writeFileSync(path.join(dir, 'preferences.json'), JSON.stringify({
        roles: { [role]: { backends: ['codex', 'claude'], preferredBackend: 'codex' } },
      }));
    },
  });
  try {
    assert.equal((await service.call('POST', '/backend', pinned)).status, 200);
    const shown = (await service.call('GET', '/roles')).json.find(r => r.id === role);
    assert.deepEqual(shown.route.chain, ['claude']);
    assert.ok(shown.deny_intent.includes('write'));
    const started = await service.call('POST', '/seat/start', { role, domain: 'routing-test', task: 'hello' });
    assert.equal(started.status, 200, started.text);
    assert.equal(started.json.initial_route.backend, 'claude');
    assert.equal((await service.waitSeat(started.json.seat)).seat.state, 'done', service.log());
    const { args } = JSON.parse(fs.readFileSync(calls, 'utf8').split('\n')[0]);
    const tools = args[args.indexOf('--allowedTools') + 1].split(',');
    assert.ok(tools.includes('Bash'));
    assert.ok(!tools.includes('Write') && !tools.includes('Edit'));
    assert.ok(!fs.existsSync(service.env.FAKE_CODEX_CALLS));
  } finally { await service.stop(); }
});
