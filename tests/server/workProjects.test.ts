import { expect,it } from 'vitest';
import { createTestServer,loginAgent } from '../helpers';
const endpoint='/api/v1/work-projects';
const header=['X-NRCS-Client','web'] as const;
it('preserves canonical tasks across projects and hides records after source revocation',async()=>{
 const server=await createTestServer();
 try {
  const {db,app}=server;
  const settings=db.getRow('settings','singleton')!;
  db.writeRow('settings','singleton',{...settings.d,stations:[{id:'gaza',name:'غزة',linkedIds:[]},{id:'beirut',name:'بيروت',linkedIds:[]}]},settings.p,null);
  const employee=db.getRow('users','usr-3')!;
  db.writeRow('users','usr-3',{...employee.d,stationId:'gaza',stationScopeIds:['gaza'],customPermissions:['projects.view','tasks.view']},employee.p,null);
  const admin=await loginAgent(app,'admin@akhbar.tv'),user=await loginAgent(app,employee.d.email);
  const draft={name:'مشروع تجريبي',goal:'تنسيق العمل',stationId:'gaza',ownerId:'usr-1',memberIds:['usr-3'],status:'ACTIVE',type:'GENERAL',startsOn:'2026-01-01',endsOn:'2027-01-01'};
  const first=(await admin.post(endpoint).set(...header).send(draft).expect(201)).body;
  const manager=db.getRow('users','usr-2')!;
  db.writeRow('users',manager.id,{...manager.d,role:'STATION_MANAGER',stationId:'gaza',stationScopeIds:['gaza'],customPermissions:['projects.view','!projects.manage']},manager.p,null);
  const readOnly=await loginAgent(app,manager.d.email);
  const second=(await admin.post(endpoint).set(...header).send({...draft,name:'مشروع آخر',memberIds:[]}).expect(201)).body;
  await user.get(endpoint+'/'+second.id).expect(404);
  expect((await readOnly.get(endpoint+'/'+second.id).expect(200)).body.project.canManage).toBe(false);
  await readOnly.patch(endpoint+'/'+second.id).set(...header).send({revision:second.revision,name:'غير مسموح'}).expect(403);
  await user.patch(endpoint+'/'+first.id).set(...header).send({revision:first.revision,name:'ممنوع'}).expect(403);
  db.writeRow('tasks','project-task',{id:'project-task',title:'المهمة الأصلية',status:'TODO',priority:'NORMAL',stationId:'gaza',assigneeId:'usr-3'},0,null);
  const link={kind:'tasks',id:'project-task'};
  await admin.post(endpoint+'/'+first.id+'/links').set(...header).send({revision:first.revision,ref:link}).expect(200);
  await admin.post(endpoint+'/'+second.id+'/links').set(...header).send({revision:second.revision,ref:link}).expect(200);
  const detail=(await user.get(endpoint+'/'+first.id).expect(200)).body;
  expect(detail.tasks.map((t:any)=>t.id)).toEqual(['project-task']);
  expect(detail.metrics.visible).toBe(1);
  expect((await user.get(endpoint).expect(200)).body.items.map((p:any)=>p.id)).toEqual([first.id]);
  await admin.patch(endpoint+'/'+first.id).set(...header).send({revision:first.revision,status:'ARCHIVED'}).expect(409);
  await admin.patch(endpoint+'/'+first.id).set(...header).send({revision:detail.project.revision,status:'ARCHIVED'}).expect(200);
  expect(db.getRow('tasks','project-task')?.d.status).toBe('TODO');
  const row=db.getRow('tasks','project-task')!;
  db.writeRow('tasks','project-task',{...row.d,assigneeId:'usr-1',stationId:'beirut'},row.p,null);
  const hidden=(await user.get(endpoint+'/'+first.id).expect(200)).body;
  expect(hidden.tasks).toEqual([]);expect(hidden.metrics.partial).toBe(true);
 } finally{server.close();}
});
it('replays create/link without duplicating, validates semantic columns and exact reorder',async()=>{
 const server=await createTestServer();
 try{
  const {db,app}=server;const admin=await loginAgent(app,'admin@akhbar.tv');
  const draft={name:'مشروع الترتيب',goal:'اختبار',stationId:'gaza',ownerId:'usr-1',memberIds:[],status:'ACTIVE',type:'TRAINING',startsOn:'2026-01-01',endsOn:'2027-01-01',idempotencyKey:'99876ac1-7f8b-4d53-bdfc-b8cafe463e7a'};
  const p=(await admin.post(endpoint).set(...header).send(draft).expect(201)).body;
  expect((await admin.post(endpoint).set(...header).send(draft).expect(201)).body.id).toBe(p.id);
  for(const id of ['project-t1','project-t2'])db.writeRow('tasks',id,{id,title:id,status:'TODO',priority:'NORMAL',assigneeId:'usr-1'},0,null);
  const one={kind:'tasks',id:'project-t1'},two={kind:'tasks',id:'project-t2'};
  const a=(await admin.post(endpoint+'/'+p.id+'/links').set(...header).send({revision:p.revision,ref:one}).expect(200)).body;
  expect((await admin.post(endpoint+'/'+p.id+'/links').set(...header).send({revision:p.revision,ref:one}).expect(200)).body.project.revision).toBe(a.project.revision);
  const b=(await admin.post(endpoint+'/'+p.id+'/links').set(...header).send({revision:a.project.revision,ref:two}).expect(200)).body;
  const c=(await admin.put(endpoint+'/'+p.id+'/order').set(...header).send({revision:b.project.revision,refs:[two,one]}).expect(200)).body;
  expect(c.tasks.map((t:any)=>t.id)).toEqual(['project-t2','project-t1']);
  await admin.put(endpoint+'/'+p.id+'/order').set(...header).send({revision:c.project.revision,refs:[one,one]}).expect(422);
  await admin.patch(endpoint+'/'+p.id).set(...header).send({revision:c.project.revision,columns:Array.from({length:6},()=>({status:'TODO',label:'duplicate'}))}).expect(400);
  expect(db.getRow('tasks','project-t1')?.d.status).toBe('TODO');
 }finally{server.close();}
});
it('does not disclose a reassigned project to its former creator on an idempotent retry',async()=>{
 const server=await createTestServer();
 try{
  const {db,app}=server;
  const settings=db.getRow('settings','singleton')!;
  db.writeRow('settings','singleton',{...settings.d,stations:[{id:'gaza',name:'غزة',linkedIds:[]},{id:'beirut',name:'بيروت',linkedIds:[]}]},settings.p,null);
  const employee=db.getRow('users','usr-3')!;
  db.writeRow('users',employee.id,{...employee.d,stationId:'gaza',stationScopeIds:['gaza'],customPermissions:['projects.view','projects.manage']},employee.p,null);
  const creator=await loginAgent(app,employee.d.email),admin=await loginAgent(app,'admin@akhbar.tv');
  const draft={name:'مشروع خاص',goal:'اختبار',stationId:'gaza',ownerId:employee.id,memberIds:[],status:'ACTIVE',type:'GENERAL',startsOn:'2026-01-01',endsOn:'2027-01-01',idempotencyKey:'99876ac1-7f8b-4d53-bdfc-b8cafe463e7b'};
  const p=(await creator.post(endpoint).set(...header).send(draft).expect(201)).body;
  expect((await creator.post(endpoint).set(...header).send(draft).expect(201)).body.id).toBe(p.id);
  await admin.patch(endpoint+'/'+p.id).set(...header).send({revision:p.revision,stationId:'beirut',ownerId:'usr-1',name:'عنوان خاص بعد النقل'}).expect(200);
  await creator.get(endpoint+'/'+p.id).expect(404);
  const denied=await creator.post(endpoint).set(...header).send(draft).expect(404);
  expect(JSON.stringify(denied.body)).not.toContain('عنوان خاص بعد النقل');
  expect((await admin.get(endpoint+'/'+p.id).expect(200)).body.project.name).toBe('عنوان خاص بعد النقل');
 }finally{server.close();}
});
