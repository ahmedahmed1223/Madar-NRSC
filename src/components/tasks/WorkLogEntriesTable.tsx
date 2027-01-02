import { GregorianDateField } from '../common/GregorianDateReadback';
import { SkeletonRows } from '../common/SkeletonRows';
import { keepAssistantClear } from '../aiWorkspace/useLauncherClearance';
import { SearchableSelect } from '../common/SearchableSelect';
import { SelectionCheckbox } from '../common/SelectionCheckbox';
import { confirmDialog } from '../../services/dialogs';
import { TableColumnFilter } from '../common/TableColumnFilter';
import { SizedTable, TableSizeGrip } from '../common/SizedTable';
import { useEffect, useEffectEvent, useId, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, ClipboardCheck, Eye, Link2, Pencil, Search, SlidersHorizontal, Trash2 } from 'lucide-react';
import { addDaysIso, arabicDate } from '../../shared/dates';
import { appLocale } from '../../shared/dateFormat';
import { stationWall } from '../../shared/stationTime';
import type { CompletedWorkLogItem } from '../../shared/workLogCompletedWork';
import type { RecordEntry } from './WorkLogPanel';
import type { workLogActions } from './workLogActions';
import { WORK_LOG_ROW_LABELS, WORK_LOG_SEARCH_LIMIT, moveWorkLogMonth, workLogClock, workLogPeriodBounds,
  type WorkLogPage, type WorkLogPageSize, type WorkLogPeriod, type WorkLogSort } from '../../shared/workLogListFilters';
import { apiFetch, ApiError } from '../../services/http';
import { WorkLogPagination } from './WorkLogPagination';
import { WorkLogTimeFields } from './WorkLogTimeFields';
import { WorkLogDuplicateDialog } from './WorkLogDuplicateDialog';
import { WorkLogDuplicateAction } from './WorkLogDuplicateAction';
import { FilterTabs } from '../common/FilterTabs';
import { ChangingCount } from '../common/ChangingCount';

type Period = WorkLogPeriod;
type Kind = 'manual' | 'task' | 'productionCard' | 'cgBulletin' | 'cgDaily';
type Status = RecordEntry['status'] | 'completed';

type Row = {
  key: string;
  title: string;
  subtitle?: string;
  workDate: string;
  activityAt?: string;
  kind: Kind;
  status: Status;
  linkable?: boolean;
  reviewSource?: CompletedWorkLogItem['source'];
} & ({ entry: RecordEntry; completion?: never } | { entry?: never; completion: CompletedWorkLogItem } | { entry?: never; completion?: never });

const sourceTones: Record<Kind, string> = {
  manual: 'bg-slate-100 text-slate-700', task: 'bg-blue-50 text-blue-800',
  productionCard: 'bg-violet-50 text-violet-800', cgBulletin: 'bg-sky-50 text-sky-800', cgDaily: 'bg-sky-50 text-sky-800',
};
const statuses: Record<Status, { label: string; tone: string }> = {
  recorded: { label: 'مسجّل', tone: 'bg-slate-100 text-slate-700' },
  pending: { label: 'بانتظار الاعتماد', tone: 'bg-amber-50 text-amber-800' },
  approved: { label: 'معتمد', tone: 'bg-emerald-50 text-emerald-800' },
  returned: { label: 'معاد للتعديل', tone: 'bg-rose-50 text-rose-800' },
  completed: { label: 'منجز', tone: 'bg-emerald-50 text-emerald-800' },
};
const periods = [{ id: 'day', label: 'اليوم' }, { id: 'week', label: 'الأسبوع' },
  { id: 'month', label: 'الشهر' }, { id: 'custom', label: 'فترة مخصصة' }, { id: 'all', label: 'الكل' }] satisfies { id: Period; label: string }[];
const control = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 text-slate-900';
const button = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const iconAction = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-blue-800 hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-blue-600';
const wide = 'hidden px-3 py-3 lg:table-cell';
const pill = 'inline-block rounded-lg px-2 py-1 text-xs font-semibold';

type WorkLogRows = { items: Row[]; pagination: WorkLogPage; pending: number; hasPhotography: boolean; delegated?: boolean };
type GroupOptions = { departments: { id: string; name: string }[]; employees: { id: string; name: string }[];
  stations: { id: string; name: string }[] };
