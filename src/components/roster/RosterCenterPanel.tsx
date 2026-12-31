import { RosterAdjustmentPanel } from './RosterAdjustmentPanel';
import { UserNameSelect } from '../common/UserNameSelect';
import { GregorianDateField } from '../common/GregorianDateReadback';
import { useEffect, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, ClipboardCheck, Copy, Plus, RefreshCw, Trash2 } from 'lucide-react';
import type { Station } from '../../shared/stations';
import { addDaysIso, arabicDate } from '../../shared/dates';
import { newId } from '../../shared/ids';
import { rosterEntryId, rosterHours, shiftAtClock, SHIFTS, type RosterEntry } from '../../shared/roster';
import type { RosterCenterResponse, RosterCenterPolicy } from '../../shared/rosterCenter';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { FilterTabs } from '../common/FilterTabs';
import { useRosterPeriod } from './PersonalRosterPanel';
import { rosterButton, rosterInput, rosterLabel, rosterPanel, rosterPrimary, rosterDays } from './RosterPlanEditor';
import { RosterSwapList } from './RosterSwapPanel';

const modes = [{ id: 'fixed', label: 'ثابت' }, { id: 'rotational', label: 'دوري / متناوب' }, { id: 'flex', label: 'مرن' }, { id: 'assignment', label: 'حسب التكليف' }] as const;
type CenterTab = 'planner' | 'policy' | 'coverage' | 'requests';
const tabs: { id: CenterTab; label: string }[] = [{ id: 'planner', label: 'التخطيط والنشر' }, { id: 'policy', label: 'سياسة الدوام' }, { id: 'coverage', label: 'التغطية والتقارير' }, { id: 'requests', label: 'طلبات الدوام' }];
const periods = [{ id: 'day', label: 'يوم' }, { id: 'week', label: 'أسبوع' }, { id: 'month', label: 'شهر' }] as const;
type RowInput = { userId: string; date: string; label: string; start: string; end: string; isLead: boolean };
const makeRow = (date: string): RowInput => ({ userId: '', date, label: SHIFTS[0].name, start: SHIFTS[0].start, end: SHIFTS[0].end, isLead: false });
const panel = 'midone-panel ' + rosterPanel;
const errorMessage = (reason: unknown) => reason instanceof Error ? reason.message : 'تعذّر الاتصال بالخادم.';
const endpoint = '/api/v1/roster-center';
const sortRows = (rows: RosterEntry[]) => [...rows].sort((a, b) => a.date.localeCompare(b.date) || (rosterHours(a)?.start || '').localeCompare(rosterHours(b)?.start || '') || a.userName.localeCompare(b.userName, 'ar'));

/** The strict draft API accepts assignment fields, never server-owned audit/projection metadata. */
function draftEntryForWrite({ id, date, departmentId, stationId, userId, userName, shift, assignmentId, startTime, endTime, shiftLabel, isLead, notes }: RosterEntry) {
  return { id, date, departmentId, stationId, userId, userName, shift, assignmentId, startTime, endTime, shiftLabel, isLead, notes };
}

