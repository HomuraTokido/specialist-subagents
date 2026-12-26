import assert from 'node:assert/strict';
import test from 'node:test';
import { runtimeIdentity, workerStart } from '../src/proc.mjs';

test('[G-2][X-4] the test process matches its launch window or an upper bound alone', async () => {
  const latest = Date.now();
  // Node starts counting uptime after process creation. Leave ample startup margin.
  const earliest = latest - process.uptime() * 1000 - 60_000;
  assert.equal(await runtimeIdentity(process.pid, { earliest, latest }), 'same');
  assert.equal(await runtimeIdentity(process.pid, { latest }), 'same');
});

test('[G-2][X-4] a live pid outside either end of the window is gone', async () => {
  const now = Date.now();
  const past = now - process.uptime() * 1000 - 60_000;
  assert.equal(await runtimeIdentity(process.pid, { latest: past }), 'gone');
  assert.equal(await runtimeIdentity(process.pid, { earliest: now + 60_000, latest: now + 120_000 }), 'gone');
});

test('[G-2][X-4] a nonexistent pid is gone', async () => {
  assert.equal(await runtimeIdentity(2147483000, { latest: Date.now() }), 'gone');
});

test('[G-2][X-4] missing or invalid bounds cannot confirm a live pid', async () => {
  assert.equal(await runtimeIdentity(process.pid), 'unknown');
  assert.equal(await runtimeIdentity(process.pid, { latest: Infinity }), 'unknown');
  assert.equal(await runtimeIdentity(process.pid, { earliest: 2, latest: 1 }), 'unknown');
});

if (process.platform === 'linux') test('[X-4][G-2] Linux uses the kernel start tick across wall-clock changes', async () => {
  const original = workerStart(process.pid, Date.now() - process.uptime() * 1000);
  assert.match(original.birth, /^[a-f0-9]{64}$/);
  assert.equal(workerStart(process.pid, Date.now()).birth, original.birth);
  assert.equal(await runtimeIdentity(process.pid, { ...original, earliest: 1, latest: 2 }), 'same');
  const different = (original.birth[0] === '0' ? '1' : '0') + original.birth.slice(1);
  assert.equal(await runtimeIdentity(process.pid, { ...original, birth: different }), 'gone');
  assert.equal(await runtimeIdentity(process.pid, { ...original, birth: 'invalid' }), 'unknown');
});
