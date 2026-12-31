import assert from 'node:assert/strict';
import { parentPort, workerData } from 'node:worker_threads';
import { Client } from 'pg';
import { classifyDiagnosticStatement } from './indexVarianceQualification.mjs';
const { url,schema,mode,identity,authority,seek,actors }=workerData;
assert.equal(new URL(url).hostname,'127.0.0.1');
assert.match(schema,/^madar_test_[a-f0-9]{12}$/);
assert.ok(mode==='observer'||mode==='reader');
const name=n=>`variance-${schema}-${n}`;
let stopped=false;
parentPort.on('message',event=>{assert.equal(event,'stop');stopped=true;});
const stamp=()=>performance.timeOrigin+performance.now();
const client=new Client({connectionString:url,application_name:name(mode),statement_timeout:5000});
await client.connect();
try {
  await client.query(`SET search_path TO "${schema}"`);
  parentPort.postMessage({ready:true});
  if(mode==='observer') {
    const samples=[];
    while(!stopped){
      const start=stamp();
      const {rows}=await client.query(`SELECT pid,application_name,state,wait_event_type,wait_event,query,
        (extract(epoch FROM query_start)*1000)::double precision AS query_start_ms,
        (extract(epoch FROM xact_start)*1000)::double precision AS xact_start_ms,
        (extract(epoch FROM clock_timestamp())*1000)::double precision AS sampled_at_ms
        FROM pg_stat_activity
        WHERE datname=current_database() AND application_name IN ($1,$2) AND state='active'`,[`madar-nrcs-business:${schema}`,name('reader')]);
      const end=stamp();
      // No query text or parameters leave this worker; only classified synthetic backend activity.
      samples.push({sequence:samples.length,start,end,rows:rows.map(r=>({pid:r.pid,state:r.state,
        kind:classifyDiagnosticStatement(r.application_name===`madar-nrcs-business:${schema}`?'writer':'reader',r.query),
        queryStart:r.query_start_ms,xactStart:r.xact_start_ms,sampledAt:r.sampled_at_ms,
        waitType:r.wait_event_type,waitEvent:r.wait_event}))});
      await new Promise(resolve=>setTimeout(resolve,1));
    }
    parentPort.postMessage({samples});
  } else {
    let count=0;
    while(!stopped){
      const actor=actors[(workerData.offset+count)%actors.length];
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      try {
        // Exact product SQL, no synthetic sleeps, unbounded scans or authority relaxation.
        const params=[actor.databaseId,actor.sessionId,actor.userId,new Date().toISOString()];
        const principal=await client.query(identity,params);
        assert.equal(principal.rowCount,1);
        const rows=await client.query(seek,[actor.userId,256]);
        assert.ok(rows.rowCount>0&&rows.rowCount<=256);
        await client.query('COMMIT');
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const fresh=await client.query(authority,params);
        assert.equal(fresh.rowCount,1);
        await client.query('COMMIT');count++;
      } catch(error) {await client.query('ROLLBACK');throw error;}
    }
    parentPort.postMessage({queryPairs:count});
  }
} finally {await client.end();parentPort.close();}
