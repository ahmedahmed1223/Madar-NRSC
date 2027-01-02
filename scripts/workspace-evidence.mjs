import assert from 'node:assert/strict';
import { verifyCapacity, verifyCorePlan } from './workspace-cores.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const reference109 = { baseline:'b0031a70bf343bade20bdb3bc6a32d34ff0512c9', tree:'ee4de65d85fa8b991be55b5470d1a498c13f34f3', version:'10.9.0' };
const reference1010 = { baseline:'0d5bb941425f541bd928fea48817c962835c019b', tree:'c99836078685aabdb77aa9d09921330bd4aabbb2', version:'10.10.0' };
const reference10101 = { baseline:'d07137a7e01ef984df1a31286b43017390d7704c', tree:'8a7da86291042573c5a0c203a0a35b888d77ed55', version:'10.10.1' };
const deployed10110 = { commit:'44da9ee71c4e29609794801841894a17b1893588', tree:'134071b9b02c04d0e22e4f72a5619856cd19fb51', version:'10.11.0' };
const profiles=[{name:'desktop',width:1440,height:900,throttled:false},{name:'mobile-slow4g',width:390,height:844,throttled:true}];
const journeys = [['login-dashboard','cold'],['/news','first'],['/news','repeat'],['news-filter','interaction'],
  ['/tasks','first'],['/tasks','repeat'],['/roster','first'],['/roster','repeat'],['/reports','first'],['/reports','repeat']];

