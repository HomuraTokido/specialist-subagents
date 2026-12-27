import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { FAKE_CLAUDE, sleep, startService } from './lib/sandbox.mjs';

const runnerStatus = '(Loading mode: fresh)';

describe('historical records after a Claude session disappears', () => {
  let service;

  before(async () => {
    const env = { SPECIALIST_CLAUDE_BIN: FAKE_CLAUDE, FAKE_CLAUDE_MODE_FILE: '', FAKE_BRAIN_LOG: '' };
    service = await startService({
      env,
      prepare(root) {
        env.FAKE_CLAUDE_CALLS = path.join(root, 'claude-calls.jsonl');
        const file = path.join(root, 'roles.json');
        const roles = JSON.parse(fs.readFileSync(file, 'utf8'));
        roles.coder.backends = ['claude'];
        fs.writeFileSync(file, JSON.stringify(roles));
      },
    });
  });

  after(async () => { await service?.stop(); });

  function withLedger(fn, write = false) {
    const db = new DatabaseSync(service.env.SPECIALIST_SUBAGENTS_DB, { readOnly: !write });
    try {
      if (write) db.exec('PRAGMA busy_timeout = 5000');
      return fn(db);
    } finally {
      db.close();
    }
  }

  function oldRows({ seat, run, exit }) {
    return withLedger((db) => ({
      runs: db.prepare('SELECT * FROM runs WHERE seat = ? AND task_seq = ? ORDER BY id').all(seat, run),
      events: db.prepare('SELECT * FROM events WHERE seat = ? AND seq BETWEEN ? AND ? ORDER BY seq').all(seat, run, exit),
    }));
  }

  async function seedHistory(source, { sessionless = false } = {}) {
    const cwd = fs.mkdtempSync(path.join(service.root, 'history-'));
    const opened = await service.call('POST', '/seat/open', { role: 'coder' });
    assert.equal(opened.status, 200, opened.text);
    const { seat } = opened.json;
    const missing = sessionless ? null
      : path.join(service.env.CLAUDE_CONFIG_DIR, 'projects', seat, '01234567-89ab-4def-8123-456789abcdef.jsonl');
    const marker = `HISTORY-EVIDENCE-${source.toUpperCase()}`;
    const text = `事实：recovery=${marker}\n`;
    const history = withLedger((db) => {
      db.prepare("UPDATE seats SET cwd = ?, session_file = ?, state = 'done' WHERE id = ?").run(cwd, missing, seat);
      const at = new Date().toISOString();
      const add = db.prepare('INSERT INTO events (seat, kind, body, at) VALUES (?, ?, ?, ?)');
      const run = Number(add.run(seat, 'task', 'Inspect the previous fixture', at).lastInsertRowid);
      if (source === 'stdout') {
        add.run(seat, 'stdout', '· inspect fixture', at);
        add.run(seat, 'stdout', text.trim(), at);
      }
      if (source === 'status-only') add.run(seat, 'stdout', runnerStatus, at);
      const exit = Number(add.run(seat, 'exit', '0', at).lastInsertRowid);
      const reportDir = path.join(service.root, '.data', 'reports', seat);
      const defaultReport = path.join(reportDir, `${run}.md`);
      const report = source === 'registered' ? path.join(reportDir, 'registered.md')
        : source === 'legacy' ? defaultReport : null;
      if (source === 'registered') {
        db.prepare(`INSERT INTO runs (seat, expert, task_seq, started_at, ended_at, state, load, session_file, report_file)
          VALUES (?, ?, ?, ?, ?, 'done', 'fresh', ?, ?)`).run(seat, seat, run, at, at, missing, report);
      }
      return { seat, run, exit, cwd, missing, marker, text, reportDir, defaultReport, report };
    }, true);
    if (history.report) {
      fs.mkdirSync(history.reportDir, { recursive: true });
      fs.writeFileSync(history.report, text, { flag: 'wx' });
    }
    return history;
  }

  function mainCalls() {
    const file = service.env.FAKE_CLAUDE_CALLS;
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
      .map((line) => JSON.parse(line)).filter((call) => !call.closing);
  }

  async function runAndCapture(cwd, options = {}) {
    const mark = mainCalls().length;
    const reply = await service.call('POST', '/seat/start', { role: 'coder', cwd, task: 'Continue the work in this fixture.', ...options });
    assert.equal(reply.status, 200, reply.text);
    const { seat, run } = reply.json;
    assert.ok(Number.isInteger(run), reply.text);
    const deadline = Date.now() + 30000;
    for (;;) {
      const result = await service.call('GET', `/run?seat=${seat}&run=${run}`);
      assert.equal(result.status, 200, result.text);
      if (result.json.run?.ended) {
        assert.equal(result.json.run.status, 'done', result.text);
        break;
      }
      if (Date.now() >= deadline) assert.fail(`Run ${run} on ${seat} did not finish\n${service.log()}`);
      await sleep(100);
    }
    const calls = mainCalls().slice(mark);
    assert.equal(calls.length, 1, 'one main Claude call');
    const { args, prompt } = calls[0];
    assert.ok(!args.some((arg) => arg === 'resume' || arg === '--resume' || arg.startsWith('--resume=')));
    const saved = withLedger((db) => db.prepare('SELECT load, had_records, expert, report_file FROM runs WHERE seat = ? AND task_seq = ?').get(seat, run));
    assert.ok(saved, 'the new run is in the ledger');
    return { started: reply.json, prompt, saved };
  }

  for (const [source, label] of [
    ['registered', 'the registered report'],
    ['legacy', 'the default report for a task without a runs row'],
    ['stdout', 'the earlier task’s stdout tail when there is no report'],
  ]) {
    it(`[C-1][C-5] reloads ${label} after the session goes missing`, async () => {
      const history = await seedHistory(source);
      const snapshot = oldRows(history);
      assert.equal(snapshot.runs.length, source === 'registered' ? 1 : 0);
      const { started, prompt, saved } = await runAndCapture(history.cwd, { task: '问：recovery' });
      assert.equal(started.seat, history.seat);
      assert.equal(started.reused, true);
      assert.equal(saved.load, 'loaded');
      assert.equal(saved.had_records, 1);
      assert.ok(prompt.includes(history.marker), `the actual prompt contains evidence from ${label}`);
      assert.ok(fs.readFileSync(saved.report_file, 'utf8').includes('recovery=' + history.marker),
        'the next task can answer using that evidence');
      if (history.report) {
        assert.ok(prompt.includes(history.report), 'the prompt names the surviving report path');
        assert.equal(fs.readFileSync(history.report, 'utf8'), history.text);
      } else {
        const markerAt = prompt.indexOf(history.marker);
        const excerpt = prompt.slice(Math.max(0, markerAt - 512), markerAt + 512);
        assert.match(excerpt, /\bstdout\b|\boutput\b|输出/i, 'the prompt identifies output as the source');
        assert.match(excerpt, new RegExp(`\\b${history.run}\\b`), 'the source names the earlier task');
        assert.ok(!prompt.includes(history.reportDir + path.sep), 'there is no historical report path to list');
      }
      assert.equal(fs.existsSync(history.defaultReport), source === 'legacy', 'no historical report was created');
      assert.ok(!fs.existsSync(history.missing), 'the missing session was not recreated');
      assert.deepEqual(oldRows(history), snapshot, 'the historical ledger rows are unchanged');
    });
  }

  it('[C-1] a returning expert with only runner status gets no historical excerpt', async () => {
    const history = await seedHistory('status-only', { sessionless: true });
    const { started, prompt, saved } = await runAndCapture(history.cwd);
    assert.equal(started.seat, history.seat);
    assert.equal(started.reused, true);
    assert.equal(saved.load, 'fresh');
    const shown = await service.call('GET', `/seats/${started.seat}?run=${started.run}&tail=all`);
    assert.equal(shown.status, 200, shown.text);
    const notices = shown.json.events.filter((event) => event.kind === 'session').map((event) => event.body);
    const firstVisit = /首次|第一次|第一单|\bfirst (?:visit|(?:completed )?run|task|time)\b/i;
    for (const note of [started.note, ...notices]) assert.doesNotMatch(note, firstVisit);
    assert.ok(!prompt.includes(runnerStatus), 'runner status does not become historical evidence');
    assert.ok(!prompt.includes('Inspect the previous fixture'), 'the old task is not an excerpt');
  });

  it('[C-1][C-7] a context fork loads the surviving report and files its report under the expert', async () => {
    const history = await seedHistory('registered', { sessionless: true });
    const { started, prompt, saved } = await runAndCapture(history.cwd, { fork: 'context' });
    assert.notEqual(started.seat, history.seat);
    assert.equal(started.fork, true);
    assert.equal(started.reused, true);
    assert.equal(started.expert, history.seat);
    assert.equal(saved.expert, history.seat);
    assert.equal(saved.load, 'loaded');
    assert.equal(saved.had_records, 1);
    assert.ok(prompt.includes(history.marker) && prompt.includes(history.report));
    assert.ok(saved.report_file && fs.statSync(saved.report_file).isFile());
  });

  it('[C-1][C-7] a fresh fork starts without the missing-session fallback', async () => {
    const history = await seedHistory('registered');
    const { started, prompt, saved } = await runAndCapture(history.cwd, { fork: 'fresh' });
    assert.notEqual(started.seat, history.seat);
    assert.equal(started.fresh, true);
    assert.equal(saved.expert, history.seat);
    assert.equal(saved.load, 'fresh');
    assert.equal(saved.had_records, 0);
    for (const historical of [history.marker, history.report, history.missing]) {
      assert.ok(!prompt.includes(historical), 'the fresh fork receives none of the earlier records');
    }
  });
});
