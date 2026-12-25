import { expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProductionTaskSearch } from '../../src/server/indexedTaskServing';
import { loadConfig } from '../../src/server/config';
import { taskLauncherIdentityStatements } from '../../src/server/postgres/assignedTaskSearchCandidate';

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
