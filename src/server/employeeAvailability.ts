import { Router } from 'express';
import { z } from 'zod';
import { assignedWorkOnly } from '../shared/assignedWork';
import { assignmentScope } from '../shared/assignmentScope';
import type { CollectionName } from '../shared/collections';
import { addDaysIso, stationTimeZone } from '../shared/dates';
import { departmentsOf, departmentWorkScope, findDepartmentId, departmentStationIds } from '../shared/departments';
import { employeeStateAt, type EmployeeAvailabilityData, type EmployeeAvailabilityRow } from '../shared/employeeAvailability';
import { managerScope } from '../shared/managerToday';
import { allowsModule, moduleSubject } from '../shared/moduleAccess';
import { stepTypesOf } from '../shared/productionCards';
import { findUserRole } from '../shared/rbac';
import type { RosterEntry } from '../shared/roster';
import { projectRoster, scheduledPlanUserIds, type RosterPlanRecord } from '../shared/rosterPlans';
import { rosterScope } from '../shared/rosterScope';
import { canOpenScreen } from '../shared/screens';
import { stationGroupsOf, stationsOf, stationChildrenIds } from '../shared/stations';
import { stationWall } from '../shared/stationTime';
import { taskCategoriesOf } from '../shared/taskCustomization';
import { collectWork } from '../shared/workload';
import type { User, SystemSettings } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { managementAllowed, reportPageReader } from './managementScope';
import { moduleAllowed, moduleAllowsRecord } from './moduleAccess';
import { canRead, stationBindingVisible } from './policy';
import { reportOversight } from './reportOversight';
import { approvedRosterLeaves } from './rosterLeaves';

const field=z.string().trim().max(210).optional();
const filters=z.object({
  check:z.literal('1').optional(),picker:z.literal('1').optional(),station:field,department:field,specialty:field,
  search:field,session:z.enum(['recent','idle','none','unknown']).optional(),
  duty:z.enum(['current','outside','unknown','leave','upcoming','backup','overlap']).optional(),
  page:z.coerce.number().int().min(1).max(5000).default(1),
}).strict();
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
type Scope=NonNullable<ReturnType<typeof scopeFor>>;

// Count open work via the same workload projection. No titles, private notes or task IDs leave the server.
function openCounts(db:NewsroomDatabase,auth:AuthContext,scope:Scope,members:User[]) {
  const {settings,teams,stations,leadership}=scope;
  const all=auth.can('workload.view_all'), station=auth.can('workload.view');
  if(!scope.screen('workload')||!all&&!station&&!auth.can('workload.view_department'))return null;
  const allowed=managerScope(auth.user,stations,all,stationGroupsOf(settings));
  const own=findDepartmentId(auth.user,teams);
  const taskRule=reportOversight(db,auth,'tasks');
  const productionRule=reportOversight(db,auth,'production');
  const people=new Map(members.filter(u=>u.stationId&&allowed.has(u.stationId)&&
    (all||station||own&&own===u.departmentId||!!leadership.departmentFor(u))).map(u=>[u.id,u]));
  if(!people.size)return null;
  const lookup=(c:CollectionName,id:string)=>db.getRow(c,id)?.d;
  const reader=reportPageReader(db,12000);
  let readable=false;
  function permitted(collection:'tasks'|'productionCards'|'news'|'requests',permission:string,module:'tasks'|'assignments'|'news'|'requests'){
    if(!auth.can(permission)||!moduleAllowed(auth,module))return [];
    const rule=collection==='news'?productionRule:taskRule;
    if(rule&&!rule.active)return [];
    readable=true;
    return Array.from(reader.read(collection),r=>r.d).filter(row=>row&&canRead(auth,collection,row,lookup)&&
      moduleAllowsRecord(auth,module,collection,row,lookup)&&(!rule||rule.allows(row.stationId,row.departmentId)));
  }
  const work=collectWork({tasks:permitted('tasks','tasks.view','tasks'),
    cards:permitted('productionCards','cards.view','assignments'),news:permitted('news','news.view','news'),
    requests:permitted('requests','requests.manage','requests'),users:members,
    stepTypes:stepTypesOf(settings),taskCategories:taskCategoriesOf(settings)});
  if(!readable||reader.partial)return null;
  const counts=new Map([...people.keys()].map(id=>[id,0]));
  const counted=new Set<string>();
  for(const w of work){
    const person=w.userId&&people.get(w.userId);
    if(!w.open||!person||counted.has(w.key)||!person.stationId||w.stationId&&w.stationId!==person.stationId)continue;
    const rule=w.source==='NEWS'?productionRule:taskRule;
    if(rule&&!rule.allows(person.stationId,person.departmentId))continue;
    counted.add(w.key);
    counts.set(person.id,(counts.get(person.id)??0)+1);
  }
  return counts;
}

