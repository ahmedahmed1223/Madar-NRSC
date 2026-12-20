import type { PrivilegedTotpReadiness } from '../shared/accountSecurity';
import { departmentsOf } from '../shared/departments';
import { evaluatePermission } from '../shared/rbac';
import type { User } from '../types';
import { readAccountSecurityPolicy } from './accountSecurity';
import type { CredentialRecord, NewsroomDatabase } from './db';

// Include custom roles and departmental or personal grants. Titles alone do not confer access.
export const privilegedPermissions = ['system.settings', 'system.database_manage', 'users.manage_roles_permissions', 'users.create',
  'users.suspend_delete', 'news.approve', 'news.publish'];
export const protectedAccount = (credential?: CredentialRecord | null) =>
  !!credential?.totpEnabled && !!credential.totpSecret && credential.totpLastCounter > 0;

export const privilegedTotpEnabled = (db: NewsroomDatabase) =>
  readAccountSecurityPolicy(db, { tempPasswordHours: 72 }).requirePrivilegedTotp === true;

export function privilegedTotpReadiness(db: NewsroomDatabase, now = Date.now()): PrivilegedTotpReadiness {
  const roles = db.listCollection('roles').map(r => r.d);
  const departments = departmentsOf(db.getRow('settings', 'singleton')?.d);
  let covered = 0;
  let missing = 0;
  let recoveryAdmins = 0;
  for (const row of db.listCollection('users')) {
    const user: User = row.d;
    if (user.deletedAt || user.isActive === false) continue;
    const can = (permission: string) => evaluatePermission(user, permission, roles, departments);
    if (!privilegedPermissions.some(can)) continue;
    covered++;
    const credentials = db.getCredentials(user.id);
    if (!credentials || !protectedAccount(credentials)) {
      missing++;
      continue;
    }
    // accountSecurityAdminError permits only a SUPER_ADMIN to recover another
    // administrator. Two ordinary administrators cannot recover one another.
    if (user.role === 'SUPER_ADMIN' &&
      credentials.passwordHash && !credentials.mustChangePassword &&
      (!credentials.lockedUntil || Date.parse(credentials.lockedUntil) <= now)) recoveryAdmins++;
  }
  return { covered, missing, recoveryAdmins, canEnable: !missing && recoveryAdmins >= 2 };
}

export const enrollBeforeGrant = 'فعّل التحقق بخطوتين للحساب قبل منحه صلاحيات الإدارة أو اعتماد الأخبار أو نشرها. أنشئ الحساب بدور عادي أولًا.';
export const recoveryRequired = 'يلزم حسابان نشطان لمدير النظام العام، مع تحقق بخطوتين وكلمتَي مرور دائمتين وحسابين غير مقفلين.';
export const demoteBeforeReset = 'تتطلب صلاحيات الحساب التحقق بخطوتين. اسحب الصلاحيات المشمولة مؤقتًا قبل إعادة التهيئة.';

/** Evaluate the resulting user/role/department graph inside the writer's transaction.
 * Enforce two recovery accounts on activation. A temporary lock on a colleague
 * must not prevent suspending a compromised account. */
export function privilegedTotpChangeError(db: NewsroomDatabase): string | null {
  if (!privilegedTotpEnabled(db)) return null;
  const status = privilegedTotpReadiness(db);
  if (status.missing) return enrollBeforeGrant;
  if (!status.recoveryAdmins) return 'لا يمكن إزالة آخر مدير مؤهّل لاستعادة الحسابات.';
  return null;
}
