import { readAdjustments,adjustmentSummary } from './rosterAdjustments';
import { readRosterSwaps } from './rosterSwapRecords';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { toCsv } from '../shared/csv';
import { stationWall } from '../shared/stationTime';
import { addDaysIso, stationTimeZone } from '../shared/dates';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { departmentsOf, departmentStationIds } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import type { HrLeavePolicy, HrScope } from '../shared/hrLeavePolicy';
import { hrLeaveSummary } from '../shared/hrLeaveSummary';
import { hrAllowed, hrMember, hrRights, type HrRight } from './hrAccess';
import { appendHrPosting, hrPolicies, hrPolicyForPeriod, readHrLedger, saveHrPolicies, transferHrBalance } from './hrLedger';
import type { NewsroomDatabase } from './db';
import { recordAuditEntry } from './businessAudit';
import { leaveRequestsForUsers, previewImpacts } from './rosterLeaves';
import { employeeProfiles, hrPeople, saveHrProfile } from './hrPeople';
import { projectHrReport } from './hrReport';
import { moduleAllowed } from './moduleAccess';

const id = z.string().regex(ENTITY_ID_PATTERN);
const typeId = z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/);
const scopeSchema = z.object({ stationId: id, departmentId: id });
const types = z.array(z.object({ id:typeId,label:z.string().trim().min(1).max(80),
  unit:z.enum(['NONE','DAYS','MINUTES']),approval:z.enum(['MANAGER','HR','BOTH']),allowNegative:z.boolean(),
  dailyMinutes:z.number().int().min(1).max(1440).optional(),
  accrual:z.array(z.object({date:z.iso.date(),amount:z.number().int().positive().max(10000000)}).strict()).max(60).optional() }).strict()).min(1).max(30)
  .refine(rows=>new Set(rows.map(t=>t.id)).size===rows.length && rows.every(t=>(t.dailyMinutes===undefined||t.unit==='MINUTES')&&(!t.accrual?.length||t.unit!=='NONE'&&new Set(t.accrual.map(a=>a.date)).size===t.accrual.length)));
