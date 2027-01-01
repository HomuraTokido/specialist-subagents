// [T-11] A self-contained implementation can skip history without changing the role
// or taking over the expert's next turn. Follow the same directory through all three calls.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { MODE, openScenario, step, t } from './driver.mjs';

test('[T-11] Fresh Mode on a first visit, a standalone edit and a follow-up', { timeout: 300000 }, async () => {
  const sc = await openScenario({
    hskills: { 'h-coder': '---\nname: h-coder\ndescription: Coder fixture\n---\n\nCODER-SKILL-MARKER\n' },
  });
  try {
    const cwd = sc.workdir({ 'label.js': 'export default "old";\n' }, { git: true });
    const job = { role: 'coder', cwd };
    const secret = 'violet-9137';
    const ask = t('问：pin', '只按会话回答 pin 的值。没有就说不知道，不要猜测、查文件或联网。');
    if (MODE === 'fake') {
      await sc.setBackend('codex');
      await sc.tool('memory_write', { role: 'coder', kind: 'fact', body: 'CODER-FACT-MARKER' });
    }

    const first = await step(1, '首次派单建立常驻专家，暗号只在会话里', async () => {
      const reply = await sc.dispatch({
        ...job, fork: 'fresh',
        task: t(`事实：pin=${secret}\n${ask}`, `只在本会话记住 pin 为 ${secret}，复述一次。不要写入文件。`),
      });
      assert.equal(reply.reused, false);
      assert.equal(reply.fork, undefined);
      assert.ok((await sc.answer(reply)).includes(secret));
      return reply;
    });

    await step(2, '同岗位独立修改，共享文件，分身不带暗号', async () => {
      const edit = 'export default "ready";';
      const task = t(`改文件：label.js=${edit}`, `只把 label.js 替换为一行 ${edit} 然后报告结果。`);
      const reply = await sc.dispatch({ ...job, fork: 'fresh', task: `${task}\n${ask}` });
      assert.equal(reply.fresh, true);
      assert.equal(reply.expert, first.seat);
      assert.notEqual(reply.seat, first.seat);
      const answer = await sc.answer(reply);
      assert.ok(!answer.includes(secret));
      assert.equal(fs.readFileSync(path.join(cwd, 'label.js'), 'utf8').trim(), edit);
      assert.equal((await sc.seat(reply.seat)).seat.state, 'closed');
      const [run] = sc.sql('SELECT load, had_records, expert FROM runs WHERE seat = ?', reply.seat);
      assert.deepEqual({ ...run }, { load: 'fresh', had_records: 0, expert: first.seat });
      if (MODE === 'fake') {
        assert.equal(reply.initial_route.backend, 'codex');
        assert.deepEqual(reply.initial_route, first.initial_route);
        const [call] = sc.brainOf(reply);
        assert.equal(call.resumed, false);
        assert.ok(!call.prompt.includes(secret));
        assert.match(call.prompt, /# coder\b/);
        assert.match(call.prompt, /CODER-SKILL-MARKER/);
        assert.match(call.prompt, /CODER-FACT-MARKER/);
      }
    });

    await step(3, '省略 fork 后原专家续接自己的会话', async () => {
      const reply = await sc.dispatch({ ...job, task: ask });
      assert.equal(reply.seat, first.seat);
      assert.equal(reply.reused, true);
      assert.ok((await sc.answer(reply)).includes(secret));
      const roster = await sc.seats({ role: job.role });
      assert.deepEqual(roster.map(row => row.seat), [first.seat]);
    });
  } finally {
    await sc.close();
  }
});