type CoverageReading = RosterCenterResponse['coverage'][number];
function CoverageCounts({ published, forecast }: { published: CoverageReading; forecast?: CoverageReading }) {
  const shortage = published.minimum > 0 && published.available < published.minimum;
  return <div className="min-w-0 space-y-2 text-sm">
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <span className="font-semibold">التغطية المنشورة <bdi dir="ltr" className="font-mono tabular-nums">{published.minimum > 0 ? published.available + '/' + published.minimum : published.available}</bdi></span>
      <span className="text-slate-600">مجدول {published.planned}</span>
      <strong className={'rounded-md px-2 py-1 text-xs ' + (shortage ? 'bg-amber-50 text-amber-900' : published.minimum > 0 ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-100 text-slate-700')}>
        {shortage ? 'نقص تغطية' : published.minimum > 0 ? 'تغطية كافية' : 'دون حد أدنى'}
      </strong>
    </div>
    {forecast && <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-2">
      <span>بعد نشر المسودة <bdi dir="ltr" className="font-mono font-semibold tabular-nums">{forecast.minimum > 0 ? forecast.available + '/' + forecast.minimum : forecast.available}</bdi></span>
      <span className="text-xs text-slate-600">مجدول {forecast.planned} · متوقّع فقط</span>
      {forecast.minimum > 0 && forecast.available < forecast.minimum && <span className="text-xs text-amber-900">يبقى نقص في التغطية</span>}
    </div>}
  </div>;
}
function ShiftRows({ rows, empty, remove }: { rows: RosterEntry[]; empty: string; remove?: (id: string) => void }) {
  if (!rows.length) return <p className="py-4 text-sm text-slate-600">{empty}</p>;
  return <ul className="divide-y divide-slate-200">{sortRows(rows).map(row => {
    const hours = rosterHours(row);
    return <li key={row.id} className="grid min-w-0 gap-1 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <div className="min-w-0 break-words"><strong>{row.userName}</strong><p className="text-xs text-slate-600">{[hours?.label, row.isLead && 'مسؤول الوردية', row.generatedFrom && 'خطة متكررة'].filter(Boolean).join(' · ')}</p></div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs"><time dateTime={row.date}>{arabicDate(row.date)}</time>{hours && <bdi dir="ltr" className="rounded-lg bg-slate-100 px-2 py-1 font-mono tabular-nums">{hours.start} – {hours.end}</bdi>}{hours && hours.end < hours.start && <span>حتى اليوم التالي</span>}
        {remove && <button type="button" className={rosterButton + ' text-rose-700'} aria-label={'حذف ' + row.userName + ' من المسودة'} onClick={() => remove(row.id)}><Trash2 size={15} aria-hidden="true" />إزالة</button>}</div>
    </li>;
  })}</ul>;
}

export function RosterCenterPanel({ departmentId, departmentName, stations, preferredStationId, onStationChange, zone, viewerId, onOpenRecurring, onDirtyChange }: {
  departmentId: string; departmentName: string; stations: Station[]; preferredStationId?: string; onStationChange?: (id: string) => void; zone: string; viewerId: string; onOpenRecurring?: () => void; onDirtyChange: (dirty: boolean) => void;
}) {
  const [stationChoice, setStationChoice] = useState(preferredStationId ?? '');
  const station = stations.find(item => item.id === (onStationChange ? preferredStationId : stationChoice)) || stations[0];
  const stationId = station?.id || '';
  const calendar = useRosterPeriod(zone);
  const { from, to } = calendar.range;
  const { isOnline } = useOnlineStatus();
  const [tab, setTab] = useState<CenterTab>('planner');
  const [loaded, setLoaded] = useState<{ key: string; data: RosterCenterResponse }>();
  const [generation, setGeneration] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [achievements, setAchievements] = useState<{ key: string; count: number }>();
  const [busy, setBusy] = useState(false);
  const [draftRows, setDraftRows] = useState<RosterEntry[]>([]);
  const [eventName, setEventName] = useState('');
  const [policy, setPolicy] = useState<RosterCenterPolicy>();
  const [row, setRow] = useState<RowInput>(() => makeRow(from));
  const [adding, setAdding] = useState(false);
  const [bulk, setBulk] = useState(false);
  const [bulkEmployees, setBulkEmployees] = useState<string[]>([]);
  const [bulkDates, setBulkDates] = useState<string[]>([]);
  const [employeeSearch, setEmployeeSearch] = useState('');
  const [filterEmployee, setFilterEmployee] = useState('');
  const key = `${departmentId}:${stationId}:${from}:${to}`;
  const data = loaded?.key === key ? loaded.data : undefined;
  const draft = data?.draft;
  const savedRows = draft?.status === 'DRAFT' ? draft.entries : [];
  const savedName = draft?.status === 'DRAFT' ? draft.eventName || '' : '';
  const draftDirty = !!data && (JSON.stringify(draftRows) !== JSON.stringify(savedRows) || eventName !== savedName || adding);
  const policyDirty = !!data && !!policy && JSON.stringify(policy) !== JSON.stringify(data.policy);
  const hasSavedDraft = savedRows.length > 0;
  const forecast = data?.forecast ?? null;
  const dailyForecast = new Map(forecast?.coverage.map(item => [item.date, item]));
  const periodForecast = new Map(forecast?.periodCoverage.map(item => [item.date + ':' + item.shiftId, item]));
  const publishBlock = !data?.canManagePolicy ? 'النشر من صلاحية مدير القسم؛ يمكنك حفظ المقترحات.'
    : !isOnline ? 'اتصل بالخادم للنشر.'
    : busy ? 'جارٍ التحقق من الخادم…'
    : draftDirty ? 'احفظ تعديلات المسودة أولًا لإعادة التحقق من صلاحيتها.'
    : !hasSavedDraft ? 'أضف مناوبات واحفظ المسودة أولًا.'
    : data.conflicts.length ? 'عالج تعارضات المسودة قبل النشر.'
    : !forecast ? 'المسودة غير صالحة للنشر حاليًا؛ حدّث البيانات وراجع المناوبات.'
    : '';
  const dirty = draftDirty || policyDirty;
  const guard = useUnsavedChangesGuard(dirty);
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false); }, [dirty, onDirtyChange]);
  const readUrl = `${endpoint}?${new URLSearchParams({ stationId, departmentId, from, to })}`;
  function install(next: RosterCenterResponse) {
    setLoaded({ key, data: next });
    setDraftRows(next.draft?.status === 'DRAFT' ? next.draft.entries : []);
    setEventName(next.draft?.status === 'DRAFT' ? next.draft.eventName || '' : '');
    setPolicy(next.policy);
    setAdding(false);
    setFilterEmployee(value => next.members.some(item => item.id === value) ? value : '');
    setBulk(false); setBulkEmployees([]); setBulkDates([]); setEmployeeSearch('');
    setRow(makeRow(from));
  }
  useEffect(() => {
    if (!stationId || !departmentId || !isOnline || (dirty && loaded?.key === key)) return;
    const controller = new AbortController();
    setLoaded(undefined); setError(''); setNotice('');
    void apiFetch<RosterCenterResponse>(readUrl, { signal: controller.signal }).then(next => {
      if (!controller.signal.aborted) install(next);
    }).catch(reason => { if (!controller.signal.aborted) setError(errorMessage(reason)); });
    return () => controller.abort();
    // State is installed only from the request matching this scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readUrl, isOnline, generation]);
  useEffect(() => {
    if (tab !== 'coverage' || !data?.canReadAchievements || !isOnline) return;
    const controller = new AbortController();
    setAchievements(undefined);
    const query = new URLSearchParams({ stationId, departmentId, from, to, includeRows: '0' });
    void apiFetch<{ canReport?: boolean; report?: { totals: { counted: number } } }>('/api/v1/work-log?' + query, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted && result.canReport && Number.isFinite(result.report?.totals.counted)) setAchievements({ key, count: result.report!.totals.counted }); })
      .catch(() => { /* No report entitlement or unavailable source: show unknown, never a fabricated count. */ });
    return () => controller.abort();
  }, [tab, data?.canReadAchievements, isOnline, stationId, departmentId, from, to, key]);
  const move = async (action: () => void) => { if (!busy && await guard.confirmDiscard()) { if (dirty && data) install(data); setError(''); setNotice(''); action(); } };
  async function mutate(path: string, method: 'PUT' | 'POST', json: unknown, success: string) {
    if (busy || !isOnline) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await apiFetch(endpoint + path, { method, json });
      // A server read-back, not an optimistic success, drives publication and reports.
      const next = await apiFetch<RosterCenterResponse>(readUrl);
      install(next); setNotice(success);
    } catch (reason) { setError(errorMessage(reason) + ' · راجع تحديث الخادم قبل إعادة المحاولة. احتُفظ بمدخلاتك.'); }
    finally { setBusy(false); }
  }
  const scope = { stationId, departmentId, from, to };
  const availableDates = Array.from({ length: Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1) }, (_, index) => addDaysIso(from, index)).filter(date => date >= calendar.today);
  function createEntry(person: { id: string; name: string }, date: string, value: Pick<RowInput, 'label' | 'start' | 'end' | 'isLead'>): RosterEntry {
    const entry = { date, departmentId, stationId, userId: person.id, userName: person.name, shift: shiftAtClock(value.start), startTime: value.start, endTime: value.end, shiftLabel: value.label.trim(), isLead: value.isLead, assignmentId: newId('duty') };
    return { ...entry, id: rosterEntryId(entry) };
  }
  const sameShift = (a: RosterEntry, b: RosterEntry) => a.userId === b.userId && a.date === b.date && rosterHours(a)?.start === rosterHours(b)?.start && rosterHours(a)?.end === rosterHours(b)?.end;
  const add = () => {
    if (!data || !row.label.trim() || row.start === row.end || !row.start || !row.end) { setError('أدخل اسم الوردية وساعتين مختلفتين.'); return; }
    const people = data.members.filter(item => (bulk ? bulkEmployees : [row.userId]).includes(item.id));
    const dates = (bulk ? bulkDates : [row.date]).filter(date => availableDates.includes(date));
    if (!people.length || !dates.length) { setError('اختر موظفًا واحدًا على الأقل ويومًا في الفترة الحالية غير سابق لليوم.'); return; }
    const proposed = dates.flatMap(date => people.map(person => createEntry(person, date, row)));
    const additions = proposed.filter(candidate => ![...data.entries, ...draftRows].some(existing => sameShift(existing, candidate)));
    if (!additions.length) { setError('كل المناوبات المختارة موجودة بالفعل في المنشور أو المسودة.'); return; }
    if (draftRows.length + additions.length > 400) { setError('الحد الأقصى 400 مناوبة في المسودة. قلّل أيام أو موظفي المجموعة.'); return; }
    setDraftRows(items => [...items, ...additions]);
    setRow(makeRow(from)); setAdding(false); setBulk(false); setError('');
    if (proposed.length !== additions.length) setNotice(`أُضيفت ${additions.length} مناوبة؛ استُثنيت ${proposed.length - additions.length} مناوبة مطابقة.`);
  };
  async function copyPreviousWeek() {
    if (!data || busy || !isOnline || calendar.period !== 'week') return;
    setBusy(true); setError(''); setNotice('');
    try {
      const query = new URLSearchParams({ stationId, departmentId, from: addDaysIso(from,-7), to: addDaysIso(to,-7) });
      const previous = await apiFetch<RosterCenterResponse>(`${endpoint}?${query}`);
      const proposed = previous.entries.flatMap(entry => {
        const person = data.members.find(item => item.id === entry.userId);
        const hours = rosterHours(entry);
        const date = addDaysIso(entry.date, 7);
        if (!person || !hours || entry.generatedFrom || !availableDates.includes(date)) return [];
        const candidate = createEntry(person, date, { ...hours, isLead: !!entry.isLead });
        return [...data.entries, ...draftRows].some(existing => sameShift(existing,candidate)) ? [] : [candidate];
      });
      if (!proposed.length) { setNotice('لا توجد مناوبات صريحة قابلة للنسخ من الأسبوع السابق. تبقى الخطط المتكررة كما هي.'); return; }
      if (draftRows.length + proposed.length > 400) { setError('الحد الأقصى 400 مناوبة في المسودة؛ قلّل المسودة قبل النسخ.'); return; }
      if (await confirmDialog({ title: 'نسخ من الأسبوع السابق', message: `اقتراح ${proposed.length} مناوبة في المسودة، مع استثناء التكرار التلقائي والمناوبات المطابقة والأيام الماضية؟`, confirmLabel: 'نسخ إلى المسودة' })) {
        setDraftRows(items => [...items, ...proposed]);
        setNotice(`أُضيفت ${proposed.length} مناوبة مقترحة فقط. احفظ المسودة للتحقق من التعارضات.`);
      }
    } catch (reason) { setError(errorMessage(reason)); } finally { setBusy(false); }
  }
  if (!station) return <p className={panel}>لا توجد محطة متاحة لإدارة دوام هذا القسم.</p>;
  return <section data-midone-workspace="roster" aria-labelledby="roster-center-title" className="min-w-0 space-y-4">
    <header className="midone-roster-heading flex min-w-0 flex-wrap items-center justify-between gap-3">
      <div><h2 id="roster-center-title" className="flex items-center gap-2 text-lg font-bold"><CalendarDays size={21} className="text-blue-700" aria-hidden="true" />مركز دوام القسم</h2><p className="text-sm text-slate-600">{departmentName} · {station.name} · توقيت <bdi>{zone}</bdi></p></div>
      {onOpenRecurring && <button type="button" className={rosterButton} disabled={busy} onClick={() => void move(onOpenRecurring)}>الورديات والخطط المتكررة</button>}
    </header>
    <div className={panel + ' grid gap-3 lg:grid-cols-[minmax(9rem,1fr)_minmax(0,2fr)]'}>
      <label className={rosterLabel}>محطة الدوام<select className={rosterInput} disabled={busy} value={stationId} onChange={event => { const id = event.target.value; void move(() => { if (onStationChange) onStationChange(id); else setStationChoice(id); }); }}>{stations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <div className="min-w-0 space-y-2"><FilterTabs label="فترة مركز الدوام" tabs={[...periods]} active={calendar.period} onChange={value => void move(() => calendar.setPeriod(value))} />
        <div role="group" aria-label="التنقل بين فترات مركز الدوام" className="flex min-w-0 flex-wrap items-center gap-2"><button type="button" className={rosterButton} disabled={busy} aria-label="الفترة السابقة" onClick={() => void move(() => calendar.move(-1))}><ChevronRight size={18} /></button><span aria-live="polite" className="min-w-0 flex-1 text-center font-bold text-sm">{arabicDate(from)}{from !== to && ' – ' + arabicDate(to)}</span><button type="button" className={rosterButton} disabled={busy} aria-label="الفترة التالية" onClick={() => void move(() => calendar.move(1))}><ChevronLeft size={18} /></button><button type="button" disabled={busy} className={rosterButton} onClick={() => void move(calendar.reset)}>الفترة الحالية</button></div></div>
    </div>
    {!isOnline && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">إدارة المسودات والنشر تحتاج اتصالاً بالخادم. جدول دوامي المحفوظ متاح في صفحة «دوامي».</p>}
    {error && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"><span className="min-w-0 grow break-words">{error}</span><button type="button" className={rosterButton} disabled={!isOnline || busy} onClick={() => void move(() => setGeneration(value => value + 1))}><RefreshCw size={15} />تحديث من الخادم</button></div>}
    {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
    {!data && isOnline && !error && <p role="status" className="animate-pulse rounded-xl border border-slate-200 bg-slate-50 p-6 text-sm">جارٍ تحميل بيانات دوام القسم…</p>}
    {data && policy && <>
      <FilterTabs label="أقسام مركز الدوام" tabs={data.canManagePolicy ? tabs : tabs.filter(item => item.id !== 'requests')} active={!data.canManagePolicy && tab === 'requests' ? 'planner' : tab} onChange={value => void move(() => setTab(value))} />
      {tab === 'planner' && <><div className="flex min-w-0 flex-wrap items-end justify-between gap-2 rounded-lg bg-slate-50 p-3"><span className={rosterLabel + ' min-w-0 max-w-xs flex-1'}><UserNameSelect caption="عرض مناوبات الموظف" className={rosterInput} value={filterEmployee} onChange={event => setFilterEmployee(event.target.value)}><option value="">جميع الموظفين</option>{data.members.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</UserNameSelect></span><p className="text-xs text-slate-600">تصفية العرض فقط؛ الحفظ والنشر يشملان المسودة كاملة.</p></div><div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className={panel + ' space-y-3'}>
          <header className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-bold">مسودة مناوبات الفترة</h3><p className="text-sm text-slate-600">إضافات مقترحة فقط؛ لن تُحذف المناوبات المنشورة أو يُغيّر توجيه الطلبات قبل النشر.</p></div>{draft?.status === 'DRAFT' && <span className="rounded-lg bg-amber-50 px-2 py-1 text-xs font-bold text-amber-900">مسودة محفوظة · {draft.revision}</span>}{draft?.status === 'PUBLISHED' && <span className="rounded-lg bg-emerald-50 px-2 py-1 text-xs font-bold text-emerald-800">نُشرت المسودة السابقة</span>}</header>
          {draft?.savedAt && <p className="text-xs text-slate-600">آخر حفظ: <time dateTime={draft.savedAt}>{new Date(draft.savedAt).toLocaleString('ar', { dateStyle: 'short', timeStyle: 'short', timeZone: zone })}</time>{draft.savedBy && ' · ' + draft.savedBy}</p>}
          {draft?.publishedAt && <p className="text-xs text-slate-600">آخر نشر: <time dateTime={draft.publishedAt}>{new Date(draft.publishedAt).toLocaleString('ar', { dateStyle: 'short', timeStyle: 'short', timeZone: zone })}</time>{draft.publishedBy && ' · ' + draft.publishedBy}{draft.status === 'PUBLISHED' && draft.eventName && ' · ' + draft.eventName}</p>}
          <label className={rosterLabel}>اسم الجدول الخاص (اختياري)<input className={rosterInput} maxLength={120} placeholder="مثل تغطية خاصة أو مناسبة" value={eventName} disabled={busy || !isOnline} onChange={event => setEventName(event.target.value)} /></label>
          <ShiftRows rows={filterEmployee ? draftRows.filter(item => item.userId === filterEmployee) : draftRows} empty={filterEmployee ? 'لا مناوبات لهذا الموظف في المسودة.' : 'أضف مناوبة جديدة أو جدولًا خاصًا دون المساس بالدوام الحالي.'} remove={busy || !isOnline ? undefined : id => setDraftRows(items => items.filter(item => item.id !== id))} />
          {!adding && <div className="flex flex-wrap gap-2"><button className={rosterButton} type="button" disabled={busy || !isOnline || !availableDates.length} onClick={() => { setAdding(true); setBulk(false); setRow(makeRow(availableDates[0])); }}><Plus size={16} />إضافة مناوبة إلى المسودة</button><button className={rosterButton} type="button" disabled={busy || !isOnline || !availableDates.length} onClick={() => { setAdding(true); setBulk(true); setBulkDates([]); setBulkEmployees([]); setEmployeeSearch(''); setRow(makeRow(availableDates[0])); }}><Plus size={16} />إضافة جماعية</button>{calendar.period === 'week' && <button className={rosterButton} type="button" disabled={busy || !isOnline || !availableDates.length} onClick={() => void copyPreviousWeek()}><Copy size={16} />نسخ الأسبوع السابق للمسودة</button>}</div>}
          {adding && <form className="space-y-3 border-t border-slate-200 pt-3" onSubmit={event => { event.preventDefault(); add(); }}>
            <fieldset disabled={busy || !isOnline} className="grid min-w-0 gap-2 sm:grid-cols-2"><legend className="font-bold">{bulk ? 'توزيع مناوبات جماعي' : 'تفاصيل المناوبة الجديدة'}</legend>
              {bulk ? <><fieldset className="min-w-0 space-y-2 sm:col-span-2"><legend className="text-sm font-bold">الموظفون ({bulkEmployees.length})</legend><label className={rosterLabel}>بحث الموظفين<input className={rosterInput} type="search" value={employeeSearch} onChange={event => setEmployeeSearch(event.target.value)}/></label><div className="grid max-h-48 gap-1 overflow-y-auto rounded-lg border border-slate-200 p-2 sm:grid-cols-2">{data.members.filter(item => item.name.toLocaleLowerCase('ar').includes(employeeSearch.toLocaleLowerCase('ar'))).map(item => <label key={item.id} className="inline-flex min-h-11 min-w-0 items-center gap-2 break-words text-sm"><input type="checkbox" checked={bulkEmployees.includes(item.id)} onChange={event => setBulkEmployees(ids => event.target.checked ? [...ids,item.id] : ids.filter(id => id !== item.id))}/>{item.name}</label>)}</div></fieldset><fieldset className="min-w-0 space-y-2 sm:col-span-2"><legend className="text-sm font-bold">أيام المناوبات ({bulkDates.length})</legend><div className="flex flex-wrap gap-2"><button type="button" className={rosterButton} onClick={() => setBulkDates(availableDates.filter(date => policy.workingDays.includes(new Date(date+'T12:00:00Z').getUTCDay())))}>اختيار أيام العمل</button><button type="button" className={rosterButton} onClick={() => setBulkDates([])}>إلغاء الاختيار</button></div><div className="grid max-h-56 gap-1 overflow-y-auto rounded-lg border border-slate-200 p-2 sm:grid-cols-3">{availableDates.map(date => <label key={date} className="inline-flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={bulkDates.includes(date)} onChange={event => setBulkDates(dates => event.target.checked ? [...dates,date] : dates.filter(item => item !== date))}/>{arabicDate(date)}</label>)}</div></fieldset></> : <>
              <span className={rosterLabel}><UserNameSelect caption="الموظف" className={rosterInput} required value={row.userId} onChange={event => setRow({ ...row, userId: event.target.value })}><option value="">اختر الموظف</option>{data.members.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</UserNameSelect></span>
              <label className={rosterLabel}>اليوم<GregorianDateField required type="date" dir="ltr" min={from < calendar.today ? calendar.today : from} max={to} className={rosterInput} value={row.date} onChange={event => setRow({ ...row, date: event.target.value })} /></label></>}
              <label className={rosterLabel}>قالب وردية<select className={rosterInput} defaultValue="" onChange={event => { const item = SHIFTS.find(shift => shift.id === event.target.value); const custom = data.shiftTypes.find(shift => shift.id === event.target.value && !shift.archived); if (item) setRow({ ...row, label: item.name, start: item.start, end: item.end }); else if (custom) setRow({ ...row, label: custom.label, start: custom.start, end: custom.end }); }}><option value="">أوقات مخصصة</option>{SHIFTS.map(shift => <option key={shift.id} value={shift.id}>{shift.name} · {shift.start} – {shift.end}</option>)}{data.shiftTypes.filter(shift=>!shift.archived).map(shift => <option key={shift.id} value={shift.id}>{shift.label} · {shift.start} – {shift.end}</option>)}</select></label>
              <label className={rosterLabel}>اسم الوردية<input required maxLength={80} className={rosterInput} value={row.label} onChange={event => setRow({ ...row, label: event.target.value })} /></label>
              <label className={rosterLabel}>البداية<input required dir="ltr" type="time" className={rosterInput} value={row.start} onChange={event => setRow({ ...row, start: event.target.value })} /></label>
              <label className={rosterLabel}>النهاية<input required dir="ltr" type="time" className={rosterInput} value={row.end} onChange={event => setRow({ ...row, end: event.target.value })} /></label>
              <label className="inline-flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={row.isLead} onChange={event => setRow({ ...row, isLead: event.target.checked })}/>مسؤول الوردية</label>
              {row.end < row.start && <p className="text-sm text-slate-600">تنتهي الوردية في اليوم التالي.</p>}
            </fieldset><div className="flex flex-wrap gap-2"><button className={rosterPrimary} type="submit" disabled={busy || !isOnline}>{bulk ? `إضافة ${bulkEmployees.length * bulkDates.length} مناوبة مقترحة` : 'إضافة للمسودة'}</button><button className={rosterButton} type="button" onClick={() => { setAdding(false); setBulk(false); }}>إلغاء</button></div>
          </form>}
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3"><button className={rosterButton} disabled={!draftDirty || adding || busy || !isOnline} type="button" onClick={() => void mutate('/draft', 'PUT', { ...scope, revision: draft?.revision ?? 0, entries: draftRows.map(draftEntryForWrite), eventName: eventName.trim() || undefined }, 'حُفظت المسودة وعادت من الخادم؛ راجع التعارضات قبل النشر.')}>حفظ مسودة</button>
            <button className={rosterPrimary} disabled={!!publishBlock} type="button" onClick={async () => { if (await confirmDialog({ title: 'نشر مناوبات القسم', message: `إضافة ${draftRows.length} مناوبة من المسودة إلى الجدول المنشور في ${departmentName} · ${station.name}؟`, confirmLabel: 'نشر المناوبات', focusCancel: true })) await mutate('/publish', 'POST', { ...scope, revision: draft?.revision }, 'أكد الخادم النشر وتم تحديث الجدول.'); }}><ClipboardCheck size={16} />نشر المناوبات</button>
            {draftDirty && !adding && <button type="button" className={rosterButton} disabled={busy} onClick={() => { setDraftRows([...savedRows]); setEventName(savedName); }}>استعادة المسودة المحفوظة</button>}</div>
          <p className="text-sm text-slate-600" role="status">{publishBlock || 'المسودة جاهزة للنشر بعد تحقق الخادم؛ ستُضاف إلى جدول الدوام المنشور بعد تأكيدك.'}</p>
          {data.conflicts.length > 0 && <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"><h4 className="font-bold">تعارضات تمنع نشر المسودة</h4>{draftDirty && <p className="mt-1 text-xs">آخر مسودة محفوظة؛ احفظ التعديلات لإعادة التحقق.</p>}<ul className="mt-2 list-disc space-y-1 ps-5">{data.conflicts.map((item, index) => <li key={item.entryId + ':' + index}>{item.message}</li>)}</ul></div>}
        </div>
        <div className={panel}><h3 className="font-bold">الجدول المنشور</h3><p className="text-sm text-slate-600">هذا الجدول الفعلي المخطط، وليس سجل الحضور.</p><ShiftRows rows={filterEmployee ? data.entries.filter(item => item.userId === filterEmployee) : data.entries} empty="لا مناوبات منشورة في العرض المحدد." /></div>
      </div></>}
      {tab === 'policy' && <form className={panel + ' space-y-4'} onSubmit={event => { event.preventDefault(); void mutate('/policy', 'PUT', { stationId, departmentId, policy }, 'أكد الخادم حفظ سياسة الدوام.'); }}>
        <h3 className="font-bold">سياسة تخطيط القسم</h3><p className="text-sm text-slate-600">حدّد نموذج العمل والتغطية. تبقى الورديات المتكررة وإسناد الموظفين ضمن محرر الخطط الحالي.</p><p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{policy.mode === 'fixed' ? 'دوام ثابت: اضبط أيام العمل والوردية المتكررة في محرر الخطط.' : policy.mode === 'rotational' ? 'دوام دوري: حدّد فاصل التكرار وأيام الورديات في محرر الخطط.' : policy.mode === 'flex' ? 'دوام مرن: اختر ساعات الموظف وتاريخها في المسودة، وراجع التغطية قبل النشر.' : 'حسب التكليف: أنشئ مناوبة لفترة عمل محددة أو حدث خاص في المسودة.'}</p>
        <fieldset disabled={busy || !isOnline || !data.canManagePolicy} className="space-y-3"><legend className="text-sm font-semibold">نوع الدوام</legend><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{modes.map(mode => <label key={mode.id} className={'flex min-h-11 items-center gap-2 rounded-lg border p-3 text-sm font-semibold ' + (policy.mode === mode.id ? 'border-blue-400 bg-blue-50 text-blue-900' : 'border-slate-200')}><input type="radio" name="roster-mode" checked={policy.mode === mode.id} onChange={() => setPolicy({ ...policy, mode: mode.id })}/>{mode.label}</label>)}</div>
          <fieldset className="space-y-2"><legend className="font-semibold text-sm">أيام العمل والراحة</legend><div className="flex flex-wrap gap-2">{rosterDays.map((day, index) => <label key={day} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm"><input type="checkbox" checked={policy.workingDays.includes(index)} onChange={event => { const work = event.target.checked ? [...policy.workingDays, index] : policy.workingDays.filter(value => value !== index); setPolicy({ ...policy, workingDays: work.sort((a,b)=>a-b), restDays: rosterDays.map((_,i)=>i).filter(i => !work.includes(i)) }); }}/>{day}</label>)}</div><p className="text-xs text-slate-600">غير المحددة هي أيام الراحة؛ لا تنشئ هذه السياسة ورديات تلقائيًا.</p></fieldset>
          <label className={rosterLabel + ' max-w-xs'}>الحد الأدنى للتغطية اليومية<input className={rosterInput} type="number" required min={0} max={100} value={policy.minCoverage} onChange={event => setPolicy({ ...policy, minCoverage: Number(event.target.value) })}/></label>
          <fieldset className="space-y-2"><legend className="text-sm font-semibold">الحد الأدنى حسب الوردية (اختياري)</legend><p className="text-xs text-slate-600">اترك الحقل فارغًا لاعتماد الحد العام. حد كل وردية يُحسب خلال ساعاتها لا بمجرد عدد الأسماء.</p><div className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-3">{(data.shiftTypes.some(shift=>!shift.archived) ? data.shiftTypes.filter(shift=>!shift.archived).map(shift => ({ id:shift.id,label:shift.label,start:shift.start,end:shift.end })) : SHIFTS.map(shift => ({ id:shift.id,label:shift.name,start:shift.start,end:shift.end }))).map(shift => <label key={shift.id} className={rosterLabel}>{shift.label}<span className="text-xs text-slate-600"><bdi dir="ltr">{shift.start} – {shift.end}</bdi></span><input className={rosterInput} type="number" min={0} max={100} placeholder={String(policy.minCoverage)} value={policy.minCoverageByShift?.[shift.id] ?? ''} onChange={event => { const values = { ...policy.minCoverageByShift }; if (event.target.value === '') delete values[shift.id]; else values[shift.id] = Number(event.target.value); setPolicy({ ...policy, minCoverageByShift: values }); }}/></label>)}</div></fieldset>
          <fieldset className="grid gap-2"><legend className="font-semibold text-sm">طلبات تعديل المناوبات</legend><label className="flex items-center min-h-11 gap-2 text-sm"><input type="checkbox" checked={policy.allowScheduleRequests??false} onChange={e=>setPolicy({...policy,allowScheduleRequests:e.target.checked})}/>السماح بطلب تعديل مناوبة منشورة</label>{policy.allowScheduleRequests&&<label className={rosterLabel}>مسار المراجعة<select className={rosterInput} value={policy.scheduleRequestApproval??'MANAGER'} onChange={e=>setPolicy({...policy,scheduleRequestApproval:e.target.value as RosterCenterPolicy['scheduleRequestApproval']})}><option value="MANAGER">مدير القسم</option><option value="HR">الموارد البشرية</option><option value="BOTH">المدير ثم الموارد البشرية</option></select><span className="text-xs text-slate-600">قبول الطلب لا ينشر تغييرًا؛ تبقى خطوة التعديل والنشر مستقلة.</span></label>}</fieldset>
          <label className={rosterLabel}>الحد الأدنى للراحة بين المناوبتين (دقيقة)<input className={rosterInput} type="number" min={0} max={1440} value={policy.minRestMinutes??0} onChange={event=>setPolicy({...policy,minRestMinutes:Number(event.target.value)})}/><span className="text-xs text-slate-600">صفر يعني عدم فرض حد للراحة في مركز الدوام؛ لا يُستنتج حد قانوني تلقائيًا.</span></label>
          <fieldset className="space-y-2"><legend className="font-semibold text-sm">التغطية حسب المهارة</legend><p className="text-xs text-slate-600">أدخل اسم المهارة المطابق للملف المهني. تظهر الفجوة أو عدم المعرفة دون افتراض مهارة للموظف.</p>
            {(policy.minCoverageBySkill??[]).map((requirement,index)=><div key={index} className="grid min-w-0 gap-2 rounded-lg border border-slate-200 p-2 sm:grid-cols-2"><label className={rosterLabel}>الوردية<select className={rosterInput} value={requirement.shiftId} onChange={e=>setPolicy({...policy,minCoverageBySkill:policy.minCoverageBySkill?.map((r,i)=>i===index?{...r,shiftId:e.target.value}:r)})}>{(data.shiftTypes.some(s=>!s.archived)?data.shiftTypes.filter(s=>!s.archived).map(s=>({id:s.id,label:s.label})):SHIFTS.map(s=>({id:s.id,label:s.name}))).map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label><label className={rosterLabel}>المهارة<input className={rosterInput} required value={requirement.skill} maxLength={100} onChange={e=>setPolicy({...policy,minCoverageBySkill:policy.minCoverageBySkill?.map((r,i)=>i===index?{...r,skill:e.target.value}:r)})}/></label><label className={rosterLabel}>الحد الأدنى<input className={rosterInput} type="number" min={1} max={100} value={requirement.minimum} onChange={e=>setPolicy({...policy,minCoverageBySkill:policy.minCoverageBySkill?.map((r,i)=>i===index?{...r,minimum:Number(e.target.value)}:r)})}/></label><button className={rosterButton} type="button" onClick={()=>setPolicy({...policy,minCoverageBySkill:policy.minCoverageBySkill?.filter((_,i)=>i!==index)})}>إزالة من المسودة</button></div>)}
            <button className={rosterButton} type="button" disabled={(policy.minCoverageBySkill?.length??0)>=30} onClick={()=>setPolicy({...policy,minCoverageBySkill:[...policy.minCoverageBySkill??[],{shiftId:data.shiftTypes.find(s=>!s.archived)?.id??SHIFTS[0].id,skill:'',minimum:1}]})}>إضافة متطلب مهارة</button>
          </fieldset>
          {data.canManagePolicy && <fieldset className="space-y-2"><legend className="font-semibold text-sm">تفويض إدارة الدوام في النطاق المحدد</legend><p className="text-xs text-slate-600">اختر موظفين للإشراف على مركز دوام القسم والمحطة فقط.</p><div className="grid max-h-56 gap-1 overflow-y-auto rounded-lg border border-slate-200 p-2 sm:grid-cols-2">{data.members.map(item => <label key={item.id} className="inline-flex min-h-11 min-w-0 items-center gap-2 break-words text-sm"><input type="checkbox" checked={policy.delegateUserIds.includes(item.id)} onChange={event => setPolicy({ ...policy, delegateUserIds: event.target.checked ? [...policy.delegateUserIds, item.id] : policy.delegateUserIds.filter(id => id !== item.id) })}/>{item.name}</label>)}</div></fieldset>}
        </fieldset>{!data.canManagePolicy && <p className="text-sm text-slate-600">هذه السياسة للقراءة فقط ضمن صلاحيتك.</p>}<button type="submit" className={rosterPrimary} disabled={!data.canManagePolicy || !policyDirty || busy || !isOnline}>حفظ سياسة الدوام</button>{policyDirty && <button type="button" className={rosterButton + ' ms-2'} disabled={busy} onClick={() => setPolicy(data.policy)}>إلغاء التغييرات</button>}
      </form>}
      {tab === 'coverage' && <div className="grid min-w-0 items-start gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"><section className={panel + ' space-y-3 xl:col-span-2'} aria-label="تقرير الدوام المخطط"><h3 className="font-bold">تقرير الفترة · البيانات المتاحة</h3><dl className="grid gap-3 divide-y divide-slate-200 sm:grid-cols-3 sm:divide-y-0 sm:divide-x"><div className="p-2"><dt className="text-sm text-slate-600">ساعات الدوام المخططة المنشورة</dt><dd className="text-xl font-bold tabular-nums">{data.report.plannedHours}</dd></div><div className="p-2"><dt className="text-sm text-slate-600">ساعات الحضور الفعلية</dt><dd className="font-semibold">{data.report.actualHours ?? 'لا بيانات حضور موثقة'}</dd></div><div className="p-2"><dt className="text-sm text-slate-600">الإنجازات الموثقة</dt><dd className="text-lg font-bold tabular-nums">{(achievements?.key === key ? achievements.count : data.report.achievementCount) ?? 'غير متاح'}</dd></div></dl></section>
        {hasSavedDraft && <p role="status" className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700 xl:col-span-2">
          {forecast ? 'التوقعات أدناه مبنية على المسودة المحفوظة فقط، ولا تغيّر الجدول المنشور أو دوام الموظف قبل النشر.'
            : data.conflicts.length ? 'لا توقع صالح للنشر بسبب تعارضات المسودة.'
            : 'لا توقع صالح للنشر حاليًا؛ حدّث البيانات وراجع المسودة المحفوظة.'}
        </p>}
        <section className={panel + ' min-w-0 space-y-3'} aria-label="التغطية اليومية المنشورة">
          <h3 className="font-bold">التغطية اليومية والإجازات المعتمدة</h3>
          <p className="text-sm text-slate-600">عدد الموظفين المتاحين في الجدول المنشور بعد الإجازات المعتمدة، وليس تأكيد حضور.</p>
          {data.coverage.length ? <ul className="divide-y divide-slate-200">{data.coverage.map(item => <li key={item.date} className="min-w-0 space-y-2 py-3">
            <time dateTime={item.date} className="font-semibold">{arabicDate(item.date)}</time>
            <CoverageCounts published={item} forecast={dailyForecast.get(item.date)} />
          </li>)}</ul> : <p className="text-sm text-slate-600">لا أيام عمل في هذه الفترة بحسب السياسة المحددة.</p>}
        </section>
        <section className={panel + ' min-w-0 space-y-3'} aria-label="تغطية فترات الورديات">
          <h3 className="font-bold">التغطية حسب الوردية</h3>
          <p className="text-sm text-slate-600">أدنى تغطية متزامنة في الجدول المنشور خلال كل فترة بعد الإجازات المعتمدة؛ ليست تسجيل حضور.</p>
          {data.periodCoverage.length ? <ul className="divide-y divide-slate-200">{data.periodCoverage.map(item => <li key={item.date + ':' + item.shiftId} className="grid min-w-0 gap-2 py-3 lg:grid-cols-[minmax(8rem,1fr)_minmax(0,2fr)]">
            <div className="min-w-0"><strong className="break-words">{item.label}</strong><p className="flex flex-wrap gap-2 text-xs text-slate-600"><time dateTime={item.date}>{arabicDate(item.date)}</time><bdi dir="ltr">{item.start} – {item.end}</bdi>{item.end < item.start && <span>حتى اليوم التالي</span>}</p></div>
            <CoverageCounts published={item} forecast={periodForecast.get(item.date + ':' + item.shiftId)} />
            {item.skills?.length?<div className="grid gap-2 lg:col-span-2">{item.skills.map(skill=>{const preview=periodForecast.get(item.date+':'+item.shiftId)?.skills?.find(r=>r.skill===skill.skill);const status=(value:typeof skill)=>value.status==='met'?'مستوفى':value.status==='gap'?'فجوة مؤكدة':'غير معلوم';return <div key={skill.skill} className="rounded-lg border border-slate-200 px-3 py-2 text-sm"><strong>{skill.skill}</strong> · الحد {skill.minimum}<div className="flex flex-wrap gap-x-4"><span>منشور: {skill.confirmed} مؤكد · {status(skill)}</span>{preview&&<span>بعد النشر: {preview.confirmed} مؤكد · {status(preview)}</span>}</div></div>})}</div>:null}

          </li>)}</ul> : <p className="text-sm text-slate-600">لا فترات عمل محددة في النطاق.</p>}
        </section>
      </div>}
      {tab === 'requests' && data.canManagePolicy && <RosterAdjustmentPanel userId={viewerId} from={from} to={to} online={isOnline} scope={{stationId,departmentId}}/>}
      {tab === 'requests' && data.canManagePolicy && <RosterSwapList rows={data.swaps} manager userId={viewerId} online={isOnline} onChanged={() => setGeneration(value => value + 1)} onOpenDate={date => void move(() => { calendar.setDate(date); calendar.setPeriod('day'); setTab('planner'); })} />}
    </>}
  </section>;
}
