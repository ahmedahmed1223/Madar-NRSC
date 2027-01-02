import { expect,it } from 'vitest';
import { createTestServer,loginAgent } from '../helpers';
const endpoint='/api/v1/work-projects';
const header=['X-NRCS-Client','web'] as const;
it('creates a single linked task in its allowed project stage with the canonical workflow',async()=>{
 const {app,db,close}=await createTestServer();
 try{
  const settings=db.getRow('settings','singleton')!;
  db.writeRow('settings','singleton',{...settings.d,taskWorkflow:{...settings.d.taskWorkflow,requireReview:true},stations:[{id:'gaza',name:'غزة',linkedIds:[]}]},settings.p,null);
  const admin=await loginAgent(app,'admin@akhbar.tv'),staff=await loginAgent(app,'editor@akhbar.tv');
  const project=(await admin.post(endpoint).set(...header).send({name:'المشروع',goal:'',stationId:'gaza',ownerId:'usr-1',memberIds:[],status:'ACTIVE',type:'GENERAL',startsOn:'2026-01-01',endsOn:'2027-01-01'}).expect(201)).body;
  const path=endpoint+'/'+project.id+'/tasks';
  const req={revision:project.revision,idempotencyKey:'218203bd-9ccb-42cb-966d-eb723035c449',title:'مهمة الاختبار',status:'IN_PROGRESS',priority:'NORMAL'};
  const post=(patch:object={})=>admin.post(path).set(...header).send({...req,...patch});
  await staff.post(path).set(...header).send(req).expect(403);
  await post({assigneeId:'outside'}).expect(422);
  await post({status:'COMPLETED'}).expect(422);
  await post({revision:100}).expect(409);
  const taskCount=()=>db.listCollection('tasks').filter(t=>t.d.title===req.title).length;
  expect(taskCount()).toBe(0);
  const result=(await post().expect(201)).body;
  expect(result.tasks).toHaveLength(1);
  expect(result.tasks[0].status).toBe('IN_PROGRESS');
  await post().expect(200);
  await post({title:'تغيير غير مقبول'}).expect(409);
  expect(taskCount()).toBe(1);
  const revision=result.project.revision;
  await admin.patch(endpoint+'/'+project.id).set(...header).send({revision,status:'ARCHIVED'}).expect(200);
  await post({revision:revision+1,idempotencyKey:'218203bd-9ccb-42cb-966d-eb723035c450'}).expect(422);
  expect(taskCount()).toBe(1);
 }finally{await close();}
});
it('scopes type settings to administrators, rejects stale edits and preserves retired projects', async()=>{
 const {app,db,close}=await createTestServer();
 try {
  const settings=db.getRow('settings','singleton')!;
  db.writeRow('settings','singleton',{...settings.d,stations:[{id:'gaza',name:'غزة',linkedIds:[]}]},settings.p,null);
  const admin=await loginAgent(app,'admin@akhbar.tv'),staff=await loginAgent(app,'editor@akhbar.tv');
  const path=endpoint+'/settings/types';
  const original=(await admin.get(path).expect(200)).body;
  expect(original.items).toHaveLength(5);
  const custom={id:'custom-8102476b-9cb5-44cb-aa30-ea08a6c4d8fb',name:'تغطية',template:'EDITORIAL',enabled:true};
  const input={revision:original.revision,items:[custom,...original.items]};
  await staff.get(path).expect(403);
  await staff.put(path).set(...header).send(input).expect(403);
  const save=(body:object)=>admin.put(path).set(...header).send(body);
  await save({...input,items:input.items.map(t=>({...t,enabled:false}))}).expect(400);
  await save({...input,items:[...original.items,{...custom,name:' عام '}]}).expect(400);
  const created=(await save(input).expect(200)).body;
  await save(input).expect(409);
  const draft={name:'متابعة',goal:'',stationId:'gaza',ownerId:'usr-1',memberIds:[],status:'ACTIVE',type:custom.id,startsOn:'2026-01-01',endsOn:'2027-01-01'};
  const project=(await admin.post(endpoint).set(...header).send(draft).expect(201)).body;
  expect(project.columns[0].label).toBe('أفكار وتكليف');
  await save({revision:created.revision,items:original.items}).expect(400);
  await save({revision:created.revision,items:[...original.items,{...custom,name:'تغطيات',enabled:false}]}).expect(200);
  await admin.post(endpoint).set(...header).send(draft).expect(422);
  await admin.post(endpoint).set(...header).send({...draft,type:'custom-8102476b-9cb5-44cb-aa30-ea08a6c4d8fc'}).expect(422);
  const updated=(await admin.patch(endpoint+'/'+project.id).set(...header).send({type:custom.id,name:'متابعة جديدة',revision:project.revision}).expect(200)).body;
  expect(updated.columns).toEqual(project.columns);
  const list=(await admin.get(endpoint).query({type:custom.id}).expect(200)).body;
  expect(list.types.at(-1).name).toBe('تغطيات');
  expect(list.items.map((p:{id:string})=>p.id)).toEqual([project.id]);
  expect((await admin.get(endpoint).query({type:'GENERAL'}).expect(200)).body.items).toEqual([]);
 } finally {await close();}
});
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
