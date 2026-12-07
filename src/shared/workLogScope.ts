import { departmentHead, departmentMemberStation, departmentStationIds, type Department } from './departments';
import type { WorkLogReportEntry } from './workLogReport';
import type { EditorialTask, User } from '../types';
import { assignedWorkOnly, taskAssigneeId } from './assignedWork';
import { normalizeTaskStatus } from './taskWorkflow';
import { stationGroupsOf, stationScope, stationsOf, type Station, type StationGroup } from './stations';

/** Evaluate the department and station recorded at submission, even if the employee moves later. */
export function canManageWorkLogScope(
  auth: { user: User; can: (permission: string) => boolean },
  scope: Pick<WorkLogReportEntry, 'departmentId' | 'stationId'>,
  departments: readonly Department[],
  settings?: { stations?: Station[]; stationGroups?: StationGroup[] },
): boolean {
  const { user } = auth;
  if (user.role === 'SUPER_ADMIN' || user.role === 'ADMIN') return true;
  const department = departments.find(item => item.id === scope.departmentId);
  if (!department) return false;
  const stations = departmentStationIds(department, departments);
  const stationId = departmentMemberStation(scope.stationId, department, departments);
  if (stations && (!stationId || !stations.includes(stationId))) return false;
  if (user.role === 'GENERAL_MANAGER' || user.role === 'MAIN_STATION_MANAGER' || user.role === 'STATION_MANAGER') {
    if (!stationId) return user.role === 'GENERAL_MANAGER' && !user.stationId &&
      !user.managedStationIds?.length && !user.managedGroupIds?.length;
    return stationScope(stationsOf(settings), user, stationGroupsOf(settings)).has(stationId);
  }
  if (departmentHead(department.id, departments) === user.id) return true;
  return auth.can('workLog.manage') && user.departmentId === department.id &&
    !!stationId && departmentMemberStation(user.stationId, department, departments) === stationId;
}

export function cgWorkDecision(
  auth: Parameters<typeof canManageWorkLogScope>[0],
  task: EditorialTask,
  departments: readonly Department[],
  settings?: Parameters<typeof canManageWorkLogScope>[3],
): 'approve' | 'reopen' | undefined {
  const assigneeId = taskAssigneeId(task);
  if (!task.cgOrigin || !task.cgEvidence || !assigneeId || assigneeId === auth.user.id ||
      !auth.can('tasks.view') || assignedWorkOnly(auth.can) || !task.departmentId ||
      !canManageWorkLogScope(auth, { departmentId: task.departmentId, stationId: task.stationId }, departments, settings)) return;
  const status = normalizeTaskStatus(task.status);
  if (status === 'IN_REVIEW' && task.cgEvidence.manual) return 'approve';
  if (status === 'COMPLETED' && task.completedAt) return 'reopen';
}

export function managesWorkLogFamilies(user: User): boolean {
  return user.role === 'ADMIN' || user.role === 'SUPER_ADMIN' ||
    (user.role === 'GENERAL_MANAGER' && !user.stationId && !user.managedStationIds?.length && !user.managedGroupIds?.length);
}

export function workLogDepartments(
  auth: Parameters<typeof canManageWorkLogScope>[0],
  departments: readonly Department[],
  settings: Parameters<typeof canManageWorkLogScope>[3],
  configuration = false,
): Department[] {
  return departments.filter(department => {
    if (department.archived && configuration) return false;
    const stations = departmentStationIds(department, departments) ?? stationsOf(settings).map(item => item.id);
    if (configuration && (auth.user.role === 'ADMIN' || auth.user.role === 'SUPER_ADMIN')) return true;
    const allows = (stationId: string) => canManageWorkLogScope(auth, { departmentId: department.id, stationId }, departments, settings);
    return configuration ? stations.length > 0 && stations.every(allows) : stations.some(allows);
  });
}
