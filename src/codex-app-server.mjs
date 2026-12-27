import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const timeoutMs = 5000;

// Resolve Codex's private rendezvous symlink, never an address from a task or receipt.
function connectLocal(env) {
  const home = env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const socket = fs.realpathSync(path.join(home, 'app-server-control', 'app-server-control.sock'));
  const dir = fs.statSync(path.dirname(socket));
  const file = fs.statSync(socket);
  if (!file.isSocket() || [dir, file].some((s) => s.uid !== process.getuid() || (s.mode & 0o077))
      || /[:?#%]/.test(socket)) throw new Error('Unsafe Codex control socket');
  // Optional on Linux. nvm's Node does not search Debian's system module directory.
  let wsPath;
  try { wsPath = require.resolve('ws'); }
  catch { wsPath = require.resolve('/usr/share/nodejs/ws'); }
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
    if (this.closed) return Promise.reject(Object.assign(new Error('Client closed'), { deliveryUnknown: false }));
    return new Promise((resolve, reject) => {
      let ws;
      try { ws = this.connect(this.env); }
      catch { reject(Object.assign(new Error('Codex socket unavailable'), { deliveryUnknown: false })); return; }
      let id = 0, method, done = false, sent = false;
      const finish = (reason, deliveryUnknown = sent) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.active.delete(cancel);
        if (reason) reject(Object.assign(new Error(reason), { deliveryUnknown }));
        else resolve();
        if (reason) ws.terminate();
        else ws.close();
      };
      const cancel = () => finish('Codex connection closed');
      const timer = setTimeout(() => finish('Codex request timed out'), timeoutMs);
      this.active.add(cancel);
      const request = (name, params) => {
        method = name;
        if (name === 'turn/start') sent = true;
        ws.send(JSON.stringify({ id: ++id, method, params }));
      };
      ws.on('error', cancel);
      ws.once('close', cancel);
      ws.once('open', () => {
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
          if (msg.error) return finish('Codex rejected request', false);
          const result = msg.result;
          if (method === 'initialize' && result?.userAgent) {
            ws.send(JSON.stringify({ method: 'initialized' }));
            return request('thread/loaded/list', { limit: 100 });
          }
          if (method === 'thread/loaded/list' && Array.isArray(result?.data)) {
            if (!result.data.includes(threadId)) {
              if (result.nextCursor) return request(method, { limit: 100, cursor: result.nextCursor });
              return finish('Original thread is not loaded');
            }
            if (prompt === undefined) return finish();
            return request('turn/start', {
              threadId, input: [],
              toolOutput: { namespace: 'specialist-subagents', name: 'run_completed', output: prompt },
            });
          }
          if (method === 'turn/start' && result?.turn?.id) {
            if (['inProgress', 'completed'].includes(result.turn.status)) return finish();
            if (['failed', 'interrupted'].includes(result.turn.status)) return finish('Turn did not start', false);
          }
          finish('Invalid Codex response');
        } catch { finish('Invalid Codex exchange'); }
      });
    });
  }

  close() {
    this.closed = true;
    for (const cancel of this.active) cancel();
  }
}
