import { expect, it } from 'vitest';
import { matchPersonalKeyboard, personalKeyboardChange, sanitizePersonalKeyboard } from '../../src/shared/personalKeyboard';

const key = (code: string, flags: Partial<KeyboardEvent> = {}) => ({
  code, key: code === 'Slash' ? '?' : code, ctrlKey: false, shiftKey: false, metaKey: false, altKey: false, ...flags,
});
it('accepts only distinct allowlisted physical chords and resets an action to its fixed default', () => {
  expect(sanitizePersonalKeyboard({ help: 'Digit6', newDraft: 'Digit6', liveLock: 'Digit7' })).toEqual({});
  expect(sanitizePersonalKeyboard({ help: 'KeyK', newDraft: 'Digit7' })).toEqual({ newDraft: 'Digit7' });
  expect(personalKeyboardChange({ help: 'Digit6' }, 'newDraft', 'Digit6')).toEqual({ ok: false, reason: 'conflict' });
  expect(personalKeyboardChange({}, 'help', 'KeyK')).toEqual({ ok: false, reason: 'reserved' });
  expect(personalKeyboardChange({ help: 'Digit6', newDraft: 'Digit7' }, 'help', '')).toEqual({ ok: true, bindings: { newDraft: 'Digit7' } });
});
it('replaces only that default and does not match extra modifiers, Meta, or numpad', () => {
  const chord = { ctrlKey: true, shiftKey: true };
  const prefs = { help: 'Digit6', newDraft: 'Digit7' } as const;
  expect(matchPersonalKeyboard(key('Digit6', { ...chord, key: '^' }), prefs)).toBe('help');
  expect(matchPersonalKeyboard(key('Digit7', chord), prefs)).toBe('newDraft');
  expect(matchPersonalKeyboard(key('Digit6', { ...chord, altKey: true }), prefs)).toBeNull();
  expect(matchPersonalKeyboard(key('Digit6', { metaKey: true, shiftKey: true }), prefs)).toBeNull();
  expect(matchPersonalKeyboard(key('Numpad6', chord), prefs)).toBeNull();
  expect(matchPersonalKeyboard(key('Slash'), prefs)).toBeNull();
  expect(matchPersonalKeyboard(key('Slash'), {})).toBe('help');
  expect(matchPersonalKeyboard(key('KeyN', { ctrlKey: true, altKey: true }), {})).toBe('newDraft');
});