const policySchema=scopeSchema.extend({ revision:z.number().int().nonnegative(),periodFrom:z.iso.date(),periodTo:z.iso.date(),types,
  holidays:z.array(z.iso.date()).max(366).default([]),workingDays:z.array(z.number().int().min(0).max(6)).max(7).optional() }).strict()
  .refine(p=>p.periodFrom<=p.periodTo && p.periodTo<=addDaysIso(p.periodFrom,365) &&
    new Set(p.holidays).size===p.holidays.length && p.holidays.every(day=>day>=p.periodFrom&&day<=p.periodTo) &&
    (!p.workingDays||p.workingDays.length>0&&new Set(p.workingDays).size===p.workingDays.length)&&
    p.types.every(t=>(t.accrual??[]).every(a=>a.date>=p.periodFrom&&a.date<=p.periodTo)));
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
  const canonicalZone=()=>stationTimeZone(db.getRow('settings','singleton')?.d?.defaultTimezone)??'UTC';
  const can=(req:Request,scope:HrScope,right:HrRight)=>!!req.auth&&hrAllowed(db,req.auth,scope,right);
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
    res.json({canonicalZone:canonicalZone(),policy:records.at(-1)??null,periods:records.filter((p,i)=>!records.slice(i+1).some(next=>next.periodFrom===p.periodFrom))});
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
      const policy:HrLeavePolicy={...fields,version:revision+1,canonicalZone:canonicalZone()};
      saveHrPolicies(db,fields,[...records,policy]);
      recordAuditEntry(db,req.auth!.user,'HR_LEAVE_POLICY','HR_POLICY',fields.stationId+':'+fields.departmentId,'INFO','تحديث سياسة الإجازات');
      return policy;
    });
    if(!result)return fail(res,409,'تغيرت السياسة أو تتعارض الفترة أو وحدة الرصيد مع سياسة سابقة.');
    res.json({policy:result});
  });
  const balanceMember=(req:Request,key:HrScope&{userId:string})=>{const member=hrMember(db,key,key.userId);return !!member&&(req.auth!.user.role==='SUPER_ADMIN'||!['SUPER_ADMIN','ADMIN'].includes(member.role)||member.id===req.auth!.user.id);};
  router.get('/ledger',(req,res)=>{
    const parsed=account.safeParse(req.query);
    if(!parsed.success)return fail(res,400,'حدد الموظف وفترة الرصيد.');
    const key=parsed.data;
    if(!can(req,key,'hr.balance_view')||!balanceMember(req,key))return fail(res,403,'الرصيد غير متاح في هذا النطاق.');
    const unit=hrPolicyForPeriod(hrPolicies(db,key),key.periodFrom)?.types.find(t=>t.id===key.typeId)?.unit??null;
    res.json(readHrLedger(db,key,unit));
  });
  router.post('/ledger',(req,res)=>{
    const parsed=posting.safeParse(req.body);
    if(!parsed.success)return fail(res,400,'بيانات قيد الرصيد غير صالحة.');
    const {revision,operationId,kind,amount,...key}=parsed.data;
    if(!can(req,key,'hr.balance_manage')||!balanceMember(req,key))return fail(res,403,'تعديل رصيد الموظف غير مسموح.');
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
  const accrualInput=account.extend({date:z.iso.date(),revision:z.number().int().nonnegative(),policyVersion:z.number().int().positive()}).strict();
  router.get('/ledger/accrual',(req,res)=>{
    const parsed=account.safeParse(req.query);if(!parsed.success)return fail(res,400,'حدد حساب الرصيد.');
    const key=parsed.data;
    if(!can(req,key,'hr.balance_view')||!balanceMember(req,key))return fail(res,403,'حساب الرصيد خارج النطاق.');
    const policy=hrPolicyForPeriod(hrPolicies(db,key),key.periodFrom),type=policy?.types.find(t=>t.id===key.typeId);
    const ledger=readHrLedger(db,key,type?.unit??null),zone=policy?.canonicalZone??canonicalZone(),today=stationWall(Date.now(),zone).date;
    const rows=(type?.accrual??[]).map(a=>({...a,status:ledger.entries.some(e=>e.operationId==='accrual:'+a.date)?'POSTED':a.date<=today?'DUE':'FUTURE'}));
    res.json({rows,policyVersion:policy?.version??null,revision:ledger.revision,known:ledger.balance!==null,zone,today});
  });
  router.post('/ledger/accrual',(req,res)=>{
    const parsed=accrualInput.safeParse(req.body);if(!parsed.success)return fail(res,400,'بيانات الاستحقاق غير صالحة.');
    const {date,revision,policyVersion,...key}=parsed.data;
    if(!can(req,key,'hr.balance_manage')||!balanceMember(req,key))return fail(res,403,'تسجيل الاستحقاق غير مسموح.');
    const result=db.transaction(()=>{
      const policy=hrPolicyForPeriod(hrPolicies(db,key,true),key.periodFrom),type=policy?.types.find(t=>t.id===key.typeId);
      const accrual=type?.accrual?.find(a=>a.date===date);
      if(!type||!policy||policy.version!==policyVersion||!accrual||date>stationWall(Date.now(),policy.canonicalZone??canonicalZone()).date)
        return {error:'لا يوجد استحقاق مهيأ ومستحق لهذه المراجعة والتاريخ.'};
      const output=appendHrPosting(db,key,type.unit,{operationId:'accrual:'+date,kind:'ACCRUAL',amount:accrual.amount,sourceId:date},req.auth!.user.id,type.allowNegative,revision);
      if(!('error'in output)&&!output.replay)recordAuditEntry(db,req.auth!.user,'HR_LEAVE_ACCRUAL','HR_BALANCE',key.userId,'INFO','تسجيل استحقاق مهيأ');
      return output;
    });
    if('error'in result)return fail(res,409,result.error);
    res.json(result.ledger);
  });
  const transferSchema=account.extend({revision:z.number().int().nonnegative(),toRevision:z.number().int().nonnegative(),
    toPeriodFrom:z.iso.date(),operationId:z.string().regex(/^[A-Za-z0-9_-]{4,80}$/),amount:z.number().int().positive().max(10_000_000)}).strict()
    .refine(p=>p.periodFrom<p.toPeriodFrom);
  router.post('/ledger/transfer',(req,res)=>{
    const parsed=transferSchema.safeParse(req.body);
    if(!parsed.success)return fail(res,400,'حدد فترة مصدر ووجهة لاحقة وكمية صحيحة.');
    const {revision,toRevision,toPeriodFrom,operationId,amount,...source}=parsed.data;
    if(!can(req,source,'hr.balance_manage')||!balanceMember(req,source))return fail(res,403,'ترحيل الرصيد غير متاح.');
    const result=db.transaction(()=>{
      const records=hrPolicies(db,source,true);
      const from=hrPolicyForPeriod(records,source.periodFrom)?.types.find(t=>t.id===source.typeId);
      const to=hrPolicyForPeriod(records,toPeriodFrom)?.types.find(t=>t.id===source.typeId);
      if(!from||!to||from.unit!==to.unit||from.unit==='NONE')return {error:'تتطلب العمليّة سياستين لنفس النوع والوحدة.'};
      const transfer=transferHrBalance(db,source,{...source,periodFrom:toPeriodFrom},from.unit,[revision,toRevision],operationId,amount,req.auth!.user.id);
      if(!('error'in transfer)&&!transfer.replay)recordAuditEntry(db,req.auth!.user,'HR_LEAVE_TRANSFER','HR_BALANCE',source.userId,'INFO','ترحيل موثق بين فترتين');
      return transfer;
    });
    if('error'in result)return fail(res,409,result.error);
    res.json(result);
  });
  const profileSchema=scopeSchema.extend({revision:z.number().int().nonnegative(),skills:z.array(z.string().trim().min(1).max(100)).max(30)}).strict()
    .refine(p=>new Set(p.skills).size===p.skills.length);
  router.get('/employees',(req,res)=>{
    const parsed=scopeSchema.strict().safeParse(req.query);
    if(!parsed.success)return fail(res,400,'حدد المحطة والقسم.');
    const scope=parsed.data;
    if(!can(req,scope,'hr.view'))return fail(res,403,'لا تملك نطاق الموارد البشرية.');
    const people=hrPeople(db,req.auth!,scope).sort((a,b)=>a.fullName.localeCompare(b.fullName,'ar')||a.id.localeCompare(b.id));
    res.json({rows:employeeProfiles(db,req.auth!,scope,people.slice(0,500)),partial:people.length>500});
  });
  router.put('/employees/:id',(req,res)=>{
    const parsed=profileSchema.safeParse(req.body);
    if(!parsed.success)return fail(res,400,'بيانات الملف المهني غير صالحة.');
    const {revision,skills,...scope}=parsed.data;
    if(!can(req,scope,'hr.profile_manage'))return fail(res,403,'تعديل الملف المهني غير متاح.');
    const user=hrMember(db,scope,req.params.id);
    if(!user||(req.auth!.user.role!=='SUPER_ADMIN'&&['SUPER_ADMIN','ADMIN'].includes(user.role)&&user.id!==req.auth!.user.id))
      return fail(res,404,'الموظف غير متاح.');
    const result=db.transaction(()=>{
      const current=hrMember(db,scope,user.id);
      if(!current)return null;
      const next=saveHrProfile(db,scope,user.id,revision,skills);
      if(next)recordAuditEntry(db,req.auth!.user,'HR_PROFILE_UPDATE','HR_PROFILE',user.id,'INFO','تحديث المهارات المهنية');
      return next;
    });
    if(!result)return fail(res,409,'تغير الملف المهني أو نطاقه؛ حدّث الصفحة.');
    res.json({row:employeeProfiles(db,req.auth!,scope,[user])[0]});
  });
  router.get('/report',(req,res)=>{
    const parsed=windowSchema.safeParse(req.query);
    if(!parsed.success)return fail(res,400,'حدد نطاقًا وفترة لا تتجاوز 31 يومًا.');
    const scope=parsed.data;
    if(!can(req,scope,'hr.reports_view')||!moduleAllowed(req.auth!,'reports',scope.stationId))
      return fail(res,403,'تقارير الموارد البشرية غير متاحة لحسابك.');
    res.json(projectHrReport(db,req.auth!,scope));
  });
  router.post('/report/export',(req,res)=>{
    const parsed=windowSchema.safeParse(req.body);
    if(!parsed.success)return fail(res,400,'حدد نطاقًا وفترة لا تتجاوز 31 يومًا.');
    const scope=parsed.data;
    if(!can(req,scope,'hr.reports_view')||!can(req,scope,'hr.reports_export')||!moduleAllowed(req.auth!,'reports',scope.stationId))
      return fail(res,403,'تصدير تقارير الموارد البشرية غير متاح لحسابك.');
    const report=projectHrReport(db,req.auth!,scope);
    const known=(n:number|null)=>n??'غير معلوم';
    const rows=[['المحطة',scope.stationId,'القسم',scope.departmentId,'من',scope.from,'إلى',scope.to],
      ['التوقيت',report.zone,'آخر قراءة',report.asOf,'حالة البيانات',report.partial?'جزئية':'مكتملة'],
      ['الموظفون',report.members,'المناوبات المخططة',known(report.plannedShifts),'الساعات المخططة',known(report.plannedHours)],
      ['مناوبات متأثرة بالإجازات',known(report.affectedShifts),'الساعات الفعلية','غير معلوم'],
      ['قيد المراجعة',report.leaves.pending,'معتمدة',report.leaves.approved,'مرفوضة',report.leaves.rejected],
      ['مسحوبة',report.leaves.withdrawn,'ملغاة',report.leaves.cancelled,'إلغاء قيد المراجعة',report.leaves.cancellationPending],
      ['اليوم','الوردية','من','إلى','المخطط','المتاح','الحد الأدنى','الحالة','الفجوة'],
      ...report.coverage.map(row=>[row.date,row.label,row.start,row.end,known(row.planned),known(row.available),known(row.minimum),({OPEN:'مفتوحة في الجدول',UNKNOWN:'غير معلومة',MET:'مستوفاة',UNCONFIGURED:'دون حد أدنى'})[row.staffingStatus],known(row.gap)]),
      ['الفترات المفتوحة',report.staffing.openPeriods,'غير معلومة',report.staffing.unknownPeriods,'عروض بديل معلقة',report.staffing.reserveOffers.pending,'مقبولة غير مؤكدة الجدولة',report.staffing.reserveOffers.accepted],
      ['الموظف','أيام الجدول المعلومة','أيام الفترة','مناوبات','ساعات مخططة','ليلية','مناوبات بأيام راحة'],
      ...report.staffing.rotations.map(row=>[row.name,known(row.recordedDays),row.periodDays,known(row.shifts),known(row.hours),known(row.nights),known(row.restDays)])];
    res.type('text/csv; charset=utf-8').attachment('hr-report.csv').send(toCsv(rows));
  });
  router.get('/requests',(req,res)=>{
    const parsed=windowSchema.safeParse(req.query);
    if(!parsed.success)return fail(res,400,'حدد نطاقًا وفترة لا تتجاوز 31 يومًا.');
    const scope=parsed.data;
    if(!can(req,scope,'hr.view'))return fail(res,403,'لا تملك نطاق الموارد البشرية.');
    const users=hrPeople(db,req.auth!,scope).map(u=>u.id);
    const rows=leaveRequestsForUsers(db,users).filter(row=>row.stationId===scope.stationId&&row.departmentId===scope.departmentId&&
      row.from<=scope.to&&row.to>=scope.from).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    const members=new Set(users);
    const swaps=readRosterSwaps(db).filter(row=>row.stationId===scope.stationId&&row.departmentId===scope.departmentId&&
      members.has(row.sourceUserId)&&members.has(row.targetUserId)&&((row.date>=scope.from&&row.date<=scope.to)||
      (!!row.targetDate&&row.targetDate>=scope.from&&row.targetDate<=scope.to))).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    // No note, source versions or action authority outside canonical roster endpoints.
    const summaries=swaps.slice(0,500).map(({id,status,sourceUserId,sourceName,targetUserId,targetName,date,targetDate,sourceShift,targetShift})=>
      ({id,status,sourceUserId,sourceName,targetUserId,targetName,date,targetDate,sourceShift,targetShift}));
    const adjustments=readAdjustments(db,scope).filter(row=>members.has(row.userId)&&row.date>=scope.from&&row.date<=scope.to);
    res.json({rows:rows.slice(0,500).map(hrLeaveSummary),swaps:summaries,adjustments:adjustments.slice(0,500).map(adjustmentSummary),partial:rows.length>500||swaps.length>500||adjustments.length>500,canApprove:can(req,scope,'hr.approve')});
  });
  router.get('/requests/:id',(req,res)=>{
    const parsed=scopeSchema.strict().safeParse(req.query);
    if(!parsed.success)return fail(res,400,'حدد المحطة والقسم.');
    const scope=parsed.data;
    if(!can(req,scope,'hr.view'))return fail(res,403,'لا تملك نطاق الموارد البشرية.');
    const match=/^([A-Za-z0-9_-]+)\.[0-9a-f-]{36}$/.exec(req.params.id);
    if(!match)return fail(res,404,'الطلب غير متاح.');
    const userId=Buffer.from(match[1],'base64url').toString('utf8');
    const member=hrMember(db,scope,userId);
    if(!member||Buffer.from(userId).toString('base64url')!==match[1]||
      (req.auth!.user.role!=='SUPER_ADMIN'&&['SUPER_ADMIN','ADMIN'].includes(member.role)&&member.id!==req.auth!.user.id))
      return fail(res,404,'الطلب غير متاح.');
    const row=leaveRequestsForUsers(db,[userId]).find(r=>r.id===req.params.id&&r.stationId===scope.stationId&&r.departmentId===scope.departmentId);
    if(!row)return fail(res,404,'الطلب غير متاح.');
    previewImpacts(db,[row]);
    res.json(hrLeaveSummary(row));
  });
  return router;
}
