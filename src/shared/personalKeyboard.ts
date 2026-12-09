import { matchesShortcutKey } from './keyboard';

export const PERSONAL_KEYBOARD_ACTIONS = ['help', 'newDraft'] as const;
export type PersonalKeyboardAction = typeof PERSONAL_KEYBOARD_ACTIONS[number];
export const PERSONAL_KEYBOARD_CODES = ['Digit6', 'Digit7'] as const;
type PersonalKeyboardCode = typeof PERSONAL_KEYBOARD_CODES[number];
export type PersonalKeyboard = Partial<Record<PersonalKeyboardAction, PersonalKeyboardCode>>;
export const PERSONAL_KEYBOARD_NAMES = { help: 'فتح دليل الاختصارات', newDraft: 'فتح مسودة خبر جديدة' };

const allowed = (code: unknown): code is PersonalKeyboardCode => PERSONAL_KEYBOARD_CODES.some(item => item === code);
const defaultLabels = { help: '?', newDraft: 'Ctrl+Alt+N' };
export const personalKeyboardLabel = (action: PersonalKeyboardAction, code?: PersonalKeyboardCode) =>
  code ? 'Ctrl+Shift+' + code.slice(-1) : defaultLabels[action];

export function sanitizePersonalKeyboard(input: unknown): PersonalKeyboard {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const { help, newDraft } = input as Record<string, unknown>;
  if (help === newDraft) return {};
  return { ...(allowed(help) ? { help } : {}), ...(allowed(newDraft) ? { newDraft } : {}) };
}

type Change = { ok: true; bindings: PersonalKeyboard } | { ok: false; reason: 'reserved' | 'conflict' };
export function personalKeyboardChange(current: PersonalKeyboard, action: PersonalKeyboardAction, value: string): Change {
  if (value && !allowed(value)) return { ok: false, reason: 'reserved' };
  if (value && PERSONAL_KEYBOARD_ACTIONS.some(other => other !== action && current[other] === value)) {
    return { ok: false, reason: 'conflict' };
  }
  const bindings = { ...current };
  if (allowed(value)) bindings[action] = value;
  else delete bindings[action];
  return { ok: true, bindings };
}

type Key = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;
export function matchPersonalKeyboard(event: Key, bindings: PersonalKeyboard): PersonalKeyboardAction | null {
  const { ctrlKey, metaKey, altKey, shiftKey, code, key } = event;
  if (ctrlKey && shiftKey && !altKey && !metaKey && allowed(code)) {
    return PERSONAL_KEYBOARD_ACTIONS.find(action => bindings[action] === code) ?? null;
  }
  if (!bindings.help && key === '?' && !ctrlKey && !metaKey && !altKey) return 'help';
  if (!bindings.newDraft && (ctrlKey || metaKey) && altKey && matchesShortcutKey(event, 'n')) return 'newDraft';
  return null;
}
