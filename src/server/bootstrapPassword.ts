import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';
import { hashPassword, markTemporaryPassword, tempPasswordKey, temporaryPasswordExpired, validatePasswordStrength } from './auth';
import { readAccountSecurityPolicy } from './accountSecurity';
import { logger } from './logger';

const FIRST_PASSWORD = 'bootstrap_password_account';

export function trackFirstTemporaryPassword(db: NewsroomDatabase, config: AppConfig, userId: string) {
  markTemporaryPassword(db, userId, readAccountSecurityPolicy(db, config).temporaryHours);
  const expires = db.getMeta(tempPasswordKey(userId));
  db.setMeta(FIRST_PASSWORD, JSON.stringify([userId, expires]));
}

function recoverableAccount(db: NewsroomDatabase, config: AppConfig) {
  if (!config.admin.password || db.countCredentials() !== 1) return null;
  const email = (config.admin.email || 'admin@madar.local').toLowerCase();
  const credential = db.getCredentialsByEmail(email);
  if (!credential?.mustChangePassword || credential.totpEnabled || !temporaryPasswordExpired(db, credential.userId)) return null;
  const expires = db.getMeta(tempPasswordKey(credential.userId));
  if (db.getMeta(FIRST_PASSWORD) !== JSON.stringify([credential.userId, expires])) return null;
  const user = db.getRow('users', credential.userId)?.d;
  return user?.role === 'SUPER_ADMIN' && user.isActive !== false && !user.deletedAt ? credential : null;
}

/** An explicit server-side recovery for an expired, unclaimed first administrator only. */
export async function recoverExpiredFirstPassword(db: NewsroomDatabase, config: AppConfig) {
  const credential = recoverableAccount(db, config);
  if (!credential) return;
  const password = config.admin.password!;
  const weak = validatePasswordStrength(password, readAccountSecurityPolicy(db, config));
  if (weak) throw new Error('ADMIN_PASSWORD does not satisfy the password policy');
  const hash = await hashPassword(password);
  const recovered = db.transaction(() => {
    const current = recoverableAccount(db, config);
    if (current?.userId !== credential.userId || current.passwordHash !== credential.passwordHash) return false;
    db.setPassword(credential.userId, credential.email, hash, true);
    markTemporaryPassword(db, credential.userId, 0);
    db.deleteUserSessions(credential.userId);
    db.setMeta(FIRST_PASSWORD, '');
    return true;
  });
  if (recovered) logger.warn('expired initial administrator password replaced from ADMIN_PASSWORD');
}
