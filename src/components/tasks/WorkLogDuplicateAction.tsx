import { Trash2 } from 'lucide-react';

/** Only opens the review dialog; actual deletion requires choosing the original and a reason. */
export function WorkLogDuplicateAction({ action, disabled, onRequest }: { action: 'return' | 'delete'; disabled: boolean; onRequest: () => void }) {
  if (action === 'return') return <button type="button" disabled={disabled}
    className="min-h-11 rounded-lg px-1 text-xs font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
    onClick={onRequest}>إرجاع قبل الحذف</button>;
  return <button type="button" disabled={disabled} aria-label="حذف التكرار" title="حذف التكرار"
    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-rose-700 hover:bg-rose-50 focus-visible:ring-2 focus-visible:ring-rose-600 disabled:opacity-50"
    onClick={onRequest}><Trash2 size={17} aria-hidden="true" /></button>;
}
