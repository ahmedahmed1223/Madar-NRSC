import { describe,expect,it,vi } from "vitest";
import { createTestServer,loginAgent } from "../helpers";
import { ALL_USAGE, DEFAULT_USAGE_CONFIG, summarizeUserUsage, type UsageSource } from "../../src/shared/userUsageReport";
import { usageStationSummary } from "../../src/shared/usageStationSummary";
import { managementPath } from "../../src/shared/managementReports";

const endpoint = '/api/v1/reports/user-usage';
const window = {from:'2024-12-01', to:'2024-12-30', stationId:'ist'};
const filters = {source:'usage',...window,stationId:undefined,stations:['ist','ist'],employeeStations:[],
  department:'',employee:'',unit:'',group:'actor',metric:'',compare:false,page:1};
async function fixture() {
  const server=await createTestServer();
  const {db}=server;
  const settings = db.getRow('settings','singleton')!;
  db.writeRow('settings',settings.id,{...settings.d,defaultTimezone:'Europe/Istanbul',
    stations:[{id:'ist',name:'إسطنبول'},{id:'point',name:'النقطة',kind:'field',parentStationId:'ist'}],
    departments:[{id:'prod',name:'الإنتاج'},{id:'cut',name:'المونتاج'},{id:'host',name:'المذيعون'}],
  },settings.p,null);
  const base=db.getRow('users','usr-4')!.d;
  for(let i=1;i<=7;i++){
    const id='station-person-'+i;
    db.writeRow('users',id,{...base,id,fullName:'موظف '+i,stationId:i===7?'point':'ist',
      departmentId:i<4?'prod':i<6?'cut':'host',isActive:true,lastLogin:undefined},i,null);
    if(i<=4)db.writeRow('auditLogs','login-'+i,{id:'login-'+i,userId:id,actionType:'LOGIN',
      timestamp:'2024-12-03T20:00:00.000Z',details:'PRIVATE'},i,null);
  }
  for(let i=0;i<24;i++){
    const id='work-'+i;
    db.writeRow('workLogEntries',id,{id,title:'PRIVATE',employeeId:'station-person-'+(i<11?1:4),departmentId:i<11?'prod':'cut',
      createdAt:'2024-12-18T10:00:00.000Z',stationId:'ist',workDate:'2024-12-18',status:i<22?'approved':'pending',
      templateId:'news',values:{},templateSnapshot:{id:'news',title:'TITLE',fields:[]}},i,null);
  }
  db.writeRow('workLogEntries','former',{id:'former',employeeId:'station-person-1',departmentId:'prod',stationId:'point',
    createdAt:'2024-12-15T09:00:00.000Z',workDate:'2024-12-15',status:'approved',templateId:'news'},0,null);
  for(const [id, actor, stamp, unit, op] of [
    ['a','1','2024-11-30T21:00:00.000Z','NEWS','new-1'],
    ['retry','1','2024-11-30T21:00:00.000Z','NEWS','new-1'],
    ['b','2','2024-12-12T09:00:00.000Z','TASK','task-1'],
    ['c','2','2024-12-12T10:00:00.000Z','PROGRAM','program-1'],
    ['d','3','2024-12-30T20:59:59.999Z','MEDIA','media-1'],
    ['e','1','2024-12-30T21:00:00.000Z','MEDIA','media-2'],
    ['ping','4','2024-12-30T09:00:00.000Z','TASK','ping'],
    ['other','7','2024-12-30T05:00:00.000Z','NEWS','point'],
  ])db.writeRow('activityLogs',id,{id,userId:'station-person-'+actor,timestamp:stamp,entityType:unit,
    action:id==='ping'?'HEARTBEAT':'CREATE',operationId:op,stationId:actor==='7'?'point':'ist',departmentId:'prod',
    entityTitle:'PRIVATE'},1,null);
  return server;
}

