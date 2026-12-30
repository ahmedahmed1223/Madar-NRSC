import { departmentsOf, findDepartmentId } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import { canManageWorkLogScope, workLogDepartments } from '../shared/workLogScope';
import type { User } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { managementAllowed } from './managementScope';
import { moduleAllowed } from './moduleAccess';
import { reportOversight } from './reportOversight';

type RecordScope = {stationId?:string;departmentId?:string};

/** Read-only boundary. Never substitute this for the direct supervisor's authority to write. */
export function workLogMonitoring(db:NewsroomDatabase,auth:AuthContext,
  rule=reportOversight(db,auth,'workLog')) {
  const settings=db.getRow('settings','singleton')?.d;
  const list=departmentsOf(settings);
  const enabled=auth.can('tasks.view')&&auth.can('workLog.view')&&moduleAllowed(auth,'tasks')&&
    (!rule||rule.active&&managementAllowed(db,auth));
  const allows=({stationId,departmentId}:RecordScope)=>enabled&&!!departmentId&&moduleAllowed(auth,'tasks',stationId)&&
    (rule?!!stationId&&rule.allows(stationId,departmentId):
      canManageWorkLogScope(auth,{stationId,departmentId},list,settings));
  const departments=!enabled?[]:rule?list.filter(dept=>rule.stations.some(stationId=>allows({stationId,departmentId:dept.id})))
    :workLogDepartments(auth,list,settings);
  const stations=stationsOf(settings).filter(s=>departments.some(d=>allows({stationId:s.id,departmentId:d.id})));
  const available=departments.length>0;
  const canExport=available&&auth.can('workLog.export')&&(!rule||rule.exportable&&auth.can('reports.export'));
  const permitsFilter=({stationId,departmentId}:RecordScope)=>!rule||(
    available&&(!stationId||stations.some(s=>s.id===stationId))&&
    (!departmentId||departments.some(d=>d.id===departmentId))&&
    (!stationId||!departmentId||allows({stationId,departmentId})));
  return {rule,enabled,allows,departments,stations,available,canExport,permitsFilter};
}

export type WorkLogMonitoring=ReturnType<typeof workLogMonitoring>;

/** Work-log oversight alone grants no access to the separate team-assignment feed. */
export function monitoredWorkTeam(db:NewsroomDatabase,auth:AuthContext,scope:WorkLogMonitoring){
  const tasks=reportOversight(db,auth,'tasks');
  if(!scope.rule&&!tasks)return null;
  const settings=db.getRow('settings','singleton')?.d;
  const list=departmentsOf(settings);
  const enabled=scope.available&&(!tasks||tasks.active&&managementAllowed(db,auth));
  const allows=(item:RecordScope)=>enabled&&!!item.stationId&&!!item.departmentId&&scope.allows(item)&&
    (!tasks||tasks.allows(item.stationId,item.departmentId))&&
    canManageWorkLogScope(auth,{departmentId:item.departmentId,stationId:item.stationId},list,settings);
  const member=(u:User)=>!!u.isActive&&!u.deletedAt&&allows({stationId:u.stationId,departmentId:findDepartmentId(u,list)});
  // The card owner has a station snapshot only. A restricted department cannot be inferred from today's account.
  const owner=(stationId?:string)=>enabled&&!!stationId&&scope.stations.some(s=>s.id===stationId)&&
    (!scope.rule||scope.rule.allows(stationId))&&(!tasks||tasks.allows(stationId));
  return {allows,member,owner};
}

/** Undefined preserves the existing navigation policy. A revoked grant stays explicitly false. */
export function workLogReportDelegation(db:NewsroomDatabase,auth:AuthContext):boolean|undefined {
  const rule=reportOversight(db,auth,'workLog');
  return rule?workLogMonitoring(db,auth,rule).available:undefined;
}
