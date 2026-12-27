import { GregorianDateField } from '../common/GregorianDateReadback';
import { useId, useRef, useState } from 'react';
import { ApiError } from '../../services/http';
import { localDateString } from '../../shared/dates';
import { focusWithinScope, type WorkFocusDraft, type WorkFocusList } from '../../shared/workFocus';

const input = 'block min-h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-slate-900';
const button = 'min-h-11 rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold disabled:opacity-50';

type Props = {
  catalog: WorkFocusList;
  initial?: WorkFocusDraft;
  focusId?: string;
  onCancel: () => void;
  onReload?: () => void;
  onSave: (draft: WorkFocusDraft) => Promise<void>;
};

export function ScopeOptions({ label, options, selected, onChange }: {
  label: string; options: WorkFocusList['stations']; selected: string[]; onChange: (ids: string[]) => void;
}) {
  return <fieldset className="min-w-0 rounded-xl border border-slate-200 p-3">
    <legend className="px-1 font-semibold">{label}</legend>
    <div className="flex max-h-44 flex-wrap gap-x-3 overflow-y-auto">
      {options.map(option => <label key={option.id} className="flex min-h-11 items-center gap-2 break-words">
        <input type="checkbox" checked={selected.includes(option.id)} onChange={event => {
          onChange(event.target.checked ? [...selected, option.id] : selected.filter(id => id !== option.id));
        }} />{option.name}</label>)}
      {options.length === 0 && <p className="text-sm text-slate-600">لا توجد خيارات متاحة.</p>}
    </div>
  </fieldset>;
}

