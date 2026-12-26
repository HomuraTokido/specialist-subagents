import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { archivePlan } from '../src/seat-retention.mjs';
import { readPreferences } from '../src/options.mjs';
import { copyService, REPO, startService, tempDir } from './lib/sandbox.mjs';
import { startMcp } from './lib/mcp.mjs';
import { spawnSync } from 'node:child_process';

function directory(t) {
  const root = tempDir('ssa-preferences-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return root;
}

it('[R-1] only explicit policy may read the Windows user environment', async (t) => {
  const root = directory(t);
  const src = path.join(root, 'src');
  fs.mkdirSync(src);
  for (const file of ['options.mjs', 'agy-env.mjs']) {
    fs.copyFileSync(path.join(REPO, 'src', file), path.join(src, file));
  }
  const load = (name) => import(pathToFileURL(path.join(src, name)).href);
  const options = await load('options.mjs');
  const { agyEnv } = await load('agy-env.mjs');
  assert.deepEqual(options.readPreferences(), {});
  const config = path.join(root, '.gemini', 'antigravity-cli');
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, 'settings.json'), '{"modelProvider":"gemini"}');
  const cli = path.join(root, '.local', 'bin', 'agy.exe');
  const fixture = { platform: 'win32', home: root, userKey: assert.fail };
  for (const env of [{}, { SPECIALIST_SUBAGENTS_WINDOWS_USER_ENVIRONMENT_FALLBACK: '0' }]) {
    assert.equal(agyEnv(cli, { ...fixture, env }), env);
  }
  const env = { SPECIALIST_SUBAGENTS_WINDOWS_USER_ENVIRONMENT_FALLBACK: '1' };
  assert.equal(agyEnv(cli, { ...fixture, env, userKey: () => 'fixture' }).GEMINI_API_KEY, 'fixture');
  assert.equal(env.GEMINI_API_KEY, undefined);
  for (const override of [{ GEMINI_API_KEY: 'provided' }, { SPECIALIST_AGY_BIN: cli },
    { SPECIALIST_NO_HOST_PATH: '1' }, { GOOGLE_GEMINI_BASE_URL: 'https://example.invalid' }]) {
    const explicit = { ...env, ...override };
    assert.equal(agyEnv(cli, { ...fixture, env: explicit }), explicit);
  }
  assert.equal(agyEnv('other.exe', { ...fixture, env }), env);
  assert.equal(agyEnv(cli, { ...fixture, platform: 'linux', env }), env);
  fs.writeFileSync(path.join(config, 'settings.json'), '{"modelProvider":"other"}');
  assert.equal(agyEnv(cli, { ...fixture, env }), env);
});

it('[R-1] only supported checkout preferences are accepted', (t) => {
  const root = directory(t);
  const file = path.join(root, 'preferences.json');
  const set = (obj) => fs.writeFileSync(file, JSON.stringify(obj));
  assert.deepEqual(readPreferences(root), {});
  const valid = { language: 'zh', compactContext: true, refineByAge: false };
  set(valid);
  assert.deepEqual(readPreferences(root), valid);
  for (const value of [null, [], { language: true }, { language: 'unknown' }, { compactContext: 'false' }, { unknown: true }]) {
    set(value);
    assert.throws(() => readPreferences(root), /preferences\.json/);
  }
  fs.writeFileSync(file, '{');
  assert.throws(() => readPreferences(root), /invalid JSON/);
});

it('[L-2] legacy directory seats require an explicit archive preview and pending work stays protected', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE roles(id, spec);
    CREATE TABLE seats(id, role, state, cwd, domain, updated_at, pid, handle, expertise,
                       session_file, fork, backlog, pending_handoff);
    CREATE TABLE events(seat, kind);
    CREATE TABLE runs(seat, expert, ended_at);
    CREATE TABLE candidate_runs(seat, candidate_id, ended_at, status);
    CREATE TABLE candidates(id, state);
    INSERT INTO roles VALUES ('research', '{"expert_by":"domain"}');
    INSERT INTO seats(id, role, state, cwd) VALUES ('one','research','done','project');
    INSERT INTO events VALUES ('one','task');
  `);
  assert.deepEqual(archivePlan(db), []);
  assert.deepEqual(archivePlan(db, { includeLegacy: true }).map(r => r.seat), ['one']);
  db.exec("UPDATE seats SET backlog='pending'");
  assert.deepEqual(archivePlan(db, { includeLegacy: true }), []);
  db.exec("UPDATE seats SET backlog=NULL, domain='current'");
  assert.deepEqual(archivePlan(db, { includeLegacy: true }), []);
});

it('[R-1] each checkout can keep its own language and clients can override it', async (t) => {
  for (const pref of [undefined, 'en', 'zh']) {
    const root = directory(t);
    copyService(root);
    if (pref) fs.writeFileSync(path.join(root, 'preferences.json'), JSON.stringify({ language: pref }));
    const { resolveLang } = await import(pathToFileURL(path.join(root, 'src', 'mcp-stdio.mjs')).href);
    assert.equal(resolveLang({}), pref ?? 'en');
    assert.equal(resolveLang({ SPECIALIST_SUBAGENTS_LANG: 'zh-CN' }), 'zh');
    assert.equal(resolveLang({ SPECIALIST_SUBAGENTS_LANG: 'en' }), 'en');
  }
});

it('[R-1] a Chinese checkout serves the web UI, CLI and MCP in Chinese unless overridden', async () => {
  const service = await startService({
    env: { SPECIALIST_SUBAGENTS_LANG: undefined },
    prepare(root) {
      fs.cpSync(path.join(REPO, 'bin'), path.join(root, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(root, 'preferences.json'), JSON.stringify({ language: 'zh' }));
    },
  });
  try {
    for (const [suffix, expected] of [['', 'zh'], ['?lang=en', 'en']]) {
      const page = await fetch(service.base + '/settings' + suffix, { signal: AbortSignal.timeout(10000) });
      assert.equal(page.status, 200);
      assert.ok((await page.text()).includes(`<html lang="${expected}">`));
    }
    for (const [env, expected] of [[{}, /用法/], [{ SPECIALIST_SUBAGENTS_LANG: 'en' }, /Usage/]]) {
      const cli = spawnSync(process.execPath, ['bin/specialist-subagents.mjs', '--help'], {
        cwd: service.root, env: { ...service.env, ...env }, encoding: 'utf8', windowsHide: true, timeout: 10000,
      });
      assert.equal(cli.status, 0, cli.stderr);
      assert.match(cli.stdout + cli.stderr, expected);
      const client = startMcp(service, env);
      try {
        await client.init({ name: 'fixture' });
        const tools = (await client.request('tools/list')).result.tools;
        const start = tools.find(item => item.name === 'seat_start');
        assert.match(start.description, env.SPECIALIST_SUBAGENTS_LANG ? /Each role's skill_loop/ : /岗位的 skill_loop/);
      } finally { await client.close(); }
    }
  } finally { await service.stop(); }
});
