import { createHash,createCipheriv,createDecipheriv,randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { ENTITY_ID_PATTERN,type EntityRow } from '../shared/collections';
import { assignmentScope } from '../shared/assignmentScope';
import { departmentIdOf,departmentsOf,departmentsAtStation } from '../shared/departments';
import { requestRecipientMatches } from '../shared/requestDestinations';
import { stationsOf } from '../shared/stations';
import { findUserRole } from '../shared/rbac';
import { canOpenScreen } from '../shared/screens';
import { assignedWorkOnly } from '../shared/assignedWork';
import { buildAuthContext,type AuthContext } from './auth';
import { moduleAllowed } from './moduleAccess';
import { canRead } from './policy';
import { recordAuditEntry } from './businessAudit';
import { writeNotification } from './notifications';
import { changeBus,type SyncService } from './sync';
import type { CollectionPagePosition,NewsroomDatabase } from './db';

const id=z.string().regex(ENTITY_ID_PATTERN).refine(v=>v!=='.'&&v!=='..');
const category=z.object({id,name:z.string().trim().min(1).max(80),stationId:id,departmentId:id,reviewerId:id,enabled:z.boolean()}).strict();
type Category=z.infer<typeof category>;
const categoriesSchema=z.array(category).max(50).refine(items=>new Set(items.map(c=>c.id)).size===items.length);
const input=z.object({id,categoryId:id,details:z.string().trim().min(1).max(4000)}).strict();
const reviewInput=z.object({version:z.number().int().positive(),decision:z.enum(['APPROVED','RETURNED','REJECTED']),reason:z.string().trim().min(1).max(1000)}).strict();
const dispatchBase=z.object({version:z.number().int().positive(),brief:z.string().trim().min(1).max(1000)});
const dispatchInput=z.union([dispatchBase.extend({recipientId:id}).strict(),dispatchBase.extend({departmentId:id}).strict()]);
const reviewRecord=z.object({categoryId:id,categoryName:z.string().max(80),reviewerId:id,state:z.enum(['PENDING','RETURNED','REJECTED','APPROVED']),reason:z.string().max(1000).optional(),history:z.array(z.object({state:z.enum(['PENDING','RETURNED','REJECTED','APPROVED','DISPATCHED']),at:z.string().datetime(),by:id,reason:z.string().max(1000).optional()}).strict()).min(1).max(34),taskId:id.optional(),dispatchKind:z.enum(['PERSON','DEPARTMENT']).optional(),dispatchFingerprint:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict();
const revisionInput=z.object({version:z.number().int().positive(),details:z.string().trim().min(1).max(4000)}).strict();
const key=randomBytes(32);
function seal(value:unknown){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);const bytes=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64url');}
function open(value:string){try{const bytes=Buffer.from(value,'base64url'),dec=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));dec.setAuthTag(bytes.subarray(12,28));return JSON.parse(Buffer.concat([dec.update(bytes.subarray(28)),dec.final()]).toString());}catch{return null;}}
class Denied extends Error{constructor(readonly status:number,message:string){super(message);}}
const reject=(status:number,message='الطلب الإداري غير متاح في نطاقك')=>{throw new Denied(status,message);};
const digest=(a:string)=>createHash('sha256').update(a).digest('hex');

/** Canonical requests, with confidential content deliberately excluded from the generic offline/sync/search store. */
export function administrativeRequestsRouter(db:NewsroomDatabase,sync:SyncService){
 const router=Router();
 const settings=()=>db.getRow('settings','singleton')?.d;
 const policies=():Category[]=>{const parsed=categoriesSchema.safeParse(settings()?.administrativeRequestCategories??[]);return parsed.success?parsed.data:[];};
 const current=(auth:AuthContext)=>{const user=db.getRow('users',auth.user.id)?.d,session=db.getSession(auth.sessionId);if(!user||user.deletedAt||user.isActive===false||!session||session.userId!==auth.user.id||!(Date.parse(session.expiresAt)>Date.now()))reject(403);return buildAuthContext(db,user,auth.sessionId);};
 const canUse=(auth:AuthContext,station?:string)=>!assignedWorkOnly(auth.can)&&moduleAllowed(auth,'requests',station)&&canOpenScreen('requests',findUserRole(auth.user,auth.roles),auth.can,auth.user.role==='SUPER_ADMIN')&&
   (auth.can('requests.view')||auth.can('requests.create')||auth.can('requests.manage'))&&(!station||assignmentScope(auth.user,settings()).stations.has(station));
 const configure=(auth:AuthContext)=>['ADMIN','SUPER_ADMIN'].includes(auth.user.role)&&auth.can('system.settings');
 const configurable=(auth:AuthContext,c:Category)=>configure(auth)&&assignmentScope(auth.user,settings()).stations.has(c.stationId);
 const eligible=(c:Category)=>{const s=settings(),departments=departmentsOf(s),user=db.getRow('users',c.reviewerId)?.d;
   if(!c.enabled||!stationsOf(s).some(st=>st.id===c.stationId)||!departmentsAtStation(c.stationId,departments).some(d=>d.id===c.departmentId&&!d.archived)||
     !user||user.stationId!==c.stationId||!requestRecipientMatches(user,c.departmentId,c.stationId,departments,s))return false;
   const actor=buildAuthContext(db,user,'admin-request-reviewer');return canUse(actor,c.stationId)&&actor.can('requests.manage');};
 const categoryFor=(row:EntityRow)=>policies().find(c=>c.id===row.d.adminReview?.categoryId&&c.stationId===row.d.stationId&&c.departmentId===row.d.departmentId&&c.reviewerId===row.d.adminReview?.reviewerId);
 const mayReview=(auth:AuthContext,row:EntityRow)=>{const c=categoryFor(row);return !!c&&eligible(c)&&c.reviewerId===auth.user.id&&auth.can('requests.manage')&&canUse(auth,c.stationId)&&row.d.requesterId!==auth.user.id;};
 const mayRead=(auth:AuthContext,row:EntityRow)=>!row.deleted&&!row.d.deletedAt&&row.d.type==='GENERAL'&&reviewRecord.safeParse(row.d.adminReview).success&&canUse(auth,row.d.stationId)&&
   (row.d.requesterId===auth.user.id||mayReview(auth,row));
 const safeItem=(auth:AuthContext,row:EntityRow)=>{
   const {adminReview,details,requesterName,createdAt,updatedAt}=row.d;
   const task=adminReview.taskId&&db.getRow('tasks',adminReview.taskId),lookup=(c:Parameters<NewsroomDatabase['getRow']>[0],i:string)=>db.getRow(c,i)?.d;
   const visibleTask=task&&!task.deleted&&!task.d.deletedAt&&canRead(auth,'tasks',task.d,lookup)&&canOpenScreen('tasks',findUserRole(auth.user,auth.roles),auth.can,auth.user.role==='SUPER_ADMIN');
   return {id:row.id,version:row.v,categoryId:adminReview.categoryId,categoryName:adminReview.categoryName,stationId:row.d.stationId,departmentId:row.d.departmentId,details,requesterName,createdAt,updatedAt,
     review:{state:adminReview.state,reason:adminReview.reason,history:adminReview.history},mayReview:mayReview(auth,row),mayEdit:row.d.requesterId===auth.user.id&&adminReview.state==='RETURNED'&&!!categoryFor(row)&&eligible(categoryFor(row)!),
     mayDispatch:mayReview(auth,row)&&auth.can('tasks.create_assign')&&moduleAllowed(auth,'tasks',row.d.stationId)&&adminReview.state==='APPROVED'&&!adminReview.taskId,
     dispatched:!!adminReview.taskId,dispatchKind:adminReview.dispatchKind,taskId:visibleTask?task.id:undefined,taskStatus:visibleTask?task.d.status:undefined};
 };
 const audit=(auth:AuthContext,rowId:string,action:string)=>recordAuditEntry(db,auth.user,'ADMINISTRATIVE_REQUEST_'+action,'ADMINISTRATIVE_REQUEST',rowId,'INFO','تحديث حالة طلب إداري');
 const notify=(userId:string)=>writeNotification(db,{userId,title:'تحديث طلب إداري',message:'راجع تبويب الطلبات الإدارية في النظام.',linkUrl:'/requests',category:'request',inAppOnly:true});
 const load=(auth:AuthContext,recordId:string)=>{const row=db.getRow('requests',recordId);if(!row||!mayRead(auth,row))return reject(403);return row;};
 router.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
 // Keep details strictly out of exception messages and HTTP logging.
 const wrap=(fn:(auth:AuthContext,req:any)=>unknown,write=false)=>(req:any,res:any,next:any)=>{
   try{const run=()=>fn(current(req.auth),req);const out=write?db.transaction(run):run();if(write)changeBus.emit('rev',db.currentRev());res.json(out);}catch(error){if(error instanceof Denied)res.status(error.status).json({error:error.message});else next(error);}
 };
 router.get('/',wrap((auth,req)=>{
   if(!canUse(auth)&&!configure(auth))return reject(403);
   const configured=policies(),choices=configured.filter(c=>eligible(c)&&canUse(auth,c.stationId)&&c.reviewerId!==auth.user.id&&auth.can('requests.create'));
   const cursor=req.query.cursor;
   const rev=db.currentRev();let after:CollectionPagePosition|null=null;
   if(cursor!==undefined){if(typeof cursor!=='string'||cursor.length>2000)return reject(400,'المؤشر غير صالح');const saved=open(cursor);if(!saved||saved.actor!==auth.user.id||saved.session!==auth.sessionId||saved.db!==db.dbId||saved.rev!==rev)return reject(409,'تغيرت البيانات، أعد تحميل القائمة');after=saved.after;}
   const items:ReturnType<typeof safeItem>[]=[],limit=300,started=Date.now();let scanned=0,complete=false;
   const stations=[...assignmentScope(auth.user,settings()).stations];
   while(items.length<30&&scanned<limit&&Date.now()-started<180){const batch=db.listCollectionPageAfter('requests',after,Math.min(30,limit-scanned),{candidateStations:stations});let count=0;
     for(const row of batch){after={position:row.p,id:row.id};scanned++;count++;if(mayRead(auth,row))items.push(safeItem(auth,row));if(items.length===30)break;}
     if(batch.length===0||count===batch.length&&batch.length<Math.min(30,limit-scanned+count)){complete=true;break;}}
   if(db.currentRev()!==rev)return reject(409,'تغيرت البيانات، أعد تحميل القائمة');
   return {categories:choices,configuration:configure(auth)?configured.filter(c=>configurable(auth,c)):undefined,items,complete,nextCursor:complete?undefined:seal({actor:auth.user.id,session:auth.sessionId,db:db.dbId,rev,after})};
 }));
 router.get('/categories',wrap(auth=>{if(!configure(auth))return reject(403);return {categories:policies().filter(c=>configurable(auth,c))};}));
 router.post('/categories',wrap((auth,req)=>{
   if(!configure(auth))return reject(403);const parsed=category.safeParse(req.body);if(!parsed.success)return reject(400,'بيانات الفئة غير صالحة');const c=parsed.data;
   if(!configurable(auth,c))return reject(403);
   if(c.enabled&&!eligible(c))return reject(403,'اختر مراجعًا نشطًا مخوّلًا من القسم والمحطة');
   const row=db.getRow('settings','singleton')!;
   if(!categoriesSchema.safeParse(row.d.administrativeRequestCategories??[]).success)return reject(409,'تعذر التحقق من سياسة الفئات الحالية');
   const existing=policies(),prior=existing.find(p=>p.id===c.id);
   if(prior&&(!configurable(auth,prior)||prior.stationId!==c.stationId||prior.departmentId!==c.departmentId||prior.reviewerId!==c.reviewerId))return reject(409,'لا تغيّر نطاق الفئة السابقة؛ عطّلها وأنشئ فئة جديدة.');
   if(!prior&&!eligible({...c,enabled:true}))return reject(403,'اختر نطاقًا ومراجعًا صالحين قبل إنشاء الفئة');
   if(prior?.enabled&&!c.enabled&&db.hasOpenAdministrativeReview(prior))return reject(409,'احسم الطلبات المعلقة والمعادة للتعديل في هذه الفئة قبل تعطيلها');
   const next=[...existing.filter(p=>p.id!==c.id),c];
   if(!categoriesSchema.safeParse(next).success)return reject(400,'تجاوز عدد الفئات الحد المسموح');
   if(JSON.stringify(existing.find(p=>p.id===c.id))===JSON.stringify(c))return {categories:existing.filter(p=>configurable(auth,p))};
   db.writeRow('settings','singleton',{...row.d,administrativeRequestCategories:next},row.p,auth.user.id);audit(auth,c.id,'POLICY');return {categories:next.filter(p=>configurable(auth,p))};
 },true));
 router.post('/',wrap((auth,req)=>{
   const parsed=input.safeParse(req.body);if(!parsed.success)return reject(400,'بيانات الطلب غير صالحة');const v=parsed.data,c=policies().find(p=>p.id===v.categoryId);
   if(!c||!eligible(c)||!canUse(auth,c.stationId)||!auth.can('requests.create')||c.reviewerId===auth.user.id)return reject(403);
   const prior=db.getRow('requests',v.id,true);if(prior){if(mayRead(auth,prior)&&prior.d.requesterId===auth.user.id&&prior.d.adminReview?.categoryId===v.categoryId&&prior.d.details===v.details)return {item:safeItem(auth,prior)};return reject(409,'معرّف الطلب مستخدم');}
   const at=new Date().toISOString();const row=db.writeRow('requests',v.id,{id:v.id,type:'GENERAL',title:'طلب إداري',details:v.details,status:'OPEN',priority:'NORMAL',departmentId:c.departmentId,stationId:c.stationId,requesterId:auth.user.id,requesterName:auth.user.fullName,requesterDepartmentId:departmentIdOf(auth.user,departmentsOf(settings())),createdAt:at,updatedAt:at,
     adminReview:{categoryId:c.id,categoryName:c.name,reviewerId:c.reviewerId,state:'PENDING',history:[{state:'PENDING',at,by:auth.user.id}]}},db.positionBounds('requests').min-1,auth.user.id);
   audit(auth,v.id,'CREATE');notify(c.reviewerId);return {item:safeItem(auth,row)};
 },true));
 router.post('/:id/review',wrap((auth,req)=>{
   const parsed=reviewInput.safeParse(req.body);if(!parsed.success)return reject(400,'حدد القرار وسببه');const row=load(auth,req.params.id),v=parsed.data,r=row.d.adminReview;
   if(!mayReview(auth,row))return reject(403);if(row.v!==v.version||r.state!=='PENDING'||r.taskId)return reject(409,'تغير الطلب، راجع حالته الحالية');
   const at=new Date().toISOString();const updated=db.writeRow('requests',row.id,{...row.d,updatedAt:at,adminReview:{...r,state:v.decision,reason:v.reason,history:[...r.history,{state:v.decision,at,by:auth.user.id,reason:v.reason}]}},row.p,auth.user.id);
   audit(auth,row.id,v.decision);notify(row.d.requesterId);return {item:safeItem(auth,updated)};
 },true));
 router.post('/:id/revise',wrap((auth,req)=>{
   const parsed=revisionInput.safeParse(req.body);if(!parsed.success)return reject(400,'أدخل تفاصيل الطلب');const row=load(auth,req.params.id),v=parsed.data,r=row.d.adminReview,c=categoryFor(row);
   if(row.d.requesterId!==auth.user.id||!auth.can('requests.create')||!c||!eligible(c))return reject(403);if(row.v!==v.version||r.state!=='RETURNED'||r.history.length>=30)return reject(409,'لا يمكن تعديل هذه النسخة');
   const at=new Date().toISOString();const updated=db.writeRow('requests',row.id,{...row.d,details:v.details,updatedAt:at,adminReview:{...r,state:'PENDING',reason:undefined,history:[...r.history,{state:'PENDING',at,by:auth.user.id}]}},row.p,auth.user.id);
   audit(auth,row.id,'REVISE');notify(c.reviewerId);return {item:safeItem(auth,updated)};
 },true));
 router.post('/:id/dispatch',wrap((auth,req)=>{
   const parsed=dispatchInput.safeParse(req.body);if(!parsed.success)return reject(400,'اختر المنفذ وأدخل موجزًا مستقلاً');const row=load(auth,req.params.id),r=row.d.adminReview,v=parsed.data;
   if(!mayReview(auth,row)||!auth.can('tasks.create_assign')||!moduleAllowed(auth,'tasks',row.d.stationId))return reject(403);
   const pool='departmentId' in v, recipientId='recipientId' in v?v.recipientId:undefined;
   const fingerprint=digest(JSON.stringify(pool?['department',v.departmentId,v.brief]:[recipientId,v.brief]));
   if(r.taskId){if(r.dispatchFingerprint===fingerprint)return {item:safeItem(auth,row)};return reject(409,'سبق إحالة هذا الطلب');}
   if(r.state!=='APPROVED'||row.v!==v.version)return reject(409,'يجب اعتماد الطلب والنسخة الحالية أولًا');
   if(v.brief===row.d.details||row.d.details.length>=20&&v.brief.includes(row.d.details))return reject(400,'اكتب موجز التنفيذ دون نسخ التفاصيل الخاصة');
   const s=settings(),departments=departmentsOf(s),scope=assignmentScope(auth.user,s),member=recipientId&&db.getRow('users',recipientId)?.d;
   const dept=pool?v.departmentId:member&&departmentIdOf(member,departments);
   if(!dept||!departmentsAtStation(row.d.stationId,departments).some(d=>d.id===dept&&!d.archived))return reject(403);
   const eligibleMember=(candidate:any)=>{
     if(!candidate||candidate.isActive===false||candidate.deletedAt||candidate.stationId!==row.d.stationId||scope.errorFor(candidate)||departmentIdOf(candidate,departments)!==dept)return false;
     const recipient=buildAuthContext(db,candidate,'administrative-assignee');return recipient.can('tasks.view')&&moduleAllowed(recipient,'tasks',row.d.stationId)&&
       canOpenScreen('tasks',findUserRole(candidate,recipient.roles),recipient.can,candidate.role==='SUPER_ADMIN')&&(!pool||!assignedWorkOnly(recipient.can));
   };
   if(pool?(!s?.taskWorkflow?.allowSelfClaim||!db.listCollection('users').some(({d})=>eligibleMember(d))):!eligibleMember(member))return reject(403,'لا يوجد مستلم مؤهل ضمن النطاق الحالي أو أن قائمة الاستلام معطلة');
   const taskId='req-task-'+digest(row.id);if(db.getRow('tasks',taskId,true))return reject(409,'معرّف التكليف مستخدم');
   const result=sync.applyAdministrativeTask(auth,{c:'tasks',id:taskId,op:'upsert',d:{id:taskId,title:'تكليف إداري',description:v.brief,...(member?{assigneeId:member.id}:{}),stationId:row.d.stationId,departmentId:dept,status:'TODO',priority:'NORMAL'}},req.ip);
   if(result.ok===false)return reject(result.code==='FORBIDDEN'?403:409,'تعذر إنشاء التكليف ضمن الصلاحيات الحالية');
   const at=new Date().toISOString(),updated=db.writeRow('requests',row.id,{...row.d,updatedAt:at,adminReview:{...r,taskId,dispatchKind:pool?'DEPARTMENT':'PERSON',dispatchFingerprint:fingerprint,history:[...r.history,{state:'DISPATCHED',at,by:auth.user.id}]}},row.p,auth.user.id);
   audit(auth,row.id,'DISPATCH');notify(row.d.requesterId);return {item:safeItem(auth,updated)};
 },true));
 return router;
}
