// C-1 measures the history that would be handed off. L-4 measures the current
// request against the model's window. A rollout on disk can be much larger than
// either one, especially after tool calls, repeated events and compaction.
import { sessionKind } from './session-kind.mjs';
import { isCompressedRollout, prepareSessionFile } from './session-files.mjs';
import { sessionChars, sessionTurns, turnsOfLine } from './cli-runner.mjs';
import { DEFAULT_CONTEXT_TOKENS } from './presets.mjs';

export const CHARS_PER_TOKEN = 3;

// A fallback for logs without a reported limit. pi is DeepSeek's runner.
export function contextTokensFor(file) {
  const kind = sessionKind(file)?.kind;
  return DEFAULT_CONTEXT_TOKENS[kind === 'pi' ? 'deepseek' : kind] ?? null;
}

const positive = (n) => Number.isSafeInteger(n) && n > 0;

// A compacted event, model or token count may precede the retained text by
// many MiB. Accept streamed results only for the archive that passed validation.
export async function readSessionPressure(file, windowTokens = null) {
  const scan = pressureMeter(file, windowTokens);
  const source = await prepareSessionFile(file, { onRecord: scan.accept });
  if (!source) return null;
  const pressure = isCompressedRollout(source) ? scan.finish() : sessionPressure(source, windowTokens);
  return { source, pressure };
}

// The two watermarks use the same context estimate. The text-loading
// budget is unrelated to either decision.
export function sessionPressure(file, windowTokens = null) {
  const scan = pressureMeter(file, windowTokens);
  sessionTurns(file, scan.accept);
  return scan.finish();
}

function pressureMeter(file, windowTokens) {
  let context = positive(windowTokens) ? windowTokens : contextTokensFor(file);
  let lastTokens = null;
  let lastModel = null;
  let compacted = false;
  const kind = sessionKind(file)?.kind;
  let chars = 0;
  function accept(record, turns = turnsOfLine(record)) {
    if (turns.length) {
      chars += (chars ? 2 : 0) + sessionChars(turns);
      if (turns.some((turn) => turn.role === 'summary')) compacted = true;
    }
    if (kind === 'antigravity' && record?.type === 'CHECKPOINT' && record.status === 'DONE') {
      compacted = true;
    }
    if (kind === 'antigravity' && record?.type === 'PLANNER_RESPONSE') {
      if (typeof record.model === 'string' && record.model.trim()) lastModel = record.model.trim();
      // Antigravity reports cache hits separately from uncached input.
      const used = record.input_tokens + (record.cache_read_tokens ?? 0) + (record.output_tokens ?? 0);
      if (positive(used)) lastTokens = used;
    }
    const usage = record?.message?.usage;
    if (kind === 'claude' && usage) {
      const used = usage.input_tokens + (usage.cache_creation_input_tokens ?? 0)
        + (usage.cache_read_input_tokens ?? 0) + (usage.output_tokens ?? 0);
      if (positive(used)) lastTokens = used;
    }
    if (kind === 'pi' && positive(usage?.totalTokens)) lastTokens = usage.totalTokens;
    if (kind !== 'codex') return;
    if (record?.type === 'turn_context' && typeof record.payload?.model === 'string') {
      lastModel = record.payload.model.trim() || null;
    }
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
  }
  function finish() {
    const estTokens = lastTokens ?? Math.floor(chars / CHARS_PER_TOKEN);
    const half = context === null ? null : Math.ceil(context / 2);
    const overHalf = half !== null && estTokens >= half;
    const handoffDue = context !== null && estTokens * 5 >= context * 4;
    return { chars, estTokens, context, lastModel, half, overHalf, handoffDue, hasCompaction: compacted, suggest: compacted || overHalf };
  }
  return { accept, finish };
}
