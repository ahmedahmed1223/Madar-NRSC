import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,writeFileSync,unlinkSync,rmdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('joins exact backend epoch and COMMIT time; pairs same-round control and refuses stale PID wait evidence',()=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'search-tail-diagnostic-test-'));
  const trace=path.join(dir,'trace.json'),wait=path.join(dir,'wait.json');
  const save={round:7,index:0,phase:'save-only',clientMs:10,businessMs:8,commitPgMs:.2,commitRpcMs:.3,executeMs:8,rpcMs:7,ingressEpochMs:100,finishEpochMs:110,
    spans:[{operation:'COMMIT',window:{backendPid:10,backendStartEpochMs:20,startedEpochMs:105,endedEpochMs:106}}]};
  const indexed={...save,index:1,phase:'indexed',clientMs:30,businessMs:27,commitPgMs:21,commitRpcMs:22,executeMs:27,rpcMs:26,ingressEpochMs:200,finishEpochMs:230,
    spans:[{operation:'COMMIT',window:{backendPid:10,backendStartEpochMs:20,startedEpochMs:203,endedEpochMs:224}}]};
  const obs=(t,start,event)=>({role:'business-writer',pid:10,backend_start_epoch_ms:start,observed_epoch_ms:t,state:'active',wait_event_type:'IO',wait_event:event});
  try {
    writeFileSync(trace,JSON.stringify({label:'production',schema:'synthetic',seed:'aligned',records:[save,indexed],gcEvents:[]}));
    writeFileSync(wait,JSON.stringify({sampleCount:2,samples:[{startedEpochMs:207,endedEpochMs:209,observations:[obs(208,20,'WalSync'),obs(208,19,'DataFileRead')]},{startedEpochMs:240,endedEpochMs:242,observations:[obs(241,20,'OtherWait')]}]}));
    const result=spawnSync(process.execPath,[fileURLToPath(new URL('./indexedTaskLauncherTailAttribution.mjs',import.meta.url)),trace,wait],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    const data=JSON.parse(result.stdout),tail=data.summary.indexed.actualClientTail[0];
    assert.deepEqual(tail.waitTypes,['IO:WalSync']);assert.equal(tail.activeSamples,1);
    assert.equal(tail.controlRound.round,7);assert.equal(tail.controlRound.deltaClientMs,20);
    assert.equal(data.summary['save-only'].actualClientTail[0].activeSamples,0);
  } finally {unlinkSync(trace);unlinkSync(wait);rmdirSync(dir);}
});