function snapshot(db:NewsroomDatabase,auth:AuthContext,scope:Scope,q:Filters,now:number){
  const {grants,teams,stations,settings,screen,delegated,leadership}=scope;
  if(q.station&&!grants.has(q.station)||q.department&&![...grants].some(([id,set])=>(!q.station||q.station===id)&&set.has(q.department!)))return null;
  const zone=stationTimeZone(settings.defaultTimezone)??'UTC';
  const at=new Date(now).toISOString(), today=stationWall(now,zone).date;
  const from=addDaysIso(today,-1),to=addDaysIso(today,2);
  const users=reportPageReader(db,5000);
  const people=new Map<string,User&{departmentId:string;stationId:string}>();
  for(const row of users.read('users')){
    const user=row.d as User;
    if(!user?.isActive||user.id!==row.id||!user.stationId||
      !canRead(auth,'users',user)||auth.user.role!=='SUPER_ADMIN'&&['SUPER_ADMIN','ADMIN'].includes(user.role)&&user.id!==auth.user.id)continue;
    const departmentId=findDepartmentId(user,teams);
    if(!departmentId||!grants.get(user.stationId)?.has(departmentId)||q.station&&q.station!==user.stationId||
      q.department&&q.department!==departmentId)continue;
    const subject=moduleSubject(user,findUserRole(user,auth.roles)?.id,teams);
    if(!allowsModule(settings.moduleAccess,'planning',subject,undefined,user.stationId))continue;
    people.set(user.id,{...user,stationId:user.stationId,departmentId});
  }
  const ids=[...people.keys()],members=[...people.values()];
  const sessions=new Map(db.usageSessions(ids,at).map(x=>[x.user_id,x.latest]));
  const reader=reportPageReader(db,20000);
  const entries=Array.from(reader.read('roster'),r=>r.d as RosterEntry).filter(e=>{
    const user=people.get(e.userId);
    return user&&user.departmentId===e.departmentId&&(!e.stationId||e.stationId===user.stationId)&&e.date>=from&&e.date<=to;
  });
  const plans=Array.from(reader.read('rosterPlans'),r=>r.d as RosterPlanRecord);
  const projected=projectRoster(entries,plans,members,from,to,teams);
  const planned=scheduledPlanUserIds(plans,members,today,teams);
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
    const backup=state.session==='recent'&&state.duty==='current'&&!state.onLeave;
    const matches=q.duty==='backup'?backup:q.duty==='leave'?state.onLeave:q.duty==='overlap'?state.next?.leaveOverlap:
      q.duty==='upcoming'?state.next:!q.duty||state.duty===q.duty;
    if(!matches||q.session&&q.session!==state.session||q.specialty&&specialty!==q.specialty||
      search&&!u.fullName.toLocaleLowerCase('ar').includes(search))continue;
    const subject=moduleSubject(u,findUserRole(u,auth.roles)?.id,teams);
    rows.push({...state,name:u.fullName,station:u.stationId,department:u.departmentId,specialty,backup,open:null,
      canMessage:canMessage&&u.id!==auth.user.id&&moduleAllowed(auth,'messaging',u.stationId)&&
        allowsModule(settings.moduleAccess,'messaging',subject,undefined,u.stationId),
      canAssign:mayAssign(u)});
  }
  rows.sort((a,b)=>a.name.localeCompare(b.name,'ar')||a.id.localeCompare(b.id));
  const pages=Math.max(1,Math.ceil(rows.length/pageSize)),page=Math.min(q.page,pages);
  const visible=rows.slice((page-1)*pageSize,page*pageSize);
  const counts=openCounts(db,auth,scope,visible.map(r=>people.get(r.id)!));
  for(const row of visible)row.open=counts?.get(row.id)??null;
  return {at,zone,delegated,workload:!!counts,partial:users.partial||reader.partial,
    stations:stations.filter(s=>grants.has(s.id)).map(({id,name})=>({id,name})),
    departments:teams.filter(t=>[...grants].some(([id,set])=>(!q.station||q.station===id)&&set.has(t.id))).map(({id,name})=>({id,name})),
    specialties:[...specialties].sort((a,b)=>a.localeCompare(b,'ar')),rows:visible,total:rows.length,page,pages,
    counts:{recent:rows.filter(r=>r.session==='recent').length,current:rows.filter(r=>r.duty==='current'&&!r.onLeave).length,
      onLeave:rows.filter(r=>r.onLeave).length,upcoming:rows.filter(r=>r.next).length,overlap:rows.filter(r=>r.next?.leaveOverlap).length,
      backup:rows.filter(r=>r.backup).length}} satisfies EmployeeAvailabilityData;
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
