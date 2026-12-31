import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import type { NewsroomDatabase } from './db';
import type { AuthContext } from './auth';

export const DUPLICATE_TRASH_DAYS=30;
const key=randomBytes(32);
type Cursor={at:string;id:string;actor:string;session:string;db:string;rev:number};
export function duplicateTrashCursor(db:NewsroomDatabase,auth:AuthContext,at:string,id:string){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  const value:Cursor={at,id,actor:auth.user.id,session:auth.sessionId,db:db.dbId,rev:db.currentRev()};
  const payload=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),payload]).toString('base64url');
}
export function readDuplicateTrashCursor(db:NewsroomDatabase,auth:AuthContext,token:string):{at:string;id:string}|undefined{
  if(token.length>1500||!/^[A-Za-z0-9_-]+$/.test(token))return;
  try{
    const bytes=Buffer.from(token,'base64url');
    const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
    decipher.setAuthTag(bytes.subarray(12,28));
    const cursor=JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString()) as Cursor;
    if(cursor.actor===auth.user.id&&cursor.session===auth.sessionId&&cursor.db===db.dbId&&cursor.rev===db.currentRev()&&
       typeof cursor.id==='string'&&ENTITY_ID_PATTERN.test(cursor.id)&&Number.isFinite(Date.parse(cursor.at))) return {at:cursor.at,id:cursor.id};
  }catch{}
}
const safeId=(id:unknown):id is string=>typeof id==='string'&&ENTITY_ID_PATTERN.test(id)&&id!=='.'&&id!=='..';
const object=(x:unknown):x is Record<string,any>=>!!x&&typeof x==='object'&&!Array.isArray(x);
type Tombstone=NonNullable<ReturnType<NewsroomDatabase['getWorkLogTombstone']>>;
/** Legacy duplicates are recoverable only with exact canonical tombstone, predecessor and latest deletion audit evidence. */
export function verifyDuplicateDeletion(db:NewsroomDatabase,row:Tombstone,station:string|undefined,now=Date.now()){
  const d=row.data;
  const deleted=Date.parse(row.deletedAt);
  if(!object(d)||d.id!==row.id||!safeId(row.id)||!safeId(d.employeeId)||!safeId(d.departmentId)||
    !['recorded','pending','returned'].includes(d.status)||d.deletedAt||!safeId(station)||
    !/^\d{4}-\d{2}-\d{2}$/.test(d.workDate??'')||row.version<=1||!row.deletedBy||!Number.isFinite(deleted)||
    deleted>now||now-deleted>=DUPLICATE_TRASH_DAYS*86400000)return;
  let history:unknown;
  try{history=db.getHistoryVersion('workLogEntries',row.id,row.version-1);}catch{return;}
  if(!object(history))return;
  if(d.templateSnapshot!==undefined&&(!object(d.templateSnapshot)||!Array.isArray(d.templateSnapshot.fields)||d.templateSnapshot.fields.some((field:unknown)=>!object(field)||typeof field.id!=='string')))return;
  if(!safeId(d.templateId)||!object(d.values))return;
  for(const field of ['id','employeeId','departmentId','stationId','status','workDate','templateId','values','source','delivery'])
    if(!isDeepStrictEqual(history[field],d[field]))return;
  const event=db.listAuditEntriesForTarget('WORK_LOG',row.id,20).map(r=>r.d).find(e=>
    ['WORK_LOG_DUPLICATE_DELETED','WORK_LOG_DELETE','WORK_LOG_DUPLICATE_RESTORED','WORK_LOG_RESTORED'].includes(e?.actionType));
  if(!event||event.actionType!=='WORK_LOG_DUPLICATE_DELETED'||event.userId!==row.deletedBy||
    !Number.isFinite(Date.parse(event.timestamp))||Date.parse(event.timestamp)<deleted||Date.parse(event.timestamp)-deleted>10000||
    typeof event.details!=='string')return;
  const prefix='حُذف المكرّر '+row.id+' · بقي الأصل ';
  const suffix=' · الموظف '+d.employeeId+' · القسم '+d.departmentId+' · المحطة '+station+
    ' · تاريخ الإنجاز '+d.workDate+' · السبب ';
  if(!event.details.startsWith(prefix))return;
  const at=event.details.indexOf(suffix,prefix.length);
  if(at<0)return;
  const originalId=event.details.slice(prefix.length,at),reason=event.details.slice(at+suffix.length);
  if(!safeId(originalId)||originalId===row.id||reason.trim().length<3||reason.length>500)return;
  return {data:d,originalId,reason,deletedAt:row.deletedAt,deletedBy:row.deletedBy,version:row.version,position:row.position};
}

