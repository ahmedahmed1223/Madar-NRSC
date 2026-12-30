import type { EmployeeAvailabilityRow, EmployeeCoverageData, EmployeeCoverageCandidate, EmployeeCoverageRow } from '../shared/employeeAvailability';
import { rosterEntryWindow, SHIFTS, shiftAtClock, type RosterEntry } from '../shared/roster';
import { periodRosterCoverage } from '../shared/rosterCoverage';
import { leaveOverlapsShift, type ApprovedLeave } from '../shared/rosterLeaves';
import type { RosterPlanRecord, RosterShiftType } from '../shared/rosterPlans';
import type { NewsroomDatabase } from './db';
import { rosterCenterPolicy } from './rosterCenterPolicy';

type CoverageInput = Omit<EmployeeCoverageData,'rows'> & {
  plans:RosterPlanRecord[]; shifts:RosterEntry[]; leaves:ApprovedLeave[]; planned:Set<string>;
  people:EmployeeAvailabilityRow[]; specialty?:string; workPartial:boolean;
};

/** One exact team, its published schedule only. Suggested contacts are never added to coverage. */
export function employeeCoverage(db:NewsroomDatabase,input:CoverageInput):EmployeeCoverageData {
  const {at,date,zone,station,department,partial,shifts,leaves,people}=input;
  const policy=rosterCenterPolicy(db,{stationId:station,departmentId:department});
  const workingDay=policy.workingDays.includes(new Date(date+'T00:00:00Z').getUTCDay());
  const custom=input.plans.filter((p):p is RosterShiftType=>p.kind==='shift'&&!p.archived&&
    p.stationId===station&&p.departmentId===department);
  const periods=custom.length?custom:SHIFTS.map(s=>({...s,label:s.name}));
  const eligible=new Set(people.map(person=>person.id));
  const scheduled=new Set(input.planned);
  const unknown=new Set<string>();
  const spans=new Map<string,ReturnType<typeof rosterEntryWindow>>();
  const windows=shifts.flatMap(s=>{
    const key=[s.date,s.shift,s.startTime,s.endTime].join('/');
    if(!spans.has(key))spans.set(key,rosterEntryWindow(s,zone));
    const window=spans.get(key);
    if(!window){unknown.add(s.userId);return [];}
    if(s.date===date)scheduled.add(s.userId);
    return [{userId:s.userId,...window}];
  });
  const incomplete=partial||unknown.size>0;
  const now=Date.parse(at);
  const pool=input.specialty?people.filter(p=>p.specialty===input.specialty):people;
  const contacts=pool.filter(p=>p.canAssign||p.canMessage);
  const rows:EmployeeCoverageData['rows']=[];
  // Limit projection work even on malformed legacy settings with excessive named periods.
  const limit=48;
  let invalid=periods.length>limit;
  for(const period of periods.slice(0,limit)){
    const target={date,startTime:period.start,endTime:period.end,shift:shiftAtClock(period.start)};
    const span=rosterEntryWindow(target,zone);
    if(!span){invalid=true;continue;}
    const requirement=policy.minCoverageByShift?.[period.id]??policy.minCoverage;
    const minimum=workingDay&&requirement>0?requirement:null;
    // A missing schedule is not evidence of zero staffing. An overnight assignment from
    // yesterday can still establish coverage for an overlapping early period.
    const hasEvidence=scheduled.size>0||windows.some(w=>w.start<span.end&&span.start<w.end);
    const counts=incomplete||!hasEvidence?null:periodRosterCoverage(date,period.start,period.end,shifts,leaves,eligible);
    const shortage=counts&&minimum!==null?Math.max(0,minimum-counts.available):null;
    const candidates:EmployeeCoverageCandidate[]=[];
    let candidateReason:EmployeeCoverageRow['candidateReason'];
    if(shortage&&span.end<=now)candidateReason='ended';
    else if(shortage&&pool.length&&!contacts.length)candidateReason='restricted';
    else if(shortage&&input.workPartial)candidateReason='workload';
    else if(shortage&&span.end>now){
      const unavailable=new Set(windows.filter(w=>w.start<span.end&&span.start<w.end).map(w=>w.userId));
      for(const leave of leaves)if(leaveOverlapsShift(leave,target))unavailable.add(leave.userId);
      let missingWork=false;
      for(const {id,name,specialty,session,open,overdue,blocked,canAssign,canMessage} of contacts){
        if(!scheduled.has(id)||unavailable.has(id))continue;
        if(open==null||overdue==null||blocked==null){missingWork=true;continue;}
        if(overdue!==0||blocked!==0)continue;
        candidates.push({id,name,specialty,session,open,canAssign,canMessage});
      }
      if(!candidates.length)candidateReason=missingWork?'workload':'none';
      candidates.sort((a,b)=>a.open-b.open||a.name.localeCompare(b.name,'ar')||a.id.localeCompare(b.id));
    }
    rows.push({id:period.id,label:period.label,...span,minimum,planned:counts?.planned??null,
      available:counts?.available??null,shortage,candidates:candidates.slice(0,5),candidateReason});
  }
  rows.sort((a,b)=>a.start-b.start||a.id.localeCompare(b.id));
  return {at,zone,date,station,department,partial:incomplete||invalid,rows};
}
