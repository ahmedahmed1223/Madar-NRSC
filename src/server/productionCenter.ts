import { createCipheriv,createDecipheriv,randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { ENTITY_ID_PATTERN,type EntityRow } from '../shared/collections';
import { PRODUCTION_CENTER_KINDS,productionCenterScreen,productionCenterStage,productionCenterSourceAllowed,type ProductionCenterFilter,type ProductionCenterItem,type ProductionCenterKind,type ProductionCenterPage } from '../shared/productionCenter';
import { validProductionRef } from '../shared/productionRelations';
import { WORK_FOCUS_RECORD_LABELS,type WorkFocusLink,type WorkFocusRecordKind } from '../shared/workFocus';
import { findDepartmentId } from '../shared/departments';
import { taskAssigneeId } from '../shared/assignedWork';
import { findUserRole } from '../shared/rbac';
import { canOpenScreen } from '../shared/screens';
import { moduleForCollection } from '../shared/moduleAccess';
import { matchesQuery } from '../shared/search';
import { canRead,stationBindingVisible } from './policy';
import { moduleAllowed } from './moduleAccess';
import { readWorkFocusCatalog } from './workLogFocus';
import { focusScope } from './workFocusScope';
import { relatedReader } from './productionRelations';
import { productionFocusInsights } from './productionFocusInsights';
import { evaluateBulletinReadiness } from '../shared/bulletinReadiness';
import { STORY_TYPES } from '../shared/bulletins';
import { plannedMediaAirAt } from '../shared/mediaEditorial';
import { segmentReadiness } from '../shared/production';
import { stationTimeZone } from '../shared/dates';
import { stationWall } from '../shared/stationTime';
import type { AuthContext } from './auth';
import type { CollectionPagePosition,NewsroomDatabase } from './db';

const key=randomBytes(32);
const pageSize=40,scanLimit=300,timeLimit=180,batchSize=10;
const id=z.string().regex(ENTITY_ID_PATTERN).refine(v=>v!=='.'&&v!=='..');
const filtersSchema=z.object({kind:z.enum(PRODUCTION_CENTER_KINDS).optional(),station:id.optional(),department:id.optional(),owner:id.optional(),topic:id.optional(),q:z.string().trim().max(120).optional(),cursor:z.string().max(6000).optional()}).strict();
type Cursor={a:string;s:string;db:string;rev:number;filter:string;positions:Partial<Record<ProductionCenterKind,CollectionPagePosition>>;done:ProductionCenterKind[];next:number;offset:number};
function seal(value:Cursor){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);const bytes=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64url');}
function open(token:string):Cursor|undefined{try{const bytes=Buffer.from(token,'base64url'),dec=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));dec.setAuthTag(bytes.subarray(12,28));return JSON.parse(Buffer.concat([dec.update(bytes.subarray(28)),dec.final()]).toString());}catch{return;}}
const text=(v:unknown,n=240)=>typeof v==='string'&&v.trim()?v.slice(0,n):undefined;
const isKind=(v:unknown):v is ProductionCenterKind=>typeof v==='string'&&PRODUCTION_CENTER_KINDS.some(k=>v===k);