const emptyGroups = { departmentId: '', employeeId: '', stationId: '' };
const desktopColumns = '(min-width: 64rem)';
const desktopWorkLogLayout = () => window.matchMedia(desktopColumns).matches;
function subscribeToWorkLogLayout(update: () => void) {
  const layout = window.matchMedia(desktopColumns);
  layout.addEventListener('change', update);
  return () => layout.removeEventListener('change', update);
}

export function WorkLogEntriesTable({ employeeId, groups, refreshVersion, showReviewFilter, date, onDateChange, zone, reportRange, delegated, onScopeChanged,
  originalPath, linkedWork, onOpenLink, renderDetails, onEdit, onDelete, onDeleteMany, busy, bulkDisabled, actions, initialEntryId, rights, onDuplicateResolved }: {
  employeeId?: string;
  reportRange?: { from: string; to: string; reset: (all: boolean) => void };
  initialEntryId?: string | null;
  groups?: GroupOptions;
  refreshVersion: number;
  showReviewFilter: boolean;
  delegated?: boolean;
  onScopeChanged?: (resetGroups: boolean) => void;
  date: string;
  zone: string;
  onDateChange: (date: string) => void;
  originalPath: (source: CompletedWorkLogItem['source']) => string | undefined;
  linkedWork: (entry: RecordEntry) => { path: string; label: string } | undefined;
  onOpenLink: (path: string) => void;
  renderDetails: (entry: RecordEntry) => ReactNode;
  rights: ReturnType<typeof workLogActions>;
  onDuplicateResolved: (success: string) => void;
  onEdit: (entry: RecordEntry) => void;
  onDelete: (entry: RecordEntry, title: string) => void;
  onDeleteMany: (entries: RecordEntry[]) => Promise<void>;
  busy: boolean;
  bulkDisabled?: boolean;
  actions?: ReactNode;
}) {
  const [period, setPeriod] = useState<Period>('week');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [source, setSource] = useState<Kind | ''>('');
  const [status, setStatus] = useState<Status | ''>('');
  const [photographyOnly, setPhotographyOnly] = useState(false);
  const [ownReview, setOwnReview] = useState(false);
  const groupFilterId = useId();
  const [groupsFilter, setGroupsFilter] = useState(emptyGroups);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<WorkLogSort>('recent');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [time, setTime] = useState({ timeFrom: '', timeTo: '' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<WorkLogPageSize>(25);
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(() => initialEntryId ? 'entry:' + initialEntryId : null);
  useEffect(() => { setExpanded(initialEntryId ? 'entry:' + initialEntryId : null); }, [initialEntryId]);
  const desktopLayout = useSyncExternalStore(subscribeToWorkLogLayout, desktopWorkLogLayout, () => false);
  const bounds = initialEntryId ? undefined : workLogPeriodBounds(date, period);
  const range = reportRange ? { from: reportRange.from, to: reportRange.to } : period === 'custom' ? custom : bounds;
  useEffect(() => {
    if (reportRange) { setPage(1); setExpanded(null); }
  }, [reportRange?.from, reportRange?.to]);
  const invalidRange = (range?.from && range.to && range.from > range.to) ||
    (time.timeFrom && time.timeTo && time.timeFrom > time.timeTo);
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize), sort,
    view: showReviewFilter ? 'reports' : 'personal' });
  for (const [key, value] of Object.entries({ ...range, ...time, kind: source, status, q: query.trim(),
    photography: photographyOnly ? '1' : '', review: ownReview ? '1' : '', ...groupsFilter,
    employeeId: showReviewFilter ? groupsFilter.employeeId : employeeId })) {
    if (value) params.set(key, value);
  }
  if (initialEntryId) {
    for (const key of [...params.keys()]) if (key !== 'view') params.delete(key);
    params.set('entryId', initialEntryId);
  }
  const request = params.toString();
  const listKey = new URLSearchParams(request);
  listKey.delete('page'); listKey.delete('pageSize');
  const filterKey = listKey.toString();
  const [result, setResult] = useState<{ request: string; filterKey: string; refreshVersion: number; data?: WorkLogRows; error?: string }>();
  const invalidateScope = useEffectEvent((resetGroups: boolean) => {
    setResult(undefined);
    onScopeChanged?.(resetGroups);
  });
  useEffect(() => {
    if (invalidRange || (!showReviewFilter && !employeeId)) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void apiFetch<WorkLogRows>('/api/v1/work-log/rows?' + request, { signal: controller.signal })
        .then(data => {
          if (controller.signal.aborted) return;
          if (showReviewFilter && delegated !== undefined && data.delegated !== undefined && delegated !== data.delegated) {
            invalidateScope(false);
            return;
          }
          setResult({ request, filterKey, refreshVersion, data });
        })
        .catch(error => {
          if (controller.signal.aborted) return;
          if (showReviewFilter && delegated !== undefined && error instanceof ApiError && error.status === 403) {
            invalidateScope(['departmentId','stationId','employeeId'].some(key => params.has(key)));
            return;
          }
          setResult({ request, filterKey, refreshVersion, error: error instanceof Error ? error.message : 'تعذّر تحميل سجل العمل.' });
        });
    }, result?.request === request && result.refreshVersion !== refreshVersion ? 0 : 160);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [request, filterKey, refreshVersion, retry, invalidRange, employeeId, showReviewFilter, delegated]);
  const canQuery = Boolean(showReviewFilter || employeeId);
  const current = !invalidRange && canQuery && result?.request === request && result.refreshVersion === refreshVersion ? result : undefined;
  const pageData = !invalidRange && canQuery && result?.filterKey === filterKey && result.refreshVersion === refreshVersion ? result.data : undefined;
  const pageRows = pageData?.items ?? [];
  const [selection, setSelection] = useState<{ scope: string; keys: string[] }>();
  const [deleting, setDeleting] = useState(false);
  const [duplicate, setDuplicate] = useState<{ entry: RecordEntry; title: string }>();
  const scope = request + '|' + refreshVersion;
  const selected = selection?.scope === scope ? selection.keys : [];
  const eligible = current?.data?.items.flatMap(row => row.entry?.canChange && row.entry.version !== undefined ? [row.entry] : []) ?? [];
  const targets = eligible.filter(entry => selected.includes(entry.id));
  const select = (keys: string[]) => setSelection(keys.length ? { scope, keys } : undefined);
  const selectionBusy = busy || bulkDisabled || deleting || !current?.data;
  const deleteSelected = async () => {
    if (selectionBusy || !targets.length) return;
    setDeleting(true);
    try {
      if (!await confirmDialog({
        title: 'حذف الإنجازات المحددة', message: 'حذف ' + targets.length + ' من الإنجازات المسجّلة في هذه الصفحة؟',
        confirmLabel: 'حذف الإنجازات', danger: true, focusCancel: true,
      })) return;
      await onDeleteMany(targets);
      setSelection(undefined);
    } finally { setDeleting(false); }
  };

  const pending = result?.data?.pending ?? 0;
  const hasPhotography = result?.data?.hasPhotography ?? photographyOnly;
  const count = new Intl.NumberFormat(appLocale());
  const resetFilters = (all = false) => {
    setSource(''); setStatus(''); setQuery(''); setSort('recent'); setPhotographyOnly(false); setOwnReview(false); setGroupsFilter(emptyGroups);
    setTime({ timeFrom: '', timeTo: '' }); setCustom({ from: '', to: '' });
    setPeriod(all ? 'all' : 'week');
    if (reportRange) reportRange.reset(all);
    else onDateChange(stationWall(Date.now(), zone).date);
    setPage(1);
  };
  const shiftPeriod = (direction: -1 | 1) => {
    onDateChange(period === 'month' ? moveWorkLogMonth(date, direction) : addDaysIso(date, direction * (period === 'week' ? 7 : 1)));
    setPage(1);
  };

  const changePage = (next: number, size: WorkLogPageSize) => { setExpanded(null); setPage(next); setPageSize(size); };
  const statusOptions = Object.entries(statuses).map(([value, info]) => ({ value, label: info.label }));
  const changeStatus = (value: string) => {
    setStatus(value as Status | '');
    setOwnReview(false);
    setPage(1);
  };

  return <section ref={keepAssistantClear} className="midone-work-surface midone-log-entries min-w-0 rounded-xl border border-slate-200 bg-white" aria-labelledby="work-log-entries-title" aria-busy={canQuery && !invalidRange && !current}>
    <header className="grid gap-3 px-3 py-4 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="work-log-entries-title" className="text-base font-bold">
          {showReviewFilter ? 'الإنجازات المسجّلة' : 'الإنجازات السابقة'}
        </h2>
        {actions}
        {showReviewFilter && pending > 0 && <button type="button" aria-pressed={ownReview}
          className={ownReview ? 'min-h-11 rounded-lg border border-blue-200 bg-blue-50 px-3 font-semibold text-blue-700' : button}
          onClick={() => { resetFilters(true); setStatus('pending'); setOwnReview(true); }}>
          بانتظار اعتمادك · <ChangingCount className="inline-block" value={count.format(pending)} />
        </button>}
      </div>
      {!initialEntryId && <>
      {reportRange && <button type="button" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}
        className={button + ' text-start lg:hidden wrap-anywhere'}>
        {filtersOpen ? 'طي التصفية' : 'البحث والتصفية'} · {[query, source && WORK_LOG_ROW_LABELS[source], status && statuses[status].label,
          time.timeFrom, time.timeTo, photographyOnly && 'التصوير', Object.values(groupsFilter).some(Boolean) && 'نطاق مخصّص'].filter(Boolean).join(' · ') || 'كل الإنجازات'}
      </button>}
      <div className={!reportRange ? 'contents' : !filtersOpen ? 'hidden lg:grid lg:grid-cols-2 gap-2' : 'grid gap-2 lg:grid-cols-2'}>
      <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,12rem)]">
        <label className="grid min-w-0 gap-1 text-xs font-semibold">البحث في سجل العمل
          <span className="relative block min-w-0">
            <Search size={16} aria-hidden="true" className="pointer-events-none absolute start-3 top-3.5 text-slate-500" />
            <input type="search" className={control + ' ps-9'} value={query} maxLength={WORK_LOG_SEARCH_LIMIT} placeholder="عنوان أو موظف أو مرجع"
              onChange={event => { setQuery(event.target.value); setPage(1); }} />
          </span>
        </label>
        <label className="grid min-w-0 gap-1 text-xs font-semibold">ترتيب السجل
          <select className={control} value={sort} onChange={event => { setSort(event.target.value as WorkLogSort); setPage(1); }}>
            <option value="recent">الأحدث أولًا</option>
            <option value="oldest">الأقدم أولًا</option>
            <option value="title">حسب العنوان</option>
          </select>
        </label>
      </div>
      <div className={'grid min-w-0 gap-3 sm:grid-cols-2' + (reportRange ? '' : ' lg:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))]')}>
        {!reportRange && <div className="grid min-w-0 gap-2 sm:col-span-2 lg:col-span-1">
          <FilterTabs<Period> label="عرض سجل العمل" tabs={periods} active={period} onChange={next => { setPeriod(next); setPage(1); }} />
          {period === 'custom' && <div className="grid min-w-0 gap-2 sm:grid-cols-2">
            <label className="grid min-w-0 gap-1 text-xs font-semibold">بداية الفترة
              <GregorianDateField type="date" className={control} value={custom.from} max={custom.to || undefined}
                onChange={event => { setCustom({ ...custom, from: event.target.value }); setPage(1); }} />
            </label>
            <label className="grid min-w-0 gap-1 text-xs font-semibold">نهاية الفترة
              <GregorianDateField type="date" className={control} value={custom.to} min={custom.from || undefined}
                onChange={event => { setCustom({ ...custom, to: event.target.value }); setPage(1); }} />
            </label>
          </div>}
          {bounds && <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <button type="button" className={button + ' flex min-w-11 items-center justify-center px-0'} aria-label="الفترة السابقة" onClick={() => shiftPeriod(-1)}>
              <ChevronRight size={17} aria-hidden="true" />
            </button>
            <button type="button" className={button + ' flex min-w-11 items-center justify-center px-0'} aria-label="الفترة التالية" onClick={() => shiftPeriod(1)}>
              <ChevronLeft size={17} aria-hidden="true" />
            </button>
            <button type="button" className={button} onClick={() => { onDateChange(stationWall(Date.now(), zone).date); setPage(1); }}>الفترة الحالية</button>
            <p aria-live="polite" className="min-w-0 basis-full text-xs text-slate-600 [&_time]:break-words">
              <time dateTime={bounds.from}>{arabicDate(bounds.from)}</time>
              {bounds.to !== bounds.from && <> إلى <time dateTime={bounds.to}>{arabicDate(bounds.to)}</time></>}
            </p>
          </div>}
        </div>}
        <label className="grid min-w-0 content-start gap-1 text-xs font-semibold">نوع العمل
          <select className={control} value={source} onChange={event => { setSource(event.target.value as Kind | ''); setPhotographyOnly(false); setOwnReview(false); setPage(1); }}>
            <option value="">كل الأنواع</option>
            {Object.entries(WORK_LOG_ROW_LABELS).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
          </select>
        </label>
        <label className="grid min-w-0 content-start gap-1 text-xs font-semibold">حالة الإنجاز
          <select className={control} value={status} onChange={event => changeStatus(event.target.value)}>
            <option value="">كل الحالات</option>
            {statusOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      <details className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 lg:col-span-full">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 text-sm font-semibold text-slate-800">
          <SlidersHorizontal size={16} aria-hidden="true" />تصفية إضافية
          {(() => {
            const extraCount = Object.values(groupsFilter).filter(Boolean).length + (time.timeFrom ? 1 : 0) + (time.timeTo ? 1 : 0) + (photographyOnly ? 1 : 0);
            return extraCount > 0 ? <span>· {count.format(extraCount)}</span> : null;
          })()}

        </summary>
        <div className="grid gap-3 border-t border-slate-200 p-3">
          {groups && <div className="grid min-w-0 gap-3 sm:grid-cols-3">
            {([
              ['departmentId', 'القسم', 'كل الأقسام', groups.departments],
              ['employeeId', 'الموظف', 'كل الموظفين', groups.employees],
              ['stationId', 'المحطة', 'كل المحطات', groups.stations],
            ] as const).map(([key, label, placeholder, options]) => {
              const change = (value: string) => { setGroupsFilter(current => ({ ...current, [key]: value })); setPage(1); };
              const className = 'grid min-w-0 content-start gap-1 text-xs font-semibold';
              if (key === 'stationId') return <label key={key} className={className}>
                {label}<select className={control} value={groupsFilter[key]} onChange={event => change(event.target.value)}>
                  <option value="">{placeholder}</option>
                  {options.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
                </select>
              </label>;
              const id = groupFilterId + '-' + key;
              return <div key={key} className={className}>
                <label htmlFor={id}>{label}</label>
                <SearchableSelect id={id} label={label} className={control} value={groupsFilter[key]} onChange={change}
                  options={[{ value: '', label: placeholder, fixed: true }, ...options.map(option => ({ value: option.id, label: option.name }))]} />
              </div>;
            })}
          </div>}
          <WorkLogTimeFields control={control} values={time} onChange={next => { setTime(next); setPage(1); }} />
          {hasPhotography && <label className="flex min-h-11 items-center gap-2 text-sm font-semibold">
            <input type="checkbox" checked={photographyOnly} onChange={event => {
              setPhotographyOnly(event.target.checked);
              if (event.target.checked) setSource('');
              setOwnReview(false); setPage(1);
            }} />سجل التصوير فقط
          </label>}
        </div>
      </details>
      {(query || sort !== 'recent' || period !== 'week' || source || status || photographyOnly || time.timeFrom || time.timeTo ||
        Object.values(groupsFilter).some(Boolean)) &&
        <button type="button" className={button + ' justify-self-start'} onClick={() => resetFilters()}>مسح التصفية</button>}
      </div>
      {invalidRange && <p role="alert" className="text-xs font-semibold text-rose-700">يجب أن تسبق البداية نهاية النطاق.</p>}
      </>}
    </header>
    {!initialEntryId && eligible.length > 0 && <div role="group" aria-label="تحديد إنجازات الصفحة"
      className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-t border-slate-200 bg-white px-2 py-1 sm:static">
      <SelectionCheckbox label="تحديد إنجازات الصفحة" showLabel checked={targets.length === eligible.length}
        mixed={targets.length > 0 && targets.length < eligible.length} disabled={selectionBusy}
        onChange={checked => select(checked ? eligible.map(entry => entry.id) : [])} />
      {targets.length > 0 && <>
        <span role="status" className="text-xs font-semibold text-slate-700">{targets.length} محدد للحذف</span>
        <button type="button" className={button} disabled={selectionBusy} onClick={() => select([])}>إلغاء التحديد</button>
      </>}
      <button type="button" className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
        disabled={selectionBusy || !targets.length} onClick={() => void deleteSelected()}>
        <Trash2 size={16} aria-hidden /> حذف المحدد{targets.length ? ' (' + targets.length + ')' : ''}
      </button>
    </div>}
    {pageRows.length > 0 ? <div className="max-w-full overflow-x-auto"><SizedTable preference="work-log" className="workspace-dense-table max-sm:border-separate max-sm:border-spacing-y-2 max-sm:[&_tbody]:outline max-sm:[&_tbody]:outline-slate-200 max-sm:[&_tbody]:-outline-offset-1 max-sm:[&_tbody]:rounded-lg w-full table-fixed text-start">
      <caption className="sr-only">سجل الإنجازات والأعمال المنجزة</caption>
      <thead className="border-y border-slate-200 bg-slate-50 text-xs text-slate-700">
        <tr>
          <th scope="col" className="px-3 py-3 text-start sm:px-5" aria-label="العمل">العمل<TableSizeGrip axis="column" id="title" label="العمل" min={150} compactTouch /></th>
          <th scope="col" className={wide + ' w-32 text-start'} aria-label="النوع">النوع<TableSizeGrip axis="column" id="kind" label="النوع" /></th>
          <th scope="col" className={wide + ' w-32 text-start'} aria-label="الحالة">الحالة<TableColumnFilter label="حالة الإنجاز" value={status} all="" allLabel="كل الحالات"
            options={statusOptions} onChange={changeStatus} />
            <TableSizeGrip axis="column" id="status" label="الحالة" /></th>
          <th scope="col" className={wide + ' w-32 text-start'} aria-label="تاريخ العمل">تاريخ العمل<TableSizeGrip axis="column" id="date" label="تاريخ العمل" /></th>
          <th scope="col" className="w-24 px-2 py-3 text-start sm:w-28" aria-label="الإجراءات">الإجراءات<TableSizeGrip axis="column" id="actions" label="الإجراءات" min={112} /></th>
        </tr>
      </thead>
      {pageRows.map(row => {
        const photo = row.entry?.templateSnapshot?.profile === 'photography' ? row.entry.values : undefined;
        const sourceStyle = { label: photo ? 'تصوير' : WORK_LOG_ROW_LABELS[row.kind], tone: sourceTones[row.kind] };
        const statusStyle = statuses[row.status];
        const linked = row.linkable && row.entry ? linkedWork(row.entry) : undefined;
        const original = row.completion?.source ?? row.reviewSource;
        const path = row.linkable && original && originalPath(original);
        const allowed = rights.entry(row.entry);
        const duplicateAction = showReviewFilter && row.kind === 'manual' && rights.duplicate(row.entry);
        const needsReview = allowed.approve || allowed.return;
        const actionLabel = needsReview ? 'مراجعة' : 'التفاصيل';
        const isExpanded = expanded === row.key;
        const canCorrect = showReviewFilter && allowed.correct;
        const editLabel = canCorrect ? 'تصحيح الإنجاز' : 'تعديل الإنجاز';
        const activityClock = workLogClock(row.activityAt, zone);
        const timestamp = <><time dateTime={row.workDate}>{arabicDate(row.workDate)}</time>
          {activityClock && <span className="block" dir="ltr">{activityClock}</span>}</>;
        return <tbody key={row.key} className="border-b border-slate-200 last:border-b-0">
          <tr className={'align-top' + (row.entry && selected.includes(row.entry.id) ? ' bg-blue-50/60' : '')}>
            <th scope="row" className="px-3 py-3 text-start font-normal sm:px-5">
              <TableSizeGrip axis="row" id={row.key} label={row.title} />
              <div className="flex items-center gap-1">
                {!initialEntryId && row.entry?.canChange && row.entry.version !== undefined && <SelectionCheckbox
                  label={'تحديد الإنجاز: ' + row.title} checked={selected.includes(row.entry.id)} disabled={selectionBusy}
                  onChange={checked => select(checked ? [...selected, row.entry!.id] : selected.filter(id => id !== row.entry!.id))} />}
              <p dir="auto" className="min-w-0 font-semibold leading-relaxed [overflow-wrap:anywhere]">{row.title}</p>
              </div>
              {row.subtitle && <p dir="auto" className="mt-0.5 text-xs text-slate-600 [overflow-wrap:anywhere]">{row.subtitle}</p>}
              {linked && <button type="button"
                className="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-lg px-1.5 text-start text-xs font-semibold text-blue-800 hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-blue-600"
                onClick={() => onOpenLink(linked.path)}>
                <Link2 size={16} aria-hidden="true" className="shrink-0" />
                <span>{linked.label}</span>
              </button>}
              {photo && <p className="mt-1 flex flex-wrap gap-x-2 text-xs text-slate-700">
                {typeof photo.type === 'string' && <span>{photo.type}</span>}
                {typeof photo.shootingStatus === 'string' && <span>{photo.shootingStatus}</span>}
                {typeof photo.duration === 'number' && <span>{photo.duration} دقيقة</span>}
              </p>}
              <div className="mt-2 flex flex-wrap items-center gap-1 lg:hidden">
                <span className={pill + ' ' + sourceStyle.tone}>{sourceStyle.label}</span>
                <span className={pill + ' ' + statusStyle.tone}>{statusStyle.label}</span>
              </div>
              <div className="mt-1 text-xs text-slate-600 lg:hidden">{timestamp}</div>
            </th>
            <td className={wide}><span className={pill + ' ' + sourceStyle.tone}>{sourceStyle.label}</span></td>
            <td className={wide}><span className={pill + ' ' + statusStyle.tone}>{statusStyle.label}</span></td>
            <td className={wide + " text-xs text-slate-600"}>{timestamp}</td>
            <td className="px-1 py-2">
              <div className="flex flex-wrap">
                {row.entry && <button type="button" aria-expanded={isExpanded} aria-label={isExpanded ? 'طيّ التفاصيل' : actionLabel}
                  title={isExpanded ? 'طيّ التفاصيل' : actionLabel} className={iconAction}
                  onClick={() => setExpanded(current => current === row.key ? null : row.key)}>
                  {needsReview ? <ClipboardCheck size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                </button>}
                {row.entry?.version !== undefined && (canCorrect || row.entry.canChange) &&
                  <button type="button" className={iconAction} disabled={busy || deleting || bulkDisabled} aria-label={editLabel} title={editLabel}
                    onClick={() => onEdit(row.entry!)}><Pencil size={17} aria-hidden="true" /></button>}
                {row.entry?.canChange && row.entry.version !== undefined &&
                  <button type="button" className={iconAction.replace('text-blue-800 hover:bg-blue-50', 'text-rose-700 hover:bg-rose-50')} disabled={busy || deleting} aria-label="حذف الإنجاز" title="حذف الإنجاز"
                    onClick={() => onDelete(row.entry!, row.title)}><Trash2 size={17} aria-hidden="true" /></button>}
                {duplicateAction && <WorkLogDuplicateAction action={duplicateAction} disabled={selectionBusy}
                  onRequest={() => setDuplicate({ entry: row.entry!, title: row.title })} />}
                {path && <button type="button" className={iconAction} aria-label="فتح الأصل" title="فتح الأصل"
                  onClick={() => onOpenLink(path)}><Link2 size={18} aria-hidden="true" /></button>}
              </div>
            </td>
          </tr>
          {isExpanded && row.entry && <tr>
            <td colSpan={desktopLayout ? 5 : 2} className="border-t border-slate-200 bg-slate-50 px-3 py-3 [overflow-wrap:anywhere] sm:px-5">
              <h3 dir="auto" className="mb-2 font-semibold leading-relaxed">{row.title}</h3>
              {renderDetails(row.entry)}
            </td>
          </tr>}
        </tbody>;
      })}
    </SizedTable></div> : current?.error ? <div className="grid justify-items-start gap-2 border-t border-slate-200 px-4 py-5">
      <p role="alert" className="text-sm text-rose-700">{current.error}</p>
      <button type="button" className={button} onClick={() => { setResult(undefined); setRetry(value => value + 1); }}>إعادة المحاولة</button>
    </div> : !invalidRange && (canQuery && !current
      ? <SkeletonRows showLabel className="border-t border-slate-200 p-4" label="جارٍ تحميل سجل العمل…" />
      : <p role="status" className="border-t border-slate-200 px-4 py-3 text-sm text-slate-700">
        {!canQuery ? 'اختر موظفًا لعرض سجل إنجازاته.' : initialEntryId ? 'الإنجاز المطلوب غير متاح ضمن نطاق صلاحياتك.' : 'لا توجد أعمال تطابق الفترة أو عوامل التصفية المحددة.'}
      </p>)}
    {pageData && <WorkLogPagination pagination={pageData.pagination} busy={!current} onChange={changePage} />}
    {showReviewFilter && duplicate && rights.duplicate(duplicate.entry) && <WorkLogDuplicateDialog
      {...duplicate} zone={zone} statuses={statuses} offline={!!bulkDisabled} onClose={() => setDuplicate(undefined)}
      onResolved={success => { setDuplicate(undefined); onDuplicateResolved(success); }} />}
  </section>;
}
