import test from 'node:test';
import assert from 'node:assert/strict';
import { createScheduler } from './automation.mjs';

function fixture() {
  let time=0, tick, stage={state:'idle',cueState:'empty'};
  const sent=[];
  const scheduler=createScheduler({
    send:cmd=>{sent.push(cmd);return true;}, notify:()=>{}, read:()=>stage, now:()=>time,
    every:fn=>{tick=fn;return 1;}, cancel:()=>{},
  });
  return {sent,scheduler,
    arm:(...events)=>scheduler.configure({armed:true,events:events.map(([at,policy='protect'])=>({
      id:'ev'+at,at,policy,listId:'list',title:'test',rows:[{id:String(at),src:'media',inSec:0,outSec:1}],
    }))}),
    async at(ms,report){time=ms;if(report)stage=report;tick();await Promise.resolve();},
  };
}

test('clock catch-up never dispatches two cuts on one heartbeat',async()=>{
  for (const policy of ['protect','cut']) {
    const f=fixture();
    f.arm([1000,policy],[2000,policy]);
    await f.at(2100);
    assert.deepEqual(f.sent.map(c=>c.row.id),['1000']);
    assert.equal(f.scheduler.snapshot().recent.find(v=>v.id==='ev2000').result,'busy');
  }
});
test('a protected event waits for the previous command to reach the engine',async()=>{
  const f=fixture();
  f.arm([1000],[2100],[3200],[4300]);
  await f.at(1000);
  await f.at(2100); // still the original idle snapshot
  await f.at(3200,{state:'idle',cueState:'loading'});
  assert.equal(f.sent.length,1);
  await f.at(4300,{state:'held',cueState:'empty'});
  assert.deepEqual(f.sent.map(c=>c.row.id),['1000','4300']);
  assert.equal(f.sent[0].protect,true);
});
test('protect preserves a manual cue and a pending take; only an explicit cut may replace a programme',async()=>{
  for (const report of [{state:'playing'},{state:'paused'},{state:'idle',cueState:'loading'},
      {state:'held',cueState:'ready',cueAuto:false},{state:'held',cueState:'ready',cueAuto:true,taking:true}]) {
    const f=fixture();
    f.arm([1000],[3000,'cut']);
    await f.at(1000,report);
    assert.equal(f.sent.length,0,JSON.stringify(report));
    await f.at(3000,{state:'playing'});
    assert.equal(f.sent.length,1);
    assert.equal(f.sent[0].row.id,'3000');
  }
});
test('disarm revokes the timer, rejects old callbacks and never replays missed events',async()=>{
  const f=fixture();
  f.arm([1000],[4100]);
  await f.at(3300);
  assert.equal(f.sent.length,0);
  assert.equal(f.scheduler.snapshot().recent[0].result,'late');
  assert.equal(f.scheduler.disarm().armed,false);
  await f.at(4100);
  assert.equal(f.sent.length,0);
  assert.deepEqual(f.scheduler.snapshot().events,[]);
});