// Evaluate only facts intrinsic to records already accepted by the center reader.
// A page is not a complete rundown, media inventory or request history.
function inspectRecord(item:ProductionCenterItem,data:EntityRow['d'],parent:EntityRow['d']|undefined,zone?:string){
  const kind=item.ref.kind;
  if(kind==='episodes'||kind==='bulletins'){
    const day=kind==='episodes'?data.broadcastDate:data.date;
    if(zone&&typeof day==='string'&&typeof data.startTime==='string'){
      const at=plannedMediaAirAt(day,data.startTime,zone);
      if(at){
        const wall=stationWall(at,zone);
        if(wall.date===day&&wall.clock.slice(0,5)===data.startTime.slice(0,5)){
          const seconds=Number(data.startTime.slice(6)||0);
          if(seconds<60)item.plannedAt=new Date(at.getTime()+seconds*1000).toISOString();
        }
      }
    }
  }
  if(kind==='episodes'&&['PLANNING','IN_PREPARATION','PREPARING','RECORDING','RECORDED','EDITING','READY','READY_FOR_BROADCAST'].includes(data.status)){
    if(!Array.isArray(data.rundown)||data.rundown.length>200)return;
    let text=0;
    for(const segment of data.rundown){
      if(!segment?.id||!['INTRO','REPORT','LIVE_INTERVIEW','NEWS_ITEM','OUTRO','DISCUSSION'].includes(segment.segmentType))continue;
      const {id,segmentType,scriptText,script,newsId}=segment;
      if([scriptText,script].some(value=>value!=null&&typeof value!=='string'))continue;
      const checks=segmentReadiness({id,segmentType,scriptText,script,newsId},{id:item.ref.id},{requests:[],media:[]});
      if(checks.some(check=>check.key==='text'&&check.state==='missing'))text++;
    }
    if(text)item.checks={text};
  }
  if(kind==='bulletinStories'&&parent?.status==='PLANNING'&&STORY_TYPES.some(type=>type.id===data.type)){
    const checks:NonNullable<ProductionCenterItem['checks']>={};
    for(const issue of evaluateBulletinReadiness(parent,[data],[],[],new Date(),zone)){
      if(issue.severity!=='blocker')continue;
      if(issue.code==='SCRIPT')checks.text=1;
      if(issue.code==='DURATION')checks.duration=1;
      if(issue.code==='APPROVAL')checks.approval=1;
    }
    if(Object.keys(checks).length)item.checks=checks;
  }
}

