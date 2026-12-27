import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { zstdCompressSync } from 'node:zlib';
import { handoffNote, sessionText } from '../src/cli-runner.mjs';
import { codexQuotaIn, codexTokenTotalIn, readLatestCodexQuota } from '../src/presets.mjs';
import { prepareSessionFile, resolveSessionFile, sameSessionFile } from '../src/session-files.mjs';
import { sessionKind } from '../src/session-kind.mjs';
import { readSessionPressure, sessionPressure } from '../src/session-pressure.mjs';
import { FAKE_CODEX_BRAIN, sleep, startService, tempDir } from './lib/sandbox.mjs';

const unavailable = /previous session file unavailable|原会话文件已不可用/i;
const firstVisit = /first (?:visit|completed run)|no prior records|第一次来|第一单|没有记录/i;

function listsRecord(prompt, label, file) {
  const record = `- ${label}：${file}`;
  return prompt.split('\n').some((line) => line === record || line.startsWith(record + '（'));
}

describe('compressed Codex sessions', () => {
  let service;
  let scratch;

  before(async () => {
    scratch = tempDir('ssa-codex-zstd-');
    const world = path.join(scratch, 'world.json');
    fs.writeFileSync(world, '{}\n');
    service = await startService({
      env: {
        SPECIALIST_CODEX_JS: FAKE_CODEX_BRAIN,
        FAKE_CODEX_ARCHIVE_ON_CLOSE: path.join(fs.realpathSync(scratch), 'archive-on-close'),
        FAKE_WORLD: world,
        FAKE_BRAIN_LOG: '',
        FAKE_CLOSING_CONTEXT_BREAK_FILE: '',
      },
      prepare(root) {
        const file = path.join(root, 'roles.json');
        const roles = JSON.parse(fs.readFileSync(file, 'utf8'));
        roles.coder.backends = ['codex'];
        fs.writeFileSync(file, JSON.stringify(roles));
      },
    });
  });

  after(async () => {
    try {
      await service?.stop();
    } finally {
      if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  function mainCalls() {
    return fs.readFileSync(service.env.FAKE_CODEX_CALLS, 'utf8').split('\n').filter(Boolean)
      .map((line) => JSON.parse(line)).filter((call) => !call.closing);
  }

  function savedRun({ seat, run }) {
    const db = new DatabaseSync(service.env.SPECIALIST_SUBAGENTS_DB, { readOnly: true });
    try {
      return db.prepare('SELECT load, session_file FROM runs WHERE seat = ? AND task_seq = ?').get(seat, run);
    } finally {
      db.close();
    }
  }

  async function runToExit(cwd, task) {
    const started = await service.call('POST', '/seat/start', { role: 'coder', cwd, task });
    assert.equal(started.status, 200, started.text);
    const { seat, run, note } = started.json;
    assert.ok(Number.isInteger(run), started.text);
    const deadline = Date.now() + 30000;
    for (;;) {
      const shown = await service.call('GET', `/seats/${seat}?run=${run}&tail=all`);
      assert.equal(shown.status, 200, shown.text);
      const exit = shown.json.events.find((event) => event.kind === 'exit');
      if (exit && !['running', 'open'].includes(shown.json.seat.state)) {
        assert.equal(exit.body, '0', service.log());
        assert.equal(shown.json.seat.state, 'done', shown.text);
        const result = await service.call('GET', `/run?seat=${seat}&run=${run}`);
        assert.equal(result.status, 200, result.text);
        const report = result.json.run.report;
        assert.ok(report?.text, result.text);
        const notices = [note, ...shown.json.events.filter((event) => event.kind === 'session' || event.kind === 'load')
          .map((event) => event.body)].join('\n');
        const usage = shown.json.events.find(e => e.kind === 'usage' && e.seq > run)?.body;
        return { seat, run, report, notices, usage, session: shown.json.seat.session_file };
      }
      if (Date.now() >= deadline) assert.fail(`No exit for ${seat} run ${run}\n${shown.text}\n${service.log()}`);
      await sleep(100);
    }
  }

  async function seedSession(project, archive) {
    const cwd = path.join(scratch, project);
    fs.mkdirSync(cwd);
    const facts = path.join(cwd, 'facts.txt');
    fs.writeFileSync(facts, '事实：colour=teal\n');
    const first = await runToExit(cwd, '读文件：facts.txt');
    assert.doesNotMatch(first.report.text, /teal/);

    const plain = first.session;
    const sessions = path.join(service.env.CODEX_HOME, 'sessions');
    assert.ok(plain?.startsWith(sessions + path.sep), `expected a sandbox Codex rollout: ${plain}`);
    const uuid = path.basename(plain).match(/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl$/i)?.[1];
    assert.ok(uuid, `expected a thread UUID in ${plain}`);
    const content = fs.readFileSync(plain);
    assert.match(content.toString('utf8'), /事实：colour=teal/);
    const bytes = archive(content);
    const compressed = `${plain}.zst`;
    fs.writeFileSync(compressed, bytes);
    fs.renameSync(plain, `${plain}.unavailable`);
    fs.unlinkSync(facts);
    assert.equal(savedRun(first).session_file, plain);
    return { cwd, first, plain, compressed, bytes, uuid };
  }

  async function askColour(cwd) {
    const before = mainCalls().length;
    const second = await runToExit(cwd, '问：colour');
    const calls = mainCalls().slice(before);
    assert.equal(calls.length, 1, 'one main Codex call for the second run');
    return { second, call: calls[0] };
  }

  async function readPlainPressure(file, jsonl) {
    const dir = fs.mkdtempSync(path.join(scratch, 'plain-pressure-'));
    const reference = path.join(dir, path.basename(file));
    fs.writeFileSync(reference, jsonl);
    return (await readSessionPressure(reference)).pressure;
  }

  it('[C-1][C-5] resumes the original Codex thread from its compressed rollout', async () => {
    const { cwd, first, plain, compressed, bytes, uuid } = await seedSession('valid', zstdCompressSync);
    const { second, call } = await askColour(cwd);
    assert.equal(second.seat, first.seat);
    const resume = call.args.indexOf('resume');
    assert.ok(resume >= 0, 'the main Codex call resumes the compressed rollout');
    assert.equal(call.args[resume + 1], uuid);
    assert.match(second.report.text, /答：colour=teal（出处：出自上一单/);
    assert.ok(listsRecord(call.prompt, '会话记录', compressed), 'the raw record list points to the compressed rollout');
    assert.doesNotMatch(second.notices + '\n' + call.prompt, unavailable);
    assert.deepEqual(fs.readFileSync(compressed), bytes, 'the compressed rollout is unchanged');
    assert.ok(fs.statSync(plain).isFile(), 'Codex restored the plain rollout');
    assert.equal(second.session, plain, 'the seat stores the restored plain rollout');
    const saved = savedRun(second);
    assert.equal(saved.load, 'resumed');
    assert.equal(saved.session_file, plain);
    // The fake emits a cumulative counter. The pre-compression turns are not billed again.
    assert.match(second.usage, /input 1600 tokens \(cache hit 400\), output 100 tokens/);
  });

  it('[C-5] lists a large archived Codex rollout from an earlier run alongside the current session', async () => {
    const padding = JSON.stringify({ type: 'ignored', text: 'x'.repeat(4096) }) + '\n';
    const { cwd, first, plain, compressed, bytes, uuid } = await seedSession('archived-record', (content) =>
      zstdCompressSync(content.toString('utf8') + padding.repeat(2048)));

    const currentId = '01234567-89ab-4def-8123-456789abcdef';
    const current = path.join(path.dirname(plain), path.basename(plain).replace(uuid, currentId));
    const records = [
      { type: 'session_meta', payload: { id: currentId } },
      { role: 'user', text: 'Current session' },
    ];
    fs.writeFileSync(current, records.map((record) => JSON.stringify(record)).join('\n') + '\n', { flag: 'wx' });
    // Keep the archive on the earlier run only, so preparing the active session cannot warm it.
    const db = new DatabaseSync(service.env.SPECIALIST_SUBAGENTS_DB);
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      const updated = db.prepare('UPDATE seats SET session_file = ? WHERE id = ?').run(current, first.seat);
      assert.equal(updated.changes, 1);
    } finally {
      db.close();
    }
    assert.equal(savedRun(first).session_file, plain);

    const mark = mainCalls().length;
    const next = await runToExit(cwd, '检查会话记录清单');
    assert.equal(next.seat, first.seat);
    const calls = mainCalls().slice(mark);
    assert.equal(calls.length, 1);
    const { prompt } = calls[0];
    const archived = prompt.split('\n').filter((line) => listsRecord(line, '会话记录', compressed));
    assert.equal(archived.length, 1, 'the historical archive appears exactly once in the record list');
    assert.ok(listsRecord(prompt, '会话记录', current), 'the record list includes the current session');
    assert.deepEqual(fs.readFileSync(compressed), bytes, 'listing leaves the archive unchanged');
    assert.ok(!fs.existsSync(plain), 'listing does not restore the old rollout');
  });

  it('[C-1] retains the session if Codex creates a large archive during the closing turn', async () => {
    const cwd = path.join(scratch, 'archive-on-close');
    fs.mkdirSync(cwd);
    const first = await runToExit(cwd, '检查收尾记录');
    assert.match(first.session ?? '', /\.jsonl\.zst$/);
    assert.ok(fs.statSync(first.session).isFile());
    assert.equal(savedRun(first).session_file, first.session);
  });

  it('[C-1] falls back to the saved report when the compressed Codex rollout is corrupt', async () => {
    const { cwd, first, compressed, bytes } = await seedSession('corrupt', () => Buffer.from('invalid zstd frame'));
    const { second, call } = await askColour(cwd);
    assert.equal(second.seat, first.seat);
    assert.equal(call.args.includes('resume'), false, 'the main Codex call cannot resume a broken rollout');
    assert.ok(first.report.file && fs.existsSync(first.report.file), 'the original report survives');
    assert.ok(listsRecord(call.prompt, '报告（原文）', first.report.file), 'the original report is offered as fallback');
    assert.match(second.notices, unavailable);
    assert.doesNotMatch(second.notices, firstVisit);
    assert.equal(savedRun(second).load, 'loaded');
    assert.deepEqual(fs.readFileSync(compressed), bytes, 'the broken archive is left intact');
  });

  it('[L-4][C-1] the wall and roster refresh split hints from a large compressed Codex rollout', async () => {
    const padding = JSON.stringify({ type: 'ignored', text: 'x'.repeat(4096) }) + '\n';
    function rollout(original, tokens, lines, compacted = false) {
      const marker = compacted ? '{"type":"compacted"}\n' : '';
      const tail = [
        { type: 'turn_context', payload: { model: 'fixture-model' } },
        { type: 'event_msg', payload: {
          type: 'token_count',
          info: { model_context_window: 1000, last_token_usage: { total_tokens: tokens } },
        } },
      ].map((record) => JSON.stringify(record)).join('\n');
      // Preserve the real session_meta header and put current pressure past 8 MiB.
      return original.toString('utf8') + marker + padding.repeat(lines) + tail + '\n';
    }

    let original;
    const { first, plain, compressed, bytes, uuid } = await seedSession('split-hint', (content) => {
      original = content;
      return zstdCompressSync(rollout(content, 810, 2048));
    });
    const compact = '/seats?view=compact&role=coder';
    const oldTime = new Date(Date.now() - 60_000);
    fs.utimesSync(compressed, oldTime, oldTime);
    const highMtime = fs.statSync(compressed).mtimeMs;

    async function expectHint(route, expected) {
      const reply = await service.call('GET', route);
      assert.equal(reply.status, 200, reply.text);
      const experts = route === '/wall'
        ? reply.json.roles.find((role) => role.role === 'coder')?.experts
        : reply.json;
      const expert = experts?.find((row) => row.seat === first.seat);
      assert.ok(expert, `${route} lists ${first.seat}`);
      assert.equal(expert.suggest_split, expected, `${route} split hint for ${first.seat}`);
    }

    function expectArchiveIntact(expected, mtime) {
      assert.deepEqual(fs.readFileSync(compressed), expected, 'reading leaves the compressed rollout intact');
      assert.equal(fs.statSync(compressed).mtimeMs, mtime);
      assert.ok(!fs.readdirSync(path.dirname(plain)).some((name) => name.endsWith(`${uuid}.jsonl`)),
        'reading does not restore a plain rollout');
    }

    await expectHint('/wall', true);
    await expectHint(compact, true);
    // The automatic handoff can run in a later turn, with no decoded tail left.
    await prepareSessionFile(plain);
    await new Promise(resolve => setImmediate(resolve));
    const high = await readSessionPressure(plain, 1000);
    assert.equal(high.source, compressed);
    assert.equal(high.pressure.handoffDue, true);
    assert.equal(high.pressure.lastModel, 'fixture-model');
    expectArchiveIntact(bytes, highMtime);

    const compactedJsonl = rollout(original, 200, 2304, true);
    const compacted = zstdCompressSync(compactedJsonl);
    fs.writeFileSync(compressed, compacted);
    const compactedMtime = fs.statSync(compressed).mtimeMs;
    await expectHint('/wall', true);
    await expectHint(compact, true);
    const archived = await readSessionPressure(plain);
    const reference = await readPlainPressure(plain, compactedJsonl);
    assert.equal(archived.source, compressed);
    assert.deepEqual(archived.pressure, reference);
    assert.equal(archived.pressure.estTokens, 200);
    assert.equal(archived.pressure.context, 1000);
    assert.equal(archived.pressure.hasCompaction, true);
    assert.equal(archived.pressure.handoffDue, false);
    expectArchiveIntact(compacted, compactedMtime);

    const reduced = zstdCompressSync(rollout(original, 200, 2560));
    assert.notEqual(reduced.length, bytes.length, 'rewriting changes the archive size');
    fs.writeFileSync(compressed, reduced);
    const lowMtime = fs.statSync(compressed).mtimeMs;
    assert.notEqual(lowMtime, highMtime, 'rewriting changes the archive mtime');

    await expectHint(compact, false);
    await expectHint('/wall', false);
    const low = await readSessionPressure(compressed, 1000);
    assert.equal(low.pressure.estTokens, 200);
    assert.equal(low.pressure.handoffDue, false);
    expectArchiveIntact(reduced, lowMtime);
  });

  it('[C-1] reads the same history, pressure and usage across compression and restoration', () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'records-'));
    const id = '01234567-89ab-cdef-0123-456789abcdef';
    const file = path.join(dir, `rollout-2026-01-01T00-00-00-${id}.jsonl`);
    const archive = file + '.zst';
    const history = [
      { type: 'session_meta', payload: { id } },
      { type: 'turn_context', payload: { model: 'previous-model' } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '旧记录' }] } },
      { type: 'event_msg', payload: {
        type: 'token_count',
        info: { model_context_window: 1000, last_token_usage: { total_tokens: 810 }, total_token_usage: { input_tokens: 2100, output_tokens: 88 } },
        rate_limits: { primary: { used_percent: 12 } },
      } },
    ].map(record => JSON.stringify(record)).join('\n') + '\n';
    fs.writeFileSync(archive, zstdCompressSync(history));
    assert.deepEqual(sessionKind(archive), { kind: 'codex', id });
    assert.equal(resolveSessionFile(file), archive);
    assert.ok(sameSessionFile(archive, file));
    assert.ok(sameSessionFile(archive, path.join(dir, `rollout-restored-${id}.jsonl`)));
    assert.ok(!sameSessionFile(archive, path.join(dir, 'other', path.basename(file))));
    assert.ok(!sameSessionFile(archive, file.replace(id, id.replace('0', '9'))));
    assert.match(handoffNote(file, '', 'codex'), /旧记录/);
    assert.equal(sessionText(archive, 'codex'), sessionText(file, 'codex'));
    assert.equal(sessionPressure(file).handoffDue, true);
    assert.equal(sessionPressure(archive).lastModel, 'previous-model');
    assert.equal(codexTokenTotalIn(file).input_tokens, 2100);
    assert.equal(codexQuotaIn(archive).fiveHour, 12);
    assert.equal(readLatestCodexQuota({ sessionsDir: dir }), null, 'archiving cannot refresh account-wide quota');
    assert.ok(!fs.existsSync(file), 'no materialization by Specialist');

    fs.writeFileSync(file, history.replace('旧记录', '新记录').replace('2100', '3300'));
    assert.equal(resolveSessionFile(archive), file);
    assert.match(sessionText(archive, 'codex'), /新记录/);
    assert.equal(codexTokenTotalIn(archive).input_tokens, 3300);
    assert.equal(readLatestCodexQuota({ sessionsDir: dir, maxStats: 1 }).fiveHour, 12);
  });

  it('[C-1] rejects partial frames, bad tails and a different thread under the expected name', () => {
    const file = path.join(scratch, 'rollout-test-01234567-89ab-cdef-0123-456789abcdef.jsonl');
    const header = '{"type":"session_meta","payload":{"id":"01234567-89ab-cdef-0123-456789abcdef"}}\n';
    const frame = zstdCompressSync(header + '{"role":"user","text":"a"}\n'.repeat(15000));
    for (const invalid of [
      frame.subarray(0, -1),
      Buffer.concat([frame, Buffer.from('trailing junk')]),
      zstdCompressSync('{}\n'),
      zstdCompressSync('{"type":"session_meta","payload":{"id":"wrong-id"}}\n{"role":"user","text":"unrelated"}\n'),
    ]) {
      fs.writeFileSync(file + '.zst', invalid);
      assert.equal(resolveSessionFile(file), null);
      assert.equal(sessionText(file, 'codex'), '');
    }
  });

  it('[C-1] streams a large archive while retaining its recent turns and token baseline', async () => {
    const file = path.join(scratch, 'rollout-large-01234567-89ab-cdef-0123-456789abcdef.jsonl');
    const padding = JSON.stringify({ type: 'ignored', text: 'x'.repeat(32768) }) + '\n';
    const usage = { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 4242, output_tokens: 5 } } } };
    const header = JSON.stringify({ type: 'session_meta', payload: { id: sessionKind(file).id } }) + '\n';
    // The latest request's pressure is recorded before the padding. The tail carries the cumulative baseline.
    const early = [
      { type: 'turn_context', payload: { model: 'early-model' } },
      { type: 'event_msg', payload: {
        type: 'token_count',
        info: { model_context_window: 1000, last_token_usage: { total_tokens: 810 } },
      } },
    ].map((record) => JSON.stringify(record)).join('\n') + '\n';
    const earlier = JSON.stringify({ role: 'assistant', text: '以前的记录'.repeat(5000) }) + '\n';
    const jsonl = header + early + earlier + padding.repeat(265) +
      '{"role":"user","text":"last question"}\n' + JSON.stringify(usage);
    fs.writeFileSync(file + '.zst', zstdCompressSync(jsonl));
    assert.equal(await prepareSessionFile(file), file + '.zst');
    assert.equal(codexTokenTotalIn(file)?.input_tokens, 4242);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await prepareSessionFile(file), file + '.zst');
    assert.match(handoffNote(file, '', 'codex'), /last question/);
    const archived = await readSessionPressure(file);
    const reference = await readPlainPressure(file, jsonl);
    assert.equal(archived.source, file + '.zst');
    assert.deepEqual(archived.pressure, reference);
    assert.equal(archived.pressure.lastModel, 'early-model');
    assert.equal(archived.pressure.handoffDue, true);
    assert.ok(!fs.existsSync(file));
  });

  it('[C-1] sees a native restoration between looking for the plain and compressed files', t => {
    const file = path.join(scratch, 'rollout-restored-01234567-89ab-cdef-0123-456789abcdef.jsonl');
    const stat = fs.statSync;
    t.mock.method(fs, 'statSync', (candidate, ...args) => {
      if (candidate === file + '.zst') fs.writeFileSync(file, '{}\n', { flag: 'wx' });
      return stat(candidate, ...args);
    });
    assert.equal(resolveSessionFile(file), file);
  });
});
