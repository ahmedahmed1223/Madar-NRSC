import assert from 'node:assert/strict';
const N=300, DRAWS=4000, BLOCK=18;
const SEEDS=['legacy','aligned'], MIRRORS=['forward','reverse'];
export function calendar(mirror){
  assert.ok(MIRRORS.includes(mirror));
  return mirror==='forward'?['A1','B1','B2','A2','A3','B3']:['B1','A1','A2','B2','B3','A3'];
}
export function percentile(values,p){
  assert.ok(values.length&&p>0&&p<=1&&values.every(x=>Number.isFinite(x)&&x>0));
  return [...values].sort((a,b)=>a-b)[Math.ceil(p*values.length)-1];
}
function ratio(a,b){return percentile(b,.95)/percentile(a,.95)-1;}
const within=x=>Number.isFinite(x)&&Math.abs(x)<=.1+Number.EPSILON;
function random(seed){let state=seed>>>0;return ()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/2**32;};}
function sample(arms,next,hierarchical){
  const values=[];
  for(let j=0;j<arms.length;j++){
    const arm=arms[hierarchical?Math.floor(next()*arms.length):j];
    for(let taken=0;taken<N;){const offset=Math.floor(next()*N);for(let k=0;k<BLOCK&&taken<N;k++,taken++)values.push(arm[(offset+k)%N]);}
  }
  return values;
}
function interval(left,right,seed,hierarchical){
  // Independent label streams; no shared positions or assumed covariance
  // between independently created schemas.
  const a=random(seed^0x9e3779b9),b=random(seed^0x85ebca6b);
  const draws=[];
  for(let i=0;i<DRAWS;i++)draws.push(ratio(sample(left,a,hierarchical),sample(right,b,hierarchical)));
  draws.sort((x,y)=>x-y);
  return [draws[Math.ceil(.025*DRAWS)-1],draws[Math.ceil(.975*DRAWS)-1]];
}
export function qualifyRunner(seed,mirror,arms){
  assert.ok(SEEDS.includes(seed));const order=calendar(mirror);
  assert.equal(arms.length,order.length);
  const keyed=new Map();
  arms.forEach((arm,i)=>{
    assert.equal(arm.label,order[i]);assert.equal(arm.completed,true);assert.equal(arm.data.length,N);
    keyed.set(arm.label,arm.data.map(({round,ms},j)=>{assert.equal(round,j);assert.ok(Number.isFinite(ms)&&ms>0);return ms;}));
  });
  const randomSeed=20261231+100*SEEDS.indexOf(seed)+10*MIRRORS.indexOf(mirror);
  const pairs=[1,2,3].map((n)=>{
    const a=keyed.get('A'+n),b=keyed.get('B'+n);
    return {pair:n,ratio:ratio(a,b),aP95:percentile(a,.95),bP95:percentile(b,.95),interval:interval([a],[b],randomSeed+n,false)};
  });
  const a=[1,2,3].map(n=>keyed.get('A'+n)),b=[1,2,3].map(n=>keyed.get('B'+n));
  const pooled={ratio:ratio(a.flat(),b.flat()),aP95:percentile(a.flat(),.95),bP95:percentile(b.flat(),.95),interval:interval(a,b,randomSeed+4,true)};
  return {seed,mirror,samplesPerLabel:3*N,pairs,pooled,pass:pairs.every(p=>within(p.ratio))&&within(pooled.ratio)&&pooled.interval.every(within)};
}
// For previously validated/recomputed runner results only. Never average
// across independent VM jobs or use this as release or production approval.
export function qualifyExperiment(results){
  const expected=new Set(SEEDS.flatMap(seed=>MIRRORS.map(mirror=>`${seed}/${mirror}`)));
  const observed=new Set();let pass=results.length===expected.size;
  for(const r of results){const key=`${r.seed}/${r.mirror}`;if(!expected.has(key)||observed.has(key)||r.pass!==true)pass=false;observed.add(key);}
  return {pass:pass&&[...expected].every(x=>observed.has(x)),expected:expected.size,observed:observed.size};
}
