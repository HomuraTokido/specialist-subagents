import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { FAKE_CODEX_BRAIN, sleep, startService } from './lib/sandbox.mjs';
import { loadStore } from './lib/store.mjs';
import { workerStart } from '../src/proc.mjs';

// Plant the exact state at each crash boundary. Only the temp ledger survives a
// restart. No runtime is launched and no sleep races a process or a Git await.
async function fixture(t) {
  const previous = process.env.SPECIALIST_SUBAGENTS_DB;
  const { store, file, cleanup } = await loadStore();
  if (previous === undefined) delete process.env.SPECIALIST_SUBAGENTS_DB;
  else process.env.SPECIALIST_SUBAGENTS_DB = previous;
  t.after(cleanup);
  const cwd = path.dirname(file);
  const role = 'explorer';
  const open = (options = {}) => store.openSeat({ role, cwd, ...options }).seat;
  const admit = (seat = open(), { running = true, tracked = true } = {}) => {
    const { seq } = store.recordEvent({ seat, kind: 'task', body: 'fake task' });
    if (tracked) store.startRun({ seat, taskSeq: seq, load: 'fresh' });
    if (running) store.bindSeat({ seat, handle: 'pid', pid: 2147483000 });
    return { seat, seq };
  };
  const restart = async (results = []) => {
    const service = await startService({
      env: { SPECIALIST_SUBAGENTS_DB: file },
      prepare(root) {
        for (const { seat, seq } of results) {
          const dir = path.join(root, '.data', 'run', seat);
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ named: false, runKey: `${seat}#${seq}` }));
          fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ report: 'fake report', backlog: 'from result' }));
        }
      },
    });
    try {
      // Read the ledger directly after /health. A GET /seats would itself
      // reconcile dead pids and could hide a broken startup sweep.
      for (const { seat } of results) assert.notEqual(store.seatById(seat).state, 'running', service.log());
    } finally {
      await service.stop();
    }
  };
  function ended({ seat, seq }, status, state = status) {
    assert.equal(store.seatById(seat).state, state);
    const { run } = store.runSummary({ seat, run: seq });
    assert.equal(run.ended, true);
    assert.equal(run.status, status);
    const row = store.runByTask(seat, seq);
    assert.equal(row.state, status);
    assert.ok(row.ended_at);
    return row;
  }
  return { store, file, role, cwd, open, admit, restart, ended };
}

test('[G-2][C-6] restart before spawn and after result cleanup settles each admission once', async (t) => {
  const { store, role, cwd, open, admit, restart, ended } = await fixture(t);
  const empty = open();
  const early = admit(open(), { running: false, tracked: false });
  const preparing = admit(open(), { running: false });
  const settling = admit();
  const exited = admit();
  store.recordEvent({ seat: exited.seat, kind: 'exit', body: '0' });
  const fork = admit(open({ fork: true, parent: settling.seat }));
  const archived = open({ fork: true, parent: settling.seat });
  store.closeSeat({ seat: archived, reason: 'already archived' });
  const retired = store.seatById(archived);

  // A stale result cannot belong to a task that never started a process.
  await restart([early, preparing]);
  const first = ended(settling, 'interrupted');
  await restart();
  assert.equal(store.seatById(empty).state, 'open');
  assert.deepEqual(store.listEvents(empty), []);
  assert.equal(store.runSummary({ run: early.seq }).run.status, 'interrupted');
  assert.equal(store.runByTask(early.seat, early.seq), null);
  ended(preparing, 'interrupted');
  assert.deepEqual(ended(settling, 'interrupted'), first);
  ended(exited, 'done');
  assert.deepEqual(store.listEvents(exited.seat).map(e => e.kind), ['task', 'exit']);
  assert.equal(ended(fork, 'interrupted', 'closed').expert, settling.seat);
  assert.deepEqual(store.listEvents(fork.seat).map(e => e.kind), ['task', 'interrupted', 'close']);
  assert.deepEqual(store.seatById(archived), retired);
  for (const { seat } of [early, preparing, settling]) {
    assert.deepEqual(store.listEvents(seat).map(e => e.kind), ['task', 'interrupted']);
    assert.equal(store.claimNamedSeat({ seat, role, cwd }).seat, seat);
  }
});

