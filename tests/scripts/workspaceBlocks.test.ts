import { expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { combineBlocks, verifyAllocation } from '../../scripts/workspace-blocks.mjs';
import { describeTimings, releaseProfile, verifyDirectory } from '../../scripts/workspace-evidence.mjs';

const baseline='a'.repeat(40), candidate='b'.repeat(40);
const identity={baseline,commit:candidate};
const profiles=[{name:'desktop',width:1440,height:900,throttled:false},{name:'mobile-slow4g',width:390,height:844,throttled:true}];
function blocks() {
  return Array.from({length:8},(_,i)=>{
    const results:any[]=[];
    for(const {name:profile} of profiles)for(let sample=-1;sample<30;sample++){
      if(sample===-1&&profile!=='desktop')continue;
      for(const variant of sample>=0&&sample%2?['candidate','baseline']:['baseline','candidate']){
        for(const view of ['login-dashboard','/news','news-filter','/tasks','/roster','/reports']){
          for(const visit of view==='login-dashboard'?['cold']:view==='news-filter'?['interaction']:['first','repeat']){
            const timing={ms:100+i,longTaskMs:10,maxLongTaskMs:10,longTasks:1,resources:1,decodedBytes:500,transferBytes:50};
            results.push({profile,sample,variant,view,visit,...timing,...(view==='/reports'?{headingTiming:timing}:{}),
              ...(view==='news-filter'?{driverMs:120}:{})});
          }
        }
      }
    }
    const meta={baseline,candidate,profiles,chromium:'158.0',node:'v26.13.1',pairsPerProfile:30,block:i+1};
    return {raw:{...meta,results:results.slice(20)},warm:{...meta,phase:'first-process warmup',results:results.slice(0,20)}};
  });
}
it('requires the complete balanced allocation of 240 pairs per profile and every warm-up',()=>{
  const result=combineBlocks(blocks(),identity);
  expect(result.results).toHaveLength(9600);
  expect(result.findings).toHaveLength(20);
  expect(result.findings[0].before.ms.p95).toBe(107);
  expect(result.results.at(-1).sample).toBe(239);
});
it.each(['missing','duplicate','wrong source','wrong browser','partial','order','warmup','driver','unstable','latency','long tasks'])('fails closed on %s',fault=>{
  const group=blocks();
  const last=group[7];
  if(fault==='missing')group.pop();
  if(fault==='duplicate')group[7]=group[0];
  if(fault==='wrong source')last.raw.baseline=candidate;
  if(fault==='wrong browser')last.raw.chromium=last.warm.chromium='160.0';
  if(fault==='partial')last.raw.results.pop();
  if(fault==='order')last.raw.results.reverse();
  if(fault==='warmup')last.warm.results.pop();
  if(fault==='driver')delete last.raw.results[3].driverMs;
  for(const r of last.raw.results){
    if(fault==='unstable'&&r.variant==='baseline'&&r.sample%2)r.ms=130;
    if(fault==='latency'&&r.variant==='candidate')r.ms=130;
    if(fault==='long tasks'&&r.variant==='candidate')r.longTaskMs=100;
  }
  expect(()=>combineBlocks(group,identity)).toThrow();
});
it('recomputes both stages from complete same-run artifacts and rejects tampering',()=>{
  const root=mkdtempSync(join(tmpdir(),'madar-evidence-'));
  const version='10.10.0',pin=releaseProfile(version);
  const source={version,baseline:pin.baseline,baselineTree:pin.tree,tree:'c'.repeat(40),controller:candidate,commit:candidate};
  const env={GITHUB_SHA:candidate,CANDIDATE_SHA:candidate,EXPECTED_TREE:'',EXPECTED_VERSION:'',RELEASE_MODE:'false',QUALIFY:'true',GITHUB_RUN_ID:'321',GITHUB_RUN_ATTEMPT:'1'};
  try {
    for(const [k,v] of Object.entries(env))vi.stubEnv(k,v);
    for(const {raw,warm} of blocks()) for(const phase of ['qualification','comparison']){
      const dir=join(root,'block-'+raw.block,phase);
      mkdirSync(dir,{recursive:true});
      const save=(name:string,value:unknown)=>writeFileSync(join(dir,name+'.json'),JSON.stringify(value));
      save('identity',source);
      const meta={baseline:pin.baseline,candidate:phase==='comparison'?candidate:pin.baseline};
      save('workspace-ab-raw',{...raw,...meta});
      save('workspace-ab-warmup',{...warm,...meta});
      save('workspace-ab-summary',{findings:describeTimings(raw.results)});
      const sameRunner=Object.fromEntries(['entry','shell','dashboard','offlineAir','precache'].map(k=>[k,{baseline:100,candidate:95,maximum:100}]));
      save('baseline-rebuilt',{sameRunner});
      save('host',{arch:'arm64',platform:'linux',node:raw.node,slot:raw.block,run:'321-1',fixture:{a:1},allowed:['0','1','2','3'],cpu:'0,0,0\n1,1,0\n2,2,0\n3,3,0',serverCpu:'0',reservedCpus:['0'],browserCpus:'1,2,3',fingerprint:'a'.repeat(64)});
      save('affinity',{server:'0',browser:'1,2,3'});
      writeFileSync(join(dir,'filter-control.log'),'painted result PASS');
      writeFileSync(join(dir,'login-control.log'),'Delayed workspace included and rejected login stopped after one submission');
      writeFileSync(join(dir,'report-readiness-control.log'),'operational failure PASS');
      writeFileSync(join(dir,'report-readiness-servers.log'),['baseline','candidate'].flatMap(arm=>['report error rejected','delayed data ready','filter painted'].map(x=>arm+' '+x)).join('\n'));
      verifyDirectory(dir,source,phase==='qualification',raw.block);
    }
    verifyAllocation(root,'qualification');
    verifyAllocation(root,'comparison');
    const loginLog=join(root,'block-6','qualification','login-control.log');
    const control=readFileSync(loginLog);
    writeFileSync(loginLog,'missing delayed-login control');
    expect(()=>verifyAllocation(root,'qualification')).toThrow();
    writeFileSync(loginLog,control);
    writeFileSync(join(root,'block-6','comparison','filter-control.log'),'tampered painted result PASS');
    expect(()=>verifyAllocation(root,'comparison')).toThrow();
  } finally {
    vi.unstubAllEnvs();
    rmSync(root,{recursive:true,force:true});
  }
});
