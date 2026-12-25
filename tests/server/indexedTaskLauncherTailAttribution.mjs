// Isolated trace analysis: exact per-sample joins, not percentile arithmetic.
import { readFileSync } from 'node:fs';
const [tracePath,waitPath]=process.argv.slice(2);
if(!tracePath||!waitPath)throw Error('Expected business trace and independent wait trace');
const trace=JSON.parse(readFileSync(tracePath,'utf8'));
const waits=JSON.parse(readFileSync(waitPath,'utf8'));
const p=(xs,q)=>{const sorted=xs.filter(Number.isFinite).sort((a,b)=>a-b);return sorted.length?sorted[Math.ceil(q*sorted.length)-1]:null;};
const dist=xs=>({n:xs.filter(Number.isFinite).length,p50:p(xs,.5),p95:p(xs,.95),p99:p(xs,.99),max:p(xs,1)});
const byBackend=new Map();
let maxDrift=0;
for(const sample of waits.samples)for(const o of sample.observations){
  if(o.role!=='business-writer'||!Number.isFinite(o.backend_start_epoch_ms))continue;
  maxDrift=Math.max(maxDrift,0,sample.startedEpochMs-o.observed_epoch_ms,o.observed_epoch_ms-sample.endedEpochMs);
  const key=`${o.pid}:${o.backend_start_epoch_ms}`;
  const rows=byBackend.get(key)??[]; rows.push(o);byBackend.set(key,rows);
}
for(const rows of byBackend.values())rows.sort((a,b)=>a.observed_epoch_ms-b.observed_epoch_ms);
const phases=['save-only','indexed','incumbent','separate-control','separate-mixed'];
const paired=new Map(trace.records.map(r=>[`${r.phase}:${r.round}`,r]));
const summarizeRecord=r=>{
  const commits=r.spans.filter(s=>s.operation==='COMMIT');
  if(commits.length!==1||!commits[0].window)throw Error('Missing exact COMMIT interval');
  const w=commits[0].window;
  const key=`${w.backendPid}:${w.backendStartEpochMs}`;
  const observed=(byBackend.get(key)??[]).filter(o=>o.observed_epoch_ms>=w.startedEpochMs&&o.observed_epoch_ms<=w.endedEpochMs&&o.state==='active');
  const waitTypes=[...new Set(observed.filter(o=>o.wait_event_type&&o.wait_event).map(o=>`${o.wait_event_type}:${o.wait_event}`))];
  const control=r.phase==='indexed'||r.phase==='incumbent'?paired.get(`save-only:${r.round}`):r.phase==='separate-mixed'?paired.get(`separate-control:${r.round}`):undefined;
  const overlaps=(trace.gcEvents??[]).filter(g=>g.startedEpochMs<=r.finishEpochMs&&g.startedEpochMs+g.durationMs>=r.ingressEpochMs);
  return {round:r.round,index:r.index,phase:r.phase,clientMs:r.clientMs,dispatchToIngressMs:r.dispatchToIngressMs,admissionMs:r.admissionMs,businessMs:r.businessMs,responseMs:r.responseMs,serverMs:r.serverMs,clientEndMinusFinishMs:r.clientEndMinusFinishMs,
    queueMs:r.queueMs,dispatchMs:r.dispatchMs,replyMs:r.replyMs,executeMs:r.executeMs,rpcMs:r.rpcMs,pgMs:r.pgMs,commitPgMs:r.commitPgMs,commitRpcMs:r.commitRpcMs,
    workerThreadCpuMs:Number.isFinite(r.cpuUserMs)&&Number.isFinite(r.cpuSystemMs)?r.cpuUserMs+r.cpuSystemMs:null,
    nonRpcExecutionMs:r.executeMs-r.rpcMs,overlappingRead:r.overlappingRead,httpReaders:r.httpReaders,
    commitIdentity:w,activeSamples:observed.length,waitTypes,walSync:waitTypes.includes('IO:WalSync'),
    gcOverlaps:overlaps.length,gcOverlapMs:overlaps.reduce((n,g)=>n+g.durationMs,0),
    controlRound:control?{round:control.round,clientMs:control.clientMs,businessMs:control.businessMs,commitPgMs:control.commitPgMs,deltaClientMs:r.clientMs-control.clientMs,deltaBusinessMs:r.businessMs-control.businessMs,deltaCommitPgMs:r.commitPgMs-control.commitPgMs}:null};
};
const rows=trace.records.filter(r=>phases.includes(r.phase)).map(summarizeRecord);
const metrics=['clientMs','dispatchToIngressMs','admissionMs','businessMs','responseMs','serverMs','clientEndMinusFinishMs','queueMs','dispatchMs','replyMs','executeMs','rpcMs','pgMs','commitPgMs','commitRpcMs','workerThreadCpuMs','nonRpcExecutionMs'];
const summary=Object.fromEntries(phases.map(phase=>{
  const records=rows.filter(r=>r.phase===phase);
  const tails=records.slice().sort((a,b)=>b.clientMs-a.clientMs).slice(0,16);
  const long=records.filter(r=>r.commitPgMs>=20);
  return [phase,{n:records.length,overlap:records.filter(r=>r.overlappingRead).length,distributions:Object.fromEntries(metrics.map(k=>[k,dist(records.map(r=>r[k]))])),pairedClientDelta:dist(records.filter(r=>r.controlRound).map(r=>r.controlRound.deltaClientMs)),
    longCommit:long.length,longCommitWithObservedWalSync:long.filter(r=>r.walSync).length,longCommitWithoutSample:long.filter(r=>r.activeSamples===0).length,actualClientTail:tails}];
}));
const samples=waits.samples;
console.log(JSON.stringify({mode:trace.label,schema:trace.schema,seed:trace.seed,observations:waits.sampleCount,observerCpuUsage:waits.observerCpuUsage,observerRss:waits.observerRss,maxClockDriftMs:maxDrift,
  observerRttMs:dist(samples.map(s=>s.endedEpochMs-s.startedEpochMs)),observerGapMs:dist(samples.slice(1).map((s,i)=>s.startedEpochMs-samples[i].startedEpochMs)),readStageSummary:trace.readStageSummary,servingProof:trace.servingProof,summary,
  note:'Individual client samples join only exact backend PID+backend-start epoch and in-window active observation. Unobserved waits are inconclusive. GC correlation and cumulative WAL/IO do not establish causation. All underlying trace samples preserved; no sums of phase P95s.'},null,2));
