import { personalBalanceRow } from './hrPersonalBalance';
import { hrAttachmentRouter } from './hrAttachments';
import { Router, type Request, type Response } from 'express';
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { addDaysIso, stationTimeZone } from '../shared/dates';
import { departmentIdOf, departmentsOf, departmentStationIds } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import { rosterScope } from '../shared/rosterScope';
import { rosterHours, rosterEntryWindow, type RosterEntry } from '../shared/roster';
import { leaveOverlaps, leaveOverlapsShift, leavePeriodError, leaveTypes, type LeaveRequest, type LeaveOffer, type ApprovedLeave } from '../shared/rosterLeaves';
import { MAX_ROSTER_PROJECTION_DAYS } from '../shared/rosterPlans';
import { periodRosterCoverage } from '../shared/rosterCoverage';
import { rosterCenterPolicy } from './rosterCenterPolicy';
import { DEFAULT_ROSTER_CENTER_POLICY } from '../shared/rosterCenter';
import type { NewsroomDatabase } from './db';
import type { AuthContext } from './auth';
import type { User } from '../types';
import { moduleAllowed, moduleAllowedForUser } from './moduleAccess';
import { stationBindingVisible } from './policy';
import { projectDatabaseRoster } from './rosterProjection';
import { recordAuditEntry } from './businessAudit';
import { chargeFor, nextHrApproval, type HrLeavePreview, type HrPersonalBalance } from '../shared/hrLeavePolicy';
import { hrLeaveSummary } from '../shared/hrLeaveSummary';
import { hrPolicies, hrPolicyForDate, postApprovedLeave } from './hrLedger';
import { hrAllowed } from './hrAccess';

const period = z.object({ from: z.iso.date(), to: z.iso.date() });
const submission = period.extend({ type: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/),
  start: z.string().optional(), end: z.string().optional(), reason: z.string().trim().max(500).optional() }).strict();
const action = z.object({ action: z.enum(['APPROVE', 'REJECT', 'WITHDRAW', 'OFFER', 'CANCEL_OFFER', 'ACCEPT_OFFER', 'DECLINE_OFFER',
  'REQUEST_CANCEL', 'APPROVE_CANCEL', 'REJECT_CANCEL', 'HR_APPROVE', 'HR_REJECT', 'HR_APPROVE_CANCEL', 'HR_REJECT_CANCEL']), note: z.string().trim().max(500).optional(), userId: z.string().optional(),
  offerId:z.string().optional(), shiftId:z.string().optional(), impactRevision:z.string().optional() }).strict();
const prefix = 'roster:leave:v1:';
const encode = (value: string) => Buffer.from(value).toString('base64url');
const keyFor = (userId: string) => prefix + encode(userId);
function histories(db: NewsroomDatabase, users: string[]) {
  const data = db.metadataForKeys(users.map(keyFor));
  return (id: string): LeaveRequest[] => JSON.parse(data.get(keyFor(id)) ?? '[]');
}
/** Request records stay private; caller must establish complete member scope first. */
export function leaveRequestsForUsers(db:NewsroomDatabase,userIds:string[]):LeaveRequest[] {
  const rows=histories(db,userIds);
  return userIds.flatMap(id=>rows(id));
}
export function approvedRosterLeaves(db: NewsroomDatabase, userIds: string[], from: string, to: string): ApprovedLeave[] {
  const rows = histories(db,userIds);
  return userIds.flatMap(userId => rows(userId).filter(row => row.status === 'APPROVED' && row.from <= to && row.to >= from)
    .map(({from,to,start,end})=>({userId,from,to,start,end})));
}
const active = (row: LeaveRequest) => row.status === 'PENDING' || row.status === 'APPROVED';
const live = (offer: LeaveOffer) => offer.status === 'PENDING' || offer.status === 'ACCEPTED';
// A private index only by recipient. Never query other employees' request histories to populate an inbox.
const inboxKey = (id: string) => 'roster:cover:index:v1:' + encode(id);
const inbox = (db: NewsroomDatabase, id: string): string[] => JSON.parse(db.getMeta(inboxKey(id)) ?? '[]');
function offersFor(db: NewsroomDatabase, recipient: User, departmentId: string) {
  const owners = inbox(db,recipient.id);
  const rows = histories(db,owners);
  return owners.flatMap(ownerId => rows(ownerId)
    .filter(row => row.departmentId === departmentId && row.stationId === recipient.stationId)
    .flatMap(row => (row.offers ?? []).filter(offer => offer.userId === recipient.id)));
}
function ownerView(row: LeaveRequest) {
  const { offers, ...personal } = row;
  return personal;
}
type ShiftTime = Pick<LeaveOffer,'date'|'start'|'end'>;
const sameTime = (left: LeaveOffer, right: ShiftTime & {label: string}) =>
  left.date === right.date && left.start === right.start && left.end === right.end && left.label === right.label;
