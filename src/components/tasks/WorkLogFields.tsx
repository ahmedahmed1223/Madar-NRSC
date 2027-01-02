import { useEffect, useId, useRef, useState } from 'react';
import { ExternalLink, Maximize2, Plus, X } from 'lucide-react';
import { createDepartmentLabeler } from '../../services/departmentLabels';
import { apiFetch } from '../../services/http';
import { normalizeWorkLogTags, WORK_LOG_LONG_TEXT_MAX, WORK_LOG_REFERENCE_LIST_MAX, WORK_LOG_TAG_MAX, WORK_LOG_TAGS_MAX, type WorkLogFieldValue, type WorkLogSource } from '../../shared/workLogBatch';
import { WORK_LOG_NO_REFERENCE, WORK_LOG_NO_REFERENCE_LABEL, type WorkLogField, type WorkLogReferenceKind } from '../../shared/workLogTemplates';
import { workLogReferenceHasPeriod } from '../../shared/workLogFocus';
import { defaultFocusPeriod, WorkLogFocusPeriodFields } from './WorkLogFocusPeriodFields';
import { Modal } from '../common/Modal';
import { TaskWritingField } from './TaskWritingField';

const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600';
const secondary = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';
const sourceTitles = {
  task: 'مهمة', news: 'خبر', episode: 'حلقة', bulletin: 'نشرة', media: 'مادة وسائط',
  productionCard: 'بطاقة إنتاج', departmentRequest: 'طلب قسم',
} as const;
export type WorkLogSourcePrefill = { title: string; description?: string; priority?: string; requester?: string };
type SourceRow = { id: string; title: string; trail?: string; path?: string; prefill?: WorkLogSourcePrefill };
type ReferenceContext = { templateId: string; fieldId: string; entryId?: string; departmentId?: string; workDate?: string };
type ReferenceOptions = { stations: { id: string; name: string }[]; departments: { id: string; name: string }[]; categories?: { id: string; name: string }[] };
type FieldProps = { controlId?: string; field: WorkLogField; value?: WorkLogFieldValue; employeeId?: string; context?: 'photography';
  referenceContext?: ReferenceContext;
  onChange: (value: WorkLogFieldValue) => void };

export function WorkLogEntryField({ controlId, field, value, employeeId, context, referenceContext, onChange }: FieldProps) {
  const generatedId = useId();
  const label = field.label + (field.required ? ' *' : '');
  if (field.kind === 'text') {
    const text = String(value ?? '');
    const id = controlId ?? generatedId;
    return <div className="grid min-w-0 gap-1">
      <label htmlFor={id}>{label}</label>
      <TaskWritingField label={field.label} value={text} onChange={onChange} maxLength={4000}>
        <input id={id} type="text" className={input} required={field.required} value={text} onChange={event => onChange(event.target.value)} />
      </TaskWritingField>
    </div>;
  }
  if (field.kind === 'duration') return <label className="grid gap-1">{label}
    <output className={input + ' flex items-center bg-slate-50 tabular-nums'}>{typeof value === 'number' ? value + ' دقيقة' : 'بعد إدخال وقتَي البدء والانتهاء'}</output>
  </label>;
  if (field.kind === 'referenceList' && field.referenceKind) return <ReferenceList kind={field.referenceKind}
    label={label} required={field.required} employeeId={employeeId} context={context} referenceContext={referenceContext} value={Array.isArray(value) ? value : []} onChange={onChange} />;
  if (field.kind === 'longText') return <LongTextField controlId={controlId} label={label} required={field.required} value={String(value ?? '')} onChange={onChange} />;
  if (field.kind === 'tags') return <TagsField label={label} required={field.required} value={Array.isArray(value) ? value : []} onChange={onChange} />;
  if (field.kind === 'attachment') return <RecordPicker kind="media" label={label}
    required={field.required} employeeId={employeeId} context={context} value={String(value ?? '')} onChange={onChange} />;
  if (field.kind === 'reference' && field.referenceKind) return <RecordPicker key={field.referenceKind + ':' + (referenceContext?.departmentId ?? '')} kind={field.referenceKind}
    label={label} required={field.required} allowNoReference={field.allowNoReference} employeeId={employeeId} referenceContext={referenceContext}
    context={context} value={String(value ?? '')} onChange={onChange} />;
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
      <input id={controlId} className={input} required={field.required} type={field.kind === 'number' || field.kind === 'date' || field.kind === 'time'
          ? field.kind : field.kind === 'dateTime' ? 'datetime-local' : 'text'}
        min={field.kind === 'number' ? field.min : undefined} step={field.kind === 'number' ? field.whole ? 1 : 'any' : undefined}
        value={String(value ?? '')} onChange={event => onChange(field.kind === 'number' && event.target.value !== ''
          ? event.target.valueAsNumber : event.target.value)} />}
  </label>;
}