/** Refuse true duplicate work even when a row is currently returned; it could be re-approved later.
 * No title inference, and identical media/task or delivery identity cannot be counted twice. */
export function duplicateRestoreConflict(data:Record<string,any>,candidate:Record<string,any>,station:string|undefined,otherStation:string|undefined){
  if(candidate.deletedAt||candidate.id===data.id||candidate.employeeId!==data.employeeId||candidate.workDate!==data.workDate)return false;

  const sameSource=object(data.source)&&object(candidate.source)&&data.source.kind===candidate.source.kind&&data.source.id===candidate.source.id;
  if(sameSource&&data.templateSnapshot?.profile==='photography'&&candidate.templateSnapshot?.profile==='photography'&&data.source.kind==='task')return true;
  if(candidate.departmentId!==data.departmentId||station!==otherStation)return false;
  if(sameSource&&data.templateId===candidate.templateId&&!data.delivery&&!candidate.delivery&&['task','media'].includes(data.source.kind))return true;
  if(sameSource&&data.delivery?.completedAt&&data.delivery.completedAt===candidate.delivery?.completedAt&&data.delivery.stepId===candidate.delivery?.stepId)return true;
  return data.templateId===candidate.templateId&&object(data.values)&&object(candidate.values)&&
    isDeepStrictEqual(data.values,candidate.values)&&isDeepStrictEqual(data.source,candidate.source);
}

/** Ordinary tombstones retain the exact payload and audit, but older deletes
 * did not always save predecessor history. Such rows can be displayed, not restored. */
export function verifyOrdinaryDeletion(db:NewsroomDatabase,row:Tombstone,station:string|undefined,now=Date.now()){
  const d=row.data, deleted=Date.parse(row.deletedAt);
  if(!object(d)||d.id!==row.id||!safeId(row.id)||!safeId(d.employeeId)||!safeId(d.departmentId)||
    !safeId(station)||!['recorded','pending','returned'].includes(d.status)||d.deletedAt||!row.deletedBy||row.version<=1||
    !/^\d{4}-\d{2}-\d{2}$/.test(d.workDate??'')||!Number.isFinite(deleted)||deleted>now||now-deleted>=DUPLICATE_TRASH_DAYS*86400000)return;
  if(d.templateSnapshot!==undefined&&(!object(d.templateSnapshot)||!Array.isArray(d.templateSnapshot.fields)||d.templateSnapshot.fields.some((f:unknown)=>!object(f)||typeof f.id!=='string')))return;
  if(!safeId(d.templateId)||!object(d.values))return;
  const event=db.listAuditEntriesForTarget('WORK_LOG',row.id,20).map(r=>r.d).find(e=>
    ['WORK_LOG_DUPLICATE_DELETED','WORK_LOG_DELETE','WORK_LOG_DUPLICATE_RESTORED','WORK_LOG_RESTORED'].includes(e?.actionType));
  if(!event||event.actionType!=='WORK_LOG_DELETE'||event.userId!==row.deletedBy||!Number.isFinite(Date.parse(event.timestamp))||
    Date.parse(event.timestamp)<deleted||Date.parse(event.timestamp)-deleted>10000||typeof event.details!=='string')return;
  const prefix='حذف إنجاز '+row.id+' · السبب ';
  const raw=event.details.startsWith(prefix)?event.details.slice(prefix.length):null;
  const reason=raw&&raw.length<=500?raw:null;
  let predecessor:unknown;
  try{predecessor=db.getHistoryVersion('workLogEntries',row.id,row.version-1);}catch{}
  return {data:d,reason,deletedAt:row.deletedAt,deletedBy:row.deletedBy,deletedByName:event.userName||null,version:row.version,position:row.position,
    restorable:object(predecessor)&&isDeepStrictEqual(predecessor,d)};
}
export function exactRestorableProof(db:NewsroomDatabase,row:Tombstone){
  try{return isDeepStrictEqual(db.getHistoryVersion('workLogEntries',row.id,row.version-1),row.data);}catch{return false;}
}
