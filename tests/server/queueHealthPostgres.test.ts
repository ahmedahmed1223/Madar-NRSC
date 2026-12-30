import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { DurableJobs } from '../../src/server/durableJobs';
import { jobRuns, resetJobRuns } from '../../src/server/jobs';
import { queueHealth, queueStatus } from '../../src/server/queueHealth';

const connectionString=process.env.POSTGRES_TEST_URL;
it.skipIf(!connectionString)('reports a PostgreSQL lock timeout even with a ready API and recovers only after each producer succeeds',async()=>{
  const server=await createTestServer({DATABASE_ENGINE:'postgresql'});
  const schema=server.db.postgresSchema!;
  expect(schema).toMatch(/^madar_test_[a-f0-9]{12}$/);
  const client=new Client({connectionString,statement_timeout:5000});
  const health=queueHealth();
  const failures=vi.fn(health.failure);
  const successes=vi.fn(health.success);
  const jobs=new DurableJobs(connectionString!,schema,failures,successes);
  const status=()=>jobRuns().find(r=>r.name===queueStatus)!;
  const table='"'+jobs.schema+'".job';
  const delivery='notification-delivery';
  const keys=['publishNews','personalReminders',delivery,'bulletinMedia'];
  const effects:string[]=[];
  try {
    const admin=await loginAgent(server.app,'admin@akhbar.tv');
    await client.connect();
    await jobs.initialize();
    for (const key of keys) jobs.register(key,async()=>{effects.push(key);},key===delivery?'services':'newsroom');
    // The lock covers only this synthetic deployment's queue. The application uses the same DB.
    await client.query('BEGIN');
    await client.query('LOCK TABLE '+table+' IN ACCESS EXCLUSIVE MODE');
    const pending=Promise.allSettled(keys.map(key=>jobs.enqueue(key)));
    await expect.poll(async()=>Number((await client.query(
      "SELECT count(*) FROM pg_locks WHERE relation=$1::regclass AND NOT granted",[table])).rows[0].count),
    {timeout:2400,interval:50}).toBeGreaterThan(0);
    await admin.get('/api/ready').expect(200);
    await admin.get('/api/v1/work-log?metadataOnly=1').expect(200);
    expect((await pending).every(result=>result.status==='rejected')).toBe(true);
    for (const key of keys) expect(failures).toHaveBeenCalledWith(expect.objectContaining({code:'55P03'}),
      key===delivery?'services':'newsroom','producer',key);
    expect(status()).toMatchObject({ok:false,error:expect.stringContaining('القفل')});
    expect(successes).not.toHaveBeenCalled();
    await client.query('ROLLBACK');
    await admin.get('/api/ready').expect(200);
    expect(status().ok).toBe(false);
    expect((await client.query('SELECT id FROM '+table)).rowCount).toBe(0);
    await Promise.all(keys.slice(0,-1).map(key=>jobs.enqueue(key)));
    expect(status().ok).toBe(false);
    const last=await Promise.all([jobs.enqueue(keys[3]),jobs.enqueue(keys[3])]);
    expect(last[0]?.id).toBeTruthy();
    expect(last[0]?.id).toBe(last[1]?.id);
    expect(status().ok).toBe(true);
    expect(status().incident?.resolvedAt).toBeTruthy();
    expect(effects).toEqual([]);
    await jobs.start();
    await expect.poll(async()=>Number((await client.query("SELECT count(*) FROM "+table+" WHERE state='completed'")).rows[0].count),
      {timeout:10000}).toBe(keys.length);
    expect(effects.sort()).toEqual([...keys].sort());
  } finally {
    await client.query('ROLLBACK').catch(()=>{});
    await jobs.close();
    await client.end();
    resetJobRuns();
    server.close();
  }
},30000);
