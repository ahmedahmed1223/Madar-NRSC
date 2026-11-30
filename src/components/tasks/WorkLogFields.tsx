import { useEffect, useId, useState } from 'react';
import { Maximize2, Plus, X } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { normalizeWorkLogTags, WORK_LOG_LONG_TEXT_MAX, WORK_LOG_TAG_MAX, WORK_LOG_TAGS_MAX, type WorkLogFieldValue, type WorkLogSource } from '../../shared/workLogBatch';
import type { WorkLogField, WorkLogReferenceKind } from '../../shared/workLogTemplates';
import { Modal } from '../common/Modal';

const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600';
const secondary = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';
const sourceTitles = {
  task: 'مهمة', news: 'خبر', episode: 'حلقة', bulletin: 'نشرة', media: 'مادة وسائط',
  productionCard: 'بطاقة إنتاج', departmentRequest: 'طلب قسم',
} as const;
type SourceRow = { id: string; title: string };
type FieldProps = { field: WorkLogField; value?: WorkLogFieldValue; employeeId?: string; onChange: (value: WorkLogFieldValue) => void };

export function WorkLogEntryField({ field, value, employeeId, onChange }: FieldProps) {
  const label = field.label + (field.required ? ' *' : '');
  if (field.kind === 'longText') return <LongTextField label={label} required={field.required} value={String(value ?? '')} onChange={onChange} />;
  if (field.kind === 'tags') return <TagsField label={label} required={field.required} value={Array.isArray(value) ? value : []} onChange={onChange} />;
  if (field.kind === 'reference' && field.referenceKind) return <RecordPicker key={field.referenceKind} kind={field.referenceKind}
    label={label} required={field.required} employeeId={employeeId} value={String(value ?? '')} onChange={onChange} />;
  if (field.kind === 'multiChoice') {
    const selected = Array.isArray(value) ? value : [];
    return <fieldset><legend>{label}</legend>{field.options?.map(option =>
      <label key={option} className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={selected.includes(option)}
        onChange={event => onChange(event.target.checked ? [...selected, option] : selected.filter(item => item !== option))} />{option}</label>)}</fieldset>;
  }
  return <label className="grid gap-1">{label}
    {field.kind === 'checkbox' ? <input className="size-5" type="checkbox" checked={value === true}
      onChange={event => onChange(event.target.checked)} /> : field.kind === 'choice' ?
      <select className={input} required={field.required} value={String(value ?? '')} onChange={event => onChange(event.target.value)}>
        <option value="">اختر</option>{field.options?.map(option => <option key={option}>{option}</option>)}
      </select> :
      <input className={input} required={field.required} type={field.kind === 'number' ? 'number' : field.kind === 'date' ? 'date' : 'text'}
        value={String(value ?? '')} onChange={event => onChange(field.kind === 'number' && event.target.value !== ''
          ? event.target.valueAsNumber : event.target.value)} />}
  </label>;
}

