import { AsyncLocalStorage } from 'node:async_hooks';
import express from 'express';
import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { assignedTaskSearchCandidateDDL, searchAssignedTasksCandidate } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { PostgresReadPool, type AsyncReadSession } from '../../src/server/postgres/readPool';
import { assertOwnedCluster, fixtureOptIn } from './g03DomainGuard';

const keys = ['MADAR_G03_DOMAIN_URL', 'MADAR_G03_OWNER_NONCE', 'MADAR_G03_CLUSTER_DIR', 'MADAR_G03_DISK_ROOT'];
const header = { 'X-NRCS-Client': 'web' };
const route = '/api/v1/data/task-launcher-search';
const seeded = 32_000;
const queries = ['متابعة الخبر', 'علامة نادرة', 'عنوان غير موجود'];
const percentile = (numbers: number[], p: number) => Math.round([...numbers].sort((a,b) => a-b)[Math.ceil(p*numbers.length)-1]);
const timings = (numbers: number[]) => ({ n:numbers.length,p50:percentile(numbers,.5),p95:percentile(numbers,.95),p99:percentile(numbers,.99) });

it.skipIf(keys.every(key=>process.env[key]===undefined))('owned PG19 compares mixed Arabic search and writer workload without mounting the candidate', async()=>{
  const selected=fixtureOptIn(process.env)!;
  await assertOwnedCluster(selected.url,selected.nonce);
  vi.stubEnv('POSTGRES_TEST_URL',selected.url);
  const fixture=await createTestServer({DATABASE_ENGINE:'postgresql'});
  const { app,db }=fixture;
  const pg=new Client({connectionString:selected.url});
  const pool=new PostgresReadPool(selected.url,db.postgresSchema!,4);
  const httpSample = new AsyncLocalStorage<{ rows:number }>();
  const original=db.listCollection;
  try {
    await pg.connect();
    await pg.query('SET search_path TO "'+db.postgresSchema+'"');
    const users=['reporter@akhbar.tv','journalist@akhbar.tv','producer@akhbar.tv'].map(email=>db.listCollection('users').find(row=>row.d.email===email)!);
    const configure = (multi: boolean) => {
      const settings=db.getRow('settings','singleton')!;
      const stations=[{id:'gaza',name:'غزة',linkedIds:[]},...(multi?[{id:'beirut',name:'بيروت',linkedIds:[]}]:[])];
      db.writeRow('settings',settings.id,{...settings.d,stations,moduleAccess:{}},settings.p,null);
      users.forEach((actor,i)=>{
        const row=db.getRow('users',actor.id)!;
        db.writeRow('users',actor.id,{...row.d,stationId:multi&&i===1?'beirut':'gaza',
          customPermissions:['work.assigned_only','tasks.view','!tasks.create_assign','!cards.manage']},row.p,null);
      });
    };
    configure(false);
    await pg.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
      SELECT 'tasks',id,jsonb_build_object('id',id,'stationId','gaza','assigneeId',
        CASE WHEN i<=48 THEN $1::text WHEN i<=108 THEN $2::text WHEN i<=180 THEN $3::text ELSE 'bulk-fixture-owner' END,
        'title',CASE WHEN i IN (45,46,104,106,176,180) THEN 'عَلامَةٌ نَادِرَة' WHEN i%3=0 THEN 'مُتَابَعَةُ الخَبَر' ELSE 'تحضير مادة في المحطة' END,
        'description',repeat('بيانات اصطناعية للأداء ',1+i%4),'status','TODO'),
        i%11,500000+i,0,'fixture','fixture'
      FROM generate_series(1,${seeded}) i CROSS JOIN LATERAL (SELECT 'mixed-'||lpad(i::text,6,'0') AS id) named`, users.map(u=>u.id));
    await pg.query(assignedTaskSearchCandidateDDL(true));
    await pg.query('ANALYZE entities');
    console.log('G03 mixed benchmark: seeded/indexed',seeded);

    const histogram: number[]=[];
    // A Vitest spy would retain every full result in its mock history. Keep only counts.
    db.listCollection=(collection,opts)=>{
      const rows=original.call(db,collection,opts);
      const sample=httpSample.getStore();
      if(collection==='tasks'&&sample)sample.rows+=rows.length;
      return rows;
    };
    const observed=express();
    observed.use((req,res,next)=>{
      if(req.path!==route)return next();
      const sample={rows:0};
      res.once('finish',()=>histogram.push(sample.rows));
      httpSample.run(sample,next);
    });
    observed.use(app);
    const actors=[];
    for (const user of users) {
      const agent=await loginAgent(observed,user.d.email);
      const sid=(await pg.query('SELECT id FROM sessions WHERE user_id=$1',[user.id])).rows[0].id as string;
      actors.push({user,agent,sid});
    }
    const owner=await loginAgent(observed,'admin@akhbar.tv');
    const scope=(actor:typeof actors[number])=>({ userId:actor.user.id,dbId:db.dbId });
    const routeSearch=(actor:typeof actors[number],query:string)=>actor.agent.post(route).set(header).send({scope:scope(actor),query});
    const binding=(actor:typeof actors[number]) => {
      const generation=db.generation;
      return {userId:actor.user.id,databaseId:db.dbId,sessionId:actor.sid,isCurrentGeneration:()=>db.generation===generation};
    };
    const canonical=await Promise.all(actors.map(async actor=>{
      const series=[];
      for(const q of queries)series.push((await routeSearch(actor,q).expect(200)).body.hits);
      expect(series[0].length).toBeGreaterThan(0);
      expect(series[1]).toHaveLength(2);
      expect(series[2]).toEqual([]);
      return series;
    }));
    const known=new Map(actors.map((a,i)=>[a.user.id,canonical[i]]));
    console.log('G03 mixed benchmark: incumbent parity references collected');
    const recordRows: number[]=[];
    const recordBytes: number[]=[];
    let active=0,maxActive=0;
    const indexed=async(actor:typeof actors[number],q:string)=>{
      let rows=0,bytes=0;
      const count:Pick<PostgresReadPool,'read'>={read:(run,ms)=>pool.read(session=>run({
        checkpoint: session.checkpoint,
        async all<T>(sql:string,...args:unknown[]):Promise<T[]> {
          const result=await session.all<T>(sql,...args);
          if(sql.includes(' AS task')){rows+=result.length;bytes+=Buffer.byteLength(JSON.stringify(result));}
          return result;
        },
      }),ms)};
      active++;maxActive=Math.max(maxActive,active);
      try{return await searchAssignedTasksCandidate(count,binding(actor),q);}
      finally{active--;recordRows.push(rows);recordBytes.push(bytes);}
    };
    const writer=async(phase:string,n:number,stationId='gaza')=>{
      const id='mixed-writer-'+phase+'-'+n;
      const started=performance.now();
      const res=await owner.post('/api/v1/data/sync').set(header).send({ops:[{c:'tasks',id,op:'upsert',
        d:{id,stationId,title:'تكليف محفوظ أثناء قياس مستقل',status:'TODO',priority:'NORMAL'}}]}).expect(200);
      expect(res.body.results[0].ok).toBe(true);
      return performance.now()-started;
    };
    await writer('prime',0);
    const writerOnly:number[]=[];
    for(let i=0;i<9;i++)writerOnly.push(await writer('alone',i));
    async function batch(which:'incumbent'|'candidate'){
      const reads:number[]=[],writes:number[]=[];
      for(let n=0;n<9;n++) {
        const q=n%queries.length;
        await Promise.all([
          ...actors.map(async actor=>{
            const started=performance.now();
            const answer=which==='incumbent'
              ? {kind:'complete',hits:(await routeSearch(actor,queries[q]).expect(200)).body.hits}
              : await indexed(actor,queries[q]);
            reads.push(performance.now()-started);
            expect(answer).toEqual({kind:'complete',hits:known.get(actor.user.id)![q]});
          }),
          writer(which,n).then(ms=>{writes.push(ms);}),
        ]);
      }
      return { reads:timings(reads),writes:timings(writes) };
    }
    const incumbent=await batch('incumbent');
    console.log('G03 mixed benchmark: incumbent phase',JSON.stringify(incumbent));
    expect(histogram.filter(n=>n>=seeded)).toHaveLength(36); // 9 references + 27 measured incumbent HTTP.
    const candidate=await batch('candidate');
    console.log('G03 mixed benchmark: candidate phase',JSON.stringify(candidate));
    expect(maxActive).toBe(3);
    expect(recordRows).toHaveLength(27);
    expect(Math.max(...recordRows)).toBeLessThan(200); // 144 owned seed rows across both snapshots, plus a few demo records.
    expect(Math.max(...recordBytes)).toBeLessThan(192*1024);

    const revoked=actors[0];
    let snapshots=0;
    const revokeBetween:Pick<PostgresReadPool,'read'>={async read<T>(run:(s:AsyncReadSession)=>Promise<T>,ms?:number){
      const result=await pool.read(run,ms);
      if(++snapshots===1){
        const row=db.getRow('users',revoked.user.id)!;
        db.writeRow('users',row.id,{...row.d,isActive:false},row.p,null);
      }
      return result;
    }};
    expect(await searchAssignedTasksCandidate(revokeBetween,binding(revoked),queries[0])).toEqual({kind:'unavailable'});
    const afterRevocation=await routeSearch(revoked,queries[0]);
    expect([401,403]).toContain(afterRevocation.status);
    expect(afterRevocation.body).not.toHaveProperty('hits');
    expect(histogram.at(-1)).toBe(0);
    const old=db.getRow('users',revoked.user.id)!;
    db.writeRow('users',old.id,{...old.d,isActive:true},old.p,null);

    console.log('G03 mixed benchmark: revocation boundary verified');
    configure(true);
    const remote=actors[1];
    await pg.query(`UPDATE entities SET data=jsonb_set(data::jsonb,'{stationId}','"beirut"') WHERE collection='tasks' AND
      (data::jsonb->>'assigneeId'=$1 OR (id LIKE 'mixed-%' AND substring(id from 7) ~ '^[0-9]{6}$' AND position>=7 AND data::jsonb->>'assigneeId'='bulk-fixture-owner'))`, [remote.user.id]);
    await pg.query('ANALYZE entities');
    async function stationBatch(which:'incumbent'|'candidate') {
      const reads:number[]=[],writes:number[]=[];
      for(let n=0;n<6;n++){
        await Promise.all([...actors.slice(1).map(async actor=>{
          const q=n%3,started=performance.now();
          const answer=which==='incumbent'
            ? {kind:'complete',hits:(await routeSearch(actor,queries[q]).expect(200)).body.hits}
            : await indexed(actor,queries[q]);
          reads.push(performance.now()-started);
          expect(answer).toEqual({kind:'complete',hits:known.get(actor.user.id)![q]});
        }),writer('multistation-'+which,n,n%2?'beirut':'gaza').then(ms=>{writes.push(ms);})]);
      }
      return {reads:timings(reads),writes:timings(writes)};
    }
    const stationIncumbent=await stationBatch('incumbent');
    const stationCandidate=await stationBatch('candidate');
    expect(recordRows.slice(-12).every(n=>n>0&&n<200)).toBe(true);
    const independent=db.getRow('settings','singleton')!;
    db.writeRow('settings',independent.id,{...independent.d,stations:independent.d.stations.map(
      (site:{id:string})=>site.id==='gaza'?{...site,linkedIds:['beirut']}:site),
    },independent.p,null);
    expect(await indexed(remote,queries[0])).toEqual({kind:'unsupported'});
    expect(recordRows.at(-1)).toBe(0);
    const wrong=await remote.agent.post(route).set(header).send({scope:scope(actors[2]),query:queries[0]}).expect(409);
    expect(wrong.body).not.toHaveProperty('hits');
    expect(histogram.at(-1)).toBe(0);
    console.log('G03 synthetic mixed witness',JSON.stringify({
      seedTasks:seeded,incumbent,candidate,writerOnly:timings(writerOnly),
      incumbentRows:{min:Math.min(...histogram.filter(n=>n>=seeded)),max:Math.max(...histogram)},
      candidateRowsMax:Math.max(...recordRows),candidateBytesMax:Math.max(...recordBytes),
      multiStation:{incumbent:stationIncumbent,candidate:stationCandidate,cooperationUnsupported:true},
      supportedConcurrentRequests:maxActive,
    }));
  } finally {
    db.listCollection=original;
    await pool.close();fixture.close();
    if(db.postgresSchema) await pg.query('DROP SCHEMA IF EXISTS "'+db.postgresSchema+'" CASCADE');
    await pg.end();vi.unstubAllEnvs();
  }
},90_000);
