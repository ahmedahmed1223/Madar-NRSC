import { Client } from 'pg';
import { expect,it,vi } from 'vitest';
import { createTestServer,loginAgent } from '../helpers';
import { PostgresReadPool } from '../../src/server/postgres/readPool';
import { currentBusinessActor } from '../../src/server/auth';
import { SyncService } from '../../src/server/sync';
import { assignedTaskSearchCandidateDDL,assignedTaskSearchPageSQL,searchAssignedTasksCandidate } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { createHash } from 'node:crypto';
import { assertOwnedCluster,fixtureOptIn } from './g03DomainGuard';
const privateKeys=['MADAR_G03_DOMAIN_URL','MADAR_G03_OWNER_NONCE','MADAR_G03_CLUSTER_DIR','MADAR_G03_DISK_ROOT'];
it('standard and generic PostgreSQL suites do not opt into the G03 private fixture',()=>{
  expect(fixtureOptIn({})).toBeNull();
  expect(fixtureOptIn({POSTGRES_TEST_URL:'not utilized'})).toBeNull();
  for(const key of privateKeys)expect(()=>fixtureOptIn({[key]:'partial'})).toThrow(/Incomplete G03 fixture/);
});
it.skipIf(privateKeys.every(key=>process.env[key]===undefined))('native import/restore and writes preserve exact Arabic output and bounded authorized iteration',async()=>{
  const chosen=fixtureOptIn(process.env)!;
  const {url}=chosen;
  await assertOwnedCluster(url,chosen.nonce);
  vi.stubEnv('POSTGRES_TEST_URL',url);
  const {app,db,dir,close}=await createTestServer({DATABASE_ENGINE:'postgresql'});
  const pool=new PostgresReadPool(url,db.postgresSchema!,1),pg=new Client({connectionString:url});
  await pg.connect();const ns='"'+db.postgresSchema+'"';
  try {
    await pg.query('SET search_path TO '+ns);
    const who=db.listCollection('users').find(r=>r.d.email==='reporter@akhbar.tv')!;
    const peer=db.listCollection('users').find(r=>r.d.email==='journalist@akhbar.tv')!;
    const cfg=db.getRow('settings','singleton')!;
    db.writeRow('settings','singleton',{...cfg.d,stations:[{id:'gaza',name:'غزة',linkedIds:[]}],moduleAccess:{}},cfg.p,null);
    db.writeRow('users',who.id,{...who.d,customPermissions:['work.assigned_only','tasks.view','!tasks.create_assign','!cards.manage']},who.p,null);
    await loginAgent(app,who.d.email);
    const sid=(await pg.query('SELECT id FROM sessions WHERE user_id=$1',[who.id])).rows[0].id;
    const binding=()=>{ const generation=db.generation;return {userId:who.id,sessionId:sid,databaseId:db.dbId,isCurrentGeneration:()=>db.generation===generation}; };
    const task=(id:string,assigneeId:string,pos:number)=>db.writeRow('tasks',id,{id,title:'مُتَابَعَةُ الخَبَر',status:'TODO',assigneeId},pos,null);
    for(let i=0;i<33;i++)task('g03-title-'+String(i).padStart(2,'0'),who.id,12);
    const raw=(id:string,details:string)=>`{"id":"${id}","title":"مُتَابَعَةُ الخَبَر","status":"TODO",${details}}`;
    const own=JSON.stringify(who.id),other=JSON.stringify(peer.id);
    for(const [id,data,deleted] of [
      ['g03-alias',`"assignedToId":${own}`,0],['g03-underflow',`"assigneeId":-1e-700,"assignedToId":${own},"deletedAt":0`,0],
      ['g03-nonzero',`"assigneeId":-1e-323,"assignedToId":${own}`,0],['g03-false-delete',`"assigneeId":${own},"deletedAt":false`,0],
      ['g03-array',`"assigneeId":[${own}],"assignedToId":${own}`,0],['g03-object-delete',`"assigneeId":${own},"deletedAt":{}`,0],
      ['g03-relation-delete',`"assigneeId":${own}`,1],['g03-shadowed',`"assigneeId":${other},"assignedToId":${own}`,0],
    ] as const)await pg.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
      VALUES('tasks',$1,$2,12,10001,$3,'fixture','fixture')`,[id,raw(id,data),deleted]);
    expect(await searchAssignedTasksCandidate(pool,binding(),'متابعة الخبر')).toEqual({kind:'unavailable'});
    // A valid same-name index is not certification of its keys or predicate.
    await pg.query(`CREATE INDEX idx_g03_assigned_task_seek ON entities(position,id) WHERE collection='tasks'`);
    let divergentPageReads=0;
    const observed:Pick<PostgresReadPool,'read'>={read:(run,ms)=>pool.read(session=>run({
      all: (sql,...params)=>{ if(sql.startsWith('SELECT id,position,'))divergentPageReads++; return session.all(sql,...params); },
      checkpoint: session.checkpoint,
    }),ms)};
    expect(await searchAssignedTasksCandidate(observed,binding(),'متابعة الخبر')).toEqual({kind:'unavailable'});
    expect(divergentPageReads).toBe(0);
    await pg.query('DROP INDEX idx_g03_assigned_task_seek');
    await pg.query(assignedTaskSearchCandidateDDL(true));
    const definition=(await pg.query(`SELECT pg_get_indexdef(i.indexrelid) AS def,
      pg_get_indexdef(i.indexrelid,2,false) AS pos,pg_get_indexdef(i.indexrelid,3,false) AS id,
      i.indisready AND i.indisvalid AND i.indislive AS ready FROM pg_index i
      JOIN pg_class c ON c.oid=i.indexrelid WHERE i.indrelid='entities'::regclass AND c.relname='idx_g03_assigned_task_seek'`)).rows[0];
    expect(definition).toMatchObject({id:'id',ready:true});
    expect(definition.pos.replaceAll('"','')).toBe('position');
    const digest=createHash('sha256').update(definition.def.replaceAll(db.postgresSchema!+'.','')).digest('hex');
    expect(definition.def).toMatch(/COLLATE "C", "position", id/);
    expect(definition.def).toMatch(/WHERE .*collection.*tasks.*deleted.*deletedAt/s);
    console.log('PG19 deparsed actual candidate index definition:',digest);
    const session=currentBusinessActor(db,{userId:who.id,sessionId:sid})!;
    const expected=new SyncService(db,dir).searchTaskLauncher(session,'متابعة الخبر');
    expect(expected?.length).toBe(36);
    expect(await searchAssignedTasksCandidate(pool,binding(),'متابعة الخبر')).toEqual({kind:'complete',hits:expected});
    expect(await searchAssignedTasksCandidate(pool,binding(),'لا يوجد')).toEqual({kind:'complete',hits:[]});
    const backup=await db.createBackup();
    const beforeRestore=binding();
    task('g03-title-00',peer.id,12);
    await db.restoreBackup(backup.fileName);
    expect(await searchAssignedTasksCandidate(pool,beforeRestore,'متابعة الخبر')).toEqual({kind:'unsupported'});
    expect(await searchAssignedTasksCandidate(pool,binding(),'متابعة الخبر')).toEqual({kind:'complete',hits:expected});
    let calls=0;
    const interposed:Pick<PostgresReadPool,'read'>={async read(...args){
      const out=await pool.read(...args); if(++calls===1)task('g03-title-00',peer.id,12);return out;
    }};
    expect(await searchAssignedTasksCandidate(interposed,binding(),'متابعة الخبر')).toEqual({kind:'unavailable'});
    const u=db.getRow('users',who.id)!;db.writeRow('users',who.id,{...u.d,isActive:false},u.p,null);
    expect(await searchAssignedTasksCandidate(pool,binding(),'متابعة الخبر')).toEqual({kind:'unsupported'});
    db.writeRow('users',who.id,{...u.d,isActive:true},u.p,null);
    await pg.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at) SELECT 'tasks','foreign-'||g,jsonb_build_object('assigneeId',$1::text),12,20000+g,0,'fixture','fixture' FROM generate_series(1,30000) g`,[peer.id]);
    await pg.query('ANALYZE entities');
    let i=0; const seek=assignedTaskSearchPageSQL(true).replace(/\?/g,()=>'$'+(++i));
    const plan=(await pg.query('EXPLAIN (ANALYZE, BUFFERS) '+seek,[who.id,12,'g03-title-18',16])).rows.map(r=>r['QUERY PLAN']).join('\n');
    expect(plan).toMatch(/Index Scan using idx_g03_assigned_task_seek/);
    expect(plan).not.toMatch(/Rows Removed by Filter|Seq Scan|Sort Key/);
    console.log(plan.split('\n').filter(line=>!line.includes('Index Cond')).join('\n'));
    expect(await searchAssignedTasksCandidate(pool,binding(),'لا يوجد')).toEqual({kind:'complete',hits:[]});
    const savedSettings=db.getRow('settings','singleton')!;
    const independent=[{id:'gaza',name:'غزة',linkedIds:[]},{id:'beirut',name:'بيروت',linkedIds:[]}];
    const topology=(stations:unknown[],extra:Record<string,unknown>={})=>db.writeRow('settings','singleton',
      {...savedSettings.d,stations,...extra},savedSettings.p,null);
    const setActor=(id:string,stationId:string)=>{
      const row=db.getRow('users',id)!;
      db.writeRow('users',id,{...row.d,stationId,
        customPermissions:['work.assigned_only','tasks.view','!tasks.create_assign','!cards.manage']},row.p,null);
    };
    const stationPeer=db.listCollection('users').find(r=>r.d.email==='producer@akhbar.tv')!;
    setActor(who.id,'gaza');setActor(stationPeer.id,'beirut');topology(independent);
    await loginAgent(app,stationPeer.d.email);
    const peerSid=(await pg.query('SELECT id FROM sessions WHERE user_id=$1',[stationPeer.id])).rows[0].id;
    const peerBinding=()=>({...binding(),userId:stationPeer.id,sessionId:peerSid});
    // The canonical assigned-work read permission is ownership, not a guessed
    // same-station filter. Two foreign titles that share the search terms stay hidden.
    for(const [id,assigneeId,stationId] of [
      ['g03-stations-own',who.id,'beirut'],['g03-stations-peer',stationPeer.id,'gaza'],
      ['g03-stations-unscoped',who.id,undefined],
    ] as const) db.writeRow('tasks',id,{id,assigneeId,stationId,title:'مُهِمَّةٌ عَابِرَةٌ',status:'TODO'},30,null);
    const wanted='مهمة عابرة';
    const policy=new SyncService(db,dir);
    for(const [current,ids] of [[binding(),['g03-stations-own','g03-stations-unscoped']],
      [peerBinding(),['g03-stations-peer']]] as const) {
      const expected=policy.searchTaskLauncher(currentBusinessActor(db,current)!,wanted);
      expect(expected?.map(hit=>hit.id)).toEqual(ids);
      expect(await searchAssignedTasksCandidate(pool,current,wanted)).toEqual({kind:'complete',hits:expected});
    }
    let rows=0;
    const counting:Pick<PostgresReadPool,'read'>={read:(run,ms)=>pool.read(session=>run({
      checkpoint:session.checkpoint,
      async all<T>(sql:string,...params:unknown[]):Promise<T[]> {
        const result=await session.all<T>(sql,...params);
        if(sql.includes(' AS task'))rows+=result.length;
        return result;
      },
    }),ms)};
    expect(await searchAssignedTasksCandidate(counting,binding(),'لا يوجد')).toEqual({kind:'complete',hits:[]});
    expect(rows).toBeLessThan(100);
    const gated:Pick<PostgresReadPool,'read'>={async read(...args) {
      const result=await pool.read(...args);
      topology(independent.map((site,i)=>i?{...site,parentStationId:'gaza'}:site));
      return result;
    }};
    expect(await searchAssignedTasksCandidate(gated,binding(),wanted)).toEqual({kind:'unavailable'});
    expect(await searchAssignedTasksCandidate(pool,binding(),wanted)).toEqual({kind:'unsupported'});
    topology(independent,{moduleAccess:{tasks:{scopes:[{stationId:'beirut',mode:'everyone'}]}}});
    expect(await searchAssignedTasksCandidate(pool,binding(),wanted)).toEqual({kind:'unsupported'});
    topology(independent.map(({linkedIds:_links,...site})=>site));
    expect(await searchAssignedTasksCandidate(pool,binding(),wanted)).toEqual({kind:'unsupported'});
    topology(independent,{stationGroups:[{id:'region',name:'منطقة',stationIds:['gaza','beirut']}]});
    expect(await searchAssignedTasksCandidate(pool,binding(),wanted)).toEqual({kind:'unsupported'});
    topology(independent);
    setActor(who.id,'unknown');
    expect(await searchAssignedTasksCandidate(pool,binding(),wanted)).toEqual({kind:'unsupported'});
    setActor(who.id,'gaza');
    topology(savedSettings.d.stations);
    await pg.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at) SELECT 'tasks','own-'||g,jsonb_build_object('id','own-'||g,'assigneeId',$1::text,'title','مُتَابَعَةُ الخَبَر','status','TODO'),15,100000+g,0,'fixture','fixture' FROM generate_series(1,256) g`,[who.id]);
    const established=currentBusinessActor(db,{userId:who.id,sessionId:sid})!;
    const canonicalTop=new SyncService(db,dir).searchTaskLauncher(established,'متابعة الخبر');
    expect(canonicalTop?.length).toBe(100);
    expect(await searchAssignedTasksCandidate(pool,binding(),'متابعة الخبر')).toEqual({kind:'complete',hits:canonicalTop});
    expect(await searchAssignedTasksCandidate(pool,binding(),'لا يوجد')).toEqual({kind:'unavailable'});
    const persisted=db.getRow('settings','singleton')!;
    db.writeRow('settings','singleton',{...persisted.d,stations:[{id:'gaza',name:'غزة',linkedIds:['beirut']},{id:'beirut',name:'بيروت'}]},persisted.p,null);
    expect(await searchAssignedTasksCandidate(pool,binding(),'متابعة الخبر')).toEqual({kind:'unsupported'});
  }finally{await pool.close();close();await pg.query('DROP SCHEMA '+ns+' CASCADE');await pg.end();vi.unstubAllEnvs();}
});

it.skipIf(privateKeys.every(key=>process.env[key]===undefined))('matches the canonical saved task label after the assigned user is renamed',async()=>{
  const chosen=fixtureOptIn(process.env)!;
  await assertOwnedCluster(chosen.url,chosen.nonce);
  vi.stubEnv('POSTGRES_TEST_URL',chosen.url);
  const {app,db,dir,close}=await createTestServer({DATABASE_ENGINE:'postgresql'});
  const pool=new PostgresReadPool(chosen.url,db.postgresSchema!,1);
  const pg=new Client({connectionString:chosen.url});
  try {
    await pg.connect();
    await pg.query('SET search_path TO "'+db.postgresSchema+'"');
    const who=db.listCollection('users').find(r=>r.d.email==='reporter@akhbar.tv')!;
    const settings=db.getRow('settings','singleton')!;
    db.writeRow('settings','singleton',{...settings.d,stations:[{id:'gaza',name:'غزة',linkedIds:[]}],moduleAccess:{}},settings.p,null);
    const configured=db.writeRow('users',who.id,{...who.d,fullName:'اسم المرجع الأول',
      customPermissions:['work.assigned_only','tasks.view','!tasks.create_assign','!cards.manage']},who.p,null);
    await loginAgent(app,who.d.email);
    const sid=(await pg.query('SELECT id FROM sessions WHERE user_id=$1',[who.id])).rows[0].id;
    const generation=db.generation;
    const binding={userId:who.id,sessionId:sid,databaseId:db.dbId,isCurrentGeneration:()=>db.generation===generation};
    const id='g03-saved-assignee-label';
    const saved='مَراسِلُ الأَرشيف';
    const renamed='محرر الميدان';
    const title='تنسيق المقابلة';
    db.writeRow('tasks',id,{id,title,status:'TODO',assigneeId:who.id,assigneeName:saved},12,null);
    await pg.query(assignedTaskSearchCandidateDDL(true));
    const policy=new SyncService(db,dir);
    const verify=async()=>{
      const principal=currentBusinessActor(db,binding)!;
      const hit={id,title,status:'TODO',assignee:saved};
      expect(policy.searchTaskLauncher(principal,'مراسل الارشيف')).toEqual([hit]);
      expect(await searchAssignedTasksCandidate(pool,binding,'مراسل الارشيف')).toEqual({kind:'complete',hits:[hit]});
      expect(policy.searchTaskLauncher(principal,renamed)).toEqual([]);
      expect(await searchAssignedTasksCandidate(pool,binding,renamed)).toEqual({kind:'complete',hits:[]});
      expect(policy.collectionReferences(principal,'tasks',[id])?.map(row=>row.d.assigneeName)).toEqual([saved]);
    };
    await verify();
    db.writeRow('users',who.id,{...configured.d,fullName:renamed},configured.p,null);
    expect(currentBusinessActor(db,binding)?.user.fullName).toBe(renamed);
    await verify();
  } finally {
    await pool.close();
    await pg.end();
    await close();
    vi.unstubAllEnvs();
  }
});
