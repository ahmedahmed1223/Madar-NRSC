import test from 'node:test';
import assert from 'node:assert/strict';
import { percentile, qualifyNeutral, qualifyOverlap, classifyDiagnosticStatement } from './indexVarianceQualification.mjs';
const arm = (value) => Array.from({length:300},(_,round)=>({round,ms:value}));
test('neutral uses nearest-rank P95, all samples',()=>{
  assert.equal(percentile([5,1,2,3,4],.95),5);
  assert.equal(percentile([5,1,2,3,4],.5),3);
  assert.equal(qualifyNeutral([arm(10),arm(10),arm(10),arm(10)]).pass,true);
});
test('neutral rejects a pair whose p95 ratio or conditional CI exceed 10%',()=>{
  assert.equal(qualifyNeutral([arm(10),arm(12),arm(10),arm(10)]).pass,false);
  assert.equal(qualifyNeutral([arm(10),arm(10),arm(10),arm(12)]).pass,false);
});
test('missing, duplicate, invalid, extra or out-of-order samples stop qualification',()=>{
  for (const bad of [arm(10).slice(1),[...arm(10),{round:300,ms:10}],arm(0),arm(Infinity),[...arm(10).slice(0,299),{round:0,ms:10}],arm(10).reverse()]) {
    assert.throws(()=>qualifyNeutral([arm(10),arm(10),arm(10),bad]));
  }
});
test('independent schemas do not share bootstrap draw positions',()=>{
  const varied=arm(10).map(x=>({...x,ms:x.round%20===0?15:10}));
  const result=qualifyNeutral([varied,varied,varied,varied]);
  assert.equal(result.pairs[0].ratio,0);
  assert.ok(result.pairs[0].interval[0]<0&&result.pairs[0].interval[1]>0,'independent arm noise must not collapse to zero');
});
const intervals=Array.from({length:300},(_,round)=>({round,start:1000+round*10,end:1000+round*10+8}));
const observation=(i)=>({sequence:i.round,start:i.start+1,end:i.start+3,rows:[
  {pid:1,kind:'entity-dml',queryStart:i.start+.5,xactStart:i.start+.25,sampledAt:i.start+2,waitType:null,waitEvent:null},
  {pid:2,kind:'candidate-seek',queryStart:i.start-1,xactStart:i.start-2,sampledAt:i.start+2,waitType:'IO',waitEvent:'DataFileRead'},
]});
test('overlap requires 240 unique writer intervals containing valid active DML and reader observations',()=>{
  const observations=intervals.slice(0,240).map(observation);
  const qualified=qualifyOverlap(intervals,observations);
  assert.equal(qualified.pass,true);
  assert.equal(qualified.coActiveNoWait,0,'IO waits are not CPU evidence');
  assert.equal(qualifyOverlap(intervals,observations.slice(0,239)).pass,false);
  assert.throws(()=>qualifyOverlap(intervals,[...observations.slice(0,239),observations[0]]));
  assert.throws(()=>qualifyOverlap(intervals,observations.map(o=>({...o,rows:[...o.rows,o.rows[0]]}))));
  assert.equal(qualifyOverlap(intervals,observations.map(o=>({...o,rows:[o.rows[0]]}))).pass,false);
  assert.equal(qualifyOverlap(intervals,observations.map(o=>({...o,rows:[o.rows[1]]}))).pass,false);
  assert.equal(qualifyOverlap(intervals,[{...observations[0],start:observations[0].start-2,end:observations[0].end+10}]).pass,false);
});
test('reject stale writer transaction, client wait, setup or unrelated SQL and count commits separately',()=>{
  const obs=intervals.slice(0,240).map(observation);
  for(const patch of [{xactStart:999},{queryStart:999},{waitType:'Client',waitEvent:'ClientRead'},{kind:'other'},{kind:'commit'}]){
    const result=qualifyOverlap(intervals,obs.map(o=>({...o,rows:[{...o.rows[0],...patch},o.rows[1]]})));
    assert.equal(result.pass,false);
  }
  const commits=qualifyOverlap(intervals,obs.map(o=>({...o,rows:[{...o.rows[0],kind:'commit'},o.rows[1]]})));
  assert.equal(commits.commitObserved,240);
  assert.equal(classifyDiagnosticStatement('writer',' SELECT set_config($1,$2,true)'), 'other');
  assert.equal(classifyDiagnosticStatement('writer','COMMIT'),'commit');
  assert.equal(classifyDiagnosticStatement('writer','INSERT INTO entities (collection, id, data, position, version, rev, deleted, created_at, updated_at, updated_by) VALUES ($1,$2,$3,$4,1,$5,0,$6,$7,$8)'),'entity-dml');
  assert.equal(classifyDiagnosticStatement('writer','WITH revision AS (\n UPDATE meta SET value = (value::bigint + 1)::text WHERE key = \'rev\' RETURNING value::bigint AS rev)\n INSERT INTO entities AS stored (collection,id,data)'),'entity-dml');
  assert.equal(classifyDiagnosticStatement('reader','SELECT id,position, task FROM entities'),'candidate-seek');
});

test('independent save worker uses the unchanged original HTTP writer contract on a disposable local stub',async()=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const {Worker}=await import('node:worker_threads');
  let actual;
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);
    actual={path:req.url,method:req.method,body:JSON.parse(Buffer.concat(chunks)),client:req.headers['x-nrcs-client']};
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({results:[{ok:true}]}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const worker=new Worker(new URL('./indexVarianceSaveWorker.mjs',import.meta.url),{workerData:{base:`http://127.0.0.1:${server.address().port}`,writer:'synthetic-test-cookie=none'}});
  try{
    const [ready]=await once(worker,'message');assert.equal(ready.ready,true);
    const response=once(worker,'message');worker.postMessage({phase:'variance-save',round:7});
    const [r]=await response;assert.equal(r.phase,'variance-save');assert.equal(r.round,7);assert.ok(r.ms>0&&r.start<=r.sentAt&&r.sentAt<=r.end);
    assert.equal(actual.method,'POST');assert.equal(actual.path,'/api/v1/data/sync');assert.equal(actual.client,'web');
    assert.equal(actual.body.ops[0].id,'search-save-variance-save-7');assert.equal(actual.body.ops[0].d.id,'search-save-variance-save-7');
  }finally{await worker.terminate();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
