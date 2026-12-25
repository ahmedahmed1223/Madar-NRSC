import { useEffect, useState } from 'react';
import { broadcastAppearanceActive, currentTheme, setTheme, setThemePreference, subscribeTheme, ThemeMode, ThemePreference, themePreference } from '../services/theme';

export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>(currentTheme);
  const [preference, setPref] = useState<ThemePreference>(themePreference);
  const [broadcast, setBroadcast] = useState(broadcastAppearanceActive);
  useEffect(() => {
    const sync = (mode: ThemeMode) => {
      setMode(mode);
      setPref(themePreference());
      setBroadcast(broadcastAppearanceActive());
    };
    const unsubscribe = subscribeTheme(sync);
    // A direct broadcast deep link may apply its layout effect before mount listeners.
    sync(currentTheme());
    return unsubscribe;
  }, []);
  return {
    mode,
    preference,
    broadcast,
    setTheme,
    setPreference: setThemePreference,
    toggle: () => setTheme(mode === 'dark' ? 'light' : 'dark'),
  };
}
