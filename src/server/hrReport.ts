import type { NewsroomDatabase } from './db';
import type { AuthContext } from './auth';
import type { CollectionName, EntityRow } from '../shared/collections';
import type { HrScope } from '../shared/hrLeavePolicy';
import { rosterEntryWindow, rosterHours, SHIFTS, type RosterEntry } from '../shared/roster';
import { leaveOverlapsShift } from '../shared/rosterLeaves';
import { projectRoster, scheduledPlanUsersByDay, type RosterPlanRecord, type RosterShiftType } from '../shared/rosterPlans';
import { rosterSkillCoverage, periodRosterCoverage } from '../shared/rosterCoverage';
import { departmentsOf } from '../shared/departments';
import { addDaysIso, stationTimeZone } from '../shared/dates';
import { hrPeople, hrSkillProfiles } from './hrPeople';
import { approvedRosterLeaves, leaveRequestsForUsers } from './rosterLeaves';
import { rosterCenterPolicy } from './rosterCenterPolicy';

type Window=HrScope&{from:string;to:string};
/** Conservative prefilter includes legacy stationless shifts/plans; postcheck is
 * authoritative. Stop at a documented cap and mark unknown instead of totals. */
function scopedRead(db:NewsroomDatabase,collection:CollectionName,station:string) {
  const rows:EntityRow[]=[];
  let cursor:{position:number;id:string}|null=null;
  for(let i=0;i<24;i++){
    const page=db.listCollectionPageAfter(collection,cursor,500,{candidateStations:[station]});
    rows.push(...page);
    if(page.length<500)return {rows,partial:false};
    const last=page.at(-1)!;cursor={position:last.p,id:last.id};
  }
  return {rows,partial:true};
}
export function projectHrReport(db:NewsroomDatabase,auth:AuthContext,scope:Window) {
  const people=hrPeople(db,auth,scope), members=new Set(people.map(u=>u.id));
  const requests=leaveRequestsForUsers(db,[...members]).filter(r=>r.stationId===scope.stationId&&r.departmentId===scope.departmentId&&r.from<=scope.to&&r.to>=scope.from);
  const leaves={pending:0,approved:0,rejected:0,withdrawn:0,cancelled:0,cancellationPending:0};
  for(const r of requests) {
    if(r.status==='PENDING')leaves.pending++;
    else if(r.status==='APPROVED')leaves.approved++;
    else if(r.status==='REJECTED')leaves.rejected++;
    else if(r.status==='WITHDRAWN')leaves.withdrawn++;
    else if(r.status==='CANCELLED')leaves.cancelled++;
    if(r.cancellation?.status==='PENDING')leaves.cancellationPending++;
  }
  const settings=db.getRow('settings','singleton')?.d;
  const zone=stationTimeZone(settings?.defaultTimezone)??'UTC';
  const raw=scopedRead(db,'roster',scope.stationId), plans=scopedRead(db,'rosterPlans',scope.stationId);
  const partial=raw.partial||plans.partial;
  const matching=(s:RosterEntry)=>!s.deletedAt&&members.has(s.userId)&&s.departmentId===scope.departmentId&&
    (!s.stationId||s.stationId===scope.stationId);
  const explicit=raw.rows.map(r=>r.d as RosterEntry).filter(matching);
  const records=plans.rows.map(r=>r.d as RosterPlanRecord).filter(p=>!p.stationId||p.stationId===scope.stationId);
  const projected=partial?[]:projectRoster(explicit,records,people,addDaysIso(scope.from,-1),addDaysIso(scope.to,1),
    departmentsOf(settings)).filter(matching);
  const approved=approvedRosterLeaves(db,[...members],addDaysIso(scope.from,-1),addDaysIso(scope.to,1));
  const shifts=projected.filter(s=>s.date>=scope.from&&s.date<=scope.to);
  const windows=shifts.map(s=>rosterEntryWindow(s,zone));
  const complete=!partial&&windows.every(Boolean);
  const plannedHours=complete?windows.reduce((total,w)=>total+(w!.end-w!.start)/3600000,0):null;
  const policy=rosterCenterPolicy(db,scope);
  const coverage=[];
  const knownDays=complete?scheduledPlanUsersByDay(records,people,scope.from,scope.to,departmentsOf(settings)):new Map<string,Set<string>>();
  const byMember=new Map<string,{shifts:number;hours:number;nights:number;restDays:number}>();
  if(complete){
    for(const [i,shift] of shifts.entries()){
      knownDays.get(shift.date)?.add(shift.userId);
      const counts=byMember.get(shift.userId)??{shifts:0,hours:0,nights:0,restDays:0};
      const hours=rosterHours(shift)!;
      counts.shifts++;counts.hours+=(windows[i]!.end-windows[i]!.start)/3600000;
      if(shift.shift==='NIGHT'||hours.end<hours.start)counts.nights++;
      if(policy.restDays.includes(new Date(shift.date+'T00:00:00Z').getUTCDay()))counts.restDays++;
      byMember.set(shift.userId,counts);
    }
  }
  const rotations=people.map(person=>{
    const recordedDays=[...knownDays.values()].filter(day=>day.has(person.id)).length;
    const counts=byMember.get(person.id);
    return {userId:person.id,name:person.fullName,recordedDays:complete?recordedDays:null,periodDays:Math.round((Date.parse(scope.to)-Date.parse(scope.from))/86400000)+1,
      shifts:complete&&recordedDays?(counts?.shifts??0):null,hours:complete&&recordedDays?(counts?.hours??0):null,
      nights:complete&&recordedDays?(counts?.nights??0):null,restDays:complete&&recordedDays?(counts?.restDays??0):null};
  }).sort((a,b)=>a.name.localeCompare(b.name,'ar')||a.userId.localeCompare(b.userId));
  // Existing offers are proposals only. Accepted does not prove a published assignment.
  const reserved=requests.filter(r=>r.status==='PENDING'||r.status==='APPROVED').flatMap(r=>r.offers??[]).filter(o=>members.has(o.userId)&&o.date>=scope.from&&o.date<=scope.to);
  const reserveOffers={pending:reserved.filter(o=>o.status==='PENDING').length,accepted:reserved.filter(o=>o.status==='ACCEPTED').length};
  const skills=policy.minCoverageBySkill?.length?hrSkillProfiles(db,[...members]):new Map();
  const custom=records.filter((p):p is RosterShiftType=>p.kind==='shift'&&!p.archived&&p.stationId===scope.stationId&&p.departmentId===scope.departmentId);
  const periods=custom.length?custom:SHIFTS.map(shift=>({...shift,label:shift.name}));
  // Existing minimum concurrent coverage calculator, never infer attendance
  // from session or that absence of a schedule proves zero coverage.
  for(let date=scope.from;date<=scope.to;date=addDaysIso(date,1)){
    if(!policy.workingDays.includes(new Date(date+'T00:00:00Z').getUTCDay()))continue;
    for(const shift of periods){
      const hasEvidence=!!knownDays.get(date)?.size||projected.some(e=>e.date===date||e.date===addDaysIso(date,-1)&&e.shift==='NIGHT');
      const measured=complete&&hasEvidence?periodRosterCoverage(date,shift.start,shift.end,projected,approved,members):null;
      const minimum=(policy.minCoverageByShift?.[shift.id]??policy.minCoverage)||null;
      const gap=measured&&minimum!==null?Math.max(0,minimum-measured.available):null;
      const staffingStatus=!measured?'UNKNOWN':minimum===null?'UNCONFIGURED':gap!>0?'OPEN':'MET';
      coverage.push({date,shiftId:shift.id,label:shift.label,start:shift.start,end:shift.end,
        minimum,staffingStatus,gap,planned:measured?.planned??null,available:measured?.available??null,
        skills: complete&&hasEvidence?rosterSkillCoverage(date,shift.start,shift.end,projected,approved,members,skills,(policy.minCoverageBySkill??[]).filter(r=>r.shiftId===shift.id)):null});
    }
  }
  return {scope,zone,asOf:new Date().toISOString(),partial:!complete,members:people.length,
    plannedShifts:complete?shifts.length:null,plannedHours,actualHours:null,leaves,
    affectedShifts:complete?shifts.filter(s=>approved.some(a=>a.userId===s.userId&&leaveOverlapsShift(a,s))).length:null,
    coverage,forecast:null,staffing:{openPeriods:coverage.filter(r=>r.staffingStatus==='OPEN').length,unknownPeriods:coverage.filter(r=>r.staffingStatus==='UNKNOWN').length,reserveOffers,rotations}};
}
