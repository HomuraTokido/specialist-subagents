// Pure ledger queries shared by the daemon and a read-only maintenance preview.
// The decision is independent of client-provided seat names and mutable owner labels.
import { message } from './presets.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DAY = 86_400_000;
function key(dir) {
  let resolved = path.resolve(dir);
  try { resolved = fs.realpathSync.native(resolved); } catch { /* missing directories use their absolute path */ }
  return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
}
const scratch = key(fileURLToPath(new URL('../.data/nowhere', import.meta.url)));
// Only check real paths for the service's scratch directory, which may have
// been reached through a former checkout junction. Do not scan project paths.
const temporary = (row) => row.cwd && !row.domain &&
  path.basename(row.cwd).toLowerCase() === 'nowhere' && key(row.cwd) === scratch;

export function activeExperts(db, nowMs = Date.now()) {
  const cutoff = new Date(nowMs - 30 * DAY).toISOString();
  // A handoff writes another task event but does not make an idle expert active.
  const rows = db.prepare(`
    SELECT s.id, s.cwd, s.domain, json_extract(r.spec, '$.expert_by') AS by_domain
    FROM seats s JOIN roles r ON r.id = s.role
    WHERE s.state != 'closed' AND coalesce(s.fork, 0) = 0 AND coalesce(json_extract(r.spec, '$.skill_refiner'), 0) = 0 AND s.role != 'refiner'
      AND NOT EXISTS (SELECT 1 FROM candidate_runs cr WHERE cr.seat = s.id)
      AND EXISTS (SELECT 1 FROM events e WHERE e.seat = s.id AND e.kind = 'task'
        AND e.at >= ? AND e.at <= ? AND coalesce(e.body, '') NOT LIKE '（服务消息，不是新任务）写交接：%')
  `).all(cutoff, new Date(nowMs).toISOString());
  return new Set(rows.filter((r) => r.by_domain === 'domain'
    ? Boolean(r.domain) : r.cwd && !temporary(r)).map((r) => r.id));
}

// Never cancel a live process. A finalized run can still need a verdict: task_result
// and seat_verdict use the immutable task sequence even after the seat is closed.
export function archivePlan(db, { seat = null, nowMs = Date.now(), includeLegacy = false } = {}) {
  const rows = db.prepare(`
    SELECT s.id, s.role, s.state, s.cwd, s.domain, s.updated_at, s.pid, s.handle, s.expertise, s.session_file,
      r.id AS registered, json_extract(r.spec, '$.expert_by') AS by_domain,
      EXISTS (SELECT 1 FROM events e WHERE e.seat = s.id AND e.kind = 'task') AS tasked,
      EXISTS (SELECT 1 FROM candidate_runs cr WHERE cr.seat = s.id) AS refiner_job
    FROM seats s LEFT JOIN roles r ON r.id = s.role
    WHERE s.state IN ('done','failed','interrupted','open') AND coalesce(s.fork,0) = 0
      AND (? IS NULL OR s.id = ?) AND trim(coalesce(s.backlog,'')) = '' AND s.pending_handoff IS NULL
      AND NOT EXISTS (SELECT 1 FROM runs u WHERE (u.seat = s.id OR u.expert = s.id) AND u.ended_at IS NULL)
      AND NOT EXISTS (
        SELECT 1 FROM candidate_runs cr LEFT JOIN candidates c ON c.id = cr.candidate_id
        WHERE cr.seat = s.id AND (cr.ended_at IS NULL OR cr.status = 'running'
          OR (cr.candidate_id IS NOT NULL AND (c.state IS NULL OR c.state IN ('pending','deferred')))))
      AND EXISTS (SELECT 1 FROM roles)
  `).all(seat, seat);
  const result = [];
  for (const row of rows) {
    let reason;
    if (!row.tasked) {
      if (!row.session_file && !row.expertise && !row.refiner_job &&
          !(row.state === 'open' && (row.pid || row.handle)) && Date.parse(row.updated_at) <= nowMs - DAY) reason = message('空座位超过 24 小时未接单', 'Seat unused for 24 hours');
    } else if (row.state !== 'open') {
      if (row.refiner_job) reason = message('Refiner 工作与候选审核已结束', 'Refiner run and candidate review finished');
      else if (temporary(row)) reason = message('一次性任务已结束', 'One-shot task finished');
      else if (!row.registered) reason = message('岗位已退役', 'Role retired');
      else if (includeLegacy && row.by_domain === 'domain' && !row.domain) {
        reason = message('历史目录座位已改由领域寻址', 'Legacy directory seat now addressed by domain');
      }
    }
    if (reason) result.push({ seat: row.id, reason });
  }
  return result;
}
