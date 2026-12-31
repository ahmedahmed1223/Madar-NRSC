import assert from 'node:assert/strict';
import { parentPort,workerData } from 'node:worker_threads';
import { timedSave } from '../server/indexedTaskLauncherWriter.mjs';
const {base,writer}=workerData;
const target=new URL(base);
assert.equal(target.hostname,'127.0.0.1');assert.equal(target.protocol,'http:');assert.ok(target.port);
let pending=false;
parentPort.on('message',async request=>{
  assert.ok(!pending,'one independent writer request at a time');pending=true;
  try{
    assert.match(request.phase,/^variance-(warmup|save|replay|fence)$/);
    assert.ok(Number.isSafeInteger(request.round)&&request.round>=0&&request.round<300);
    const {start,sentAt,end}=await timedSave(base,writer,request.phase,request.round);
    // Original client monotonic latency; epoch-mapped interval for the separate non-timed observer only.
    parentPort.postMessage({phase:request.phase,round:request.round,ms:end-start,
      start:performance.timeOrigin+start,sentAt:performance.timeOrigin+sentAt,end:performance.timeOrigin+end});
  }catch(error){parentPort.postMessage({failed:true,phase:request.phase,round:request.round,message:String(error?.message??'Independent save failed')});}
  finally{pending=false;}
});
parentPort.postMessage({ready:true});
