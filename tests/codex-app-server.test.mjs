import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { LinuxAppServerClient } from '../src/codex-app-server.mjs';

function fixture(t, reply, loaded = true) {
  const turns = [];
  const client = new LinuxAppServerClient({}, () => {
    const ws = new EventEmitter();
    ws.terminate = ws.close = () => ws.emit('close');
    ws.send = (raw) => {
      const { id, method, params } = JSON.parse(raw);
      const message = (body) => ws.emit('message', JSON.stringify({ id, ...body }));
      if (method === 'initialize') return message({ result: { userAgent: 'codex' } });
      if (method === 'initialized') return;
      if (method === 'thread/loaded/list') {
        message({ method: 'turn/started', params: {} });
        return message({ result: params.cursor
          ? { data: loaded ? ['original'] : [], nextCursor: null }
          : { data: ['different'], nextCursor: 'page2' } });
      }
      if (method === 'turn/start') {
        turns.push(params);
        return reply ? message(reply) : ws.emit('close');
      }
      throw new Error('Unexpected method');
    };
    queueMicrotask(() => ws.emit('open'));
    return ws;
  });
  t.after(() => client.close());
  return { client, turns };
}

test('O-2: Linux checks the live thread without starting a turn, then sends standalone output', async (t) => {
  const { client, turns } = fixture(t, { result: { turn: { id: 'turn', status: 'inProgress' } } });
  await client.check('original');
  assert.equal(turns.length, 0);
  await client.deliver('original', 'run 42 ended');
  assert.deepEqual(turns, [{ threadId: 'original', input: [], toolOutput: {
    namespace: 'specialist-subagents', name: 'run_completed', output: 'run 42 ended',
  } }]);
});

test('O-2: Linux never reopens a thread that is absent at delivery', async (t) => {
  const { client, turns } = fixture(t, null, false);
  await assert.rejects(client.deliver('original', 'done'), { deliveryUnknown: false });
  assert.equal(turns.length, 0);
});

test('O-2: Linux distinguishes rejected from unconfirmed starts', async (t) => {
  for (const [reply, deliveryUnknown] of [[{ error: { code: -1 } }, false], [null, true], [{ result: {} }, true]]) {
    const { client, turns } = fixture(t, reply);
    await assert.rejects(client.deliver('original', 'done'), { deliveryUnknown });
    assert.equal(turns.length, 1);
  }
});
