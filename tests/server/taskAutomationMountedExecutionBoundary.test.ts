import { randomUUID } from 'node:crypto';
import type request from 'supertest';
import { expect,it,vi } from 'vitest';
import { createTestServer,loginAgent } from '../helpers';
import { taskRuleDraftScopeHeader } from '../../src/shared/taskRuleDraftScope';

const web={'X-NRCS-Client':'web'};
const drafts='/api/v1/task-rule-drafts';
const rules='/api/v1/task-rules';
const escalation={event:'task.blocked',conditions:[],actions:['department_escalation']};
const reminder={...escalation,actions:['assignee_reminder']};
const post=(actor:request.Agent,path:string,data:object,scope?:string)=>{
  const call=actor.post(path).set(web);
  if(scope)call.set(taskRuleDraftScopeHeader,scope);
  return call.send(data);
};

it('keeps the mounted draft and preview boundary inert even around a real canonical blocked-task event',async()=>{
  // This mounted boundary fixture must never inherit a test database URL.
  const fixture=await createTestServer({DATABASE_ENGINE:'sqlite',EXPERIMENTAL_TASK_BLOCKED_LEDGER:'true',
    WIRE_POLL_MINUTES:'0',NOTIFY_DELIVERY_SECONDS:'0',STORAGE_SYNC_SECONDS:'0'});
  const {app,db}=fixture;
  const outbound=vi.fn(()=>{throw new Error('Automation boundary fixture must not make external requests');});
  vi.stubGlobal('fetch',outbound);
  try {
    expect(db.engine).toBe('sqlite');
    const adminRow=db.getRow('users','usr-1')!;
    db.writeRow('users',adminRow.id,{...adminRow.d,stationId:'gaza'},adminRow.p,null);
    const admin=await loginAgent(app,'admin@akhbar.tv');
    const colleague=await loginAgent(app,'producer@akhbar.tv');
    const draftId=randomUUID(), path=drafts+'/'+draftId, taskId='mounted-boundary-'+randomUUID();
    const actorScope=(await admin.get(drafts+'/scope').expect(200)).body.scope;
    const header=encodeURIComponent(JSON.stringify(actorScope));
    const source={id:taskId,status:'TODO',title:'مهمة تدريب مصطنعة',priority:'NORMAL',stationId:'gaza',departmentId:'newsroom'};
    const saveTask=async (d:typeof source & {blockedReason?:string},baseV:number)=>{
      const response=await post(admin,'/api/v1/data/sync',{ops:[{c:'tasks',op:'upsert',id:taskId,d,baseV,requestId:randomUUID()}]}).expect(200);
      expect(response.body.results[0]).toMatchObject({ok:true,row:{id:taskId,d:{status:d.status}}});
      return db.getRow('tasks',taskId)!;
    };
    const initial=await saveTask(source,0);
    const before={
      notices:db.listCollection('notifications'),
      broadcast:[db.listCollection('onAir'),db.listCollection('offlineAirSessions'),db.listCollection('broadcastState')],
    };
    const effects=()=>({
      audits:db.listCollection('auditLogs').filter(row=>['TASK_AUTOMATION_ESCALATION_AUDIT','AUTOMATION_REHEARSAL_RETRY'].includes(String(row.d.actionType))),
      metadata:['task_rule_pilot_receipt:v1:','task_automation_outbox:v1:','task_rule_source_dispatch:v1:','task_rule_internal_drain:v1:']
        .flatMap(prefix=>db.listMetadataWithPrefix(prefix)),
      notices:db.listCollection('notifications'),
      broadcast:[db.listCollection('onAir'),db.listCollection('offlineAirSessions'),db.listCollection('broadcastState')],
    });
    const version=(expectedRevision:number,rule:object)=>({expectedRevision,rule,requestId:randomUUID()});
    const first=version(0,escalation);
    const save=(data:object)=>post(admin,path+'/versions',data,header);
    const entry=(await save(first).expect(200)).body;
    expect(entry).toMatchObject({executionEnabled:false,version:{revision:1,rule:escalation}});
    expect((await save(first).expect(200)).body).toEqual(entry);
    await save(version(1,reminder)).expect(200);
    const restore={expectedRevision:2,fromRevision:1,requestId:randomUUID()};
    const restored=(await post(admin,path+'/restore',restore,header).expect(200)).body;
    expect(restored).toMatchObject({executionEnabled:false,version:{revision:3,fromRevision:1,rule:escalation}});
    expect((await post(admin,path+'/restore',restore,header).expect(200)).body).toEqual(restored);
    expect((await post(admin,path+'/preview',{revision:3,taskId},header).expect(200)).body.result.status).toBe('blocked');

    const beforeEvent=db.currentRev();
    const blocked=await saveTask({...source,status:'BLOCKED',blockedReason:'سبب تدريبي اصطناعي'},initial.v);
    const sourceEvent=db.getTaskBlockedTransition(beforeEvent+1);
    expect(sourceEvent).toMatchObject({taskId,taskVersion:blocked.v,actorId:adminRow.id,stationId:'gaza'});
    const preview={revision:3,taskId};
    const witnessed=(await post(admin,path+'/preview',preview,header).expect(200)).body;
    expect(witnessed).toMatchObject({mode:'preview',executionEnabled:false,taskVersion:blocked.v,
      result:{status:'matched',effects:[{kind:'department_escalation',departmentId:'newsroom'}]}});
    expect((await post(admin,rules+'/preview',{taskId,rule:escalation}).expect(200)).body)
      .toMatchObject({mode:'preview',result:witnessed.result});

    // Fully authorized for preview, with a genuine event, but no saved rule constitutes execution consent.
    const deniedInput={...preview,eventId:beforeEvent+1,execute:true,approvalId:randomUUID()};
    for(const control of [path+'/execute',path+'/activate',rules+'/execute']){
      await post(admin,control,deniedInput,header).expect(404);
    }
    await post(admin,path+'/preview',deniedInput,header).expect(400);
    await save({...version(3,escalation),executionEnabled:true,approvalId:randomUUID()}).expect(400);
    await post(colleague,path+'/preview',preview).expect(404);
    const history=(await admin.get(path).expect(200)).body;
    expect(history.versions.map((row:{revision:number})=>row.revision)).toEqual([1,2,3]);
    expect(db.getRow('tasks',taskId)).toEqual(blocked);
    expect(db.getTaskBlockedTransition(beforeEvent+1)).toEqual(sourceEvent);
    expect(effects()).toEqual({...before,audits:[],metadata:[]});
    const settings=db.getRow('settings','singleton')!;
    db.writeRow('settings',settings.id,{...settings.d,moduleAccess:{tasks:{mode:'disabled'}}},settings.p,null);
    await post(admin,path+'/preview',preview,header).expect(403);
    await post(admin,path+'/restore',restore,header).expect(403);
    expect(db.getRow('tasks',taskId)).toEqual(blocked);
    expect(effects()).toEqual({...before,audits:[],metadata:[]});
    expect(outbound).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    fixture.close();
  }
});
