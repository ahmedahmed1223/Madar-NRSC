import { Router } from 'express';
import { z } from 'zod';
import { assignedWorkOnly } from '../shared/assignedWork';
import { assignmentScope } from '../shared/assignmentScope';
import { addDaysIso, stationTimeZone } from '../shared/dates';
import { departmentsOf, departmentWorkScope, findDepartmentId, departmentStationIds } from '../shared/departments';
import { employeeStateAt, type EmployeeAvailabilityData, type EmployeeAvailabilityRow } from '../shared/employeeAvailability';
import { allowsModule, moduleSubject } from '../shared/moduleAccess';
import { findUserRole } from '../shared/rbac';
import { rosterDay, type RosterEntry } from '../shared/roster';
import { projectRoster, scheduledPlanUserIds, type RosterPlanRecord } from '../shared/rosterPlans';
import { rosterScope } from '../shared/rosterScope';
import { canOpenScreen } from '../shared/screens';
import { stationGroupsOf, stationsOf, stationChildrenIds } from '../shared/stations';
import { stationWall } from '../shared/stationTime';
import { employeeDetails, readEmployeeWork } from './employeeMonitoringWork';
import { employeeCoverage } from './employeeCoverage';
import type { User, SystemSettings } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { managementAllowed, reportPageReader } from './managementScope';
import { moduleAllowed } from './moduleAccess';
import { canRead, stationBindingVisible } from './policy';
import { reportOversight } from './reportOversight';
import { approvedRosterLeaves } from './rosterLeaves';

const field=z.string().trim().max(210).optional();
const filters=z.object({
  check:z.literal('1').optional(),picker:z.literal('1').optional(),station:field,department:field,specialty:field,
  search:field,session:z.enum(['recent','idle','none','unknown']).optional(),
  duty:z.enum(['current','outside','unknown','leave','upcoming','backup','overlap']).optional(),
  location:z.enum(['station','field']).optional(),sort:z.enum(['name','load','late','recent']).optional(),
  work:z.enum(['open','overdue','blocked','clear','unknown']).optional(),
  quick:z.enum(['current','recent','overdue']).optional(),
  employee:z.string().trim().min(1).max(210).optional(),section:z.enum(['work','achievements','timeline']).optional(),
  days:z.enum(['1','7','30']).optional(),coverage:z.literal('1').optional(),
  date:z.string().refine(d=>rosterDay(d)&&d<'9999-12-28'&&d>'0100-01-01').optional(),
  page:z.coerce.number().int().min(1).max(5000).default(1),
}).strict().refine(q=>
  [q.picker,q.check,q.employee,q.coverage].filter(Boolean).length<=1&&
  (!!q.employee||(!q.days&&!q.section))&& (q.coverage ? !!q.station&&!!q.department : !q.date));
type Filters=z.infer<typeof filters>;
const pageSize=40;

function scopeFor(db:NewsroomDatabase,auth:AuthContext) {
  const {user,can}=auth;
  const settings=db.getRow('settings','singleton')?.d as SystemSettings;
  const oversight=reportOversight(db,auth,'roster');
  const screen=(name:string)=>canOpenScreen(name,findUserRole(user,auth.roles),can,user.role==='SUPER_ADMIN');
  if(!settings||!user.isActive||user.deletedAt||assignedWorkOnly(can)||!managementAllowed(db,auth)||!screen('reports')||
    !moduleAllowed(auth,'reports')||!moduleAllowed(auth,'planning')||
    (oversight ? (!oversight.active||!can('users.view')) : !screen('roster')))return null;
  const teams=departmentsOf(settings),stations=stationsOf(settings);
  const leadership=departmentWorkScope(user.id,teams);
  const roster=rosterScope(user,can,settings);
  const manager=['SUPER_ADMIN','ADMIN','MAIN_STATION_MANAGER','STATION_MANAGER','GENERAL_MANAGER'].includes(user.role);
  const personnel=can('users.view')&&can('roster.manage')&&can('reports.view_admin');
  // EDITOR inherits schedule management and export. Neither grant alone should expose a session directory.
  if(!oversight&&!manager&&!personnel&&!leadership.led.length)return null;
  const grants=new Map<string,Set<string>>();
  // Cooperation links alone do not let a station chief monitor other stations' sessions.
  const assigned=new Set([user.stationId,...user.managedStationIds??[]]);
  for(const group of stationGroupsOf(settings))if(user.managedGroupIds?.includes(group.id))for(const id of group.stationIds)assigned.add(id);
  if(user.stationId)for(const id of stationChildrenIds(stations,user.stationId))assigned.add(id);
  const limited=user.role==='STATION_MANAGER'||user.role==='GENERAL_MANAGER'&&
    (!!user.stationId||!!user.managedStationIds?.length||!!user.managedGroupIds?.length);
  for(const station of stations){
    const id=station.id;
    if(!moduleAllowed(auth,'reports',id)||!moduleAllowed(auth,'planning',id)||
      (!oversight&&(!stationBindingVisible(auth,id,settings)||limited&&!assigned.has(id))))continue;
    const permitted=new Set<string>();
    for(const team of teams){
      if(team.archived||departmentStationIds(team,teams)?.includes(id)===false)continue;
      if(oversight ? oversight.allows(id,team.id) : roster.canManageDepartment(team.id)&&
        (manager||personnel||leadership.led.some(d=>d.id===team.id)))permitted.add(team.id);
    }
    if(permitted.size)grants.set(id,permitted);
  }
  if(!grants.size)return null;
  return {settings,teams,stations,grants,screen,leadership,delegated:!!oversight};
}
export type EmployeeScope=NonNullable<ReturnType<typeof scopeFor>>;
type Scope=EmployeeScope;

