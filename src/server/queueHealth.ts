import type { JobLane } from './durableJobs';
import { type JobFault, recordJob, registerJob } from './jobs';
import { logger } from './logger';

export const queueStatus = 'طابور الأعمال (BullMQ)';
type Stage = 'producer' | 'worker';
const codes = new Map<string, JobFault>([
  ...['ECONNREFUSED','ECONNRESET','EPIPE','ENETUNREACH','EHOSTUNREACH','EAI_AGAIN','ENOTFOUND',
    '08000','08001','08003','08004','08006','08007','57P01','57P02','57P03'].map(code => [code,'connection'] as const),
  ['ETIMEDOUT','timeout'], ['57014','timeout'], ['53300','capacity'],
  ['55P03','contention'], ['40P01','contention'], ['40001','contention'],
  ['28P01','configuration'], ['28000','configuration'], ['42501','configuration'],
  ['42P01','configuration'], ['3F000','configuration'],
]);

/** Only return allowlisted identifiers. Never log queries, driver messages or connection values. */
export function queueProblem(error: unknown): { code: string; fault: JobFault } {
  let timedOut = false;
  for (let depth = 0; depth < 4 && error && typeof error === 'object'; depth++) {
    const current = error as { code?: unknown; cause?: unknown; message?: unknown; errors?: unknown[] };
    if (typeof current.code === 'string') {
      const fault = codes.get(current.code);
      if (fault) return { code: current.code, fault };
    }
    timedOut ||= typeof current.message === 'string' && /timeout|timed out/i.test(current.message);
    error = current.cause ?? current.errors?.[0];
  }
  return timedOut ? { code:'TIMEOUT', fault:'timeout' } : { code:'UNKNOWN', fault:'unavailable' };
}

/** One overview indicator, with independent recovery evidence for each unfinished operation. */
export function queueHealth() {
  registerJob(queueStatus);
  const incidents = new Map<string, {since:number; logged:number; count:number; code:string; fault:JobFault}>();
  function failure(error:unknown, lane:JobLane | 'startup', stage:Stage, job?:string) {
    const now = Date.now();
    const key = [lane,stage,job].join('/');
    const previous = incidents.get(key);
    const problem = queueProblem(error);
    const count = (previous?.count ?? 0) + 1;
    const log = !previous || previous.code !== problem.code || now - previous.logged >= 60_000;
    incidents.set(key,{...problem,since:previous?.since ?? now,logged:log ? now : previous.logged,count});
    recordJob(queueStatus,true,problem.fault);
    if (log) logger.warn('BullMQ PostgreSQL job queue unavailable',{lane,stage,job,...problem,count,pending:incidents.size});
  }
  function success(lane:JobLane,stage:Stage,job?:string) {
    // Completion proves only this operation and its connection. Other lanes and stages remain independent.
    let cleared = false;
    for (const name of job ? [job,undefined] : [undefined]) {
      const key = [lane,stage,name].join('/');
      const issue = incidents.get(key);
      if (!issue) continue;
      incidents.delete(key);
      cleared = true;
      logger.info('BullMQ PostgreSQL operation recovered',{
        lane,stage,job,scope:name?'job':'connection',code:issue.code,count:issue.count,
        elapsedMs:Math.max(0,Date.now()-issue.since),pending:incidents.size,
      });
    }
    if (!incidents.size) recordJob(queueStatus);
    else if (cleared) recordJob(queueStatus,true,[...incidents.values()].at(-1)?.fault);
  }
  return {failure,success};
}
