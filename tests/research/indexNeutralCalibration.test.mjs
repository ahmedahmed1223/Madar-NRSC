import test from 'node:test';
import assert from 'node:assert/strict';
import { calendar, percentile, qualifyRunner, qualifyExperiment } from './indexNeutralCalibration.mjs';
const make=(mirror,fn=()=>10)=>calendar(mirror).map(label=>({label,completed:true,data:Array.from({length:300},(_,round)=>({round,ms:fn(label,round)}))}));
test('fixed mirrored 3-pair order and nearest-rank percentile',()=>{
  assert.deepEqual(calendar('forward'),['A1','B1','B2','A2','A3','B3']);
  assert.deepEqual(calendar('reverse'),['B1','A1','A2','B2','B3','A3']);
  assert.throws(()=>calendar('other'));assert.equal(percentile([5,1,2,3,4],.95),5);
});
test('identical constant arms qualify independently in both orders',()=>{
  for(const mirror of ['forward','reverse']){
    const r=qualifyRunner('legacy',mirror,make(mirror));
    assert.equal(r.pass,true);assert.equal(r.samplesPerLabel,900);assert.equal(r.pooled.ratio,0);assert.deepEqual(r.pooled.interval,[0,0]);
  }
});
test('one out-of-budget 300-pair point cannot be rescued by pooled result',()=>{
  const r=qualifyRunner('legacy','forward',make('forward',(label,round)=>label==='B1'&&round<16?12:10));
  assert.equal(r.pass,false);assert.ok(r.pairs[0].ratio>.1);assert.equal(r.pooled.ratio,0);
});
test('independent hierarchical bootstrap exposes uncertainty and is deterministic',()=>{
  const arms=make('reverse',(label,round)=>round%20===0?15:10);
  const a=qualifyRunner('aligned','reverse',arms),b=qualifyRunner('aligned','reverse',arms);
  assert.deepEqual(a,b);assert.ok(a.pooled.interval[0]<0&&a.pooled.interval[1]>0);assert.equal(a.pooled.ratio,0);
  assert.equal(a.pass,false,'confidence crosses ±10% although point equals zero');
});
test('wrong order, missing/duplicate rounds, incomplete arm and invalid samples fail closed',()=>{
  const bad=[make('forward').reverse(),make('forward').slice(1),make('forward').map((a,i)=>i? a:{...a,completed:false}),make('forward').map((a,i)=>i?a:{...a,data:a.data.slice(1)}),make('forward').map((a,i)=>i?a:{...a,data:a.data.map((x,j)=>j===299?{round:0,ms:10}:x)}),make('forward',()=>Infinity)];
  for(const a of bad)assert.throws(()=>qualifyRunner('legacy','forward',a));
});
test('experiment fails closed on any failed, missing or duplicate runner even if others pass',()=>{
  const results=['legacy','aligned'].flatMap(seed=>['forward','reverse'].map(mirror=>({seed,mirror,pass:true})));
  assert.equal(qualifyExperiment(results).pass,true);
  assert.equal(qualifyExperiment(results.map((r,i)=>i?r:{...r,pass:false})).pass,false);
  assert.equal(qualifyExperiment(results.slice(1)).pass,false);
  assert.equal(qualifyExperiment([results[0],results[0],...results.slice(2)]).pass,false);
});

test('neutral worker calls exact original independent HTTP save on disposable loopback stub',async()=>{
  const {createServer}=await import('node:http');const {once}=await import('node:events');const {Worker}=await import('node:worker_threads');
  let actual;
  const server=createServer(async(req,res)=>{const buffers=[];for await(const c of req)buffers.push(c);actual={method:req.method,path:req.url,body:JSON.parse(Buffer.concat(buffers))};res.setHeader('Content-Type','application/json');res.end(JSON.stringify({results:[{ok:true}]}));});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const worker=new Worker(new URL('./indexNeutralSaveWorker.mjs',import.meta.url),{workerData:{base:`http://127.0.0.1:${server.address().port}`,writer:'synthetic-test-cookie=none'}});
  try{
    const [ready]=await once(worker,'message');assert.equal(ready.ready,true);
    const response=once(worker,'message');worker.postMessage({phase:'variance-save',round:7});
    const [r]=await response;assert.equal(r.phase,'variance-save');assert.equal(r.round,7);assert.ok(r.ms>0&&r.start<=r.sentAt&&r.sentAt<=r.end);
    assert.equal(actual.method,'POST');assert.equal(actual.path,'/api/v1/data/sync');assert.equal(actual.body.ops[0].id,'search-save-variance-save-7');
    const rejected=once(worker,'message');worker.postMessage({phase:'variance-replay',round:7});assert.equal((await rejected)[0].failed,true);
  }finally{await worker.terminate();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
