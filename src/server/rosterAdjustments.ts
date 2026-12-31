import { createHash,randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { NewsroomDatabase } from './db';
import type { AuthContext } from './auth';
import type { User } from '../types';
import { departmentIdOf,departmentsOf,departmentStationIds } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import { assignedWorkOnly } from '../shared/assignedWork';
import { rosterScope } from '../shared/rosterScope';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { addDaysIso,stationTimeZone } from '../shared/dates';
import { rosterHours,rosterEntryWindow,rosterClockMinutes,type RosterEntry } from '../shared/roster';
import { leaveOverlapsShift } from '../shared/rosterLeaves';
import { stationBindingVisible } from './policy';
import { moduleAllowed } from './moduleAccess';
import { rosterCenterPolicy } from './rosterCenterPolicy';
import { projectDatabaseRoster } from './rosterProjection';
import { approvedRosterLeaves } from './rosterLeaves';
import { insufficientRosterRest } from './rosterRest';
import { hrAllowed } from './hrAccess';
import { recordAuditEntry } from './businessAudit';
import { nextHrApproval } from '../shared/hrLeavePolicy';
import type { RosterAdjustment as Adjustment,RosterAdjustmentSummary } from '../shared/rosterCenter';
import type { HrScope } from '../shared/hrLeavePolicy';

const key=(s:HrScope)=>'roster:adjustment:v1:'+createHash('sha256').update(JSON.stringify([s.stationId,s.departmentId])).digest('hex');
export function readAdjustments(db:NewsroomDatabase,s:HrScope):Adjustment[]{return JSON.parse(db.getMeta(key(s))??'[]');}
const id=z.string().regex(ENTITY_ID_PATTERN);
const scopeSchema=z.object({stationId:id,departmentId:id});
const windowSchema=z.object({from:z.iso.date(),to:z.iso.date(),stationId:id.optional(),departmentId:id.optional()}).strict()
  .refine(w=>w.from<=w.to&&w.to<=addDaysIso(w.from,61)&&!!w.stationId===!!w.departmentId);
const submission=z.object({shiftId:id,start:z.string(),end:z.string()}).strict().refine(x=>rosterClockMinutes(x.start)!==null&&rosterClockMinutes(x.end)!==null&&x.start!==x.end);
const action=scopeSchema.extend({revision:z.number().int().positive(),action:z.enum(['APPROVE','REJECT','HR_APPROVE','HR_REJECT','WITHDRAW'])}).strict();
export const adjustmentSummary=(r:Adjustment):RosterAdjustmentSummary=>{const {steps,shiftVersion,shiftId,approval,...rest}=r;return {...rest,nextApproval:r.status==='PENDING'?nextHrApproval(approval,steps):null};};
export function rosterAdjustmentRouter(db:NewsroomDatabase){
  const router=Router();
  const settings=()=>db.getRow('settings','singleton')?.d;
  const ownScope=(a:AuthContext)=>({stationId:a.user.stationId??'',departmentId:departmentIdOf(a.user,departmentsOf(settings()))});
  const access=(a:AuthContext,s:HrScope)=>{
    const departments=departmentsOf(settings()), d=departments.find(d=>d.id===s.departmentId&&!d.archived);
    return !!a.user.isActive&&!a.user.deletedAt&&!assignedWorkOnly(a.can)&&!!d&&stationsOf(settings()).some(st=>st.id===s.stationId)&&
      departmentStationIds(d,departments)?.includes(s.stationId)!==false&&moduleAllowed(a,'planning',s.stationId)&&stationBindingVisible(a,s.stationId,settings());
  };
  const manager=(a:AuthContext,s:HrScope)=>access(a,s)&&rosterScope(a.user,a.can,settings()).canManageDepartment(s.departmentId);
  const member=(s:HrScope,id:string)=>{const u=db.getRow('users',id)?.d as User|undefined;
    return u?.isActive&&!u.deletedAt&&u.stationId===s.stationId&&departmentIdOf(u,departmentsOf(settings()))===s.departmentId?u:undefined;};
  const failure=(res:any,status:number,error:string)=>res.status(status).json({error});
  const proposalValid=(s:HrScope,row:Adjustment)=>{
    const source=db.getRow('roster',row.shiftId);
    if(!source||source.v!==row.shiftVersion||source.deleted||source.d.deletedAt||source.d.userId!==row.userId||
      source.d.departmentId!==s.departmentId||(source.d.stationId??member(s,row.userId)?.stationId)!==s.stationId)return false;
    const zone=stationTimeZone(settings()?.defaultTimezone)??'UTC';
    const old=rosterEntryWindow(source.d,zone);
    const proposed={...source.d,startTime:row.start,endTime:row.end,shiftLabel:'طلب تعديل'} as RosterEntry;
    const slot=rosterEntryWindow(proposed,zone);
    if(!old||old.start<=Date.now()||!slot||slot.start<=Date.now())return false;
    const nearby=projectDatabaseRoster(db,addDaysIso(row.date,-1),addDaysIso(row.date,1)).filter(e=>e.userId===row.userId&&e.id!==row.shiftId);
    const minimum=rosterCenterPolicy(db,s).minRestMinutes??0;
    if(nearby.some(e=>{const w=rosterEntryWindow(e,zone);return !!w&&w.start<slot.end&&slot.start<w.end||insufficientRosterRest(proposed,e,minimum,zone);}))return false;
    return !approvedRosterLeaves(db,[row.userId],addDaysIso(row.date,-1),addDaysIso(row.date,1)).some(leave=>leaveOverlapsShift(leave,proposed));
  };
  router.use((_req,res,next)=>{res.setHeader('Cache-Control','private, no-store');next();});
  router.get('/',(req,res)=>{
    const parsed=windowSchema.safeParse(req.query);if(!parsed.success)return failure(res,400,'حدد فترة لا تتجاوز 62 يومًا.');
    const a=req.auth!,w=parsed.data,s=w.stationId&&w.departmentId?{stationId:w.stationId,departmentId:w.departmentId}:ownScope(a);
    const isTeam=!!w.stationId;
    if(!access(a,s)||isTeam&&!manager(a,s))return failure(res,403,'لا تملك نطاق الطلبات.');
    const policy=rosterCenterPolicy(db,s);
    const rows=readAdjustments(db,s).filter(r=>r.date>=w.from&&r.date<=w.to&&(isTeam?!!member(s,r.userId):r.userId===a.user.id));
    const eligible=isTeam||!policy.allowScheduleRequests?[]:projectDatabaseRoster(db,w.from,w.to).filter(e=>e.userId===a.user.id&&!e.generatedFrom&&
      (rosterEntryWindow(e,stationTimeZone(settings()?.defaultTimezone)??'UTC')?.start??0)>Date.now()&&e.departmentId===s.departmentId&&(e.stationId??s.stationId)===s.stationId)
      .map(e=>({id:e.id,date:e.date,label:rosterHours(e)?.label,start:rosterHours(e)?.start,end:rosterHours(e)?.end}));
    res.json({rows:rows.map(adjustmentSummary),eligible,enabled:policy.allowScheduleRequests===true,canManage:isTeam});
  });
  router.post('/',(req,res)=>{
    const parsed=submission.safeParse(req.body);if(!parsed.success)return failure(res,400,'حدد مناوبة وأوقات صالحة.');
    const a=req.auth!,s=ownScope(a);
    if(!access(a,s)||!rosterCenterPolicy(db,s).allowScheduleRequests)return failure(res,403,'طلبات التعديل غير مفعلة في القسم.');
    const result=db.transaction(()=>{
      const policy=rosterCenterPolicy(db,s,true);
      if(!policy.allowScheduleRequests)return {status:403,error:'أوقفت سياسة القسم طلبات التعديل.'};
      const rows:Adjustment[]=JSON.parse(db.lockMeta(key(s),'[]')??'[]');
      const source=db.getRow('roster',parsed.data.shiftId),hours=source&&rosterHours(source.d);
      if(!source||!hours||source.d.generatedFrom||source.d.userId!==a.user.id)return {status:400,error:'اختر مناوبة منشورة لك.'};
      if(rows.some(r=>r.shiftId===source.id&&['PENDING','APPROVED_FOR_REVIEW'].includes(r.status)&&r.shiftVersion===source.v)||rows.length>=2500)
        return {status:409,error:'يوجد طلب سابق لهذه المناوبة أو بلغ السجل حدّه.'};
      const row:Adjustment={...s,id:randomUUID(),userId:a.user.id,userName:a.user.fullName,shiftId:source.id,shiftVersion:source.v,date:source.d.date,
        originalStart:hours.start,originalEnd:hours.end,start:parsed.data.start,end:parsed.data.end,approval:policy.scheduleRequestApproval??'MANAGER',status:'PENDING',revision:1,createdAt:new Date().toISOString()};
      if(row.start===row.originalStart&&row.end===row.originalEnd||!proposalValid(s,row))return {status:409,error:'الأوقات المقترحة متعارضة أو لم تعد المناوبة متاحة.'};
      db.setMeta(key(s),JSON.stringify([...rows,row]));recordAuditEntry(db,a.user,'ROSTER_ADJUST_REQUEST','ROSTER',row.id,'INFO','طلب تعديل مناوبة');
      return {row};
    });
    if('error'in result)return failure(res,result.status,result.error);
    res.status(201).json(adjustmentSummary(result.row));
  });
  router.patch('/:id',(req,res)=>{
    const parsed=action.safeParse(req.body);if(!parsed.success)return failure(res,400,'القرار غير صالح.');
    const {stationId,departmentId,revision,action:decision}=parsed.data,s={stationId,departmentId},a=req.auth!;
    const isHr=decision.startsWith('HR_'),withdraw=decision==='WITHDRAW';
    if(!access(a,s)||(!withdraw&&(isHr?!hrAllowed(db,a,s,'hr.approve'):!manager(a,s))))return failure(res,403,'لا تملك صلاحية القرار.');
    const result=db.transaction(()=>{
      const rows:Adjustment[]=JSON.parse(db.lockMeta(key(s),'[]')??'[]'),i=rows.findIndex(row=>row.id===req.params.id);
      const before=rows[i];
      if(!before||!member(s,before.userId)||withdraw&&before.userId!==a.user.id||!withdraw&&before.userId===a.user.id)return {status:404,error:'الطلب غير متاح.'};
      if(before.revision!==revision||before.status!=='PENDING')return {status:409,error:'تغير الطلب؛ حدّث الصفحة.'};
      const next={...before,revision:revision+1,steps:{...before.steps}};
      if(withdraw)next.status='WITHDRAWN';
      else{
        const stage=isHr?'HR':'MANAGER';
        if(nextHrApproval(before.approval,before.steps)!==stage||[before.steps?.manager,before.steps?.hr].includes(a.user.id))return {status:403,error:'مرحلة غير متاحة أو قرار سابق من الحساب نفسه.'};
        if(decision.endsWith('REJECT'))next.status='REJECTED';
        else{
          if(!proposalValid(s,before))return {status:409,error:'تغيرت المناوبة أو تعارض التوقيت؛ لا يمكن اعتماد الطلب.'};
          if(isHr)next.steps.hr=a.user.id;else next.steps.manager=a.user.id;
          if(!nextHrApproval(next.approval,next.steps))next.status='APPROVED_FOR_REVIEW';
        }
      }
      rows[i]=next;db.setMeta(key(s),JSON.stringify(rows));recordAuditEntry(db,a.user,'ROSTER_ADJUST_DECISION','ROSTER',next.id,'INFO','مراجعة طلب تعديل دون تغيير الجدول');
      return {row:next};
    });
    if('error'in result)return failure(res,result.status,result.error);
    res.json(adjustmentSummary(result.row));
  });
  return router;
}
