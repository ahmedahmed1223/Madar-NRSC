import { useEffect, useState } from 'react';
import { Highlighter } from 'lucide-react';

/** A display preference only. Never change the shared rundown or on-air state. */
export function useRowHighlight(userId: string, scope: 'bulletins' | 'urgent') {
  const key = `madar:row-highlight:${scope}:${userId}`;
  const read = () => {
    try { return localStorage.getItem(key) !== 'off'; } catch { return true; }
  };
  const [preference, setPreference] = useState(() => ({ key, enabled: read() }));
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setPreference({ key, enabled: event.newValue !== 'off' });
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key]);
  return [preference.key === key ? preference.enabled : read(), (enabled: boolean) => {
    setPreference({ key, enabled });
    try { localStorage.setItem(key, enabled ? 'on' : 'off'); } catch { /* Keep this tab usable. */ }
  }] as const;
}

export function RowHighlightToggle({ label, enabled, onChange }: {
  label: string; enabled: boolean; onChange: (enabled: boolean) => void;
}) {
  return <button type="button" aria-pressed={enabled} onClick={() => onChange(!enabled)}
    className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 aria-pressed:border-emerald-300 aria-pressed:bg-emerald-50 aria-pressed:text-emerald-800 pointer-fine:sm:min-h-9">
    <Highlighter aria-hidden className="size-4" />{label}
  </button>;
}
