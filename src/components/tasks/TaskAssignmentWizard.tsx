import { useState, type ReactNode, type Ref } from 'react';
import { matchesQuery } from '../../shared/search';
import { assignmentReferenceTypes, type AssignmentReference, type AssignmentReferenceKind } from '../../services/taskAssignmentReferences';
export type AssignmentStep = 0 | 1 | 2;

const steps = ['تفاصيل التكليف', 'الإسناد والموعد', 'مراجعة التكليف'];
const control = 'mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-blue-700';

export function AssignmentStepHeading({ step, headingRef }: { step: AssignmentStep; headingRef: Ref<HTMLHeadingElement> }) {
  return <div className="space-y-4">
    <ol aria-label="خطوات معالج التكليف" className="grid grid-cols-3 gap-1.5 sm:gap-2">
      {steps.map((label, index) => <li key={label} aria-current={step === index ? 'step' : undefined}
        className={`flex min-w-0 flex-col items-center justify-center gap-1 rounded-xl border px-1.5 py-2 text-center text-xs font-semibold sm:flex-row sm:gap-2 sm:text-sm ${
          step === index ? 'border-blue-300 bg-blue-50 text-blue-900' : 'border-slate-200 text-slate-600'
        }`}>
        <span className="shrink-0 tabular-nums">{(index + 1).toLocaleString('ar')}</span>
        <span>{label}</span>
      </li>)}
    </ol>
    <h2 ref={headingRef} tabIndex={-1} className="text-lg font-bold text-slate-900">{steps[step]}</h2>
  </div>;
}

export function AssignmentReferencePicker({ value, onChange }: {
  value: AssignmentReference | null;
  onChange: (value: AssignmentReference | null) => void;
}) {
  const [unselectedKind, setKind] = useState<AssignmentReferenceKind | ''>('');
  const kind = value?.kind ?? unselectedKind;
  const [query, setQuery] = useState('');
  const available = assignmentReferenceTypes.find(type => type.id === kind)?.read() ?? [];
  const matched = available.filter(item => matchesQuery(query, item.title));
  const options = matched.slice(0, 30);
  const selected = kind === value?.kind ? available.find(item => item.id === value.id) : undefined;
  if (selected && !options.some(item => item.id === selected.id)) options.unshift(selected);

  return <div className="space-y-3">
    <label className="block text-sm font-semibold text-slate-700">ربط التكليف بمحتوى
      <select className={control} value={kind} onChange={event => {
        const next = assignmentReferenceTypes.find(type => type.id === event.target.value);
        setKind(next?.id ?? '');
        setQuery('');
        onChange(null);
      }}>
        <option value="">تكليف مستقل</option>
        {assignmentReferenceTypes.map(type => <option key={type.id} value={type.id}>{type.label}</option>)}
      </select>
    </label>
    {kind && <>
      {available.length > 30 && <label className="block text-sm font-semibold text-slate-700">البحث عن محتوى
        <input type="search" className={control} value={query} onChange={event => setQuery(event.target.value)} />
      </label>}
      <label className="block text-sm font-semibold text-slate-700">المحتوى المرتبط
        <select required className={control} value={selected?.id ?? ''} onChange={event => {
          const next = available.find(item => item.id === event.target.value);
          onChange(next ? { kind, id: next.id, title: next.title } : null);
        }}>
          <option value="">اختر المحتوى</option>
          {options.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </label>
      {!matched.length && <p role="status" className="text-sm text-slate-600">لا يوجد محتوى مطابق متاح للربط.</p>}
    </>}
  </div>;
}

export function AssignmentReview({ title, details, rows }: {
  title: string;
  details: string;
  rows: { label: string; value: ReactNode }[];
}) {
  return <section aria-label="ملخص التكليف" className="space-y-4 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
    <div className="space-y-1 [overflow-wrap:anywhere]">
      <p className="text-base font-bold text-slate-900">{title}</p>
      {details.trim() && <p className="whitespace-pre-wrap text-sm text-slate-700">{details}</p>}
    </div>
    <dl className="grid gap-x-5 gap-y-3 border-t border-slate-200 pt-3 sm:grid-cols-2">
      {rows.map(({ label, value }) => <div key={label} className="min-w-0 [overflow-wrap:anywhere]">
        <dt className="text-xs font-semibold text-slate-600">{label}</dt>
        <dd className="text-sm text-slate-900">{value}</dd>
      </div>)}
    </dl>
  </section>;
}