test('[G-2][L-5][C-6] persisted stops outrank checkpoints and stay with their own task', async (t) => {
  const { store, role, cwd, admit, restart, ended } = await fixture(t);
  const cancelled = admit();
  const timeout = admit();
  const reuse = admit();
  for (const { seat } of [cancelled, timeout, reuse]) {
    store.setSeatProfile({ seat, backlog: 'keep this' });
    store.recordEvent({ seat, kind: seat === timeout.seat ? 'timeout' : 'cancelled', body: seat === timeout.seat ? 'limit' : 'task_cancel' });
  }
  await restart([cancelled, timeout, reuse]);
  const first = ended(cancelled, 'cancelled', 'done');
  ended(timeout, 'timeout', 'failed');
  const old = ended(reuse, 'cancelled', 'done');
  assert.equal(store.claimNamedSeat({ seat: reuse.seat, role, cwd }).seat, reuse.seat);
  const next = admit(reuse.seat);
  assert.equal(store.stoppedRunState(next.seat, next.seq), null);
  await restart([cancelled, timeout, next]);
  assert.deepEqual(ended(cancelled, 'cancelled', 'done'), first);
  ended(timeout, 'timeout', 'failed');
  for (const { seat } of [cancelled, timeout]) {
    assert.equal(store.seatById(seat).backlog, 'keep this');
    assert.deepEqual(store.listEvents(seat).map(e => e.kind), ['task', seat === timeout.seat ? 'timeout' : 'cancelled']);
  }
  assert.deepEqual(store.runByTask(reuse.seat, reuse.seq), old);
  ended(next, 'done');
  assert.equal(store.seatById(next.seat).backlog, 'from result');
  assert.equal(store.countEventsAfter({ seat: next.seat, kind: 'exit', seq: next.seq }), 1);
});

test('[G-2][C-6] adoption rejection ends the run even if the role was retired', async (t) => {
  const { store, file, admit, restart, ended } = await fixture(t);
  const orphan = admit();
  const db = new DatabaseSync(file);
  try {
    db.prepare("UPDATE seats SET role = 'retired-role' WHERE id = ?").run(orphan.seat);
  } finally {
    db.close();
  }
  await restart([orphan]);
  ended(orphan, 'interrupted');
  const events = store.listEvents(orphan.seat).filter(e => e.kind === 'interrupted');
  assert.equal(events.length, 1);
  assert.match(events[0].body, /could not adopt/);
});

test('[G-2][L-5] read reconciliation leaves preparation and supervised teardown to their owner', async (t) => {
  const { store, open, admit, ended } = await fixture(t);
  const preparing = admit(open(), { running: false });
  const settling = admit();
  store.superviseSeat(settling.seat);
  store.recordEvent({ seat: settling.seat, kind: 'timeout', body: 'limit' });
  assert.deepEqual(store.reconcileRunning(), []);
  assert.equal(store.seatById(preparing.seat).state, 'open');
  assert.equal(store.runByTask(settling.seat, settling.seq).ended_at, null);
  store.superviseSeat(settling.seat, false);
  assert.deepEqual(store.reconcileRunning(), [settling.seat]);
  ended(settling, 'timeout', 'failed');
  assert.deepEqual(store.reconcileRunning(), []);
  assert.deepEqual(store.listEvents(settling.seat).map(e => e.kind), ['task', 'timeout']);
});

test('[G-2][C-6] a failed seat update rolls back the run and event together', async (t) => {
  const { store, file, admit, ended } = await fixture(t);
  const orphan = admit();
  const db = new DatabaseSync(file);
  try {
    db.exec(`CREATE TRIGGER reject_recovery BEFORE UPDATE OF state ON seats
      BEGIN SELECT RAISE(ABORT, 'fake write failure'); END`);
    assert.throws(() => store.reconcileRunning(), /fake write failure/);
    assert.equal(store.seatById(orphan.seat).state, 'running');
    assert.equal(store.runByTask(orphan.seat, orphan.seq).ended_at, null);
    assert.deepEqual(store.listEvents(orphan.seat).map(e => e.kind), ['task']);
    db.exec('DROP TRIGGER reject_recovery');
  } finally {
    db.close();
  }
  assert.deepEqual(store.reconcileRunning(), [orphan.seat]);
  ended(orphan, 'interrupted');
  assert.deepEqual(store.listEvents(orphan.seat).map(e => e.kind), ['task', 'interrupted']);
});

test('[G-2][C-1] adoption resumes the actual fallback model once to write the 80% hand-off', async (t) => {
  const { store, file, admit } = await fixture(t);
  const { seat, seq } = admit();
  const id = '12345678-2222-3333-4444-555555555555';
  const model = 'review-fallback';
  const service = await startService({
    env: { SPECIALIST_SUBAGENTS_DB: file, SPECIALIST_CODEX_JS: FAKE_CODEX_BRAIN },
    prepare(root) {
      const dir = path.join(root, '.data', 'run', seat);
      fs.mkdirSync(dir, { recursive: true });
      const chain = [
        { kind: 'grok', model: 'unused', level: 'standard' },
        { kind: 'codex', level: 'standard', model, effort: 'medium', context_tokens: 828400 },
      ];
      const sessionFile = path.join(root, 'home', '.codex', 'sessions', `rollout-2026-01-01T00-00-00-${id}.jsonl`);
      fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
      fs.writeFileSync(sessionFile, JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: {
        model_context_window: 828400, last_token_usage: { total_tokens: 662720 },
        total_token_usage: { input_tokens: 1000, output_tokens: 50 },
      } } }) + '\n');
      fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ runKey: `${seat}#${seq}`, plan: { chain } }));
      fs.writeFileSync(path.join(dir, 'result.json.attempt'), JSON.stringify({ index: 1 }));
      fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({
        sessionFile, report: '事实：delta=4', load: 'resumed',
      }));
    },
  });
  try {
    const deadline = Date.now() + 15000;
    while (!store.handoffNodeDone({ seat, node: 'context-80' }) && Date.now() < deadline) await sleep(100);
    assert.equal(store.runByTask(seat, seq).state, 'done');
    const events = store.listEvents(seat);
    assert.equal(events.filter(e => e.kind === 'handoff').length, 1, JSON.stringify(events.slice(-6)) + service.log());
    assert.equal(events.filter(e => e.kind === 'task').length, 2, 'one original task and one hand-off');
    const calls = fs.readFileSync(service.env.FAKE_CODEX_CALLS, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.ok(calls.some(c => c.args.includes('resume') && c.args.includes(id) && c.args.includes(model)));
  } finally { await service.stop(); }
});

