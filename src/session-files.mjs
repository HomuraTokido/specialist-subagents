// A Codex rollout can change representation while its ledger entry stays the same.
// Codex owns both files. Never unpack into its directory or rewrite a stored path.
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import zlib from 'node:zlib';
import { sessionKind } from './session-kind.mjs';

export function isCompressedRollout(file) {
  return Boolean(file?.endsWith('.jsonl.zst') && sessionKind(file)?.kind === 'codex');
}

function plainPath(file) {
  return isCompressedRollout(file) ? file.slice(0, -4) : file;
}

// Codex can materialize a new filename for the same ID. Never equate
// unrelated directories or apply this rule to another backend.
export function sameSessionFile(left, right) {
  if (!left || !right) return false;
  if (left === right) return true;
  if (path.dirname(left) !== path.dirname(right)) return false;
  const a = sessionKind(left);
  const b = sessionKind(right);
  return a?.kind === 'codex' && b?.kind === 'codex' && a.id === b.id;
}

// Codex writes one Zstandard frame with the original length. Node 22 can
// return a partial buffer for truncated input. Verify the declared size too.
// Frame header layout: RFC 8878, 3.1.1.1.
function contentLength(frame) {
  const flags = frame[4];
  const single = flags & 0x20;
  const width = [single ? 1 : 0, 2, 4, 8][flags >>> 6];
  if (!width) return null;
  const offset = 5 + (single ? 0 : 1) + [0, 1, 2, 4][flags & 3];
  if (width === 8) return Number(frame.readBigUInt64LE(offset));
  return frame.readUIntLE(offset, width) + (width === 2 ? 256 : 0);
}

// Keep the synchronous path for small snapshots. Large histories are streamed
// before dispatch. Neither the daemon nor the runner should inflate a whole
// long-lived thread just to resume it by ID and find its last token counter.
const MAX_HISTORY_BYTES = 8 * 1024 * 1024;
class StreamingRequired extends Error {}
const verified = new Map();
let recent;

function fileStamp(file) {
  const stat = fs.statSync(file, { bigint: true });
  if (!stat.isFile() || !stat.size) throw new Error('Invalid rollout file');
  return { key: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'), size: Number(stat.size) };
}

function checkIdentity(file, bytes) {
  const newline = bytes.indexOf(10);
  const first = JSON.parse(bytes.toString('utf8', 0, newline < 0 ? bytes.length : newline));
  if (first?.type !== 'session_meta' || first.payload?.id !== sessionKind(file).id) {
    throw new Error('Missing or mismatched Codex rollout identity');
  }
}

function remember(file, stamp, bytes) {
  if (verified.size >= 1024) verified.delete(verified.keys().next().value);
  verified.set(file, stamp);
  // Share a single decode with usage and history readers during this turn.
  if (!recent) setImmediate(() => { recent = null; }).unref();
  recent = { file, stamp, bytes };
  return bytes;
}

function compressedBytes(file, checkOnly) {
  const { key, size } = fileStamp(file);
  if (checkOnly && verified.get(file) === key) return;
  if (recent?.file === file && recent.stamp === key) return recent.bytes;
  if (size > MAX_HISTORY_BYTES) throw new StreamingRequired();
  const frame = fs.readFileSync(file);
  const expected = contentLength(frame);
  if (expected > MAX_HISTORY_BYTES) throw new StreamingRequired();
  const { buffer, engine } = zlib.zstdDecompressSync(frame, { info: true, maxOutputLength: MAX_HISTORY_BYTES });
  if (!buffer.length || engine.bytesWritten !== frame.length || (expected !== null && buffer.length !== expected)) {
    throw new Error('Incomplete Codex rollout');
  }
  checkIdentity(file, buffer);
  return remember(file, key, buffer);
}

function regularFile(file) {
  try { return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? file : null; }
  catch { return null; }
}

// Look up the physical path without inflating the archive. This is only for
// selecting a reader and checking a cached file stamp, not for resuming a run.
export function sessionFileOnDisk(file) {
  if (!file) return null;
  if (sessionKind(file)?.kind !== 'codex') return fs.existsSync(file) ? file : null;
  const plain = plainPath(file);
  return regularFile(plain) ?? regularFile(plain + '.zst') ?? regularFile(plain);
}

function resolve(file, { allowStream = false, checkOnly = true, onRecord } = {}) {
  const compressed = sessionFileOnDisk(file);
  if (!isCompressedRollout(compressed)) return compressed;
  const plain = plainPath(compressed);
  // A full scan must visit the prefix even when a prior reader cached the tail.
  if (!onRecord) {
    try {
      compressedBytes(compressed, checkOnly);
      return regularFile(plain) ?? compressed;
    } catch (error) {
      if (!allowStream || !(error instanceof StreamingRequired || error.code === 'ERR_BUFFER_TOO_LARGE')) {
        return regularFile(plain);
      }
    }
  }
  // Codex may have restored the plain file while we were reading.
  return streamRollout(compressed, onRecord).then(() => regularFile(plain) ?? compressed, () => regularFile(plain));
}

export const resolveSessionFile = file => resolve(file);
// A list of paths needs verified identities, not a fresh copy of every decoded tail.
export const prepareSessionFile = async (file, { pathOnly = false, onRecord } = {}) =>
  resolve(file, { allowStream: true, checkOnly: pathOnly, onRecord });

// The pressure estimate needs the whole timeline, not just the hand-off text.
// Decode across UTF-8 boundaries and keep only the unfinished JSONL record.
function recordReader(onRecord) {
  const decoder = new StringDecoder('utf8');
  const pending = [];
  return (chunk) => {
    const lines = (chunk ? decoder.write(chunk) : decoder.end() + '\n').split('\n');
    const suffix = lines.pop();
    for (const fragment of lines) {
      // Join a multi-chunk record only once, after reaching its newline.
      const line = pending.length ? pending.join('') + fragment : fragment;
      pending.length = 0;
      if (!line.trim()) continue;
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      onRecord(record);
    }
    if (suffix) pending.push(suffix);
  };
}

async function streamRollout(file, onRecord) {
  const { key, size } = fileStamp(file);
  const input = fs.createReadStream(file);
  const decoder = zlib.createZstdDecompress();
  let header;
  input.once('data', chunk => { header = chunk.subarray(0, 18); });
  const visit = onRecord && recordReader(onRecord);
  const chunks = [];
  let total = 0, retained = 0, checked = false;
  await pipeline(input, decoder, async decoded => {
    for await (const chunk of decoded) {
      total += chunk.length;
      retained += chunk.length;
      chunks.push(chunk);
      if (!checked && chunk.includes(10)) {
        checkIdentity(file, Buffer.concat(chunks));
        checked = true;
      }
      while (retained - chunks[0].length >= MAX_HISTORY_BYTES) {
        if (!checked) throw new Error('Missing Codex rollout header');
        retained -= chunks.shift().length;
      }
      visit?.(chunk);
    }
    visit?.();
  });
  const expected = contentLength(header);
  if (!checked || decoder.bytesWritten !== size || (expected !== null && expected !== total) || fileStamp(file).key !== key) {
    throw new Error('Incomplete or changed Codex rollout');
  }
  // Discard any partial first line. The native CLI retains the complete history.
  const tail = Buffer.concat(chunks);
  remember(file, key, total === retained ? tail : tail.subarray(tail.indexOf(10) + 1));
}

export function readSessionBytes(file) {
  const source = resolveSessionFile(file);
  if (!source) throw new Error('Session file unavailable');
  return isCompressedRollout(source) ? compressedBytes(source, false) : fs.readFileSync(source);
}
