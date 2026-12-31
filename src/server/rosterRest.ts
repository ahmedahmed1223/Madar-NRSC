import { addDaysIso,stationTimeZone } from '../shared/dates';
import { departmentIdOf,departmentsOf } from '../shared/departments';
import { rosterClockMinutes,rosterEntryWindow,type RosterEntry } from '../shared/roster';
import { projectRoster,type RosterPlan,type RosterPlanRecord } from '../shared/rosterPlans';
import type { User } from '../types';
import type { NewsroomDatabase } from './db';
import { rosterCenterPolicy } from './rosterCenterPolicy';

const restMessage='الراحة بين المناوبتين أقل من الحد المحدد في سياسة القسم';
export function insufficientRosterRest(a:RosterEntry,b:RosterEntry,minimum:number,zone:string){
  if(!minimum||a.userId!==b.userId||a.id===b.id)return false;
  const left=rosterEntryWindow(a,zone),right=rosterEntryWindow(b,zone);
  if(!left||!right)return false;
  return Math.max(left.start-right.end,right.start-left.end)<minimum*60000;
}
function planPatternRest(plan:RosterPlan,minimum:number){
  const spans=plan.slots.flatMap(slot=>slot.weekdays.map(day=>{
    const offset=((day+1)%7)*1440,start=rosterClockMinutes(slot.start)!,end=rosterClockMinutes(slot.end)!;
    return {start:offset+start,end:offset+end+(end<start?1440:0)};
  })).sort((a,b)=>a.start-b.start);
  return spans.some((span,i)=>i>0&&span.start-spans[i-1].end<minimum)||
    !!spans.length&&spans[0].start+plan.intervalWeeks*7*1440-spans.at(-1)!.end<minimum;
}
/** Only called after normal policy checks, inside the existing serialized DB write transaction.
 * Defaults off. Existing legacy collisions are not backfilled or silently modified. */
export function rosterMutationRestIssue(db:NewsroomDatabase,collection:'roster'|'rosterPlans',before:any,after:any):string|null{
  if(after.deletedAt||collection==='rosterPlans'&&after.kind!=='plan')return null;
  const settings=db.getRow('settings','singleton')?.d, departments=departmentsOf(settings);
  const owner=collection==='roster'?db.getRow('users',after.userId)?.d:undefined;
  const stationId=after.stationId||owner?.stationId,departmentId=after.departmentId;
  if(!stationId||!departmentId)return null;
  const minimum=rosterCenterPolicy(db,{stationId,departmentId}).minRestMinutes??0;
  if(!minimum)return null;
  if(collection==='roster'&&before&&['userId','shift','date','startTime','endTime','departmentId','stationId'].every(key=>before[key]===after[key]))return null;
  const zone=stationTimeZone(settings?.defaultTimezone)??'UTC';
  const rows=db.listCollection('roster').map(r=>r.d as RosterEntry).filter(e=>!e.deletedAt);
  const plans=db.listCollection('rosterPlans').map(r=>r.d as RosterPlanRecord);
  const users=db.listCollection('users').map(r=>r.d as User);
  if(collection==='roster'){
    const schedule=projectRoster(rows.filter(e=>e.id!==after.id),plans,users.filter(u=>u.id===after.userId),addDaysIso(after.date,-1),addDaysIso(after.date,1),departments);
    return schedule.some(e=>insufficientRosterRest(after,e,minimum,zone))?restMessage:null;
  }
  const plan=after as RosterPlan;
  if(planPatternRest(plan,minimum))return restMessage;
  const affected=users.filter(u=>u.isActive&&!u.deletedAt&&u.stationId===stationId&&departmentIdOf(u,departments)===departmentId&&(!plan.employeeId||u.id===plan.employeeId));
  const ids=new Set(affected.map(u=>u.id));
  const nextPlans=[...plans.filter(p=>p.id!==plan.id),plan];
  // The repeating pattern is checked above. Explicit assignments and changes
  // to effective plan versions are finite and may introduce additional edges.
  const days=new Set<string>([plan.startsOn,...(plan.endsOn?[plan.endsOn]:[])]);
  for(const row of rows)if(ids.has(row.userId)&&row.date>=addDaysIso(plan.startsOn,-1)&&(!plan.endsOn||row.date<=addDaysIso(plan.endsOn,1)))days.add(row.date);
  for(const p of nextPlans)if(p.kind==='plan'&&p.stationId===stationId&&p.departmentId===departmentId&&(!p.employeeId||ids.has(p.employeeId))){
    if(p.startsOn>=addDaysIso(plan.startsOn,-1)&&(!plan.endsOn||p.startsOn<=addDaysIso(plan.endsOn,1)))days.add(p.startsOn);
    if(p.endsOn&&p.endsOn>=addDaysIso(plan.startsOn,-1)&&(!plan.endsOn||p.endsOn<=addDaysIso(plan.endsOn,1)))days.add(p.endsOn);
  }
  if(days.size>2000||affected.length*days.size>20000)return 'تعذر التحقق من جميع حدود الخطة؛ قسّم الفترة أو الموظفين لتأكيد الراحة.';
  for(const day of days){
    const schedule=projectRoster(rows,nextPlans,affected,addDaysIso(day,-1),addDaysIso(day,1),departments);
    const changed=schedule.filter(e=>e.generatedFrom===plan.id);
    if(changed.some(e=>schedule.some(other=>insufficientRosterRest(e,other,minimum,zone))))return restMessage;
  }
  return null;
}