test('[G-2][C-6] an adopted seat becomes idle only with its run already ended', async (t) => {
  const { file, admit, restart, ended } = await fixture(t);
  const target = admit();
  const db = new DatabaseSync(file);
  try {
    db.exec(`CREATE TRIGGER require_completed_run BEFORE UPDATE OF state ON seats
      WHEN NEW.state = 'done' AND EXISTS (
        SELECT 1 FROM runs WHERE seat = NEW.id AND ended_at IS NULL
      ) BEGIN SELECT RAISE(ABORT, 'attempt to release a busy seat'); END`);
    await restart([target]);
    ended(target, 'done');
  } finally { db.close(); }
});

test('[G-2][X-4] a live PID outside the recorded launch window is never adopted as a worker', async (t) => {
  const { store, file, admit, ended } = await fixture(t);
  const target = admit();
  const latest = Date.now() - (process.uptime() + 300) * 1000;
  store.bindSeat({ seat: target.seat, pid: process.pid, handle: 'pid' });
  store.recordEvent({ seat: target.seat, kind: 'worker_start', body: JSON.stringify({
    pid: process.pid, earliest: latest - 100, latest,
  }) });
  const service = await startService({ env: { SPECIALIST_SUBAGENTS_DB: file } });
  try {
    const until = Date.now() + 15000;
    while (store.seatById(target.seat).state === 'running' && Date.now() < until) await sleep(100);
    ended(target, 'interrupted');
  } finally { await service.stop(); }
});

test('[G-2] a retired role keeps its live worker slot until the worker has exited', async (t) => {
  const { store, file, admit, ended } = await fixture(t);
  const target = admit();
  const earliest = Date.now();
  // An isolated worker that exits on EOF. No signals are sent to any process.
  const worker = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
    stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true,
  });
  const exited = once(worker, 'exit');
  await once(worker, 'spawn');
  t.after(() => { if (!worker.stdin.destroyed) worker.stdin.end(); });
  store.bindSeat({ seat: target.seat, handle: 'pid', pid: worker.pid });
  store.recordEvent({ seat: target.seat, kind: 'worker_start',
    body: JSON.stringify(workerStart(worker.pid, earliest)) });
  const db = new DatabaseSync(file);
  try {
    db.prepare("UPDATE seats SET role = 'retired-role' WHERE id = ?").run(target.seat);
  } finally { db.close(); }
  const service = await startService({ env: { SPECIALIST_SUBAGENTS_DB: file, SPECIALIST_SUBAGENTS_MAX_CONCURRENCY: '1' } });
  try {
    // Wait beyond initial adoption. An immediate /pool could still report
    // a busy seat before an incorrect identity probe released it.
    await sleep(1200);
    const pool = await service.call('GET', '/pool');
    assert.equal(pool.json.running, 1);
    assert.equal(store.seatById(target.seat).state, 'running');
    worker.stdin.end();
    await exited;
    const until = Date.now() + 15000;
    while (store.seatById(target.seat).state === 'running' && Date.now() < until) await sleep(100);
    ended(target, 'interrupted');
  } finally { await service.stop(); }
});

test('[G-2][L-5] closing an orphan finalizes only the cancelled run and never reopens the seat', async (t) => {
  const { store, admit, restart, ended } = await fixture(t);
  const target = admit();
  const [orphan] = store.unsupervisedRuns({ startup: true });
  store.recordEvent({ seat: target.seat, kind: 'cancelled', body: 'seat_close' });
  store.closeSeat({ seat: target.seat, reason: 'role removed during restart' });
  const before = ended(target, 'cancelled', 'closed');
  assert.equal(store.settleOrphan(orphan, 'late adoption failure'), null);
  await restart([target]);
  assert.deepEqual(ended(target, 'cancelled', 'closed'), before);
});
