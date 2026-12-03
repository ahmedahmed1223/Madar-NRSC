import { ArrowDown, ArrowUp, type LucideIcon } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { Modal } from '../common/Modal';
import type { CgField } from './cgApi';

export const cgPanel = 'min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5';
export const cgRow = 'flex flex-wrap items-center gap-2';
export const cgInput = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
export const cgButton = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
export const cgRemove = 'min-h-11 rounded-lg px-3 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50';
export const cgPrimary = 'min-h-11 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50';
export const cgAir = 'min-h-11 rounded-lg bg-red-700 px-3 text-sm font-bold text-white hover:bg-red-800 disabled:opacity-50';

const iconTones = {
  neutral: 'border-slate-300 bg-white text-slate-700 enabled:hover:bg-slate-100',
  signal: 'border-blue-200 bg-blue-50 text-blue-900 enabled:hover:bg-blue-100',
  danger: 'border-red-200 bg-red-50 text-red-800 enabled:hover:bg-red-100',
};

export function CgIconButton({ icon: Icon, label, tooltip = label, tone = 'neutral', ...props }: {
  icon: LucideIcon; label: string; tooltip?: string; tone?: keyof typeof iconTones;
} & Pick<ComponentProps<'button'>, 'onClick' | 'disabled' | 'aria-busy'>) {
  return <span className="group relative inline-flex shrink-0">
    <button type="button" aria-label={label}
      className={'inline-grid size-11 place-items-center rounded-lg border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50 ' + iconTones[tone]}
      {...props}><Icon size={18} aria-hidden="true" /></button>
    <span aria-hidden="true"
      className="pointer-events-none absolute bottom-full end-0 z-20 mb-1 hidden w-max max-w-48 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-900 shadow-sm group-hover:block group-focus-within:block">
      {tooltip}
    </span>
  </span>;
}

export function CgReorderButtons({ label, canUp, canDown, disabled, onMove }: {
  label: string; canUp: boolean; canDown: boolean; disabled?: boolean; onMove: (direction: 'up' | 'down') => void;
}) {
  return <>
    <CgIconButton icon={ArrowUp} label={'نقل ' + label + ' للأعلى'} tooltip="نقل للأعلى" disabled={disabled || !canUp} onClick={() => onMove('up')} />
    <CgIconButton icon={ArrowDown} label={'نقل ' + label + ' للأسفل'} tooltip="نقل للأسفل" disabled={disabled || !canDown} onClick={() => onMove('down')} />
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
