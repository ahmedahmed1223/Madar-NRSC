import { useState } from 'react';
import { X } from 'lucide-react';
import { defaultFocusPeriod, WorkLogFocusPeriodFields } from './WorkLogFocusPeriodFields';
import { workLogFocusMatches } from '../../shared/workLogFocus';
import { matchesQuery } from '../../shared/search';
import { WORK_LOG_REFERENCE_LIST_MAX, type WorkLogFieldValue } from '../../shared/workLogBatch';
import { WORK_LOG_NO_REFERENCE, WORK_LOG_NO_REFERENCE_LABEL, type OfflineWorkLogReferenceRow, type WorkLogField } from '../../shared/workLogTemplates';

const input = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-slate-900';

export function OfflineWorkLogReferenceField({ field, rows, value, workDate, today, onChange }: {
  field: WorkLogField;
  rows: OfflineWorkLogReferenceRow[];
  value: WorkLogFieldValue | undefined;
  workDate?: string;
  today?: string;
  onChange: (value: WorkLogFieldValue) => void;
}) {
  const [term, setTerm] = useState('');
  const [focusFilter, setFocusFilter] = useState(defaultFocusPeriod);
  const isFocus = field.referenceKind === 'workFocus';
  const [categoryId, setCategoryId] = useState('');
  const categories = new Map(rows.flatMap(row => row.focusCategory ? [[row.focusCategory.id, row.focusCategory.name] as const] : []));
  const multi = field.kind === 'referenceList';
  const selectedIds = Array.isArray(value) ? value : [];
  const selected = !multi && typeof value === 'string' ? value : '';
  const options = rows.filter(row => !selectedIds.includes(row.id) && matchesQuery(term, row.label, row.trail) &&
    (!categoryId || row.focusCategory?.id === categoryId) && (!isFocus || !!row.focusDates && !!workDate && !!today &&
      workLogFocusMatches(row.focusDates, workDate, today, focusFilter.period, focusFilter.from, focusFilter.to)));
  const showSelected = selected && selected !== WORK_LOG_NO_REFERENCE && !options.some(row => row.id === selected);

  return <div className="grid gap-2">
    {isFocus && categories.size > 0 && <label className="grid gap-1 text-sm font-semibold">تصنيف المحدد
      <select aria-label="تصنيف المحدد" className={input} value={categoryId} onChange={event => setCategoryId(event.target.value)}>
        <option value="">كل التصنيفات</option>
        {[...categories].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>}
    {isFocus && <WorkLogFocusPeriodFields filter={focusFilter} onChange={setFocusFilter} input={input} />}
    {(isFocus || rows.length > 8) && <label className="grid gap-1 text-sm font-semibold">البحث عن {field.label}
      <input className={input} type="search" maxLength={120} value={term} onChange={event => setTerm(event.target.value)} />
    </label>}
    <label className="grid gap-1 text-sm font-semibold">
      {field.label}{field.required ? ' *' : ''}
      <select aria-label={field.label + (field.required ? ' *' : '')} className={input} value={selected} disabled={multi && selectedIds.length >= WORK_LOG_REFERENCE_LIST_MAX}
        onChange={event => {
          const id = event.target.value;
          if (multi) { if (id && !selectedIds.includes(id)) onChange([...selectedIds, id]); }
          else onChange(id);
        }}>
        <option value="">اختر من القائمة المحفوظة</option>
        {!multi && field.allowNoReference && <option value={WORK_LOG_NO_REFERENCE}>{WORK_LOG_NO_REFERENCE_LABEL}</option>}
        {showSelected && <option value={selected}>{rows.find(row => row.id === selected)?.label ?? 'اختيار محفوظ · يُراجع عند الاتصال'}</option>}
        {options.map(row => <option key={row.id} value={row.id}>{[row.label, row.trail].filter(Boolean).join(' · ')}</option>)}
      </select>
    </label>
    {selectedIds.length > 0 && <ul className="flex flex-wrap gap-2">
      {selectedIds.map(id => {
        const name = rows.find(row => row.id === id)?.label ?? 'اختيار محفوظ';
        return <li key={id} className="flex items-center gap-1 rounded-lg bg-blue-50 ps-2 text-sm text-blue-800">
          <bdi>{name}</bdi>
          <button type="button" aria-label={'إزالة ' + name} className="grid size-11 place-items-center rounded-lg hover:bg-blue-100"
            onClick={() => onChange(selectedIds.filter(item => item !== id))}><X size={16} aria-hidden="true" /></button>
        </li>;
      })}
    </ul>}
    {!options.length && <p role="status" className="text-xs text-slate-600">
      {rows.length ? 'لا توجد خيارات مطابقة.' : 'لا توجد سجلات محفوظة لهذا الحقل.'}
    </p>}
  </div>;
}
