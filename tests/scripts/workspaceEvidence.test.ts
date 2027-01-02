import { describe, expect, it } from 'vitest';
import { validateMatrix, verifySource, releaseProfile, requireArtifact } from '../../scripts/workspace-evidence.mjs';
const sha = '0d5bb941425f541bd928fea48817c962835c019b';
const tree = 'c99836078685aabdb77aa9d09921330bd4aabbb2';
const pins = releaseProfile('10.10.0');
const identity = {version:'10.10.0', commit:sha, tree, baseline:pins.baseline, baselineTree:pins.tree};
const timings = {ms:100, longTasks:0, longTaskMs:0, maxLongTaskMs:0, transferBytes:0, decodedBytes:1, resources:1};
function sampleData() {
  const results:any[]=[];
  for (const profile of ['desktop','mobile-slow4g']) for (let sample=-1;sample<40;sample++) {
    if(sample===-1 && profile!=='desktop') continue;
    for(const variant of sample>0 && sample%2?['candidate','baseline']:['baseline','candidate']) {
      for(const view of ['login-dashboard','/news','news-filter','/tasks','/roster','/reports']) {
        for(const visit of view==='login-dashboard'?['cold']:view==='news-filter'?['interaction']:['first','repeat'])
          results.push({profile,variant,sample,view,visit,...timings,...(view==='/reports'?{headingTiming:{...timings}}:{})});
      }
    }
  }
  const meta={candidate:sha,baseline:pins.baseline,node:'v26.13.1',chromium:'158.0.0.1',pairsPerProfile:40,
    profiles:[{name:'desktop',width:1440,height:900,throttled:false},{name:'mobile-slow4g',width:390,height:844,throttled:true}]};
  return {raw:{...meta,results:results.slice(20)},warm:{...meta,phase:'first-process warmup',results:results.slice(0,20)}};
}
describe('exact workspace release evidence',()=>{
  it('retains the published baseline for the correction and rejects a moved 10.11.0 tag',()=>{
    const current='44da9ee71c4e29609794801841894a17b1893588';
    const currentTree='134071b9b02c04d0e22e4f72a5619856cd19fb51';
    const predecessor=releaseProfile('10.11.0');
    expect(releaseProfile('10.11.1')).toEqual(predecessor);
    expect(predecessor.version).toBe('10.10.1');
    const source={version:'10.11.0',commit:current,tree:currentTree,baseline:predecessor.baseline,baselineTree:predecessor.tree};
    expect(verifySource(source,current,'10.11.0',currentTree)).toBeTruthy();
    expect(()=>verifySource({...source,commit:sha},sha,'10.11.0',currentTree)).toThrow();
    expect(()=>verifySource({...source,tree},current,'10.11.0',tree)).toThrow();
    expect(()=>verifySource({...source,version:'10.11.1',baseline:current},current,'10.11.1',currentTree)).toThrow();
  });
  it('compares the unpublished 10.10 line correction to the same published predecessor',()=>{
    expect(releaseProfile('10.10.1')).toEqual(pins);
    expect(()=>verifySource({...identity,version:'10.10.1',baseline:sha},sha,'10.10.1',tree)).toThrow();
  });
  it('accepts the complete matrix and binds the release tag',()=>{
    expect(verifySource(identity,sha,'10.10.0',tree)).toBeTruthy();
    const {raw,warm}=sampleData();
    expect(validateMatrix(raw,warm,identity)).toHaveLength(20);
  });
  it('fails closed on unsupported releases, wrong pins and absent archive identity',()=>{
    expect(()=>releaseProfile('10.12.0')).toThrow();
    for (const [key,value] of Object.entries(identity)) {
      expect(()=>verifySource({...identity,[key]:value==='10.10.0'?'10.11.0':'a'.repeat(40)},sha,'10.10.0',tree)).toThrow();
    }
    for(const x of [undefined,'','wrong'])expect(()=>requireArtifact('success','21',x)).toThrow();
    expect(()=>requireArtifact('skipped','21','d'.repeat(64))).toThrow();
    expect(()=>requireArtifact('success','','d'.repeat(64))).toThrow();
    expect(requireArtifact('success','21','d'.repeat(64))).toBeTruthy();
  });
  it.each(['missing','empty','duplicate','no warmup','wrong baseline','wrong candidate','wrong order','bad profile','invalid value','heading missing','jitter','regression','long tasks'])('rejects %s',fault=>{
    const {raw,warm}=sampleData();
    const r=raw.results;
    if(fault==='missing') r.pop();
    if(fault==='empty') r.length=0;
    if(fault==='duplicate') r[1]=r[0];
    if(fault==='no warmup') warm.results.pop();
    if(fault==='wrong baseline') raw.baseline='a'.repeat(40);
    if(fault==='wrong candidate') warm.candidate='b'.repeat(40);
    if(fault==='wrong order') [r[0],r[10]]=[r[10],r[0]];
    if(fault==='bad profile') raw.profiles[1].width=320;
    if(fault==='invalid value') r[2].ms=NaN;
    if(fault==='heading missing') delete r[9].headingTiming;
    for(const point of r.filter(p=>p.view==='/roster' && p.visit==='first')) {
      if(fault==='jitter'&&point.variant==='baseline'&&point.sample%2)point.ms=111;
      if(fault==='regression'&&point.variant==='candidate')point.ms=111;
      if(fault==='long tasks'&&point.variant==='candidate')point.longTaskMs=51;
    }
    expect(()=>validateMatrix(raw,warm,identity)).toThrow();
  });
});
