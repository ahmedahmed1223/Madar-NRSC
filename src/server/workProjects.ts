import {randomUUID,createHash} from 'node:crypto';
import {Router} from 'express';
import {z} from 'zod';
import {ENTITY_ID_PATTERN,type CollectionName} from '../shared/collections';
import {PROJECT_COLUMNS,PROJECT_STATUSES,PROJECT_TYPES,type ProjectDraft,type ProjectDetail,type ProjectPage,type ProjectRef,type WorkProject} from '../shared/workProjects';
import {validProductionRef} from '../shared/productionRelations';
import {isTaskClosed,normalizeTaskStatus,taskOverdueMs} from '../shared/taskWorkflow';
import {findDepartmentId} from '../shared/departments';
import {findUserRole} from '../shared/rbac';
import {canOpenScreen} from '../shared/screens';
import {focusScope} from './workFocusScope';
import {canRead,stationBindingVisible} from './policy';
import {relatedReader} from './productionRelations';
import {recordAuditEntry} from './businessAudit';
import {productionCenterScreen} from '../shared/productionCenter';
import {readWorkFocusCatalog} from './workLogFocus';
import type {NewsroomDatabase} from './db';
import type {AuthContext} from './auth';

const prefix='work-project:v1:';
const recordKey=(id:string)=>prefix+'record:'+id;
const memberKey=(user:string,id:string)=>prefix+'member:'+encodeURIComponent(user)+':'+id;
const stationKey=(station:string,id:string)=>prefix+'station:'+encodeURIComponent(station)+':'+id;
const id=z.string().regex(ENTITY_ID_PATTERN).refine(s=>s!=='.'&&s!=='..');
const columns=z.array(z.object({status:z.enum(PROJECT_COLUMNS),label:z.string().trim().min(1).max(40)}).strict()).length(PROJECT_COLUMNS.length)
 .refine(cs=>new Set(cs.map(c=>c.status)).size===PROJECT_COLUMNS.length);
const fields=z.object({name:z.string().trim().min(1).max(120),goal:z.string().trim().max(2000),stationId:id,departmentId:id.optional(),
 ownerId:id,memberIds:z.array(id).max(40).refine(xs=>new Set(xs).size===xs.length),status:z.enum(PROJECT_STATUSES),type:z.enum(PROJECT_TYPES),
 startsOn:z.iso.date(),endsOn:z.iso.date(),columns:columns.optional()}).strict();
