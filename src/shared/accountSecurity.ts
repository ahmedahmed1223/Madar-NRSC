import {
  DEFAULT_PASSWORD_RULES, MAX_PASSWORD_WORDS, MIN_PASSWORD_WORDS, PASSWORD_CHARACTER_RULES, PASSWORD_COMPLEXITIES,
  type PasswordRules,
} from './passwords';

export interface AccountSecurityPolicy extends PasswordRules {
  maxAttempts: number;
  lockMinutes: number;
  temporaryHours: number;
  /** Older clients may omit the switch; omission must not turn off enforcement. */
  requirePrivilegedTotp?: boolean;
}

export interface PrivilegedTotpReadiness {
  covered: number;
  missing: number;
  recoveryAdmins: number;
  canEnable: boolean;
}

export interface AccountPolicySnapshot {
  policy: AccountSecurityPolicy;
  attemptLimit: number;
  version: string;
  totp: PrivilegedTotpReadiness;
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

export function passwordRulesFromPolicy({ minLength, complexity, minWords, requiredClasses }: AccountSecurityPolicy): PasswordRules {
  return { minLength, complexity, ...(minWords && { minWords }), ...(complexity === 'custom' && { requiredClasses }) };
}

export function parseAccountSecurityPolicy(value: unknown): AccountSecurityPolicy | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Partial<AccountSecurityPolicy>;
  for (const { key, min, max } of securityPolicyFields) {
    const number = input[key];
    if (typeof number !== 'number' || !Number.isInteger(number) || number < min || number > max) return null;
  }
  if (!input.complexity || !PASSWORD_COMPLEXITIES.includes(input.complexity)) return null;
  const { minWords, requiredClasses } = input;
  if (minWords !== undefined && (typeof minWords !== 'number' || !Number.isInteger(minWords) ||
    minWords < MIN_PASSWORD_WORDS || minWords > MAX_PASSWORD_WORDS)) return null;
  if (input.complexity === 'custom' && (!Array.isArray(requiredClasses) || !requiredClasses.length ||
    requiredClasses.length > PASSWORD_CHARACTER_RULES.length || new Set(requiredClasses).size !== requiredClasses.length ||
    requiredClasses.some(id => !PASSWORD_CHARACTER_RULES.some(rule => rule.id === id)))) return null;
  const { maxAttempts, lockMinutes, temporaryHours } = input as AccountSecurityPolicy;
  if (input.requirePrivilegedTotp !== undefined && typeof input.requirePrivilegedTotp !== 'boolean') return null;
  return { maxAttempts, lockMinutes, temporaryHours, ...passwordRulesFromPolicy(input as AccountSecurityPolicy),
    ...(input.requirePrivilegedTotp !== undefined && { requirePrivilegedTotp: input.requirePrivilegedTotp }) };
}