describe('Station activity and management use one authorized aggregate',()=>{
  it('reproduces the Istanbul example without counting the child point, retries, heartbeats or previous assignments',async()=>{
    const server=await fixture();
    try{
      const admin=await loginAgent(server.app,'admin@akhbar.tv');
      const source:UsageSource=(await admin.get(endpoint).query(window).expect(200)).body.data;
      const summary=summarizeUserUsage(source,source.work!,DEFAULT_USAGE_CONFIG);
      expect(summary.counts).toMatchObject({enabled:6,logged:4,never:2,active7:1,active30:3});
      expect(summary.departments.map(d=>d.enabled).sort()).toEqual([1,2,3]);
      expect(summary).toMatchObject({loginPercent:66.7,workTotals:{total:24,counted:22,pending:2},workAccounts:2,countedAccounts:2,
        activityTotal:4});
      expect(source.activityDateCount).toBe(3);
      expect(summary.noRecords).toHaveLength(4);
      expect(summary.noLogin.map(r=>r.name)).toEqual(['موظف 5','موظف 6']);
      expect(usageStationSummary(source,source.work!,DEFAULT_USAGE_CONFIG).join('\n')).toContain('موظف 5');
      expect(JSON.stringify(source)).not.toContain('PRIVATE');
      expect(JSON.stringify(source)).not.toContain('موظف 7');
      const dashboard=await admin.post(managementPath+'/query').set('X-NRCS-Client','web').send(filters).expect(200);
      const payload=dashboard.body.data;
      expect(payload.metrics).toEqual(expect.arrayContaining([
        expect.objectContaining({id:'events',value:4}),expect.objectContaining({id:'counted',value:22}),
        expect.objectContaining({id:'logged',value:4}),expect.objectContaining({id:'loginPercent',value:66.7}),
      ]));
      const checked=await admin.post(managementPath+'/query').set('X-NRCS-Client','web').send({...filters,asOf:payload.asOf,
        fingerprint:payload.fingerprint,output:true}).expect(200);
      expect(checked.body.data.metrics).toEqual(payload.metrics);
      const multi=(await admin.get(endpoint).query({from:window.from,to:window.to,stationIds:'ist,point,ist',unit:'news'}).expect(200)).body.data;
      expect(multi.users).toHaveLength(7);
      expect(multi.users.reduce((n:number,u:{activityCount:number})=>n+u.activityCount,0)).toBe(2);
      await admin.get(endpoint).query({...window,employeeId:'station-person-7'}).expect(403);
      await admin.get(endpoint).query({...window,unit:'invalid'}).expect(400);
      await admin.get(endpoint).query({from:window.from,to:window.to,stationIds:'unknown,ist'}).expect(403);
    }finally{await server.close();}
  });
  it('keeps activity and work grants independent, read-only and revocable without exposing other desks',async()=>{
    const server=await fixture();
    try {
      const {db}=server;
      const user=db.listCollection('users').find(r=>r.d.email==='journalist@akhbar.tv')!;
      const actor={...user.d,stationId:'point',departmentId:'host',role:'EDITOR',customPermissions:[
        'users.view','reports.view_admin','workLog.view','!reports.export','!audit.view_all','!workLog.approve','!workLog.return','!workLog.correct',
      ]};
      db.writeRow('users',user.id,actor,user.p,null);
      const account=await loginAgent(server.app,'journalist@akhbar.tv');
      const key='management.oversight.v1.'+user.id;
      const grant={id:user.id,supervisor:user.id,observerDepartment:'host',stations:['ist'],departments:['prod'],
        enabled:true,annotate:false,exportable:false,sources:['usage'],covered:['usage','workLog'],version:1};
      db.setMeta(key,JSON.stringify(grant));
      await account.get(endpoint).query(window).expect(403);
      const scoped=await account.post(managementPath+'/query').set('X-NRCS-Client','web').send(filters).expect(200);
      expect(scoped.body.data.exportable).toBe(false);
      expect(scoped.body.data.rows).toHaveLength(3);
      expect(scoped.body.data.metrics).toContainEqual(expect.objectContaining({id:'counted',value:null}));
      expect(JSON.stringify(scoped.body)).not.toContain('موظف 4');
      await account.post(managementPath+'/query').set('X-NRCS-Client','web').send({...filters,stations:['point']}).expect(403);
      await account.post(managementPath+'/query').set('X-NRCS-Client','web').send({...filters,
        asOf:scoped.body.data.asOf,fingerprint:scoped.body.data.fingerprint,output:true}).expect(403);
      await account.get('/api/v1/work-log/rows?view=reports').expect(403);
      db.setMeta(key,JSON.stringify({...grant,sources:['usage','workLog'],version:2}));
      const summary=await account.get('/api/v1/work-log?includeRows=0').expect(200);
      expect(summary.body.report.totals.counted).toBe(11);
      expect(summary.body.canExport).toBe(false);
      const rows=await account.get('/api/v1/work-log/rows?view=reports').expect(200);
      expect(rows.body.items).toHaveLength(11);
      expect(rows.body.items.every((r:any)=>r.departmentId==='prod' && !r.entry.canApprove && !r.entry.canCorrect)).toBe(true);
      await account.post('/api/v1/work-log/report/excel').set('X-NRCS-Client','web').send({}).expect(403);
      db.setMeta(key,JSON.stringify({...grant,enabled:false,version:3}));
      await account.post(managementPath+'/query').set('X-NRCS-Client','web').send(filters).expect(403);
    } finally { await server.close(); }
  });
  it('intersects historical actor and output station grants, independent module revocations and visible work records',async()=>{
    const server=await fixture();
    try {
      const {db}=server;
      const user=db.getRow('users','usr-3')!;
      db.writeRow('users',user.id,{...user.d,stationId:'ist',departmentId:'host',role:'ADMIN',customPermissions:[
        'users.view','reports.view_admin','reports.export','workLog.view','workLog.export','audit.view','audit.view_all',
        'cg.view','news.view','tasks.view','programs.view','media.view',
      ]},user.p,null);
      const account=await loginAgent(server.app,'journalist@akhbar.tv');
      const key='management.oversight.v1.'+user.id;
      const covered=['usage','workLog','tasks','graphics','production'];
      const grant={id:user.id,supervisor:user.id,observerDepartment:'host',stations:['ist'],departments:['prod'],
        enabled:true,annotate:false,exportable:true,sources:covered,covered,version:1};
      db.setMeta(key,JSON.stringify(grant));
      const sample=db.getRow('workLogEntries','work-1')!;
      db.writeRow('workLogEntries','unbound',{...sample.d,id:'unbound',stationId:undefined},1,null);
      for(const [id,stationId,actorStationId,actorDepartmentId,operationId] of [
        ['cg-ok','ist','ist','prod','one'],['cg-repeat','ist','ist','prod','one'],
        ['cg-unauthorized-target','point','ist','prod','two'],['cg-previous-affiliation','ist','point','prod','three'],
        ['cg-unknown-affiliation','ist',undefined,'prod','four'],['cg-other-department','ist','ist','cut','five'],
      ])db.writeRow('auditLogs',id!,{id,userId:'station-person-1',actionType:'CG_COMMAND',stationId,
        timestamp:'2024-12-08T10:00:00.000Z',cgHistory:{stationId,actorStationId,actorDepartmentId,operationId,
          outcome:'accepted',entity:'/urgent/manual',category:'send',action:'show'}},1,null);
      const get=async()=>((await account.get(endpoint).query({...window,output:'1'}).expect(200)).body.data as UsageSource);
      const source=await get();
      const report=summarizeUserUsage(source,source.work!,DEFAULT_USAGE_CONFIG);
      expect(report.workTotals?.counted).toBe(11);
      expect(report.activityTotal).toBe(5);
      expect(report.moduleStats.find(u=>u.key==='graphics')?.total).toBe(1);
      db.setMeta(key,JSON.stringify({...grant,sources:['usage','tasks'],version:2}));
      const limited=await get();
      const restricted=summarizeUserUsage(limited,limited.work!,DEFAULT_USAGE_CONFIG);
      expect(restricted.workTotals).toBeNull();
      expect(restricted.activityTotal).toBe(1);
      expect(restricted.moduleStats.find(u=>u.key==='tasks')?.total).toBe(1);
      db.setMeta(key,JSON.stringify({...grant,sources:['usage'],version:3}));
      const none=await get();
      expect(none.users.every(u=>!u.activityCount)).toBe(true);
    }finally{await server.close();}
  });
  it('scans past tied SQL pages, deduplicates retries across them and denies a grant revoked mid-read',async()=>{
    const server=await fixture();
    try{
      const {db}=server;
      db.transaction(()=>{
        for(let n=0;n<1011;n++){
          const id='page-'+String(n).padStart(5,'0');
          db.writeRow('activityLogs',id,{id,userId:'station-person-4',stationId:'ist',departmentId:'cut',
            timestamp:'2024-12-11T08:00:00.000Z',entityType:'TASK',action:'CREATE',operationId:n===1010?'page-00000':id},4,null);
        }
      });
      const admin=await loginAgent(server.app,'admin@akhbar.tv');
      const request=()=>admin.get(endpoint).query({...window,unit:'tasks',employeeId:'station-person-4'});
      const response=await request().expect(200);
      expect(response.body.data.users[0]).toMatchObject({activityCount:1010,activityDays:1,modules:{tasks:1010}});
      expect(response.body.data.activityComplete).toBe(true);
      const read=db.scanUserUsageEvents.bind(db);
      const agent=db.listCollection('users').find(x=>x.d.email==='admin@akhbar.tv')!;
      const spy=vi.spyOn(db,'scanUserUsageEvents').mockImplementationOnce(async(...args)=>{
        await read(...args);
        db.setMeta('management.oversight.v1.'+agent.id,JSON.stringify({id:agent.id,supervisor:agent.id,
          observerDepartment:'cut',stations:['ist'],departments:['cut'],enabled:false,version:2,
          sources:[],covered:['tasks']}));
      });
      try{await request().expect(403);}finally{spy.mockRestore();}
    }finally{await server.close();}
  });
  it('separates retained login from period login, deduplicates active accounts and preserves a rolling 30-day window',async()=>{
    const server=await fixture();
    try{
      const admin=await loginAgent(server.app,'admin@akhbar.tv');
      const source:UsageSource=(await admin.get(endpoint).query({...window,from:window.to}).expect(200)).body.data;
      expect(source.users.find(u=>u.name==='موظف 1')).toMatchObject({loggedIn:false,neverLoggedIn:false,
        lastLoginRecorded:'2024-12-03T20:00:00.000Z',lastLoginInPeriod:null,active30:true,active7:false});
      const report=summarizeUserUsage(source,source.work!,DEFAULT_USAGE_CONFIG);
      expect(report.activityTotal).toBe(1);
      expect(report.counts.logged).toBe(0);
      expect(report.counts.active30).toBe(3);
      const noAccount=(await admin.get(endpoint).query({...window,departmentId:'host',stationId:'point'}).expect(200)).body.data;
      expect(noAccount.users).toHaveLength(1);
      const filtered=await admin.get(endpoint).query({...window,departmentId:'prod',stationId:'point'}).expect(200);
      expect(summarizeUserUsage(filtered.body.data,{available:false},DEFAULT_USAGE_CONFIG).loginPercent).toBeNull();
    }finally{await server.close();}
  });
});
