/**
 * Password rules shared by the server (which enforces them) and every form that sets a password
 * (user form, quick setup, temporary passwords), so a form never accepts what the server refuses.
 */

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 200;
export const PASSWORD_COMPLEXITIES = ['length', 'letters-and-digits', 'letters-digits-symbol'] as const;
export type PasswordRules = { minLength: number; complexity: typeof PASSWORD_COMPLEXITIES[number] };
export const DEFAULT_PASSWORD_RULES: PasswordRules = { minLength: MIN_PASSWORD_LENGTH, complexity: 'letters-and-digits' };

export function passwordChecks(password: string, rules: PasswordRules = DEFAULT_PASSWORD_RULES) {
  const checks = [{ label: rules.minLength + ' أحرف على الأقل', ok: password.length >= rules.minLength }];
  if (rules.complexity !== 'length') {
    checks.push({ label: 'تحتوي على حروف', ok: /\p{L}/u.test(password) });
    checks.push({ label: 'تحتوي على أرقام', ok: /\p{Nd}/u.test(password) });
  }
  if (rules.complexity === 'letters-digits-symbol') checks.push({ label: 'تحتوي على رمز خاص', ok: /[\p{P}\p{S}]/u.test(password) });
  return checks;
}

export function validatePasswordStrength(password: unknown, rules: PasswordRules = DEFAULT_PASSWORD_RULES): string | null {
  if (typeof password !== 'string' || password.length < rules.minLength) return 'كلمة المرور يجب ألا تقل عن ' + rules.minLength + ' أحرف';
  if (!password.trim()) return 'أدخل كلمة مرور تحتوي على محارف غير المسافات';
  if (password.length > MAX_PASSWORD_LENGTH) return 'كلمة المرور طويلة جداً';
  const unmet = passwordChecks(password, rules).slice(1).filter(check => !check.ok);
  if (unmet.length && rules.complexity === 'letters-and-digits') return 'كلمة المرور يجب أن تحتوي على حروف وأرقام';
  return unmet.length ? 'متطلبات كلمة المرور: ' + unmet.map(check => check.label).join('، ') : null;
}

/** Letters and digits that cannot be mistaken for one another when read aloud or copied by hand (no I l 1 O 0 o). */
export const UNAMBIGUOUS_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
export const UNAMBIGUOUS_DIGITS = '23456789';

/**
 * A temporary password: 12 characters from the unambiguous set, always with letters and digits.
 * `random(n)` returns n random 32-bit integers (crypto.getRandomValues in the browser, crypto.randomInt on the server).
 */
export function temporaryPassword(random: (n: number) => ArrayLike<number>, rules: PasswordRules = DEFAULT_PASSWORD_RULES): string {
  const pick = (set: string, n: number) => Array.from(random(n), (v) => set[v % set.length]).join('');
  const symbol = rules.complexity === 'letters-digits-symbol' ? pick('!@#%+=?', 1) : '';
  const extras = Math.max(0, rules.minLength - 12 - symbol.length);
  return pick(UNAMBIGUOUS_LETTERS, 4) + pick(UNAMBIGUOUS_DIGITS, 2) + symbol +
    pick(UNAMBIGUOUS_LETTERS, 4) + pick(UNAMBIGUOUS_DIGITS, 2) + pick(UNAMBIGUOUS_LETTERS + UNAMBIGUOUS_DIGITS, extras);
}

/** Browser/Node Web Crypto source for temporaryPassword. */
export const webRandom = (n: number) => globalThis.crypto.getRandomValues(new Uint32Array(n));
