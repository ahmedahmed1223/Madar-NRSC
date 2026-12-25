import { Client } from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { NativeTaskLauncherFixture } from '../../src/server/db';
import { createApp } from '../../src/server/app';
import { loadConfig } from '../../src/server/config';
import { assignedTaskSearchCandidateDDL, assignedTaskSearchReplacementIndexName, probeProductionAssignedEligibility, assignedTaskSearchIndexFingerprint, postgres19IndexDefinitionSha256, topologySupportsAssignedSearch, topologySupportsProductionOwnedTaskSearch } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { PostgresReadPool } from '../../src/server/postgres/readPool';
import { createTestServer, DEMO_PASSWORD, loginAgent, listen } from '../helpers';
import { hashPassword, buildAuthContext } from '../../src/server/auth';
import { SyncService } from '../../src/server/sync';
import { assignedTaskLauncherCandidatesSql } from '../../src/server/postgres/taskAssignmentSql';

it.skipIf(process.env.TEST_DATABASE_ENGINE !== 'postgresql')('serves real production native answers only after exact index attestation and canary binding, and stops on kill or restart', async () => {
  const fixture = await createTestServer();
  const { db, dir } = fixture;
  const sql = new Client({ connectionString: process.env.POSTGRES_TEST_URL });
  await sql.connect();
  try {
    expect(db.postgresSchema).toMatch(/^madar_test_[a-f0-9]{12}$/);
    await sql.query(`SET search_path TO "${db.postgresSchema}"`);
    const reporter = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
    const password = await hashPassword(DEMO_PASSWORD);
    const users = ['serving-account-one','serving-account-two'].map(id => {
      const data = { ...reporter.d, id, email: `${id}@example.test`, stationId:'gaza', isActive:true,
        customPermissions: ['work.assigned_only', 'tasks.view', '!tasks.create_assign', '!cards.manage'] };
      db.writeRow('users', id, data, 0, null);
      db.setPassword(id, data.email, password, false);
      return db.getRow('users',id)!;
    });
    const [user, other] = users;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stations: [{id:'gaza',name:'غزة',linkedIds:[]}], moduleAccess: {} }, settings.p, null);
    db.writeRow('tasks', 'serving-fixture', {id:'serving-fixture', title:'اختبار البحث المفهرس', status:'TODO', stationId:'gaza', assigneeId:user.id},0,null);
    const env = { NODE_ENV:'production', DATA_DIR:dir, DATABASE_ENGINE:'postgresql', POSTGRES_URL:process.env.POSTGRES_TEST_URL,
      POSTGRES_SCHEMA:db.postgresSchema, ALLOW_DEMO_IN_PRODUCTION:'true', COOKIE_SECURE:'false', RATE_LIMIT_PER_MINUTE:'100000' };
    const config = loadConfig({...env,INDEXED_TASK_SEARCH_SERVING:'canary',INDEXED_TASK_SEARCH_CANARY:JSON.stringify({userId:user.id,dbId:db.dbId,stationId:'gaza',expiresAt:new Date(Date.now()+15*60_000).toISOString()})});
    const boot = async (cfg=config) => createApp(db, cfg, { productionTaskSearch: await db.attestProductionTaskSearch(cfg) }).app;
    const query = (agent:Awaited<ReturnType<typeof loginAgent>>, userId=user.id, query='اختبار البحث المفهرس') => agent.post('/api/v1/data/task-launcher-search').set('X-NRCS-Client','web').send({scope:{userId,dbId:db.dbId},query});
    // Missing, wrong definition, and explicitly OFF must be canonical.
    let app = await boot();
    let actor = await loginAgent(app,user.d.email);
    expect((await query(actor).expect(200)).body.hits).toMatchObject([{id:'serving-fixture'}]);
    expect(app.locals.indexedTaskSearchMetrics).toBeUndefined();
    await sql.query('CREATE INDEX idx_g03_assigned_task_seek ON entities (id)');
    expect(await db.attestProductionTaskSearch(config)).toBeUndefined();
    await sql.query('DROP INDEX idx_g03_assigned_task_seek');
    await sql.query(assignedTaskSearchCandidateDDL(false));
    // Use representative table cardinality and real planner stats; a tiny
    // disposable seed can legitimately choose a sequential scan and fall back.
    await sql.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
      SELECT 'tasks',id,jsonb_build_object('id',id,'title','other eligibility material','status','TODO',
        'assigneeId','serving-filler-owner-' || (n % 50),'stationId','gaza'),n,n,0,'fixture','fixture'
      FROM generate_series(1,10000) n CROSS JOIN LATERAL (SELECT 'serving-filler-' || n AS id) names`);
    await sql.query('ANALYZE entities');
    const pool = new PostgresReadPool(process.env.POSTGRES_TEST_URL!,db.postgresSchema!,1,1);
    try {
      const bitmap = (await pool.read(session=>session.all<{bitmap:string}>("SELECT current_setting('enable_bitmapscan') AS bitmap")))[0].bitmap;
      expect(await pool.read(session=>probeProductionAssignedEligibility(session,user.id,()=>true))).toBe(true);
      expect((await pool.read(session=>session.all<{bitmap:string}>("SELECT current_setting('enable_bitmapscan') AS bitmap")))[0].bitmap).toBe(bitmap);
      await expect(pool.read(async session=>{ await probeProductionAssignedEligibility(session,user.id,()=>true); throw new Error('test rollback'); })).rejects.toThrow('test rollback');
      expect((await pool.read(session=>session.all<{bitmap:string}>("SELECT current_setting('enable_bitmapscan') AS bitmap")))[0].bitmap).toBe(bitmap);
    } finally { await pool.close(); }
    const inactive = await boot(loadConfig(env));
    expect(inactive.locals.indexedTaskSearchMetrics).toBeUndefined();
    app = await boot();
    expect(app.listen).toBe(inactive.listen); // No global raw listener wrapper in canary.
    actor = await loginAgent(app,user.d.email);
    expect((await query(actor).expect(200)).body.hits).toMatchObject([{id:'serving-fixture'}]);
    expect((await query(actor,user.id,'بلا نتائج').expect(200)).body.hits).toEqual([]);
    expect(app.locals.indexedTaskSearchMetrics().nativeServed).toBe(2);
    const admin = db.listCollection('users').find(row=>row.d.email==='admin@akhbar.tv')!;
    const administrator = await loginAgent(app,admin.d.email);
    await query(administrator,admin.id).expect(200);
    expect(app.locals.indexedTaskSearchMetrics().nativeServed).toBe(2);
    await query(actor,'foreign-id').expect(409);
    const canaryHttp = await listen(app);
    try {
      const headers = {'Content-Type':'application/json','X-NRCS-Client':'web'};
      const login = await fetch(canaryHttp.baseUrl+'/api/v1/auth/login',{method:'POST',headers,
        body:JSON.stringify({email:other.d.email,password:DEMO_PASSWORD})});
      expect(login.status).toBe(200);
      await login.text();
      const cookie = login.headers.getSetCookie().map(value=>value.split(';',1)[0]).join('; ');
      const payload = JSON.stringify({scope:{userId:other.id,dbId:db.dbId},query:'اختبار البحث المفهرس'});
      const unrelated = await Promise.all(Array.from({length:55},async()=>{
        const response = await fetch(canaryHttp.baseUrl+'/api/v1/data/task-launcher-search',{
          method:'POST',headers:{...headers,Cookie:cookie},body:payload});
        expect(response.status).toBe(200);
        return await response.json();
      }));
      expect(unrelated.every(result=>Array.isArray(result.hits) && result.hits.length===0)).toBe(true);
    } finally { await canaryHttp.close(); }
    expect(app.locals.indexedTaskSearchMetrics()).toMatchObject({nativeServed:2,nativeUnavailable:0,canonical:56});
    // Exact 256 owner candidates still use native. Above the bound even rare
    // and empty queries use fresh canonical authentication, never partial hits.
    const insert = (from:number,to:number) => sql.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
      SELECT 'tasks',id,jsonb_build_object('id',id,'title',CASE WHEN n=256 THEN 'عنصر نادر أخير' ELSE 'متابعة مادة' END,
        'status','TODO','assigneeId',$1::text,'stationId','gaza'), n,($4::int+n),0,'fixture','fixture'
      FROM generate_series($2::int,$3::int) n CROSS JOIN LATERAL (SELECT 'serving-bound-' || n AS id) names`,
      [user.id,from,to,db.currentRev()]);
    await insert(1,255);
    expect((await query(actor,user.id,'بلا نتائج').expect(200)).body.hits).toEqual([]);
    expect(app.locals.indexedTaskSearchMetrics().nativeServed).toBe(3);
    await insert(256,256);
    expect((await query(actor,user.id,'عنصر نادر أخير').expect(200)).body.hits).toMatchObject([{id:'serving-bound-256'}]);
    expect((await query(actor,user.id,'بلا نتائج').expect(200)).body.hits).toEqual([]);
    expect(app.locals.indexedTaskSearchMetrics().nativeServed).toBe(3);
    const eligible = await boot(loadConfig({...env,INDEXED_TASK_SEARCH_SERVING:'eligible'}));
    expect(eligible.listen).not.toBe(inactive.listen); // Full measured mode uses raw ingress.
    const eligibleOther = await loginAgent(eligible,other.d.email);
    expect((await query(eligibleOther,other.id).expect(200)).body.hits).toEqual([]);
    expect(eligible.locals.indexedTaskSearchMetrics().nativeServed).toBe(1);
    const large = await loginAgent(eligible,user.d.email);
    expect((await query(large,user.id,'عنصر نادر أخير').expect(200)).body.hits).toMatchObject([{id:'serving-bound-256'}]);
    expect(eligible.locals.indexedTaskSearchMetrics().nativeServed).toBe(1);
    // Eligible production mode uses the compact sync path (while keeping experimentalAssignedTaskSearch false);
    // canary and off modes stay on the ordinary sync path.
    const eligibleConfig = loadConfig({...env,INDEXED_TASK_SEARCH_SERVING:'eligible'});
    expect(eligibleConfig.experimentalAssignedTaskSearch).toBe(false);
    const adminSyncOff = await loginAgent(inactive,admin.d.email);
    const adminSyncCanary = await loginAgent(app,admin.d.email);
    const adminSyncEligible = await loginAgent(eligible,admin.d.email);
    const syncAccess = vi.spyOn(db,'syncAccessRows');
    const syncMeta = vi.spyOn(db,'syncResponseMetadata');
    const syncDispatch = vi.spyOn(db,'dispatchBusiness');
    for (const [label, agent, expected] of [
      ['off', adminSyncOff, false],
      ['canary', adminSyncCanary, false],
      ['eligible', adminSyncEligible, true],
    ] as const) {
      syncAccess.mockClear();
      syncMeta.mockClear();
      syncDispatch.mockClear();
      const id = 'mode-sync-' + label;
      const reply = await agent.post('/api/v1/data/sync').set('X-NRCS-Client','web')
        .send({ops:[{c:'tasks',op:'upsert',id,d:{id,title:'اختبار وضع '+label,stationId:'gaza',status:'TODO',priority:'NORMAL'}}]}).expect(200);
      expect(reply.body.results[0].ok).toBe(true);
      expect(syncAccess).toHaveBeenCalledTimes(Number(expected));
      expect(syncMeta).toHaveBeenCalledTimes(Number(expected));
      const [req] = syncDispatch.mock.calls[0];
      expect('job' in req ? undefined : !!req.experimentalTaskSync).toBe(expected);
    }
    syncAccess.mockRestore();
    syncMeta.mockRestore();
    syncDispatch.mockRestore();
    await sql.query("DELETE FROM entities WHERE collection='tasks' AND id LIKE 'serving-bound-%'");
    // Losing the exact index after startup is an unavailable native response,
    // not a successful fallback masquerading as native.
    await sql.query(assignedTaskSearchCandidateDDL(false,assignedTaskSearchReplacementIndexName));
    await sql.query('DROP INDEX idx_g03_assigned_task_seek');
    await query(actor).expect(503);
    expect(app.locals.indexedTaskSearchMetrics().nativeServed).toBe(3);
    await sql.query(assignedTaskSearchCandidateDDL(false));
    await sql.query('DROP INDEX '+assignedTaskSearchReplacementIndexName);
    const stopFile = path.join(dir,'indexed-task-search.stop');
    // Kill when the first real snapshot completes. No completed native result
    // may pass the response fence, even with valid credentials and index.
    const currentSource = db.indexedTaskLauncherSource.bind(db);
    const kill = vi.spyOn(db,'indexedTaskLauncherSource').mockImplementationOnce(() => {
      const source = currentSource()!;
      const wrapped: NativeTaskLauncherFixture = { ...source, readBefore: (read, deadline, admit) => {
        const work = source.readBefore(read,deadline,admit);
        return { ...work, result: work.result.then(value => { fs.writeFileSync(stopFile,'stop'); return value; }) };
      } };
      return wrapped;
    });
    expect((await query(actor).expect(503)).body).not.toHaveProperty('hits');
    kill.mockRestore();
    // Operator kill is latched for this process. A reboot without the file re-attests.
    await query(actor).expect(200);
    expect(app.locals.indexedTaskSearchMetrics().nativeServed).toBe(3);
    expect(await db.attestProductionTaskSearch(config)).toBeUndefined();
    const stoppedEligibleAccess = vi.spyOn(db, 'syncAccessRows');
    const stoppedEligibleMeta = vi.spyOn(db, 'syncResponseMetadata');
    const stoppedEligibleDispatch = vi.spyOn(db, 'dispatchBusiness');
    const stoppedWriter = async (id: string) => {
      stoppedEligibleAccess.mockClear(); stoppedEligibleMeta.mockClear(); stoppedEligibleDispatch.mockClear();
      const result = await adminSyncEligible.post('/api/v1/data/sync').set('X-NRCS-Client','web')
        .send({ops:[{c:'tasks',op:'upsert',id,d:{id,title:'اختبار الإيقاف الآمن',stationId:'gaza',status:'TODO',priority:'NORMAL'}}]}).expect(200);
      expect(result.body.results[0].ok).toBe(true);
      expect(result.body.rev).toBe(db.currentRev());
      expect(stoppedEligibleAccess).not.toHaveBeenCalled();
      expect(stoppedEligibleMeta).not.toHaveBeenCalled();
      const [request] = stoppedEligibleDispatch.mock.calls[0];
      expect('job' in request ? undefined : !!request.experimentalTaskSync).toBe(false);
    };
    await stoppedWriter('stop-eligible-1');
    fs.unlinkSync(stopFile);
    await stoppedWriter('stop-eligible-2');
    stoppedEligibleAccess.mockRestore(); stoppedEligibleMeta.mockRestore(); stoppedEligibleDispatch.mockRestore();
    await query(actor).expect(200);
    expect(app.locals.indexedTaskSearchMetrics().nativeServed).toBe(3);
    app=await boot(); actor=await loginAgent(app,user.d.email);
    await query(actor).expect(200);
    expect(app.locals.indexedTaskSearchMetrics().nativeServed).toBe(1);
    // A genuinely stale session performs the ordinary touch once and then
    // completes this very request through a new native authority proof.
    const markStale = async () => {
      const stale=new Date(Date.now()-301000).toISOString();
      const changed=await sql.query('UPDATE sessions SET last_seen_at=$1 WHERE user_id=$2',[stale,user.id]);
      expect(changed.rowCount).toBeGreaterThan(0);
      return stale;
    };
    const priorTouch=db.touchSession.bind(db);
    let stale=await markStale();
    const touch=vi.spyOn(db,'touchSession');
    expect((await query(actor).expect(200)).body.hits).toMatchObject([{id:'serving-fixture'}]);
    expect(touch).toHaveBeenCalledTimes(1);
    expect(Date.parse(db.getSession(touch.mock.calls[0][0])!.lastSeenAt)).toBeGreaterThan(Date.parse(stale));
    expect(app.locals.indexedTaskSearchMetrics()).toMatchObject({nativeServed:2,canonical:0});
    await query(actor).expect(200);
    expect(touch).toHaveBeenCalledTimes(1);
    expect(app.locals.indexedTaskSearchMetrics()).toMatchObject({nativeServed:3,canonical:0});
    touch.mockRestore();
    // Station changes after the due precheck, before ordinary authentication.
    // That one transition must fail closed; the next request may authenticate
    // in its new station and use the canonical path rather than stale authority.
    await markStale();
    const userBeforeMove=db.getRow('users',user.id)!;
    const settingsBeforeMove=db.getRow('settings','singleton')!;
    const checkBeforeMove=db.authenticateIndexedTaskSearch.bind(db);
    const move=vi.spyOn(db,'authenticateIndexedTaskSearch').mockImplementationOnce(async (...args)=>{
      const due=await checkBeforeMove(...args);
      expect(due?.presenceDue).toBe(true);
      db.writeRow('settings',settingsBeforeMove.id,{...settingsBeforeMove.d,stations:[...settingsBeforeMove.d.stations,{id:'beirut',name:'بيروت',linkedIds:[]}]},settingsBeforeMove.p,null);
      db.writeRow('users',userBeforeMove.id,{...userBeforeMove.d,stationId:'beirut'},userBeforeMove.p,null);
      return due;
    });
    expect((await query(actor).expect(503)).body).not.toHaveProperty('hits');
    move.mockRestore();
    expect(app.locals.indexedTaskSearchMetrics().nativeServed).toBe(3);
    expect((await query(actor).expect(200)).body.hits).toMatchObject([{id:'serving-fixture'}]);
    expect(app.locals.indexedTaskSearchMetrics()).toMatchObject({nativeServed:3,canonical:1});
    db.writeRow('users',userBeforeMove.id,userBeforeMove.d,userBeforeMove.p,null);
    db.writeRow('settings',settingsBeforeMove.id,settingsBeforeMove.d,settingsBeforeMove.p,null);
    await markStale();
    const revokeOnTouch=vi.spyOn(db,'touchSession').mockImplementationOnce(id=>{priorTouch(id);db.deleteSession(id);});
    expect((await query(actor).expect(503)).body).not.toHaveProperty('hits');
    expect(revokeOnTouch).toHaveBeenCalledTimes(1); revokeOnTouch.mockRestore();
    await query(actor).expect(401);
    actor=await loginAgent(app,user.d.email);
    await markStale();
    const passwordOnTouch=vi.spyOn(db,'touchSession').mockImplementationOnce(id=>{priorTouch(id);db.setPassword(user.id,user.d.email,password,true);});
    expect((await query(actor).expect(503)).body).not.toHaveProperty('hits');
    expect(passwordOnTouch).toHaveBeenCalledTimes(1);passwordOnTouch.mockRestore();
    expect((await query(actor).expect(403)).body).not.toHaveProperty('hits');
    db.setPassword(user.id,user.d.email,password,false);
    actor=await loginAgent(app,user.d.email);
    await markStale();
    const killOnTouch=vi.spyOn(db,'touchSession').mockImplementationOnce(id=>{priorTouch(id);fs.writeFileSync(stopFile,'stop');});
    expect((await query(actor).expect(503)).body).not.toHaveProperty('hits');
    expect(killOnTouch).toHaveBeenCalledTimes(1);killOnTouch.mockRestore();
    expect(app.locals.indexedTaskSearchMetrics().nativeServed).toBe(3);
    fs.unlinkSync(stopFile);
    app=await boot();actor=await loginAgent(app,user.d.email);
    await markStale();
    const changeOnTouch=vi.spyOn(db,'touchSession').mockImplementationOnce(id=>{priorTouch(id);db.generation++;});
    expect((await query(actor).expect(503)).body).not.toHaveProperty('hits');
    expect(changeOnTouch).toHaveBeenCalledTimes(1);changeOnTouch.mockRestore();
    expect(app.locals.indexedTaskSearchMetrics().nativeServed).toBe(0);
    app=await boot();actor=await loginAgent(app,user.d.email);
    await markStale();
    const precheck=db.authenticateIndexedTaskSearch.bind(db);
    let attempts=0;
    const delayed=vi.spyOn(db,'authenticateIndexedTaskSearch').mockImplementation(async (...args)=>{
      if(++attempts===2) await new Promise(resolve=>setTimeout(resolve,1250));
      return precheck(...args);
    });
    expect((await query(actor).expect(503)).body).not.toHaveProperty('hits');
    expect(attempts).toBe(2);delayed.mockRestore();
    expect(app.locals.indexedTaskSearchMetrics().nativeServed).toBe(0);
    // Recover with a fresh request and retain the prior native proof fence assertions.
    await query(actor).expect(200);
    expect(app.locals.indexedTaskSearchMetrics().nativeServed).toBe(1);
    // Revocation after a valid asynchronous precheck must fail closed.
    const authenticate = db.authenticateIndexedTaskSearch.bind(db);
    const revoke = vi.spyOn(db,'authenticateIndexedTaskSearch').mockImplementationOnce(async (...args) => {
      const admitted = await authenticate(...args);
      expect(admitted).toBeTruthy();
      db.deleteSession(admitted!.auth.sessionId);
      return admitted;
    });
    expect((await query(actor).expect(503)).body).not.toHaveProperty('hits');
    revoke.mockRestore();
    await query(actor).expect(401);
    actor = await loginAgent(app,user.d.email);
    db.generation++;
    await query(actor).expect(200);
    expect(app.locals.indexedTaskSearchMetrics().nativeServed).toBe(1);
  } finally { await sql.end(); fixture.close(); }
});

