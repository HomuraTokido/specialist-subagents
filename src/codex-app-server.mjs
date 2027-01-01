import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const timeoutMs = 5000;

function serverError(message, code, deliveryUnknown = false) {
  return Object.assign(new Error(message), { code, deliveryUnknown });
}

// Resolve Codex's private rendezvous symlink, never an address from a task or receipt.
export function resolveControlSocket(env, {
  lstatSync = fs.lstatSync,
  realpathSync = fs.realpathSync,
  statSync = fs.statSync,
  getuid = () => process.getuid(),
  homedir = os.homedir,
} = {}) {
  const home = env.CODEX_HOME || path.join(homedir(), '.codex');
  const linkPath = path.join(home, 'app-server-control', 'app-server-control.sock');
  let linkStat;
  try {
    linkStat = lstatSync(linkPath);
  } catch (err) {
    if (err?.code === 'ENOENT') throw serverError('Codex control socket not found', 'socket_missing');
    throw serverError('Codex control socket unavailable', 'socket_unavailable');
  }
  let socket;
  try {
    socket = realpathSync(linkPath);
  } catch (err) {
    if (err?.code === 'ENOENT' && linkStat.isSymbolicLink()) {
      throw serverError('Codex control socket symlink is dangling', 'socket_dangling');
    }
    throw serverError('Codex control socket unavailable', 'socket_unavailable');
  }
  let dir;
  let file;
  try {
    dir = statSync(path.dirname(socket));
    file = statSync(socket);
  } catch (err) {
    if (err?.code === 'ENOENT') throw serverError('Codex control socket not found', 'socket_missing');
    throw serverError('Codex control socket unavailable', 'socket_unavailable');
  }
  const uid = getuid();
  if (!file.isSocket() || [dir, file].some((s) => s.uid !== uid || (s.mode & 0o077))
      || /[:?#%]/.test(socket)) throw serverError('Unsafe Codex control socket', 'socket_unsafe');
  return socket;
}

function connectLocal(env) {
  const socket = resolveControlSocket(env);
  // Optional on Linux. nvm's Node does not search Debian's system module directory.
  let wsPath;
  try { wsPath = require.resolve('ws'); }
  catch {
    try { wsPath = require.resolve('/usr/share/nodejs/ws'); }
    catch { throw serverError('ws module unavailable', 'ws_missing'); }
  }
  const WebSocket = require(wsPath);
  return new WebSocket('ws+unix://' + socket + ':/', {
    handshakeTimeout: timeoutMs, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false,
  });
}

// One short-lived connection per check/delivery. No thread/resume, no user messages,
// and no subscription that could keep an otherwise closed Desktop thread alive.
export class LinuxAppServerClient {
  constructor(env, connect = connectLocal) {
    this.env = env;
    this.connect = connect;
    this.active = new Set();
    this.closed = false;
  }

  check(threadId) { return this.exchange(threadId); }
  deliver(threadId, prompt) { return this.exchange(threadId, prompt); }

  exchange(threadId, prompt) {
    if (this.closed) return Promise.reject(serverError('Client closed', 'client_closed', false));
    return new Promise((resolve, reject) => {
      let ws;
      try { ws = this.connect(this.env); }
      catch (err) {
        const code = typeof err?.code === 'string' ? err.code : 'socket_unavailable';
        reject(serverError(err?.message || 'Codex socket unavailable', code, false));
        return;
      }
      let id = 0, method, done = false, sent = false, opened = false;
      const finish = (reason, deliveryUnknown = sent, code = null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.active.delete(cancel);
        if (reason) reject(serverError(reason, code, deliveryUnknown));
        else resolve();
        if (reason) ws.terminate();
        else ws.close();
      };
      const cancel = () => finish('Codex connection closed', sent, sent ? 'delivery_outcome_unknown' : 'connection_closed');
      const timer = setTimeout(
        () => finish('Codex request timed out', sent, sent ? 'delivery_timeout' : 'timeout'),
        timeoutMs,
      );
      this.active.add(cancel);
      const request = (name, params) => {
        method = name;
        if (name === 'turn/start') sent = true;
        ws.send(JSON.stringify({ id: ++id, method, params }));
      };
      ws.on('error', (err) => {
        if (!opened && (err?.code === 'ECONNREFUSED' || err?.code === 'ENOENT')) {
          return finish('Codex control socket has no active listener', false, 'socket_unresponsive');
        }
        if (!opened) return finish('Codex socket connection failed', false, 'socket_connect_failed');
        cancel();
      });
      ws.once('close', cancel);
      ws.once('open', () => {
        opened = true;
        if (done) return;
        try {
          request('initialize', { clientInfo: { name: 'specialist_subagents', title: 'Specialist Subagents', version: '1' } });
        } catch { cancel(); }
      });
      ws.on('message', (data) => {
        if (done) return;
        try {
          const msg = JSON.parse(String(data));
          if (msg.method || msg.id !== id) return;
          if (msg.error) {
            return finish('Codex rejected request', false, method === 'turn/start' ? 'delivery_rejected' : 'request_rejected');
          }
          const result = msg.result;
          if (method === 'initialize' && result?.userAgent) {
            ws.send(JSON.stringify({ method: 'initialized' }));
            return request('thread/loaded/list', { limit: 100 });
          }
          if (method === 'thread/loaded/list' && Array.isArray(result?.data)) {
            if (!result.data.includes(threadId)) {
              if (result.nextCursor) return request(method, { limit: 100, cursor: result.nextCursor });
              return finish('Original thread is not loaded', false, 'thread_not_loaded');
            }
            if (prompt === undefined) return finish();
            return request('turn/start', {
              threadId, input: [],
              toolOutput: { namespace: 'specialist-subagents', name: 'run_completed', output: prompt },
            });
          }
          if (method === 'turn/start' && result?.turn?.id) {
            if (['inProgress', 'completed'].includes(result.turn.status)) return finish();
            if (['failed', 'interrupted'].includes(result.turn.status)) return finish('Turn did not start', false, 'delivery_rejected');
          }
          finish('Invalid Codex response', sent, sent ? 'delivery_outcome_unknown' : 'invalid_response');
        } catch {
          finish('Invalid Codex exchange', sent, sent ? 'delivery_outcome_unknown' : 'invalid_response');
        }
      });
    });
  }

  close() {
    this.closed = true;
    for (const cancel of this.active) cancel();
  }
}
