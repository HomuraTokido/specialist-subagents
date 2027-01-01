// O-2: isolated completion binding, terminal events, receipts and delivery failures.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CodexCompletionBridge, NativeAppClient, callerMetadata } from '../src/codex-completion-bridge.mjs';

const meta = { 'openai/threadId': 'caller', 'openai/turnId': 'turn-1' };
const started = { run: 41, seat: 'seat-coder-1', task: 'PRIVATE TASK' };
const tick = () => new Promise((resolve) => setImmediate(resolve));
function fixture(t, enabled = true, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-bridge-'));
  const stateDir = path.join(root, 'receipts');
  const requests = [], waits = [], completions = new Map();
  const appClient = {
    closed: false,
    async request(method, params) {
      requests.push({ method, params });
      if (method === 'tools/list') return { tools: [{ namespace: 'codex_app', name: 'send_message_to_thread' }] };
      return { success: true };
    },
    close() { this.closed = true; },
  };
  const options = { stateDir, appClient, env: { SPECIALIST_SUBAGENTS_CODEX_NOTIFY: enabled ? '1' : '0' },
    waitForRun(args, config) {
      waits.push({ args, config });
      return new Promise((resolve) => completions.set(args.run, resolve));
    }, ...overrides };
  const bridge = new CodexCompletionBridge(options);
  t.after(() => { bridge.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const receipts = () => fs.readdirSync(stateDir).filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(fs.readFileSync(path.join(stateDir, name), 'utf8')));
  return { bridge, options, appClient, requests, waits, completions, receipts, stateDir };
}
const sends = (f) => f.requests.filter((r) => r.method === 'tools/call');

function fakeServer() {
  return {
    checks: [], deliveries: [], closed: false,
    async check(threadId) { this.checks.push(threadId); },
    async deliver(threadId, prompt) { this.deliveries.push({ threadId, prompt }); },
    close() { this.closed = true; },
  };
}

test('O-2: Linux delivers once to the original thread and run after seat reuse', async (t) => {
  const serverClient = fakeServer();
  const f = fixture(t, true, { appClient: undefined, serverClient });
  await Promise.all([f.bridge.register(started, meta), f.bridge.register(started, meta)]);
  await f.bridge.register({ ...started, run: 42 }, { ...meta, 'openai/threadId': 'other' });
  assert.deepEqual(serverClient.checks, ['caller', 'other']);
  assert.deepEqual(f.waits.map((w) => w.args.run), [41, 42]);
  f.completions.get(41)({ ended: true, status: 'done', text: 'PRIVATE REPORT' });
  await tick();
  assert.equal((await f.bridge.register(started, meta)).state, 'unavailable');
  assert.equal(serverClient.deliveries.length, 1);
  const [{ threadId, prompt }] = serverClient.deliveries;
  assert.equal(threadId, 'caller');
  assert.match(prompt, /task_result\(run=41\)/);
  assert.doesNotMatch(prompt, /PRIVATE/);
  assert.equal(f.receipts().find((r) => r.run === 41).state, 'delivered');
  f.bridge.close();
  assert.equal(serverClient.closed, true);
});

test('O-2: Linux check failure returns a generic reason without starting a wait', async (t) => {
  const serverClient = fakeServer();
  serverClient.check = async () => { throw new Error('PRIVATE SERVER ERROR'); };
  const f = fixture(t, true, { appClient: undefined, serverClient });
  const result = await f.bridge.register(started, meta);
  assert.equal(result.state, 'unavailable');
  assert.match(result.reason, /Linux.*unavailable/);
  assert.equal(f.waits.length, 0);
  assert.equal(f.receipts()[0].state, 'delivery_failed');
  assert.doesNotMatch(JSON.stringify([result, f.receipts()]), /PRIVATE/);
});

test('O-2: Linux registration distinguishes dangling socket, missing socket, unresponsive socket, and unloaded thread without leaking raw errors', async (t) => {
  const cases = [
    ['socket_dangling', /registration failed: control socket symlink is dangling/],
    ['socket_missing', /registration failed: control socket not found/],
    ['socket_unresponsive', /registration failed: control socket has no active listener/],
    ['thread_not_loaded', /registration failed: current thread is not loaded in this host/],
  ];
  for (const [index, [code, pattern]] of cases.entries()) {
    const serverClient = fakeServer();
    serverClient.check = async () => {
      throw Object.assign(new Error(`PRIVATE /secret/${code}`), { code, deliveryUnknown: false });
    };
    const f = fixture(t, true, { appClient: undefined, serverClient });
    const result = await f.bridge.register({ ...started, run: 70 + index }, meta);
    assert.equal(result.state, 'unavailable');
    assert.match(result.reason, pattern);
    assert.equal(f.waits.length, 0);
    assert.equal(f.receipts()[0].state, 'delivery_failed');
    assert.match(f.receipts()[0].error, pattern);
    assert.doesNotMatch(JSON.stringify([result, f.receipts()]), /PRIVATE|\/secret\//);
  }
});

test('O-2: Linux delivery distinguishes unloaded thread, dangling socket, host rejection, and timeout without leaking raw errors', async (t) => {
  const cases = [
    [80, 'thread_not_loaded', false, 'delivery_failed', /delivery failed: original thread is not loaded/],
    [81, 'socket_dangling', false, 'delivery_failed', /delivery failed: control socket symlink is dangling/],
    [82, 'delivery_rejected', false, 'delivery_failed', /delivery failed: host rejected turn start/],
    [83, 'delivery_timeout', true, 'delivery_unknown', /delivery outcome unknown: turn start timed out/],
  ];
  for (const [run, code, deliveryUnknown, expectedState, pattern] of cases) {
    const serverClient = fakeServer();
    serverClient.deliver = async () => {
      throw Object.assign(new Error(`PRIVATE /secret/${code}`), { code, deliveryUnknown });
    };
    const f = fixture(t, true, { appClient: undefined, serverClient });
    assert.equal((await f.bridge.register({ ...started, run }, meta)).state, 'watching');
    f.completions.get(run)({ ended: true, status: 'done' });
    await tick();
    const receipt = f.receipts().find((r) => r.run === run);
    assert.equal(receipt.state, expectedState);
    assert.match(receipt.error, pattern);
    assert.doesNotMatch(JSON.stringify(receipt), /PRIVATE|\/secret\//);
  }
});

test('O-2: Linux rejection and unknown delivery remain distinct and prevent resend after restart', async (t) => {
  const serverClient = fakeServer();
  serverClient.deliver = async (threadId, prompt) => {
    serverClient.deliveries.push({ threadId, prompt });
    throw Object.assign(new Error('PRIVATE ERROR'), { deliveryUnknown: serverClient.deliveries.length === 2 });
  };
  const f = fixture(t, true, { appClient: undefined, serverClient });
  for (const [run, state] of [[41, 'delivery_failed'], [42, 'delivery_unknown']]) {
    await f.bridge.register({ ...started, run }, meta);
    f.completions.get(run)({ ended: true, status: 'done' });
    await tick();
    assert.equal(f.receipts().find((r) => r.run === run).state, state);
  }
  assert.equal(serverClient.deliveries.length, 2);
  assert.doesNotMatch(JSON.stringify(f.receipts()), /PRIVATE/);
  f.bridge.close();
  const next = fakeServer();
  const restarted = new CodexCompletionBridge({ ...f.options, serverClient: next });
  t.after(() => restarted.close());
  for (const run of [41, 42]) {
    assert.equal((await restarted.register({ ...started, run }, meta)).state, 'unavailable');
  }
  assert.deepEqual(next.checks, []);
  assert.deepEqual(next.deliveries, []);
});

test('O-2: a configured native pipe never falls back to Linux when connection fails', async (t) => {
  const serverClient = fakeServer();
  const connect = t.mock.method(NativeAppClient.prototype, 'connect', async () => { throw new Error('offline'); });
  const f = fixture(t, true, { appClient: undefined, serverClient,
    env: { SPECIALIST_SUBAGENTS_CODEX_NOTIFY: '1', CODEX_APP_TOOLS_PIPE_PATH: 'native-pipe' } });
  assert.deepEqual(await f.bridge.register(started, meta),
    { state: 'unavailable', reason: 'App access or completion registration unavailable' });
  assert.equal(connect.mock.callCount(), 1);
  assert.deepEqual(serverClient.checks, []);
  assert.deepEqual(serverClient.deliveries, []);
});

test('O-2: only official metadata binds the caller, including JSON turn metadata', async (t) => {
  const f = fixture(t);
  const turn = { thread_id: 'caller', turn_id: 'actual-turn' };
  for (const value of [turn, JSON.stringify(turn)]) {
    assert.deepEqual(callerMetadata({ 'x-codex-turn-metadata': value }), { threadId: 'caller', turnId: 'actual-turn' });
  }
  for (const metadata of [undefined, { owner: 'caller', parent: 'turn' }, { 'openai/threadId': 'caller' },
    { 'x-codex-turn-metadata': '{bad' }, { ...meta, 'x-codex-turn-metadata': turn }]) {
    assert.equal((await f.bridge.register(started, metadata)).state, 'unavailable');
  }
  for (const run of [0, -1, '41', 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await f.bridge.register({ ...started, run }, meta)).state, 'unavailable');
  }
  assert.equal(f.requests.length, 0);
  assert.equal(fs.existsSync(f.stateDir), false);
  await f.bridge.register(started, { 'x-codex-turn-metadata': JSON.stringify(turn) });
  f.completions.get(41)({ ended: true, status: 'done', text: 'PRIVATE REPORT' });
  await tick();
  const call = sends(f)[0].params;
  assert.equal(call.threadId, 'caller');
  assert.equal(call.arguments.threadId, 'caller');
  assert.equal(call.turnId, 'actual-turn');
  assert.equal(call.namespace, 'codex_app');
  assert.equal(call.tool, 'send_message_to_thread');
  assert.equal(call.callerSource, 'codex');
  assert.equal(call.hostId, 'local');
  assert.match(call.callId, /^[\da-f-]{36}$/);
  assert.doesNotMatch(call.arguments.prompt, /PRIVATE/);
});

test('O-2: duplicate registration watches and sends once, keeping the fixed run after seat reuse', async (t) => {
  const f = fixture(t);
  await Promise.all([f.bridge.register(started, meta), f.bridge.register(started, meta)]);
  await f.bridge.register({ ...started, run: 42 }, meta);
  assert.deepEqual(f.waits.map((w) => w.args.run), [41, 42]);
  assert.deepEqual(f.waits[0], { args: { run: 41, timeout_seconds: 86400, max_chars: 2000 },
    config: { tool: 'codex_notify', maxSeconds: 86400, signal: f.bridge.controller.signal } });
  assert.ok(f.waits[0].config.signal instanceof AbortSignal);
  assert.equal(f.waits[0].config.signal.aborted, false);
  f.completions.get(41)({ ended: true, status: 'done' });
  f.completions.get(41)({ ended: true, status: 'done' });
  await tick();
  await f.bridge.register(started, meta);
  assert.equal(sends(f).length, 1);
  assert.match(sends(f)[0].params.arguments.prompt, /task_result\(run=41\)/);
  assert.deepEqual(f.receipts().map((r) => r.state).sort(), ['delivered', 'watching']);
  for (const name of fs.readdirSync(f.stateDir)) {
    assert.match(name, /^[a-f0-9]{64}\.json$/);
    const mode = fs.statSync(path.join(f.stateDir, name)).mode;
    if (process.platform === 'win32') {
      // Windows mode bits here verify read/write attributes, not ACL isolation.
      assert.equal(mode & 0o600, 0o600);
    } else {
      assert.equal(mode & 0o777, 0o600);
    }
  }
  assert.doesNotMatch(JSON.stringify(f.receipts()), /PRIVATE|PIPE|prompt/);
});

test('O-2: failed, cancelled and timeout terminal runs notify; ordinary output cannot', async (t) => {
  const f = fixture(t);
  for (const [index, status] of ['failed', 'cancelled', 'timeout'].entries()) {
    const run = 50 + index;
    await f.bridge.register({ ...started, run }, meta);
    f.completions.get(run)({ ended: true, status });
    await tick();
    assert.match(sends(f).at(-1).params.arguments.prompt, new RegExp(`status=${status}`));
  }
  await f.bridge.register(started, meta);
  f.completions.get(41)({ ended: false, status: 'running', text: 'output event' });
  await tick();
  assert.equal(sends(f).length, 3);
  assert.equal(f.receipts().find((r) => r.run === 41).state, 'delivery_failed');
});

test('O-2: disconnect after send stays unknown and never resends, even after restart', async (t) => {
  const f = fixture(t);
  const request = f.appClient.request.bind(f.appClient);
  f.appClient.request = async (method, params) => {
    if (method !== 'tools/call') return request(method, params);
    f.requests.push({ method, params });
    throw Object.assign(new Error('disconnected'), { deliveryUnknown: true });
  };
  await f.bridge.register(started, meta);
  f.completions.get(41)({ ended: true, status: 'done' });
  await tick();
  assert.equal(f.receipts()[0].state, 'delivery_unknown');
  f.bridge.close();
  const restarted = new CodexCompletionBridge(f.options);
  t.after(() => restarted.close());
  assert.equal((await restarted.register(started, meta)).state, 'unavailable');
  assert.equal(sends(f).length, 1);
});

test('O-2: injected App discovery rejection and unconfirmed delivery never fall back to Linux', async (t) => {
  const serverClient = fakeServer();
  const f = fixture(t, true, { serverClient });
  f.appClient.request = async () => { throw new Error('unavailable'); };
  assert.equal((await f.bridge.register(started, meta)).state, 'unavailable');
  assert.equal(f.waits.length, 0);
  assert.equal(f.receipts()[0].state, 'delivery_failed');
  f.appClient.request = async (method) => method === 'tools/list'
    ? { tools: [{ namespace: 'codex_app', name: 'send_message_to_thread' }] } : { success: false };
  await f.bridge.register({ ...started, run: 42 }, meta);
  f.completions.get(42)({ ended: true, status: 'done' });
  await tick();
  assert.equal(f.receipts().find((r) => r.run === 42).state, 'delivery_failed');
  assert.deepEqual(serverClient.checks, []);
  assert.deepEqual(serverClient.deliveries, []);
});

test('O-2: first valid registration restores only same-chat watching receipts', async (t) => {
  const f = fixture(t);
  await f.bridge.register(started, meta);
  await f.bridge.register({ ...started, run: 42 }, { ...meta, 'openai/threadId': 'other' });
  f.bridge.close();
  assert.ok(f.waits.every((w) => w.config.signal.aborted));
  assert.ok(f.receipts().every((r) => r.state === 'watching'));
  f.waits.length = 0;
  const restarted = new CodexCompletionBridge(f.options);
  t.after(() => restarted.close());
  await restarted.register({ ...started, run: 43 }, meta);
  assert.deepEqual(f.waits.map((w) => w.args.run).sort(), [41, 43]);
  assert.ok(f.waits.every((w) => !w.config.signal.aborted));
  f.completions.get(41)({ ended: true, status: 'done' });
  await tick();
  assert.equal(sends(f)[0].params.threadId, 'caller');
});

test('O-2: disabled bridge has no external actions or receipt directory', async (t) => {
  const f = fixture(t, false);
  assert.equal((await f.bridge.register(started, meta)).state, 'unavailable');
  assert.equal(f.requests.length, 0);
  assert.equal(f.waits.length, 0);
  assert.equal(fs.existsSync(f.stateDir), false);
});

test('O-2: a persisted sending receipt is never resent on a new MCP bridge', async (t) => {
  const f = fixture(t);
  await f.bridge.register(started, meta);
  f.bridge.close();
  const name = fs.readdirSync(f.stateDir).find((entry) => entry.endsWith('.json'));
  const file = path.join(f.stateDir, name);
  const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...receipt, state: 'sending' }));
  const restarted = new CodexCompletionBridge(f.options);
  t.after(() => restarted.close());
  assert.equal((await restarted.register(started, meta)).state, 'unavailable');
  assert.equal(sends(f).length, 0);
});
