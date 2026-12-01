import { ArrowDown, ArrowUp } from 'lucide-react';
import type { ReactNode } from 'react';
import { Modal } from '../common/Modal';
import type { CgField } from './cgApi';

export const cgPanel = 'min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5';
export const cgRow = 'flex flex-wrap items-center gap-2';
export const cgInput = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
export const cgButton = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
export const cgRemove = 'min-h-11 rounded-lg px-3 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50';
export const cgPrimary = 'min-h-11 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50';
export const cgAir = 'min-h-11 rounded-lg bg-red-700 px-3 text-sm font-bold text-white hover:bg-red-800 disabled:opacity-50';

export function CgReorderButtons({ label, canUp, canDown, disabled, onMove }: {
  label: string; canUp: boolean; canDown: boolean; disabled?: boolean; onMove: (direction: 'up' | 'down') => void;
}) {
  return <>
    <button type="button" className={cgButton + ' inline-flex items-center gap-1.5'} disabled={disabled || !canUp}
      aria-label={'نقل ' + label + ' للأعلى'} onClick={() => onMove('up')}>
      <ArrowUp size={16} aria-hidden="true" />للأعلى
    </button>
    <button type="button" className={cgButton + ' inline-flex items-center gap-1.5'} disabled={disabled || !canDown}
      aria-label={'نقل ' + label + ' للأسفل'} onClick={() => onMove('down')}>
      <ArrowDown size={16} aria-hidden="true" />للأسفل
    </button>
  </>;
}

export function CgError({ error }: { error?: string }) {
  return error ? <p role="alert" className="break-words rounded-lg bg-rose-50 p-3 text-sm text-rose-900">{error}</p> : null;
}

export function CgPager({ page, count, onPage }: { page: number; count: number; onPage: (page: number) => void }) {
  if (count < 2) return null;
  return <nav aria-label="صفحات النتائج" className={cgRow}>
    <button type="button" className={cgButton} disabled={!page} onClick={() => onPage(page - 1)}>السابق</button>
    <span className="tabular-nums" aria-live="polite">{page + 1} من {count}</span>
    <button type="button" className={cgButton} disabled={page + 1 >= count} onClick={() => onPage(page + 1)}>التالي</button>
  </nav>;
}

export function CgReview({ title, open, onClose, onConfirm, busy, confirm, error, children, disabled, danger = true }: {
  title: string; open: boolean; onClose: () => void; onConfirm: () => void; busy: boolean; confirm: string; error?: string; children: ReactNode; danger?: boolean; disabled?: boolean;
}) {
  return <Modal isOpen={open} onClose={() => { if (!busy) onClose(); }} title={title} maxWidth="lg">
    <div className="space-y-3 text-sm">
      {children}
      <CgError error={error} />
      <div className={cgRow}>
        <button type="button" className={cgButton} disabled={busy} onClick={onClose}>رجوع</button>
        <button type="button" className={danger ? cgAir : cgPrimary} disabled={busy || disabled} onClick={onConfirm}>{confirm}</button>
      </div>
    </div>
  </Modal>;
}

export function CgFields({ fields, values, onChange }: {
  fields: CgField[]; values: Record<string, string>; onChange: (values: Record<string, string>) => void;
}) {
  return <div className="grid gap-3 sm:grid-cols-2">
    {fields.map(field => <label className="grid gap-1 text-sm font-semibold" key={field.name}>{field.label}
      <input className={cgInput} dir="auto" required={field.required} maxLength={field.maxLength}
        value={values[field.name] ?? ''} onChange={event => onChange({ ...values, [field.name]: event.target.value })} />
    </label>)}
  </div>;
}

export function CgTitle({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return <header className={cgRow + ' justify-between'}>
    <div className="min-w-0"><h2 className="text-lg font-bold text-slate-900">{title}</h2>{note && <p className="text-sm text-slate-600">{note}</p>}</div>
    <div className={cgRow}>{children}</div>
  </header>;
}
