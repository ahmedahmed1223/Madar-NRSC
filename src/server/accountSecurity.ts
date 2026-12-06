import { createHash } from 'node:crypto';
import { defaultAccountSecurity, parseAccountSecurityPolicy } from '../shared/accountSecurity';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';

export const ACCOUNT_SECURITY_KEY = 'account_security_policy';

export function readAccountSecurityPolicy(db: NewsroomDatabase, config: Pick<AppConfig, 'tempPasswordHours'>) {
  const stored = db.getMeta(ACCOUNT_SECURITY_KEY);
  if (stored) {
    try {
      const settings = parseAccountSecurityPolicy(JSON.parse(stored));
      if (settings) return settings;
    } catch {
      // A missing or unreadable policy uses the installation defaults.
    }
  }
  return defaultAccountSecurity(config.tempPasswordHours);
}

/** A queued password write must still use the policy against which it was validated. */
export function passwordPolicySnapshot(db: NewsroomDatabase, config: Pick<AppConfig, 'tempPasswordHours'>) {
  const policy = readAccountSecurityPolicy(db, config);
  return {
    policy,
    proof: {
      tempPasswordHours: config.tempPasswordHours,
      version: createHash('sha256').update(JSON.stringify(policy)).digest('hex'),
    },
  };
}

export type PasswordPolicyProof = ReturnType<typeof passwordPolicySnapshot>['proof'];
