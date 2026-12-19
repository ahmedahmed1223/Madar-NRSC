import type { Department } from './departments';
import type { RoleDefinition } from './rbac';
import { stationGroupsOf, stationScope, stationsOf, type Station, type StationGroup } from './stations';
import { allowsModule, moduleForScreen, moduleSubject, type ModuleAccessSettings } from './moduleAccess';
import type { User } from '../types';

export type PermissionTarget = 'role' | 'department' | 'user';
export interface PermissionsSnapshot {
  version: string;
  roles: RoleDefinition[];
  departments: Department[];
  users: User[];
}
export interface PermissionWrite {
  version: string;
  kind: PermissionTarget;
  id: string;
  permissions: string[];
}


export function previewModuleAccess(
  settings: ModuleAccessSettings | undefined,
  nav: string,
  user: Parameters<typeof moduleSubject>[0],
  roleId: string | undefined,
  departments: readonly Department[],
): boolean {
  const subject = moduleSubject(user, roleId, departments);
  if (nav === 'on-air' && !allowsModule(settings, 'air', subject)) return false;
  if (nav === 'on-air' || nav === 'studio-screen' || nav === 'calendar') {
    return allowsModule(settings, 'programmes', subject) || allowsModule(settings, 'bulletins', subject);
  }
  const module = moduleForScreen(nav);
  return !module || allowsModule(settings, module, subject);
}

export function permissionTargetRestriction(
  actor: Pick<User, 'id' | 'role' | 'customRoleId' | 'stationId' | 'managedStationIds' | 'managedGroupIds' | 'stationScopeIds'>,
  kind: PermissionTarget,
  selectedRole?: Pick<RoleDefinition, 'id' | 'roleCode'>,
  selectedUser?: Pick<User, 'id' | 'role' | 'stationId'>,
  settings?: { stations?: Station[]; stationGroups?: StationGroup[] },
): string | undefined {
  if (kind === 'role' && selectedRole) {
    if (selectedRole.roleCode === 'SUPER_ADMIN') return 'دور مدير النظام العام محمي ويملك الصلاحيات كاملة؛ لا يمكن تعديل اختياراته هنا.';
    if (actor.role !== 'SUPER_ADMIN' && selectedRole.roleCode === 'ADMIN') return 'تعديل صلاحيات مدير النظام مخصّص لمدير النظام العام.';
    if (actor.role !== 'SUPER_ADMIN' && (selectedRole.id === actor.customRoleId || selectedRole.roleCode === actor.role)) {
      return 'اطلب من مسؤول آخر مخوّل تعديل صلاحيات الدور الذي تحمله.';
    }
  }
  if (kind === 'user' && selectedUser) {
    if (selectedUser.id === actor.id) return 'اطلب من مسؤول آخر مخوّل تعديل صلاحيات حسابك.';
    if (selectedUser.role === 'SUPER_ADMIN') return 'حساب مدير النظام العام محمي ويملك كل الصلاحيات.';
    if (selectedUser.role === 'ADMIN' && actor.role !== 'SUPER_ADMIN') return 'تعديل صلاحيات حساب مدير النظام مخصّص لمدير النظام العام.';
    if (actor.stationScopeIds != null || actor.role === 'GENERAL_MANAGER') {
      const hasScope = actor.stationScopeIds != null || !!(actor.stationId || actor.managedStationIds?.length || actor.managedGroupIds?.length);
      const scope = stationScope(stationsOf(settings), actor, stationGroupsOf(settings));
      if (selectedUser.stationId ? !scope.has(selectedUser.stationId) : hasScope) {
        return 'حساب الموظف خارج نطاق المحطات التي يتابعها المدير العام.';
      }
    }
  }
}
