/**
 * Password rules shared by the server (which enforces them) and every form that sets a password
 * (user form, quick setup, temporary passwords), so a form never accepts what the server refuses.
 */

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 200;
export const MIN_PASSWORD_WORDS = 2;
export const MAX_PASSWORD_WORDS = 20;
export const PASSWORD_COMPLEXITIES = ['length', 'letters-and-digits', 'letters-digits-symbol', 'custom'] as const;
export const PASSWORD_CHARACTER_RULES = [
  { id: 'letter', name: 'حرف بأي لغة', label: 'تحتوي على حروف', pattern: /\p{L}/u },
  { id: 'uppercase', name: 'حرف كبير', label: 'تحتوي على حرف كبير', pattern: /\p{Lu}/u },
  { id: 'lowercase', name: 'حرف صغير', label: 'تحتوي على حرف صغير', pattern: /\p{Ll}/u },
  { id: 'digit', name: 'رقم', label: 'تحتوي على أرقام', pattern: /\p{Nd}/u },
  { id: 'symbol', name: 'رمز خاص', label: 'تحتوي على رمز خاص', pattern: /[\p{P}\p{S}]/u },
] as const;
export type PasswordCharacterClass = typeof PASSWORD_CHARACTER_RULES[number]['id'];
export type PasswordRules = {
  minLength: number;
  complexity: typeof PASSWORD_COMPLEXITIES[number];
  minWords?: number;
  requiredClasses?: readonly PasswordCharacterClass[];
};
export const DEFAULT_PASSWORD_RULES: PasswordRules = { minLength: MIN_PASSWORD_LENGTH, complexity: 'letters-and-digits' };

export function passwordCharacterClasses(rules: PasswordRules): readonly PasswordCharacterClass[] {
  switch (rules.complexity) {
    case 'length': return [];
    case 'letters-and-digits': return ['letter', 'digit'];
    case 'letters-digits-symbol': return ['letter', 'digit', 'symbol'];
    case 'custom': return rules.requiredClasses ?? [];
  }
}

export function passwordChecks(password: string, rules: PasswordRules = DEFAULT_PASSWORD_RULES) {
  const checks = [{ label: rules.minLength + ' أحرف على الأقل', ok: password.length >= rules.minLength }];
  if (rules.minWords) {
    const words = password.trim().split(/\s+/u).filter(Boolean);
    checks.push({ label: 'تحتوي على ' + rules.minWords + ' كلمات على الأقل تفصل بينها مسافات', ok: words.length >= rules.minWords });
  }
  const required = passwordCharacterClasses(rules);
  for (const rule of PASSWORD_CHARACTER_RULES) {
    if (required.includes(rule.id)) checks.push({ label: rule.label, ok: rule.pattern.test(password) });
  }
  return checks;
}

export function validatePasswordStrength(password: unknown, rules: PasswordRules = DEFAULT_PASSWORD_RULES): string | null {
  if (typeof password !== 'string' || password.length < rules.minLength) return 'كلمة المرور يجب ألا تقل عن ' + rules.minLength + ' أحرف';
  if (!password.trim()) return 'أدخل كلمة مرور تحتوي على محارف غير المسافات';
  if (password.length > MAX_PASSWORD_LENGTH) return 'كلمة المرور طويلة جداً';
  const unmet = passwordChecks(password, rules).slice(1).filter(check => !check.ok);
  if (unmet.length && rules.complexity === 'letters-and-digits' && !rules.minWords) return 'كلمة المرور يجب أن تحتوي على حروف وأرقام';
  return unmet.length ? 'متطلبات كلمة المرور: ' + unmet.map(check => check.label).join('، ') : null;
}

/** Letters and digits that cannot be mistaken for one another when read aloud or copied by hand (no I l 1 O 0 o). */
export const UNAMBIGUOUS_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
export const UNAMBIGUOUS_DIGITS = '23456789';

/**
 * Generate a temporary password with unambiguous characters that meets the saved policy.
 * `random(n)` returns n random 32-bit integers (crypto.getRandomValues in the browser, crypto.randomInt on the server).
 */
export function temporaryPassword(random: (n: number) => ArrayLike<number>, rules: PasswordRules = DEFAULT_PASSWORD_RULES): string {
  const symbolSet = '!@#%+=?';
  const required = passwordCharacterClasses(rules);
  const sets = [UNAMBIGUOUS_LETTERS.replace(/[a-z]/g, ''), UNAMBIGUOUS_LETTERS.replace(/[A-Z]/g, ''), UNAMBIGUOUS_DIGITS];
  if (required.includes('symbol')) sets.push(symbolSet);
  const words = rules.minWords ?? 1;
  const separators = words - 1;
  const size = Math.max(12, rules.minLength - separators, words * 3);
  const alphabet = sets.join('');
  const entropy = random(size * 2 - 1);
  const characters = Array.from({ length: size }, (_, i) => {
    const set = sets[i] ?? alphabet;
    return set[entropy[i] % set.length];
  });
  for (let i = size - 1; i > 0; i--) {
    const chosen = entropy[size + i - 1] % (i + 1);
    [characters[i], characters[chosen]] = [characters[chosen], characters[i]];
  }
  return Array.from({ length: words }, (_, i) => characters.slice(Math.floor(i * size / words), Math.floor((i + 1) * size / words)).join('')).join(' ');
}

/** Browser/Node Web Crypto source for temporaryPassword. */
export const webRandom = (n: number) => globalThis.crypto.getRandomValues(new Uint32Array(n));
