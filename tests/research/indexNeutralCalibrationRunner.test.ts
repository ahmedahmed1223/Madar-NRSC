import assert from 'node:assert/strict';
import { writeFileSync,appendFileSync,readFileSync,statfsSync } from 'node:fs';
import { availableParallelism,totalmem,freemem,loadavg } from 'node:os';
import { Worker } from 'node:worker_threads';
import { Client } from 'pg';
import { it,expect } from 'vitest';
import { createTestServer,DEMO_PASSWORD,listen } from '../helpers';
import { hashPassword } from '../../src/server/auth';
import { assignedTaskSearchCandidateDDL,assignedTaskSearchIndexName,assignedTaskSearchIndexFingerprint,postgres19IndexDefinitionSha256 } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { calendar,qualifyRunner } from './indexNeutralCalibration.mjs';
const enabled=process.env.MADAR_NEUTRAL_CALIBRATION==='1';
const headers={'X-NRCS-Client':'web','Content-Type':'application/json'};
const tasks=100_000, rounds=300, warmups=18;
const seed=process.env.MADAR_NEUTRAL_SEED;
const mirror=process.env.MADAR_NEUTRAL_MIRROR;
const url=process.env.POSTGRES_TEST_URL!;
async function guard(){
  assert.ok(seed==='legacy'||seed==='aligned');assert.ok(mirror==='forward'||mirror==='reverse');
  assert.equal(process.version,'v26.13.1');checkResources();
  const target=new URL(url);
  assert.equal(target.protocol,'postgresql:');assert.equal(target.hostname,'127.0.0.1');
  assert.equal(target.pathname,'/madar_search');assert.equal(target.username,'madar_search');
  assert.ok(!target.search&&target.port);
  assert.match(process.env.MADAR_NEUTRAL_OWNER_NONCE??'',/^[a-f0-9]{32}$/);
  for(const key of ['MADAR_SEARCH_BUSINESS_PHASE','MADAR_SEARCH_REHEARSAL','MADAR_VARIANCE_STAGE1','EXPERIMENTAL_ASSIGNED_TASK_SEARCH','MADAR_TASK_SEARCH_PERCENT']) assert.ok(!process.env[key],`${key} must be absent`);
  const client=new Client({connectionString:url});await client.connect();
  try{
    const {rows:[r]}=await client.query(`SELECT current_database() AS db,current_setting('server_version_num') AS version,current_setting('fsync') AS fsync,current_setting('synchronous_commit') AS synchronous_commit,current_setting('full_page_writes') AS full_page_writes,(SELECT nonce FROM public.madar_neutral_owner) AS nonce`);
    assert.equal(r.db,'madar_search');assert.equal(Math.floor(Number(r.version)/10000),19);assert.equal(r.nonce,process.env.MADAR_NEUTRAL_OWNER_NONCE);
    for(const name of ['fsync','synchronous_commit','full_page_writes'])assert.equal(r[name],'on');
    return {db:r.db,serverVersion:r.version,fsync:r.fsync,synchronousCommit:r.synchronous_commit,fullPageWrites:r.full_page_writes};
  }finally{await client.end();}
}
async function fixture(){
  const f=await createTestServer({DATABASE_ENGINE:'postgresql',EXPERIMENTAL_ASSIGNED_TASK_SEARCH:'false',MADAR_TASK_SEARCH_PERCENT:'0'});
  const {db}=f;const schema=db.postgresSchema!;
  assert.equal(f.config.experimentalAssignedTaskSearch,false);assert.equal(f.config.taskSearchPercent,0);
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
    const catalog=await sql.query(`SELECT a.relname AS name,pg_get_indexdef(i.indexrelid) AS definition,i.indisready,i.indisvalid,i.indislive,format('%I.%I',n.nspname,t.relname) AS relation FROM pg_index i JOIN pg_class a ON a.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE i.indrelid='entities'::regclass AND a.relname=$1`,[assignedTaskSearchIndexName]);
    assert.equal(catalog.rowCount,1);const idx=catalog.rows[0];assert.ok(idx.indisready&&idx.indisvalid&&idx.indislive);
    const fingerprint=assignedTaskSearchIndexFingerprint(idx.definition,idx.relation);assert.equal(fingerprint,postgres19IndexDefinitionSha256);
    server=await listen(f.app);const base=server.baseUrl;
    async function login(email:string){const r=await fetch(base+'/api/v1/auth/login',{method:'POST',headers,body:JSON.stringify({email,password:DEMO_PASSWORD})});await r.text();assert.equal(r.status,200);return r.headers.getSetCookie().map(c=>c.split(';',1)[0]).join('; ');}
    const actors=[];for(const p of people){const cookie=await login(p.email);const session=(await sql.query('SELECT id FROM sessions WHERE user_id=$1',[p.id])).rows;assert.equal(session.length,1);actors.push({userId:p.id,stationId:p.stationId,cookie,sessionId:session[0].id,databaseId:db.dbId});}
    const writer=await login('admin@akhbar.tv');
    saveWorker=new Worker(new URL('./indexNeutralSaveWorker.mjs',import.meta.url),{workerData:{base,writer}});
    const ready=Promise.withResolvers<void>();ready.promise.catch(()=>{});
    type SaveResult={phase:string,round:number,ms:number,start:number,sentAt:number,end:number};
    let pending:ReturnType<typeof Promise.withResolvers<SaveResult>>|undefined;let stopped:Error|undefined;
    const fail=(error:Error)=>{stopped=error;ready.reject(error);pending?.reject(error);};
    saveWorker.on('error',fail);saveWorker.on('exit',code=>fail(new Error(`independent writer exited ${code}`)));
    saveWorker.on('message',r=>{if(r.ready===true)ready.resolve();else if(r.failed)pending?.reject(new Error(r.message));else pending?.resolve(r);});
    await ready.promise;
    async function save(id:string){
      if(stopped)throw stopped;assert.ok(!pending);
      const match=/^(variance-(?:warmup|save))-(\d+)$/.exec(id);assert.ok(match);
      const [phase,round]=[match[1],Number(match[2])] as const;
      pending=Promise.withResolvers<SaveResult>();
      try{saveWorker!.postMessage({phase,round});const r=await pending.promise;
        assert.equal(r.phase,phase);assert.equal(r.round,round);assert.ok(r.ms>0&&r.start<=r.sentAt&&r.sentAt<=r.end);
        return r;
      }finally{pending=undefined;}
    }
    async function verify(ids:string[]){
      const expected=ids.map(id=>'search-save-'+id).sort();
      const rows=await sql.query(`SELECT id FROM entities WHERE collection='tasks' AND deleted=0 AND id LIKE 'search-save-variance-%' ORDER BY id`);const committed=rows.rows.map(r=>r.id);assert.deepEqual(committed,expected);return committed;
    }
    return {db,schema,sql,seedRevision,fingerprint,save,verify,close};
  }catch(e){await close();throw e;}
}
function checkResources(){
  const disk=statfsSync(process.cwd());
  assert.ok(availableParallelism()>=4,'need 4 logical CPU');assert.ok(totalmem()>=14*1024**3,'need >=14 GiB reported memory');
  assert.ok(disk.bavail*disk.bsize>=5*1024**3,'need >=5 GiB free disk');
}
function metric(path:string,firstLine=false){try{const data=readFileSync(path,'utf8');return firstLine?data.split('\n')[0]:data;}catch{return 'UNAVAILABLE';}}
async function snapshot(sql:Client){
  checkResources();const disk=statfsSync(process.cwd());
  const pg:Record<string,unknown>={};
  for(const [name,query] of Object.entries({checkpointer:'SELECT row_to_json(s) AS data FROM pg_stat_checkpointer s',wal:'SELECT row_to_json(s) AS data FROM pg_stat_wal s',database:'SELECT row_to_json(s) AS data FROM pg_stat_database s WHERE datname=current_database()'})){
    try{pg[name]=(await sql.query(query)).rows[0]?.data??'UNAVAILABLE';}catch{pg[name]='UNAVAILABLE';}
  }
  return {at:new Date().toISOString(),parallelism:availableParallelism(),totalMemory:totalmem(),freeMemory:freemem(),diskFree:disk.bavail*disk.bsize,load:loadavg(),cpu:metric('/proc/stat',true),pressureCPU:metric('/proc/pressure/cpu'),pressureIO:metric('/proc/pressure/io'),pressureMemory:metric('/proc/pressure/memory'),pg};
}
type Arm={label:string,data:{round:number,ms:number}[],completed:boolean,fixture?:{schema:string,seedRevision:number,indexFingerprint:string},before?:unknown,after?:unknown,committedIDs?:string[]};
async function neutralArm(record:Arm){
  const f=await fixture();const ids:string[]=[];let verified=false;
  try{
    record.fixture={schema:f.schema,seedRevision:f.seedRevision,indexFingerprint:f.fingerprint};
    for(let i=0;i<warmups;i++){const id=`variance-warmup-${i}`;ids.push(id);await f.save(id);}
    // All observations outside measured request sequence; never poll per round.
    record.before=await snapshot(f.sql);
    for(let round=0;round<rounds;round++){const id=`variance-save-${round}`;ids.push(id);const s=await f.save(id);record.data.push({round,ms:s.ms});}
    record.after=await snapshot(f.sql);
    record.committedIDs=await f.verify(ids);verified=true;
  }finally{await f.close();record.completed=verified;}
}
it.skipIf(!enabled)('qualifies only neutral canonical measurement precision with independent fixture replication',async()=>{
  const environment=await guard();const order=calendar(mirror);const result:any={seed,mirror,order,environment,source:'b0031a70bf343bade20bdb3bc6a32d34ff0512c9',arms:[],purpose:'neutral-only; not release acceptance'};
  const output=process.env.MADAR_NEUTRAL_RESULTS!;
  assert.ok(output&&output.startsWith('/')&&output.endsWith('.json'));
  const journal=output+'.arms.jsonl';writeFileSync(journal,'',{flag:'wx',mode:0o600});
  let stage='neutral-execution';
  try{
    for(const label of order){
      const arm:Arm={label,data:[],completed:false};result.arms.push(arm);
      console.log('Neutral arm start',label);
      try{await neutralArm(arm);}finally{appendFileSync(journal,JSON.stringify(arm)+'\n');}
      console.log('Neutral arm recorded',label,arm.data.length,arm.completed);
    }
    assert.equal(new Set(result.arms.map(a=>a.fixture.schema)).size,6,'fresh schema required for each arm');
    assert.ok(result.arms.every(a=>a.committedIDs.length===318&&a.fixture.indexFingerprint===postgres19IndexDefinitionSha256));
    stage='neutral-qualification';result.qualification=qualifyRunner(seed,mirror,result.arms);
    result.pass=result.qualification.pass;
    expect(result.pass,'neutral precision not qualified; stop, no later stage').toBe(true);
  }catch(error){result.pass=false;result.failedStage=stage;throw error;}
  finally{writeFileSync(output,JSON.stringify(result),{flag:'wx',mode:0o600});}
},600_000);