function LongTextField({ label, required, value, onChange }: {
  label: string; required?: boolean; value: string; onChange: (value: string) => void;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const counter = <p id={id + '-length'} className="text-xs text-slate-600">
    <bdi className="tabular-nums">{value.length.toLocaleString('ar')} / {WORK_LOG_LONG_TEXT_MAX.toLocaleString('ar')}</bdi> حرف
  </p>;
  return <div className="grid min-w-0 gap-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label className="font-semibold" htmlFor={id}>{label}</label>
      <button className={secondary} type="button" aria-haspopup="dialog" onClick={() => setExpanded(true)}>
        <Maximize2 size={16} aria-hidden="true" />توسيع محرر النص
      </button>
    </div>
    <textarea id={id} aria-describedby={expanded ? undefined : id + '-length'} className={input + ' resize-y py-2 leading-relaxed'}
      rows={4} dir="auto" required={required} maxLength={WORK_LOG_LONG_TEXT_MAX} value={value}
      onChange={event => onChange(event.target.value)} />
    {!expanded && counter}
    <Modal isOpen={expanded} onClose={() => setExpanded(false)} title="تحرير النص الموسّع" subtitle={label} maxWidth="4xl">
      <div className="grid gap-3">
        <textarea aria-label={label} aria-describedby={id + '-length'} className={input + ' min-h-[32dvh] resize-y py-3 leading-relaxed'}
          rows={8} dir="auto" maxLength={WORK_LOG_LONG_TEXT_MAX} value={value} onChange={event => onChange(event.target.value)} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          {counter}
          <button type="button" className={secondary} onClick={() => setExpanded(false)}>العودة إلى النموذج</button>
        </div>
      </div>
    </Modal>
  </div>;
}

function TagsField({ label, required, value, onChange }: {
  label: string; required?: boolean; value: string[]; onChange: (value: string[]) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState('');
  const atLimit = value.length >= WORK_LOG_TAGS_MAX;
  const add = () => {
    const tag = draft.trim();
    if (!tag || atLimit) return;
    const updated = normalizeWorkLogTags([...value, tag]);
    if (updated.length === value.length) {
      setNotice('هذا الوسم مضاف بالفعل.');
      return;
    }
    onChange(updated);
    setDraft('');
    setNotice('');
  };
  return <div className="grid min-w-0 gap-2">
    <label className="font-semibold" htmlFor={id}>{label}</label>
    {value.length > 0 && <ul aria-label={'الوسوم المضافة — ' + label} className="flex flex-wrap gap-2">
      {value.map(tag => <li key={tag} className="flex min-w-0 max-w-full items-center rounded-lg bg-blue-50 ps-2 text-sm text-blue-800">
        <bdi className="min-w-0 [overflow-wrap:anywhere]">{tag}</bdi>
        <button type="button" aria-label={'إزالة الوسم ' + tag} onClick={() => { onChange(value.filter(item => item !== tag)); setNotice(''); }}
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-600"><X size={16} aria-hidden="true" /></button>
      </li>)}
    </ul>}
    <div className="flex flex-wrap gap-2">
      <input id={id} aria-describedby={id + '-help'} aria-required={required} className={input + ' flex-1 basis-32'}
        dir="auto" maxLength={WORK_LOG_TAG_MAX} value={draft} disabled={atLimit}
        onChange={event => { setDraft(event.target.value); setNotice(''); }}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }} />
      <button className={secondary} type="button" disabled={!draft.trim() || atLimit} onClick={add}>
        <Plus size={16} aria-hidden="true" />إضافة وسم
      </button>
    </div>
    <p id={id + '-help'} className="text-xs text-slate-600">{atLimit ? 'بلغت الحد الأقصى للوسوم.' : 'اضغط Enter أو إضافة وسم. الحد الأقصى ' + WORK_LOG_TAGS_MAX + ' وسمًا.'}</p>
    <p role="status" className="text-xs text-slate-700 empty:hidden">{notice}</p>
  </div>;
}

