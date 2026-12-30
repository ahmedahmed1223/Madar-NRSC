import { ArrowDown, ArrowUp, Maximize2, Minimize2, type LucideIcon } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useRef, useState, type ChangeEvent, type ComponentProps, type ReactNode } from 'react';
import { Modal } from '../common/Modal';
import type { CgField } from './cgApi';

export const CgDestinationContext = createContext('');
export function CgDestination() {
  const name = useContext(CgDestinationContext);
  return name ? <span className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 px-2 text-xs font-bold text-slate-700">
    محطة البث · <bdi className="break-words">{name}</bdi>
  </span> : null;
}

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

export function CgTextField({ label, value, onChange, multiline = false, rows = 3, maxLength, required, disabled, counter = false }: {
  label: string; value: string; onChange: (value: string) => void; multiline?: boolean;
  rows?: number; maxLength?: number; required?: boolean; disabled?: boolean; counter?: boolean;
}) {
  const fieldId = useId();
  const hintId = fieldId + '-length';
  const [open, setOpen] = useState(false);
  const showCount = counter && !!maxLength;
  const Icon = open ? Minimize2 : Maximize2;
  const props = {
    id: fieldId, dir: 'auto', required, maxLength, value, disabled,
    'aria-describedby': showCount ? hintId : undefined,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const text = event.target.value;
      onChange(multiline ? text : text.replace(/[\r\n]+/g, ' '));
    },
  };

  return <div className="grid min-w-0 gap-1 sm:has-[textarea]:col-span-2">
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2">
      <label htmlFor={fieldId} className="min-w-0 text-sm font-semibold text-slate-800">{label}</label>
      <div className="flex max-w-full flex-wrap items-center gap-x-2">
        {showCount && <span id={hintId} className="text-xs tabular-nums text-slate-600">
          <bdi>{value.length} / {maxLength}</bdi><span className="sr-only"> حرف</span>
        </span>}
        <button type="button" aria-controls={fieldId} aria-expanded={open} disabled={disabled}
          aria-label={(open ? 'تصغير حقل ' : 'تكبير حقل ') + label}
          className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50 sm:pointer-fine:min-h-8"
          onClick={() => setOpen(value => !value)}>
          <Icon size={14} aria-hidden="true" />{open ? 'تصغير' : 'تكبير'}
        </button>
      </div>
    </div>
    {multiline || open
      ? <textarea {...props} className={cgInput + ' min-h-24 resize-y text-base leading-relaxed'} rows={open ? 8 : rows} />
      : <input {...props} className={cgInput + ' text-base'} />}
  </div>;
}

export function CgFields({ fields, values, onChange, expanded = false, bulletin = false }: {
  fields: CgField[]; values: Record<string, string>; onChange: (values: Record<string, string>) => void;
  expanded?: boolean; bulletin?: boolean;
}) {
  return <div className={bulletin ? 'grid min-w-0 gap-3' : 'grid min-w-0 gap-3 sm:grid-cols-2'}>
    {fields.map((field, index) => {
      const long = (field.maxLength ?? 0) > 160;
      return <CgTextField key={field.name} label={field.label} value={values[field.name] ?? ''}
        required={field.required} maxLength={field.maxLength} counter={bulletin}
        multiline={bulletin ? index > 0 || long : expanded && (index === 0 || long)}
        onChange={value => onChange({ ...values, [field.name]: value })} />;
    })}
  </div>;
}

export function CgTitle({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return <header className={cgRow + ' justify-between'}>
    <div className="min-w-0"><h2 className="text-lg font-bold text-slate-900">{title}</h2>{note && <p className="text-sm text-slate-600">{note}</p>}</div>
    {children && <div className={cgRow}>{children}</div>}
  </header>;
}
