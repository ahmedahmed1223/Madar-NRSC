import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import type { User } from '../types';
import { assignedWorkOnly } from '../shared/assignedWork';
import { departmentIdOf, departmentsOf, departmentStationIds } from '../shared/departments';
import { hasStationScopeRestriction, stationChildrenIds, stationGroupsOf, stationScope, stationsOf } from '../shared/stations';
import { moduleAllowed } from './moduleAccess';
import type { HrScope } from '../shared/hrLeavePolicy';

export const hrRights = ['hr.view','hr.policy_manage','hr.balance_view','hr.attachments_view','hr.balance_manage','hr.approve','hr.profile_manage','hr.reports_view','hr.reports_export'] as const;
export type HrRight = typeof hrRights[number];

/** New HR rights never inherit roster mutation or report oversight. Explicit HR rights
 * still intersect the account station ceiling and only owned/assigned locations;
 * station cooperation on production work isn't authority to review personnel. */
export function hrAllowed(db: NewsroomDatabase, auth: AuthContext, scope: HrScope, right: HrRight): boolean {
  const user = auth.user;
  if (!user.isActive || user.deletedAt || assignedWorkOnly(auth.can) || !auth.can('hr.view') || !(auth.can(right)||(right==='hr.balance_view'&&auth.can('hr.balance_manage')))) return false;
  const settings = db.getRow('settings','singleton')?.d;
  const stations = stationsOf(settings), groups = stationGroupsOf(settings), departments = departmentsOf(settings);
  const department = departments.find(d => d.id === scope.departmentId && !d.archived);
  if (!department || !stations.some(s => s.id === scope.stationId) || departmentStationIds(department, departments)?.includes(scope.stationId) === false ||
      !moduleAllowed(auth,'planning',scope.stationId)) return false;
  const unrestricted = user.role === 'SUPER_ADMIN' && !hasStationScopeRestriction(user);
  if (unrestricted) return true;
  const exact = new Set<string>([...user.managedStationIds ?? []]);
  if (user.stationId) { exact.add(user.stationId); for (const child of stationChildrenIds(stations,user.stationId)) exact.add(child); }
  for (const group of groups) if (user.managedGroupIds?.includes(group.id)) for (const id of group.stationIds) exact.add(id);
  return exact.has(scope.stationId) && stationScope(stations,user,groups).has(scope.stationId);
}
export function hrMember(db: NewsroomDatabase, scope: HrScope, id: string): User | undefined {
  const row = db.getRow('users',id);
  const user = row?.d as User | undefined;
  if (!user?.isActive || user.deletedAt || user.id !== id || user.stationId !== scope.stationId ||
      departmentIdOf(user,departmentsOf(db.getRow('settings','singleton')?.d)) !== scope.departmentId) return undefined;
  return user;
}
