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
