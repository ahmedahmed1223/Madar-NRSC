import type { Department } from './departments';
import { allowsModule, FEATURE_PARENTS, moduleAllowsNewWork, moduleForScreen, moduleSubject, type ModuleAccessSettings, type ModuleId } from './moduleAccess';
import { evaluatePermission, findUserRole, type RoleDefinition } from './rbac';
import { ASSIGNABLE_SCREENS, canOpenScreen } from './screens';
import type { User } from '../types';

export function compareModuleAccess(id: ModuleId, user: User, roles: RoleDefinition[], departments: readonly Department[],
  baseline: ModuleAccessSettings | undefined, policy: ModuleAccessSettings) {
  const role = findUserRole(user, roles);
  const subject = moduleSubject(user, role?.id, departments);
  const eligible = Boolean(FEATURE_PARENTS[id]) || ASSIGNABLE_SCREENS.some(nav =>
    moduleForScreen(nav) === id && canOpenScreen(nav, role, code => evaluatePermission(user, code, roles, departments), user.role === 'SUPER_ADMIN'));
  const before = allowsModule(baseline, id, subject);
  const after = allowsModule(policy, id, subject);
  const intake = moduleAllowsNewWork(policy, id, subject);
  return { before, after, eligible, intake, finishing: after && !intake };
}
