import { Router, type Response } from 'express';
import { z } from 'zod';
import { addDaysIso } from '../shared/dates';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { departmentsOf, departmentStationIds } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import type { HrLeavePolicy, HrScope } from '../shared/hrLeavePolicy';
import { hrLeaveSummary } from '../shared/hrLeaveSummary';
import { hrAllowed, hrMember, hrRights, type HrRight } from './hrAccess';
import { appendHrPosting, hrPolicies, hrPolicyForPeriod, readHrLedger, saveHrPolicies } from './hrLedger';
import type { NewsroomDatabase } from './db';
import type { User } from '../types';
import { departmentIdOf } from '../shared/departments';
import { recordAuditEntry } from './businessAudit';
import { leaveRequestsForUsers } from './rosterLeaves';

const id = z.string().regex(ENTITY_ID_PATTERN);
const typeId = z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/);
const scopeSchema = z.object({ stationId: id, departmentId: id });
const types = z.array(z.object({ id:typeId,label:z.string().trim().min(1).max(80),
  unit:z.enum(['NONE','DAYS','MINUTES']),approval:z.enum(['MANAGER','HR','BOTH']),allowNegative:z.boolean(),
  dailyMinutes:z.number().int().min(1).max(1440).optional() }).strict()).min(1).max(30)
  .refine(rows=>new Set(rows.map(t=>t.id)).size===rows.length && rows.every(t=>t.dailyMinutes===undefined||t.unit==='MINUTES'));
const policySchema=scopeSchema.extend({ revision:z.number().int().nonnegative(),periodFrom:z.iso.date(),periodTo:z.iso.date(),types,
  holidays:z.array(z.iso.date()).max(366).default([]),workingDays:z.array(z.number().int().min(0).max(6)).max(7).optional() }).strict()
  .refine(p=>p.periodFrom<=p.periodTo && p.periodTo<=addDaysIso(p.periodFrom,365) &&
    new Set(p.holidays).size===p.holidays.length && p.holidays.every(day=>day>=p.periodFrom&&day<=p.periodTo) &&
    (!p.workingDays||p.workingDays.length>0&&new Set(p.workingDays).size===p.workingDays.length));
const account=scopeSchema.extend({userId:id,typeId,periodFrom:z.iso.date()}).strict();
const posting=account.extend({ revision:z.number().int().nonnegative(),operationId:z.string().regex(/^[A-Za-z0-9_-]{4,80}$/),
  kind:z.enum(['OPENING','GRANT','ACCRUAL','CARRYOVER','ADJUSTMENT']),amount:z.number().int().min(-10_000_000).max(10_000_000) }).strict()
  .refine(p=>p.kind==='OPENING'?p.amount>=0:p.kind==='ADJUSTMENT'?p.amount!==0:p.amount>0);
const windowSchema=scopeSchema.extend({from:z.iso.date(),to:z.iso.date()}).strict()
  .refine(w=>w.from<=w.to&&w.to<=addDaysIso(w.from,30));

