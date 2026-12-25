import { Client } from 'pg';
import { expect, it } from 'vitest';
import { assignedTaskSearchCandidateDDL, assignedTaskSearchIndexFingerprint, postgres19IndexDefinitionSha256, topologySupportsAssignedSearch } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { createTestServer, DEMO_PASSWORD, listen } from '../helpers';
import { hashPassword, buildAuthContext } from '../../src/server/auth';
import { compareIndexWrites } from './indexedTaskLauncherMeasurements';
import { SyncService } from '../../src/server/sync';
import { assignedTaskLauncherCandidatesSql } from '../../src/server/postgres/taskAssignmentSql';

it.skipIf(process.env.TEST_DATABASE_ENGINE !== 'postgresql')('preserves canonical owned-task results and uses the conventional seek index in a valid hierarchical newsroom at realistic small production cardinality', async () => {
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
    expect(beforeIndex?.map(h=>h.id).sort()).toEqual(['hier-own-foreign','hier-own-local','hier-own-no-station']);
    const beforePlan=await plan();
    expect(collectIndexes(beforePlan[0].Plan)).not.toContain('idx_g03_assigned_task_seek');
    await sql.query(assignedTaskSearchCandidateDDL(true));
    await sql.query('ANALYZE entities');
    const afterPlan=await plan();
    expect(collectIndexes(afterPlan[0].Plan)).toContain('idx_g03_assigned_task_seek');
    expect(canonicalPolicy.searchTaskLauncher(canonicalActor(),'مهمة هرمية')).toEqual(beforeIndex);
    const catalog=await sql.query("SELECT current_schema() AS schema,pg_get_indexdef(i.indexrelid) AS definition,i.indisready,i.indisvalid,i.indislive FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE i.indrelid='entities'::regclass AND c.relname='idx_g03_assigned_task_seek'");
    expect(catalog.rows).toHaveLength(1);
    expect(catalog.rows[0]).toMatchObject({indisvalid:true,indisready:true,indislive:true});
    expect(assignedTaskSearchIndexFingerprint(catalog.rows[0].definition,`${catalog.rows[0].schema}.entities`)).toBe(postgres19IndexDefinitionSha256);
    const peer=buildAuthContext(db,db.getRow('users',other.id)!.d,'fixture-only');
    expect(canonicalPolicy.searchTaskLauncher(peer,'مهمة هرمية')?.map(h=>h.id)).toEqual(['hier-other']);
    // Same ordinary HTTP server and storage path, with balanced index-absent/
    // index-present blocks. This extra rehearsal has to be run in isolation,
    // not concurrently with a unit suite or uncontrolled shared CI workload.
    if (process.env.MADAR_CANONICAL_INDEX_MEASURE === '1') {
      await sql.query('DROP INDEX idx_g03_assigned_task_seek');
      const listener = await listen(fixture.app);
      try {
        const res = await fetch(listener.baseUrl + '/api/v1/auth/login', {
          method: 'POST', headers: {'X-NRCS-Client':'web','Content-Type':'application/json'},
          body: JSON.stringify({email:'admin@akhbar.tv',password:DEMO_PASSWORD}),
        });
        await res.text();
        expect(res.status).toBe(200);
        const writer=res.headers.getSetCookie().map(cookie=>cookie.split(';',1)[0]).join('; ');
        const result=await compareIndexWrites(sql, listener.baseUrl, writer);
        expect(result.writes).toBe(480);
        expect(result.measuredPerArm).toBe(200);
        console.log('canonical index write A/B', JSON.stringify(result));
        expect(result.maintenancePercent).toBeLessThanOrEqual(10);
      } finally { await listener.close(); }
    }
  } finally { await sql.end(); fixture.close(); }
}, 120000);
