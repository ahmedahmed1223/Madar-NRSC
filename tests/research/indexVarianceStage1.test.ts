import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { Client } from 'pg';
import { it,expect } from 'vitest';
import { createTestServer,DEMO_PASSWORD,listen } from '../helpers';
import { hashPassword } from '../../src/server/auth';
import { assignedTaskSearchCandidateDDL,assignedTaskSearchIndexName,assignedTaskSearchPageSQL,taskLauncherIdentityStatements,readAssignedTaskSnapshot,readFreshAssignedTaskAuthority } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { compilePostgresStatement } from '../../src/server/postgres/statements';
import { PostgresReadPool } from '../../src/server/postgres/readPool';
import { classifyTaskLauncherSearch } from '../../src/server/taskLauncherReadFence';
import { qualifyNeutral,qualifyOverlap } from './indexVarianceQualification.mjs';
const enabled=process.env.MADAR_VARIANCE_STAGE1==='1';
const headers={'X-NRCS-Client':'web','Content-Type':'application/json'};
const tasks=100_000, rounds=300, warmups=18;
const seed=process.env.MADAR_VARIANCE_SEED;
const url=process.env.POSTGRES_TEST_URL!;
const query='علامة نادرة';
async function guard(){
  assert.ok(seed==='legacy'||seed==='aligned');
  const target=new URL(url);
  assert.equal(target.protocol,'postgresql:');assert.equal(target.hostname,'127.0.0.1');
  assert.equal(target.pathname,'/madar_search');assert.equal(target.username,'madar_search');
  assert.ok(!target.search&&target.port);
  assert.match(process.env.MADAR_VARIANCE_OWNER_NONCE??'',/^[a-f0-9]{32}$/);
  for(const key of ['MADAR_SEARCH_BUSINESS_PHASE','MADAR_SEARCH_REHEARSAL','EXPERIMENTAL_ASSIGNED_TASK_SEARCH','MADAR_TASK_SEARCH_PERCENT']) assert.ok(!process.env[key],`${key} must be absent`);
  const client=new Client({connectionString:url});await client.connect();
  try{
    const {rows:[r]}=await client.query(`SELECT current_database() AS db,current_setting('server_version_num') AS version,current_setting('fsync') AS fsync,current_setting('synchronous_commit') AS synchronous_commit,current_setting('full_page_writes') AS full_page_writes,(SELECT nonce FROM public.madar_variance_owner) AS nonce`);
    assert.equal(r.db,'madar_search');assert.equal(Math.floor(Number(r.version)/10000),19);assert.equal(r.nonce,process.env.MADAR_VARIANCE_OWNER_NONCE);
    for(const name of ['fsync','synchronous_commit','full_page_writes'])assert.equal(r[name],'on');
  }finally{await client.end();}
}
async function fixture(){
  const f=await createTestServer({DATABASE_ENGINE:'postgresql',EXPERIMENTAL_ASSIGNED_TASK_SEARCH:'false',MADAR_TASK_SEARCH_PERCENT:'0'});
  const {db}=f;const schema=db.postgresSchema!;
  assert.match(schema,/^madar_test_[a-f0-9]{12}$/);
  const sql=new Client({connectionString:url});await sql.connect();
  let server:Awaited<ReturnType<typeof listen>>|undefined;
  let saveWorker:Worker|undefined;
  const close=async()=>{await saveWorker?.terminate();await server?.close();f.close();try{await sql.query(`DROP SCHEMA "${schema}" CASCADE`);}finally{await sql.end();}};
  try{
    await sql.query(`SET search_path TO "${schema}"`);
    const stations=['gaza','beirut','istanbul','cairo'];
    const settings=db.getRow('settings','singleton')!;
    db.writeRow('settings',settings.id,{...settings.d,stations:stations.map(id=>({id,name:id,linkedIds:[]})),moduleAccess:{}},settings.p,null);
    const reporter=db.listCollection('users').find(r=>r.d.email==='reporter@akhbar.tv')!.d;
    const password=await hashPassword(DEMO_PASSWORD);
    const people=Array.from({length:50},(_,i)=>({id:'search-rehearsal-'+i,email:`search-rehearsal-${i}@example.test`,stationId:stations[i%4]}));
    db.transaction(()=>{for(const [position,person] of people.entries()){
      db.writeRow('users',person.id,{...reporter,...person,isActive:true,customPermissions:['work.assigned_only','tasks.view','!tasks.create_assign','!cards.manage']},position,null);
      db.setPassword(person.id,person.email,password,false);
    }});
    await sql.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
      SELECT 'tasks', item_id, jsonb_build_object('id',item_id,'stationId',
        ($1::text[])[owner_idx % cardinality($1::text[]) + 1],
        'assigneeId', CASE WHEN n <= $2::int * 200 THEN 'search-rehearsal-' || owner_idx ELSE 'other-fixture-user' END,
        'title', CASE WHEN n <= $2::int THEN 'عَلامَةٌ نَادِرَة' WHEN n % 3 = 0 THEN 'مُتَابَعَةُ الخَبَر'
          ELSE 'تحضير مادة في المحطة' END, 'status', 'TODO'), n % 11, n + 1000000, 0, 'fixture', 'fixture'
      FROM generate_series(1,$3::int) n
      CROSS JOIN LATERAL (SELECT (n - 1) % $2::int AS owner_idx, 'search-load-' || n AS item_id) ids`,[stations,50,tasks]);
    if(seed==='aligned'){
      const updated=await sql.query(`UPDATE meta SET value=GREATEST(value::bigint,(SELECT MAX(rev) FROM entities))::text WHERE key='rev' RETURNING value`);
      assert.equal(updated.rows[0].value,'1100000');
    }
    const seedRevision=db.currentRev();
    assert.ok(seed==='aligned'?seedRevision===1100000:seedRevision<1000001);
    await sql.query(assignedTaskSearchCandidateDDL(true));await sql.query('ANALYZE entities');
    server=await listen(f.app);const base=server.baseUrl;
    async function login(email:string){const r=await fetch(base+'/api/v1/auth/login',{method:'POST',headers,body:JSON.stringify({email,password:DEMO_PASSWORD})});await r.text();assert.equal(r.status,200);return r.headers.getSetCookie().map(c=>c.split(';',1)[0]).join('; ');}
    const actors=[];for(const p of people){const cookie=await login(p.email);const session=(await sql.query('SELECT id FROM sessions WHERE user_id=$1',[p.id])).rows;assert.equal(session.length,1);actors.push({userId:p.id,stationId:p.stationId,cookie,sessionId:session[0].id,databaseId:db.dbId});}
    const writer=await login('admin@akhbar.tv');
    saveWorker=new Worker(new URL('./indexVarianceSaveWorker.mjs',import.meta.url),{workerData:{base,writer}});
    const ready=Promise.withResolvers<void>();ready.promise.catch(()=>{});
    type SaveResult={phase:string,round:number,ms:number,start:number,sentAt:number,end:number};
    let pending:ReturnType<typeof Promise.withResolvers<SaveResult>>|undefined;let stopped:Error|undefined;
    const fail=(error:Error)=>{stopped=error;ready.reject(error);pending?.reject(error);};
    saveWorker.on('error',fail);saveWorker.on('exit',code=>fail(new Error(`independent writer exited ${code}`)));
    saveWorker.on('message',r=>{if(r.ready===true)ready.resolve();else if(r.failed)pending?.reject(new Error(r.message));else pending?.resolve(r);});
    await ready.promise;
    async function save(id:string){
      if(stopped)throw stopped;assert.ok(!pending);
      const match=/^(variance-(?:warmup|save|replay))-(\d+)$/.exec(id);
      const [phase,round]=match?[match[1],Number(match[2])] as const:['variance-fence',0] as const;
      assert.ok(match||id==='variance-fence');
      pending=Promise.withResolvers<SaveResult>();
      try{saveWorker!.postMessage({phase,round});const r=await pending.promise;
        assert.equal(r.phase,phase);assert.equal(r.round,round);assert.ok(r.ms>0&&r.start<=r.sentAt&&r.sentAt<=r.end);
        return r;
      }finally{pending=undefined;}
    }
    async function verify(ids:string[]){
      const expected=ids.map(id=>id==='variance-fence'?'search-save-variance-fence-0':'search-save-'+id).sort();
      const rows=await sql.query(`SELECT id FROM entities WHERE collection='tasks' AND deleted=0 AND id LIKE 'search-save-variance-%' ORDER BY id`);assert.deepEqual(rows.rows.map(r=>r.id),expected);
    }
    async function canonical(actor:typeof actors[number]){const r=await fetch(base+'/api/v1/data/task-launcher-search',{method:'POST',headers:{...headers,Cookie:actor.cookie},body:JSON.stringify({query,scope:{userId:actor.userId,dbId:actor.databaseId}})});assert.equal(r.status,200);return (await r.json()).hits;}
    return {db,schema,sql,actors,save,verify,canonical,close};
  }catch(e){await close();throw e;}
}
async function neutralArm(record:{label:string,data:{round:number,ms:number}[],completed:boolean}){
  const f=await fixture();const ids:string[]=[];try{
    for(let i=0;i<warmups;i++){const id=`variance-warmup-${i}`;ids.push(id);await f.save(id);}
    for(let round=0;round<rounds;round++){const id=`variance-save-${round}`;ids.push(id);const s=await f.save(id);record.data.push({round,ms:s.ms});}
    await f.verify(ids);record.completed=true;
  }finally{await f.close();}
}
async function overlapReplay(record:any){const f=await fixture();const ids:string[]=[];const workers:{w:Worker,done:Promise<any>}[]=[];
  try{
    for(let i=0;i<warmups;i++){const id=`variance-warmup-${i}`;ids.push(id);await f.save(id);}
    const make=async(mode:string,offset=0)=>{
      const w=new Worker(new URL('./indexVarianceObserver.mjs',import.meta.url),{workerData:{mode,offset,url,schema:f.schema,identity:compilePostgresStatement(taskLauncherIdentityStatements[1]).text,authority:compilePostgresStatement(taskLauncherIdentityStatements[0]).text,seek:compilePostgresStatement(assignedTaskSearchPageSQL(false)).text,actors:f.actors.map(({cookie,...actor})=>actor)}});
      const ready=Promise.withResolvers<void>(),done=Promise.withResolvers<any>();let finalized=false;
      // Keep errors observed even if a worker fails before all peers are ready.
      ready.promise.catch(()=>{});done.promise.catch(()=>{});
      const fail=(error:Error)=>{ready.reject(error);done.reject(error);};
      w.on('message',message=>{if(message.ready===true)ready.resolve();else{finalized=true;done.resolve(message);}});
      w.on('error',fail);w.on('exit',code=>{if(!finalized||code!==0)fail(new Error(`diagnostic ${mode} exited ${code} before successful result`));});
      workers.push({w,done:done.promise});await ready.promise;return w;
    };
    // Untimed EXPLAIN of the exact product first/cursor candidate SQL before replay.
    const planUsesIndex=(node:any):boolean=>node?.['Index Name']===assignedTaskSearchIndexName||Boolean(node?.Plans?.some(planUsesIndex));
    record.plans=[];
    for(const seek of [false,true]){
      const stmt=compilePostgresStatement(assignedTaskSearchPageSQL(seek));
      const args=seek?[f.actors[0].userId,0,'search-load-1',256]:[f.actors[0].userId,256];
      const plan=(await f.sql.query('EXPLAIN (FORMAT JSON) '+stmt.text,stmt.bind(args))).rows[0]['QUERY PLAN'][0].Plan;
      record.plans.push({seek,plan});assert.ok(planUsesIndex(plan),'expected exact assigned-task index in candidate plan');
    }
    const observer=await make('observer');const readers=await Promise.all([0,17,34].map(i=>make('reader',i)));
    for(let round=0;round<rounds;round++){const id=`variance-replay-${round}`;ids.push(id);const s=await f.save(id);record.intervals.push({round,requestStart:s.start,start:s.sentAt,end:s.end});}
    for(const {w} of workers)w.postMessage('stop');
    const records=await Promise.all(workers.map(w=>w.done));
    assert.equal(workers[0].w,observer);assert.equal(readers.length,3);assert.ok(records.slice(1).every(r=>r.queryPairs>0));
    record.samples=records[0].samples;record.queryPairs=records.slice(1).map(r=>r.queryPairs);
    await f.verify(ids);record.qualification=qualifyOverlap(record.intervals,record.samples);
  }finally{for(const {w} of workers)await w.terminate().catch(()=>{});await f.close();}
}
async function deterministicFence(){const f=await fixture();const pool=new PostgresReadPool(url,f.schema,2,1);let release:()=>void=()=>{};let held:Promise<unknown>|undefined;
  try{
    const actor=f.actors[0],bound={...actor,schema:f.schema,generation:f.db.generation,isCurrentGeneration:()=>true};
    const canonical=await f.canonical(actor);assert.ok(canonical.length>0);
    const firstReady=Promise.withResolvers<Awaited<ReturnType<typeof readAssignedTaskSnapshot>>>();
    const barrier=Promise.withResolvers<void>();release=barrier.resolve;
    held=pool.read(async session=>{try{const first=await readAssignedTaskSnapshot(session,bound,query);firstReady.resolve(first);await barrier.promise;return first;}catch(e){firstReady.reject(e);throw e;}},12000);
    held.catch(error=>firstReady.reject(error));
    const first=await firstReady.promise;assert.equal(first.kind,'complete');
    await f.save('variance-fence');await f.verify(['variance-fence']);release();await held;
    const second=await pool.read(s=>readAssignedTaskSnapshot(s,bound,query));
    const current=readFreshAssignedTaskAuthority(pool,bound,performance.now()+5000);const final=await current.result;await current.drained;
    assert.equal(second.kind,'complete');assert.ok(final);assert.equal(classifyTaskLauncherSearch(bound,first,second,final,Date.now(),true).kind,'retry-revision');
    const repeat=await pool.read(s=>readAssignedTaskSnapshot(s,bound,query));
    const check=readFreshAssignedTaskAuthority(pool,bound,performance.now()+5000);const fresh=await check.result;await check.drained;
    const result=classifyTaskLauncherSearch(bound,second,repeat,fresh,Date.now(),true);assert.equal(result.kind,'complete');if(result.kind==='complete')assert.deepEqual(result.hits,canonical);
    return {passed:true,nonTimed:true};
  }finally{release();await held?.catch(()=>{});await pool.close();await f.close();}
}
it.skipIf(!enabled)('qualifies neutral A/A and real DB overlap before factorial diagnosis (not acceptance)',async()=>{
  await guard();const result:any={seed,source:'b0031a70bf343bade20bdb3bc6a32d34ff0512c9',arms:[]};
  const output=process.env.MADAR_VARIANCE_RESULTS!;assert.ok(output&&output.startsWith('/')&&output.endsWith('.json'));
  try{
    for(const label of ['A1','B1','B2','A2']){const arm={label,data:[],completed:false};result.arms.push(arm);await neutralArm(arm);}
    result.neutral=qualifyNeutral(result.arms.map(a=>a.data));
    expect(result.neutral.pass,'neutral variance not qualified; stop').toBe(true);
    result.overlap={intervals:[],samples:[],queryPairs:[]};await overlapReplay(result.overlap);expect(result.overlap.qualification.pass,'actual SQL overlap not qualified; stop').toBe(true);
    result.fence=await deterministicFence();expect(result.fence.passed).toBe(true);result.pass=true;
  }catch(error){result.pass=false;result.failedStage=result.arms.length<4||result.arms.some(a=>!a.completed)?'neutral-execution':!result.neutral?.pass?'neutral-qualification':!result.overlap?.qualification?.pass?'overlap-qualification':'deterministic-fence';throw error;}
  finally{writeFileSync(output,JSON.stringify(result),{flag:'wx',mode:0o600});}
},900_000);
