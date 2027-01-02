import {randomUUID,createHash} from 'node:crypto';
import {Router} from 'express';
import {z} from 'zod';
import {ENTITY_ID_PATTERN,type CollectionName} from '../shared/collections';
import {defaultProjectTypes,templateColumns,type ProjectCatalog,PROJECT_COLUMNS,PROJECT_STATUSES,PROJECT_TYPES,type ProjectDraft,type ProjectDetail,type ProjectPage,type ProjectRef,type WorkProject} from '../shared/workProjects';
import {validProductionRef} from '../shared/productionRelations';
import {isTaskClosed,normalizeTaskStatus,taskOverdueMs} from '../shared/taskWorkflow';
import {findDepartmentId} from '../shared/departments';
import {findUserRole} from '../shared/rbac';
import {canOpenScreen} from '../shared/screens';
import {focusScope} from './workFocusScope';
import {canRead,stationBindingVisible} from './policy';
import {relatedReader} from './productionRelations';
import {PROJECT_ACCENTS} from '../shared/workProjects';
import {downloadableMediaUpload} from './linkedMedia';
import {uploadIdFromMedia,MEDIA_FILE_URL_PREFIX} from './uploads';
import {recordAuditEntry} from './businessAudit';
import {productionCenterScreen} from '../shared/productionCenter';
import {readWorkFocusCatalog} from './workLogFocus';
import type {NewsroomDatabase} from './db';
import {moduleAllowed} from './moduleAccess';
import {changeBus,type SyncService} from './sync';
import type {AuthContext} from './auth';

const prefix='work-project:v1:';
const recordKey=(id:string)=>prefix+'record:'+id;
const memberKey=(user:string,id:string,trash=false)=>prefix+(trash?'trash-owner:':'member:')+encodeURIComponent(user)+':'+id;
const stationKey=(station:string,id:string,trash=false)=>prefix+(trash?'trash-station:':'station:')+encodeURIComponent(station)+':'+id;
const id=z.string().regex(ENTITY_ID_PATTERN).refine(s=>s!=='.'&&s!=='..');
const columns=z.array(z.object({status:z.enum(PROJECT_COLUMNS),label:z.string().trim().min(1).max(40)}).strict()).length(PROJECT_COLUMNS.length)
 .refine(cs=>new Set(cs.map(c=>c.status)).size===PROJECT_COLUMNS.length);
const typeId=z.string().refine(value=>PROJECT_TYPES.some(id=>value===id)||/^custom-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value));
const catalogKey=prefix+'types';
const catalogSchema=z.object({
 revision:z.number().int().nonnegative(),
 items:z.array(z.object({id:typeId,name:z.string().trim().min(1).max(60).regex(/^[^\u0000-\u001f\u007f]+$/),template:z.enum(PROJECT_TYPES),enabled:z.boolean()}).strict()).min(1).max(100),
}).strict().refine(({items})=>items.some(item=>item.enabled)&&new Set(items.map(i=>i.id)).size===items.length&&
 new Set(items.map(i=>i.name.normalize('NFKC').replace(/\s+/g,' ').toLowerCase())).size===items.length);
const fields=z.object({name:z.string().trim().min(1).max(120),goal:z.string().trim().max(2000),stationId:id,departmentId:id.optional(),
 ownerId:id,memberIds:z.array(id).max(40).refine(xs=>new Set(xs).size===xs.length),status:z.enum(PROJECT_STATUSES),type:typeId,
 startsOn:z.iso.date(),endsOn:z.iso.date(),columns:columns.optional(),
 appearance:z.object({accent:z.enum(PROJECT_ACCENTS),coverId:id.nullable().optional()}).strict().optional()}).strict();
