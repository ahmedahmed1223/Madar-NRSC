import { createHash } from 'node:crypto';
import { parseAccountSecurityPolicy, type AccountSecurityPolicy, type AccountSecurityStatus } from '../shared/accountSecurity';
import { SINGLETON_ID } from '../shared/collections';
import { departmentsOf } from '../shared/departments';
import type { User } from '../types';
import { ACCOUNT_SECURITY_KEY, readAccountSecurityPolicy } from './accountSecurity';
import { loadRoles, markTemporaryPassword, tempPasswordKey, type AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';
import { accountSecurityAdminError, accountStationError } from './permissionChanges';
import { verifyTotp } from './totp';
import { demoteBeforeReset, enrollBeforeGrant, privilegedPermissions, privilegedTotpEnabled, privilegedTotpReadiness, protectedAccount, recoveryRequired } from './privilegedTotp';
import { evaluatePermission } from '../shared/rbac';
import { BusinessWriteError } from './postgres/businessCommands';

type PolicyDefaults = Pick<AppConfig, 'tempPasswordHours'>;
type PolicyConfig = PolicyDefaults & Pick<AppConfig, 'loginRateLimitPer15Min'>;

export type AccountManagementInputs = {
  accountUnlock: { targetId: string };
  accountTotpReset: { targetId: string };
  accountRevokeSessions: { targetId: string };
  accountPasswordReset: {
    targetId: string;
    hash: string;
    expectedPolicyVersion: string;
    expectedTargetVersion: string;
    tempPasswordHours: number;
  };
  accountSecurityPolicy: { policy: unknown; expectedPolicyVersion: string; attemptLimit: number };
};

type AccountManagementResults = {
  accountUnlock: { success: true };
  accountTotpReset: { success: true };
  accountRevokeSessions: { success: true };
  accountPasswordReset: { success: true; expiresAt: string };
  accountSecurityPolicy: { policy: AccountSecurityPolicy; attemptLimit: number };
};
type AccountManagementCommand = {
  [Kind in keyof AccountManagementInputs]: { kind: Kind; input: AccountManagementInputs[Kind] }
}[keyof AccountManagementInputs];

function requireAccountPermission(allowed: boolean) {
  if (!allowed) throw new BusinessWriteError(403, 'صلاحياتك لا تسمح بإدارة أمان الحسابات.', 'FORBIDDEN');
}

export function readManageableAccount(db: NewsroomDatabase, auth: AuthContext, targetId: string, stationFirst = false) {
  const row = db.getRow('users', targetId);
  const user = row?.d as User | undefined;
  if (!row || !user || user.deletedAt) throw new BusinessWriteError(404, 'المستخدم غير موجود');
  const settings = db.getRow('settings', SINGLETON_ID)?.d;
  const stationError = accountStationError(auth.user, user, settings);
  const securityError = () => accountSecurityAdminError(auth, user, loadRoles(db), departmentsOf(settings));
  const denied = stationFirst ? stationError ?? securityError() : securityError() ?? stationError;
  if (denied) throw new BusinessWriteError(403, denied, 'FORBIDDEN');
  return { user, rowVersion: row.v, rowPosition: row.p };
}

export function readAccountSecurityStatus(db: NewsroomDatabase, auth: AuthContext, targetId: string): AccountSecurityStatus {
  const canUnlock = auth.can('users.suspend_delete');
  const canIssueTemporaryPassword = auth.can('users.create');
  requireAccountPermission(auth.can('users.view') && (canUnlock || canIssueTemporaryPassword));
  const { user } = readManageableAccount(db, auth, targetId);
  const credential = db.getCredentials(user.id);
  return {
    lockedUntil: credential?.lockedUntil && Date.parse(credential.lockedUntil) > Date.now() ? credential.lockedUntil : null,
    failedAttempts: credential?.failedAttempts ?? 0,
    hasPassword: Boolean(credential),
    mustChangePassword: Boolean(credential?.mustChangePassword),
    temporaryExpiresAt: credential?.mustChangePassword ? db.getMeta(tempPasswordKey(user.id)) || null : null,
    canUnlock: canUnlock && Boolean(credential),
    canIssueTemporaryPassword: canIssueTemporaryPassword && user.id !== auth.user.id,
  };
}

function version(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function storedPolicyVersion(db: NewsroomDatabase) {
  return version(db.getMeta(ACCOUNT_SECURITY_KEY));
}

export function accountSecurityPolicyState(db: NewsroomDatabase, config: PolicyConfig) {
  return {
    version: storedPolicyVersion(db),
    policy: readAccountSecurityPolicy(db, config),
    attemptLimit: Math.min(20, config.loginRateLimitPer15Min),
  };
}

function passwordResetState(db: NewsroomDatabase, user: User, config: PolicyDefaults) {
  const policy = readAccountSecurityPolicy(db, config);
  const credential = db.getCredentials(user.id);
  const email = user.email.toLowerCase();
  return {
    email, policy, policyVersion: version(policy),
    targetVersion: version([email, credential?.passwordHash ?? null, db.getMeta(tempPasswordKey(user.id))]),
  };
}

export function readAccountPasswordReset(db: NewsroomDatabase, auth: AuthContext, targetId: string, config: PolicyDefaults) {
  requireAccountPermission(auth.can('users.create'));
  const { user } = readManageableAccount(db, auth, targetId);
  if (user.id === auth.user.id) {
    throw new BusinessWriteError(403, 'لتغيير كلمة مرورك استخدم شاشة تغيير كلمة المرور الخاصة بحسابك.', 'FORBIDDEN');
  }
  const { policy, policyVersion, targetVersion } = passwordResetState(db, user, config);
  return { policy, policyVersion, targetVersion };
}

/** Called inside the business transaction with the current, locked session. */
export function executeAccountManagement<Command extends AccountManagementCommand>(
  db: NewsroomDatabase, auth: AuthContext, command: Command, ip?: string,
): AccountManagementResults[Command['kind']];
export function executeAccountManagement(db: NewsroomDatabase, auth: AuthContext, command: AccountManagementCommand, ip?: string):
  AccountManagementResults[keyof AccountManagementResults] {
  if (command.kind === 'accountSecurityPolicy') {
    requireAccountPermission(auth.can('system.settings') && auth.can('users.manage_roles_permissions'));
    const { attemptLimit, expectedPolicyVersion } = command.input;
    const policy = parseAccountSecurityPolicy(command.input.policy);
    if (!policy || policy.maxAttempts > attemptLimit) throw new BusinessWriteError(400, 'راجع الحدود المسموح بها لسياسة تسجيل الدخول.');
    if (storedPolicyVersion(db) !== expectedPolicyVersion) {
      throw new BusinessWriteError(409, 'تغيّرت سياسة تسجيل الدخول. حدّث الإعدادات قبل المحاولة مجددًا.', 'ACCOUNT_POLICY_CHANGED');
    }
    const wasRequired = privilegedTotpEnabled(db);
    if (policy.requirePrivilegedTotp === undefined && wasRequired) policy.requirePrivilegedTotp = true;
    const changingTotp = wasRequired !== !!policy.requirePrivilegedTotp;
    if (changingTotp) {
      if (!protectedAccount(db.getCredentials(auth.user.id))) {
        throw new BusinessWriteError(403, 'فعّل التحقق بخطوتين لحسابك أولًا.', 'TOTP_REQUIRED');
      }
      if (policy.requirePrivilegedTotp) {
        const readiness = privilegedTotpReadiness(db);
        if (!readiness.canEnable) {
          throw new BusinessWriteError(409, readiness.missing ? enrollBeforeGrant : recoveryRequired, 'TOTP_PREREQUISITES');
        }
      }
    }
    db.setMeta(ACCOUNT_SECURITY_KEY, JSON.stringify(policy));
    recordAuditEntry(db, auth.user, 'ACCOUNT_SECURITY_POLICY_UPDATE', 'SETTINGS', 'account-security', 'SECURITY',
      changingTotp ? (policy.requirePrivilegedTotp ? 'إلزام التحقق بخطوتين للصلاحيات العليا' : 'إيقاف إلزام التحقق بخطوتين للصلاحيات العليا')
        : 'تحديث سياسة تسجيل الدخول وكلمات المرور', ip);
    return { policy, attemptLimit };
  }

  requireAccountPermission(auth.can(command.kind === 'accountPasswordReset' ? 'users.create' : 'users.suspend_delete'));
  const { user, rowPosition } = readManageableAccount(db, auth, command.input.targetId, command.kind === 'accountRevokeSessions');
  if (command.kind === 'accountPasswordReset') {
    if (user.id === auth.user.id) {
      throw new BusinessWriteError(403, 'لتغيير كلمة مرورك استخدم شاشة تغيير كلمة المرور الخاصة بحسابك.', 'FORBIDDEN');
    }
    const { hash, expectedPolicyVersion, expectedTargetVersion, tempPasswordHours } = command.input;
    const state = passwordResetState(db, user, { tempPasswordHours });
    if (state.policyVersion !== expectedPolicyVersion) {
      throw new BusinessWriteError(409, 'تغيّرت سياسة كلمات المرور. أعد إعداد كلمة المرور المؤقتة.', 'ACCOUNT_POLICY_CHANGED');
    }
    if (state.targetVersion !== expectedTargetVersion) {
      throw new BusinessWriteError(409, 'تغيّرت بيانات دخول الحساب. حدّثها قبل المحاولة مجددًا.', 'ACCOUNT_SECURITY_CHANGED');
    }
    const owner = db.getCredentialsByEmail(state.email);
    if (owner && owner.userId !== user.id) throw new BusinessWriteError(409, 'البريد الإلكتروني مستخدم لحساب آخر');
    const issuedAt = Date.now();
    db.setPassword(user.id, state.email, hash, true);
    markTemporaryPassword(db, user.id, state.policy.temporaryHours, issuedAt);
    db.deleteUserSessions(user.id);
    recordAuditEntry(db, auth.user, 'PASSWORD_RESET', 'USER', user.id, 'SECURITY',
      'إصدار كلمة مرور مؤقتة للمستخدم ' + user.fullName, ip);
    return { success: true, expiresAt: new Date(issuedAt + state.policy.temporaryHours * 3_600_000).toISOString() };
  }

  if (command.kind === 'accountUnlock') {
    if (!db.getCredentials(user.id)) throw new BusinessWriteError(404, 'لا توجد بيانات دخول لهذا الحساب.');
    db.resetFailedLogins(user.id);
    recordAuditEntry(db, auth.user, 'ACCOUNT_UNLOCKED', 'USER', user.id, 'SECURITY', 'رفع قفل الدخول وتصفير المحاولات', ip);
  } else if (command.kind === 'accountRevokeSessions') {
    db.deleteUserSessions(user.id, user.id === auth.user.id ? auth.sessionId : undefined);
    recordAuditEntry(db, auth.user, 'SESSIONS_REVOKED', 'USER', user.id, 'SECURITY', `إنهاء كل جلسات: ${user.fullName}`, ip);
  } else {
    if (user.id === auth.user.id) {
      throw new BusinessWriteError(403, 'لإلغاء التحقق بخطوتين لحسابك استخدم إعدادات الأمان في حسابك.', 'FORBIDDEN');
    }
    if (privilegedTotpEnabled(db)) {
      const roles = loadRoles(db);
      const departments = departmentsOf(db.getRow('settings', SINGLETON_ID)?.d);
      if (privilegedPermissions.some(permission => evaluatePermission(user, permission, roles, departments))) {
        throw new BusinessWriteError(409, demoteBeforeReset, 'TOTP_POLICY');
      }
    }
    db.writeRow('users', user.id, { ...user, twoFactorEnabled: false }, rowPosition, auth.user.id);
    db.setTotp(user.id, null, false);
    db.deleteUserSessions(user.id);
    recordAuditEntry(db, auth.user, '2FA_RESET', 'USER', user.id, 'SECURITY',
      `إلغاء التحقق بخطوتين للمستخدم ${user.fullName} من قبل الإدارة`, ip);
  }
  return { success: true };
}


/** These account changes run under the same session and revision locks as administrator resets. */
export function prepareOwnTotp(db: NewsroomDatabase, auth: AuthContext, input: { previousHash: string; secret: string }) {
  const credential = db.getCredentials(auth.user.id);
  if (!credential || credential.passwordHash !== input.previousHash) {
    throw new BusinessWriteError(409, 'تغيّرت بيانات الدخول. سجّل الدخول من جديد.', 'ACCOUNT_SECURITY_CHANGED');
  }
  if (credential.totpEnabled) throw new BusinessWriteError(409, 'التحقق بخطوتين مفعّل مسبقاً');
  db.setTotp(auth.user.id, input.secret, false);
  const issuer = db.getRow('settings', SINGLETON_ID)?.d?.organizationNameEn || 'Madar NRCS';
  return { email: credential.email, issuer };
}

export function changeOwnTotp(db: NewsroomDatabase, auth: AuthContext,
  input: { enable: true; code: string } | { enable: false; code: string; previousHash: string }, ip?: string) {
  const user = db.getRow('users', auth.user.id);
  const credential = db.getCredentials(auth.user.id);
  if (!user || !credential?.totpSecret) throw new BusinessWriteError(400,
    input.enable ? 'ابدأ إعداد التحقق بخطوتين أولاً' : 'التحقق بخطوتين غير مفعّل');
  if (input.enable && credential.totpEnabled) throw new BusinessWriteError(409, 'التحقق بخطوتين مفعّل مسبقاً');
  if (input.enable === false) {
    if (privilegedTotpEnabled(db) && privilegedPermissions.some(auth.can)) {
      throw new BusinessWriteError(409, demoteBeforeReset, 'TOTP_POLICY');
    }
    if (credential.passwordHash !== input.previousHash) {
      throw new BusinessWriteError(409, 'تغيّرت بيانات الدخول. سجّل الدخول من جديد.', 'ACCOUNT_SECURITY_CHANGED');
    }
    if (!credential.totpEnabled) throw new BusinessWriteError(400, 'التحقق بخطوتين غير مفعّل');
  }
  const counter = verifyTotp(credential.totpSecret, input.code, input.enable ? undefined : credential.totpLastCounter);
  if (counter === null) throw new BusinessWriteError(400, input.enable
    ? 'رمز التحقق غير صحيح، تأكد من ضبط وقت الجهاز' : 'رمز التحقق غير صحيح أو مستخدم مسبقاً');
  if (input.enable) db.setTotp(auth.user.id, credential.totpSecret, true, counter);
  else if (!db.consumeTotp(credential, counter, true)) {
    throw new BusinessWriteError(400, 'رمز التحقق غير صحيح أو مستخدم مسبقاً');
  }
  db.deleteUserSessions(auth.user.id, auth.sessionId);
  db.writeRow('users', user.id, { ...user.d, twoFactorEnabled: input.enable }, user.p, auth.user.id);
  recordAuditEntry(db, auth.user, input.enable ? '2FA_ENABLED' : '2FA_DISABLED', 'USER', user.id, 'SECURITY',
    `${input.enable ? 'تفعيل' : 'إلغاء'} التحقق بخطوتين للحساب ${auth.user.fullName}`, ip);
}