function LongTextField({ controlId, label, required, value, onChange }: {
  controlId?: string; label: string; required?: boolean; value: string; onChange: (value: string) => void;
}) {
  const generatedId = useId();
  const id = controlId ?? generatedId;
  const [expanded, setExpanded] = useState(false);
  const counter = <p id={id + '-length'} className="text-xs text-slate-600">
    <bdi className="tabular-nums">{value.length.toLocaleString('ar')} / {WORK_LOG_LONG_TEXT_MAX.toLocaleString('ar')}</bdi> حرف
  </p>;
  return <div className="grid min-w-0 gap-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label className="font-semibold" htmlFor={id}>{label}</label>
      <button className={secondary} type="button" aria-haspopup="dialog" onClick={event => {
        // WebKit does not focus a pointer-activated button. Give the modal a stable return target.
        event.currentTarget.focus({ preventScroll: true });
        setExpanded(true);
      }}>
        <Maximize2 size={16} aria-hidden="true" />توسيع محرر النص
      </button>
    </div>
    <TaskWritingField label={label.replace(/ \*$/, '')} value={value} onChange={onChange} maxLength={WORK_LOG_LONG_TEXT_MAX}>
      <textarea id={id} aria-describedby={expanded ? undefined : id + '-length'} className={input + ' resize-y py-2 leading-relaxed'}
        rows={4} dir="auto" required={required} maxLength={WORK_LOG_LONG_TEXT_MAX} value={value}
        onChange={event => onChange(event.target.value)} />
    </TaskWritingField>
    {!expanded && counter}
    <Modal isOpen={expanded} onClose={() => setExpanded(false)} title="تحرير النص الموسّع" subtitle={label} maxWidth="4xl">
      <div className="grid gap-3">
        <TaskWritingField label={label.replace(/ \*$/, '')} value={value} onChange={onChange} maxLength={WORK_LOG_LONG_TEXT_MAX}>
          <textarea aria-label={label} aria-describedby={id + '-length'} className={input + ' min-h-[32dvh] resize-y py-3 leading-relaxed'}
            rows={8} dir="auto" maxLength={WORK_LOG_LONG_TEXT_MAX} value={value} onChange={event => onChange(event.target.value)} />
        </TaskWritingField>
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

function WorkLogOpenReference({ row }: { row: SourceRow }) {
  return row.path ? <a className={secondary} href={row.path} target="_blank" rel="noopener"
    aria-label={'فتح السجل: ' + row.title + ' (تبويب جديد)'}>
    <ExternalLink size={15} aria-hidden="true" />فتح السجل
  </a> : null;
}

function RecordPicker({ kind, label, value, employeeId, required, allowNoReference, referenceContext, context, exclude, onChange, onPick, onResults }: {
  kind: WorkLogReferenceKind; label: string; value: string; employeeId?: string;
  required?: boolean; allowNoReference?: boolean; referenceContext?: ReferenceContext; context?: 'photography'; exclude?: readonly string[]; onChange: (id: string) => void;
  onPick?: (row: SourceRow) => void; onResults?: (rows: SourceRow[]) => void;
}) {
  const [term, setTerm] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<SourceRow>();
  const [stationId, setStationId] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [focusFilter, setFocusFilter] = useState(defaultFocusPeriod);
  const [categoryId, setCategoryId] = useState('');
  const [options, setOptions] = useState<ReferenceOptions>();
  const departmentId = referenceContext?.departmentId ?? departmentFilter;
  const labelDepartment = createDepartmentLabeler();
  const dated = workLogReferenceHasPeriod(kind);
  const invalidPeriod = dated && !!focusFilter.from && !!focusFilter.to && focusFilter.from > focusFilter.to;
  const query = invalidPeriod ? '' : new URLSearchParams({ kind, q: term.trim(),
    ...(dated && {
      focusPeriod: focusFilter.period, ...(kind === 'workFocus' && categoryId && { categoryId }), ...(referenceContext?.workDate && { workDate: referenceContext.workDate }),
      ...(focusFilter.from && { createdFrom: focusFilter.from }), ...(focusFilter.to && { createdTo: focusFilter.to }),
    }), ...(employeeId ? { employeeId } : {}), ...(context ? { context } : {}),
    ...(referenceContext && {
      templateId: referenceContext.templateId, fieldId: referenceContext.fieldId,
      ...(referenceContext.entryId && { entryId: referenceContext.entryId }),
      ...(stationId && { stationId }), ...(departmentId && { departmentId }),
    }),
  }).toString();
  const [result, setResult] = useState<{ query: string; attempt: number; rows?: SourceRow[] }>();
  const current = result?.query === query && result.attempt === attempt ? result : undefined;
  const rows = current?.rows?.filter(row => !exclude?.includes(row.id)) ?? [];
  const resultCallback = useRef(onResults);
  resultCallback.current = onResults;
  useEffect(() => {
    if (!query) return;
    const request = new AbortController();
    const timer = window.setTimeout(() => {
      void apiFetch<{ rows: SourceRow[]; options?: ReferenceOptions }>('/api/v1/work-log/sources?' + query, { cache: 'no-store', signal: request.signal })
        .then(response => {
          if (request.signal.aborted) return;
          setResult({ query, attempt, rows: response.rows });
          setOptions(response.options);
          resultCallback.current?.(response.rows);
        })
        .catch(() => { if (!request.signal.aborted) setResult({ query, attempt }); });
    }, 250);
    return () => { window.clearTimeout(timer); request.abort(); };
  }, [query, attempt]);
  const activeRow = rows.find(row => row.id === value) ?? (selected?.id === value ? selected : undefined);
  const pinned = value && value !== WORK_LOG_NO_REFERENCE && !rows.some(row => row.id === value);
  return <div className="grid min-w-0 gap-2">
    {referenceContext && options && <div className="grid min-w-0 gap-2 sm:grid-cols-2">
      {options.stations.length > 1 && <label className="grid min-w-0 gap-1 text-xs font-semibold">المحطة أو النقطة
        <select aria-label={'المحطة أو النقطة — ' + label.replace(/ \*$/, '')} className={input} value={stationId} onChange={event => { setStationId(event.target.value); setDepartmentFilter(''); }}>
          <option value="">كل المحطات والنقاط المتاحة</option>
          {options.stations.map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
        </select>
      </label>}
      {(kind === 'employee' || kind === 'workFocus') && !referenceContext.departmentId && options.departments.length > 1 &&
        <label className="grid min-w-0 gap-1 text-xs font-semibold">{kind === 'employee' ? 'قسم الموظف' : 'قسم المحدد'}
          <select aria-label={(kind === 'employee' ? 'قسم الموظف — ' : 'قسم المحدد — ') + label.replace(/ \*$/, '')} className={input} value={departmentFilter} onChange={event => setDepartmentFilter(event.target.value)}>
            <option value="">كل الأقسام المتاحة</option>
            {options.departments.map(department => <option key={department.id} value={department.id}>{labelDepartment(department)}</option>)}
          </select>
        </label>}
      {kind === 'workFocus' && (!!options.categories?.length || categoryId) && <label className="grid min-w-0 gap-1 text-xs font-semibold">تصنيف المحدد
        <select aria-label="تصنيف المحدد" className={input} value={categoryId} onChange={event => setCategoryId(event.target.value)}>
          <option value="">كل التصنيفات</option>
          {!!categoryId && !options.categories?.some(category => category.id === categoryId) &&
            <option value={categoryId}>التصنيف المختار</option>}
          {options.categories?.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
        </select>
      </label>}
    </div>}
    <div className={dated ? 'grid min-w-0 items-start gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,15rem)]' : 'min-w-0'}>
      <label className="grid min-w-0 gap-1 text-sm font-semibold">البحث عن {label.replace(/ \*$/, '')}
        <input type="search" dir="auto" className={input} value={term} maxLength={120} onChange={event => setTerm(event.target.value)} />
      </label>
      {dated && <WorkLogFocusPeriodFields filter={focusFilter} onChange={setFocusFilter} input={input} focus={kind === 'workFocus'} />}
    </div>
    <label className="grid gap-1 text-sm font-semibold">{label}
      <select aria-label={label} className={input} required={required} value={value} onChange={event => {
        const picked = rows.find(row => row.id === event.target.value);
        setSelected(picked);
        onChange(event.target.value);
        if (picked) onPick?.(picked);
      }}>
        <option value="">اختر سجلًا</option>
        {allowNoReference && <option value={WORK_LOG_NO_REFERENCE}>{WORK_LOG_NO_REFERENCE_LABEL}</option>}
        {pinned && <option value={value}>{selected?.id === value ? selected.title : 'السجل المحدد'}</option>}
        {rows.map(row => <option key={row.id} value={row.id} dir="auto">
          {row.id === value ? row.title : [row.title, row.trail].filter(Boolean).join(' · ')}
        </option>)}
      </select>
    </label>
    {activeRow && (activeRow.trail || activeRow.path) && <div className="flex min-w-0 flex-wrap items-center gap-2">
      {activeRow.trail && <p dir="auto" className="min-w-0 break-words text-sm text-slate-700">{activeRow.trail}</p>}
      {activeRow.path && <WorkLogOpenReference row={activeRow} />}
    </div>}
    {!current && !invalidPeriod && <p role="status" className="text-xs text-slate-600">جارٍ البحث عن السجلات…</p>}
    {current?.rows && rows.length === 0 && <p role="status" className="text-xs text-slate-600">لا توجد سجلات مطابقة ضمن صلاحياتك.</p>}
    {current && !current.rows && <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-sm text-rose-800">تعذّر تحميل السجلات.</p>
      <button type="button" className={secondary} onClick={() => setAttempt(attempt + 1)}>إعادة المحاولة</button>
    </div>}
  </div>;
}

function ReferenceList({ kind, label, value, employeeId, required, context, referenceContext, onChange }: {
  kind: WorkLogReferenceKind; label: string; value: string[]; employeeId?: string; required?: boolean; context?: 'photography';
  referenceContext?: ReferenceContext; onChange: (ids: string[]) => void;
}) {
  const [chosen, setChosen] = useState<Record<string, SourceRow>>({});
  const atLimit = value.length >= WORK_LOG_REFERENCE_LIST_MAX;
  return <fieldset className="grid min-w-0 gap-2">
    <legend className="font-semibold">{label}</legend>
    {value.length > 0 && <ul className="flex min-w-0 flex-wrap gap-2">
      {value.map((id, index) => {
        const row = chosen[id];
        const name = row?.title || 'سجل مختار ' + (index + 1);
        return <li key={id} className="flex min-w-0 max-w-full flex-wrap items-center gap-1 rounded-lg bg-blue-50 px-2 text-sm text-blue-800">
          <bdi className="min-w-0 [overflow-wrap:anywhere]">{name}</bdi>
          {row?.path && <WorkLogOpenReference row={row} />}
          <button type="button" aria-label={'إزالة ' + name} onClick={() => onChange(value.filter(item => item !== id))}
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-600"><X size={16} aria-hidden="true" /></button>
        </li>;
      })}
    </ul>}
    <fieldset disabled={atLimit} className="min-w-0">
      <RecordPicker kind={kind} employeeId={employeeId} context={context} referenceContext={referenceContext} label={label + ' — إضافة سجل'} value="" exclude={value} required={required && !value.length}
        onChange={id => { if (id && !atLimit) onChange([...value, id]); }}
        onResults={rows => setChosen(current => ({ ...current, ...Object.fromEntries(rows.filter(row => value.includes(row.id)).map(row => [row.id, row])) }))}
        onPick={row => setChosen(current => ({ ...current, [row.id]: row }))} />
    </fieldset>
    {atLimit && <p role="status" className="text-xs text-slate-600">بلغت الحد الأقصى، {WORK_LOG_REFERENCE_LIST_MAX} سجلًا.</p>}
  </fieldset>;
}

export function WorkLogSourcePicker({ value, onChange, employeeId, context }: {
  value?: WorkLogSource; onChange: (source?: WorkLogSource, prefill?: WorkLogSourcePrefill) => void;
  employeeId?: string; context?: 'photography';
}) {
  const [kind, setKind] = useState<keyof typeof sourceTitles | ''>(value && Object.hasOwn(sourceTitles, value.kind) ? value.kind as keyof typeof sourceTitles : '');
  const [expanded, setExpanded] = useState(Boolean(value));
  const fieldsId = useId();
  return <div className="grid min-w-0 gap-2">
    {!context && <button type="button" className={secondary + ' justify-self-start'}
      aria-expanded={expanded} aria-controls={fieldsId} onClick={() => setExpanded(open => !open)}>
      ربط بسجل في مدار (اختياري)
    </button>}
    <div id={fieldsId} hidden={!context && !expanded}>
      {(context || expanded) && <div className="grid min-w-0 gap-2">
        <label className="grid gap-1">{context ? 'ربط بمهمة أو تكليف قائم (اختياري)' : 'نوع السجل'}
          <select className={input} value={kind} onChange={event => { setKind(event.target.value as typeof kind); onChange(); }}>
            <option value="">بدون مرجع</option>
            {Object.entries(sourceTitles).filter(([id]) => !context || id === 'task' || id === 'productionCard' || id === 'departmentRequest')
              .map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        {kind && <RecordPicker key={kind} kind={kind} label="السجل المرتبط" value={value?.id ?? ''} employeeId={employeeId} context={context}
          onChange={id => { if (!id) onChange(); }} onPick={row => onChange({ kind, id: row.id }, row.prefill)} />}
      </div>}
    </div>
  </div>;
}

export function WorkLogFieldDisplay({ field, value, referenceLabel, referenceListLabels }: {
  field: WorkLogField; value?: WorkLogFieldValue; referenceLabel?: string; referenceListLabels?: Record<string, string>;
}) {
  if (field.kind === 'duration' && typeof value === 'number') return <bdi>{value} دقيقة</bdi>;
  if (field.kind === 'referenceList' && Array.isArray(value)) return <span dir="auto">
    {value.length ? value.map(id => referenceListLabels?.[id] || 'مرجع مرتبط').join('، ') : '—'}
  </span>;
  if (field.kind === 'reference' && value === WORK_LOG_NO_REFERENCE) return WORK_LOG_NO_REFERENCE_LABEL;
  if (field.kind === 'reference' || field.kind === 'attachment') return <bdi>{referenceLabel || (value ? 'مرجع مرتبط' : '—')}</bdi>;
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
