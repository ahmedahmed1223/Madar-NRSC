import { FileDiff, Undo2 } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';

export interface SettingChange {
  key: string;
  label: string;
  before: string;
  after: string;
  revert: () => void;
}

// Callers supply only human-readable, explicitly permitted fields, never a raw settings diff.
export function SettingsChangeReview({ changes, saving, children }: {
  changes: SettingChange[]; saving: boolean; children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const open = expanded && changes.length > 0;
  return <div className="@container/changes min-w-0">
    <div className={'grid min-w-0 items-start gap-4 ' +
      (open ? '@3xl/changes:grid-cols-[minmax(0,1fr)_minmax(17rem,0.45fr)]' : '')}>
    <div className="@container/review min-w-0 space-y-3">
      {changes.length > 0 && <button type="button" disabled={saving} aria-expanded={open} aria-controls={id}
        onClick={() => {
          setExpanded(!open);
          if (!open) requestAnimationFrame(() => heading.current?.focus());
        }}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-blue-600 bg-blue-50 px-3 text-sm font-semibold text-blue-800 hover:bg-blue-100">
        <FileDiff size={17} aria-hidden="true" />{open ? 'إخفاء المراجعة' : 'مراجعة التغييرات'}
        <span className="tabular-nums">({changes.length})</span>
      </button>}
      {children}
    </div>
    <aside id={id} aria-label="مراجعة التغييرات" hidden={!open}
      className="min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-3 @3xl/changes:sticky @3xl/changes:top-[calc(var(--workspace-toolbar-height)+1rem)]">
      <h3 ref={heading} tabIndex={-1} className="scroll-mt-28 font-bold text-slate-900">مراجعة التغييرات</h3>
      <ul className="mt-2 divide-y divide-slate-200 @3xl/changes:max-h-[56dvh] @3xl/changes:overflow-y-auto">
        {changes.map(item => <li key={item.key} className="py-2 text-sm [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <strong className="text-slate-900">{item.label}</strong>
            <button type="button" disabled={saving} aria-label={'تراجع عن تغيير ' + item.label} onClick={() => {
              item.revert();
              if (changes.length === 1) setExpanded(false);
              else requestAnimationFrame(() => heading.current?.focus());
            }} className="inline-flex min-h-11 items-center gap-1 px-1 text-xs font-semibold text-blue-800 hover:underline">
              <Undo2 size={14} aria-hidden="true" className="rtl:-scale-x-100" />تراجع
            </button>
          </div>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 leading-6">
            <dt className="text-slate-600">الحالي</dt><dd className="text-slate-700"><bdi>{item.before || 'دون قيمة'}</bdi></dd>
            <dt className="text-slate-600">الجديد</dt><dd className="font-semibold text-blue-800"><bdi>{item.after || 'دون قيمة'}</bdi></dd>
          </dl>
        </li>)}
      </ul>
    </aside>
    </div>
  </div>;
}
