import { SESSION_RECENT_MINUTES } from './adminSessions';
import { rosterEntryWindow, type RosterEntry } from './roster';
import { leaveActiveAt, leaveOverlapsShift, type ApprovedLeave } from './rosterLeaves';
import { stationWall } from './stationTime';

export const sessionLabels = {
  recent: 'نشط الآن', idle: 'جلسة قائمة غير نشطة', none: 'لا جلسة حالية', unknown: 'الاتصال غير معروف',
};
export const dutyLabels = { current: 'في المناوبة', outside: 'خارج المناوبة', unknown: 'الدوام غير معروف' };
export type EmployeeState = {
  session: keyof typeof sessionLabels;
  duty: keyof typeof dutyLabels;
  onLeave: boolean | null;
};
type Window = {start: number; end: number};
export type EmployeeLocation = 'station' | 'field';
export type EmployeeAvailabilityRow = EmployeeState & {
  id:string; name:string; station:string; department:string; specialty:string;
  stationPath:string; departmentPath:string; location:EmployeeLocation;
  lastSeen:string|null; current?:Window; next?:Window & { leaveOverlap:boolean };
  open:number|null; overdue:number|null; blocked:number|null;
  canAssign:boolean; canMessage:boolean; backup:boolean;
};
export type EmployeeAvailabilityData = {
  at:string; zone:string; partial:boolean; delegated:boolean; workload:boolean;
  stations:{id:string; name:string; path:string; kind:EmployeeLocation}[];
  departments:{id:string; name:string; path:string}[]; specialties:string[];
  rows:EmployeeAvailabilityRow[]; total:number; page:number; pages:number;
  /** People, not tasks. The quick filter and pagination do not alter these counters. */
  counts:{ team:number; recent:number; current:number; onLeave:number; upcoming:number; overlap:number; backup:number;
    open:number; overdue:number; blocked:number; clear:number; unknown:number };
};
export type EmployeeDetailSection = 'work' | 'achievements' | 'timeline';
export type EmployeeDetailRow = {
  id:string; title:string; source:string; label:string;
  /** ISO instant, YYYY-MM-DD for a date-only work log, null for undated open work. */
  at:string|null; dueAt?:string; overdue?:boolean; blocked?:boolean;
  ref?:import('./workload').WorkItem['ref'];
};
export type EmployeeDetailData = {
  at:string; zone:string; employee:EmployeeAvailabilityRow; section:EmployeeDetailSection;
  days:1|7|30; page:number; pages:number; total:number; available:boolean; partial:boolean;
  rows:EmployeeDetailRow[];
};
export type EmployeeCoverageCandidate = Pick<EmployeeAvailabilityRow,
  'id'|'name'|'specialty'|'session'|'canMessage'|'canAssign'> & {open:number};
export type EmployeeCoverageRow = Window & {
  id:string; label:string; minimum:number|null; planned:number|null; available:number|null;
  shortage:number|null; candidates:EmployeeCoverageCandidate[];
  /** Shown only for a confirmed shortage with no suggested contacts. Never identifies excluded people. */
  candidateReason?:'ended'|'restricted'|'workload'|'none';
};
export type EmployeeCoverageData = {
  /** partial describes roster coverage only. Missing workload affects suggestions per period. */
  at:string; zone:string; date:string; station:string; department:string; partial:boolean;
  rows:EmployeeCoverageRow[];
};
export type CandidateStates = { at:string; rows: (EmployeeState & { id:string })[] };
export function stateLabel(state:EmployeeState) {
  return [sessionLabels[state.session],state.onLeave ? 'إجازة معتمدة' : dutyLabels[state.duty]].join(' · ');
}

/** A session never implies attendance. Only published, time-bounded shifts count as coverage. */
export function employeeStateAt(now:number,zone:string,latest:string|undefined,shifts:RosterEntry[],
  leaves:ApprovedLeave[],planned:boolean,complete=true,windows=new Map<string,Window|null>()) {
  const seen = Date.parse(latest || '');
  const lastSeen = Number.isFinite(seen) && seen<=now ? latest! : null;
  const session:EmployeeState['session'] = latest===undefined?'none':!lastSeen?'unknown':
    now-seen<=SESSION_RECENT_MINUTES*60_000?'recent':'idle';
  const today=stationWall(now,zone).date;
  const onLeave=leaves.some(l=>leaveActiveAt(l,now,zone));
  let scheduled=planned;
  let current:Window|undefined;
  let next:EmployeeAvailabilityRow['next'];
  if(complete) for(const shift of shifts){
    if(shift.deletedAt)continue;
    const key=[shift.date,shift.shift,shift.startTime,shift.endTime,zone].join('/');
    if(!windows.has(key))windows.set(key,rosterEntryWindow(shift,zone));
    const span=windows.get(key);
    if(!span)continue;
    if(shift.date===today)scheduled=true;
    if(span.start<=now&&now<span.end&&(!current||span.end>current.end))current=span;
    if(now<span.start&&span.start<=now+86400000&&(!next||span.start<next.start))
      next={...span,leaveOverlap:leaves.some(l=>leaveOverlapsShift(l,shift))};
  }
  const duty:EmployeeState['duty']=current?'current':complete&&scheduled?'outside':'unknown';
  return {session,lastSeen,duty,current,next,onLeave};
}
