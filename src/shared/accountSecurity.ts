import { DEFAULT_PASSWORD_RULES, PASSWORD_COMPLEXITIES, type PasswordRules } from './passwords';

export interface AccountSecurityPolicy extends PasswordRules {
  maxAttempts: number;
  lockMinutes: number;
  temporaryHours: number;
}

export interface AccountSecurityStatus {
  lockedUntil: string | null;
  failedAttempts: number;
  mustChangePassword: boolean;
  temporaryExpiresAt: string | null;
  hasPassword: boolean;
  canUnlock: boolean;
  canIssueTemporaryPassword: boolean;
}

export const securityPolicyFields = [
  { key: 'maxAttempts', label: 'عدد محاولات الدخول قبل القفل', min: 3, max: 20 },
  { key: 'lockMinutes', label: 'مدة قفل الحساب بالدقائق', min: 1, max: 1440 },
  { key: 'minLength', label: 'الحد الأدنى لطول كلمة المرور', min: 10, max: 128 },
  { key: 'temporaryHours', label: 'صلاحية كلمة المرور المؤقتة بالساعات', min: 1, max: 720 },
] as const;

export const defaultAccountSecurity = (temporaryHours = 72): AccountSecurityPolicy =>
  ({ ...DEFAULT_PASSWORD_RULES, maxAttempts: 5, lockMinutes: 15, temporaryHours });

export function parseAccountSecurityPolicy(value: unknown): AccountSecurityPolicy | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Partial<AccountSecurityPolicy>;
  for (const { key, min, max } of securityPolicyFields) {
    const number = input[key];
    if (typeof number !== 'number' || !Number.isInteger(number) || number < min || number > max) return null;
  }
  if (!input.complexity || !PASSWORD_COMPLEXITIES.includes(input.complexity)) return null;
  const { maxAttempts, lockMinutes, minLength, temporaryHours, complexity } = input as AccountSecurityPolicy;
  return { maxAttempts, lockMinutes, minLength, temporaryHours, complexity };
}
