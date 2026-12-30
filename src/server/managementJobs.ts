import { createHash, randomUUID } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { ManagementResult } from '../shared/managementReports';
import { currentBusinessActor, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';

type Run = (signal: AbortSignal, progress: (percent: number) => void) => Promise<ManagementResult>;
type State = 'queued' | 'running' | 'ready' | 'cancelled' | 'failed';
export type ReportStatus = { status: State; progress: number; fingerprint: string; result?: ManagementResult };
type Task = ReportStatus & {
  id: string; userId: string; sessionId: string; authority: string; expires: number;
  run?: Run; stop: AbortController; bytes: number;
};
type Queue = {
  jobs: Map<string, Task>; wake?: () => Promise<unknown>; worker?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>; pending: boolean; closed: boolean;
};

// BullMQ carries a single wake-up, never the report, a session or an employee's filters.
// A restart deliberately invalidates unfinished work and cached downloads.
const queues = new WeakMap<NewsroomDatabase, Queue>();
const ttl = 5 * 60_000, deadline = 10 * 60_000;
const maxJobs = 16, maxActivePerUser = 2, maxRows = 100_000;
const maxBytes = 24 * 1024 * 1024, cacheBytes = 48 * 1024 * 1024;
const active = (task: Task) => task.status === 'queued' || task.status === 'running';
function queueFor(db: NewsroomDatabase) {
  let queue = queues.get(db);
  if (!queue) {
    queue = { jobs: new Map(), pending: false, closed: false };
    queues.set(db, queue);
  }
  return queue;
}

// sessionId is the server-side digest, never a cookie. Source-specific permissions
// and query selection are rechecked separately by the router before every download.
function authority(db: NewsroomDatabase, auth: AuthContext) {
  const u = auth.user;
  return createHash('sha256').update(JSON.stringify([db.getMeta('db_id'), u.id, u.role, u.customRoleId, u.departmentId,
    u.stationId, u.stationScopeIds, u.managedGroupIds, u.managedStationIds, [...auth.permissions].sort(),
    db.getMeta('management.oversight.v1.' + u.id), db.getRow('settings', 'singleton')?.v])).digest('hex');
}
function authorized(db: NewsroomDatabase, task: Task) {
  if (task.expires <= Date.now() || task.stop.signal.aborted || db.maintenance.paused || db.postgresWriterLost) return false;
  const actor = currentBusinessActor(db, task);
  return !!actor?.can('reports.export') && authority(db, actor) === task.authority;
}
function clear(task: Task, status: 'failed' | 'cancelled') {
  task.status = status;
  task.expires = Date.now() + ttl;
  task.bytes = 0;
  delete task.run;
  delete task.result;
  task.stop.abort();
}
function expire(queue: Queue) {
  if (queue.timer) clearTimeout(queue.timer);
  let next = Infinity;
  for (const [id, task] of queue.jobs) {
    if (task.expires <= Date.now()) {
      queue.jobs.delete(id);
      clear(task, 'cancelled');
    } else next = Math.min(task.expires, next);
  }
  if (Number.isFinite(next)) queue.timer = setTimeout(() => expire(queue), Math.max(1, next - Date.now())).unref();
}

async function measure(result: ManagementResult, signal: AbortSignal) {
  if (result.rows.length > maxRows) return Infinity;
  const { rows, ...metadata } = result;
  let bytes = Buffer.byteLength(JSON.stringify(metadata));
  for (let start = 0; start < rows.length; start += 256) {
    if (signal.aborted || bytes > maxBytes) return Infinity;
    bytes += Buffer.byteLength(JSON.stringify(rows.slice(start, start + 256)));
    await yieldTurn();
  }
  return bytes;
}

async function execute(db: NewsroomDatabase, queue: Queue, task: Task) {
  const run = task.run!;
  delete task.run;
  task.status = 'running';
  const progress = (percent: number) => {
    if (task.status === 'running' && Number.isFinite(percent))
      task.progress = Math.max(task.progress, Math.min(99, Math.floor(percent)));
  };
  try {
    if (!authorized(db, task)) return;
    const result = await run(task.stop.signal, progress);
    if (task.stop.signal.aborted || result.partial || !result.exportable || result.fingerprint !== task.fingerprint) return;
    const bytes = await measure(result, task.stop.signal);
    if (bytes > maxBytes || queue.closed || !authorized(db, task)) return;
    const retained = [...queue.jobs.values()].reduce((total, entry) => total + entry.bytes, 0);
    if (retained + bytes > cacheBytes) return;
    Object.assign(task, { status: 'ready', progress: 100, expires: Date.now() + ttl, bytes, result });
  } catch {
    // Never include raw database or source errors in polling responses or the queue.
  } finally {
    if (task.status === 'running') clear(task, 'failed');
    expire(queue);
  }
}

export function drainReports(db: NewsroomDatabase): Promise<void> {
  const queue = queueFor(db);
  if (queue.worker) return queue.worker;
  queue.worker = Promise.resolve().then(async () => {
    // A finite batch leaves room for the other periodic jobs on the services lane.
    for (const task of [...queue.jobs.values()]) {
      if (queue.closed || db.maintenance.paused || db.postgresWriterLost) break;
      if (!task.run || task.status !== 'queued') continue;
      await execute(db, queue, task);
      await yieldTurn();
    }
  }).finally(() => {
    delete queue.worker;
    if (!queue.wake && reportsPending(db) && !db.maintenance.paused && !db.postgresWriterLost) schedule(db, queue);
  });
  return queue.worker;
}

export function reportsPending(db: NewsroomDatabase) {
  const queue = queues.get(db);
  return !!queue && !queue.closed && !queue.worker && [...queue.jobs.values()].some(task => task.status === 'queued');
}

function schedule(db: NewsroomDatabase, queue: Queue) {
  if (queue.pending || queue.worker || queue.closed) return;
  queue.pending = true;
  // Return the enqueue response before performing even the first database read.
  setImmediate(() => {
    queue.pending = false;
    if (!reportsPending(db)) return;
    const trigger = queue.wake ? queue.wake() : db.maintenance.background(() => drainReports(db));
    void trigger.catch(() => { /* The server retries pending jobs on the next periodic wake-up. */ });
  });
}

export function bindReportWorker(db: NewsroomDatabase, wake: () => Promise<unknown>) {
  const queue = queueFor(db);
  queue.wake = wake;
  if (reportsPending(db)) schedule(db, queue);
}

export function stopReportJobs(db: NewsroomDatabase) {
  const queue = queues.get(db);
  if (!queue) return;
  queue.closed = true;
  if (queue.timer) clearTimeout(queue.timer);
  for (const task of queue.jobs.values()) clear(task, 'cancelled');
  queue.jobs.clear();
  delete queue.wake;
}

export function enqueueReport(db: NewsroomDatabase, auth: AuthContext, fingerprint: string, run: Run): { id: string } | null {
  const queue = queueFor(db);
  if (!fingerprint || fingerprint.length > 160 || queue.closed || !auth.can('reports.export') ||
    db.maintenance.paused || db.postgresWriterLost) return null;
  expire(queue);
  const userId = auth.user.id, sessionId = auth.sessionId;
  const own = [...queue.jobs.values()].filter(job => job.userId === userId);
  const key = authority(db, auth);
  const existing = own.find(job => job.sessionId === sessionId && job.fingerprint === fingerprint &&
    job.authority === key && (active(job) || job.status === 'ready'));
  if (existing) return { id: existing.id };
  if (own.filter(active).length >= maxActivePerUser || queue.jobs.size >= maxJobs) return null;
  const id = randomUUID();
  queue.jobs.set(id, { id, userId, sessionId, authority: key, fingerprint, run, stop: new AbortController(),
    status: 'queued', progress: 0, bytes: 0, expires: Date.now() + deadline });
  expire(queue);
  schedule(db, queue);
  return { id };
}

function find(db: NewsroomDatabase, auth: AuthContext, id: string) {
  const queue = queues.get(db);
  const task = queue?.jobs.get(id);
  if (!queue || !task || queue.closed || task.userId !== auth.user.id || task.sessionId !== auth.sessionId) return null;
  if (db.maintenance.paused || db.postgresWriterLost) return null;
  const actor = currentBusinessActor(db, task);
  if (task.expires <= Date.now() || !auth.can('reports.export') || !actor?.can('reports.export') ||
    authority(db, actor) !== task.authority) {
    queue.jobs.delete(id);
    clear(task, 'cancelled');
    return null;
  }
  return task;
}
export function getReportJob(db: NewsroomDatabase, auth: AuthContext, id: string): ReportStatus | null {
  const task = find(db, auth, id);
  if (!task) return null;
  const { status, progress, fingerprint, result } = task;
  return { status, progress, fingerprint, ...(result && { result }) };
}
export function cancelReport(db: NewsroomDatabase, auth: AuthContext, id: string): boolean {
  const task = find(db, auth, id);
  if (!task) return false;
  if (task.status !== 'cancelled') {
    clear(task, 'cancelled');
    expire(queueFor(db));
  }
  return true;
}
