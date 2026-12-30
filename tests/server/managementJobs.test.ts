import { setImmediate as turn } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestServer } from '../helpers';
import { buildAuthContext, type AuthContext } from '../../src/server/auth';
import { bindReportWorker, cancelReport, drainReports, enqueueReport, getReportJob, stopReportJobs } from '../../src/server/managementJobs';
import type { ManagementResult } from '../../src/shared/managementReports';

let fixture: Awaited<ReturnType<typeof createTestServer>>;
let actor: AuthContext;
const sample = (fingerprint:string): ManagementResult => ({
  fingerprint, asOf:new Date().toISOString(), zone:'UTC', total:1, matching:1, metrics:[], notes:[], columns:['موظف'],
  rows:[{ id:'row',at:'',metrics:[],cells:['بيانات خاصة'] }], exportable:true, partial:false,
  annotations:{}, ranking:[], trends:[],
});
beforeEach(async () => {
  fixture = await createTestServer();
  const { db } = fixture;
  const user = db.listCollection('users').find(r => r.d.role === 'SUPER_ADMIN')!.d;
  db.createSession('reports-job',user.id,3600000,undefined,undefined);
  actor=buildAuthContext(db,user,'reports-job');
});
afterEach(() => {
  vi.useRealTimers();
  stopReportJobs(fixture.db);
  fixture.close();
});

it('delegates one opaque wakeup, isolates the session and never persists the result', async () => {
  const {db}=fixture;
  const tick=vi.fn(async()=>{});
  bindReportWorker(db,tick);
  const revision=db.currentRev();
  const run=vi.fn(async()=>sample('summary'));
  const job=enqueueReport(db,actor,'summary',run)!;
  expect(enqueueReport(db,actor,'summary',run)).toEqual(job);
  expect(getReportJob(db,actor,job.id)).toMatchObject({ status:'queued',progress:0 });
  await turn();
  expect(tick).toHaveBeenCalledOnce();
  expect(tick.mock.calls[0]).toEqual([]);
  await Promise.all([drainReports(db),drainReports(db)]);
  expect(run).toHaveBeenCalledOnce();
  expect(getReportJob(db,actor,job.id)).toMatchObject({ status:'ready',progress:100,result:{matching:1} });
  expect(db.currentRev()).toEqual(revision);
  db.createSession('second-tab',actor.user.id,3600000,undefined,undefined);
  const elsewhere=buildAuthContext(db,actor.user,'second-tab');
  expect(getReportJob(db,elsewhere,job.id)).toBeNull();
  expect(cancelReport(db,elsewhere,job.id)).toBe(false);
  db.deleteSession(actor.sessionId);
  expect(getReportJob(db,actor,job.id)).toBeNull();
});

it('local workers yield a cancellation point and drop late results', async () => {
  const {db}=fixture;
  let done!:()=>void;
  const finished=new Promise<void>(resolve=>{done=resolve;});
  let interrupted=false;
  const job=enqueueReport(db,actor,'cancel',async (signal,progress)=>{
    progress(32);progress(10);
    await new Promise<void>(resolve=>signal.addEventListener('abort',()=>{interrupted=true;resolve();},{once:true}));
    done();
    return sample('cancel');
  })!;
  await vi.waitFor(()=>expect(getReportJob(db,actor,job.id)).toMatchObject({status:'running', progress:32}));
  expect(cancelReport(db,actor,job.id)).toBe(true);
  await finished;
  await turn();
  expect(interrupted).toBe(true);
  expect(getReportJob(db,actor,job.id)).toMatchObject({status:'cancelled'});
  expect(getReportJob(db,actor,job.id)?.result).toBeUndefined();
});

it('invalidates earlier results if delegation changes and discards queued work on shutdown', async () => {
  const {db}=fixture;
  bindReportWorker(db,async()=>{});
  const missingPermission={ ...actor, can: (right:string) => right !== 'reports.export' && actor.can(right) };
  expect(enqueueReport(db,missingPermission,'denied',async()=>sample('denied'))).toBeNull();
  const ready=enqueueReport(db,actor,'one',async()=>sample('one'))!;
  await drainReports(db);
  expect(getReportJob(db,actor,ready.id)?.status).toBe('ready');
  const run=vi.fn(async()=>sample('two'));
  const queued=enqueueReport(db,actor,'two',run)!;
  db.setMeta('management.oversight.v1.'+actor.user.id,JSON.stringify({enabled:false,version:2}));
  expect(getReportJob(db,actor,ready.id)).toBeNull();
  await drainReports(db);
  expect(run).not.toHaveBeenCalled();
  expect(getReportJob(db,actor,queued.id)).toBeNull();
  const waiting=enqueueReport(db,actor,'exit',run)!;
  stopReportJobs(db);
  await drainReports(db);
  expect(run).not.toHaveBeenCalled();
  expect(getReportJob(db,actor,waiting.id)).toBeNull();
});

it('bounds concurrent submissions and expires short-lived results; rejects changed, partial or non-exportable output', async () => {
  const {db}=fixture;
  bindReportWorker(db,async()=>{});
  const submit=(key:string, flags:Partial<ManagementResult>)=>enqueueReport(db,actor,key,async()=>({...sample(key),...flags}));
  const first=submit('one',{partial:true})!, second=submit('two',{exportable:false})!;
  expect(submit('three',{})).toBeNull();
  await drainReports(db);
  const changed=submit('older',{fingerprint:'changed'})!, complete=submit('ready',{})!;
  await drainReports(db);
  for(const job of [first,second,changed]){
    expect(getReportJob(db,actor,job.id)?.status).toBe('failed');
    expect(getReportJob(db,actor,job.id)?.result).toBeUndefined();
  }
  expect(getReportJob(db,actor,complete.id)?.status).toBe('ready');
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(Date.now()+6*60_000);
  expect(getReportJob(db,actor,complete.id)).toBeNull();
});
