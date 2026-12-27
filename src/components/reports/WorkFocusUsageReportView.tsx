import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Download, GitBranch, ListFilter, Printer, RefreshCw, Search, X } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { notify } from '../../services/notify';
import { navigateTo } from '../../services/uiEvents';
import { previewWorkspacePage } from '../../services/documents/printPreview';
import { WORK_FOCUS_RECORD_LABELS, WORK_FOCUS_STATES, type WorkFocusUsageReport } from '../../shared/workFocus';
import { ReportBarChart } from './ReportBarChart';

const PAGE_SIZE = 15;
const styles = {
  button: 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50',
  input: 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900',
};
const stateLabels = { OPEN: 'مفتوح', CLOSED: 'مغلق', ARCHIVED: 'مؤرشف' } as const;
const initial = { days: '30', station: '', department: '', category: '', state: '', kind: '', query: '' };
type FilterKey = keyof typeof initial;
type FilterChoice = { id: string; name: string };
const number = new Intl.NumberFormat('ar');
const kindChoices = Object.entries(WORK_FOCUS_RECORD_LABELS).map(([id, name]) => ({ id, name }));
const stateChoices = WORK_FOCUS_STATES.map(id => ({ id, name: stateLabels[id] }));

export function WorkFocusUsageReportView({ onBack, canExport }: { onBack: () => void; canExport: boolean }) {
  const [filters, setFilters] = useState(initial);
  const [queryText, setQueryText] = useState('');
  const [showFilters, setShowFilters] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 900px)').matches);
  const [sort, setSort] = useState('usage');
  const [page, setPage] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [snapshot, setSnapshot] = useState<{ key: string; data?: WorkFocusUsageReport; error?: string }>();
  const [options, setOptions] = useState<Pick<WorkFocusUsageReport, 'stations' | 'departments' | 'categories'>>();
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '')).toString();
  const key = query + '|' + refresh;
  useEffect(() => {
    const controller = new AbortController();
    void apiFetch<WorkFocusUsageReport>('/api/v1/work-focus/report?' + query, { signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return;
        setOptions({ stations: data.stations, departments: data.departments, categories: data.categories });
        setSnapshot({ key, data });
      }).catch(cause => {
        if (!controller.signal.aborted) setSnapshot({ key, error: cause instanceof Error ? cause.message : 'تعذّر تحميل تقرير المحددات.' });
      });
    return () => controller.abort();
  }, [query, key]);

  const refreshing = snapshot?.key !== key;
  const report = snapshot?.data;
  const ready = !!report && !refreshing;
  const exportBlocked = report?.byKind.some(bucket => bucket.id === 'workLogEntries' && bucket.count > 0) &&
    (report.canExportWorkLog !== true || !RbacService.hasPermission(apiService.getCurrentUser(), 'workLog.export'));
  const rows = useMemo(() => {
    const items = [...(report?.rows ?? [])];
    if (sort === 'title') items.sort((a, b) => a.title.localeCompare(b.title, 'ar'));
    if (sort === 'overdue') items.sort((a, b) => b.overdue - a.overdue || b.linked - a.linked);
    return items;
  }, [report, sort]);
  const update = (name: FilterKey, value: string) => {
    setFilters(previous => ({ ...previous, [name]: value }));
    setPage(0);
  };
  const labelById = (choices: FilterChoice[] | undefined, value: string, fallback: string) =>
    choices?.find(item => item.id === value)?.name ?? fallback;
  const selectedFilters = [
    { key: 'station', label: labelById(options?.stations, filters.station, 'المحطة') },
    { key: 'department', label: labelById(options?.departments, filters.department, 'القسم') },
    { key: 'category', label: labelById(options?.categories, filters.category, 'التصنيف') },
    { key: 'kind', label: labelById(kindChoices, filters.kind, 'نوع السجل') },
    { key: 'state', label: labelById(stateChoices, filters.state, 'الحالة') },
  ] as const;
  const activeFilters = selectedFilters.filter(item => filters[item.key]);
  const toggleFilter = (name: 'kind' | 'station' | 'department', id: string) =>
    update(name, filters[name] === id ? '' : id);
  const select = (name: FilterKey, label: string, all: string, choices: readonly FilterChoice[]) => (
    <label className="grid min-w-0 gap-1 text-xs font-bold text-slate-700">
      {label}
      <select className={styles.input} value={filters[name]} onChange={event => update(name, event.target.value)}>
        {all && <option value="">{all}</option>}
        {choices.map(choice => <option value={choice.id} key={choice.id}>{choice.name}</option>)}
      </select>
    </label>
  );
  const exportXlsx = async () => {
    if (!report || !ready || exporting || exportBlocked) return;
    setExporting(true);
    try {
      const { exportWorkFocusUsage } = await import('../../services/workFocusExport');
      await exportWorkFocusUsage(report, rows, [
        ['المحطة', labelById(options?.stations, filters.station, 'كل المحطات المتاحة')],
        ['القسم', labelById(options?.departments, filters.department, 'كل الأقسام المتاحة')],
        ['التصنيف', labelById(options?.categories, filters.category, 'كل التصنيفات')],
        ['نوع السجل', labelById(kindChoices, filters.kind, 'كل الأنواع')],
        ['حالة المحدد', labelById(stateChoices, filters.state, 'كل الحالات')],
        ['البحث', filters.query],
      ]);
    } catch (cause) {
      notify({ type: 'error', message: cause instanceof Error ? cause.message : 'تعذّر تصدير تقرير المحددات.' });
    } finally {
      setExporting(false);
    }
  };

  return <section aria-labelledby="focus-usage-title" className={'min-w-0 space-y-4' + (exportBlocked ? ' no-print' : '')}>
    <header className="workspace-heading">
      <div>
        <h1 id="focus-usage-title" className="flex items-center gap-2 text-xl font-bold text-slate-900"><GitBranch size={20} aria-hidden="true" />استخدام المحددات</h1>
        <p className="mt-1 max-w-[65ch] text-sm text-slate-600">قارن استخدام المحددات بين المحطات والأقسام، وافتح أي محدد لمراجعة سجلاته.</p>
      </div>
      <div className="no-print flex flex-wrap gap-2">
        <button type="button" className={styles.button} onClick={onBack}><ArrowRight size={16} aria-hidden="true" />التقارير</button>
        {canExport && <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-700 px-3 text-sm font-bold text-white hover:bg-blue-800 disabled:opacity-50" disabled={!ready || exporting || exportBlocked} onClick={() => void exportXlsx()}>
          <Download size={16} aria-hidden="true" />{exporting ? 'جارٍ التصدير…' : 'تصدير Excel'}
        </button>}
        <button type="button" className={styles.button} disabled={!ready || exportBlocked} aria-label="طباعة الصفحة" title="طباعة الصفحة"
          onClick={() => previewWorkspacePage('مدار · استخدام المحددات')}>
          <Printer size={17} aria-hidden="true" /><span className="hidden sm:inline">طباعة الصفحة</span>
        </button>
      </div>
    </header>
    {exportBlocked && <p role="status" className="text-sm text-amber-800">
      لا تملك صلاحية تصدير سجل العمل. اختر نوع سجل آخر لتنزيل التقرير أو طباعته دون الإنجازات.
    </p>}

    <div className="no-print space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
      <div className="grid min-w-0 gap-3 md:grid-cols-[minmax(9rem,1fr)_minmax(0,3fr)_auto] md:items-end">
        {select('days', 'فترة الاستخدام', '', [7, 30, 90, 365].map(days => ({ id: String(days), name: 'آخر ' + number.format(days) + ' يومًا' })))}
        <form onSubmit={event => { event.preventDefault(); update('query', queryText.trim()); }} className="flex min-w-0 gap-2">
          <input type="search" className={styles.input + ' flex-1'} maxLength={140} aria-label="بحث في المحددات"
            placeholder="العنوان أو الموضوع أو التصنيف" value={queryText} onChange={event => {
              setQueryText(event.target.value);
              if (!event.target.value.trim()) update('query', '');
            }} />
          <button type="submit" className={styles.button}><Search size={16} aria-hidden="true" />بحث</button>
        </form>
        <div className="flex flex-wrap gap-2">
          <button type="button" aria-expanded={showFilters} aria-controls="focus-usage-advanced"
            className={styles.button} onClick={() => setShowFilters(value => !value)}>
            <ListFilter size={16} aria-hidden="true" />فلاتر إضافية{activeFilters.length > 0 && <span>({number.format(activeFilters.length)})</span>}
          </button>
          <button type="button" disabled={refreshing} aria-label="تحديث تقرير المحددات" title="تحديث التقرير" className={styles.button}
            onClick={() => { setRefresh(value => value + 1); setPage(0); }}>
            <RefreshCw size={16} aria-hidden="true" />
          </button>
          {(activeFilters.length > 0 || filters.query || filters.days !== initial.days) && (
            <button type="button" className="min-h-11 px-2 text-xs font-bold text-blue-800 underline underline-offset-4"
              onClick={() => { setFilters(initial); setQueryText(''); setPage(0); }}>مسح الفلاتر</button>
          )}
        </div>
      </div>
      <div id="focus-usage-advanced" hidden={!showFilters}>
        <div role="group" aria-label="فلاتر تقرير المحددات" className="grid grid-cols-2 gap-3 border-t border-slate-200 pt-3 lg:grid-cols-5">
          {select('station', 'المحطة', 'كل المحطات', options?.stations ?? [])}
          {select('department', 'القسم', 'كل الأقسام', options?.departments ?? [])}
          {select('category', 'التصنيف', 'كل التصنيفات', options?.categories ?? [])}
          {select('kind', 'نوع السجل', 'كل الأنواع', kindChoices)}
          {select('state', 'حالة المحدد', 'كل الحالات', stateChoices)}
        </div>
      </div>
      {activeFilters.length > 0 && (
        <ul aria-label="الفلاتر المطبّقة" className="flex flex-wrap items-center gap-2">
          {activeFilters.map(item => <li key={item.key}>
            <button type="button" onClick={() => update(item.key, '')} aria-label={'إلغاء تصفية ' + item.label}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-blue-50 px-2.5 text-xs font-bold text-blue-900 hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-600">
              {item.label}<X size={14} aria-hidden="true" />
            </button>
          </li>)}
        </ul>
      )}
    </div>

    <p role="status" className="sr-only">
      {refreshing ? 'جارٍ تحديث تقرير المحددات' : report ? 'تم تحديث التقرير. ' + number.format(report.totals.linked) + ' سجل مرتبط.' : ''}
    </p>
    {refreshing && <p aria-hidden="true" className="text-sm text-slate-600">{report ? 'جارٍ تحديث النتائج المعروضة…' : 'جارٍ حساب استخدام المحددات…'}</p>}
    {!refreshing && snapshot?.error && <p role="alert" className="rounded-lg border border-rose-200 p-3 text-sm font-semibold text-rose-800">{snapshot.error}</p>}
    {report && <div aria-busy={refreshing} className="space-y-4">
      <p className="text-xs leading-6 text-slate-600">
        الفترة <bdi>{report.from}</bdi> إلى <bdi>{report.to}</bdi> حسب تاريخ السجل. يُحسب السجل مرة واحدة في المؤشرات حتى لو ارتبط بعدة محددات.
      </p>
      {(activeFilters.length > 0 || filters.query) && <p className="hidden print-only text-xs text-slate-700">
        {activeFilters.map(item => item.label).join(' · ')}{filters.query && ' · البحث «' + filters.query + '»'}
      </p>}
      <dl className="grid grid-cols-2 overflow-hidden rounded-xl border border-slate-200 bg-white lg:grid-cols-4">
        <div className="border-e border-slate-200 bg-blue-50 p-3">
          <dt className="text-sm font-semibold text-blue-950">المحددات المستخدمة</dt>
          <dd className="mt-1 font-mono text-xl font-bold text-blue-950 tabular-nums">
            {number.format(report.totals.used)} <span className="font-sans text-sm font-normal">من {number.format(report.totals.focuses)}</span>
          </dd>
        </div>
        {([
          ['سجلات مرتبطة', report.totals.linked],
          ['سجلات مكتملة', report.totals.completed],
          ['سجلات متأخرة', report.totals.overdue],
        ] as const).map(([label, value], index) => <div key={label}
          className={'border-slate-200 p-3 ' + (index === 0 ? 'lg:border-e' : 'border-t lg:border-t-0') + (index === 1 ? ' border-e' : '')}>
          <dt className="text-sm font-semibold text-slate-700">{label}</dt>
          <dd className={'mt-1 font-mono text-xl font-bold tabular-nums ' + (index === 2 && value > 0 ? 'text-amber-900' : 'text-slate-900')}>{number.format(value)}</dd>
        </div>)}
      </dl>

      {!!report.totals.linked && <div className="grid gap-3 lg:grid-cols-3">
        <ReportBarChart title="الاستخدام حسب نوع السجل" selectedId={filters.kind} onSelect={id => toggleFilter('kind', id)} rows={report.byKind.map(row => ({ id: row.id, value: row.count, label: labelById(kindChoices, row.id, row.id) }))} />
        <ReportBarChart title="الاستخدام حسب المحطة" selectedId={filters.station}
          onSelect={id => toggleFilter('station', id)}
          rows={report.byStation.slice(0, 8).map(row => ({ id: row.id, value: row.count, selectable: options?.stations.some(option => option.id === row.id),
            label: labelById(options?.stations, row.id, row.id ? 'محطة سابقة' : 'بلا محطة') }))} />
        <ReportBarChart title="الاستخدام حسب القسم" selectedId={filters.department}
          onSelect={id => toggleFilter('department', id)}
          rows={report.byDepartment.slice(0, 8).map(row => ({ id: row.id, value: row.count, selectable: options?.departments.some(option => option.id === row.id),
            label: labelById(options?.departments, row.id, row.id ? 'قسم سابق' : 'بلا قسم') }))} />
      </div>}

      <section className="min-w-0 rounded-xl border border-slate-200 bg-white" aria-label="تفاصيل استخدام المحددات">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 p-3">
          <h2 className="text-sm font-bold">المحددات ونتائجها</h2>
          <label className="no-print flex items-center gap-2 whitespace-nowrap text-xs font-bold">ترتيب النتائج
            <select value={sort} onChange={event => { setSort(event.target.value); setPage(0); }} className={styles.input + ' w-auto'}>
              <option value="usage">الأكثر استخدامًا</option><option value="overdue">الأكثر تأخرًا</option><option value="title">العنوان</option>
            </select>
          </label>
        </div>
        {!rows.length ? <p className="p-4 text-sm text-slate-600">لا محددات تطابق الفترة والفلاتر.</p>
          : <div className="sm:overflow-x-auto">
            <table role="table" className="w-full text-start text-sm max-sm:block">
              <thead role="rowgroup" className="max-sm:sr-only"><tr role="row" className="border-b border-slate-200 text-start">
                {['المحدد', 'التصنيف', 'الحالة', 'المرتبطة', 'المكتملة', 'المعتمدة', 'المتأخرة'].map(label =>
                  <th role="columnheader" key={label} scope="col" className="px-3 py-2 text-start text-xs">{label}</th>)}
              </tr></thead>
              <tbody role="rowgroup" className="divide-y divide-slate-200 max-sm:block">
                {rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(row => {
                  const href = '/work-focus/' + encodeURIComponent(row.id);
                  return <tr role="row" key={row.id} className="max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-2 max-sm:p-3">
                    <th role="rowheader" scope="row" className="min-w-0 text-start font-normal max-sm:col-span-2 sm:p-3">
                      <a href={href} className="inline-flex min-h-11 items-center font-bold text-blue-800 underline wrap-anywhere"
                        onClick={event => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) { event.preventDefault(); navigateTo.emit(href); } }}>{row.title}</a>
                      {row.parentTitle && <p className="text-xs text-slate-600 wrap-anywhere">ضمن {row.parentTitle}</p>}
                    </th>
                    <td role="cell" className="py-1 sm:p-3">{row.category ?? 'بلا تصنيف'}</td>
                    <td role="cell" className="py-1 sm:p-3">{stateLabels[row.state]}</td>
                    {([['المرتبطة', row.linked], ['المكتملة', row.completed], ['المعتمدة', row.approved], ['المتأخرة', row.overdue]] as const).map(([label, value]) =>
                      <td role="cell" key={label} className="py-1 tabular-nums sm:p-3"><span className="me-1 text-xs text-slate-600 sm:hidden">{label}</span>{number.format(value)}</td>)}
                  </tr>;
                })}
              </tbody>
            </table>
          </div>}
        {rows.length > PAGE_SIZE && <nav aria-label="صفحات تقرير المحددات" className="no-print flex flex-wrap items-center gap-2 border-t border-slate-200 p-3">
          <button type="button" className={styles.button} disabled={page === 0} onClick={() => setPage(value => value - 1)}>السابق</button>
          <span className="text-xs">{number.format(page + 1)} / {number.format(Math.ceil(rows.length / PAGE_SIZE))}</span>
          <button type="button" className={styles.button} disabled={(page + 1) * PAGE_SIZE >= rows.length} onClick={() => setPage(value => value + 1)}>التالي</button>
        </nav>}
      </section>
    </div>}
  </section>;
}