/** Never reconstruct an ancestor name through an ungranted station or department. */
function organization(scope:Scope,q:Filters){
  const {grants,stations,teams}=scope;
  const locations=new Map(stations.filter(s=>grants.has(s.id)).map(s=>[s.id,s]));
  const teamsById=new Map(teams.map(t=>[t.id,t]));
  function trail(id:string|undefined,get:(key:string)=>{name:string;parentId?:string}|undefined) {
    const labels:string[]=[],seen=new Set<string>();
    while(id&&!seen.has(id)){
      seen.add(id);
      const next=get(id);
      if(!next)break;
      labels.unshift(next.name);
      id=next.parentId;
    }
    return labels.join(' / ');
  }
  const sites=[...locations.values()].map(s=>({
    id:s.id,name:s.name,kind:s.kind??'station' as const,
    path:trail(s.id,id=>{
      const item=locations.get(id);
      if(item)return {name:item.name,parentId:item.parentStationId};
    }),
  }));
  const paths=new Map(sites.map(s=>[s.id,s]));
  const grantedTeams=[...grants].filter(([station])=>
    (!q.station||q.station===station)&&(!q.location||paths.get(station)?.kind===q.location)
  ).map(([,set])=>set);
  const departments=teams.filter(t=>grantedTeams.some(set=>set.has(t.id))).map(t=>({
    id:t.id,name:t.name,path:trail(t.id,id=>grantedTeams.some(set=>set.has(id))?teamsById.get(id):undefined),
  }));
  return {
    stations:sites,departments,
    location:(id:string)=>paths.get(id)!,
    departmentPath:(stationId:string,teamId:string)=>trail(teamId,id=>grants.get(stationId)?.has(id)?teamsById.get(id):undefined),
  };
}

export function onCurrentDuty(state:Pick<EmployeeAvailabilityRow,'duty'|'onLeave'>){
  return state.duty==='current'&&state.onLeave===false;
}

function listEmployees(rows:EmployeeAvailabilityRow[],q:Filters){
  const byName=(a:EmployeeAvailabilityRow,b:EmployeeAvailabilityRow)=>a.name.localeCompare(b.name,'ar')||a.id.localeCompare(b.id);
  const matches=(r:EmployeeAvailabilityRow,f:Filters['work'])=>!f||(
    f==='clear'?r.open===0:f==='unknown'?r.open===null:(r[f]??0)>0);
  const team=rows.filter(r=>matches(r,q.work));
  const visible=team.filter(r=>!q.quick||(q.quick==='current'?onCurrentDuty(r):
    q.quick==='recent'?r.session==='recent':matches(r,'overdue')));
  const counts={
    team:team.length,recent:team.filter(r=>r.session==='recent').length,current:team.filter(onCurrentDuty).length,
    onLeave:team.filter(r=>r.onLeave).length,upcoming:team.filter(r=>r.next).length,
    overlap:team.filter(r=>r.next?.leaveOverlap).length,backup:team.filter(r=>r.backup).length,
    open:team.filter(r=>matches(r,'open')).length,overdue:team.filter(r=>matches(r,'overdue')).length,
    blocked:team.filter(r=>matches(r,'blocked')).length,clear:team.filter(r=>matches(r,'clear')).length,
    unknown:team.filter(r=>matches(r,'unknown')).length,
  };
  const value=(r:EmployeeAvailabilityRow)=>q.sort==='load'?r.open??-1:q.sort==='late'?r.overdue??-1:
    q.sort==='recent'&&r.lastSeen?Date.parse(r.lastSeen):-1;
  visible.sort((a,b)=>value(b)-value(a)||byName(a,b));
  const pages=Math.max(1,Math.ceil(visible.length/pageSize)),page=Math.min(q.page,pages);
  return {counts,total:visible.length,pages,page,rows:visible.slice((page-1)*pageSize,page*pageSize)};
}

