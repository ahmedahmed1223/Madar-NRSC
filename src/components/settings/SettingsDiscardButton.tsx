import { Undo2 } from 'lucide-react';

export function SettingsDiscardButton({ disabled, onDiscard, label = 'إلغاء التغييرات' }: {
  disabled: boolean;
  onDiscard: () => void;
  label?: string;
}) {
  return <button type="button" disabled={disabled} onClick={onDiscard}
    className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50">
    <Undo2 className="size-4 rtl:-scale-x-100" aria-hidden="true" /> {label}
  </button>;
}