const shiftPeriod = ({date,start,end}:ShiftTime) => ({from:date,to:end<start?addDaysIso(date,1):date,start,end});
function matchingShift(row: LeaveRequest, shift: RosterEntry) {
  return shift.userId === row.userId && shift.departmentId === row.departmentId &&
    (shift.stationId ?? row.stationId) === row.stationId && leaveOverlapsShift(row, shift);
}

// One projection and one set of absence histories per request, across all selected employees.
// No personal leave reasons or names outside the requested station and department are returned.
export function previewImpacts(db: NewsroomDatabase, rows: LeaveRequest[], lock = false) {
  const pending = rows.filter(active);
  if (!pending.length) return;
  const settings = db.getRow('settings','singleton')?.d;
  const zone = stationTimeZone(settings?.defaultTimezone) ?? 'UTC';
  const departments = departmentsOf(settings);
  const people = db.listCollection('users').map(u => u.d as User);
  const groups = new Map<string,LeaveRequest[]>();
  for (const row of pending) {
    const key = JSON.stringify([row.departmentId,row.stationId]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key,group);
  }
  for (const group of groups.values()) {
    const {stationId, departmentId} = group[0];
    const policy = stationId ? rosterCenterPolicy(db,{stationId,departmentId},lock) : DEFAULT_ROSTER_CENTER_POLICY;
    const staff = people.filter(u => !u.deletedAt && u.isActive !== false && u.stationId === stationId &&
      departmentIdOf(u, departments) === departmentId && moduleAllowedForUser(db,'planning',u.id,stationId));
    const eligible = new Set(staff.map(u=>u.id));
    const readHistory = histories(db,[...eligible]);
    const requests = staff.flatMap(u=>readHistory(u.id));
    const approved = requests.filter(r=>r.status==='APPROVED');
    const reservations = requests.flatMap(r=>r.offers??[]).filter(o=>o.status==='ACCEPTED');
    // Include touching overnight shifts on both sides. Split wide ranges at the projection limit.
    const from = addDaysIso(group.map(r=>r.from).sort()[0],-2);
    const to = addDaysIso(group.map(r=>r.to).sort().at(-1)!,1);
    const roster: RosterEntry[] = [];
    for (let date=from;date<=to;date=addDaysIso(date,MAX_ROSTER_PROJECTION_DAYS)) {
      const end=addDaysIso(date,MAX_ROSTER_PROJECTION_DAYS-1);
      roster.push(...projectDatabaseRoster(db,date,end<to?end:to,people));
    }
    const local = roster.filter(s => s.departmentId === departmentId && (s.stationId ?? stationId) === stationId && eligible.has(s.userId));
    for (const row of group) {
      const absences = approved.filter(r=>r.id!==row.id);
      const affectedShifts = local.filter(s=>matchingShift(row,s)).map(shift=>{
        const hours = rosterHours(shift)!;
        const start = rosterEntryWindow(shift,zone)?.start;
        const when = shiftPeriod({date:shift.date,...hours});
        const unavailable = new Set(roster.filter(s=>leaveOverlapsShift(when,s)).map(s=>s.userId));
        for (const absence of absences) if (leaveOverlaps(absence,when)) unavailable.add(absence.userId);
        for (const offer of reservations) {
          if ((offer.leaveId!==row.id || offer.shiftId!==shift.id) && leaveOverlaps(shiftPeriod(offer),when)) unavailable.add(offer.userId);
        }
        const alternatives = !start || start <= Date.now() ? [] : staff.filter(peer => peer.id !== row.userId &&
          !unavailable.has(peer.id)).map(peer=>({id:peer.id,name:peer.fullName}));
        const coverage = (leaves:ApprovedLeave[]) => periodRosterCoverage(shift.date,hours.start,hours.end,local,leaves,eligible).available;
        return {id:shift.id,date:shift.date,...hours,alternatives,beforeCoverage:coverage(absences),remainingCoverage:coverage([...absences,row]),
          minimumCoverage:policy.minCoverageByShift?.[shift.shiftTypeId ?? shift.shift] ?? policy.minCoverage};
      });
      row.affectedShifts = affectedShifts;
      row.impactRevision = createHash('sha256').update(JSON.stringify([affectedShifts,row.offers])).digest('hex');
    }
  }
}
export function rosterLeavesRouter(db: NewsroomDatabase): Router {
  const router = Router();
  router.use('/:id/attachments',hrAttachmentRouter(db));
  const fail = (res: Response, status: number, error: string) => res.status(status).json({ error });
  const settings = () => db.getRow('settings', 'singleton')?.d;
  const member = (userId: string) => db.getRow('users', userId)?.d as User | undefined;
  const dept = (user: User) => departmentIdOf(user, departmentsOf(settings()));
  const canReview = (actor: AuthContext, candidate: User | undefined, record?: LeaveRequest) => {
    if (!candidate || candidate.deletedAt || candidate.isActive === false || candidate.id === actor.user.id) return false;
    const departmentId = dept(candidate);
    if (record && (departmentId !== record.departmentId || candidate.stationId !== record.stationId)) return false;
    return moduleAllowed(actor, 'planning', candidate.stationId) && stationBindingVisible(actor, candidate.stationId, settings()) &&
      rosterScope(actor.user, actor.can, settings()).canManageMember(departmentId, candidate);
  };
  const canHrReview = (actor:AuthContext,candidate:User|undefined,record?:LeaveRequest) => {
    if(!candidate?.stationId||!candidate.isActive||candidate.deletedAt||candidate.id===actor.user.id)return false;
    const departmentId=dept(candidate);
    if(record&&(record.stationId!==candidate.stationId||record.departmentId!==departmentId||!record.hrPolicy))return false;
    return hrAllowed(db,actor,{stationId:candidate.stationId,departmentId},'hr.approve');
  };
  const validActor = (req: Request, res: Response) => {
    if (!req.auth || !moduleAllowed(req.auth, 'planning', req.auth.user.stationId)) {
      fail(res, 403, 'إدارة الإجازات غير متاحة لهذا الحساب.'); return false;
    }
    return true;
  };

  router.get('/availability', (req,res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!validActor(req,res)) return;
    const range = period.safeParse(req.query);
    if (!range.success || range.data.from > range.data.to || range.data.to > addDaysIso(range.data.from,61)) return fail(res,400,'الفترة غير صالحة.');
    const actor = req.auth!;
    const {from,to} = range.data;
    const scope = rosterScope(actor.user, actor.can, settings());
    const users = db.listCollection('users').map(row=>row.d as User).filter(user => user.id === actor.user.id || (!user.deletedAt && user.isActive !== false && scope.canManageMember(dept(user), user) && stationBindingVisible(actor,user.stationId,settings()) && moduleAllowed(actor,'planning',user.stationId)));
    res.json({rows:approvedRosterLeaves(db,users.map(user=>user.id),from,to), userIds:users.map(user=>user.id)});
  });
  function selfPolicies(actor:User){
    const config=settings(),all=departmentsOf(config),current=dept(actor),department=all.find(d=>d.id===current&&!d.archived);
    return department&&actor.stationId&&stationsOf(config).some(s=>s.id===actor.stationId)&&departmentStationIds(department,all)?.includes(actor.stationId)!==false?hrPolicies(db,{stationId:actor.stationId,departmentId:current}):[];
  }
  function validSelfBalance(req:Request,res:Response){
    if(!validActor(req,res))return false;
    const actor=req.auth!.user;
    if(!actor.isActive||actor.deletedAt||!stationBindingVisible(req.auth!,actor.stationId,settings())){
      fail(res,403,'الرصيد الشخصي غير متاح.');return false;
    }
    return true;
  }
  router.get('/balance',(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');
    if(!validSelfBalance(req,res))return;
    const parsed=z.object({date:z.iso.date()}).strict().safeParse(req.query);
    if(!parsed.success)return fail(res,400,'حدد تاريخ الرصيد.');
    const actor=req.auth!.user;
    // Approved balance/history mutations append audit records in the same transaction.
    // Fence display reads against a concurrent commit without blocking writers.
    for(let attempt=0;attempt<2;attempt++){
      const before=db.currentRev(),policies=selfPolicies(actor);
      const selected=hrPolicyForDate(policies,parsed.data.date);
      const requests=selected?leaveRequestsForUsers(db,[actor.id]):[];
      const result:HrPersonalBalance=selected?{status:'ACTIVE',periodFrom:selected.periodFrom,periodTo:selected.periodTo,
        rows:selected.types.map(type=>personalBalanceRow(db,actor.id,selected,type,requests))}:
        {status:policies.length?'NO_ACTIVE_POLICY':'NO_POLICY',rows:[]};
      if(db.currentRev()===before)return res.json(result);
    }
    return fail(res,409,'تغيرت الأرصدة؛ حدّث القراءة.');
  });
  router.post('/balance/preview',(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');
    if(!validSelfBalance(req,res))return;
    const parsed=submission.omit({reason:true}).strict().safeParse(req.body);
    if(!parsed.success)return fail(res,400,'بيانات المعاينة غير صالحة.');
    const actor=req.auth!.user;
    const respond=(result:HrLeavePreview)=>res.json(result);
    if(leavePeriodError(parsed.data))return respond({status:'INVALID_PERIOD'});
    const before=db.currentRev(),policies=selfPolicies(actor);
    if(parsed.data.start&&parsed.data.from!==parsed.data.to){
      const entry=parsed.data;
      const hasNight=projectDatabaseRoster(db,entry.from,entry.from).some(s=>{
        const hours=rosterHours(s);
        return s.userId===actor.id&&s.departmentId===dept(actor)&&(s.stationId??actor.stationId)===actor.stationId&&
          leaveOverlapsShift(entry,s)&&hours?.start===entry.start&&hours.end===entry.end;
      });
      if(!hasNight)return respond({status:'INVALID_PERIOD'});
    }
    if(!policies.length)return respond({status:Object.hasOwn(leaveTypes,parsed.data.type)?'NO_POLICY':'INVALID_PERIOD'});
    const selected=hrPolicyForDate(policies,parsed.data.from);
    if(!selected)return respond({status:'NO_ACTIVE_POLICY'});
    const type=selected.types.find(t=>t.id===parsed.data.type);
    const charge=type&&chargeFor(selected,type,parsed.data);
    if(!type||!charge)return respond({status:'INVALID_PERIOD'});
    const requests=leaveRequestsForUsers(db,[actor.id]);
    const overlaps=requests.some(row=>active(row)&&leaveOverlaps(row,parsed.data));
    const row=personalBalanceRow(db,actor.id,selected,type,requests);
    if(db.currentRev()!==before)return fail(res,409,'تغير الرصيد؛ أعد المعاينة.');
    const afterRequest=row.available===null?null:row.available-charge.amount;
    const afterPendingAndRequest=row.estimatedAfterPending===null?null:row.estimatedAfterPending-charge.amount;
    const status=overlaps?'OVERLAP':type.unit==='NONE'||charge.amount===0?'NOT_DEDUCTED':afterRequest===null?'UNKNOWN_BALANCE':afterRequest<0?(type.allowNegative?'NEGATIVE_ALLOWED':'INSUFFICIENT'):!type.allowNegative&&afterPendingAndRequest!==null&&afterPendingAndRequest<0?'PENDING_RISK':'AVAILABLE';
    respond({status,amount:charge.amount,unit:charge.unit,available:row.available,pending:row.pending,afterRequest,afterPendingAndRequest:overlaps?null:afterPendingAndRequest});
  });
  router.get('/options',(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');
    if(!validActor(req,res))return;
    const parsed=z.object({date:z.iso.date()}).strict().safeParse(req.query);
    if(!parsed.success)return fail(res,400,'تاريخ الطلب غير صالح.');
    const actor=req.auth!.user;
    const policies=actor.stationId?hrPolicies(db,{stationId:actor.stationId,departmentId:dept(actor)}):[];
    const selected=hrPolicyForDate(policies,parsed.data.date);
    res.json({options:selected?selected.types.map(({id,label,unit})=>({id,label,unit})):
      policies.length?[]:Object.entries(leaveTypes).map(([id,label])=>({id,label})),policyVersion:selected?.version??null});
  });
  router.get('/', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!validActor(req, res)) return;
    const range = period.safeParse(req.query);
    if (!range.success || range.data.from > range.data.to || range.data.to > addDaysIso(range.data.from,61)) return fail(res, 400, 'الفترة غير صالحة.');
    const actor = req.auth!;
    const { from, to } = range.data;
    const departmentId = typeof req.query.departmentId === 'string' ? req.query.departmentId : undefined;
    const team = !!departmentId;
    const scope = rosterScope(actor.user, actor.can, settings());
    const canManage = !!departmentId && scope.canManageDepartment(departmentId);
    const users = team ? (canManage ? db.listCollection('users').map(row => row.d as User)
      .filter(user => dept(user) === departmentId && canReview(actor, user)) : []) : [actor.user];
    // Scope users before querying their private request history.
    const read = histories(db,users.map(u=>u.id));
    const rows = users.flatMap(user => read(user.id)
      .filter(row => row.from <= to && row.to >= from && (!team || canReview(actor, user, row)))
      .map(row => ({ ...row })));
    const offers = team ? [] : offersFor(db,actor.user,dept(actor.user)).filter(o=>o.date <= to && (o.end<o.start?addDaysIso(o.date,1):o.date) >= from);
    if (team) previewImpacts(db,rows);
    const items = team ? rows : rows.map(ownerView);
    const configured = !team && actor.user.stationId ? hrPolicies(db,{stationId:actor.user.stationId,departmentId:dept(actor.user)}) : [];
    const selectedPolicy = hrPolicyForDate(configured,from);
    const leaveOptions = !team ? (selectedPolicy ? selectedPolicy.types.map(({id,label,unit})=>({id,label,unit})) :
      configured.length ? [] : Object.entries(leaveTypes).map(([id,label])=>({id,label,unit:undefined}))) : undefined;
    res.json({ rows: items.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)), canManage, offers, leaveOptions });
  });
  router.post('/', (req, res) => {
    if (!validActor(req, res)) return;
    const parsed = submission.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'بيانات طلب الإجازة غير صالحة.');
    const error = leavePeriodError(parsed.data);
    if (error) return fail(res, 400, error);
    const actor = req.auth!;
    const result = db.transaction(() => {
      const rows: LeaveRequest[] = JSON.parse(db.lockMeta(keyFor(actor.user.id), '[]') ?? '[]');
      if (rows.some(row => active(row) && leaveOverlaps(row, parsed.data))) return null;
      const row: LeaveRequest = { ...parsed.data, id: encode(actor.user.id) + '.' + randomUUID(), userId: actor.user.id,
        userName: actor.user.fullName, departmentId: dept(actor.user), stationId: actor.user.stationId,
        status: 'PENDING', createdAt: new Date().toISOString() };
      const policies = row.stationId ? hrPolicies(db,{stationId:row.stationId,departmentId:row.departmentId}) : [];
      if (policies.length) {
        const policy = hrPolicyForDate(policies,row.from);
        const type = policy?.types.find(t=>t.id===row.type);
        const charge = policy && type ? chargeFor(policy,type,row) : null;
        if (!charge) return { error:'نوع الإجازة أو وحدتها أو الفترة غير مهيأة في سياسة القسم.' };
        row.hrPolicy=charge;
      } else if (!Object.hasOwn(leaveTypes,row.type)) return { error:'نوع الإجازة غير متاح.' };
      if (row.start && row.from!==row.to) {
        const night = projectDatabaseRoster(db,row.from,row.from).some(s=>{
          const hours=rosterHours(s);
          return matchingShift(row,s) && hours?.start===row.start && hours.end===row.end;
        });
        if (!night) return false;
      }
      db.setMeta(keyFor(actor.user.id), JSON.stringify([...rows, row]));
      recordAuditEntry(db, actor.user, 'LEAVE_REQUEST', 'LEAVE', row.id, 'INFO', 'إنشاء طلب إجازة', req.ip);
      return row;
    });
    if (result===false) return fail(res,400,'حدّد أوقات ورديتك الليلية المنشورة كما تظهر في الجدول.');
    if (!result) return fail(res, 409, 'يوجد طلب إجازة قائم يتداخل مع الفترة.');
    if ('error' in result) return fail(res,400,result.error);
    res.status(201).json(result);
  });

  router.patch('/:id', (req, res) => {
    if (!validActor(req, res)) return;
    const parsed = action.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'الإجراء غير صالح.');
    const match = /^([A-Za-z0-9_-]+)\.[0-9a-f-]{36}$/.exec(req.params.id as string);
    if (!match) return fail(res, 404, 'الطلب غير متاح.');
    const userId = Buffer.from(match[1], 'base64url').toString('utf8');
    if (encode(userId) !== match[1]) return fail(res, 404, 'الطلب غير متاح.');
    const actor = req.auth!;
    const own = userId === actor.user.id;
    const { action: operation, note, offerId, shiftId, impactRevision } = parsed.data;
    const hrAction=operation.startsWith('HR_');
    const reply = operation === 'ACCEPT_OFFER' || operation === 'DECLINE_OFFER';
    const personal = operation === 'WITHDRAW' || operation === 'REQUEST_CANCEL';
    if (own !== personal && !reply) return fail(res,403,'الإجراء غير مسموح.');
    if (reply ? !inbox(db,actor.user.id).includes(userId) : !own && !(hrAction?canHrReview(actor,member(userId)):canReview(actor,member(userId)))) return fail(res,404,'الطلب غير متاح.');
    const result = db.transaction(() => {
      // Serialize decisions against simultaneous acceptances and approval of a substitute's own leave.
      db.lockMeta('roster:leave:decisions:v1','1');
      const rows: LeaveRequest[] = JSON.parse(db.lockMeta(keyFor(userId)) ?? '[]');
      const row = rows.find(item=>item.id===req.params.id);
      const hidden = { status:404, error:'الطلب غير متاح.' } as const;
      const conflict = (error='تغيرت حالة الطلب. حدّث القائمة.')=>({status:409,error} as const);
      if (!row || (!own && !reply && !(hrAction?canHrReview(actor,member(userId),row):canReview(actor,member(userId),row)))) return hidden;
      const selected = row.offers?.find(o=>o.id===offerId);
      if (reply && (!selected || selected.userId!==actor.user.id || dept(actor.user)!==row.departmentId ||
          actor.user.stationId!==row.stationId)) return hidden;
      const now = new Date().toISOString();
      if (operation==='REQUEST_CANCEL') {
        if (row.status!=='APPROVED' || row.cancellation?.status==='PENDING') return conflict();
        row.cancellation={status:'PENDING',requestedAt:now,reason:note};
       } else if (operation==='APPROVE_CANCEL' || operation==='REJECT_CANCEL' || operation==='HR_APPROVE_CANCEL' || operation==='HR_REJECT_CANCEL') {
        if (row.status!=='APPROVED' || row.cancellation?.status!=='PENDING') return conflict();
        const accept = operation==='APPROVE_CANCEL'||operation==='HR_APPROVE_CANCEL';
        let finalDecision=true;
        if (row.hrPolicy) {
          const stage=hrAction?'HR':'MANAGER', steps=row.cancellation.hrApprovals??{};
          if (nextHrApproval(row.hrPolicy.approval,steps)!==stage || (hrAction&&steps.manager===actor.user.id))
            return conflict('المرحلة ليست متاحة لحسابك أو يلزم اعتماد مستقل.');
          if(accept) {
            row.cancellation.hrApprovals={...steps,[hrAction?'hr':'manager']:actor.user.id};
            finalDecision=nextHrApproval(row.hrPolicy.approval,row.cancellation.hrApprovals)===null;
            if(finalDecision) {
              const issue=postApprovedLeave(db,row.hrPolicy,row.userId,row.id,actor.user.id,'REVERSE');
              if(issue)return conflict(issue);
            }
          }
        }
        if(finalDecision) {
          row.cancellation={...row.cancellation,status:accept?'APPROVED':'REJECTED',decidedAt:now,decidedBy:actor.user.fullName,decisionNote:note};
          if (accept) row.status='CANCELLED';
        }
      } else {
        if (row.status!=='PENDING') return conflict();
        if (operation==='CANCEL_OFFER' || operation==='DECLINE_OFFER') {
          if (!selected || !live(selected) || (reply && selected.status!=='PENDING')) return conflict();
          selected.status = reply ? 'DECLINED' : 'CANCELLED';
          selected.respondedAt=now;
        } else if (operation==='REJECT' || operation==='HR_REJECT' || operation==='WITHDRAW') {
          if(operation!=='WITHDRAW'&&row.hrPolicy&&nextHrApproval(row.hrPolicy.approval,row.hrApprovals)!==(hrAction?'HR':'MANAGER'))
            return conflict('مرحلة المراجعة غير متاحة لحسابك.');
          if(hrAction&&row.hrApprovals?.manager===actor.user.id)return conflict('يلزم اعتماد مستقل.');
          row.status=operation==='WITHDRAW'?'WITHDRAWN':'REJECTED';
        } else {
          const current = {...row};
          previewImpacts(db,[current],true);
          if ((hrAction&&operation==='HR_APPROVE'&&!impactRevision)||impactRevision&&current.impactRevision!==impactRevision) return conflict('تغيّرت التغطية. حدّث الطلب وراجع الأثر قبل التأكيد.');
          const valid = (o:LeaveOffer) => current.affectedShifts!.some(shift=>shift.id===o.shiftId && sameTime(o,shift) &&
            shift.alternatives?.some(candidate=>candidate.id===o.userId));
          if (operation==='OFFER') {
            const shift=current.affectedShifts!.find(s=>s.id===shiftId);
            const peer=shift?.alternatives?.find(u=>u.id===parsed.data.userId);
            if (!shift || !peer || row.offers?.some(o=>o.shiftId===shift.id && live(o))) return conflict('البديل غير متاح أو يوجد طلب قائم لهذه الوردية.');
            const {id,date,start,end,label}=shift;
            (row.offers??=[]).push({id:randomUUID(),leaveId:row.id,leaveStatus:row.status,shiftId:id,date,start,end,label,
              userId:peer.id,userName:peer.name,status:'PENDING',createdAt:now});
            const owners=inbox(db,peer.id);
            if (!owners.includes(row.userId)) db.setMeta(inboxKey(peer.id),JSON.stringify([...owners,row.userId]));
          } else if (operation==='ACCEPT_OFFER') {
            if (!selected || selected.status!=='PENDING' || !valid(selected)) return conflict('تغيّر الجدول أو لم تعد الوردية متاحة.');
            selected.status='ACCEPTED';
            selected.respondedAt=now;
          } else if (operation==='APPROVE' || operation==='HR_APPROVE') {
            if (row.offers?.some(o=>o.status==='PENDING')) return conflict('انتظر رد البديل أو ألغِ طلب التغطية أولًا.');
            if (row.offers?.some(o=>o.status==='ACCEPTED' && !valid(o))) return conflict('تغيّر موعد الوردية أو تعذّر تفرغ البديل. ألغِ العرض وحدّد بديلًا متاحًا.');
            let finalDecision=true;
            if(row.hrPolicy) {
              const stage=hrAction?'HR':'MANAGER',steps=row.hrApprovals??{};
              if(nextHrApproval(row.hrPolicy.approval,steps)!==stage||(hrAction&&steps.manager===actor.user.id))
                return conflict('المرحلة ليست متاحة لحسابك أو يلزم اعتماد مستقل.');
              row.hrApprovals={...steps,[hrAction?'hr':'manager']:actor.user.id};
              finalDecision=nextHrApproval(row.hrPolicy.approval,row.hrApprovals)===null;
              if(finalDecision){
                const issue=postApprovedLeave(db,row.hrPolicy,row.userId,row.id,actor.user.id,'CONSUME');
                if(issue)return conflict(issue);
              }
            }
            if(finalDecision)row.status='APPROVED';
          }
        }
        if (row.status!=='PENDING') Object.assign(row,{decidedAt:now,decidedBy:actor.user.fullName,decisionNote:note});
      }
      for (const offer of row.offers??[]) {
        offer.leaveStatus=row.status;
        if (!active(row) && live(offer)) offer.status='CANCELLED';
      }
      db.setMeta(keyFor(userId),JSON.stringify(rows));
      recordAuditEntry(db,actor.user,'LEAVE_'+operation,'LEAVE',row.id,'INFO','إجراء إجازة '+operation+' · '+row.status,req.ip);
      return { status:200, data:hrAction?hrLeaveSummary(row):reply?{offer:selected}:own?ownerView(row):row } as const;
    });
    if (result.status!==200) return fail(res,result.status,result.error);
    res.json(result.data);
  });
  return router;
}