export function productionCenterRouter(db:NewsroomDatabase){
 const router=Router();
 router.get('/',(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const auth=req.auth!;
  const fail=(status:number,error:string)=>res.status(status).json({error});
  const role=findUserRole(auth.user,auth.roles),isAdmin=auth.user.role==='SUPER_ADMIN';
  const available=PRODUCTION_CENTER_KINDS.filter(kind=>productionCenterSourceAllowed(productionCenterScreen(kind),auth.can)&&canOpenScreen(productionCenterScreen(kind),role,auth.can,isAdmin)&&
    (!moduleForCollection(kind)||moduleAllowed(auth,moduleForCollection(kind)!)));
  if(!available.length)return fail(403,'مركز الإنتاج غير متاح لهذا الحساب.');
  const parsed=filtersSchema.safeParse(req.query);
  if(!parsed.success)return fail(400,'مرشحات مركز الإنتاج غير صالحة.');
  const {cursor,...filters}=parsed.data;
  const settings=db.getRow('settings','singleton')?.d,scope=focusScope(auth,settings);
  const zone=stationTimeZone(settings?.defaultTimezone);
  if(filters.kind&&!available.includes(filters.kind)||filters.station&&!scope.stations.some(s=>s.id===filters.station)||
    filters.department&&!scope.choices.some(d=>d.id===filters.department))return fail(403,'المرشح خارج نطاقك الحالي.');
  const unrestricted=scope.manages({stationIds:[],departmentIds:[]});
  const cache=new Map<string,any>();
  const lookup=(collection:Parameters<NewsroomDatabase['getRow']>[0],id?:string)=>{
    if(!id)return;
    const k=collection+':'+id;
    if(!cache.has(k)){const row=db.getRow(collection,id);cache.set(k,row&&!row.deleted&&!row.d?.deletedAt?row.d:undefined);}
    return cache.get(k);
  };
  const ownerFor=(id?:string)=>{
    const user=lookup('users',id);
    return user&&canRead(auth,'users',user,lookup)&&stationBindingVisible(auth,user.stationId,settings)&&scope.visible({stationIds:user.stationId?[user.stationId]:[],departmentIds:findDepartmentId(user,scope.departments)?[findDepartmentId(user,scope.departments)!]:[]})?
      {id:user.id,name:text(user.fullName)||user.id}:undefined;
  };
  if(filters.owner&&!ownerFor(filters.owner))return fail(403,'المسؤول خارج نطاقك الحالي.');
  const topics=readWorkFocusCatalog(db).filter(scope.visible);
  const topic=filters.topic?topics.find(t=>t.id===filters.topic):undefined;
  if(filters.topic&&!topic)return fail(404,'المحدد غير متاح.');
  const rev=db.currentRev(),fingerprint=JSON.stringify(filters);
  const state:Cursor=cursor?open(cursor)!:{a:auth.user.id,s:auth.sessionId,db:db.dbId,rev,filter:fingerprint,positions:{},done:[],next:0,offset:0};
  if(!state||state.a!==auth.user.id||state.s!==auth.sessionId||state.db!==db.dbId||state.rev!==rev||state.filter!==fingerprint)
    return fail(409,'تغيّرت البيانات؛ حدّث العرض ثم أعد المحاولة.');
  const types=filters.kind?[filters.kind]:available;
  const reader=relatedReader(db,auth),focusReader=reader.readFocusRecord;
  const items:ProductionCenterItem[]=[],insightLinks:WorkFocusLink[]=[];
  const seen=new Set<string>();
  const allowBinding=(stationId?:string,departmentId?:string,ownerId?:string)=>(
    stationBindingVisible(auth,stationId,settings)&&(!topic?.stationIds.length||!!stationId&&topic.stationIds.includes(stationId))&&(!topic?.departmentIds.length||!!departmentId&&topic.departmentIds.includes(departmentId))&&(!filters.station||stationId===filters.station)&&(!filters.department||departmentId===filters.department)&&
    ((stationId||departmentId)?scope.visible({stationIds:stationId?[stationId]:[],departmentIds:departmentId?[departmentId]:[]}):unrestricted||ownerId===auth.user.id)
  );
  const project=(kind:ProductionCenterKind,id:string,candidate?:EntityRow)=>{
    if(!types.includes(kind)||seen.has(kind+':'+id))return;
    seen.add(kind+':'+id);
    const ref=validProductionRef(kind,id); if(!ref)return;
    if(kind==='productionCards'&&!candidate)candidate=db.getRow(kind,id)??undefined;
    if(kind==='productionCards'&&candidate?.d?.steps!==undefined&&(!Array.isArray(candidate.d.steps)||candidate.d.steps.some((step:unknown)=>!step||typeof step!=='object')))return;
    const row=reader.read(ref,candidate);if(!row)return;
    const data=row.d;
    const ownerId=kind==='tasks'?taskAssigneeId(data):kind==='news'?data.authorId:kind==='bulletins'?data.editorId:kind==='bulletinStories'?data.writerId:
      kind==='productionCards'?data.ownerId:kind==='media'?data.ownerId||data.uploadedById:kind==='requests'?data.assigneeId||data.requesterId:data.producerId;
    const owner=ownerFor(ownerId);
    if(filters.owner&&owner?.id!==filters.owner)return;
    const base=reader.projected(ref,row);
    let binding:{stationId?:string;departmentId?:string}|undefined;
    let link:WorkFocusLink|undefined;
    if(Object.hasOwn(WORK_FOCUS_RECORD_LABELS,kind)){
      const record=focusReader({kind:kind as WorkFocusRecordKind,recordId:id},{...data,id});
      binding=record?.bindings.find(b=>allowBinding(b.stationId,b.departmentId,ownerId));
      if(!binding)return;
      link=record?.view({stationIds:binding.stationId?[binding.stationId]:[],departmentIds:binding.departmentId?[binding.departmentId]:[]} as any)??undefined;
    }else{
      const departmentId=text(data.departmentId||findDepartmentId(lookup('users',ownerId),scope.departments),128);
      const stationId=base.stationId;
      if(!allowBinding(stationId,departmentId,ownerId))return;
      binding={stationId,departmentId};
    }
    if(!matchesQuery(filters.q??'',base.title,owner?.name))return;
    // Canonical source links only; timestamps are planned dates or recorded source states, never evidence of delivery.
    const item:ProductionCenterItem={ref,title:base.title,path:base.path,status:base.status,
      stage:productionCenterStage(kind,base.status),stationId:binding.stationId,departmentId:binding.departmentId,
      owner,dueAt:text(base.dueAt||(kind==='episodes'?data.broadcastDate:kind==='bulletins'?data.date:undefined),64),date:text(link?.date||data.createdAt,64)};
    if(kind==='bulletins'||kind==='episodes'||kind==='bulletinStories'){
      const parent=kind==='bulletinStories'?reader.read({kind:'bulletins',id:data.bulletinId})?.d:undefined;
      // Legacy malformed content should leave the source accessible, with no inferred blocker.
      try{inspectRecord(item,data,parent,zone);}catch{delete item.checks;}
    }
    items.push(item);
    if(link&&scope.manages({stationIds:binding.stationId?[binding.stationId]:[],departmentIds:binding.departmentId?[binding.departmentId]:[]}))
      insightLinks.push(link);
  };
  const deadline=performance.now()+timeLimit;
  let scanned=0,complete=false;
  if(topic){
    // Authoritative one-topic links, not all records or a guessed title match.
    const refs:unknown=JSON.parse(db.getMeta('work-focus:v1:links:'+topic.id)||'[]');
    const direct=Array.isArray(refs)?[...new Map(refs.flatMap(x=>isKind(x?.kind)&&typeof x?.recordId==='string'?[[x.kind+':'+x.recordId,x] as const]:[])).values()]:[];
    while(state.offset<direct.length&&scanned<scanLimit&&items.length<pageSize&&performance.now()<deadline){
      const next=direct[state.offset++];scanned++;project(next.kind,next.recordId);
    }
    complete=state.offset>=direct.length;
  }else{
    while(state.done.length<types.length&&scanned<scanLimit&&items.length<pageSize&&performance.now()<deadline){
      const kind=types[state.next%types.length];state.next=(state.next+1)%types.length;
      if(state.done.includes(kind))continue;
      // Cards may bind several stations by step; never discard their valid alternate bindings in SQL.
      const stations=kind==='productionCards'?undefined:filters.station?[filters.station]:unrestricted?undefined:scope.stations.map(s=>s.id);
      const requested=Math.min(batchSize,scanLimit-scanned);
      const batch=db.listCollectionPageAfter(kind,state.positions[kind]??null,requested,{candidateStations:stations});
      let consumed=0;
      for(const row of batch){scanned++;consumed++;state.positions[kind]={position:row.p,id:row.id};project(kind,row.id,row);
        if(items.length>=pageSize||scanned>=scanLimit||performance.now()>=deadline)break;}
      if(!batch.length||consumed===batch.length&&batch.length<requested)state.done.push(kind);
    }
    complete=state.done.length>=types.length;
  }
  const insights=productionFocusInsights(db,auth,focusReader,insightLinks);
  const insightMap=new Map(insights.items.map(i=>[i.key,i]));
  for(const item of items)item.insight=insightMap.get(item.ref.kind+':'+item.ref.id);
  if(db.currentRev()!==rev)return fail(409,'تغيّرت البيانات؛ حدّث العرض.');
  const response:ProductionCenterPage={scope:{userId:auth.user.id,dbId:db.dbId},items,complete,stations:scope.stations,departments:scope.choices,
    topics:topics.slice(0,200).map(t=>({id:t.id,title:t.title})),topicsPartial:topics.length>200,kinds:available,
    ...(!complete&&{nextCursor:seal(state)})};
  return res.json(response);
 });
 return router;
}
