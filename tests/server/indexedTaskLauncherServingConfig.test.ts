import { expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProductionTaskSearch } from '../../src/server/indexedTaskServing';
import { loadConfig } from '../../src/server/config';
import { taskLauncherIdentityStatements, assignedTaskSearchIndexName, assignedTaskSearchEligibilitySQL, planUsesOrderedPrimaryAssignedTaskIndex, probeProductionAssignedEligibility, indexedProductionPresenceState } from '../../src/server/postgres/assignedTaskSearchCandidate';

const base = { NODE_ENV: 'production', DATABASE_ENGINE: 'postgresql',
  POSTGRES_URL: 'postgresql://fixture@127.0.0.1:5432/madar_search', COOKIE_SECURE: 'false' };

it('requires explicit production serving opt-in and keeps the experimental guard', () => {
  expect(loadConfig(base).indexedTaskSearchServing).toEqual({ mode: 'off' });
  const config = loadConfig({ ...base, EXPERIMENTAL_ASSIGNED_TASK_SEARCH: 'true', INDEXED_TASK_SEARCH_SERVING: 'eligible' });
  expect(config.experimentalAssignedTaskSearch).toBe(false);
  expect(config.indexedTaskSearchServing).toEqual({ mode: 'eligible' });
  expect(loadConfig({ ...base, NODE_ENV: 'test', INDEXED_TASK_SEARCH_SERVING: 'eligible' }).indexedTaskSearchServing).toEqual({ mode: 'off' });
  expect(loadConfig({ ...base, DATABASE_ENGINE: 'sqlite', INDEXED_TASK_SEARCH_SERVING: 'eligible' }).indexedTaskSearchServing).toEqual({ mode: 'off' });
});

it('binds a canary to the exact account, database and station, or stays off', () => {
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const lease = JSON.stringify({userId:'user-1',dbId:'db-1',stationId:'gaza',expiresAt});
  expect(loadConfig({ ...base, INDEXED_TASK_SEARCH_SERVING: 'canary', INDEXED_TASK_SEARCH_CANARY: lease }).indexedTaskSearchServing)
    .toEqual({mode:'canary', userId:'user-1',dbId:'db-1',stationId:'gaza',expiresAt,expiresAtMs:Date.parse(expiresAt)});
  for (const raw of [undefined,'{}','{"userId":"user-1","dbId":"db-1","stationId":""}', lease.replace('db-1','')])
    expect(loadConfig({ ...base, INDEXED_TASK_SEARCH_SERVING: 'canary', INDEXED_TASK_SEARCH_CANARY: raw }).indexedTaskSearchServing).toEqual({ mode: 'off' });
});

it('stays off for conflicting shadow settings and latches the kill or generation loss', () => {
  expect(loadConfig({...base,INDEXED_TASK_SEARCH_SERVING:'eligible',ASSIGNED_TASK_SEARCH_SHADOW_PILOT:'{}'}).indexedTaskSearchServing).toEqual({mode:'off'});
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'indexed-serving-test-'));
  const stop=path.join(dir,'indexed-task-search.stop');
  let current=true;
  try {
    const make=()=>createProductionTaskSearch({mode:'eligible'},'db-1',1,()=>current,dir);
    const cap=make()!;
    expect(cap.matchesHint('person','foreign-db')).toBe(false);
    expect(cap.matchesHint('person','db-1')).toBe(true);
    fs.writeFileSync(stop,'stop');
    expect(cap.enabled()).toBe(false);
    expect(make()).toBeUndefined();
    fs.unlinkSync(stop);
    expect(cap.enabled()).toBe(false);
    const restarted=make()!;
    expect(restarted.enabled()).toBe(true);
    current=false;
    expect(restarted.enabled()).toBe(false);
    current=true;
    expect(restarted.enabled()).toBe(false);
  } finally { if(fs.existsSync(stop))fs.unlinkSync(stop); fs.rmdirSync(dir); }
});

it('refuses missing, expired, malformed, or overlong canary expiry and latches at runtime expiry', () => {
  const now = Date.now();
  const input = {userId:'user-1',dbId:'db-1',stationId:'gaza'};
  const at = (expiresAt?:string) => loadConfig({...base,INDEXED_TASK_SEARCH_SERVING:'canary',INDEXED_TASK_SEARCH_CANARY:JSON.stringify({...input,expiresAt})}).indexedTaskSearchServing;
  for (const expiry of [undefined,'tomorrow',new Date(now-1000).toISOString(),new Date(now+31*60_000).toISOString(),new Date(now+60_000).toISOString().replace('Z','+00:00')])
    expect(at(expiry)).toEqual({mode:'off'});
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'indexed-canary-expiry-test-'));
  try {
    vi.spyOn(Date,'now').mockReturnValue(now);
    const expiry = new Date(now+1000).toISOString();
    const config = at(expiry);
    const cap=createProductionTaskSearch(config,'db-1',1,()=>true,dir)!;
    expect(cap.enabled()).toBe(true);
    vi.spyOn(Date,'now').mockReturnValue(now+1000);
    expect(cap.enabled()).toBe(false);
    expect(createProductionTaskSearch(config,'db-1',1,()=>true,dir)).toBeUndefined();
    vi.spyOn(Date,'now').mockReturnValue(now);
    expect(cap.enabled()).toBe(false);
  } finally { vi.restoreAllMocks(); fs.rmdirSync(dir); }
});

