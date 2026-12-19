import { departmentStationIds, departmentsOf, findDepartmentId } from '../shared/departments';
import { stationTimeZone } from '../shared/dates';
import { assignedWorkOnly } from '../shared/assignedWork';
import type { RosterPlan, RosterPlanRecord } from '../shared/rosterPlans';
import { rosterPlanRecordError } from '../shared/rosterPlans';
import { rosterScope } from '../shared/rosterScope';
import { stationWall } from '../shared/stationTime';
import { hasStationScopeRestriction, stationGroupsOf, stationScope, stationsOf } from '../shared/stations';
import type { SystemSettings } from '../types';
import type { AuthContext } from './auth';
import { moduleAllowed } from './moduleAccess';
import type { Policy } from './policy';

function stationVisible(auth: AuthContext, stationId: string, settings: SystemSettings | undefined) {
  return typeof stationId === 'string' && ((!hasStationScopeRestriction(auth.user) && auth.can('system.settings')) ||
    stationScope(stationsOf(settings), auth.user, stationGroupsOf(settings)).has(stationId));
}

export function canReadRosterPlan(auth: AuthContext, record: RosterPlanRecord | null, settings?: SystemSettings): boolean {
  return !!record && !assignedWorkOnly(auth.can) && stationVisible(auth, record.stationId, settings) &&
    moduleAllowed(auth, 'planning', record.stationId);
}

export const rosterPlanPolicy: Policy = ({ auth, before, after, kind, list }) => {
  const settings = list?.('settings')[0] as SystemSettings | undefined;
  const departments = departmentsOf(settings);
  const scope = rosterScope(auth.user, auth.can, settings);
  const records = (list?.('rosterPlans') ?? []) as RosterPlanRecord[];
  const allows = (record: RosterPlanRecord) =>
    canReadRosterPlan(auth, record, settings) && scope.canManageDepartment(record.departmentId);
  const today = stationWall(Date.now(), stationTimeZone(settings?.defaultTimezone) || 'UTC').date;

  if (before && !allows(before)) return 'خطة الدوام أو الوردية خارج نطاق إدارتك';
  if (before?.kind === 'plan' && before.startsOn <= today) {
    return 'بدأ العمل بهذه الخطة. أنشئ نسخة بتاريخ بدء مستقبلي.';
  }

  if (kind === 'delete' || after?.deletedAt) {
    if (!before) return 'سجل الدوام غير متاح';
    if (after?.deletedAt) return 'استخدم إجراء الحذف المخصص للسجل';
    if (before.kind === 'shift' && records.some(record => record.kind === 'plan' && record.slots.some(slot => slot.shiftId === before.id))) {
      return 'هذه الوردية مستخدمة في خطة دوام. يمكنك أرشفتها.';
    }
    return null;
  }
  const invalid = rosterPlanRecordError(after);
  if (invalid) return invalid;
  const record = after as RosterPlanRecord;
  if (before && (record.id !== before.id || record.kind !== before.kind || record.departmentId !== before.departmentId ||
    record.stationId !== before.stationId || (record.kind === 'plan' && record.employeeId !== before.employeeId))) {
    return 'لا يمكن تغيير القسم أو المحطة أو الموظف لسجل دوام محفوظ';
  }
  const department = departments.find(item => item.id === record.departmentId && !item.archived);
  const allowedStations = department && departmentStationIds(department, departments);
  if (!department || !stationsOf(settings).some(station => station.id === record.stationId) ||
    (allowedStations && !allowedStations.includes(record.stationId)) || !allows(record)) {
    return 'لا تملك صلاحية إدارة الدوام للقسم في هذه المحطة';
  }
  if (record.kind === 'shift') return null;
  if (record.startsOn <= today) return 'حدد تاريخ بدء مستقبلي لخطة الدوام';

  if (record.employeeId) {
    const employee = list?.('users').find(user => user.id === record.employeeId);
    if (!employee || employee.deletedAt || employee.isActive === false || employee.stationId !== record.stationId ||
      findDepartmentId(employee, departments) !== record.departmentId || !scope.canManageMember(record.departmentId, employee)) {
      return 'اختر موظفًا نشطًا من القسم والمحطة المحددين';
    }
  }

  const siblings = records.filter((other): other is RosterPlan => other.kind === 'plan' && other.id !== record.id &&
    other.departmentId === record.departmentId && other.stationId === record.stationId && other.employeeId === record.employeeId);
  if (siblings.some(other => other.startsOn === record.startsOn)) return 'توجد خطة لهذا النطاق في تاريخ البدء نفسه';
  const predecessor = siblings.reduce<RosterPlan | undefined>((latest, other) =>
    other.startsOn < record.startsOn && (!latest || latest.startsOn < other.startsOn) ? other : latest, undefined);

  const shifts = new Map(records.filter(item => item.kind === 'shift' && !item.archived &&
    item.departmentId === record.departmentId && item.stationId === record.stationId).map(shift => [shift.id, shift]));
  for (const slot of record.slots) {
    // A saved plan or its successor can retain matching snapshots after the shift is edited or archived.
    const previous = [before?.kind === 'plan' ? before as RosterPlan : undefined, predecessor].some(plan =>
      plan?.slots.some(prior => prior.shiftId === slot.shiftId && prior.label === slot.label &&
        prior.start === slot.start && prior.end === slot.end));
    if (previous) continue;
    const shift = shifts.get(slot.shiftId);
    if (!shift || shift.kind !== 'shift' || shift.label !== slot.label || shift.start !== slot.start || shift.end !== slot.end) {
      return 'اختر وردية من القسم والمحطة وحدّث بياناتها قبل حفظ الخطة';
    }
  }
  return null;
};
