import { useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { addDaysIso, arabicDate } from '../../shared/dates';
import { appLocale } from '../../shared/dateFormat';
import { stationWall } from '../../shared/stationTime';
import type { CompletedWorkLogItem, PendingCgWorkLogItem } from '../../shared/workLogCompletedWork';
import type { RecordEntry } from './WorkLogPanel';
import { FilterTabs } from '../common/FilterTabs';

type Period = 'day' | 'week' | 'month' | 'all';
type Kind = 'manual' | 'task' | 'productionCard' | 'cgBulletin' | 'cgDaily';
type Status = RecordEntry['status'] | 'completed';

type Row = {
  key: string;
  title: string;
  subtitle?: string;
  date: string;
  kind: Kind;
  status: Status;
} & ({ entry: RecordEntry; completion?: never } | { entry?: never; completion: CompletedWorkLogItem } | { entry?: never; completion?: never });

const labels: Record<Kind, { label: string; tone: string }> = {
  manual: { label: 'سجل يدوي', tone: 'bg-slate-100 text-slate-700' },
  task: { label: 'مهمة', tone: 'bg-blue-50 text-blue-800' },
  productionCard: { label: 'تكليف', tone: 'bg-violet-50 text-violet-800' },
  cgBulletin: { label: 'إعداد موجز', tone: 'bg-sky-50 text-sky-800' },
  cgDaily: { label: 'متابعة العواجل والشريط', tone: 'bg-sky-50 text-sky-800' },
};
const statuses: Record<Status, { label: string; tone: string }> = {
  recorded: { label: 'مسجّل', tone: 'bg-slate-100 text-slate-700' },
  pending: { label: 'بانتظار الاعتماد', tone: 'bg-amber-50 text-amber-800' },
  approved: { label: 'معتمد', tone: 'bg-emerald-50 text-emerald-800' },
  returned: { label: 'معاد للتعديل', tone: 'bg-rose-50 text-rose-800' },
  completed: { label: 'منجز', tone: 'bg-emerald-50 text-emerald-800' },
};
const periods = [{ id: 'day', label: 'اليوم' }, { id: 'week', label: 'الأسبوع' },
  { id: 'month', label: 'الشهر' }, { id: 'all', label: 'الكل' }] satisfies { id: Period; label: string }[];
const pageSize = 25;
const control = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 text-slate-900';
const button = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const wide = 'hidden px-3 py-3 lg:table-cell';
const pill = 'inline-block rounded-lg px-2 py-1 text-xs font-semibold';

function moveMonth(date: string, shift: number): string {
  const [year, month] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1 + shift, 1)).toISOString().slice(0, 10);
}

function periodRange(date: string, period: Period) {
  if (period === 'all') return null;
  if (period === 'day') return { from: date, to: date };
  if (period === 'month') return { from: moveMonth(date, 0), to: addDaysIso(moveMonth(date, 1), -1) };
  const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
  const from = addDaysIso(date, -((weekday + 1) % 7));
  return { from, to: addDaysIso(from, 6) };
}

function completionKind(item: CompletedWorkLogItem): Kind {
  const kind = item.source.kind;
  return kind === 'task' || kind === 'cgBulletin' || kind === 'cgDaily' ? kind : 'productionCard';
}

function manualTitle(entry: RecordEntry): string {
  for (const value of [entry.values.summary, entry.values.result, entry.values.subject]) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return entry.templateSnapshot.title;
}

