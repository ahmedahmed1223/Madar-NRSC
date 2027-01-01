import { useEffect, useRef, useState } from 'react';
import { Copy, Download, Filter, RefreshCcw, X, FileText, Table2, Plus } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { addDaysIso } from '../../shared/dates';
import {
  managementPath,
  sourceLabels,
  type ManagementSource,
  type ReportLayout,
  type Selection,
  type ManagementResult,
  type ReportOptions,
} from '../../shared/managementReports';
import { GregorianDateField } from '../common/GregorianDateReadback';
import { SearchableSelect } from '../common/SearchableSelect';
import { TrendChart, ComparisonChart } from './AnalyticCharts';
import { ManagementLayouts, button, primary, field } from './ManagementLayouts';
import { deliverReport, orderedMetrics, type OutputKind } from './managementOutput';

const highlights: Partial<Record<ManagementSource, string[]>> = {
  usage: ['enabled', 'logged', 'events', 'counted'],
  graphics: ['requested', 'accepted', 'rejected', 'observed'],
  production: ['produced', 'review', 'approval', 'unique'],
};
const layoutFor = (source: ManagementSource): ReportLayout => ({
  title: sourceLabels[source],
  group: 'station',
  chart: 'line',
  compare: false,
  metrics: [],
  sections: ['metrics', 'trend', 'ranking', 'records'],
});
const periods = {
  day: 'اليوم',
  week: '٧ أيام',
  month: 'هذا الشهر',
  quarter: 'هذا الربع',
  all: 'منذ البداية',
  custom: 'فترة مخصصة',
};
function begin(period: string, today: string) {
  if (period === 'all') return '';
  if (period === 'day') return today;
  if (period === 'month') return today.slice(0, 8) + '01';
  if (period === 'quarter')
    return today.slice(0, 5) + String(Math.floor((+today.slice(5, 7) - 1) / 3) * 3 + 1).padStart(2, '0') + '-01';
  return addDaysIso(today, -6);
}
const short = (d: string) => (d ? d.split('-').reverse().join('/') : 'أول سجل');
const block = 'min-w-0 rounded-xl border border-slate-200 bg-white p-3';
const format = (n: number | null) =>
  n === null ? 'غير متاح' : new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 2 }).format(n);

function StationSelection({
  label,
  value,
  stations,
  set,
}: {
  label: string;
  value: string[];
  stations: ReportOptions['stations'];
  set: (ids: string[]) => void;
}) {
  return (
    <details className="min-w-0 self-start rounded-lg border border-slate-300 px-2">
      <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-1 py-1 text-sm lg:min-h-9">
        <span>{label}</span>
        <b className="truncate text-teal-800">
          {value.length
            ? stations
                .filter((s) => value.includes(s.id))
                .map((s) => s.name)
                .join('، ')
            : 'الكل'}{' '}
          ▾
        </b>
      </summary>
      <div className="grid max-h-52 gap-1 overflow-y-auto pb-2">
        <button type="button" className={button} onClick={() => set([])}>
          كل المحطات المتاحة
        </button>
        {stations.map((s) => (
          <label key={s.id} className="flex min-h-10 items-center gap-2">
            <input
              type="checkbox"
              checked={value.includes(s.id)}
              onChange={() => set(value.includes(s.id) ? value.filter((id) => id !== s.id) : [...value, s.id])}
            />
            {s.name}
          </label>
        ))}
      </div>
    </details>
  );
}