const create=fields.extend({idempotencyKey:z.string().uuid().optional()});
const patch=fields.partial().extend({departmentId:id.nullable().optional(),revision:z.number().int().positive()}).strict();
const refSchema=z.object({kind:z.enum(['tasks','requests','news','bulletins','episodes','productionCards','media','workFocus']),id}).strict().refine(r=>r.kind==='workFocus'||!!validProductionRef(r.kind,r.id));
const linkSchema=z.object({revision:z.number().int().positive(),ref:refSchema}).strict();
const orderSchema=z.object({revision:z.number().int().positive(),refs:z.array(refSchema).max(100)}).strict();
const filterSchema=z.object({station:id.optional(),department:id.optional(),state:z.enum(PROJECT_STATUSES).optional(),q:z.string().trim().max(120).optional()}).strict();
type Stored=Omit<WorkProject,'canManage'>&{refs:ProjectRef[];createdBy:string};
type ErrorFactory=(status:number,message:string)=>Error;
const parse=(raw:string|null):Stored|undefined=>raw?JSON.parse(raw):undefined;
const actors=(p:Stored)=>new Set([p.ownerId,...p.memberIds]);
const bind=(p:ProjectDraft)=>({stationIds:[p.stationId],departmentIds:p.departmentId?[p.departmentId]:[]});
const refKey=(r:ProjectRef)=>JSON.stringify([r.kind,r.id]);
const limit=200;
/** Member index is only a candidate list. Re-read the current project and membership after every change. */
export function personalProjectCounts(db:NewsroomDatabase, auth:AuthContext){
 if(!canOpenScreen('work-projects',findUserRole(auth.user,auth.roles),auth.can,auth.user.role==='SUPER_ADMIN'))return;
 const settings=db.getRow('settings','singleton')?.d;
 const index=db.listMetadataWithPrefix(memberKey(auth.user.id,''),limit+1);
 const rows=db.metadataForKeys(index.slice(0,limit).map(item=>recordKey(item.value)));
 const visible=[...rows.values()].map(parse).filter((p):p is Stored=>!!p&&actors(p).has(auth.user.id)&&stationBindingVisible(auth,p.stationId,settings));
 return {total:visible.length,active:visible.filter(p=>p.status==='ACTIVE').length,partial:index.length>limit};
}
export function workProjectsRouter(db:NewsroomDatabase,error:ErrorFactory){
 const router=Router();
 const fail=(status:number,message:string):never=>{throw error(status,message);};
 const read=(id:string,lock=false)=>parse(lock?db.lockMeta(recordKey(id)):db.getMeta(recordKey(id)));
 router.use((_req,res,next)=>{res.setHeader('Cache-Control','private, no-store');next();});
 function access(auth:AuthContext){
  if(!canOpenScreen('work-projects',findUserRole(auth.user,auth.roles),auth.can,auth.user.role==='SUPER_ADMIN'))fail(403,'المشاريع غير متاحة لهذا الحساب.');
  const scope=focusScope(auth,db.getRow('settings','singleton')?.d);
  const lookup=(kind:CollectionName,id:string)=>{const row=db.getRow(kind,id);return row&&!row.deleted&&!row.d?.deletedAt?row.d:undefined;};
  const member=(p:Stored)=>actors(p).has(auth.user.id);
  const manages=(p:Stored)=>scope.manages(bind(p));
  const visible=(p:Stored)=>stationBindingVisible(auth,p.stationId,scope.settings)&&(manages(p)||member(p));
  const editable=(p:Stored)=>visible(p)&&auth.can('projects.manage')&&(manages(p)||p.ownerId===auth.user.id);
  const project=(p:Stored):WorkProject=>{const {refs,createdBy,...rest}=p;return {...rest,canManage:editable(p)};};
  const find=(id:string,lock=false)=>{const p=read(id,lock);if(!p||!visible(p))return fail(404,'المشروع غير متاح.');return p;};
  const ensureWrite=(p:Stored,revision:number)=>{
   if(!editable(p))fail(403,'لا تملك إدارة هذا المشروع.');
   if(p.revision!==revision)fail(409,'تغيّر المشروع. حدّث العرض أولًا.');
  };
  const validate=(draft:ProjectDraft)=>{
   const b=bind(draft);
   if(!scope.valid(b)||!scope.visible(b)||!stationBindingVisible(auth,draft.stationId,scope.settings))fail(403,'نطاق المشروع غير متاح.');
   if(draft.endsOn<draft.startsOn)fail(422,'تاريخ نهاية المشروع يسبق البداية.');
   if(!scope.manages(b)&&draft.ownerId!==auth.user.id)fail(403,'لا يمكنك تعيين مالك خارج نطاق إدارتك.');
   for(const userId of new Set([draft.ownerId,...draft.memberIds])){
    const u=lookup('users',userId);
    if(!u||u.isActive===false||!canRead(auth,'users',u,lookup)||u.stationId!==draft.stationId&&userId!==auth.user.id&&auth.user.role!=='SUPER_ADMIN')
      fail(422,'اختر أعضاء متاحين ضمن المحطة.');
    if(draft.departmentId&&userId!==auth.user.id&&findDepartmentId(u,scope.departments)!==draft.departmentId&&!scope.manages(b))fail(422,'اختر أعضاء ضمن القسم.');
   }
  };
  const reader=relatedReader(db,auth);
  let topics:Map<string,ReturnType<typeof readWorkFocusCatalog>[number]>|undefined;
  const source=(ref:ProjectRef)=>{
   if(ref.kind==='workFocus'){
    const f=(topics??=new Map(readWorkFocusCatalog(db).filter(scope.visible).map(f=>[f.id,f]))).get(ref.id);
    return f?{focus:{id:f.id,title:f.title,path:'/work-focus/'+encodeURIComponent(f.id)}}:undefined;
   }
   if(!['tasks','requests','news','bulletins','episodes','productionCards','media'].includes(ref.kind)||!canOpenScreen(productionCenterScreen(ref.kind as Parameters<typeof productionCenterScreen>[0]),findUserRole(auth.user,auth.roles),auth.can,auth.user.role==='SUPER_ADMIN'))return;
   const row=reader.read(ref);if(!row)return;
   return {item:reader.projected(ref,row),...(ref.kind==='tasks'&&{task:{id:row.id,title:row.d.title,status:normalizeTaskStatus(row.d.status),dueDate:row.d.dueDate}})};
  };
  const detail=(p:Stored):ProjectDetail=>{
   const tasks:ProjectDetail['tasks']=[],links:ProjectDetail['links']=[],focusLinks:ProjectDetail['focusLinks']=[];
   let partial=false;
   for(const ref of p.refs){const data=source(ref);if(!data){partial=true;continue;}if(data.focus)focusLinks.push(data.focus);else if('task' in data&&data.task)tasks.push(data.task);else if('item' in data&&data.item)links.push(data.item);}
   return {project:project(p),tasks,links,focusLinks,metrics:{visible:tasks.length,completed:tasks.filter(t=>normalizeTaskStatus(t.status)==='COMPLETED').length,
    overdue:tasks.filter(t=>!isTaskClosed(t.status)&&taskOverdueMs(t,Date.now())>0).length,partial},scope:{userId:auth.user.id,dbId:db.dbId}};
  };
  return {scope, visible,editable,project,find,ensureWrite,validate,source,detail};
 }
 function save(p:Stored,old?:Stored){
  db.setMeta(recordKey(p.id),JSON.stringify(p));
  const members=actors(p);
  if(old){for(const u of actors(old))if(!members.has(u))db.deleteMeta(memberKey(u,p.id));if(old.stationId!==p.stationId)db.deleteMeta(stationKey(old.stationId,p.id));}
  for(const u of members)db.setMeta(memberKey(u,p.id),p.id);
  db.setMeta(stationKey(p.stationId,p.id),p.id);
 }
 function parsed<T>(schema:z.ZodType<T>,value:unknown):T{const r=schema.safeParse(value);return r.success?r.data:fail(400,'بيانات المشروع غير صالحة.');}
 router.get('/',(req,res)=>{
  const auth=req.auth!,a=access(auth),filter=parsed(filterSchema,req.query);
  if(filter.station&&!a.scope.stations.some(s=>s.id===filter.station)||filter.department&&!a.scope.choices.some(s=>s.id===filter.department))fail(403,'المرشح خارج نطاقك.');
  const candidates=new Set<string>();let complete=true;
  const collect=(key:string)=>{const rows=db.listMetadataWithPrefix(key,limit+1);if(rows.length>limit)complete=false;for(const row of rows.slice(0,limit)){if(candidates.size>=limit){complete=false;break;}candidates.add(row.value);}};
  collect(prefix+'member:'+encodeURIComponent(auth.user.id)+':');
  if(a.scope.canManage)for(const station of a.scope.stations.slice(0,50)){
   if(filter.station&&station.id!==filter.station)continue;
   collect(prefix+'station:'+encodeURIComponent(station.id)+':');
   if(candidates.size>=limit){complete=false;break;}
  }
  if(a.scope.canManage&&a.scope.stations.length>50&&!filter.station)complete=false;
  const items=[...db.metadataForKeys([...candidates].map(recordKey)).values()].map(raw=>parse(raw)).filter((p):p is Stored=>!!p&&a.visible(p)&&(!filter.station||p.stationId===filter.station)&&
   (!filter.department||p.departmentId===filter.department)&&(!filter.state||p.status===filter.state)&&(!filter.q||[p.name,p.goal].some(v=>v.toLowerCase().includes(filter.q!.toLowerCase()))))
   .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id)).map(a.project);
  const page:ProjectPage={items,complete,scope:{userId:auth.user.id,dbId:db.dbId},stations:a.scope.stations,departments:a.scope.choices,canCreate:auth.can('projects.manage')};
  res.json(page);
 });
 router.get('/:id',(req,res)=>{const a=access(req.auth!);res.json(a.detail(a.find(parsed(id,req.params.id))));});
 router.post('/',(req,res)=>{
  const auth=req.auth!,a=access(auth);if(!auth.can('projects.manage'))fail(403,'لا تملك إنشاء المشاريع.');
  const {idempotencyKey,...draft}=parsed(create,req.body);
  a.validate(draft);
  const projectId='project-'+(idempotencyKey?createHash('sha256').update(auth.user.id+':'+idempotencyKey).digest('hex').slice(0,32):randomUUID());
  const result=db.transaction(()=>{const key=recordKey(projectId);const locked=db.lockMeta(key,'null');const old=parse(locked);
   if(old){if(old.createdBy!==auth.user.id)fail(409,'تعذّر إنشاء المشروع.');if(!a.visible(old))fail(404,'المشروع غير متاح.');return old;}
   const now=new Date().toISOString(),p:Stored={...draft,id:projectId,createdBy:auth.user.id,revision:1,createdAt:now,updatedAt:now,refs:[]};save(p);recordAuditEntry(db,auth.user,'WORK_PROJECT_CREATED','workProjects',p.id,'INFO','إنشاء مشروع عمل');return p;});
  res.status(201).json(a.project(result));
 });
 router.patch('/:id',(req,res)=>{
  const a=access(req.auth!),{revision,...changes}=parsed(patch,req.body);
  const result=db.transaction(()=>{const p=a.find(parsed(id,req.params.id),true);a.ensureWrite(p,revision);
   const next:Stored={...p,...changes,departmentId:changes.departmentId===null?undefined:changes.departmentId??p.departmentId,revision:p.revision+1,updatedAt:new Date().toISOString()};
   if(changes.stationId!==undefined||changes.departmentId!==undefined||changes.ownerId!==undefined||changes.memberIds!==undefined)a.validate(next);
   if(next.endsOn<next.startsOn)fail(422,'تاريخ نهاية المشروع يسبق البداية.');
   // Changing scope of an existing project does not reassign its canonical sources.
   if(p.refs.length&&(p.stationId!==next.stationId||p.departmentId!==next.departmentId))fail(422,'افصل المراجع أولًا قبل تغيير نطاق المشروع.');
   save(next,p);recordAuditEntry(db,req.auth!.user,'WORK_PROJECT_CHANGED','workProjects',p.id,'INFO','تعديل إعدادات مشروع العمل');return next;});
  res.json(a.project(result));
 });
 router.post('/:id/links',(req,res)=>{
  const a=access(req.auth!),{revision,ref}=parsed(linkSchema,req.body);
  const result=db.transaction(()=>{const p=a.find(parsed(id,req.params.id),true);if(!a.editable(p))fail(403,'لا تملك إدارة هذا المشروع.');
   if(p.status==='ARCHIVED')fail(422,'أعد فتح المشروع قبل تغيير المراجع.');
   if(!a.source(ref as ProjectRef))fail(404,'السجل غير متاح.');
   if(p.refs.some(r=>refKey(r)===refKey(ref as ProjectRef)))return p;
   a.ensureWrite(p,revision);if(p.refs.length>=100)fail(422,'بلغ المشروع حد 100 مرجع.');
   const next={...p,refs:[...p.refs,ref as ProjectRef],revision:p.revision+1,updatedAt:new Date().toISOString()};save(next,p);recordAuditEntry(db,req.auth!.user,'WORK_PROJECT_LINKED','workProjects',p.id,'INFO','ربط سجل أصلي بمشروع العمل');return next;});
  res.json(a.detail(result));
 });
 router.delete('/:id/links',(req,res)=>{
  const a=access(req.auth!),{revision,ref}=parsed(linkSchema,req.body);
  const result=db.transaction(()=>{const p=a.find(parsed(id,req.params.id),true);if(!a.editable(p))fail(403,'لا تملك إدارة هذا المشروع.');
   if(p.status==='ARCHIVED')fail(422,'أعد فتح المشروع قبل تغيير المراجع.');
   if(!a.source(ref as ProjectRef))fail(404,'السجل غير متاح.');
   if(!p.refs.some(r=>refKey(r)===refKey(ref as ProjectRef)))return p;
   a.ensureWrite(p,revision);
   const next={...p,refs:p.refs.filter(r=>refKey(r)!==refKey(ref as ProjectRef)),revision:p.revision+1,updatedAt:new Date().toISOString()};save(next,p);recordAuditEntry(db,req.auth!.user,'WORK_PROJECT_UNLINKED','workProjects',p.id,'INFO','فصل مرجع عن مشروع العمل دون حذف السجل');return next;});
  res.json(a.detail(result));
 });
 router.put('/:id/order',(req,res)=>{
  const a=access(req.auth!),{revision,refs}=parsed(orderSchema,req.body);
  const result=db.transaction(()=>{const p=a.find(parsed(id,req.params.id),true);a.ensureWrite(p,revision);
   if(p.status==='ARCHIVED')fail(422,'أعد فتح المشروع قبل تغيير المراجع.');
   const keys=new Set(refs.map(r=>refKey(r as ProjectRef)));
   if(keys.size!==refs.length||refs.length!==p.refs.length||p.refs.some(r=>!keys.has(refKey(r))||!a.source(r)))fail(422,'يجب أن يكون الترتيب للمراجع المتاحة نفسها.');
   const next={...p,refs:refs as ProjectRef[],revision:p.revision+1,updatedAt:new Date().toISOString()};save(next,p);recordAuditEntry(db,req.auth!.user,'WORK_PROJECT_REORDERED','workProjects',p.id,'INFO','تغيير ترتيب مراجع مشروع العمل');return next;});
  res.json(a.detail(result));
 });
 return router;
}
