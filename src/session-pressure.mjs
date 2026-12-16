// C-1 measures the history that would be handed off. L-4 measures the current
// request against the model's window. A rollout on disk can be much larger than
// either one, especially after tool calls, repeated events and compaction.
import { sessionKind } from './session-kind.mjs';
import { HANDOFF_BUDGET, sessionChars, sessionTurns } from './cli-runner.mjs';
import { DEFAULT_CONTEXT_TOKENS } from './presets.mjs';

export const HANDOFF_NODE_LARGE_CHARS = HANDOFF_BUDGET;
export const CHARS_PER_TOKEN = 3;

// A fallback for logs without a reported limit. pi is DeepSeek's runner.
export function contextTokensFor(file) {
  const kind = sessionKind(file)?.kind;
  return DEFAULT_CONTEXT_TOKENS[kind === 'pi' ? 'deepseek' : kind] ?? null;
}

const positive = (n) => Number.isSafeInteger(n) && n > 0;

export function sessionPressure(file) {
  let context = contextTokensFor(file);
  let lastTokens = null;
  let compacted = false;
  const codex = sessionKind(file)?.kind === 'codex';
  const turns = sessionTurns(file, codex ? (record) => {
    if (record?.type === 'turn_context' || record?.type === 'compacted') {
      lastTokens = null;
      if (record.type === 'compacted') compacted = true;
    }
    if (record?.type !== 'event_msg' || record.payload?.type !== 'token_count') return;
    const info = record.payload.info;
    // Usage already includes cache reads. Neither add those again nor use
    // total_token_usage, which sums all requests in this thread.
    if (positive(info?.model_context_window)) context = info.model_context_window;
    const latest = info?.last_token_usage?.total_tokens;
    if (positive(latest)) lastTokens = latest;
  } : null);
  const chars = sessionChars(turns);
  const hasCompaction = compacted || turns.some((turn) => turn.role === 'summary');
  const estTokens = lastTokens ?? Math.floor(chars / CHARS_PER_TOKEN);
  const half = context === null ? null : Math.floor(context / 2);
  const overHalf = half !== null && estTokens > half;
  return { chars, estTokens, context, half, overHalf, hasCompaction, suggest: hasCompaction || overHalf };
}