function snapshot(db:NewsroomDatabase,auth:AuthContext,scope:Scope,q:Filters,now:number){
  const {grants,teams,settings,screen,delegated,leadership}=scope;
  if(q.station&&!grants.has(q.station)||q.department&&![...grants].some(([id,set])=>(!q.station||q.station===id)&&set.has(q.department!)))return null;
  const zone=stationTimeZone(settings.defaultTimezone)??'UTC';
  const at=new Date(now).toISOString(), today=stationWall(now,zone).date;
  const date=q.date??today;
  const from=addDaysIso(date,-1),to=addDaysIso(date,q.coverage?1:2);
  const org=organization(scope,q);
  const users=reportPageReader(db,5000);
  const people=new Map<string,User&{departmentId:string;stationId:string}>();
  // Details are reached by ID, not by scanning the first directory pages. Both paths repeat the same ACL.
  const directory=q.employee?[db.getRow('users',q.employee)]:users.read('users');
  for(const row of directory){
    const user=row?.d as User|undefined;
    if(!row||!user?.isActive||user.deletedAt||user.id!==row.id||!user.stationId||
      !canRead(auth,'users',user)||auth.user.role!=='SUPER_ADMIN'&&['SUPER_ADMIN','ADMIN'].includes(user.role)&&user.id!==auth.user.id)continue;
    const departmentId=findDepartmentId(user,teams);
    if(!departmentId||!grants.get(user.stationId)?.has(departmentId)||q.station&&q.station!==user.stationId||
      q.department&&q.department!==departmentId)continue;
    if(!q.coverage&&q.location&&org.location(user.stationId).kind!==q.location)continue;
    const subject=moduleSubject(user,findUserRole(user,auth.roles)?.id,teams);
    if(!allowsModule(settings.moduleAccess,'planning',subject,undefined,user.stationId))continue;
    people.set(user.id,{...user,stationId:user.stationId,departmentId});
  }
  if(q.employee&&!people.has(q.employee))return null;
  const ids=[...people.keys()],members=[...people.values()];
  const sessions=new Map(db.usageSessions(ids,at).map(x=>[x.user_id,x.latest]));
  const reader=reportPageReader(db,20000);
  const entries=Array.from(reader.read('roster'),r=>r.d as RosterEntry).filter(e=>{
    const user=people.get(e.userId);
    return user&&user.departmentId===e.departmentId&&(!e.stationId||e.stationId===user.stationId)&&e.date>=from&&e.date<=to;
  });
  const plans=Array.from(reader.read('rosterPlans'),r=>r.d as RosterPlanRecord);
  const projected=projectRoster(entries,plans,members,from,to,teams);
  const planned=scheduledPlanUserIds(plans,members,date,teams);
  const leaves=approvedRosterLeaves(db,ids,from,addDaysIso(to,1));
  const grouped=<T extends {userId:string}>(values:T[])=>{
    const map=new Map<string,T[]>();
    for(const v of values){const set=map.get(v.userId)??[]; set.push(v); map.set(v.userId,set);}
    return map;
  };
  const absence=grouped(leaves), shifts=grouped(projected), windows=new Map();
  const assign=assignmentScope(auth.user,settings);
  const departmentLead=leadership.led.length>0&&!['ADMIN','SUPER_ADMIN'].includes(auth.user.role);
  const canMessage=screen('messages'),canAssign=screen('tasks')&&auth.can('tasks.view')&&
    (departmentLead||auth.can('tasks.create_assign'));
  const mayAssign=(u:User)=>canAssign&&(!departmentLead||!!leadership.departmentFor(u))&&!assign.errorFor(u)&&
    moduleAllowed(auth,'tasks',u.stationId)&&allowsModule(settings.moduleAccess,'tasks',
      moduleSubject(u,findUserRole(u,auth.roles)?.id,teams),undefined,u.stationId);
  const states=members.map(u=>({id:u.id,...employeeStateAt(now,zone,sessions.get(u.id),shifts.get(u.id)??[],
    absence.get(u.id)??[],planned.has(u.id),!reader.partial,windows)}));
  if(q.picker)return {at,rows:states.filter(({id})=>mayAssign(people.get(id)!))
    .map(({id,session,duty,onLeave})=>({id,session,duty,onLeave}))};
  const specialties=new Set<string>();
  const rows:EmployeeAvailabilityRow[]=[];
  const search=q.search?.toLocaleLowerCase('ar');
  for(const state of states){
    const u=people.get(state.id)!;
    const specialty=u.jobTitle?.trim()||'غير محدد';
    specialties.add(specialty);
    const backup=state.session==='recent'&&onCurrentDuty(state);
    const matches=q.duty==='backup'?backup:q.duty==='leave'?state.onLeave:q.duty==='overlap'?state.next?.leaveOverlap:
      q.duty==='upcoming'?state.next:q.duty==='current'?onCurrentDuty(state):!q.duty||state.duty===q.duty;
    if(!q.coverage&&!q.employee&&(!matches||q.session&&q.session!==state.session||q.specialty&&specialty!==q.specialty||
      search&&!u.fullName.toLocaleLowerCase('ar').includes(search)&&!specialty.toLocaleLowerCase('ar').includes(search)))continue;
    const subject=moduleSubject(u,findUserRole(u,auth.roles)?.id,teams);
    const site=org.location(u.stationId);
    rows.push({...state,name:u.fullName,station:u.stationId,department:u.departmentId,specialty,backup,open:null,
      overdue:null,blocked:null,location:site.kind,stationPath:site.path,departmentPath:org.departmentPath(u.stationId,u.departmentId),
      canMessage:canMessage&&u.id!==auth.user.id&&moduleAllowed(auth,'messaging',u.stationId)&&
        allowsModule(settings.moduleAccess,'messaging',subject,undefined,u.stationId),
      canAssign:mayAssign(u)});
  }
  const work=readEmployeeWork(db,auth,scope,rows.map(r=>people.get(r.id)!),now,zone,q.section==='timeline'?q.employee:undefined);
  for(const row of rows){
    const totals=work.totals.get(row.id);
    if(totals)Object.assign(row,totals);
  }
  const partial=users.partial||reader.partial;
  if(q.coverage)return employeeCoverage(db,{at,zone,date,station:q.station!,department:q.department!,specialty:q.specialty,
    planned,partial,plans,shifts:projected,leaves,people:rows,workPartial:work.partial});
  if(q.employee)return employeeDetails(db,auth,scope,work,{
    at,zone,employee:rows[0],partial,section:q.section??'work',days:q.days==='1'?1:q.days==='30'?30:7,page:q.page,
  });
  return {at,zone,delegated,workload:work.totals.size>0,partial:partial||work.partial,
    stations:org.stations,departments:org.departments,
    specialties:[...specialties].sort((a,b)=>a.localeCompare(b,'ar')),...listEmployees(rows,q)} satisfies EmployeeAvailabilityData;
}

/** Reuse the same snapshot and grants. Never expose people, leave details or session identifiers to the assistant. */
export function availabilityCounts(db:NewsroomDatabase,auth:AuthContext,now:number){
  const scope=scopeFor(db,auth);
  const result=scope&&snapshot(db,auth,scope,{page:1},now);
  if (!result || !('counts' in result) || !('zone' in result)) return;
  const {counts,partial,zone}=result;
  return {counts,partial,zone};
}

export function employeeAvailabilityRouter(db:NewsroomDatabase){
  const router=Router();
  router.get('/',(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');
    const auth=req.auth;
    const query=filters.safeParse(req.query);
    if(!query.success){res.status(400).json({error:'تحقق من مرشحات توفر الموظفين.'});return;}
    const scope=auth&&scopeFor(db,auth);
    if(query.data.check){res.json({data:{available:!!scope}});return;}
    const data=auth&&scope&&snapshot(db,auth,scope,query.data,Date.now());
    if(!data){res.status(403).json({error:'خارج نطاق متابعة الدوام.'});return;}
    res.json({data});
  });
  return router;
}
