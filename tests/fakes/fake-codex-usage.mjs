import fs from 'node:fs';

// Like codex exec, persist and emit a cumulative thread counter, not this call's usage.
export function completeTurn(rollout) {
  const n = fs.readFileSync(rollout, 'utf8').split('\n').filter((line) => line.startsWith('{"type":"event_msg"')).length + 1;
  const usage = { input_tokens: 1000 * n, cached_input_tokens: 200 * n, output_tokens: 50 * n };
  const payload = { type: 'token_count', info: { total_token_usage: usage } };
  fs.appendFileSync(rollout, JSON.stringify({ type: 'event_msg', payload }) + '\n');
  console.log(JSON.stringify({ type: 'turn.completed', usage }));
}
