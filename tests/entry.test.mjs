import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import packageInfo from '../package.json' with { type: 'json' };
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { startMcp } from './lib/mcp.mjs';
import { REPO, startService, tempDir, FAKE_SLEEPER } from './lib/sandbox.mjs';
import { checkSettings, normalizeLevel, planFor } from '../src/presets.mjs';
import { hostDisablesTaskWait, hostWaitHintFor, isWslRuntime } from '../src/mcp-stdio.mjs';

const TEST_HOST = { name: 'entry-test-client', version: '1' };
const LEAD_ENV = { SPECIALIST_CALLER_SEAT: 'seat-leader-1', SPECIALIST_CALLER_DISPATCH: '1' };
const runCli = promisify(execFile);

// Keep the full surface in sync with doc/connect.md and README.
const TOOLS_EXPECTED = ['candidate_decide', 'candidates', 'difficulty_decide', 'difficulty_report', 'dispatch_guide', 'memory_read', 'memory_write', 'role_list', 'seat_close', 'seat_list', 'seat_merge', 'seat_rename', 'seat_show', 'seat_split', 'seat_start', 'seat_verdict', 'skill_rollback', 'task_cancel', 'task_result', 'task_wait'];

await describe('entry', { concurrency: false }, async () => {
// Entry smoke: the daemon boots on a temp port with a temp ledger, serves the page, the MCP shell
// lists its tools, and one whole dispatch (MCP seat_start -> daemon -> real roles.json coder spec ->
// real cli-runner -> fake Codex) leaves task / stdout / usage / exit in the ledger.
//
// Only the Codex CLI is faked (tests/fakes/fake-codex.mjs, reached through SPECIALIST_CODEX_JS).
// Grok and Claude are found under $HOME, which the sandbox points at an empty directory, so they
// read as "not installed" and never run.







describe('daemon + MCP shell + one dispatch', () => {
  let service;
  let mcp;
  let workdir;
  let seatId;

  before(async () => {
    service = await startService();
    mcp = startMcp(service);
    workdir = tempDir('ssa-work-');
  });
  after(async () => {
    await mcp?.close();
    await service?.stop();
    if (workdir) fs.rmSync(workdir, { recursive: true, force: true });
  });

  it('serves the monitor page on GET /', async () => {
    const res = await fetch(`${service.base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    const html = await res.text();
    assert.match(html, /<html/i);
    assert.match(html, /\/backend/, 'the page carries the backend-preference buttons');
  });

  it('runs on the temp ledger, not the real one', async () => {
    const { json } = await service.call('GET', '/health');
    assert.equal(json.ok, true);
    assert.equal(path.resolve(json.db), path.join(service.root, '.data', 'ledger.sqlite3'));
    assert.notEqual(service.port, 43130);
  });

  it('[R-1] the shipped roles.json passes the startup gate and is served', async () => {
    const { json } = await service.call('GET', '/roles');
    const ids = json.map((role) => role.id);
    for (const id of ['explorer', 'coder', 'tester', 'librarian', 'web_researcher']) assert.ok(ids.includes(id), id);
    assert.match(service.log(), /contract ok: coder /);
    assert.ok(json.find((role) => role.id === 'web_researcher').grant.includes('shell'));
    const product = json.find((role) => role.id === 'product');
    assert.deepEqual(product?.grant, ['read']);
    assert.equal(product.skill_loop, false);
  });

  it('[O-1] MCP tools/list serves exactly the documented 20 tools', async () => {
    const init = await mcp.init(TEST_HOST);
    assert.equal(init.result.serverInfo.name, 'specialist-subagents');
    assert.equal(init.result.serverInfo.version, packageInfo.version);
    const list = await mcp.request('tools/list', {});
    const names = list.result.tools.map((tool) => tool.name);
    assert.deepEqual([...names].sort(), TOOLS_EXPECTED, 'the tool set changed: update doc/connect.md (heading and table) and README along with this list');
    assert.equal(names.length, 20);
    const start = list.result.tools.find((tool) => tool.name === 'seat_start');
    assert.deepEqual(start.inputSchema.properties.level.enum, ['standard', 'max']);
    assert.match(start.description, /busy expert gets a parallel fork/);
    assert.match(start.inputSchema.properties.seat.description, /busy.*fork/);
    assert.deepEqual(list.result.tools.find((tool) => tool.name === 'skill_rollback').inputSchema.required, ['role', 'reason']);

    // The connection guide is what models read to learn the tools: its count and its table follow the shell.
    const skill = fs.readFileSync(path.join(REPO, 'doc', 'connect.md'), 'utf8');
    assert.match(skill, new RegExp(`Tool surface \\(${names.length} tools\\)`), 'doc/connect.md heading count');
    for (const name of names) assert.ok(skill.includes(`\`${name}\``), `doc/connect.md does not mention ${name}`);
    for (const tool of list.result.tools) assert.equal(tool.inputSchema?.type, 'object', tool.name);
  });

  it('[C-2][S-2][O-5] seat_start describes session continuity, per-role skill settings and run targets in both languages', async () => {
    const chinese = startMcp(service, { SPECIALIST_SUBAGENTS_LANG: 'zh' });
    try {
      for (const client of [mcp, chinese]) {
        await client.init(TEST_HOST);
        const { tools } = (await client.request('tools/list')).result;
        const { description } = tools.find(tool => tool.name === 'seat_start');
        assert.match(description, /wait <run>/);
        assert.doesNotMatch(description, /wait <seat>|a large change starts it over|Every role except|改动.*重开|除了? handyman/i);
        if (client === chinese) {
          assert.match(description, /无论目录改动多大.*续接原会话.*变化说明/);
          assert.match(description, /岗位的 skill_loop 设置/);
        } else {
          assert.match(description, /resumes the same session.*summary of directory changes.*regardless of their size/);
          assert.match(description, /Each role's skill_loop setting/);
        }
      }
    } finally {
      await chinese.close();
    }
  });

  it('[C-7] both MCP entry points offer Fresh Mode for ordinary specialist work', async () => {
    for (const lang of ['en', 'zh']) {
      const client = startMcp(service, { SPECIALIST_SUBAGENTS_LANG: lang });
      try {
        const { instructions } = (await client.init(TEST_HOST)).result;
        const { tools } = (await client.request('tools/list')).result;
        const start = tools.find(tool => tool.name === 'seat_start');
        const { fork } = start.inputSchema.properties;
        assert.deepEqual(fork.enum, ['context', 'fresh']);
        assert.ok(!start.inputSchema.required.includes('fork'));
        for (const text of [instructions, start.description, fork.description]) {
          assert.match(text, /fresh/i);
          assert.match(text, lang === 'zh' ? /独立完成|自足|足够完成/ : /self-contained/i);
        }
        for (const role of ['coder', 'handyman']) {
          const guide = await client.tool('dispatch_guide', { role });
          assert.match(guide.text, /fork.*fresh/);
        }
      } finally {
        await client.close();
      }
    }
  });

  it('[S-7] --profile core hides the 5 refinement and rollback tools and refuses calling them', async () => {
    const coreMcp = startMcp(service, {}, ['--profile', 'core']);
    try {
      await coreMcp.init(TEST_HOST);
      const list = await coreMcp.request('tools/list', {});
      const names = list.result.tools.map((tool) => tool.name).sort();
      const hidden = ['candidate_decide', 'candidates', 'difficulty_decide', 'difficulty_report', 'skill_rollback'];
      assert.deepEqual(names, TOOLS_EXPECTED.filter((name) => !hidden.includes(name)));
      const refused = await coreMcp.tool('difficulty_report', {});
      assert.equal(refused.isError, true);
      assert.match(refused.text, /disabled under tool profile "core"/);
      const rollback = await coreMcp.tool('skill_rollback', { role: 'explorer', reason: 'test' });
      assert.equal(rollback.isError, true);
      assert.match(rollback.text, /disabled under tool profile "core"/);
    } finally {
      await coreMcp.close();
    }
  });

  it('[S-7] Leader seats cannot list or call skill_rollback', async () => {
    const lead = startMcp(service, LEAD_ENV);
    try {
      await lead.init(TEST_HOST);
      const { tools } = (await lead.request('tools/list')).result;
      assert.equal(tools.length, 8);
      assert.equal(tools.some((tool) => tool.name === 'skill_rollback'), false);
      const refused = await lead.tool('skill_rollback', { role: 'explorer', reason: 'test' });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /unavailable in this seat/);
    } finally {
      await lead.close();
    }
  });

  it('[S-7] rollback requires an explicit reason and refuses an in-seat request', async () => {
    const args = { role: 'explorer', reason: '  ' };
    const refused = await mcp.tool('skill_rollback', args);
    assert.equal(refused.isError, true);
    assert.match(refused.text, /reason is required/);
    const http = await service.call('POST', '/skill-loop/rollback', args);
    assert.equal(http.status, 400);
    assert.match(http.json.error, /reason is required/);
    const seat = await service.call('POST', '/skill-loop/rollback', {
      role: args.role, reason: 'test', caller_seat: LEAD_ENV.SPECIALIST_CALLER_SEAT, force: true,
    });
    assert.equal(seat.status, 403);
    await assert.rejects(
      runCli(process.execPath, [path.join(REPO, 'bin', 'specialist-subagents.mjs'), 'rollback', args.role, '--reason', '--force'],
        { env: service.env, cwd: service.root, windowsHide: true, timeout: 20000 }),
      (err) => err.code === 2 && /rollback <role> --reason/.test(err.stdout),
    );
  });

  it('SPECIALIST_SUBAGENTS_CALLER_TITLE customizes the caller title in instructions and tool descriptions', async () => {
    const titledMcp = startMcp(service, { SPECIALIST_SUBAGENTS_CALLER_TITLE: '「マスター」' });
    try {
      const init = await titledMcp.init(TEST_HOST);
      assert.match(init.result.instructions, /Once 「マスター」 authorizes a task/);
      const list = await titledMcp.request('tools/list', {});
      const diff = list.result.tools.find((t) => t.name === 'difficulty_report');
      assert.match(diff.description, /when 「マスター」 asks to look at the ledger/);
    } finally {
      await titledMcp.close();
    }
  });

  it('the handshake carries the lead manual as instructions, and dispatch_guide serves it and the role guides', async () => {
    const manual = fs.readFileSync(path.join(REPO, 'dispatch', 'team-leader.md'), 'utf8');
    const init = await mcp.init(TEST_HOST);
    assert.equal(init.result.instructions, manual, 'instructions is the manual file as it stands');
    const again = await mcp.tool('dispatch_guide', {});
    assert.equal(again.text, manual);
    const coder = await mcp.tool('dispatch_guide', { role: 'coder' });
    assert.equal(coder.isError, false, coder.text);
    assert.match(coder.text, /Using coder/);
    assert.match((await mcp.tool('dispatch_guide', { role: 'product' })).text, /Using product/);
    // refiner is dispatched by the service, not by the lead; a path-like name must not reach the disk.
    for (const role of ['refiner', '../SKILL']) {
      const refused = await mcp.tool('dispatch_guide', { role });
      assert.equal(refused.isError, true, role);
      assert.match(refused.text, /Available:/);
    }
  });

  it('Chinese MCP mode serves the complete Chinese manual and customizes its caller title', async () => {
    const chinese = startMcp(service, { SPECIALIST_SUBAGENTS_LANG: 'zh' });
    const titled = startMcp(service, { SPECIALIST_SUBAGENTS_LANG: 'zh-CN', SPECIALIST_SUBAGENTS_CALLER_TITLE: 'operator' });
    try {
      const manual = fs.readFileSync(path.join(REPO, 'dispatch', 'zh-CN', 'team-leader.md'), 'utf8').replace(/^\uFEFF/, '');
      assert.equal((await chinese.init(TEST_HOST)).result.instructions, manual);
      assert.equal((await chinese.tool('dispatch_guide', {})).text, manual);
      assert.match((await chinese.tool('dispatch_guide', { role: 'coder' })).text, /怎么用 coder/);
      assert.match((await chinese.tool('dispatch_guide', { role: 'product' })).text, /怎么用 product/);
      const customized = (await titled.init(TEST_HOST)).result.instructions;
      assert.equal(customized, manual.replaceAll('用户', 'operator'));
      const invalid = await chinese.tool('dispatch_guide', { role: 'zh-CN' });
      assert.equal(invalid.isError, true);
      assert.match(invalid.text, /有的是：/);
    } finally {
      await chinese.close();
      await titled.close();
    }
  });

  it('MCP reports an unknown tool as a JSON-RPC error and a bad call as isError', async () => {
    const unknown = await mcp.request('tools/call', { name: 'nope', arguments: {} });
    assert.equal(unknown.error.code, -32602);
    const bad = await mcp.tool('seat_start', { role: 'coder' });
    assert.equal(bad.isError, true);
  });

  it('seat_start refuses a cwd that does not exist and opens no seat', async () => {
    const seatsBefore = (await service.call('GET', '/seats')).json.length;
    const refused = await mcp.tool('seat_start', { role: 'coder', task: 'x', cwd: path.join(workdir, 'missing') });
    assert.equal(refused.isError, true);
    assert.match(refused.text, /does not exist or is not a directory/);
    assert.equal((await service.call('GET', '/seats')).json.length, seatsBefore);
  });

  it('[E-4] a domain role is refused without a domain and with a cwd; a directory role is refused a domain', async () => {
    const seatsBefore = (await service.call('GET', '/seats')).json.length;
    // web_researcher recognises its expert by domain (roles.json expert_by): no domain, no seat.
    const missing = await mcp.tool('seat_start', { role: 'web_researcher', task: 'x' });
    assert.equal(missing.isError, true, missing.text);
    assert.match(missing.text, /tracks experts by domain/);
    assert.match(missing.text, /domain/);
    assert.match(missing.text, /instead of cwd/);
    // cwd is not its identity, so sending one is refused too, with the same instruction.
    const withCwd = await mcp.tool('seat_start', { role: 'web_researcher', task: 'x', cwd: workdir });
    assert.equal(withCwd.isError, true, withCwd.text);
    assert.match(withCwd.text, /domain/);
    assert.match(withCwd.text, /creates and assigns a fixed domain directory/);
    // A directory role takes no domain and says which roles do.
    const wrongRole = await mcp.tool('seat_start', { role: 'coder', task: 'x', domain: 'ai' });
    assert.equal(wrongRole.isError, true, wrongRole.text);
    assert.match(wrongRole.text, /tracks experts by directory/);
    assert.match(wrongRole.text, /web_researcher/);
    assert.equal((await service.call('GET', '/seats')).json.length, seatsBefore, 'a refused dispatch opens no seat');
  });

  it('[O-1][G-1] a whole dispatch through the fake Codex leaves task, stdout, usage and exit in seat_show', async () => {
    const started = await mcp.tool('seat_start', { role: 'coder', task: 'TASK-ONE 修一个 bug', cwd: workdir });
    assert.equal(started.isError, false, started.text);
    const reply = JSON.parse(started.text);
    assert.equal(reply.state, 'running');
    assert.equal(reply.reused, false);
    assert.deepEqual(reply.initial_route, { backend: 'codex', model: 'gpt-6.1-sol', level: 'standard', effort: 'medium' });
    seatId = reply.seat;
    assert.match(seatId, /^seat-coder-\d+$/);

    const shown = await service.waitSeat(seatId);
    assert.equal(shown.seat.state, 'done', service.log());
    const kinds = shown.events.map((event) => event.kind);
    for (const kind of ['task', 'runner', 'stdout', 'usage', 'exit']) assert.ok(kinds.includes(kind), `no ${kind} event in ${kinds}`);
    assert.equal(shown.events.find((event) => event.kind === 'task').body, 'TASK-ONE 修一个 bug');
    assert.ok(shown.events.some((event) => event.kind === 'stdout' && event.body.includes('FAKE-CODEX-ANSWER')));
    assert.equal(shown.events.find((event) => event.kind === 'exit').body, '0');
    const usage = shown.events.find((event) => event.kind === 'usage').body;
    assert.match(usage, /openai-codex\/gpt-6\.1-sol/);
    assert.match(usage, /input 1600 tokens \(cache hit 400\), output 100 tokens/);

    // What the closing question brought back: the expertise note and the unfinished list, split.
    assert.match(shown.seat.expertise, /demo 目录/);
    assert.doesNotMatch(shown.seat.expertise, /未完成/);
    assert.match(shown.seat.backlog, /还没读 docs\//);
    assert.ok(shown.seat.session_file, 'the seat keeps the session it ran in');
  });

  it('[O-5] seat_show through MCP answers with the newest run\'s report, and with raw events only when asked', async () => {
    const view = await mcp.tool('seat_show', { seat: seatId });
    assert.equal(view.isError, false, view.text);
    assert.match(view.text, new RegExp(`Seat ${seatId}`));
    assert.match(view.text, /done \(exit code 0\)/);
    assert.match(view.text, /FAKE-CODEX-ANSWER/);
    assert.doesNotMatch(view.text, /Usage: Usage:/);
    assert.match(view.text, /还没读 docs\//, 'the unfinished list it handed back');
    assert.match(view.text, /Verdict: not recorded/);
    assert.doesNotMatch(view.text, /"kind"/, 'no raw events by default');

    const raw = JSON.parse((await mcp.tool('seat_show', { seat: seatId, events: true })).text);
    assert.equal(raw.seat.id, seatId);
    assert.ok(raw.events.length > 0);
    const missing = await mcp.tool('seat_show', { seat: 'seat-nope-1' });
    assert.equal(missing.isError, true);
  });

  it('[O-5][O-4] task_result returns the runner\'s own report, apart from its output lines, and points at the full text past the budget', async () => {
    const result = await mcp.tool('task_result', { seat: seatId });
    assert.equal(result.isError, false, result.text);
    assert.match(result.text, /Report \(\d+ characters\):\n\(Full text \d+ bytes, sha256 [0-9a-f]{12}…\)\nFAKE-CODEX-ANSWER/, 'from the runner\'s result file, not from the output');
    assert.match(result.text, /Usage:.*openai-codex/);
    const runId = Number(/run #(\d+)/i.exec(result.text)[1]);
    const file = path.join(service.root, '.data', 'reports', seatId, `${runId}.md`);
    assert.equal(fs.readFileSync(file, 'utf8').trim(), 'FAKE-CODEX-ANSWER');

    // Over the budget: the head, and the file that holds all of it.
    fs.writeFileSync(file, `${'长'.repeat(500)}TAIL\n`);
    const cut = await mcp.tool('task_result', { run: runId, max_chars: 200 });
    assert.match(cut.text, /504 characters, first 200 characters shown/);
    assert.ok(cut.text.includes(file), cut.text);
    assert.doesNotMatch(cut.text, /TAIL/);
    fs.writeFileSync(file, 'FAKE-CODEX-ANSWER\n');

    const unknown = await mcp.tool('task_result', { run: 999999 });
    assert.equal(unknown.isError, true);
    assert.match(unknown.text, /No run numbered 999999/);
    const neither = await mcp.tool('task_result', {});
    assert.equal(neither.isError, true);
  });

  it('[E-6] seat_list lists living directory experts one line each, by directory on request, raw rows only with full', async () => {
    const list = await mcp.tool('seat_list');
    assert.equal(list.isError, false, list.text);
    // [E-6] the line starts with the name, then the seat id, role, object, state, visits, backlog.
    const line = list.text.split('\n').find((l) => l.includes(` · ${seatId} · `));
    assert.ok(line, list.text);
    assert.ok(line.startsWith('[coder · '), line);
    assert.ok(line.includes(workdir), line);
    assert.match(line, /· coder ·/);
    assert.match(line, /· 1 visit\(s\) ·/);
    assert.match(line, /backlog 2/);
    assert.match(line, /expertise: 我读过 demo 目录/);
    assert.doesNotMatch(list.text, /session_file|dir_state/);

    const mine = await mcp.tool('seat_list', { cwd: workdir });
    assert.match(mine.text, /1 seat\(s\) for directory/);
    const nobody = await mcp.tool('seat_list', { cwd: path.join(workdir, 'elsewhere') });
    assert.match(nobody.text, /No living expert for directory/);

    const full = JSON.parse((await mcp.tool('seat_list', { full: true })).text);
    assert.ok(Array.isArray(full));
    assert.ok(full.some((row) => row.id === seatId && 'session_file' in row));

    // The compact HTTP view the wall can use; the plain route is unchanged.
    const compact = (await service.call('GET', `/seats?view=compact&cwd=${encodeURIComponent(workdir)}`)).json;
    // L-4 (2026-10-11): the compact row also carries the session path (to compute 建议拆分 from) and the
    // topic the expert was opened under, plus the suggest_split flag the roster line renders.
    assert.equal(compact[0].active_30d, true);
    assert.deepEqual(Object.keys(compact[0]).sort(), ['active_30d', 'backlog_items', 'cwd', 'domain', 'expertise', 'last_run', 'last_run_at', 'name', 'role', 'seat', 'session_file', 'state', 'suggest_split', 'topic', 'visits']);
    assert.equal(compact[0].seat, seatId);
    assert.ok('dir_state' in (await service.call('GET', '/seats')).json[0]);
    assert.equal((await service.call('GET', '/seats?view=nope')).status, 400);
  });

  it('answers without indentation', async () => {
    const { text } = await mcp.tool('role_list');
    assert.doesNotMatch(text, /\n /);
    assert.ok(Array.isArray(JSON.parse(text)));
  });

  it('cost_report prices the run at API list price and divides by adopted runs', async () => {
    // Tokens over both Codex calls: 1600 input, 400 cached, 100 output at $2 / $0.2 / $12 per million.
    const unjudged = (await service.call('GET', '/costs')).json.text;
    assert.match(unjudged, /coder · openai-codex\/gpt-6\.1-sol: 1 run\(s\)/);
    assert.match(unjudged, /API-equiv \$0\.0042/);
    assert.match(unjudged, /no accepted runs yet/);

    const verdict = await mcp.tool('seat_verdict', { seat: seatId, verdict: 'accepted' });
    assert.equal(verdict.isError, false);
    const judged = (await service.call('GET', '/costs')).json.text;
    assert.match(judged, /accepted 1, revised 0, rejected 0, unjudged 0/);
    assert.match(judged, /per accepted: \$0\.0042/);
  });

  it('[E-3] a second dispatch to the same directory reuses the seat and carries the backlog forward', async () => {
    const reply = JSON.parse((await mcp.tool('seat_start', { role: 'coder', task: 'TASK-TWO 接着做', cwd: workdir })).text);
    assert.equal(reply.seat, seatId);
    assert.equal(reply.reused, true);
    assert.match(reply.note, /same directory \(1 prior visit\(s\)\)/);
    assert.match(reply.next, /task_wait/);
    // task_wait blocks until this run ends and brings its report back.
    const waited = await mcp.tool('task_wait', { seat: seatId, timeout_seconds: 30 });
    assert.equal(waited.isError, false, waited.text);
    assert.match(waited.text, /^Run #\d+ ended/);
    assert.match(waited.text, /Task:.*TASK-TWO/);
    const current = await service.call('GET', `/run?seat=${reply.seat}&run=${reply.run}`);
    assert.deepEqual(current.json.run.attempts, ['codex/gpt-6.1-sol@medium'], 'exclude previous runs of this seat');
    // The fourth cumulative snapshot minus the second, including closing exactly once.
    assert.match(waited.text, /input 1600 tokens \(cache hit 400\), output 100 tokens/);
    assert.match(waited.text, /FAKE-CODEX-ANSWER/);
    const shown = await service.waitSeat(seatId);
    assert.equal(shown.seat.state, 'done', service.log());

    const tasks = shown.events.filter((event) => event.kind === 'task');
    assert.equal(tasks.length, 2);
    // The current run began at the latest task event, not when the seat was first opened.
    assert.equal(shown.seat.run_started_at, tasks[1].at);

    const calls = fs.readFileSync(service.env.FAKE_CODEX_CALLS, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const work = calls.filter((call) => !call.closing);
    assert.equal(work.length, 2);
    assert.ok(work[1].args.includes('resume'), 'the second run resumes the Codex thread');
    // Both a new worker and its resumed turn need the same boundary.
    const instructions = work.map((call) => {
      const at = call.args.findIndex((arg) => typeof arg === 'string' && arg.startsWith('developer_instructions='));
      assert.ok(at > 0 && call.args[at - 1] === '-c', 'developer_instructions is passed with -c');
      const value = JSON.parse(call.args[at].slice('developer_instructions='.length));
      assert.match(value, /AGENTS\.md/);
      assert.match(value, /AGENTS\.override\.md/);
      assert.match(value, /宿主提示.*仅面向交互主会话/);
      assert.match(value, /项目规则和实际授权/);
      assert.match(value, /以岗位合同为准/);
      return value;
    });
    assert.equal(instructions[0], instructions[1]);
    assert.match(work[1].prompt, /还没读 docs\//, 'the last run unfinished list is put in front of the task');
    assert.match(work[1].prompt, /TASK-TWO/);
    assert.ok(shown.events.some((event) => event.kind === 'backlog' && /Prepended unfinished backlog from previous run/.test(event.body)));
  });

  it('the backend choice is stored, validated and reflected in the run label', async () => {
    assert.deepEqual((await service.call('GET', '/backend')).json, { mode: 'best', max: false });
    const bad = await service.call('POST', '/backend', { mode: 'gpt' });
    assert.equal(bad.status, 400);
    assert.deepEqual((await service.call('GET', '/backend')).json, { mode: 'best', max: false });

    assert.deepEqual((await service.call('POST', '/backend', { mode: 'grok' })).json, { mode: 'grok', max: false });
    assert.deepEqual((await service.call('GET', '/backend')).json, { mode: 'grok', max: false });
    assert.ok(fs.existsSync(path.join(service.root, '.data', 'backend-prefer.json')));

    // Grok is preferred but not installed under the sandbox's $HOME: the run falls through to Codex
    // and the ledger's model label says why.
    const other = tempDir('ssa-work-');
    try {
      const reply = JSON.parse((await mcp.tool('seat_start', { role: 'tester', task: 'grok first', cwd: other })).text);
      assert.equal(reply.initial_route.backend, 'grok');
      const shown = await service.waitSeat(reply.seat);
      assert.equal(shown.seat.state, 'done', service.log());
      const usage = shown.events.find((event) => event.kind === 'usage').body;
      assert.match(usage, /openai-codex\/gpt-6\.1-sol/);
      assert.match(usage, /Selected Grok/);
      assert.match(usage, /grok did not start \(Grok CLI not found\)/);
      const final = await mcp.tool('task_result', { run: reply.run });
      assert.equal(final.isError, false, final.text);
      assert.match(final.text, /Backend attempts: grok\/.* → codex\/gpt-6\.1-sol/);
      assert.match(final.text, /Usage:.*openai-codex\/gpt-6\.1-sol/);
      const chinese = startMcp(service, { SPECIALIST_SUBAGENTS_LANG: 'zh' });
      try {
        await chinese.init(TEST_HOST);
        const translated = await chinese.tool('task_result', { run: reply.run });
        assert.match(translated.text, /后端尝试顺序：grok\/.* → codex\/gpt-6\.1-sol/);
        assert.match(translated.text, /用量：.*openai-codex/);
        assert.doesNotMatch(translated.text, /用量：(本次用量：|Usage:)/);
      } finally {
        await chinese.close();
      }
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('[C-7][O-7] a fresh specialist keeps the requested tier and read-only sandbox', async () => {
    const cwd = tempDir('ssa-fresh-tier-');
    try {
      await service.call('POST', '/backend', { mode: 'codex', max: false });
      const args = { cwd, role: 'explorer', level: 'max', task: 'Map the config keys' };
      const first = JSON.parse((await mcp.tool('seat_start', args)).text);
      await service.waitSeat(first.seat);
      const fork = JSON.parse((await mcp.tool('seat_start', { ...args, fork: 'fresh' })).text);
      assert.equal(fork.fresh, true);
      assert.equal(fork.initial_route.level, 'max');
      assert.deepEqual(fork.initial_route, first.initial_route);
      await service.waitSeat(fork.seat, ['closed']);
      const call = fs.readFileSync(service.env.FAKE_CODEX_CALLS, 'utf8').trim().split('\n')
        .map(line => JSON.parse(line)).findLast(entry => !entry.closing);
      assert.ok(call.args.includes('model_reasoning_effort="xhigh"'));
      assert.equal(call.args[call.args.indexOf('-s') + 1], 'read-only');
      assert.ok(!call.args.includes('resume'));
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('the bolt runs the heavy level, except for a role that stays standard', async () => {
    assert.deepEqual((await service.call('POST', '/backend', { mode: 'codex', max: true })).json, { mode: 'codex', max: true });
    const other = tempDir('ssa-work-');
    try {
      const heavy = JSON.parse((await mcp.tool('seat_start', { role: 'tester', task: 'heavy one', cwd: other })).text);
      assert.deepEqual(heavy.initial_route, { backend: 'codex', model: 'gpt-6.1-sol', level: 'max', effort: 'xhigh' });
      const heavyShown = await service.waitSeat(heavy.seat);
      assert.equal(heavyShown.seat.state, 'done', service.log());
      const heavyUsage = heavyShown.events.find((event) => event.kind === 'usage').body;
      assert.match(heavyUsage, /openai-codex\/gpt-6\.1-sol/);
      assert.match(heavyUsage, /Selected Codex heavy, reasoning xhigh/);
      const readCalls = () => fs.readFileSync(service.env.FAKE_CODEX_CALLS, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      assert.ok(readCalls().at(-1).args.includes('model_reasoning_effort="xhigh"'), 'the effort reaches codex as a config override');

      const light = JSON.parse((await mcp.tool('seat_start', { role: 'handyman', task: 'stays light', cwd: other })).text);
      assert.equal(light.initial_route.level, 'standard');
      const lightShown = await service.waitSeat(light.seat);
      assert.equal(lightShown.seat.state, 'done', service.log());
      const lightUsage = lightShown.events.find((event) => event.kind === 'usage').body;
      assert.match(lightUsage, /openai-codex\/gpt-6\.1-sol/);
      assert.match(lightUsage, /also uses standard for lightning\)/);
      assert.ok(readCalls().at(-1).args.includes('model_reasoning_effort="medium"'), 'the standard effort for the role that stays standard');
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });
});
});

await describe('[O-7] per-run tier', { concurrency: false }, async () => {
  const checked = checkSettings(
    JSON.parse(fs.readFileSync(path.join(REPO, 'presets.json'), 'utf8')),
    Object.keys(JSON.parse(fs.readFileSync(path.join(REPO, 'roles.json'), 'utf8'))),
  );
  const settings = checked.value;
  const best = { mode: 'best', max: false };
  const bolt = { mode: 'codex', max: true };

  it('overrides best, stay_standard and global max without changing the backend chain', () => {
    assert.equal(checked.error, undefined, checked.error);
    for (const [role, choice, original, level, backends] of [
      ['tester', best, 'standard', 'max'],
      ['handyman', bolt, 'standard', 'max'],
      ['leader', best, 'max', 'standard', ['claude', 'codex', 'antigravity']],
      ['tester', bolt, 'max', 'standard'],
    ]) {
      const plain = planFor(role, settings, choice, { backends });
      assert.equal(plain.chain[0].level, original);
      const changed = planFor(role, settings, choice, { backends, level });
      assert.deepEqual(changed.chain.map(step => step.kind), plain.chain.map(step => step.kind));
      assert.ok(changed.chain.every(step => step.level === level));
      assert.equal(changed.chain[0].effort, settings.levels[changed.chain[0].kind][level].effort);
      if (backends) assert.deepEqual(changed.chain.map(step => step.kind), backends);
    }
  });

  it('preserves native Codex search and quota reordering at the requested tier', () => {
    const health = { codex: { ok: true, quota: { fiveHour: 100, weekly: 10 } } };
    const moved = planFor('tester', settings, best, { health, nowMs: 0, level: 'max' });
    assert.equal(moved.chain[0].kind, 'grok');
    assert.ok(moved.chain.every(step => step.level === 'max'));
    const options = { network: true, level: 'max', env: { PATH: '' } };
    const web = planFor('web_researcher', settings, best, options);
    assert.deepEqual(web.chain.map(step => step.kind), ['antigravity', 'codex', 'grok', 'claude', 'deepseek']);
    assert.ok(web.chain.every(step => step.level === 'max'));
    const pinned = planFor('web_researcher', settings, bolt, options);
    assert.equal(pinned.chain[0].kind, 'codex');
    const full = planFor('web_researcher', settings, bolt, { ...options, health, nowMs: 0 });
    assert.deepEqual(full.chain.map(step => step.kind), ['grok', 'claude', 'antigravity', 'codex', 'deepseek']);
    assert.ok(full.chain.every(step => step.level === 'max'));
  });

  it('normalizes tier names and rejects invalid values', () => {
    for (const bad of ['ultra', 'MAXIMUM', 'maxish', 1, true, ['max'], { level: 'max' }]) {
      assert.throws(() => normalizeLevel(bad), /level.*standard.*max/);
      assert.throws(() => planFor('tester', settings, best, { level: bad }), /level.*standard.*max/);
    }
    for (const omitted of [undefined, null, '']) assert.equal(normalizeLevel(omitted), null);
    assert.equal(normalizeLevel(' Max '), 'max');
    assert.equal(normalizeLevel('STANDARD'), 'standard');
  });

  describe('HTTP and MCP dispatch', () => {
    let service;
    let mcp;
    let work;
    let echoLog;

    function recorderRuntime(root) {
      echoLog = path.join(root, 'level-echo.jsonl');
      fs.writeFileSync(path.join(root, 'src', 'level-echo.mjs'), [
        "import fs from 'node:fs';",
        `const log = ${JSON.stringify(echoLog)};`,
        "fs.appendFileSync(log, JSON.stringify({ level: process.env.SPECIALIST_SEAT_LEVEL ?? null }) + '\\n');",
        "fs.writeFileSync(process.env.SPECIALIST_SEAT_RESULT, JSON.stringify({ model: 'fake/level-echo', expertise: 'level echo', tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 }, report: 'LEVEL-ECHO-ANSWER', difficulties: [] }));",
      ].join('\n'));
      const file = path.join(root, 'roles.json');
      const roles = JSON.parse(fs.readFileSync(file, 'utf8'));
      roles.explorer.spawn.args = ['src/level-echo.mjs', '--pi', '{runtime}', '--tools', 'read,grep,find,ls', '-p', '{task}'];
      fs.writeFileSync(file, JSON.stringify(roles, null, 2));
    }

    before(async () => {
      work = tempDir('ssa-level-');
      service = await startService({ prepare: recorderRuntime });
      mcp = startMcp(service);
      await mcp.init(TEST_HOST);
    });
    after(async () => {
      await mcp?.close();
      await service?.stop();
      if (work) fs.rmSync(work, { recursive: true, force: true });
    });

    async function dispatch(args) {
      const out = await mcp.tool('seat_start', { cwd: work, ...args });
      assert.equal(out.isError, false, out.text);
      const reply = JSON.parse(out.text);
      const waited = await mcp.tool('task_wait', { run: reply.run, timeout_seconds: 60 });
      assert.equal(waited.isError, false, waited.text);
      assert.match(waited.text, /done \(exit code 0\)/);
      return reply;
    }

    it('refuses an invalid tier over HTTP and MCP before opening a seat or starting a process', async () => {
      const seats = async () => (await service.call('GET', '/seats')).json.map(row => row.id);
      const before = await seats();
      const args = { role: 'explorer', task: 'LEVEL-BAD', cwd: work, level: 'ultra' };
      const http = await service.call('POST', '/seat/start', args);
      assert.equal(http.status, 400);
      assert.match(http.json.error, /level.*standard.*max.*ultra/);
      const reply = await mcp.tool('seat_start', args);
      assert.equal(reply.isError, true);
      assert.match(reply.text, /level.*standard.*max.*ultra/);
      assert.deepEqual(await seats(), before);
      assert.equal(fs.existsSync(echoLog), false);
    });

    it('applies max to one run and returns the same expert to standard without writing preferences', async () => {
      const file = path.join(service.root, '.data', 'backend-prefer.json');
      const preference = () => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      const before = preference();
      const lastArgs = () => fs.readFileSync(service.env.FAKE_CODEX_CALLS, 'utf8').trim().split('\n')
        .map(line => JSON.parse(line)).filter(call => !call.closing).at(-1).args;
      const heavy = await dispatch({ role: 'tester', task: 'LEVEL-MAX-TASK', level: 'max' });
      assert.equal(heavy.level, 'max');
      assert.deepEqual(heavy.initial_route, { backend: 'codex', model: 'gpt-6.1-sol', level: 'max', effort: 'xhigh' });
      assert.match(heavy.note, /tier for this run: max/);
      assert.ok(lastArgs().includes('model_reasoning_effort="xhigh"'));
      assert.equal(preference(), before);

      const plain = await dispatch({ role: 'tester', task: 'LEVEL-DEFAULT-TASK' });
      assert.equal(plain.seat, heavy.seat);
      assert.equal(plain.initial_route.level, 'standard');
      assert.equal('level' in plain, false);
      assert.doesNotMatch(plain.note, /tier for this run/);
      assert.ok(lastArgs().includes('model_reasoning_effort="medium"'));
      assert.equal(preference(), before);
    });

    it('passes the override to a custom runner only for the requested run', async () => {
      const echo = await dispatch({ role: 'explorer', task: 'LEVEL-ECHO-MAX', level: 'max' });
      assert.equal(echo.level, 'max');
      assert.equal(echo.initial_route, null);
      const plain = await dispatch({ role: 'explorer', task: 'LEVEL-ECHO-DEFAULT' });
      assert.equal('level' in plain, false);
      const levels = fs.readFileSync(echoLog, 'utf8').trim().split('\n').map(line => JSON.parse(line).level);
      assert.deepEqual(levels, ['max', '']);
    });
  });
});

await describe('task-wait', { concurrency: false }, async () => {
// task_wait and task_result against the real daemon with a fake runtime (tests/fakes/fake-sleeper.mjs):
// a run that ends while the caller waits, a run that outlasts the wait, the bridge answering other
// calls while a wait is blocked, and the report taken from the output when a runner left none.







function fakeRuntime(root) {
  fs.copyFileSync(FAKE_SLEEPER, path.join(root, 'src', 'fake-sleeper.mjs'));
  const file = path.join(root, 'roles.json');
  const roles = JSON.parse(fs.readFileSync(file, 'utf8'));
  roles.explorer.spawn.args = ['src/fake-sleeper.mjs', '--pi', '{runtime}', '--tools', 'read,grep,find,ls', '-p', '{task}'];
  fs.writeFileSync(file, JSON.stringify(roles, null, 2));
}

describe('task_wait / task_result', () => {
  let service;
  let mcp;
  let workdir;
  let scratch;

  before(async () => {
    scratch = tempDir('ssa-wait-');
    workdir = tempDir('ssa-work-');
    service = await startService({ env: { FAKE_SLEEPER_PIDS: path.join(scratch, 'pids.json') }, prepare: fakeRuntime });
    mcp = startMcp(service);
    await mcp.init(TEST_HOST);
  });
  after(async () => {
    await mcp?.close();
    await service?.stop();
    for (const dir of [workdir, scratch]) if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  function installWaitCli() {
    const cli = path.join(service.root, 'bin', 'specialist-subagents.mjs');
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.copyFileSync(path.join(REPO, 'bin', 'specialist-subagents.mjs'), cli);
    return cli;
  }

  it('[O-2][O-5][O-7] host wait policy matrix enables task_wait for Codex only in Linux WSL', () => {
    const wslKernelOnly = { platform: 'linux', release: '6.18.58.1-microsoft-standard-WSL2', env: {} };
    const wslEnvOnly = { platform: 'linux', release: '6.8.0-generic', env: { WSL_DISTRO_NAME: 'Ubuntu-26.04' } };
    const wslInteropOnly = { platform: 'linux', release: '6.8.0-generic', env: { WSL_INTEROP: '/run/WSL/500_interop' } };
    const nativeWin = {
      platform: 'win32',
      release: '10.0.26100',
      env: { WSL_DISTRO_NAME: 'Ubuntu-26.04', WSL_INTEROP: '/run/WSL/500_interop', SPECIALIST_SUBAGENTS_DAEMON_PLATFORM: 'win32' },
    };
    const nonWslLinux = {
      platform: 'linux',
      release: '6.8.0-45-generic',
      env: { SPECIALIST_SUBAGENTS_DAEMON_PLATFORM: 'win32' },
    };
    const macOs = { platform: 'darwin', release: '24.3.0', env: { WSL_DISTRO_NAME: 'Ubuntu-26.04' } };

    for (const rt of [wslKernelOnly, wslEnvOnly, wslInteropOnly]) {
      assert.equal(isWslRuntime(rt), true);
      assert.equal(hostDisablesTaskWait('codex-mcp-client', rt), false);
      assert.equal(hostDisablesTaskWait('Codex Desktop', rt), false);
      assert.equal(hostDisablesTaskWait('antigravity-client', rt), true);
      assert.equal(hostDisablesTaskWait('claude-code', rt), false);
      const en = hostWaitHintFor('codex-mcp-client', { run: 77, lang: 'en', runtime: rt });
      const zh = hostWaitHintFor('codex-mcp-client', { run: 77, lang: 'zh', runtime: rt });
      assert.match(en, /Codex on WSL.*task_wait \(run=77\).*task_result \(run=77\)/s);
      assert.match(zh, /Codex（WSL）.*task_wait（run=77）.*task_result（run=77）/s);
    }
    for (const rt of [nativeWin, nonWslLinux, macOs]) {
      assert.equal(isWslRuntime(rt), false);
      assert.equal(hostDisablesTaskWait('codex-mcp-client', rt), true);
      assert.equal(hostDisablesTaskWait('Codex Desktop', rt), true);
      assert.equal(hostDisablesTaskWait('antigravity-client', rt), true);
      assert.equal(hostDisablesTaskWait('claude-code', rt), false);
      assert.doesNotMatch(hostWaitHintFor('codex-mcp-client', { run: 77, lang: 'en', runtime: rt }), /task_wait/);
      assert.doesNotMatch(hostWaitHintFor('codex-mcp-client', { run: 77, lang: 'zh', runtime: rt }), /task_wait/);
    }
  });

  const runningInWsl = isWslRuntime();

  for (const [host, owner, antigravity] of [
    ['antigravity-client', 'codex', true],
    ['codex-mcp-client', 'claude-code', false],
  ]) {
    it(`[O-2] ${host} uses the handshake even when owner names another host`, async () => {
      const cli = antigravity ? installWaitCli() : null;
      const allowWait = !antigravity && runningInWsl;
      const client = startMcp(service, { SPECIALIST_SUBAGENTS_CODEX_NOTIFY: antigravity ? '1' : '0' });
      const checkHint = (text, run = '<run>') => {
        if (allowWait) {
          assert.ok(text.includes(`task_wait (run=${run})`), text);
          assert.ok(text.includes(`task_result (run=${run})`), text);
          assert.doesNotMatch(text, /CLI wait|\.mjs" wait|Antigravity.*(?:background|wake)|background.*Antigravity/i);
          return;
        }
        assert.doesNotMatch(text, /task_wait/);
        if (antigravity) {
          assert.ok(text.includes(`node "${cli.replaceAll('\\', '/')}" wait ${run}`), text);
          assert.match(text, /background.*Antigravity.*wake/);
        } else {
          assert.match(text, /completion notification/i);
          assert.ok(text.includes(`task_result (run=${run})`), text);
          // The general manual also describes Antigravity's shell permissions.
          // Only its wait instructions are inapplicable to this client.
          assert.doesNotMatch(text, /CLI wait|\.mjs" wait|Antigravity.*(?:background|wake)|background.*Antigravity/i);
        }
      };
      try {
        const init = await client.init({ name: host, version: '1' });
        checkHint(init.result.instructions);
        assert.equal((await client.tool('dispatch_guide')).text, init.result.instructions);
        const { tools } = (await client.request('tools/list')).result;
        const expectedTools = allowWait ? TOOLS_EXPECTED : TOOLS_EXPECTED.filter(name => name !== 'task_wait');
        assert.deepEqual(tools.map(t => t.name).sort(), expectedTools);
        if (!allowWait) assert.doesNotMatch(JSON.stringify(tools), /task_wait/);
        for (const name of ['seat_start', 'task_result']) checkHint(tools.find(t => t.name === name).description);

        const reply = await client.tool('seat_start', { role: 'explorer', task: 'finish-after:2000', owner });
        assert.equal(reply.isError, false, reply.text);
        const { seat, run, next, codex_completion } = JSON.parse(reply.text);
        assert.equal(codex_completion, undefined);
        checkHint(next, run);
        if (!antigravity) assert.match(next, /No completion notification registered/);
        checkHint((await client.tool('task_result', { run })).text, run);
        checkHint((await client.tool('seat_show', { seat })).text, run);
        if (allowWait) {
          const waited = await client.tool('task_wait', { run, timeout_seconds: 20 });
          assert.equal(waited.isError, false, waited.text);
          assert.ok(waited.text.includes(`Run #${run} ended`), waited.text);
          assert.match(waited.text, /before\nafter/);
        } else {
          const refused = await client.tool('task_wait', { run });
          assert.equal(refused.isError, true);
          checkHint(refused.text, run);
          if (antigravity) {
            const { stdout } = await runCli(process.execPath, [cli, 'wait', String(run)], {
              env: service.env, cwd: service.root, windowsHide: true, timeout: 20000,
            });
            assert.ok(stdout.includes(`Run #${run} ended`), stdout);
            assert.match(stdout, /before\nafter/);
          } else {
            // Observe completion independently of the simulated Codex session.
            await mcp.tool('task_wait', { run, timeout_seconds: 20 });
          }
        }
        assert.match((await client.tool('task_result', { run })).text, /before\nafter/);
      } finally {
        await client.close();
      }
    });
  }

  it('[O-2] Codex keeps a nonblocking result path when notification registration fails', async () => {
    const client = startMcp(service, { SPECIALIST_SUBAGENTS_CODEX_NOTIFY: '1' });
    try {
      await client.init({ name: 'Codex Desktop' });
      const reply = await client.tool('seat_start', { role: 'explorer', task: 'finish-after:100' });
      assert.equal(reply.isError, false, reply.text);
      const { run, next, codex_completion } = JSON.parse(reply.text);
      assert.equal(codex_completion.state, 'unavailable');
      assert.ok(next.includes(`task_result (run=${run})`));
      assert.match(next, /Completion notification not registered/);
      if (runningInWsl) {
        assert.ok(next.includes(`task_wait (run=${run})`), next);
        assert.doesNotMatch(next, /when notified|CLI wait/);
        const waited = await client.tool('task_wait', { run, timeout_seconds: 20 });
        assert.equal(waited.isError, false, waited.text);
        assert.ok(waited.text.includes(`Run #${run} ended`), waited.text);
      } else {
        assert.doesNotMatch(next, /task_wait|when notified|CLI wait/);
        await mcp.tool('task_wait', { run, timeout_seconds: 20 });
      }
    } finally {
      await client.close();
    }
  });

  if (runningInWsl) {
    it('[O-2][O-5][O-7] WSL Codex task_wait supports timeout, cancellation, and concurrent requests', async () => {
      const client = startMcp(service, { SPECIALIST_SUBAGENTS_CODEX_NOTIFY: '0' });
      try {
        await client.init({ name: 'Codex Desktop', version: '1' });
        const started = JSON.parse((await client.tool('seat_start', { role: 'explorer', task: 'hang' })).text);
        const waiting = client.tool('task_wait', { run: started.run, timeout_seconds: 2 });
        const t0 = Date.now();
        const ping = await client.request('ping');
        assert.deepEqual(ping.result, {});
        const listed = await client.tool('seat_list', {});
        assert.equal(listed.isError, false, listed.text);
        assert.ok(Date.now() - t0 < 1500, 'concurrent MCP calls must not starve behind task_wait');
        const timedOut = await waiting;
        assert.equal(timedOut.isError, false, timedOut.text);
        assert.match(timedOut.text, /still running/i);
        assert.match(timedOut.text, new RegExp(`call task_wait \\(run=${started.run}\\)`));

        const waitUntilCancel = client.tool('task_wait', { run: started.run, timeout_seconds: 15 });
        await client.tool('task_cancel', { seat: started.seat, reason: 'wsl wait cancel test' });
        const cancelled = await waitUntilCancel;
        assert.equal(cancelled.isError, false, cancelled.text);
        assert.ok(cancelled.text.includes(`Run #${started.run} ended`), cancelled.text);
        assert.match(cancelled.text, /cancelled/i);
      } finally {
        await client.close();
      }
    });
  }

  it('[O-2][R-6] core and Leader apply host task_wait visibility consistently with the handshake', async () => {
    for (const [name, antigravity, hint] of [
      ['Antigravity', true, /后台.*wait 123/],
      [' CODEX-MCP-CLIENT ', false, /Codex.*task_result.*run=123/],
    ]) {
      const allowWait = !antigravity && runningInWsl;
      for (const [env, baseCount] of [[{ SPECIALIST_TOOL_PROFILE: 'core' }, 14], [LEAD_ENV, 7]]) {
        const client = startMcp(service, { ...env, SPECIALIST_SUBAGENTS_LANG: 'zh' });
        try {
          if (allowWait) {
            const init = await client.init({ name });
            assert.match(init.result.instructions, /Codex（WSL）.*task_wait/);
            const { tools } = (await client.request('tools/list')).result;
            assert.equal(tools.length, baseCount + 1);
            assert.ok(tools.some(t => t.name === 'task_wait'));
          } else {
            const [init, refused] = await Promise.all([client.init({ name }), client.tool('task_wait', { run: 123 })]);
            assert.doesNotMatch(init.result.instructions, /task_wait/);
            assert.equal(refused.isError, true);
            assert.match(refused.text, hint);
            const { tools } = (await client.request('tools/list')).result;
            assert.equal(tools.length, baseCount);
            assert.doesNotMatch(JSON.stringify(tools), /task_wait/);
          }
        } finally {
          await client.close();
        }
      }
    }
  });

  it('[O-2] other hosts keep blocking waits even when owner names Codex', async () => {
    const client = startMcp(service);
    try {
      for (const name of ['claude-code', 'other-antigravity-client', 'other-codex-client', 'codex-proxy']) {
        const init = await client.init({ name, version: '1' });
        assert.match(init.result.instructions, /task_wait/);
        const { tools } = (await client.request('tools/list')).result;
        assert.deepEqual(tools.map(t => t.name).sort(), TOOLS_EXPECTED);
      }
      const reply = await client.tool('seat_start', { role: 'explorer', task: 'finish-after:100', owner: 'codex-mcp-client' });
      const { run, next } = JSON.parse(reply.text);
      assert.match(next, /task_wait/);
      assert.match((await client.tool('task_wait', { run, timeout_seconds: 20 })).text, /ended/);
    } finally {
      await client.close();
    }
  });

  it('[O-2][O-5] ordinary hosts pin all three wait and result hints to the original run across seat reuse', async () => {
    const cli = installWaitCli();
    function checkTargets({ run, next }, zh) {
      assert.ok(next.includes(`node "${cli.replaceAll('\\', '/')}" wait ${run}${zh ? '，' : ' '}`), next);
      for (const tool of ['task_wait', 'task_result']) {
        assert.ok(next.includes(zh ? `${tool}（run=${run}）` : `${tool} (run=${run})`), next);
      }
      assert.doesNotMatch(next, /seat=|wait seat-/);
    }
    const started = JSON.parse((await mcp.tool('seat_start', { role: 'explorer', task: 'finish-after:1500', cwd: workdir })).text);
    assert.equal(started.initial_route, null, 'a custom runner chooses its own backend');
    assert.ok(Number.isSafeInteger(started.run) && started.run > 0, 'dispatch returns the admitted task event id');
    checkTargets(started, false);
    const t0 = Date.now();
    const waited = await mcp.tool('task_wait', { seat: started.seat, run: started.run, timeout_seconds: 20 });
    assert.equal(waited.isError, false, waited.text);
    assert.ok(Date.now() - t0 >= 1000, 'it actually waited');
    assert.match(waited.text, /^Run #\d+ ended/);
    assert.match(waited.text, /done \(exit code 0\)/);
    // The fake sleeper writes no report field: the report is the output after the last tool line.
    assert.match(waited.text, /last section extracted from output/);
    assert.match(waited.text, /before\nafter/);
    assert.match(waited.text, /Verdict: not recorded\. After review, use seat_verdict/);

    // An ended run is answered at once.
    const again = await mcp.tool('task_wait', { seat: started.seat, timeout_seconds: 1 });
    assert.match(again.text, /ended/);
    const result = await mcp.tool('task_result', { seat: `${started.seat}#${/run #(\d+)/i.exec(waited.text)[1]}` });
    assert.match(result.text, /before\nafter/);

    const chinese = startMcp(service, { SPECIALIST_SUBAGENTS_LANG: 'zh' });
    let reused;
    try {
      await chinese.init(TEST_HOST);
      reused = JSON.parse((await chinese.tool('seat_start', { role: 'explorer', task: 'finish-after:100', cwd: workdir })).text);
    } finally {
      await chinese.close();
    }
    assert.equal(reused.seat, started.seat);
    assert.ok(Number.isSafeInteger(reused.run) && reused.run > started.run, 'a reused seat has a distinct run id');
    checkTargets(reused, true);
    const second = await mcp.tool('task_wait', { run: reused.run, timeout_seconds: 20 });
    assert.equal(second.isError, false, second.text);
    assert.ok(second.text.includes(`run #${reused.run}`));
    // Follow the first reply only after the second run has finished.
    const [, cliRun] = /" wait (\d+)/.exec(started.next);
    const { stdout } = await runCli(process.execPath, [cli, 'wait', cliRun], {
      env: service.env, cwd: service.root, windowsHide: true, timeout: 20000,
    });
    const firstWait = await mcp.tool('task_wait', { run: started.run, timeout_seconds: 1 });
    const first = await mcp.tool('task_result', { run: started.run });
    for (const text of [stdout, firstWait.text, first.text]) {
      assert.ok(text.includes(`run #${started.run} `), text);
      assert.match(text, /Task:.*finish-after:1500/);
      assert.match(text, /before\nafter/);
    }
  });

  it('says a run outlasting the wait is still going, and the bridge keeps answering other calls meanwhile', async () => {
    const started = JSON.parse((await mcp.tool('seat_start', { role: 'explorer', task: 'hang' })).text);
    const waiting = mcp.tool('task_wait', { seat: started.seat, timeout_seconds: 3 });
    // Asked while the wait is blocked: answered before it, not queued behind it.
    const t0 = Date.now();
    const ping = await mcp.request('ping');
    assert.deepEqual(ping.result, {});
    const result = await mcp.tool('task_result', { seat: started.seat });
    assert.ok(Date.now() - t0 < 2500, 'other calls did not wait for task_wait');
    assert.match(result.text, /running/);
    assert.match(result.text, /task_wait/);

    const waited = await waiting;
    assert.equal(waited.isError, false, waited.text);
    assert.match(waited.text, /running/);
    assert.match(waited.text, /call task_wait \(run=\d+\)/);
    assert.match(waited.text, /Last output: hanging/);

    await mcp.tool('seat_close', { seat: started.seat, reason: 'test over' });
    const closed = await mcp.tool('task_wait', { seat: started.seat, timeout_seconds: 10 });
    assert.match(closed.text, /cancelled/);
  });

  it('refuses a call that names no run', async () => {
    const reply = await mcp.tool('task_wait', {});
    assert.equal(reply.isError, true);
    assert.match(reply.text, /at least one of seat or run/);
  });
});
});
