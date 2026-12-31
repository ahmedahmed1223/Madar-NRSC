import { Router } from 'express';
import { createHash,randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { NewsroomDatabase } from './db';
import type { User } from '../types';
import { departmentIdOf,departmentsOf } from '../shared/departments';
import { hrAllowed } from './hrAccess';
import { leaveRequestsForUsers } from './rosterLeaves';
import { moduleAllowed } from './moduleAccess';
import { HR_ATTACHMENT_PREFIX } from './storedSecrets';
import { recordAuditEntry } from './businessAudit';

const MAX_BYTES=256*1024, MAX_FILES=100, MAX_TOTAL=25*1024*1024, MAX_PER=2;
const quotaKey='hr:attachment:quota:v1';
const attachmentId=z.string().uuid();
const upload=z.object({mime:z.enum(['application/pdf','image/png','image/jpeg']),data:z.string().min(1).max(Math.ceil(MAX_BYTES/3)*4).regex(/^[A-Za-z0-9+/]+={0,2}$/)}).strict();
type Mime=z.infer<typeof upload>['mime'];
type Item={id:string;mime:Mime;size:number;at:string;data:string};
const metadata=({data,...rest}:Item)=>rest;
const key=(id:string)=>HR_ATTACHMENT_PREFIX+createHash('sha256').update(id).digest('hex');
const ext:Record<Mime,string>={'application/pdf':'pdf','image/png':'png','image/jpeg':'jpg'};
const valid=(mime:Mime,buffer:Buffer)=>{
  if(buffer.length>MAX_BYTES||buffer.length<12)return false;
  if(mime==='application/pdf')return buffer.subarray(0,5).toString('ascii')==='%PDF-'&&buffer.subarray(-16).toString('ascii').trimEnd().endsWith('%%EOF');
  if(mime==='image/png')return buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&buffer.subarray(-8,-4).toString('ascii')==='IEND';
  return buffer[0]===0xff&&buffer[1]===0xd8&&buffer[2]===0xff&&buffer.at(-2)===0xff&&buffer.at(-1)===0xd9;
};
/** No generic media records, public URLs, file names or bulk export. Untrusted
 * attachments are download-only; signature validation is not malware scanning. */
export function hrAttachmentRouter(db:NewsroomDatabase){
  const router=Router({mergeParams:true});
  router.use((_req,res,next)=>{res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Content-Type-Options','nosniff');next();});
  function auth(req:any){
    const id=String(req.params.id??''),m=/^([A-Za-z0-9_-]+)\.[0-9a-f-]{36}$/.exec(id);
    if(!m||!req.auth)return null;
    const userId=Buffer.from(m[1],'base64url').toString('utf8'),actor=req.auth;
    if(Buffer.from(userId).toString('base64url')!==m[1]||!actor.user.isActive||actor.user.deletedAt)return null;
    const user=db.getRow('users',userId)?.d as User|undefined;
    if(!user?.isActive||user.deletedAt)return null;
    const row=leaveRequestsForUsers(db,[userId]).find(row=>row.id===id);
    if(!row?.stationId||!moduleAllowed(actor,'planning',row.stationId))return null;
    const own=userId===actor.user.id;
    if(!own&&(
      ['SUPER_ADMIN','ADMIN'].includes(user.role)&&actor.user.role!=='SUPER_ADMIN'||user.stationId!==row.stationId||
      departmentIdOf(user,departmentsOf(db.getRow('settings','singleton')?.d))!==row.departmentId||
      !hrAllowed(db,actor,{stationId:row.stationId,departmentId:row.departmentId},'hr.attachments_view')))return null;
    return {row,own,userId,actor,editable:own&&row.status==='PENDING'&&!row.hrApprovals?.manager&&!row.hrApprovals?.hr};
  }
  const missing=(res:any)=>res.status(404).json({error:'المرفق أو الطلب غير متاح.'});
  const unavailable=(res:any)=>res.status(409).json({error:'تخزين المرفقات المحمية غير مفعّل؛ يتطلب مفتاح تشفير الخادم.'});
  const read=(k:string,locked=false):Item[]=>{
    const raw=locked?db.lockMeta(k):db.getMeta(k);
    return raw?JSON.parse(db.openHrAttachment(k,raw)):[];
  };
  router.get('/',(req,res)=>{
    const allowed=auth(req);if(!allowed)return missing(res);
    if(!db.hasStoredSecretsEncryption())return res.json({enabled:false,editable:false,rows:[],maxBytes:MAX_BYTES,maxFiles:MAX_PER});
    res.json({enabled:true,editable:allowed.editable,rows:read(key(allowed.row.id)).map(metadata),maxBytes:MAX_BYTES,maxFiles:MAX_PER});
  });
  router.post('/',(req,res)=>{
    const allowed=auth(req);if(!allowed||!allowed.editable)return missing(res);
    if(!db.hasStoredSecretsEncryption())return unavailable(res);
    const parsed=upload.safeParse(req.body);
    if(!parsed.success)return res.status(400).json({error:'صيغة أو حجم المرفق غير مقبول.'});
    const bytes=Buffer.from(parsed.data.data,'base64');
    if(bytes.toString('base64')!==parsed.data.data||!valid(parsed.data.mime,bytes))return res.status(400).json({error:'نوع المرفق أو توقيعه غير مطابق.'});
    const result=db.transaction(()=>{
      const current=auth(req);if(!current?.editable)return null;
      const k=key(current.row.id),q=JSON.parse(db.lockMeta(quotaKey,'{"count":0,"bytes":0}')??'{}'),items=read(k,true);
      if(!Number.isSafeInteger(q.count)||!Number.isSafeInteger(q.bytes)||q.count<0||q.bytes<0||items.length>=MAX_PER||q.count>=MAX_FILES||q.bytes+bytes.length>MAX_TOTAL)return null;
      const item:Item={id:randomUUID(),mime:parsed.data.mime,size:bytes.length,at:new Date().toISOString(),data:parsed.data.data};
      db.setMeta(k,db.sealHrAttachment(k,JSON.stringify([...items,item])));
      db.setMeta(quotaKey,JSON.stringify({count:q.count+1,bytes:q.bytes+item.size}));
      recordAuditEntry(db,current.actor.user,'HR_ATTACHMENT_ADD','LEAVE',current.row.id,'INFO','إضافة مرفق HR محمي');
      return metadata(item);
    });
    if(!result)return res.status(409).json({error:'بلغت المرفقات الحد أو تغير الطلب.'});
    res.status(201).json(result);
  });
  router.get('/:attachmentId',(req,res)=>{
    const allowed=auth(req);if(!allowed||!attachmentId.safeParse(req.params.attachmentId).success)return missing(res);
    if(!db.hasStoredSecretsEncryption())return unavailable(res);
    const item=read(key(allowed.row.id)).find(i=>i.id===req.params.attachmentId);if(!item)return missing(res);
    res.setHeader('Content-Security-Policy',"default-src 'none'; sandbox");
    res.type(item.mime).attachment('hr-attachment.'+ext[item.mime]).send(Buffer.from(item.data,'base64'));
  });
  router.delete('/:attachmentId',(req,res)=>{
    const allowed=auth(req);if(!allowed?.editable||!attachmentId.safeParse(req.params.attachmentId).success)return missing(res);
    const result=db.transaction(()=>{
      const current=auth(req);if(!current?.editable)return false;
      const k=key(current.row.id),q=JSON.parse(db.lockMeta(quotaKey,'{"count":0,"bytes":0}')??'{}'),items=read(k,true);
      const item=items.find(i=>i.id===req.params.attachmentId);
      if(!item||!Number.isSafeInteger(q.count)||!Number.isSafeInteger(q.bytes)||q.count<1||q.bytes<item.size)return false;
      const next=items.filter(i=>i.id!==item.id);
      if(next.length)db.setMeta(k,db.sealHrAttachment(k,JSON.stringify(next)));else db.deleteMeta(k);
      db.setMeta(quotaKey,JSON.stringify({count:q.count-1,bytes:q.bytes-item.size}));
      recordAuditEntry(db,current.actor.user,'HR_ATTACHMENT_REMOVE','LEAVE',current.row.id,'INFO','إلغاء إتاحة مرفق HR محمي');
      return true;
    });
    if(!result)return missing(res);
    res.json({revoked:true});
  });
  return router;
}