const create=fields.extend({idempotencyKey:z.string().uuid().optional()});
const patch=fields.partial().extend({departmentId:id.nullable().optional(),revision:z.number().int().positive()}).strict();
const refSchema=z.object({kind:z.enum(['tasks','requests','news','bulletins','episodes','productionCards','media','workFocus']),id}).strict().refine(r=>r.kind==='workFocus'||!!validProductionRef(r.kind,r.id));
const linkSchema=z.object({revision:z.number().int().positive(),ref:refSchema}).strict();
const orderSchema=z.object({revision:z.number().int().positive(),refs:z.array(refSchema).max(100)}).strict();
const filterSchema=z.object({trash:z.literal('1').optional(),type:typeId.optional(),station:id.optional(),department:id.optional(),state:z.enum(PROJECT_STATUSES).optional(),q:z.string().trim().max(120).optional()}).strict();
const actionSchema=z.object({
 action:z.enum(['rename','duplicate','archive','reopen','trash','restore']),revision:z.number().int().positive(),
 idempotencyKey:z.string().uuid(),name:fields.shape.name.optional(),
}).strict().refine(input=>(input.action==='rename'||input.action==='duplicate')===(input.name!==undefined));
type Stored=Omit<WorkProject,'canManage'|'coverPreview'>&{refs:ProjectRef[];createdBy:string};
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
 const visible=[...rows.values()].map(parse).filter((p):p is Stored=>!!p&&!p.trashedAt&&actors(p).has(auth.user.id)&&stationBindingVisible(auth,p.stationId,settings));
 return {total:visible.length,active:visible.filter(p=>p.status==='ACTIVE').length,partial:index.length>limit};
}
export function workProjectsRouter(db:NewsroomDatabase,error:ErrorFactory,sync:SyncService){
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
  const inScope=(p:Stored)=>stationBindingVisible(auth,p.stationId,scope.settings)&&(manages(p)||member(p));
  const visible=(p:Stored)=>!p.trashedAt&&inScope(p);
  const editable=(p:Stored)=>inScope(p)&&auth.can('projects.manage')&&(manages(p)||p.ownerId===auth.user.id);
  const cover=(station:string,mediaId:string)=>{
   const ref={kind:'media' as const,id:mediaId};
   const row=reader.read(ref);
   if(!row||row.d.mediaType!=='IMAGE'||reader.projected(ref,row).stationId!==station||
    !moduleAllowed(auth,'media',station)||auth.moduleScopeAllowed?.('media',station)===false)return;
   if(row.d.ownerStationId&&row.d.ownerStationId!==station)return;
   if(row.d.folderId){
    const folder=lookup('mediaFolders',row.d.folderId);
    if(!folder||!canRead(auth,'mediaFolders',folder,lookup)||folder.stationId&&folder.stationId!==station)return;
   }
   const uploadId=uploadIdFromMedia(row.d);
   if(!uploadId||[row.d.url,row.d.fileUrl].some(value=>value&&value!==MEDIA_FILE_URL_PREFIX+uploadId))return;
   const upload=downloadableMediaUpload(db,auth,uploadId);
   if(upload?.scope!=='media'||!/^image\/(?:jpeg|png|webp|gif|avif)$/i.test(upload.mimeType))return;
   return {id:mediaId,title:reader.projected(ref,row).title,preview:MEDIA_FILE_URL_PREFIX+uploadId+'/thumbnail'};
  };
  const project=(p:Stored):WorkProject=>{
   const {refs,createdBy,appearance,...rest}=p;
   const image=appearance?.coverId?cover(p.stationId,appearance.coverId):undefined;
   return {...rest,canManage:editable(p),...(appearance&&{appearance:{accent:appearance.accent,...(image&&{coverId:image.id})}}),
     ...(image&&{coverPreview:image.preview})};
  };
  const validateCover=(draft:ProjectDraft)=>{
   if(draft.appearance?.coverId&&!cover(draft.stationId,draft.appearance.coverId))fail(422,'اختر صورة متاحة من مكتبة محطة المشروع.');
  };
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
  return {scope, visible,editable,project,find,ensureWrite,validate,source,detail,cover,validateCover};
 }
 function save(p:Stored,old?:Stored){
  db.setMeta(recordKey(p.id),JSON.stringify(p));
  // Trash must not consume an active list's bounded candidate window.
  const indexes=(item:Stored)=>new Set([
   stationKey(item.stationId,item.id,!!item.trashedAt),
   ...(item.trashedAt?[memberKey(item.ownerId,item.id,true)]:[...actors(item)].map(user=>memberKey(user,item.id))),
  ]);
  const keys=indexes(p);
  if(old)for(const key of indexes(old))if(!keys.has(key))db.deleteMeta(key);
  for(const key of keys)db.setMeta(key,p.id);
 }
 const catalog=(lock=false):ProjectCatalog=>{
  const raw=lock?db.lockMeta(catalogKey,'null'):db.getMeta(catalogKey);
  return raw&&raw!=='null'?catalogSchema.parse(JSON.parse(raw)):{revision:0,items:defaultProjectTypes};
 };
 function manageTypes(auth:AuthContext){
  if(!auth.can('system.settings')||!canOpenScreen('settings',findUserRole(auth.user,auth.roles),auth.can,auth.user.role==='SUPER_ADMIN'))fail(403,'إدارة أنواع المشاريع غير متاحة لهذا الحساب.');
 }
 router.get('/settings/types',(req,res)=>{manageTypes(req.auth!);res.json(catalog());});
 router.put('/settings/types',(req,res)=>{
  const auth=req.auth!;manageTypes(auth);
  const input=catalogSchema.safeParse(req.body);
  if(!input.success)fail(400,'تحقق من أسماء الأنواع وعدم تكرارها واترك نوعًا متاحًا على الأقل.');
  const {items,revision}=input.data!;
  res.json(db.transaction(()=>{
   const old=catalog(true);
   if(old.revision!==revision)fail(409,'عدّل مسؤول آخر أنواع المشاريع. أعد تحميل القائمة وراجع تعديلاتك.');
   if(old.items.some(item=>!items.some(next=>item.id===next.id)))fail(400,'أخفِ النوع للحفاظ على المشاريع السابقة.');
   const updated={items,revision:revision+1};
   db.setMeta(catalogKey,JSON.stringify(updated));
   recordAuditEntry(db,auth.user,'WORK_PROJECT_TYPES_CHANGED','workProjects','types','INFO','تحديث أنواع المشاريع، الإصدار '+updated.revision);
   return updated;
  }));
 });
 function checkType(draft:ProjectDraft){
  const types=catalog(true).items;
  if(!types.some(item=>item.id===draft.type&&item.enabled))fail(422,'نوع المشروع غير متاح. حدّث القائمة واختر نوعًا آخر.');
  draft.columns??=templateColumns(draft.type,types);
 }
 function parsed<T>(schema:z.ZodType<T>,value:unknown):T{const r=schema.safeParse(value);return r.success?r.data:fail(400,'بيانات المشروع غير صالحة.');}
 // Accept only bounded library candidates. Recheck each record before returning
 // even its title, using the same checks as saving and reading a project.
 router.post('/covers',(req,res)=>{
  const auth=req.auth!,a=access(auth);
  const {station,ids}=parsed(z.object({station:id,ids:z.array(id).max(40)}).strict(),req.body);
  if(!auth.can('projects.manage')||!auth.can('media.view')||!moduleAllowed(auth,'media',station)||
   !a.scope.stations.some(s=>s.id===station)||!stationBindingVisible(auth,station,a.scope.settings))fail(403,'مكتبة المحطة غير متاحة.');
  res.json({items:[...new Set(ids)].map(value=>a.cover(station,value)).filter(Boolean)});
 });
 router.get('/',(req,res)=>{
  const auth=req.auth!,a=access(auth),filter=parsed(filterSchema,req.query);
  const trash=filter.trash==='1';
  if(trash&&!auth.can('projects.manage'))fail(403,'لا تملك عرض سلة المشاريع.');
  if(filter.station&&!a.scope.stations.some(s=>s.id===filter.station)||filter.department&&!a.scope.choices.some(s=>s.id===filter.department))fail(403,'المرشح خارج نطاقك.');
  const candidates=new Set<string>();let complete=true;
  const collect=(key:string)=>{const rows=db.listMetadataWithPrefix(key,limit+1);if(rows.length>limit)complete=false;for(const row of rows.slice(0,limit)){if(candidates.size>=limit){complete=false;break;}candidates.add(row.value);}};
  collect(memberKey(auth.user.id,'',trash));
  if(a.scope.canManage)for(const station of a.scope.stations.slice(0,50)){
   if(filter.station&&station.id!==filter.station)continue;
   collect(stationKey(station.id,'',trash));
   if(candidates.size>=limit){complete=false;break;}
  }
  if(a.scope.canManage&&a.scope.stations.length>50&&!filter.station)complete=false;
  const items=[...db.metadataForKeys([...candidates].map(recordKey)).values()].map(raw=>parse(raw)).filter((p):p is Stored=>!!p&&(trash?!!p.trashedAt&&a.editable(p):a.visible(p))&&(!filter.station||p.stationId===filter.station)&&
   (!filter.type||p.type===filter.type)&&(!filter.department||p.departmentId===filter.department)&&(!filter.state||p.status===filter.state)&&(!filter.q||[p.name,p.goal].some(v=>v.toLowerCase().includes(filter.q!.toLowerCase()))))
   .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id)).map(a.project);
  const page:ProjectPage={items,types:catalog().items,complete,scope:{userId:auth.user.id,dbId:db.dbId},stations:a.scope.stations,departments:a.scope.choices,canCreate:auth.can('projects.manage')};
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
   a.validateCover(draft);
   checkType(draft);
   const now=new Date().toISOString(),p:Stored={...draft,id:projectId,createdBy:auth.user.id,revision:1,createdAt:now,updatedAt:now,refs:[]};save(p);recordAuditEntry(db,auth.user,'WORK_PROJECT_CREATED','workProjects',p.id,'INFO','إنشاء مشروع عمل');return p;});
  res.status(201).json(a.project(result));
 });
 router.patch('/:id',(req,res)=>{
  const a=access(req.auth!),{revision,...changes}=parsed(patch,req.body);
  const result=db.transaction(()=>{const p=a.find(parsed(id,req.params.id),true);a.ensureWrite(p,revision);
   const next:Stored={...p,...changes,departmentId:changes.departmentId===null?undefined:changes.departmentId??p.departmentId,revision:p.revision+1,updatedAt:new Date().toISOString()};
   // Omission preserves a cover hidden by the viewer's media policy. Only an
   // explicit removal or a station change clears the stored reference.
   if(next.appearance&&changes.appearance?.coverId===undefined){
    next.appearance={accent:next.appearance.accent,coverId:next.stationId===p.stationId?p.appearance?.coverId:undefined};
   }
   if(changes.appearance?.coverId)a.validateCover(next);
   if(changes.stationId!==undefined||changes.departmentId!==undefined||changes.ownerId!==undefined||changes.memberIds!==undefined)a.validate(next);
   if(next.type!==p.type){if(!changes.columns)next.columns=undefined;checkType(next);}
   if(next.endsOn<next.startsOn)fail(422,'تاريخ نهاية المشروع يسبق البداية.');
   // Changing scope of an existing project does not reassign its canonical sources.
   if(p.refs.length&&(p.stationId!==next.stationId||p.departmentId!==next.departmentId))fail(422,'افصل المراجع أولًا قبل تغيير نطاق المشروع.');
   save(next,p);recordAuditEntry(db,req.auth!.user,'WORK_PROJECT_CHANGED','workProjects',p.id,'INFO','تعديل إعدادات مشروع العمل');return next;});
  res.json(a.project(result));
 });
 router.post('/:id/actions',(req,res)=>{
  const auth=req.auth!,a=access(auth),projectId=parsed(id,req.params.id);
  const {action,revision,idempotencyKey,name}=parsed(actionSchema,req.body);
  const hash=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
  const receipt=prefix+'action:'+hash([auth.user.id,projectId,idempotencyKey]);
  const fingerprint=hash([action,revision,name]);
  const result=db.transaction(()=>{
   // Serialize retries on the source row. Recheck access before serving any receipt.
   const p=read(projectId,true);
   if(!p||!a.visible(p)&&!a.editable(p))return fail(404,'المشروع غير متاح.');
   if(!a.editable(p))fail(403,'لا تملك إدارة هذا المشروع.');
   const prior=db.getMeta(receipt);
   if(prior){
    const saved=JSON.parse(prior);
    if(saved.fingerprint!==fingerprint)fail(409,'سبق استخدام معرّف العملية لطلب آخر.');
    const target=saved.id===projectId?p:a.find(saved.id);
    if(!a.editable(target))fail(404,'المشروع غير متاح.');
    if(target.revision!==saved.revision)fail(409,'تغيّر المشروع بعد تنفيذ العملية. حدّث العرض أولًا.');
    return {item:target,created:false};
   }
   if(!!p.trashedAt!==(action==='restore'))fail(404,'المشروع غير متاح.');
   a.ensureWrite(p,revision);
   const now=new Date().toISOString();
   let next:Stored;
   if(action==='duplicate'){
    // Carry only authorized settings. No members, linked records or hidden cover IDs.
    const {goal,stationId,departmentId,type,startsOn,endsOn,columns,appearance}=a.project(p);
    const draft:ProjectDraft={name:name!,goal,stationId,departmentId,type,startsOn,endsOn,columns,appearance,
     ownerId:auth.user.id,memberIds:[],status:'PLANNED'};
    a.validate(draft);
    checkType(draft);
    next={...draft,id:'project-'+randomUUID(),createdBy:auth.user.id,refs:[],revision:1,createdAt:now,updatedAt:now};
    save(next);
   }else{
    next={...p,revision:p.revision+1,updatedAt:now};
    if(action==='rename')next.name=name!;
    if(action==='trash')next.trashedAt=now;
    if(action==='restore')delete next.trashedAt;
    if(action==='archive'||action==='reopen'){
     if((action==='reopen')!==(p.status==='ARCHIVED'))fail(422,'لا ينطبق الإجراء على حالة المشروع.');
     next.status=action==='archive'?'ARCHIVED':'ACTIVE';
    }
    save(next,p);
   }
   const [event,label]={
    rename:['RENAMED','تغيير اسم المشروع'],duplicate:['DUPLICATED','نسخ إعدادات المشروع دون المهام'],
    archive:['ARCHIVED','أرشفة المشروع'],reopen:['REOPENED','إعادة فتح المشروع'],
    trash:['TRASHED','نقل المشروع إلى السلة'],restore:['RESTORED','استعادة المشروع من السلة'],
   }[action];
   db.setMeta(receipt,JSON.stringify({fingerprint,id:next.id,revision:next.revision}));
   recordAuditEntry(db,auth.user,'WORK_PROJECT_'+event,'workProjects',next.id,'INFO',label);
   return {item:next,created:action==='duplicate'};
  });
  res.status(result.created?201:200).json(a.project(result.item));
 });
 router.post('/:id/tasks',(req,res)=>{
  const auth=req.auth!,a=access(auth);
  if(!auth.can('projects.manage')||!auth.can('tasks.create_assign')||!auth.can('tasks.view')||
    !canOpenScreen('tasks',findUserRole(auth.user,auth.roles),auth.can,auth.user.role==='SUPER_ADMIN'))fail(403,'لا تملك إنشاء مهام للمشروع.');
  const {revision,idempotencyKey,...values}=parsed(z.object({
   revision:z.number().int().positive(),idempotencyKey:z.string().uuid(),
   title:z.string().trim().min(1).max(180),status:z.enum(PROJECT_COLUMNS),priority:z.enum(['LOW','NORMAL','HIGH','URGENT']),
   assigneeId:id.optional(),dueDate:z.iso.date().optional(),blockedReason:z.string().trim().max(500).optional(),
   deliveryNote:z.string().trim().max(2000).optional(),
  }).strict(),req.body);
  const result=db.transaction(()=>{
   const p=a.find(parsed(id,req.params.id),true);
   if(!a.editable(p)||!moduleAllowed(auth,'tasks',p.stationId))fail(403,'لا تملك إدارة مهام هذا المشروع.');
   const token=createHash('sha256').update(JSON.stringify([auth.user.id,p.id,idempotencyKey])).digest('hex');
   const receipt=prefix+'added-task:'+token;
   const fingerprint=createHash('sha256').update(JSON.stringify(values)).digest('hex');
   const ref={kind:'tasks' as const,id:'pt-'+token.slice(0,32)};
   const prior=db.getMeta(receipt);
   if(prior){
    if(prior!==fingerprint||!p.refs.some(r=>refKey(r)===refKey(ref))||!a.source(ref))fail(409,'سبق تنفيذ هذا الطلب. راجع المهام قبل الإضافة.');
    return {created:false,project:p};
   }
   a.ensureWrite(p,revision);
   if(p.status==='ARCHIVED'||p.refs.length>=100)fail(422,'المشروع مؤرشف أو بلغ حد المراجع.');
   if(values.assigneeId){
    const user=db.getRow('users',values.assigneeId);
    if(!actors(p).has(values.assigneeId)||!user||user.deleted||user.d.deletedAt||user.d.isActive===false||!canRead(auth,'users',user.d)||
     (user.d.stationId!==p.stationId&&user.id!==auth.user.id))fail(422,'اختر مسؤولًا من أعضاء المشروع المتاحين في المحطة.');
   }
   if(db.getRow('tasks',ref.id,true))fail(409,'تعارض مع مهمة موجودة.');
   const write=sync.applyAdministrativeTask(auth,{c:'tasks',id:ref.id,op:'upsert',d:{
    ...values,id:ref.id,description:'',stationId:p.stationId,...(p.departmentId?{departmentId:p.departmentId}:{})
   }},req.ip);
   if(write.ok===false)fail(422,write.message||'تعذّر إنشاء المهمة في المرحلة المختارة.');
   if(!a.source(ref))fail(403,'لا يمكن عرض المهمة ضمن نطاق المشروع.');
   const next={...p,refs:[...p.refs,ref],revision:p.revision+1,updatedAt:new Date().toISOString()};
   save(next,p);db.setMeta(receipt,fingerprint);
   recordAuditEntry(db,auth.user,'WORK_PROJECT_LINKED','workProjects',p.id,'INFO','إنشاء مهمة وربطها بلوحة المشروع');
   return {created:true,project:next};
  });
  if(result.created)changeBus.emit('rev',db.currentRev());
  res.status(result.created?201:200).json(a.detail(result.project));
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
