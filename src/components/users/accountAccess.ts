import { normalizeOverrides } from '../../services/permissionOverrides';
import type { User } from '../../types';

// Only compare membership and permissions present in both the directory and the permissions snapshot.
// A login or a reordered list is not a reassignment. An empty station ceiling differs from inheritance.
export function accountAccessKey(user: User) {
  return JSON.stringify([
    user.id, !!user.deletedAt, user.isActive !== false, user.role, user.customRoleId,
    user.stationId, user.departmentId ?? user.department,
    user.stationScopeIds == null ? null : normalizeOverrides(user.stationScopeIds),
    normalizeOverrides(user.managedStationIds), normalizeOverrides(user.managedGroupIds),
    normalizeOverrides(user.customPermissions),
  ]);
}

export function accountAccessConflict(original: User, current?: User) {
  return !current || !!current.deletedAt || accountAccessKey(original) !== accountAccessKey(current);
}