export function releaseProfile(version) {
  if (version === '10.10.0' || version === '10.10.1') return { ...reference109 };
  // Measure the entire 10.11 line against the same published predecessor.
  if (version === '10.11.0' || version === '10.11.1') return { ...reference10101 };
  throw new Error('Register and qualify a pinned baseline before promotion: ' + version);
}
export function verifySource(actual, commit, version, tree, release=true) {
  const pin = releaseProfile(version);
  for (const value of [commit, tree]) assert.match(value,/^[0-9a-f]{40}$/);
  assert.equal(actual.version,version);
  assert.equal(actual.commit,commit);
  assert.equal(actual.tree,tree);
  assert.equal(actual.baseline,pin.baseline);
  assert.equal(actual.baselineTree,pin.tree);
  if (release && version === deployed10110.version) {
    assert.equal(commit,deployed10110.commit);
    assert.equal(tree,deployed10110.tree);
  }
  if (release && version === reference10101.version) {
    assert.equal(commit,reference10101.baseline);
    assert.equal(tree,reference10101.tree);
  }
  if (release && version === reference1010.version) {
    assert.equal(commit,reference1010.baseline);
    assert.equal(tree,reference1010.tree);
  }
  return pin;
}
export function requireArtifact(outcome,id,digest) {
  assert.equal(outcome,'success');
  assert.match(id,/^[1-9]\d*$/);
  assert.match(digest,/^[a-f0-9]{64}$/);
  return true;
}
function readTiming(timing) {
  for (const name of ['ms','longTasks','longTaskMs','maxLongTaskMs','resources','transferBytes','decodedBytes']) {
    assert.ok(Number.isFinite(timing?.[name]) && timing[name]>=0,'Invalid timing '+name);
  }
  assert.ok(timing.ms>0);
}
function checkSamples(input,identity,warmup,pairs) {
  assert.equal(input.candidate,identity.commit);
  assert.equal(input.baseline,identity.baseline);
  assert.equal(input.node,'v26.13.1');
  assert.match(input.chromium,/^\d+\.\d+/);
  assert.equal(input.pairsPerProfile,pairs);
  assert.deepEqual(input.profiles,profiles);
  if (warmup) assert.equal(input.phase,'first-process warmup');
  else assert.equal(input.phase,undefined);
  assert.equal(input.results.length,warmup?20:pairs*40);
  let index=0;
  for (const {name} of warmup?profiles.slice(0,1):profiles) {
    for (let sample=warmup?-1:0; sample<(warmup?0:pairs); sample++) {
      const order=sample>0 && sample%2 ? ['candidate','baseline'] : ['baseline','candidate'];
      for (const variant of order) for (const [view,visit] of journeys) {
        const row=input.results[index++];
        assert.deepEqual([row.profile,row.sample,row.variant,row.view,row.visit],[name,sample,variant,view,visit]);
        readTiming(row);
        if(view==='/reports') readTiming(row.headingTiming);
      }
    }
  }
}
function quantiles(rows) {
  const result={};
  for(const name of ['ms','longTaskMs','longTasks','maxLongTaskMs','transferBytes','decodedBytes']) {
    const sorted=rows.map(row=>row[name]).sort((a,b)=>a-b);
    result[name]={p50:sorted[Math.ceil(sorted.length*.5)-1],p95:sorted[Math.ceil(sorted.length*.95)-1]};
  }
  return result;
}
// Recompute from each ordered raw record, independently of the producer's pass flags.
export function checkOrderedPairSet(raw,warm,identity,pairs) {
  checkSamples(raw,identity,false,pairs);
  checkSamples(warm,identity,true,pairs);
  assert.equal(raw.chromium,warm.chromium);
}
export function validateMatrix(raw,warm,identity) {
  checkOrderedPairSet(raw,warm,identity,40);
  return checkThresholds(raw.results);
}
export function checkThresholds(results) {
  const findings=describeTimings(results);
  for (const item of findings) {
    const scope=[item.profile,item.view,item.visit].join(' ');
    assert.ok(item.qualified,'Unstable baseline '+scope);
    assert.ok(item.latencyPass,'Latency '+scope);
    assert.ok(item.longTaskPass,'Long tasks '+scope);
  }
  return findings;
}
export function describeTimings(results) {
  const findings=[];
  for (const {name:profile} of profiles) for (const [view,visit] of journeys) {
    const points=results.filter(r=>r.profile===profile && r.view===view && r.visit===visit);
    const a=points.filter(r=>r.variant==='baseline'),b=points.filter(r=>r.variant==='candidate');
    const before=quantiles(a),after=quantiles(b);
    const halves=[0,1].map(i=>quantiles(a.filter(r=>r.sample%2===i)).ms.p95);
    const qualified=Math.max(...halves)<=1.10*Math.min(...halves);
    const latencyPass=after.ms.p95<=before.ms.p95*1.10;
    const longTaskPass=after.longTaskMs.p95<=before.longTaskMs.p95*1.10+50 && after.longTasks.p95<=before.longTasks.p95+1;
    const heading=view==='/reports'?{heading:{before:quantiles(a.map(r=>r.headingTiming)),after:quantiles(b.map(r=>r.headingTiming))}}:{};
    findings.push({profile,view,visit,before,after,...heading,halves,qualified,latencyPass,longTaskPass,passed:qualified&&latencyPass&&longTaskPass});
  }
  return findings;
}
export function verifyDirectory(dir,identity,neutral=false,block) {
  const hashes={};
  const read=name=>{
    const bytes=readFileSync(join(dir,name));
    assert.ok(bytes.length>0,name);
    hashes[name]=createHash('sha256').update(bytes).digest('hex');
    return bytes.toString('utf8');
  };
  const raw=JSON.parse(read('workspace-ab-raw.json'));
  const warm=JSON.parse(read('workspace-ab-warmup.json'));
  const source=neutral?{...identity,commit:identity.baseline}:identity;
  const findings=block ? describeTimings(raw.results) : validateMatrix(raw,warm,source);
  if(block) {
    checkOrderedPairSet(raw,warm,source,30);
    assert.equal(raw.block,block);
    assert.equal(warm.block,block);
    assert.match(read('filter-control.log'),/painted result PASS/);
    assert.equal(read('login-control.log').trim(),'Delayed workspace included and rejected login stopped after one submission');
  }
  const summary=JSON.parse(read('workspace-ab-summary.json'));
  assert.equal(summary.findings.length,20);
  for(const item of findings) {
    const actual=summary.findings.find(r=>r.profile===item.profile && r.view===item.view && r.visit===item.visit);
    assert.deepEqual(actual,item);
  }
  assert.match(read('report-readiness-control.log'),/operational failure PASS/);
  const controls=read('report-readiness-servers.log');
  if(block) for(const arm of ['baseline','candidate'])assert.ok(controls.includes(arm+' filter painted'));
  for(const arm of ['baseline','candidate']) for(const check of ['report error rejected','delayed data ready'])
    assert.ok(controls.includes(arm+' '+check));
  const closure=JSON.parse(read('baseline-rebuilt.json'));
  for(const key of ['entry','shell','dashboard','offlineAir','precache']) {
    const comparison=closure.sameRunner[key];
    assert.ok(comparison.baseline>0 && comparison.candidate>0 && comparison.candidate<=comparison.maximum);
  }
  const host=JSON.parse(read('host.json'));
  if(block)verifyCapacity(host);
  else verifyCorePlan(host);
  const affinity=JSON.parse(read('affinity.json'));
  assert.deepEqual(affinity,{server:host.serverCpu,browser:host.browserCpus});
  assert.equal(host.node,raw.node);
  assert.match(host.fingerprint,/^[a-f0-9]{64}$/);
  const evidence={identity,phase:neutral?'qualification':'comparison',measurements:raw.results.length,groups:summary.findings.length,block,hashes};
  writeFileSync(join(dir,'evidence.json'),JSON.stringify(evidence,null,2)+'\n');
  return evidence;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [mode,dir]=process.argv.slice(2);
  if(mode==='archive')requireArtifact(process.env.UPLOAD_STATUS,process.env.EVIDENCE_ID,process.env.EVIDENCE_DIGEST);
  else {
    assert.ok(['qualification','comparison'].includes(mode));
    const identity=JSON.parse(readFileSync(join(dir,'identity.json'),'utf8'));
    verifySource(identity,process.env.CANDIDATE_SHA,process.env.CANDIDATE_VERSION,process.env.CANDIDATE_TREE,process.env.RELEASE_MODE==='true');
    verifyDirectory(dir,identity,mode==='qualification',Number(process.env.WORKSPACE_BLOCK)||undefined);
  }
}
