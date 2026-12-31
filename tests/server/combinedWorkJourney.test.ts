import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { departmentsOf } from '../../src/shared/departments';
import { buildWorkCalendar } from '../../src/shared/workCalendar';
import { templateColumns } from '../../src/shared/workProjects';
import { isMyTask, taskStatusChoices } from '../../src/services/taskBoard';

it('dispatches one reviewed private request into the same scoped project, tasks and calendar record', async () => {
  const s = await createTestServer();
  try {
    const { db, app } = s;
    const settings = db.getRow('settings','singleton')!;
    db.writeRow('settings','singleton',{
      ...settings.d, stations:[{id:'gaza',name:'غزة',linkedIds:[]},{id:'beirut',name:'بيروت',linkedIds:[]}],
      departments:departmentsOf(settings.d), taskWorkflow:{...settings.d.taskWorkflow,requireReview:true},
    },settings.p,null);
    const setMember = (id:string, patch:object) => {
      const old=db.getRow('users',id)!; db.writeRow('users',id,{...old.d,...patch},old.p,null);
    };
    setMember('usr-1',{stationId:'gaza',departmentId:'administration'});
    setMember('usr-3',{stationId:'gaza'});
    setMember('usr-7',{stationId:'gaza',departmentId:'montage',customPermissions:['projects.view']});
    setMember('usr-6',{stationId:'beirut',stationScopeIds:['beirut'],customPermissions:['projects.view']});
    const manager=await loginAgent(app,'admin@akhbar.tv');
    const requester=await loginAgent(app,'journalist@akhbar.tv');
    const assignee=await loginAgent(app,db.getRow('users','usr-7')!.d.email);
    const outsider=await loginAgent(app,db.getRow('users','usr-6')!.d.email);
    for(const agent of [manager,requester,assignee,outsider])agent.set('X-NRCS-Client','web');
    const admin='/api/v1/administrative-requests', projects='/api/v1/work-projects';
    await manager.post(admin+'/categories').send({id:'qa-visit',name:'زيارة اختبارية',stationId:'gaza',departmentId:'administration',reviewerId:'usr-1',enabled:true}).expect(200);
    const secret='تفاصيل طلب اختبارية خاصة لا تذهب إلى السجلات المشتركة';
    const request=(await requester.post(admin).send({id:'combined-private',categoryId:'qa-visit',details:secret}).expect(200)).body.item;
    const approved=(await manager.post(admin+'/'+request.id+'/review').send({version:request.version,decision:'APPROVED',reason:'قرار تجريبي'}).expect(200)).body.item;
    const dispatch={version:approved.version,recipientId:'usr-7',brief:'ملخص تنفيذ مستقل'};
    const first=(await manager.post(admin+'/'+request.id+'/dispatch').send(dispatch).expect(200)).body.item;
    const again=(await manager.post(admin+'/'+request.id+'/dispatch').send(dispatch).expect(200)).body.item;
    expect(first.taskId).toBe(again.taskId);
    expect(db.listCollection('tasks').filter(row=>row.id===first.taskId)).toHaveLength(1);
    const taskId=first.taskId as string;
    const create={name:'مشروع اختبار متكامل',goal:'تنسيق الاختبار',stationId:'gaza',ownerId:'usr-1',memberIds:['usr-7'],status:'ACTIVE',type:'ADMINISTRATIVE',startsOn:'2026-12-30',endsOn:'2027-01-30',columns:templateColumns('ADMINISTRATIVE')};
    const project=(await manager.post(projects).send(create).expect(201)).body;
    await manager.post(projects+'/'+project.id+'/links').send({revision:project.revision,ref:{kind:'requests',id:request.id}}).expect(404);
    const linked=(await manager.post(projects+'/'+project.id+'/links').send({revision:project.revision,ref:{kind:'tasks',id:taskId}}).expect(200)).body;
    expect(linked.metrics.visible).toBe(1);
    expect(linked.tasks.map((row:any)=>row.id)).toEqual([taskId]);
    await outsider.get(projects+'/'+project.id).expect(404);
    const visible=()=>assignee.get(projects+'/'+project.id).expect(200);
    expect((await visible()).body.tasks.map((row:any)=>row.id)).toEqual([taskId]);
    const write=async(agent:typeof manager, patch:object)=>{
      const task=db.getRow('tasks',taskId)!;
      return (await agent.post('/api/v1/data/sync').send({ops:[{c:'tasks',id:taskId,op:'upsert',baseV:task.v,d:{...task.d,...patch}}]}).expect(200)).body.results[0];
    };
    // A real manager separately assigns a deadline using canonical task editing.
    expect((await write(manager,{dueDate:'2027-01-07T12:00:00.000Z'})).ok).toBe(true);
    const employeeData=(await assignee.get('/api/v1/data').expect(200)).body.collections;
    const personal=employeeData.tasks.map((row:any)=>row.d);
    expect(personal.filter((row:any)=>row.id===taskId&&isMyTask(row,'usr-7'))).toHaveLength(1);
    expect(taskStatusChoices('IN_PROGRESS',{requireReview:true},false).some(option=>option.value==='COMPLETED')).toBe(false);
    const events=buildWorkCalendar({tasks:personal,personalTasks:[],cards:[],requests:[],roster:[],bookings:[]},{
      userId:'usr-7',assignedOnly:false,scope:'personal',canOpen:kind=>kind==='tasks',
    });
    expect(events.filter(row=>row.id==='task:'+taskId)).toMatchObject([{path:'/tasks/'+taskId,status:'TODO'}]);
    const production=(await manager.get('/api/v1/production-center').query({kind:'tasks',q:'تكليف إداري'}).expect(200)).body;
    expect(production.items.filter((row:any)=>row.ref.id===taskId)).toHaveLength(1);
    expect(JSON.stringify(production)).not.toContain(secret);
    expect(JSON.stringify(employeeData)).not.toContain(secret);
    expect((await write(assignee,{status:'IN_PROGRESS'})).ok).toBe(true);
    expect((await write(assignee,{status:'COMPLETED'})).ok).toBe(false);
    expect((await write(manager,{status:'COMPLETED'})).ok).toBe(false);
    expect((await write(assignee,{status:'IN_REVIEW'})).ok).toBe(true);
    expect((await write(assignee,{status:'COMPLETED'})).ok).toBe(false);
    expect((await write(manager,{status:'COMPLETED'})).ok).toBe(true);
    const completed=(await visible()).body;
    expect(completed.tasks).toMatchObject([{id:taskId,status:'COMPLETED'}]);
    expect(completed.metrics).toMatchObject({visible:1,completed:1,partial:false});
    const later=(await manager.post(projects).send({...create,name:'مشروع بقالب مختلف',columns:templateColumns('TECHNICAL')}).expect(201)).body;
    expect(later.columns).toEqual(templateColumns('TECHNICAL'));
    expect((await manager.get(projects+'/'+project.id).expect(200)).body.project.columns).toEqual(templateColumns('ADMINISTRATIVE'));
    expect(db.getRow('tasks',taskId)?.d.status).toBe('COMPLETED');
    expect(db.listCollection('tasks').filter(row=>row.id===taskId)).toHaveLength(1);
    expect((await manager.get(admin).expect(200)).body.items.find((row:any)=>row.id===request.id).taskStatus).toBe('COMPLETED');
  } finally { s.close(); }
});