it.skipIf(process.env.TEST_DATABASE_ENGINE !== 'postgresql')('serves only canonical owned tasks in a valid hierarchical newsroom at realistic small production cardinality', async () => {
  const fixture = await createTestServer();
  const { db, dir } = fixture;
  const sql = new Client({ connectionString: process.env.POSTGRES_TEST_URL });
  await sql.connect();
  try {
    await sql.query(`SET search_path TO "${db.postgresSchema}"`);
    const settings = db.getRow('settings', 'singleton')!;
    // Nine fictional sites: main, independent cooperation, six descendants,
    // three field leaves, and a manager group. No production records copied.
    const stations = [
      {id:'main',name:'الرئيسية',isMain:true}, {id:'gaza',name:'غزة',linkedIds:['beirut']}, {id:'beirut',name:'بيروت'},
      {id:'g1',name:'فرع أول',parentStationId:'gaza'}, {id:'g2',name:'فرع ثان',parentStationId:'gaza'},
      {id:'b1',name:'فرع ثالث',parentStationId:'beirut'}, {id:'f1',name:'ميدان أول',kind:'field',parentStationId:'g1'},
      {id:'f2',name:'ميدان ثان',kind:'field',parentStationId:'g2'}, {id:'f3',name:'ميدان ثالث',kind:'field',parentStationId:'b1'},
    ];
    const group = [{id:'region',name:'منطقة',stationIds:['gaza','g1','g2','f1','f2']}];
    const configure = (extra: object = {}) => db.writeRow('settings', settings.id, { ...settings.d, stations, stationGroups:group, moduleAccess:{}, ...extra }, settings.p, null);
    configure();
    const model = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
    const base = { ...model.d, id:'hier-reporter', email:'hier-reporter@example.test', stationId:'f1', isActive:true, customPermissions:['work.assigned_only','tasks.view','!tasks.create_assign','!cards.manage'] };
    const reporter = {id:base.id, d:base, p:model.p};
    const other = {id:'hier-peer'};
    const setUser = (extra: object = {}) => db.writeRow('users', reporter.id, { ...base, ...extra }, reporter.p, null);
    setUser();
    db.setPassword(reporter.id,base.email,await hashPassword(DEMO_PASSWORD),false);
    db.writeRow('users',other.id,{...base,id:other.id,email:'hier-peer@example.test',stationId:'beirut'},model.p+1,null);
    db.setPassword(other.id,'hier-peer@example.test',await hashPassword(DEMO_PASSWORD),false);
    const org=db.getRow('settings',settings.id)!.d;
    expect(topologySupportsAssignedSearch(org,db.getRow('users',reporter.id)!.d)).toBe(false);
    expect(topologySupportsProductionOwnedTaskSearch(org,db.getRow('users',reporter.id)!.d)).toBe(true);
    for (const [id,owner,station] of [['hier-own-local',reporter.id,'f1'], ['hier-own-foreign',reporter.id,'beirut'], ['hier-own-no-station',reporter.id,undefined], ['hier-other',other.id,'f1']] as const) {
      db.writeRow('tasks',id,{id,title:'مهمة هرمية تجريبية',assigneeId:owner,stationId:station,status:'TODO'},20,null);
    }
    await sql.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
      SELECT 'tasks','hier-filler-'||g,jsonb_build_object('id','hier-filler-'||g,'title','synthetic filler','assigneeId','hier-owner-'||(g%50),'status','TODO'),g,g,0,'fixture','fixture' FROM generate_series(1,450) g`);
    await sql.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
      SELECT 'auditLogs','hier-audit-'||g,jsonb_build_object('id','hier-audit-'||g,'details','synthetic fixture'),g,g,0,'fixture','fixture' FROM generate_series(1,24500) g`);
    await sql.query('ANALYZE entities');
    const canonicalPolicy=new SyncService(db,dir);
    const canonicalActor=()=>buildAuthContext(db,db.getRow('users',reporter.id)!.d,'fixture-only');
    const beforeIndex=canonicalPolicy.searchTaskLauncher(canonicalActor(),'مهمة هرمية');
    const plan=async()=> (await sql.query('EXPLAIN (FORMAT JSON) '+assignedTaskLauncherCandidatesSql,[reporter.id])).rows[0]['QUERY PLAN'];
    const collectIndexes=(node:any):string[]=>[...(node?.['Index Name']?[node['Index Name']]:[]),...(node?.Plans??[]).flatMap(collectIndexes)];
    const beforePlan=await plan();
    expect(collectIndexes(beforePlan[0].Plan)).not.toContain('idx_g03_assigned_task_seek');
    await sql.query(assignedTaskSearchCandidateDDL(false));
    await sql.query('ANALYZE entities');
    const afterPlan=await plan();
    expect(collectIndexes(afterPlan[0].Plan)).toContain('idx_g03_assigned_task_seek');
    expect(canonicalPolicy.searchTaskLauncher(canonicalActor(),'مهمة هرمية')).toEqual(beforeIndex);
    const env = { NODE_ENV:'production', DATA_DIR:dir, DATABASE_ENGINE:'postgresql', POSTGRES_URL:process.env.POSTGRES_TEST_URL,
      POSTGRES_SCHEMA:db.postgresSchema, ALLOW_DEMO_IN_PRODUCTION:'true', COOKIE_SECURE:'false', RATE_LIMIT_PER_MINUTE:'100000' };
    const canonicalCfg=loadConfig(env);
    const eligibleCfg=loadConfig({...env,INDEXED_TASK_SEARCH_SERVING:'eligible'});
    const catalog=await sql.query("SELECT current_schema() AS schema,pg_get_indexdef(i.indexrelid) AS definition,i.indisready,i.indisvalid,i.indislive FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE i.indrelid='entities'::regclass AND c.relname='idx_g03_assigned_task_seek'");
    expect(catalog.rows).toHaveLength(1);
    expect(catalog.rows[0]).toMatchObject({indisvalid:true,indisready:true,indislive:true});
    expect(assignedTaskSearchIndexFingerprint(catalog.rows[0].definition,`${catalog.rows[0].schema}.entities`)).toBe(postgres19IndexDefinitionSha256);
    const databaseId=db.dbId;
    expect(databaseId).toBeTruthy();
    const proof=await db.attestProductionTaskSearch(eligibleCfg);
    expect(eligibleCfg.indexedTaskSearchServing.mode).toBe('eligible');
    expect(proof).toBeDefined();
    const canonical=createApp(db,canonicalCfg).app;
    const eligible=createApp(db,eligibleCfg,{productionTaskSearch:proof}).app;
    const agents=[await loginAgent(canonical,reporter.d.email),await loginAgent(eligible,reporter.d.email)];
    const query=(agent:Awaited<ReturnType<typeof loginAgent>>) => agent.post('/api/v1/data/task-launcher-search').set('X-NRCS-Client','web').send({scope:{userId:reporter.id,dbId:databaseId},query:'مهمة هرمية'});
    const compare=async()=>{
      const ordinary=await query(agents[0]);const native=await query(agents[1]);
      expect(native.status).toBe(ordinary.status);
      expect(native.body.hits).toEqual(ordinary.body.hits);
      return ordinary;
    };
    const initial=await compare();
    expect(initial.status).toBe(200);
    expect(initial.body.hits.map((h:{id:string})=>h.id).sort()).toEqual(['hier-own-foreign','hier-own-local','hier-own-no-station']);
    expect(eligible.locals.indexedTaskSearchMetrics()).toMatchObject({nativeServed:1,canonical:0,nativeUnavailable:0});
    const canaryCfg=loadConfig({...env,INDEXED_TASK_SEARCH_SERVING:'canary',INDEXED_TASK_SEARCH_CANARY:JSON.stringify({userId:reporter.id,dbId:databaseId,stationId:'f1',expiresAt:new Date(Date.now()+15*60_000).toISOString()})});
    const canary=createApp(db,canaryCfg,{productionTaskSearch:await db.attestProductionTaskSearch(canaryCfg)}).app;
    const canaryOwner=await loginAgent(canary,reporter.d.email);
    expect((await query(canaryOwner).expect(200)).body.hits).toEqual(initial.body.hits);
    const outsider=await loginAgent(canary,'hier-peer@example.test');
    const outsiderResult=await outsider.post('/api/v1/data/task-launcher-search').set('X-NRCS-Client','web').send({scope:{userId:other.id,dbId:databaseId},query:'مهمة هرمية'}).expect(200);
    expect(outsiderResult.body.hits.map((h:{id:string})=>h.id)).toEqual(['hier-other']);
    expect(canary.locals.indexedTaskSearchMetrics()).toMatchObject({nativeServed:1,canonical:1,nativeUnavailable:0});
    // A station-specific module scope, managed group, explicit station fence,
    // removed station, and malformed topology are not part of the native proof.
    configure({moduleAccess:{tasks:{scopes:[{stationId:'beirut',mode:'everyone'}]}}}); await compare();
    configure();setUser({managedGroupIds:['region']});await compare();
    setUser({stationScopeIds:['f1']});await compare();
    setUser({stationId:'removed-site'});await compare();
    setUser();configure({stations:stations.map(s=>s.id==='f1'?{...s,parentStationId:'missing'}:s)});await compare();
    expect(eligible.locals.indexedTaskSearchMetrics().nativeServed).toBe(1);
    configure();setUser();await compare();
    expect(eligible.locals.indexedTaskSearchMetrics()).toMatchObject({nativeServed:2,nativeUnavailable:0});
  } finally { await sql.end(); fixture.close(); }
});