it('requires primary database evidence in the shared catalog-bearing identity query', () => {
  expect(taskLauncherIdentityStatements[1]).toContain('AND NOT pg_is_in_recovery()');
  expect(taskLauncherIdentityStatements[0]).not.toContain('pg_is_in_recovery()');
});

const ownerId = 'owner-1';
const ownerCondition = `((CASE WHEN data::jsonb ->> 'assigneeId' = '' THEN data::jsonb ->> 'assignedToId' ELSE data::jsonb ->> 'assigneeId' END) = '${ownerId}'::text)`;
const orderedScan = { 'Node Type':'Index Scan', 'Scan Direction':'Forward', 'Relation Name':'entities',
  'Index Name':assignedTaskSearchIndexName, 'Index Cond':ownerCondition };
const plan = (child:Record<string,unknown> = orderedScan) => [{Plan:{'Node Type':'Limit',Plans:[child]}}];

it('accepts only a forward ordered LIMIT with an exact owner-constrained primary seek', () => {
  expect(planUsesOrderedPrimaryAssignedTaskIndex(plan(),ownerId)).toBe(true);
  expect(planUsesOrderedPrimaryAssignedTaskIndex(JSON.stringify(plan({...orderedScan,'Node Type':'Index Only Scan'})),ownerId)).toBe(true);
  for(const bad of [plan({...orderedScan,'Index Cond':undefined}),plan({...orderedScan,'Index Cond':ownerCondition.replace(ownerId,'another-owner')}),
    plan({...orderedScan,Filter:'true'}),plan({...orderedScan,'Index Name':'other-index'}),plan({...orderedScan,'Scan Direction':'Backward'}),
    plan({'Node Type':'Sort',Plans:[orderedScan]}),plan({...orderedScan,'Node Type':'Bitmap Heap Scan'}),
    [{Plan:{'Node Type':'Limit',Plans:[orderedScan,orderedScan]}}],plan({...orderedScan,Plans:[orderedScan]})])
    expect(planUsesOrderedPrimaryAssignedTaskIndex(bad,ownerId)).toBe(false);
  expect(planUsesOrderedPrimaryAssignedTaskIndex(plan(),"owner'1")).toBe(false);
});

it('requires a transaction-local planner setting and never runs eligibility on an unproved plan', async () => {
  const run = async (explain:unknown, excess:{excess:number}[]=[], invalidate=false) => {
    const calls:{sql:string,args:unknown[]}[]=[];
    let current=true;
    const session={async all<T>(sql:string,...args:unknown[]):Promise<T[]> {
      calls.push({sql,args});
      if(sql.includes('set_config')) return [{bitmap:'off'}] as T[];
      if(sql.startsWith('EXPLAIN')) { if(invalidate)current=false; return [{'QUERY PLAN':explain}] as T[]; }
      return excess as T[];
    }};
    const result=probeProductionAssignedEligibility(session,ownerId,()=>current);
    return {calls,result};
  };
  const accepted=await run(plan());
  expect(await accepted.result).toBe(true);
  expect(accepted.calls).toEqual([
    {sql:'SELECT set_config(?, ?, true) AS bitmap',args:['enable_bitmapscan','off']},
    {sql:'EXPLAIN (FORMAT JSON) '+assignedTaskSearchEligibilitySQL,args:[ownerId]},
    {sql:assignedTaskSearchEligibilitySQL,args:[ownerId]},
  ]);
  const wrong=await run(plan({...orderedScan,Filter:'true'}));
  expect(await wrong.result).toBe(false);
  expect(wrong.calls).toHaveLength(2);
  const oversized=await run(plan(),[{excess:1}]);
  expect(await oversized.result).toBe(false);
  const stale=await run(plan(),[],true);
  await expect(stale.result).rejects.toThrow('Indexed search preflight unavailable');
  expect(stale.calls).toHaveLength(2);
});

it('uses the ordinary application-clock presence boundary, not an early extra touch', () => {
  const now=Date.parse('2026-12-25T10:00:00.000Z');
  const seen=(age:number)=>new Date(now-age).toISOString();
  expect(indexedProductionPresenceState(seen(299999),now)).toBe('current');
  expect(indexedProductionPresenceState(seen(300000),now)).toBe('current');
  expect(indexedProductionPresenceState(seen(300001),now)).toBe('due');
  expect(indexedProductionPresenceState('invalid',now)).toBe('invalid');
});