export function hrWorkspaceRouter(db: NewsroomDatabase) {
  const router=Router();
  const fail=(res:Response,status:number,error:string)=>res.status(status).json({error});
  router.use((_req,res,next)=>{res.setHeader('Cache-Control','private, no-store');next();});
  const can=(req:any,scope:HrScope,right:HrRight)=>!!req.auth&&hrAllowed(db,req.auth,scope,right);
  router.get('/options',(req,res)=>{
    if(!req.auth?.can('hr.view')) return fail(res,403,'الموارد البشرية غير متاحة لهذا الحساب.');
    const s=db.getRow('settings','singleton')?.d, departments=departmentsOf(s);
    const scopes=stationsOf(s).flatMap(station=>departments.filter(d=>!d.archived&&departmentStationIds(d,departments)?.includes(station.id)!==false)
      .filter(d=>can(req,{stationId:station.id,departmentId:d.id},'hr.view'))
      .map(d=>({stationId:station.id,stationName:station.name,departmentId:d.id,departmentName:d.name})));
    if(!scopes.length)return fail(res,403,'لا يتوفر نطاق موارد بشرية لهذا الحساب.');
    res.json({scopes,rights:hrRights.filter(right=>scopes.some(scope=>can(req,scope,right)))});
  });
  router.get('/policy',(req,res)=>{
    const parsed=scopeSchema.strict().safeParse(req.query);
    if(!parsed.success)return fail(res,400,'حدد المحطة والقسم.');
    if(!can(req,parsed.data,'hr.view'))return fail(res,403,'لا تملك نطاق الموارد البشرية.');
    const records=hrPolicies(db,parsed.data);
    res.json({policy:records.at(-1)??null,periods:records.filter((p,i)=>!records.slice(i+1).some(next=>next.periodFrom===p.periodFrom))});
  });
  router.put('/policy',(req,res)=>{
    const parsed=policySchema.safeParse(req.body);
    if(!parsed.success)return fail(res,400,'سياسة الإجازات غير صالحة؛ حدّد الفترة والأنواع والوحدات والمراجعة.');
    const {revision,...fields}=parsed.data;
    if(!can(req,fields,'hr.policy_manage'))return fail(res,403,'تعديل سياسة الموارد البشرية غير مسموح في هذا النطاق.');
    const result=db.transaction(()=>{
      const records=hrPolicies(db,fields,true), current=records.at(-1);
      if((current?.version??0)!==revision||records.length>=60)return null;
      const same=hrPolicyForPeriod(records,fields.periodFrom);
      if(records.some(p=>p.periodFrom!==fields.periodFrom && p.periodFrom<=fields.periodTo && fields.periodFrom<=p.periodTo) ||
        (same && (same.periodTo!==fields.periodTo||fields.types.some(t=>records.some(p=>p.periodFrom===same.periodFrom &&
          p.types.some(old=>old.id===t.id&&old.unit!==t.unit))))))return null;
      const policy:HrLeavePolicy={...fields,version:revision+1};
      saveHrPolicies(db,fields,[...records,policy]);
      recordAuditEntry(db,req.auth!.user,'HR_LEAVE_POLICY','HR_POLICY',fields.stationId+':'+fields.departmentId,'INFO','تحديث سياسة الإجازات');
      return policy;
    });
    if(!result)return fail(res,409,'تغيرت السياسة أو تتعارض الفترة أو وحدة الرصيد مع سياسة سابقة.');
    res.json({policy:result});
  });
  router.get('/ledger',(req,res)=>{
    const parsed=account.safeParse(req.query);
    if(!parsed.success)return fail(res,400,'حدد الموظف وفترة الرصيد.');
    const key=parsed.data;
    if(!can(req,key,'hr.view')||!hrMember(db,key,key.userId))return fail(res,403,'الرصيد غير متاح في هذا النطاق.');
    const unit=hrPolicyForPeriod(hrPolicies(db,key),key.periodFrom)?.types.find(t=>t.id===key.typeId)?.unit??null;
    res.json(readHrLedger(db,key,unit));
  });
  router.post('/ledger',(req,res)=>{
    const parsed=posting.safeParse(req.body);
    if(!parsed.success)return fail(res,400,'بيانات قيد الرصيد غير صالحة.');
    const {revision,operationId,kind,amount,...key}=parsed.data;
    if(!can(req,key,'hr.balance_manage')||!hrMember(db,key,key.userId))return fail(res,403,'تعديل رصيد الموظف غير مسموح.');
    const result=db.transaction(()=>{
      const type=hrPolicyForPeriod(hrPolicies(db,key,true),key.periodFrom)?.types.find(t=>t.id===key.typeId);
      if(!type)return {error:'لا توجد سياسة رصيد لهذه الفترة.'};
      const output=appendHrPosting(db,key,type.unit,{operationId:'manual:'+operationId,kind,amount},req.auth!.user.id,type.allowNegative,revision);
      if(!('error'in output)&&!output.replay)recordAuditEntry(db,req.auth!.user,'HR_LEAVE_BALANCE','HR_BALANCE',key.userId,'INFO','قيد رصيد إجازات '+kind);
      return output;
    });
    if('error'in result)return fail(res,409,result.error);
    res.json(result.ledger);
  });
  router.get('/requests',(req,res)=>{
    const parsed=windowSchema.safeParse(req.query);
    if(!parsed.success)return fail(res,400,'حدد نطاقًا وفترة لا تتجاوز 31 يومًا.');
    const scope=parsed.data;
    if(!can(req,scope,'hr.view'))return fail(res,403,'لا تملك نطاق الموارد البشرية.');
    const departments=departmentsOf(db.getRow('settings','singleton')?.d);
    const users=db.listCollection('users',{stationId:scope.stationId}).map(r=>r.d as User)
      .filter(u=>u.isActive&&!u.deletedAt&&u.stationId===scope.stationId&&departmentIdOf(u,departments)===scope.departmentId).map(u=>u.id);
    const rows=leaveRequestsForUsers(db,users).filter(row=>row.stationId===scope.stationId&&row.departmentId===scope.departmentId&&
      row.from<=scope.to&&row.to>=scope.from).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    // Explicit partial flag rather than showing a capped result as complete.
    res.json({rows:rows.slice(0,500).map(hrLeaveSummary),partial:rows.length>500,canApprove:can(req,scope,'hr.approve')});
  });
  return router;
}
