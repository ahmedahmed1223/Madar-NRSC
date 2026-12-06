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
    db.setMeta(ACCOUNT_SECURITY_KEY, JSON.stringify(policy));
    recordAuditEntry(db, auth.user, 'ACCOUNT_SECURITY_POLICY_UPDATE', 'SETTINGS', 'account-security', 'SECURITY',
      'تحديث سياسة تسجيل الدخول وكلمات المرور', ip);
    return { policy, attemptLimit };
  }

  requireAccountPermission(auth.can(command.kind === 'accountPasswordReset' ? 'users.create' : 'users.suspend_delete'));
  const { user, rowPosition } = readManageableAccount(db, auth, command.input.targetId, command.kind === 'accountRevokeSessions');
  if (command.kind === 'accountPasswordReset') {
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
    db.writeRow('users', user.id, { ...user, twoFactorEnabled: false }, rowPosition, auth.user.id);
    db.setTotp(user.id, null, false);
    db.deleteUserSessions(user.id);
    recordAuditEntry(db, auth.user, '2FA_RESET', 'USER', user.id, 'SECURITY',
      `إلغاء التحقق بخطوتين للمستخدم ${user.fullName} من قبل الإدارة`, ip);
  }
  return { success: true };
}
