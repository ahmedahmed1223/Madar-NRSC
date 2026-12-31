import assert from 'node:assert/strict';
const N=300;
export function percentile(values,p) {
  assert.ok(values.length && p>0 && p<=1 && values.every(x=>Number.isFinite(x)&&x>0));
  return [...values].sort((a,b)=>a-b)[Math.ceil(p*values.length)-1];
}
function values(arm) {
  assert.equal(arm.length,N);
  return arm.map(({round,ms},i)=>{assert.equal(round,i);assert.ok(Number.isFinite(ms)&&ms>0);return ms;});
}
function ratio(a,b){return percentile(b,.95)/percentile(a,.95)-1;}
function independentInterval(a,b,seed){
  let state=seed>>>0;
  const next=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/2**32;};
  const ratios=[];
  for(let draw=0;draw<4000;draw++){
    const left=[],right=[];
    while(left.length<N){
      const leftStart=Math.floor(next()*N),rightStart=Math.floor(next()*N);
      for(let j=0;j<18&&left.length<N;j++){left.push(a[(leftStart+j)%N]);right.push(b[(rightStart+j)%N]);}
    }
    ratios.push(ratio(left,right));
  }
  ratios.sort((x,y)=>x-y);
  return [ratios[Math.ceil(.025*ratios.length)-1],ratios[Math.ceil(.975*ratios.length)-1]];
}
export function qualifyNeutral(arms){
  assert.equal(arms.length,4);
  const [a1,b1,b2,a2]=arms.map(values);
  const pairs=[[a1,b1],[a2,b2]].map(([a,b],i)=>({ratio:ratio(a,b),interval:independentInterval(a,b,20261231+i)}));
  const pooled=ratio([...a1,...a2],[...b1,...b2]);
  const within=x=>Math.abs(x)<=.1+Number.EPSILON;
  return {pass:within(pooled)&&pairs.every(x=>within(x.ratio)&&x.interval.every(within)),pairs,pooled};
}
export function classifyDiagnosticStatement(role,sql){
  const q=(sql??'').trim();
  if(role==='writer'){
    if(/^COMMIT;?$/i.test(q))return 'commit';
    if(/^INSERT INTO entities \(collection, id, data, position, version, rev, deleted, created_at, updated_at, updated_by\)/i.test(q)||
       /^UPDATE entities SET data = /i.test(q)||
       /^WITH revision AS \(\s*UPDATE meta SET value = [\s\S]+?\)\s*INSERT INTO entities AS stored \(/i.test(q)) return 'entity-dml';
  }else if(role==='reader'){
    if(/^SELECT id,position,/i.test(q))return 'candidate-seek';
    if(/^SELECT e\.data::text,current_schema\(\) AS schema,/i.test(q))return 'authority';
  }
  return 'other';
}
export function qualifyOverlap(intervals,observations){
  assert.equal(intervals.length,N);
  let last=-Infinity;
  intervals.forEach(({round,start,end},i)=>{assert.equal(round,i);assert.ok(Number.isFinite(start)&&Number.isFinite(end)&&start>=last&&end>start);last=end;});
  let sequence=-1,previousEnd=-Infinity;
  const kinds=new Set(['entity-dml','commit','candidate-seek','authority','other']);
  for(const o of observations){
    assert.ok(Number.isSafeInteger(o.sequence)&&o.sequence===sequence+1&&Number.isFinite(o.start)&&Number.isFinite(o.end)&&o.end>=o.start&&o.start>=previousEnd&&Array.isArray(o.rows));
    sequence=o.sequence;previousEnd=o.end;
    const pids=new Set();
    for(const r of o.rows){
      assert.ok(Number.isSafeInteger(r.pid)&&r.pid>0&&!pids.has(r.pid)&&kinds.has(r.kind)&&Number.isFinite(r.sampledAt));pids.add(r.pid);
      assert.ok(r.xactStart===null||Number.isFinite(r.xactStart));assert.ok(r.queryStart===null||Number.isFinite(r.queryStart));
      assert.ok(r.waitType===null||typeof r.waitType==='string');assert.ok(r.waitEvent===null||typeof r.waitEvent==='string');
    }
  }
  const whollyInside=(o,i)=>o.start>=i.start&&o.end<=i.end;
  const valid=(r,o)=>r.xactStart!==null&&r.queryStart!==null&&r.xactStart<=r.queryStart&&r.queryStart<=r.sampledAt&&r.sampledAt>=o.start&&r.sampledAt<=o.end&&r.waitType!=='Client';
  const rows=intervals.map(i=>{
    let writer=false,both=false,commit=false,noWait=false;
    for(const o of observations){
      if(!whollyInside(o,i))continue;
      const active=o.rows.filter(r=>valid(r,o));
      const dml=active.filter(r=>r.kind==='entity-dml'&&r.xactStart>=i.start&&r.queryStart>=i.start);
      const readers=active.filter(r=>r.kind==='candidate-seek'||r.kind==='authority');
      writer ||= dml.length>0;
      commit ||= active.some(r=>r.kind==='commit'&&r.xactStart>=i.start&&r.queryStart>=i.start);
      both ||= dml.length>0&&readers.length>0;
      noWait ||= dml.some(r=>r.waitType===null)&&readers.some(r=>r.waitType===null);
    }
    return {round:i.round,writer,both,commit,noWait};
  });
  const writer=rows.filter(r=>r.writer).length;
  const overlap=rows.filter(r=>r.both).length;
  return {pass:overlap>=240,writer,overlap,commitObserved:rows.filter(r=>r.commit).length,coActiveNoWait:rows.filter(r=>r.noWait).length,required:240,rows,interpretation:'co-active SQL sampled within one observer request; neither exact temporal nor CPU simultaneity is established'};
}
