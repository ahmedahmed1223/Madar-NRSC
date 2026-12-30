import { describe, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { buildAuthContext } from '../../src/server/auth';
import { workLogReportDelegation } from '../../src/server/workLogMonitoring';

const path='/api/v1/work-log';
const headers={'X-NRCS-Client':'web'};
const date='2026-12-08';
const permissions=['reports.view_admin','users.view','tasks.view','workLog.view'];
const day={from:date,to:date};

async function fixture(){
  const server=await createTestServer();
  const {app,db}=server;
  const settings=db.getRow('settings','singleton')!;
  const stations=[
    {id:'beirut',name:'بيروت',linkedIds:['gaza']},
    {id:'istanbul',name:'إسطنبول'},
    {id:'gaza',name:'غزة',linkedIds:['beirut']},
  ];
  const departments=[{id:'observers',name:'المتابعة'}, {id:'desk',name:'التحرير'}, {id:'other',name:'قسم آخر'}];
  const configuration={...settings.d,stations,departments};
  db.writeRow('settings','singleton',configuration,settings.p,null);
  const account=db.getRow('users','usr-3')!;
  const manager={...account.d,fullName:'سعيد',role:'EDITOR',customRoleId:undefined,stationId:'beirut',departmentId:'observers',
    customPermissions:[...permissions,'!reports.export']};
  const update=(fields:Record<string,unknown>)=>db.writeRow('users',account.id,{...manager,...fields},account.p,null);
  update({});
  const actor=()=>buildAuthContext(db,db.getRow('users',account.id)!.d,'');
  const worker=db.getRow('users','usr-5')!.d;
  for(const [id,stationId,departmentId] of [['lb','beirut','desk'],['tr','istanbul','desk'],
    ['ps','gaza','desk'],['moved','gaza','desk'],['other','beirut','other']]){
    db.writeRow('users',id,{...worker,id,fullName:'current-'+id,departmentId,stationId},1,null);
  }
  const entry=(id:string,employeeId:string,stationId:string|undefined,extra={})=>db.writeRow('workLogEntries',id,{
    id,stationId,departmentId:'desk',employeeId,employeeName:'recorded-'+employeeId,status:'pending',workDate:date,
    createdAt:date+'T10:00:00Z',templateId:'article',templateSnapshot:{id:'article',title:'تحرير',
      fields:[{id:'title',kind:'text',label:'عنوان'},{id:'chief',kind:'text',label:'خاص',managerOnly:true}]},
    values:{title:id,chief:'PRIVATE-MANAGER-FIELD'},...extra,
  },1,null);
  entry('beirut-item','lb','beirut');
  entry('istanbul-item','tr','istanbul',{status:'approved'});
  entry('gaza-item','ps','gaza');
  entry('another-department','other','beirut',{departmentId:'other'});
  entry('historical','moved','istanbul',{status:'approved'});
  entry('former-station','tr','gaza',{status:'approved'});
  entry('no-site','tr',undefined);
  entry('deleted-entry','tr','istanbul',{deletedAt:date+'T12:00:00Z'});
  entry('old-day','lb','beirut',{workDate:'2026-12-06'});
  entry('personal',manager.id,'beirut',{departmentId:'observers'});
  const grant=(fields:Record<string,unknown>={})=>db.setMeta('management.oversight.v1.'+account.id,JSON.stringify({
    supervisor:account.id,observerDepartment:'observers',stations:['beirut','istanbul'],departments:['desk'],
    sources:['workLog'],covered:['workLog'],enabled:true,version:1,exportable:true,annotate:false,...fields,
  }));
  const agent=await loginAgent(app,manager.email);
  const admin=await loginAgent(app,'admin@akhbar.tv');
  return {...server,manager,update,actor,grant,agent,admin};
}

describe('work-log monitoring and administrative oversight',()=>{
  it('explains a paused delegation and unavailable reports without blaming a matching employee',async()=>{
    const s=await fixture();
    try {
      const check=async()=> (await s.admin.get(path+'/scope-check')
        .query({employeeId:'lb',managerId:s.manager.id}).expect(200)).body;
      s.grant({enabled:false});
      expect(await check()).toMatchObject({result:'restricted',reason:expect.stringContaining('غير فعّال')});
      s.grant();
      s.update({customPermissions:['tasks.view','users.view','workLog.view','!reports.view_admin','!reports.export']});
      expect(await check()).toMatchObject({result:'no-access',reason:expect.stringContaining('التقارير')});
      expect(workLogReportDelegation(s.db,s.actor())).toBe(false);
      s.update({});
      expect((await check()).result).toBe('oversight');
    } finally {await s.close();}
  });

  it('keeps the unconfigured role, service admission and revocation distinct',async()=>{
    const s=await fixture();
    try{
      const hint=()=>workLogReportDelegation(s.db,s.actor());
      expect(hint()).toBeUndefined();
      s.grant();
      expect(hint()).toBe(true);
      const metadata=(await s.agent.get(path).query({metadataOnly:'1'}).expect(200)).body;
      expect(metadata).toMatchObject({canReport:true,delegated:true,canExport:false,canViewAssignments:false});
      s.grant({enabled:false});
      expect(hint()).toBe(false);
      await s.agent.get(path+'/rows?view=reports').expect(403);
      expect((await s.agent.get(path).query({metadataOnly:'1'})).body).toMatchObject({canReport:false,delegated:true});
      const mine=await s.agent.get(path+'/rows?view=personal').expect(200);
      expect(mine.text).toContain('personal');
      expect(mine.text).not.toContain('istanbul-item');
    }finally{await s.close();}
  });

  it('Saeed reads Beirut and Istanbul in the legacy table and filter metadata but has no write authority',async()=>{
    const s=await fixture();
    try{
      s.grant();
      const account=s.db.getRow('users',s.manager.id);
      const before=s.db.listCollection('workLogEntries');
      const result=await s.agent.get(path).query({...day,includeRows:'0'}).expect(200);
      expect(result.body.report.totals).toMatchObject({total:3,approved:2,pending:1,counted:2});
      expect(result.body.reportStations).toEqual([{id:'beirut',name:'بيروت'},{id:'istanbul',name:'إسطنبول'}]);
      expect(result.body.reportDepartments).toEqual([{departmentId:'desk',name:'التحرير'}]);
      expect(result.body.reportEmployees).toEqual(expect.arrayContaining([{employeeId:'moved',name:'recorded-moved'}]));
      const scoped=await s.agent.get(path+'/rows').query({view:'reports',...day}).expect(200);
      expect(scoped.body.pagination.total).toBe(3);
      expect(scoped.body.items.map((item:{entry:{id:string}})=>item.entry.id).sort()).toEqual(['beirut-item','historical','istanbul-item']);
      expect(scoped.body.pending).toBe(0);
      for(const response of [result,scoped]){
        expect(response.text).not.toMatch(/current-moved|current-ps|gaza-item|former-station|another-department|PRIVATE-MANAGER-FIELD/);
      }
      for(const row of scoped.body.items){
        expect(row.entry).toMatchObject({canApprove:false,canReturn:false,canReview:false,canCorrect:false,canChange:false});
      }
      const filter=await s.agent.get(path+'/rows').query({view:'reports',stationId:'istanbul',employeeId:'moved',...day}).expect(200);
      expect(filter.body).toMatchObject({pagination:{total:1},items:[{entry:{id:'historical'}}]});
      await s.agent.get(path+'/rows').query({view:'reports',stationId:'gaza'}).expect(403);
      await s.agent.get(path).query({departmentId:'other',includeRows:'0'}).expect(403);
      await s.agent.get(path).query({stationId:'gaza',includeRows:'0'}).expect(403);
      for(const id of ['gaza-item','former-station','no-site','another-department','personal']){
        const hidden=await s.agent.get(path+'/rows').query({view:'reports',entryId:id}).expect(200);
        expect(hidden.body.items).toEqual([]);
      }
      const check=(employeeId:string)=>s.admin.get(path+'/scope-check').query({employeeId,managerId:s.manager.id});
      expect((await check('lb').expect(200)).body.result).toBe('oversight');
      expect((await check('tr').expect(200)).body.result).toBe('oversight');
      expect((await check('ps').expect(200)).body.result).toBe('outside');
      for(const status of ['approved','returned']){
        await s.agent.post(path+'/entries/beirut-item/review').set(headers).send({status,note:'تعليق'}).expect(404);
      }
      await s.agent.get(path+'/entries/beirut-item/correction').expect(404);
      await s.agent.get(path+'/assignments?view=team').expect(403);
      await s.agent.post(path+'/report/excel').set(headers).send({filters:day}).expect(403);
      expect(s.db.listCollection('workLogEntries')).toEqual(before);
      expect(s.db.getRow('users',s.manager.id)).toEqual(account);
    }finally{await s.close();}
  });
  it('applies the selected scope to a broader station manager and keeps direct approval rights separate',async()=>{
    const s=await fixture();
    try{
      s.update({role:'STATION_MANAGER',customPermissions:[...permissions,'reports.export']});
      const delegated=()=>workLogReportDelegation(s.db,s.actor());
      expect(delegated()).toBeUndefined();
      expect((await s.agent.get(path+'/rows?view=reports&stationId=gaza').expect(200)).body.pagination.total).toBeGreaterThan(0);
      s.grant({stations:['beirut'],exportable:false});
      expect(delegated()).toBe(true);
      const rows=await s.agent.get(path+'/rows').query({view:'reports',...day}).expect(200);
      expect(rows.body.items).toMatchObject([{entry:{id:'beirut-item',canReview:true,canApprove:true}}]);
      const team=await s.agent.get(path+'/assignments?view=team').expect(200);
      expect(team.body.data.members.map((m:{id:string})=>m.id)).toEqual(['lb']);
      expect(team.text).not.toMatch(/current-ps|current-tr|current-moved/);
      s.grant({enabled:false});
      expect(delegated()).toBe(false);
      await s.agent.get(path+'/assignments?view=team').expect(403);
      await s.agent.get(path+'/rows?view=reports').expect(403);
      expect((await s.agent.get(path+'?metadataOnly=1').expect(200)).body.canReport).toBe(false);
    }finally{await s.close();}
  });
  it('requires current management permission, work log visibility, membership and task module at the record station',async()=>{
    const s=await fixture();
    try{
      s.grant();
      const hint=()=>workLogReportDelegation(s.db,s.actor());
      for(const changes of [
        {customPermissions:['tasks.view','workLog.view','!reports.view_admin','reports.export']},
        {customPermissions:['tasks.view','reports.view_admin','!workLog.view']},
        {customPermissions:[...permissions,'work.assigned_only','!tasks.create_assign','!cards.manage']},
        {stationScopeIds:['gaza']},{departmentId:'other'},
      ]){
        s.update(changes);
        expect(hint(),JSON.stringify(changes)).toBe(false);
        await s.agent.get(path+'/rows?view=reports').expect(403);
      }
      s.update({stationScopeIds:['beirut']});
      expect(hint()).toBe(true);
      const selected=await s.agent.get(path).query({includeRows:'0'}).expect(200);
      expect(selected.body.reportStations).toEqual([{id:'beirut',name:'بيروت'}]);
      await s.agent.get(path+'/rows?view=reports&stationId=istanbul').expect(403);
      const current=s.db.getRow('settings','singleton')!;
      s.db.writeRow('settings','singleton',{...current.d,moduleAccess:{tasks:{mode:'everyone',
        scopes:[{stationId:'beirut',mode:'selected',audiences:[{userIds:['lb']}]}]}}},current.p,null);
      await s.agent.get(path+'/rows?view=reports').expect(403);
    }finally{await s.close();}
  });

  it('bounds personal links, reference labels and assignment steps independently of the account’s operational reach',async()=>{
    const s=await fixture();
    try{
      s.update({role:'STATION_MANAGER',customPermissions:[...permissions,'reports.export']});
      const current=s.db.getRow('workLogEntries','beirut-item')!;
      const stationField={id:'station',kind:'reference',referenceKind:'station',label:'الموقع'};
      s.db.writeRow('workLogEntries',current.id,{...current.d,
        templateSnapshot:{...current.d.templateSnapshot,fields:[...current.d.templateSnapshot.fields,stationField]},
        values:{...current.d.values,station:'gaza'},referenceLabels:{station:'PRIVATE-CROSS-STATION'}},current.p,null);
      for(const stationId of ['beirut','istanbul','gaza']){
        const task={id:'task-'+stationId,assigneeId:'lb',title:'task-'+stationId,departmentId:'desk',stationId,status:'IN_PROGRESS'};
        s.db.writeRow('tasks',task.id,task,1,null);
      }
      const card={id:'steps',title:'تغطية',ownerStationId:'beirut',status:'OPEN',steps:
        ['beirut','istanbul','gaza'].map(stationId=>({id:stationId,title:'step-'+stationId,stationId,departmentId:'desk',
          assigneeId:'lb',status:'IN_PROGRESS'}))};
      s.db.writeRow('productionCards',card.id,card,1,null);
      s.grant({stations:['beirut']});
      const detail=await s.agent.get(path+'/rows?view=reports&entryId=beirut-item').expect(200);
      expect(detail.text).not.toMatch(/PRIVATE-CROSS-STATION|gaza/);
      const response=await s.agent.get(path+'/assignments?view=team').expect(200);
      expect(response.body.data.items.map((item:{id:string})=>item.id).sort()).toEqual(['steps:beirut','task-beirut']);
      expect(response.text).not.toMatch(/step-gaza|task-gaza|step-istanbul|task-istanbul/);
      s.grant({stations:['beirut'],covered:['tasks','workLog'],sources:['workLog']});
      await s.agent.get(path+'/assignments?view=team').expect(403);
      expect((await s.agent.get(path+'?metadataOnly=1').expect(200)).body).toMatchObject({canReport:true,canViewAssignments:false});
      s.grant({stations:['beirut'],covered:['tasks'],sources:[],enabled:false});
      expect(workLogReportDelegation(s.db,s.actor())).toBeUndefined();
      await s.agent.get(path+'/assignments?view=team').expect(403);
      await s.agent.get(path+'/assignments?view=personal').expect(200);
    }finally{await s.close();}
  });
});