function results(request: object, signal: AbortSignal) {
  return apiFetch<{ data: ManagementResult }>(managementPath + '/query', {
    method: 'POST',
    json: request,
    signal,
    cache: 'no-store',
  }).then((r) => r.data);
}
async function queuedOutput(request: object, signal: AbortSignal, tell: (text: string) => void) {
  const endpoint = managementPath + '/query';
  const { id } = await apiFetch<{ id: string }>(endpoint, {
    method: 'POST',
    json: { ...request, page: 1, enqueue: true },
    signal,
  });
  try {
    let page = 1;
    let report: ManagementResult | undefined;
    while (true) {
      signal.throwIfAborted();
      const status = await apiFetch<{ status: string; progress: number; data?: ManagementResult }>(endpoint, {
        method: 'POST',
        json: { ...request, page, job: id },
        signal,
        cache: 'no-store',
      });
      if (status.status === 'queued' || status.status === 'running') {
        tell('جارٍ تجهيز التقرير · ' + format(status.progress) + '٪');
        await new Promise((resolve) => setTimeout(resolve, 700));
        continue;
      }
      if (!status.data || status.status !== 'ready') throw Error('لم يكتمل التصدير. حدّث المعاينة أو اختر فترة أقصر.');
      if (!report) report = status.data;
      else if (status.data.rows.length) report.rows.push(...status.data.rows);
      else throw Error('تعذر إكمال الصفحات.');
      if (report.rows.length >= report.matching) return report;
      tell('تجهيز ' + format(report.rows.length) + ' من ' + format(report.matching));
      page++;
    }
  } finally {
    void apiFetch(managementPath + '/jobs/' + id, { method: 'DELETE' }).catch(() => {
      /* also expires automatically */
    });
  }
}
export default function ManagementReports({ initialSource }: { initialSource?: ManagementSource }) {
  const [options, setOptions] = useState<ReportOptions>();
  const [source, changeSource] = useState<ManagementSource>(initialSource);
  const [load, retry] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setOptions(undefined);
    setError('');
    void apiFetch<{ data: ReportOptions }>(managementPath + '/options' + (source ? '?source=' + source : ''), {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(({ data }) => {
        if (!controller.signal.aborted) setOptions(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [source, load]);
  return (
    <section aria-label="لوحة الإدارة والتشغيل" className="min-w-0 space-y-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-lg font-bold">لوحة الإدارة والتشغيل</h1>
        {options && (
          <span className="text-xs text-slate-600">
            {options.restricted ? 'وفق الإشراف الوظيفي · ' : ''}
            <bdi>{options.zone}</bdi>
          </span>
        )}
      </div>
      {error ? (
        <div role="alert">
          {error}{' '}
          <button
            type="button"
            className={button}
            onClick={() => {
              changeSource(undefined);
              retry((v) => v + 1);
            }}
          >
            إعادة المحاولة
          </button>
        </div>
      ) : !options ? (
        <p role="status">جارٍ فحص نطاق التقارير…</p>
      ) : (
        <Dashboard
          key={source ?? options.sources[0]}
          source={source ?? options.sources[0]}
          options={options}
          setOptions={setOptions}
          changeSource={changeSource}
        />
      )}
    </section>
  );
}
function Dashboard({
  source,
  options,
  setOptions,
  changeSource,
}: {
  source: ManagementSource;
  options: ReportOptions;
  setOptions: (options: ReportOptions) => void;
  changeSource: (v: ManagementSource) => void;
}) {
  const [period, setPeriod] = useState('week');
  const [filters, choose] = useState<Selection>({
    source,
    from: begin('week', options.today),
    to: options.today,
    employee: '',
    department: '',
    stations: [],
    employeeStations: [],
    unit: '',
  });
  const [layout, change] = useState(() => layoutFor(source));
  const [expanded, expand] = useState(false);
  const [showAll, more] = useState(false);
  const [page, setPage] = useState(1),
    [metric, select] = useState('');
  const [data, set] = useState<ManagementResult>();
  const [message, tell] = useState(''),
    [busy, wait] = useState(false),
    [loading, reading] = useState(false);
  const [revision, refresh] = useState(0);
  const printing = useRef<AbortController | null>(null);
  const recording = useRef<AbortController | null>(null);
  const [draft, editNote] = useState<{ row: string; text: string }>();
  const [savingNote, setSavingNote] = useState(false);
  const basis = useRef<{ asOf: string; fingerprint: string } | undefined>(undefined);
  const region = useRef<HTMLDivElement>(null);
  const focusRecords = useRef(false);
  useEffect(() => {
    if (!data || !focusRecords.current || !region.current) return;
    focusRecords.current = false;
    region.current.scrollIntoView({ block: 'nearest' });
    region.current.focus({ preventScroll: true });
  }, [data]);
  const selected = (id: string, items: { id: string; name: string }[]) => items.find((s) => s.id === id)?.name;
  const caption = [
    sourceLabels[source],
    short(filters.from) + ' – ' + short(filters.to),
    options.zone,
    filters.stations.length
      ? filters.stations.map((id) => selected(id, options.stations)).join('، ')
      : 'كل المحطات المتاحة',
    filters.employeeStations.length
      ? 'محطة الموظف ' + filters.employeeStations.map((id) => selected(id, options.stations)).join('، ')
      : '',
    selected(filters.department, options.departments),
    selected(filters.employee, options.employees),
    options.units[filters.unit],
    metric ? 'تفاصيل ' + data?.metrics.find((m) => m.id === metric)?.label : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const compare = !!filters.from && layout.compare;
  const group = layout.group;
  const reload = () => {
    basis.current = undefined;
    setPage(1);
    select('');
    refresh((n) => n + 1);
  };
  const update = (fields: Partial<Selection>) => {
    choose((f) => ({ ...f, ...fields }));
    reload();
  };
  const setLayout = (value: ReportLayout) => {
    if (
      value.compare !== layout.compare ||
      value.group !== group ||
      (metric && value.metrics.length && !value.metrics.includes(metric))
    )
      reload();
    change(value);
  };
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    reading(true);
    tell('');
    set(undefined);
    editNote(undefined);
    setSavingNote(false);
    const handle = setTimeout(() => {
      void results({ ...filters, group, metric, page, compare, ...basis.current }, signal)
        .then((r) => {
          if (signal.aborted) return;
          basis.current = { asOf: r.asOf, fingerprint: r.fingerprint };
          const lead = highlights[source] ?? [];
          r.metrics.sort((a, b) => (lead.indexOf(a.id) >>> 0) - (lead.indexOf(b.id) >>> 0));
          set(r);
        })
        .catch((e) => {
          if (!signal.aborted) tell(e.message);
        })
        .finally(() => {
          if (!signal.aborted) reading(false);
        });
    }, 150);
    return () => {
      clearTimeout(handle);
      controller.abort();
      printing.current?.abort();
      recording.current?.abort();
    };
  }, [filters, page, metric, group, compare, revision]);
  const output = async (kind: OutputKind) => {
    if (!data || busy || !basis.current) return;
    const controller = new AbortController();
    printing.current?.abort();
    printing.current = controller;
    const { signal } = controller;
    const request = { ...filters, ...basis.current, metric, group, compare, output: true };
    const authorize = async (check: AbortSignal) => {
      signal.throwIfAborted();
      check.throwIfAborted();
      const latest = await results({ ...request, page: 1 }, signal);
      check.throwIfAborted();
      return !signal.aborted && latest.fingerprint === data.fingerprint;
    };
    try {
      wait(true);
      tell('جارٍ التحقق من صلاحية التصدير…');
      const all = kind !== 'copy' && layout.sections.includes('records');
      const fresh =
        all && data.matching > 500
          ? await queuedOutput(request, signal, tell)
          : await results({ ...request, page: 1 }, signal);
      signal.throwIfAborted();
      if (all && fresh.rows.length !== fresh.matching) throw Error('تعذر إكمال جميع الصفحات. أعد المعاينة.');
      await deliverReport(
        kind,
        fresh,
        { ...layout, metrics: orderedMetrics(data, layout).map((m) => m.id) },
        caption,
        authorize,
        signal,
      );
      if (!signal.aborted)
        tell(
          kind === 'copy' ? 'نُسخ الملخص.' : kind === 'pdf' ? 'اختر حفظ بصيغة PDF من نافذة الطباعة.' : 'بدأ تنزيل الملف.',
        );
    } catch (e) {
      tell(signal.aborted ? 'أُلغي التصدير.' : (e as Error).message);
    } finally {
      wait(false);
    }
  };
  const annotate = async () => {
    if (!data || !draft || savingNote || !draft.text.trim()) return;
    const controller = new AbortController();
    recording.current = controller;
    setSavingNote(true);
    try {
      const { annotations } = await results(
        { ...filters, group, metric, page, compare, ...basis.current, annotation: draft },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      set({ ...data, annotations });
      editNote(undefined);
      tell('حُفظت ملاحظتك الخاصة.');
    } catch (e) {
      if (!controller.signal.aborted) tell((e as Error).message);
    } finally {
      if (!controller.signal.aborted) setSavingNote(false);
    }
  };
  const drill = (id: string) => {
    setPage(1);
    select(id === metric ? '' : id);
    if (!layout.sections.includes('records')) change({ ...layout, sections: [...layout.sections, 'records'] });
    focusRecords.current = true;
  };
  const chart = data?.trends.map((d) => ({ id: d.at, label: short(d.at), values: [d.value] })) || [];
  const Chart = layout.chart === 'line' ? TrendChart : ComparisonChart;
  const canExport = !!(options.canExport && data?.exportable && !data.partial);
  const cards = data ? orderedMetrics(data, layout) : [];
  return (
    <>
      <div className={block + ' space-y-2'}>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid min-w-40 flex-1 gap-1">
            التقرير
            <select
              aria-label="نوع تقرير الإدارة"
              value={source}
              className={field}
              onChange={(e) => changeSource(e.target.value as ManagementSource)}
            >
              {options.sources.map((key) => (
                <option key={key} value={key}>
                  {sourceLabels[key]}
                </option>
              ))}
            </select>
          </label>
          <label className="grid min-w-32 flex-1 gap-1">
            الفترة
            <select
              value={period}
              className={field}
              onChange={(e) => {
                const p = e.target.value;
                setPeriod(p);
                if (p !== 'custom') update({ from: begin(p, options.today), to: options.today });
                else if (!filters.from) update({ from: begin('week', options.today) });
              }}
            >
              {Object.entries(periods).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {period === 'custom' &&
            (['from', 'to'] as const).map((k) => (
              <label key={k} className="grid min-w-0 flex-auto gap-1">
                {k === 'from' ? 'من' : 'إلى'}
                <GregorianDateField
                  value={filters[k]}
                  className={field}
                  min={k === 'to' ? filters.from : undefined}
                  max={k === 'from' ? filters.to : options.today}
                  onChange={(e) => update({ [k]: e.target.value })}
                />
              </label>
            ))}
          <button type="button" className={button} aria-expanded={expanded} onClick={() => expand(!expanded)}>
            <Filter size={16} />
            التصفية
          </button>
          <button type="button" className={button} aria-label="تحديث نتائج التقرير" onClick={reload}>
            <RefreshCcw size={16} />
          </button>
        </div>
        {expanded && (
          <div className="grid gap-3 border-t border-slate-200 pt-3 sm:grid-cols-2 xl:grid-cols-3">
            <StationSelection
              label={source === 'graphics' ? 'محطة البث' : 'المحطة أو النقطة'}
              stations={options.stations}
              value={filters.stations}
              set={(stations) => update({ stations })}
            />
            {source === 'graphics' && (
              <StationSelection
                label="محطة الموظف وقت الأمر"
                stations={options.stations}
                value={filters.employeeStations}
                set={(employeeStations) => update({ employeeStations })}
              />
            )}
            <label>
              القسم
              <select
                value={filters.department}
                className={field}
                onChange={(e) => update({ department: e.target.value })}
              >
                <option value="">كل الأقسام</option>
                {options.departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
            {options.employees.length > 0 && (
              <div>
                <label htmlFor="management-employee">الموظف</label>
                <SearchableSelect
                  label="الموظف"
                  searchLabel="بحث باسم الموظف"
                  searchPlaceholder="اسم الموظف"
                  id="management-employee"
                  className={field}
                  value={filters.employee}
                  options={[
                    { value: '', label: 'كل الموظفين', fixed: true },
                    ...options.employees.map((u) => ({ value: u.id, label: u.name })),
                  ]}
                  onChange={(employee) => update({ employee })}
                />
              </div>
            )}
            <label>
              الوحدة
              <select className={field} value={filters.unit} onChange={(e) => update({ unit: e.target.value })}>
                <option value="">كل الوحدات</option>
                {Object.entries(options.units).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                disabled={!filters.from}
                checked={compare}
                onChange={(e) => setLayout({ ...layout, compare: e.target.checked })}
              />
              مقارنة بالفترة السابقة المساوية
            </label>
            <button
              className={button}
              type="button"
              onClick={() => update({ stations: [], employeeStations: [], department: '', employee: '', unit: '' })}
            >
              مسح المرشّحات
            </button>
          </div>
        )}
        <p className="text-xs text-slate-600" dir="auto">
          {caption}
        </p>
      </div>
      <ManagementLayouts
        source={source}
        layout={layout}
        options={options}
        metrics={data?.metrics || []}
        set={setLayout}
        reset={() => setLayout(layoutFor(source))}
        update={(templates) => setOptions({ ...options, templates })}
      />
      {loading && (
        <p className={block + ' motion-safe:animate-pulse'} role="status">
          جارٍ تجميع الأرقام ضمن نطاقك…
        </p>
      )}
      {message && (
        <div role="status" className={block}>
          {message}{' '}
          {busy && (
            <button type="button" className={button} onClick={() => printing.current?.abort()}>
              إلغاء التصدير
            </button>
          )}
        </div>
      )}
      {data && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold">{layout.title}</h2>
            {canExport && (
              <div className="flex flex-wrap gap-1" role="group" aria-label="تصدير تقرير الإدارة">
                {(
                  [
                    ['copy', 'نسخ الملخص كنقاط', Copy],
                    ['word', 'Word', FileText],
                    ['excel', 'Excel', Table2],
                    ['pdf', 'طباعة / PDF', Download],
                  ] as const
                ).map(([key, label, Icon]) => (
                  <button
                    key={key}
                    type="button"
                    className={key === 'copy' ? primary : button}
                    disabled={busy}
                    onClick={() => void output(key)}
                  >
                    <Icon size={15} />
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
          {data.partial && (
            <p role="alert" className={block}>
              تغطية جزئية. ضيّق الفترة أو اختر محطة قبل التصدير.
            </p>
          )}
          {!data.total && (
            <p role="status" className={block}>
              لا توجد سجلات مطابقة في الفترة المحددة.
            </p>
          )}
          {layout.sections.map((section) => {
            if (section === 'metrics')
              return (
                <section
                  key={section}
                  className="overflow-hidden rounded-xl border border-slate-200 bg-white"
                  aria-label="المؤشرات"
                >
                  <div className="grid grid-cols-2 gap-px bg-slate-200 lg:grid-cols-4">
                    {cards.slice(0, showAll ? undefined : 4).map((m) => {
                      const old = data.previous?.find((p) => p.id === m.id);
                      return (
                        <button
                          type="button"
                          key={m.id}
                          disabled={m.value === null}
                          aria-pressed={metric === m.id}
                          onClick={() => drill(m.id)}
                          className="min-w-0 bg-white p-3 text-start hover:bg-teal-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-700 aria-pressed:bg-teal-50 aria-pressed:shadow-[inset_0_-3px_#007388]"
                        >
                          <span className="block text-xs font-semibold text-slate-600">{m.label}</span>
                          <strong className="block text-xl tabular-nums">
                            {format(m.value)} <small className="text-xs">{m.unit}</small>
                          </strong>
                          {old && <span className="block text-xs">السابق {format(old.value)}</span>}
                          {m.note && <span className="block text-xs text-slate-600">{m.note}</span>}
                        </button>
                      );
                    })}
                  </div>
                  {cards.length > 4 && (
                    <button
                      type="button"
                      aria-expanded={showAll}
                      className="w-full border-t border-slate-200 min-h-11 lg:min-h-9 text-sm font-semibold text-teal-800 hover:bg-teal-50"
                      onClick={() => more(!showAll)}
                    >
                      {showAll ? 'عرض المؤشرات الرئيسية' : 'عرض بقية المؤشرات (' + format(cards.length - 4) + ')'}
                    </button>
                  )}
                  {source === 'graphics' && (
                    <p className="px-3 pb-2 text-xs text-slate-600">
                      قبول الجسر يثبت استلام الأمر فقط. يتطلب تأكيد العرض رصدًا مستقلًا.
                    </p>
                  )}
                </section>
              );
            if (section === 'trend')
              return chart.length > 1 ? (
                <div className={block} key={section}>
                  <Chart
                    title={source === 'usage' ? 'الحسابات حسب آخر نشاط' : 'السجلات المطابقة حسب اليوم'}
                    points={chart.slice(-90)}
                    description={chart.length > 90 ? 'آخر ٩٠ يومًا مسجّلًا' : undefined}
                    series={[{ id: 'count', label: 'السجلات', tone: 'emerald' }]}
                  />
                </div>
              ) : null;
            if (section === 'ranking')
              return (
                <div key={section} className={block}>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="font-bold">توزيع السجلات المطابقة</h3>
                    <label className="flex items-center gap-2">
                      حسب
                      <select
                        className={field}
                        value={group}
                        onChange={(e) => setLayout({ ...layout, group: e.target.value as ReportLayout['group'] })}
                      >
                        <option value="station">{filters.source === 'graphics' ? 'محطة البث' : 'محطة العمل'}</option>
                        <option value="administrative">التبعية الإدارية</option>
                        <option value="department">القسم</option>
                        <option value="actor">الموظف</option>
                      </select>
                    </label>
                  </div>
                  <ol className="grid max-h-64 gap-2 overflow-auto">
                    {data.ranking.map((item) => (
                      <li
                        className="grid grid-cols-[minmax(0,1fr)_minmax(40px,2fr)_auto] items-center gap-2"
                        key={item.label}
                      >
                        <span>{item.label}</span>
                        <div className="h-2 rounded bg-slate-100">
                          <div
                            className="h-full rounded bg-teal-700"
                            style={{ width: (100 * item.value) / data.ranking[0].value + '%' }}
                          />
                        </div>
                        <b>{format(item.value)}</b>
                      </li>
                    ))}
                  </ol>
                </div>
              );
            return (
              <div key={section} ref={region} tabIndex={-1} className={block + ' scroll-mt-24'}>
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <h3 className="font-bold">السجلات · {format(data.matching)}</h3>
                  {metric && (
                    <button type="button" onClick={() => drill('')} className={button}>
                      <X size={14} />
                      {data.metrics.find((m) => m.id === metric)?.label} · عرض الكل
                    </button>
                  )}
                </div>
                <div className="max-h-[58vh] overflow-auto" role="region" aria-label="تفاصيل المؤشرات" tabIndex={0}>
                  <table className="w-full text-start text-xs">
                    <thead className="sticky top-0 bg-slate-100 text-slate-800">
                      <tr>
                        {data.columns.map((name) => (
                          <th key={name} className="whitespace-nowrap px-2 py-3 text-start">
                            {name}
                          </th>
                        ))}
                        {options.canAnnotate && <th>ملاحظتي</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {data.rows.map((row) => (
                        <tr key={row.id} className="border-b border-slate-200 even:bg-slate-50">
                          {row.cells.map((c, i) => (
                            <td key={data.columns[i]} className="max-w-80 whitespace-nowrap px-2 py-2">
                              <bdi>{c}</bdi>
                            </td>
                          ))}
                          {options.canAnnotate && (
                            <td>
                              {draft?.row === row.id ? (
                                <div className="grid w-56 gap-1 p-2">
                                  <label>
                                    ملاحظة خاصة بك
                                    <textarea
                                      rows={3}
                                      maxLength={500}
                                      disabled={savingNote}
                                      className={field + ' w-full'}
                                      value={draft.text}
                                      onChange={(e) => editNote({ ...draft, text: e.target.value })}
                                    />
                                  </label>
                                  <div className="flex gap-1">
                                    <button
                                      type="button"
                                      className={primary}
                                      disabled={savingNote || !draft.text.trim()}
                                      onClick={() => void annotate()}
                                    >
                                      حفظ
                                    </button>
                                    <button
                                      type="button"
                                      className={button}
                                      disabled={savingNote}
                                      onClick={() => editNote(undefined)}
                                    >
                                      إلغاء
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  disabled={!!draft}
                                  className={button + ' max-w-56 whitespace-pre-wrap break-words'}
                                  onClick={() => editNote({ row: row.id, text: data.annotations[row.id] || '' })}
                                >
                                  <Plus size={15} />
                                  {data.annotations[row.id] || 'ملاحظة'}
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {data.matching > 35 && (
                  <div className="mt-3 flex items-center justify-center gap-3">
                    <button type="button" className={button} disabled={page === 1} onClick={() => setPage(page - 1)}>
                      السابق
                    </button>
                    {page} من {Math.ceil(data.matching / 35)}
                    <button
                      type="button"
                      className={button}
                      disabled={page * 35 >= data.matching}
                      onClick={() => setPage(page + 1)}
                    >
                      التالي
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          <details className={block}>
            <summary className="cursor-pointer font-bold">مصادر الأرقام وملاحظات القراءة</summary>
            <ul className="mt-2 list-inside list-disc space-y-1">
              {data.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </details>
        </>
      )}
    </>
  );
}
