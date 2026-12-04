import { ArrowDown, ArrowUp, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, type ChangeEvent, type ComponentProps, type ReactNode } from 'react';
import { Modal } from '../common/Modal';
import type { CgField } from './cgApi';

export const cgPanel = 'min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4';
export const cgRow = 'flex min-w-0 flex-wrap items-center gap-1.5';
export const cgInput = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 sm:pointer-fine:min-h-10';
export const cgButton = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold sm:pointer-fine:min-h-9 text-slate-700 hover:bg-slate-50 disabled:opacity-50';
export const cgRemove = 'min-h-11 rounded-lg px-3 py-1.5 text-sm font-semibold sm:pointer-fine:min-h-9 text-rose-700 hover:bg-rose-50 disabled:opacity-50';
export const cgPrimary = 'min-h-11 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-bold sm:pointer-fine:min-h-9 text-white hover:bg-blue-700 disabled:opacity-50';
export const cgAir = 'min-h-11 rounded-lg bg-red-700 px-3 py-1.5 text-sm font-bold sm:pointer-fine:min-h-9 text-white hover:bg-red-800 disabled:opacity-50';

const iconTones = {
  neutral: 'border-transparent text-slate-700 enabled:hover:border-slate-200 enabled:hover:bg-slate-100',
  signal: 'border-blue-200 bg-blue-50 text-blue-900 enabled:hover:bg-blue-100',
  danger: 'border-red-200 bg-red-50 text-red-800 enabled:hover:bg-red-100',
};

export function CgIconButton({ icon: Icon, label, tooltip = label, tone = 'neutral', ...props }: {
  icon: LucideIcon; label: string; tooltip?: string; tone?: keyof typeof iconTones;
} & Pick<ComponentProps<'button'>, 'onClick' | 'disabled' | 'aria-busy' | 'aria-expanded'>) {
  return <span className="group relative inline-flex shrink-0">
    <button type="button" aria-label={label}
      className={'inline-grid size-11 place-items-center rounded-md border sm:pointer-fine:size-8 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50 ' + iconTones[tone]}
      {...props}><Icon size={17} aria-hidden="true" /></button>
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

export function CgPager({ page, count, disabled, onPage }: { page: number; count: number; disabled?: boolean; onPage: (page: number) => void }) {
  if (count < 2) return null;
  return <nav aria-label="صفحات النتائج" className={cgRow}>
    <button type="button" className={cgButton} disabled={disabled || !page} onClick={() => onPage(page - 1)}>السابق</button>
    <span className="tabular-nums" aria-live="polite">{page + 1} من {count}</span>
    <button type="button" className={cgButton} disabled={disabled || page + 1 >= count} onClick={() => onPage(page + 1)}>التالي</button>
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

export function CgEditorForm({ title, onSubmit, children }: { title: string; children: ReactNode } &
  Pick<ComponentProps<'form'>, 'onSubmit'>) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    form.current?.querySelector<HTMLElement>('textarea, input')?.focus();
    return () => {
      if (previous instanceof HTMLElement) requestAnimationFrame(() => {
        if (document.activeElement === document.body && previous.isConnected) previous.focus();
      });
    };
  }, []);
  return <form ref={form} aria-label={title} onSubmit={onSubmit}
    className="min-w-0 space-y-3 rounded-lg border border-blue-200 bg-blue-50/40 p-3">
    <h3 className="text-sm font-bold text-slate-900">{title}</h3>
    {children}
  </form>;
}

export function CgFields({ fields, values, onChange, expanded = false, bulletin = false }: {
  fields: CgField[]; values: Record<string, string>; onChange: (values: Record<string, string>) => void;
  expanded?: boolean; bulletin?: boolean;
}) {
  const formId = useId();
  return <div className={bulletin ? 'grid min-w-0 gap-3' : 'grid min-w-0 gap-3 sm:grid-cols-2'}>
    {fields.map((field, index) => {
      const value = values[field.name] ?? '';
      const length = field.maxLength;
      const multiline = bulletin ? index > 0 || (length ?? 0) > 160 : expanded && (index === 0 || (length ?? 0) > 160);
      const fieldId = formId + '-' + index;
      const hintId = fieldId + '-length';
      const props = {
        id: fieldId, dir: 'auto', required: field.required, maxLength: length, value,
        'aria-describedby': bulletin && length ? hintId : undefined,
        onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
          onChange({ ...values, [field.name]: event.target.value }),
      };
      return <div className={'grid min-w-0 gap-1' + (!bulletin && multiline ? ' sm:col-span-2' : '')} key={field.name}>
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2">
          <label htmlFor={fieldId} className="min-w-0 text-sm font-semibold text-slate-800">{field.label}</label>
          {bulletin && length && <span id={hintId} className="text-xs tabular-nums text-slate-600">
            <bdi>{value.length} / {length}</bdi><span className="sr-only"> حرف</span>
          </span>}
        </div>
        {multiline ? <textarea {...props} className={cgInput + ' min-h-24 resize-y text-base leading-relaxed'} rows={3} />
          : <input {...props} className={cgInput + (bulletin ? ' text-base font-medium' : '')} />}
      </div>;
    })}
  </div>;
}

export function CgTitle({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return <header className={cgRow + ' justify-between'}>
    <div className="min-w-0"><h2 className="text-lg font-bold text-slate-900">{title}</h2>{note && <p className="text-sm text-slate-600">{note}</p>}</div>
    {children && <div className={cgRow}>{children}</div>}
  </header>;
}
