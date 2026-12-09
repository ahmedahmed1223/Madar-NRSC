import { useEffect, useState } from 'react';
import { personalKeyboardChange, sanitizePersonalKeyboard, type PersonalKeyboard, type PersonalKeyboardAction } from '../shared/personalKeyboard';

const empty: PersonalKeyboard = {};
const storageKey = (userId: string, databaseId: string | null) =>
  userId && databaseId ? 'nrcs-personal-keyboard-v1:' + JSON.stringify([databaseId, userId]) : null;

function read(key: string): PersonalKeyboard {
  try { return sanitizePersonalKeyboard(JSON.parse(localStorage.getItem(key) || 'null')); }
  catch { return empty; }
}

export type KeyboardPreferenceResult = 'saved' | 'conflict' | 'reserved' | 'unavailable';

export function usePersonalKeyboard(userId: string, databaseId: string | null) {
  const key = storageKey(userId, databaseId);
  const [state, setState] = useState(() => ({ key, bindings: key ? read(key) : empty }));
  const bindings = state.key === key ? state.bindings : empty;
  useEffect(() => {
    const refresh = () => setState({ key, bindings: key ? read(key) : empty });
    refresh();
    const onStorage = (event: StorageEvent) => {
      if ((event.key === key || event.key === null) && event.storageArea === localStorage) refresh();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [key]);

  function update(action?: PersonalKeyboardAction, value = ''): KeyboardPreferenceResult {
    if (!key) return 'unavailable';
    try {
      const change = action ? personalKeyboardChange(read(key), action, value) : { ok: true as const, bindings: empty };
      if (change.ok === false) return change.reason;
      localStorage.setItem(key, JSON.stringify(change.bindings));
      setState({ key, bindings: change.bindings });
      return 'saved';
    } catch { return 'unavailable'; }
  }

  return { bindings, update };
}