export function WorkFocusForm({ catalog, initial, focusId, onCancel, onReload, onSave }: Props) {
  const [draft, setDraft] = useState<WorkFocusDraft>(() => {
    if (initial) return initial;
    const today = localDateString();
    return { title: '', startsOn: today, endsOn: today, stationIds: [], departmentIds: [], priority: 'NORMAL', state: 'OPEN' };
  });
  const [original] = useState(draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const endInput = useRef<HTMLInputElement>(null);
  const rangeErrorId = useId();
  const reversed = !!draft.endsOn && !!draft.startsOn && draft.endsOn < draft.startsOn;
  const hasChildren = !!focusId && catalog.items.some(item => item.parentId === focusId);
  const topics = catalog.items.filter(item => item.id !== focusId && !item.parentId &&
    (item.id === draft.parentId || (item.state === 'OPEN' && focusWithinScope(draft, item)
      && draft.startsOn >= item.startsOn && draft.endsOn <= item.endsOn)));
  const eligibleCategories = (catalog.categories ?? []).filter(category => category.id === draft.categoryId ||
    (!category.archived && focusWithinScope(draft, category)));

  function set<K extends keyof WorkFocusDraft>(key: K, value: WorkFocusDraft[K]) {
    setDraft(previous => ({ ...previous, [key]: value }));
  }

  return <form noValidate className="space-y-3 text-sm" onSubmit={async event => {
    event.preventDefault();
    if (busy || conflict) return;
    setError('');
    if (!draft.title.trim()) { setError('أدخل عنوان المحدد.'); return; }
    if (!draft.startsOn || !draft.endsOn) { setError('حدّد تاريخ البدء والانتهاء.'); return; }
    if (reversed) { endInput.current?.focus(); return; }
    setBusy(true);
    try { await onSave({ ...draft, title: draft.title.trim() }); }
    catch (reason) {
      const stale = reason instanceof ApiError && reason.status === 409;
      setConflict(stale);
      setError(stale ? 'تغيّرت نسخة المحدد. حمّل أحدث نسخة قبل إعادة التحرير.'
        : reason instanceof ApiError ? reason.message : 'تعذّر حفظ المحدد. حاول مجددًا.');
    } finally { setBusy(false); }
  }}>
    <label className="block space-y-1"><span>عنوان المحدد</span><input className={input} required maxLength={140} value={draft.title} onChange={event => set('title', event.target.value)} /></label>
    <label className="block space-y-1"><span>التصنيف الرئيسي</span>
      <select aria-label="التصنيف الرئيسي" className={input} value={draft.categoryId ?? ''}
        onChange={event => set('categoryId', event.target.value || null)}>
        <option value="">بدون تصنيف</option>
        {eligibleCategories.map(category => <option key={category.id} value={category.id} disabled={category.archived}>
            {category.name}{category.archived ? ' · مؤرشف' : ''}
          </option>)}
      </select>
    </label>
    <label className="block space-y-1"><span>النتيجة المتوقعة</span><textarea className={input} rows={2} maxLength={2000} value={draft.expectedOutcome || ''} onChange={event => set('expectedOutcome', event.target.value)} /></label>
    <label className="block space-y-1"><span>الوصف</span><textarea className={input} rows={2} maxLength={4000} value={draft.description || ''} onChange={event => set('description', event.target.value)} /></label>
    <div className="grid gap-3 sm:grid-cols-3">
      <label className="block space-y-1"><span>تاريخ البدء</span><GregorianDateField aria-label="تاريخ البدء" className={input} type="date" required value={draft.startsOn} onChange={event => {
        const startsOn = event.target.value;
        setDraft(previous => ({ ...previous, startsOn,
          endsOn: previous.startsOn === previous.endsOn || previous.endsOn < startsOn ? startsOn : previous.endsOn }));
      }} /></label>
      <div>
        <label className="block space-y-1"><span>تاريخ الانتهاء</span>
          <GregorianDateField ref={endInput} aria-label="تاريخ الانتهاء" className={input} type="date" required
            aria-invalid={reversed || undefined} aria-describedby={reversed ? rangeErrorId : undefined}
            value={draft.endsOn} onChange={event => set('endsOn', event.target.value)} />
        </label>
        {reversed && <p className="mt-1 text-sm font-semibold text-rose-800" role="alert" id={rangeErrorId}>
          يجب أن يكون تاريخ الانتهاء في يوم البدء أو بعده.
        </p>}
      </div>
      <label className="block space-y-1"><span>الأولوية</span><select className={input} value={draft.priority} onChange={event => set('priority', event.target.value === 'URGENT' ? 'URGENT' : 'NORMAL')}>
        <option value="NORMAL">عادية</option><option value="URGENT">عاجلة</option>
      </select></label>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <ScopeOptions label="المحطات" options={catalog.stations} selected={draft.stationIds} onChange={ids => set('stationIds', ids)} />
      <ScopeOptions label="الأقسام" options={catalog.departments} selected={draft.departmentIds} onChange={ids => set('departmentIds', ids)} />
    </div>
    {!hasChildren && <label className="block space-y-1"><span>الموضوع الرئيسي</span>
      <select className={input} value={draft.parentId ?? ''} onChange={event => set('parentId', event.target.value || null)}>
        <option value="">محدد مستقل أو موضوع رئيسي</option>
        {topics.map(topic => <option key={topic.id} value={topic.id}>{topic.title}</option>)}
      </select>
      <span className="block text-slate-600">تظهر الموضوعات المفتوحة التي تغطي نطاق المحدد وفترته.</span>
    </label>}
    {error && <p role="alert" className="font-semibold text-rose-800">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="submit" disabled={busy || conflict} className={button + ' border-blue-700 bg-blue-700 text-white'}>{busy ? 'جارٍ الحفظ…' : 'حفظ المحدد'}</button>
      {conflict && onReload && <button type="button" className={button} onClick={() => { onReload(); onCancel(); }}>تحميل أحدث نسخة</button>}
      <button type="button" data-dismiss-inline={draft === original ? 'clean' : 'dirty'} disabled={busy} className={button} onClick={onCancel}>إلغاء</button>
    </div>
  </form>;
}