export function WorkLogEntriesTable({ entries, completed, pendingCg, showReviewFilter, date, onDateChange, zone, originalPath, onOpenLink, renderDetails, actions, describeEmployee }: {
  entries: RecordEntry[];
  completed: CompletedWorkLogItem[];
  pendingCg: PendingCgWorkLogItem[];
  showReviewFilter: boolean;
  date: string;
  zone: string;
  onDateChange: (date: string) => void;
  originalPath: (item: CompletedWorkLogItem) => string | undefined;
  onOpenLink?: (path: string) => void;
  renderDetails: (entry: RecordEntry) => ReactNode;
  actions?: ReactNode;
  describeEmployee: (id: string) => string | undefined;
}) {
  const [period, setPeriod] = useState<Period>('week');
  const [source, setSource] = useState<Kind | ''>('');
  const [status, setStatus] = useState<Status | ''>('');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<string | null>(null);
  const bounds = periodRange(date, period);
  const rows: Row[] = [
    ...entries.map((entry): Row => ({
      key: 'entry:' + entry.id, title: manualTitle(entry), subtitle: entry.employeeName,
      date: entry.workDate, kind: 'manual', status: entry.status, entry,
    })),
    ...completed.map((completion): Row => ({
      key: 'automatic:' + completion.id, title: completion.title, subtitle: describeEmployee(completion.employeeId),
      date: completion.workDate || stationWall(Date.parse(completion.completedAt), zone).date,
      kind: completionKind(completion), status: completion.reviewStatus ?? 'completed', completion,
    })),
    ...pendingCg.map((item): Row => ({
      key: 'cg-review:' + item.id, title: item.title, subtitle: describeEmployee(item.employeeId),
      date: item.workDate, kind: item.kind, status: 'pending',
    })),
  ];
  const pending = entries.filter(entry => entry.status === 'pending' && entry.canReview).length;
  const visible = rows.filter(row => (!bounds || (row.date >= bounds.from && row.date <= bounds.to)) &&
      (!source || row.kind === source) && (!status || row.status === status))
    .sort((left, right) => right.date.localeCompare(left.date) || left.title.localeCompare(right.title, 'ar'));
  const totalPages = Math.max(1, Math.ceil(visible.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const offset = (currentPage - 1) * pageSize;
  const pageRows = visible.slice(offset, offset + pageSize);
  const count = new Intl.NumberFormat(appLocale());
  const shiftPeriod = (direction: -1 | 1) => {
    onDateChange(period === 'month' ? moveMonth(date, direction) : addDaysIso(date, direction * (period === 'week' ? 7 : 1)));
    setPage(1);
  };

  return <section className="min-w-0 rounded-xl border border-slate-200 bg-white" aria-labelledby="work-log-entries-title">
    <header className="grid gap-3 px-3 py-4 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="work-log-entries-title" className="text-base font-bold">الإنجازات المسجّلة</h2>
        {actions}
        {showReviewFilter && pending > 0 && <button type="button" className={button}
          onClick={() => { setPeriod('all'); setSource('manual'); setStatus('pending'); setPage(1); }}>
          بانتظار اعتمادك · {count.format(pending)}
        </button>}
      </div>
      <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))]">
        <div className="grid min-w-0 gap-2">
          <FilterTabs label="عرض سجل العمل" tabs={periods} active={period} onChange={next => { setPeriod(next); setPage(1); }} />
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
        </div>
        <label className="grid min-w-0 content-start gap-1 text-xs font-semibold">نوع العمل
          <select className={control} value={source} onChange={event => { setSource(event.target.value as Kind | ''); setPage(1); }}>
            <option value="">كل الأنواع</option>
            {Object.entries(labels).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
          </select>
        </label>
        <label className="grid min-w-0 content-start gap-1 text-xs font-semibold">حالة الإنجاز
          <select className={control} value={status} onChange={event => { setStatus(event.target.value as Status | ''); setPage(1); }}>
            <option value="">كل الحالات</option>
            {Object.entries(statuses).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
          </select>
        </label>
      </div>
    </header>
    {pageRows.length > 0 ? <table className="w-full table-fixed text-start">
      <caption className="sr-only">سجل الإنجازات والأعمال المنجزة</caption>
      <thead className="border-y border-slate-200 bg-slate-50 text-xs text-slate-700">
        <tr>
          <th scope="col" className="px-3 py-3 text-start sm:px-5">العمل</th>
          <th scope="col" className={wide + ' w-32 text-start'}>النوع</th>
          <th scope="col" className={wide + ' w-32 text-start'}>الحالة</th>
          <th scope="col" className={wide + ' w-32 text-start'}>تاريخ العمل</th>
          <th scope="col" className="w-20 px-2 py-3 text-start lg:w-28">الإجراء</th>
        </tr>
      </thead>
      {pageRows.map(row => {
        const sourceStyle = labels[row.kind];
        const statusStyle = statuses[row.status];
        const path = row.completion && originalPath(row.completion);
        const isExpanded = expanded === row.key;
        return <tbody key={row.key} className="border-b border-slate-200 last:border-b-0">
          <tr className="align-top">
            <th scope="row" className="px-3 py-3 text-start font-normal sm:px-5">
              <p dir="auto" className="break-words font-semibold leading-relaxed">{row.title}</p>
              {row.subtitle && <p dir="auto" className="mt-0.5 break-words text-xs text-slate-600">{row.subtitle}</p>}
              <div className="mt-2 flex flex-wrap items-center gap-1 lg:hidden">
                <span className={pill + ' ' + sourceStyle.tone}>{sourceStyle.label}</span>
                <span className={pill + ' ' + statusStyle.tone}>{statusStyle.label}</span>
              </div>
              <time dateTime={row.date} className="mt-1 block text-xs text-slate-600 lg:hidden">{arabicDate(row.date)}</time>
            </th>
            <td className={wide}><span className={pill + ' ' + sourceStyle.tone}>{sourceStyle.label}</span></td>
            <td className={wide}><span className={pill + ' ' + statusStyle.tone}>{statusStyle.label}</span></td>
            <td className={wide}><time dateTime={row.date} className="text-xs text-slate-600">{arabicDate(row.date)}</time></td>
            <td className="px-1 py-2">
              {row.entry ? <button type="button" aria-expanded={isExpanded} className="min-h-11 rounded-lg px-2 text-xs font-semibold text-blue-700 hover:bg-blue-50"
                onClick={() => setExpanded(current => current === row.key ? null : row.key)}>
                {isExpanded ? 'طيّ التفاصيل' : row.entry.canReview && row.status === 'pending' ? 'مراجعة' : 'التفاصيل'}
              </button> : path && onOpenLink ? <button type="button" className="min-h-11 rounded-lg px-2 text-xs font-semibold text-blue-700 hover:bg-blue-50"
                onClick={() => onOpenLink(path)}>فتح الأصل</button> : null}
            </td>
          </tr>
          {isExpanded && row.entry && <tr>
            <td colSpan={5} className="break-words border-t border-slate-200 bg-slate-50 px-3 py-3 sm:px-5">{renderDetails(row.entry)}</td>
          </tr>}
        </tbody>;
      })}
    </table> : <p role="status" className="border-t border-slate-200 px-4 py-6 text-sm text-slate-700">
      {rows.length ? 'لا توجد أعمال تطابق الفترة أو عوامل التصفية المحددة.' : 'لا توجد إنجازات مسجّلة.'}
    </p>}
    {totalPages > 1 && <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-3 py-3 sm:px-5">
      <p aria-live="polite" className="text-xs text-slate-600">
        {count.format(offset + 1)}–{count.format(offset + pageRows.length)} من {count.format(visible.length)}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>الصفحة السابقة</button>
        <button type="button" className={button} disabled={currentPage === totalPages} onClick={() => setPage(currentPage + 1)}>الصفحة التالية</button>
      </div>
    </footer>}
  </section>;
}
