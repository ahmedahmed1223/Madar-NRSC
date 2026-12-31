import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { NewsroomDatabase } from '../src/server/db';
import { reportPageReader } from '../src/server/managementScope';
import { setLogLevel } from '../src/server/logger';
setLogLevel('error');

const sizes = process.argv.slice(2).map(Number);
if (!sizes.length) sizes.push(10_000, 50_000, 100_000);
if (sizes.some(size => !Number.isSafeInteger(size) || size < 100 || size > 500_000)) throw new Error('Use a synthetic size of 100–500,000 tasks.');
const stamp = '2026-01-01T00:00:00.000Z';
const percentile = (samples: number[], p: number) => {
  const sorted = [...samples].sort((a,b) => a-b);
  return +sorted[Math.ceil(p * sorted.length)-1].toFixed(2);
};
const summary = (samples: number[]) => ({ p50: percentile(samples,.50), p95: percentile(samples,.95), p99: percentile(samples,.99) });
for (const size of sizes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'madar-scope-bench-'));
  const db = new NewsroomDatabase(dir);
  try {
    db.transaction(() => {
      for (let i=0; i<size; i+=100) {
        const params: string[] = [];
        const rows = Array.from({length: Math.min(100,size-i)}, (_,j) => {
          const index = i+j;
          const id = 'bench-' + String(index).padStart(6,'0');
          const data = { id, title: 'Synthetic task', stationId: index%100===0 ? 'selected' : 'elsewhere', assigneeId: 'employee', departmentId:'desk', status:'IN_PROGRESS', description:'Synthetic payload '.repeat(20) };
          params.push(id, JSON.stringify(data), stamp, stamp);
          return "('tasks',?,?,1,1,1,0,?,?)";
        });
        (db as any).db.prepare('INSERT INTO entities(collection,id,data,position,version,rev,deleted,created_at,updated_at) VALUES '+rows.join(',')).run(...params);
      }
    });
    const queryPlan = (db as any).db.prepare("EXPLAIN QUERY PLAN SELECT * FROM entities WHERE collection=? AND deleted=0 AND json_extract(data,'$.stationId')=? ORDER BY position,id").all('tasks','selected');
    const forcedQueryPlan = (db as any).db.prepare("EXPLAIN QUERY PLAN SELECT * FROM entities INDEXED BY idx_entities_station WHERE collection=? AND deleted=0 AND json_extract(data,'$.stationId')=? ORDER BY position,id").all('tasks','selected');
    const normalSql = (db as any).db.prepare("SELECT * FROM entities WHERE collection=? AND deleted=0 AND json_extract(data,'$.stationId')=? ORDER BY position,id");
    const indexedSql = (db as any).db.prepare("SELECT * FROM entities INDEXED BY idx_entities_station WHERE collection=? AND deleted=0 AND json_extract(data,'$.stationId')=? ORDER BY position,id");
    assert.deepEqual(normalSql.all('tasks','selected'), indexedSql.all('tasks','selected'));
    const normalTimes: number[] = [], indexedTimes: number[] = [];
    for(let i=-3;i<20;i++){
      const candidates = i%2 ? [[normalSql,normalTimes],[indexedSql,indexedTimes]] : [[indexedSql,indexedTimes],[normalSql,normalTimes]];
      for(const [stmt,times] of candidates){
        const start = performance.now(); stmt.all('tasks','selected'); const elapsed=performance.now()-start;
        if(i>=0) times.push(elapsed);
      }
    }
    console.log(JSON.stringify({size,queryPlan,forcedQueryPlan,normalRawMs:summary(normalTimes),indexedRawMs:summary(indexedTimes)}));
    const oldRead = () => db.listCollection('tasks').filter(row=>row.d.stationId==='selected');
    const newRead = () => db.listCollection('tasks',{stationId:'selected'}).filter(row=>row.d.stationId==='selected');
    assert.deepEqual(newRead(),oldRead());
    const page = (scoped: boolean, limit: number) => {
      const reader = reportPageReader(db,limit);
      const results=[...reader.read('tasks', scoped ? {candidateStations:['selected']} : undefined)].filter(row=>row.d.stationId==='selected');
      return {ids:results.map(row=>row.id),partial:reader.partial};
    };
    assert.deepEqual(page(true,size+1),page(false,size+1));
    const oldCap=page(false,12_000), newCap=page(true,12_000);
    const runs = { old: {read:[] as number[],write:[] as number[]}, current: {read:[] as number[],write:[] as number[]} };
    // Alternate run order to reduce drift. Both paths include the same synchronous
    // synthetic task save, measured separately from read, not claimed concurrent.
    const sample=(name:keyof typeof runs, n:number) => {
      const read=name==='old'?oldRead:newRead;
      const start=performance.now();
      read();
      const end=performance.now();
      const id='bench-000001';
      const existing=db.getRow('tasks',id)!;
      db.writeRow('tasks',id,{...existing.d, description:'Synthetic '+n},existing.p,null);
      const done=performance.now();
      if(n>=0){runs[name].read.push(end-start);runs[name].write.push(done-end);}
    };
    for(let i=-3;i<20;i++){
      if(i%2){sample('old',i);sample('current',i);} else {sample('current',i);sample('old',i);}
    }
    console.log(JSON.stringify({size,selected:newRead().length,legacyReadMs:summary(runs.old.read),scopedReadMs:summary(runs.current.read),legacyInterleavedSaveMs:summary(runs.old.write),scopedInterleavedSaveMs:summary(runs.current.write),legacyPage:{count:oldCap.ids.length,partial:oldCap.partial},scopedPage:{count:newCap.ids.length,partial:newCap.partial}},null,2));
  } finally { db.close(); fs.rmSync(dir,{recursive:true,force:true}); }
}