function RecordPicker({ kind, label, value, employeeId, required, onChange }: {
  kind: WorkLogReferenceKind; label: string; value: string; employeeId?: string;
  required?: boolean; onChange: (id: string) => void;
}) {
  const [term, setTerm] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<SourceRow>();
  const query = new URLSearchParams({ kind, q: term.trim(), ...(employeeId ? { employeeId } : {}) }).toString();
  const [result, setResult] = useState<{ query: string; attempt: number; rows?: SourceRow[] }>();
  const current = result?.query === query && result.attempt === attempt ? result : undefined;
  const rows = current?.rows ?? [];
  useEffect(() => {
    const request = new AbortController();
    const timer = window.setTimeout(() => {
      void apiFetch<{ rows: SourceRow[] }>('/api/v1/work-log/sources?' + query, { cache: 'no-store', signal: request.signal })
        .then(response => { if (!request.signal.aborted) setResult({ query, attempt, rows: response.rows }); })
        .catch(() => { if (!request.signal.aborted) setResult({ query, attempt }); });
    }, 250);
    return () => { window.clearTimeout(timer); request.abort(); };
  }, [query, attempt]);
  const pinned = value && !rows.some(row => row.id === value);
  return <div className="grid min-w-0 gap-2">
    <label className="grid gap-1 text-sm font-semibold">البحث عن {label.replace(/ \*$/, '')}
      <input type="search" dir="auto" className={input} value={term} maxLength={120} onChange={event => setTerm(event.target.value)} />
    </label>
    <label className="grid gap-1 text-sm font-semibold">{label}
      <select className={input} required={required} value={value} onChange={event => {
        const picked = rows.find(row => row.id === event.target.value);
        setSelected(picked);
        onChange(event.target.value);
      }}>
        <option value="">اختر سجلًا</option>
        {pinned && <option value={value}>{selected?.id === value ? selected.title : 'السجل المحدد'}</option>}
        {rows.map(row => <option key={row.id} value={row.id} dir="auto">{row.title}</option>)}
      </select>
    </label>
    {!current && <p role="status" className="text-xs text-slate-600">جارٍ البحث عن السجلات…</p>}
    {current?.rows?.length === 0 && <p role="status" className="text-xs text-slate-600">لا توجد سجلات مطابقة ضمن صلاحياتك.</p>}
    {current && !current.rows && <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-sm text-rose-800">تعذّر تحميل السجلات.</p>
      <button type="button" className={secondary} onClick={() => setAttempt(attempt + 1)}>إعادة المحاولة</button>
    </div>}
  </div>;
}

export function WorkLogSourcePicker({ value, onChange, employeeId }: {
  value?: WorkLogSource; onChange: (source?: WorkLogSource) => void; employeeId?: string;
}) {
  const [kind, setKind] = useState<keyof typeof sourceTitles | ''>(value && Object.hasOwn(sourceTitles, value.kind) ? value.kind as keyof typeof sourceTitles : '');
  return <div className="grid min-w-0 gap-2">
    <label className="grid gap-1">ربط بسجل في مدار<select className={input} value={kind}
      onChange={event => { setKind(event.target.value as typeof kind); onChange(); }}>
      <option value="">بدون مرجع</option>{Object.entries(sourceTitles).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    {kind && <RecordPicker key={kind} kind={kind} label="السجل" value={value?.id ?? ''} employeeId={employeeId}
      onChange={id => onChange(id ? { kind, id } : undefined)} />}
  </div>;
}

export function WorkLogFieldDisplay({ field, value, referenceLabel }: {
  field: WorkLogField; value?: WorkLogFieldValue; referenceLabel?: string;
}) {
  if (field.kind === 'reference') return <bdi>{referenceLabel || (value ? 'مرجع مرتبط' : '—')}</bdi>;
  if (field.kind === 'tags' && Array.isArray(value) && value.length) return <ul className="flex min-w-0 flex-wrap gap-1.5">
    {value.map(tag => <li key={tag} className="max-w-full rounded-md bg-slate-100 px-2 py-1 text-sm text-slate-800 [overflow-wrap:anywhere]"><bdi>{tag}</bdi></li>)}
  </ul>;
  if (field.kind === 'longText' && typeof value === 'string' && (value.length > 200 || value.split('\n').length > 3)) return <details>
    <summary className="min-h-11 cursor-pointer py-2 font-semibold text-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600">عرض النص الكامل</summary>
    <p dir="auto" className="max-w-[72ch] whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</p>
  </details>;
  return <span dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{typeof value === 'boolean'
    ? value ? 'نعم' : 'لا' : Array.isArray(value) ? value.join('، ') || '—' : String(value || (value === 0 ? 0 : '—'))}</span>;
}
