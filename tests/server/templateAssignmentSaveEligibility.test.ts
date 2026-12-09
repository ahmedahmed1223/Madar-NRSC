import type request from 'supertest';
import { expect,it } from 'vitest';
import { createTestServer,loginAgent } from '../helpers';
import { recommendAssignment } from '../../src/shared/assignmentRecommendations';
import type { RosterEntry } from '../../src/shared/roster';
import type { TemplateStep } from '../../src/shared/workflowTemplates';

const web={'X-NRCS-Client':'web'};
const stationId='gaza', departmentId='newsroom', receiver='usr-3';
const templateId='t05-scheduled-selection';
const step:TemplateStep={id:'edit',type:'edit',complexity:1,rule:{kind:'ROLE',role:'JOURNALIST'}};
const sync=async (agent:request.Agent,c:string,id:string,d:object,baseV?:number)=>
  (await agent.post('/api/v1/data/sync').set(web).send({ops:[{c,id,op:'upsert',d:{...d,id},baseV}]}).expect(200)).body.results[0];

it('revalidates an appointment-bound candidate when the delegation changes between preview and canonical save',async()=>{
  const fixture=await createTestServer({DATABASE_ENGINE:'sqlite',WIRE_POLL_MINUTES:'0',NOTIFY_DELIVERY_SECONDS:'0',STORAGE_SYNC_SECONDS:'0'});
  const {app,db}=fixture;
  try{
    expect(db.engine).toBe('sqlite');
    const now=Date.now();
    const noon=new Date(now+3*86_400_000); noon.setUTCHours(12,0,0,0);
    const at=noon.getTime(), dueAt=new Date(at-24*3_600_000).toISOString(), airAt=noon.toISOString();
    const settings=db.getRow('settings','singleton')!;
    db.writeRow('settings',settings.id,{...settings.d,defaultTimezone:'UTC'},settings.p,null);
    const changes=(expiry?:string,durable=false)=>{
      const row=db.getRow('users',receiver)!;
      db.writeRow('users',row.id,{...row.d,role:'JOURNALIST',departmentId,stationId,
        workflowRoles:durable?{news:'PREPARER'}:{},workflowDelegations:expiry?{news:{expiresAt:expiry,permissions:['skipOptionalSteps']}}:{}},row.p,null);
    };
    changes(new Date(at+3_600_000).toISOString());
    const rosterId='t05-scheduled-roster';
    const roster=(startTime:string,endTime:string)=>{
      const date=airAt.slice(0,10);
      db.writeRow('roster',rosterId,{id:rosterId,date,userId:receiver,departmentId,stationId,shift:'MORNING',startTime,endTime},0,null);
    };
    roster('09:00','14:00');
    const show=(when=at)=>{
      const current=db.getRow('users',receiver)!.d;
      return recommendAssignment(step,[{...current,name:current.fullName}],{
        stations:new Set([stationId]),stationId,track:'news',canReceive:()=>true,singleDepartmentStation:()=>stationId,
        roster:db.listCollection('roster').map(row=>row.d as RosterEntry),zone:'UTC',now,at:when,
      });
    };
    const admin=await loginAgent(app,'admin@akhbar.tv');
    expect(await sync(admin,'workflowTemplates',templateId,{kind:'NEWS',track:'news',priority:'NORMAL',name:'قالب اختبار المناوبة',steps:[step]}))
      .toMatchObject({ok:true});
    const card=(overrides:Record<string,unknown>={})=>({status:'OPEN',title:'تكليف من قالب تجريبي',kind:'NEWS',priority:'NORMAL',
      templateId,stationId,dueAt,airAt,steps:[{id:'t05-selected-step',type:'edit',status:'TODO',complexity:1,assigneeId:receiver}],
      log:[],...overrides});
    const backupRecipient=db.getRow('users','usr-6')!;
    db.writeRow('users',backupRecipient.id,{...backupRecipient.d,stationId,departmentId,workflowRoles:{news:'PREPARER'}},backupRecipient.p,null);
    expect(await sync(admin,'productionCards','t05-reassignment',card({
      steps:[{id:'t05-selected-step',type:'edit',status:'TODO',complexity:1,assigneeId:backupRecipient.id}],
    }))).toMatchObject({ok:true});
    const reassign=db.getRow('productionCards','t05-reassignment')!;
    const reassignPayload={...reassign.d,steps:[{...reassign.d.steps[0],assigneeId:receiver}]};
    expect(show()).toEqual([expect.objectContaining({id:receiver,duty:'on'})]);
    changes(new Date(at-3_600_000).toISOString()); // Still authorized right now and at dueAt, but not at the chosen airAt.
    expect(show()).toEqual([]);
    expect(show(Date.parse(dueAt))).toHaveLength(1);
    const before=db.listCollection('notifications');
    expect(await sync(admin,'productionCards','t05-expired-before-air',card())).toMatchObject({ok:false,code:'FORBIDDEN'});
    expect(db.getRow('productionCards','t05-expired-before-air')).toBeNull();
    const sameOffset=airAt.slice(0,10)+'T14:00:00+02:00';
    expect(Date.parse(sameOffset)).toBe(Date.parse(airAt));
    expect(await sync(admin,'productionCards','t05-expired-before-offset',card({airAt:sameOffset})))
      .toMatchObject({ok:false,code:'FORBIDDEN'});
    expect(await sync(admin,'productionCards',reassign.id,reassignPayload,reassign.v)).toMatchObject({ok:false,code:'FORBIDDEN'});
    expect(db.getRow('productionCards',reassign.id)).toEqual(reassign);
    expect(db.listCollection('notifications')).toEqual(before);
    expect(await sync(admin,'productionCards','t05-valid-through-due',card({airAt:undefined})))
      .toMatchObject({ok:true,row:{d:{steps:[expect.objectContaining({assigneeId:receiver})]}}});

    changes();
    expect(await sync(admin,'productionCards','t05-permission-revoked',card({airAt:undefined})))
      .toMatchObject({ok:false,code:'FORBIDDEN'});
    expect(db.getRow('productionCards','t05-permission-revoked')).toBeNull();
    const existing=db.getRow('productionCards','t05-valid-through-due')!;
    expect(await sync(admin,'productionCards',existing.id,{...existing.d,brief:'توضيح لا يغيّر الإسناد'},existing.v))
      .toMatchObject({ok:true,row:{d:{brief:'توضيح لا يغيّر الإسناد',steps:[expect.objectContaining({assigneeId:receiver})]}}});

    changes(undefined,true);
    const zoneLess=airAt.slice(0,-1);
    for(const [id,invalid] of [
      ['t05-template-version-alone',card({templateId:undefined,templateVersion:1})],
      ['t05-template-version-blank',card({templateId:'',templateVersion:1})],
      ['t05-template-version-spaces',card({templateId:'  ',templateVersion:1})],
      ['t05-ambiguous-air',card({airAt:zoneLess})],
      ['t05-ambiguous-due',card({airAt:undefined,dueAt:zoneLess})],
    ] as const){
      expect.soft(await sync(admin,'productionCards',id,invalid)).toMatchObject({ok:false,code:'FORBIDDEN'});
      expect.soft(db.getRow('productionCards',id)).toBeNull();
    }
    const withOffset=await sync(admin,'productionCards','t05-authorized-offset',card({airAt:sameOffset}));
    const withUtc=await sync(admin,'productionCards','t05-authorized-utc',card());
    for(const result of [withOffset,withUtc]){
      expect(result).toMatchObject({ok:true,row:{d:{steps:[expect.objectContaining({assigneeId:receiver})]}}});
      expect(Date.parse(result.row.d.airAt)).toBe(at);
    }
    expect(await sync(admin,'productionCards',reassign.id,reassignPayload,reassign.v))
      .toMatchObject({ok:true,row:{d:{steps:[expect.objectContaining({assigneeId:receiver})]}}});
    expect(await sync(admin,'productionCards','t05-manual-unchanged',card({templateId:undefined,airAt:zoneLess})))
      .toMatchObject({ok:true});
    roster('06:00','09:00');
    expect(show()).toEqual([expect.objectContaining({id:receiver,duty:'off'})]);
    expect(await sync(admin,'productionCards','t05-manual-off-duty',card()))
      .toMatchObject({ok:true,row:{d:{steps:[expect.objectContaining({assigneeId:receiver})]}}});
  }finally{fixture.close();}
});
