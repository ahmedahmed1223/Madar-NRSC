import { createContext, useContext, useLayoutEffect, useRef } from 'react';

export interface SettingsFormState {
  dirty: boolean;
  saving: boolean;
  discard: () => void;
}

export const SettingsFormGuardContext = createContext<Map<symbol, SettingsFormState> | null>(null);

/** Registers a staged form with the navigation inside System Settings. */
export function useSettingsFormGuard(dirty: boolean, saving: boolean, onDiscard?: () => void) {
  const forms = useContext(SettingsFormGuardContext);
  const id = useRef(Symbol());
  const discard = useRef(onDiscard);
  discard.current = onDiscard;

  useLayoutEffect(() => {
    if (!forms || (!dirty && !saving)) return;
    const key = id.current;
    forms.set(key, { dirty, saving, discard: () => discard.current?.() });
    return () => { forms.delete(key); };
  }, [forms, dirty, saving]);
}
