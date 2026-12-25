import { useEffect, useState } from 'react';
import { ArrowUpLeft, BarChart3, CalendarDays, ClipboardList, ListChecks, NotebookPen, Video } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { addDaysIso } from '../../shared/dates';

export interface OverviewSection {
  id: 'tasks' | 'cards' | 'bulletins' | 'programs' | 'work-log';
  rows: { label: string; count: number; detail: string; tone?: 'warning'; path?: string }[];
}
const labels = {
  tasks: { name: 'المهام', icon: ListChecks, link: 'فتح المهام' },
  cards: { name: 'التكليفات', icon: ClipboardList, link: 'فتح التكليفات' },
  bulletins: { name: 'النشرات', icon: CalendarDays, link: 'فتح النشرات' },
  programs: { name: 'البرامج', icon: Video, link: 'فتح البرامج' },
  'work-log': { name: 'سجل العمل', icon: NotebookPen, link: 'فتح سجل عملي' },
};
interface WorkLogTotals { recorded: number; approved: number; pending: number; returned: number }

export function OperationalOverview({ sections, today, canReviewWorkLog, canOpenPersonalLog, onNavigate }: {
  sections: OverviewSection[]; today: string; canReviewWorkLog: boolean; canOpenPersonalLog: boolean; onNavigate: (view: string) => void;
}) {
  const [selected, setSelected] = useState<OverviewSection['id']>();
  const [attempt, setAttempt] = useState(0);
  const [highlight, setHighlight] = useState('');
  const [period, setPeriod] = useState(7);
  const [teamSelected, setTeamSelected] = useState(false);
  const [workLog, setWorkLog] = useState<{ data?: WorkLogTotals; error?: boolean }>();
  const section = sections.find(item => item.id === selected) || sections[0];
  const teamLog = canReviewWorkLog && (teamSelected || !canOpenPersonalLog);
  const fetchLog = section?.id === 'work-log' && (canOpenPersonalLog || canReviewWorkLog);
  useEffect(() => {
    if (!fetchLog) return;
    const controller = new AbortController();
    setWorkLog(undefined);
    const query = new URLSearchParams({ from: addDaysIso(today, 1 - period), to: today, page: '1', pageSize: '25' });
    if (teamLog) query.set('includeRows', '0');
    const endpoint = teamLog ? '/api/v1/work-log' : '/api/v1/work-log/mine';
    void apiFetch<{ totals?: WorkLogTotals; report?: { totals: WorkLogTotals } }>(endpoint + '?' + query, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        const totals = teamLog ? result.report?.totals : result.totals;
        setWorkLog(totals ? { data: totals } : { error: true });
      })
      .catch(() => { if (!controller.signal.aborted) setWorkLog({ error: true }); });
    return () => controller.abort();
  }, [fetchLog, period, today, teamLog, attempt]);
  if (!section) return null;
  const data = workLog?.data;
  const rows: OverviewSection['rows'] = section.id === 'work-log' ? !data ? [] : [
    { label: 'موثّق', count: data.recorded, detail: 'إجمالي الإنجازات المسجلة في الفترة والنطاق المحددين.' },
    { label: 'معتمد', count: data.approved, detail: 'الإنجازات التي اكتمل اعتمادها في الفترة المحددة.' },
    { label: 'بانتظار المراجعة', count: data.pending, detail: 'الإنجازات المرسلة التي ما زالت بانتظار قرار المسؤول.' },
    { label: 'مُعاد للتعديل', count: data.returned, detail: 'الإنجازات التي طلب المسؤول تعديلها قبل إعادة إرسالها.' },
  ] : section.rows;
  const max = Math.max(1, ...rows.map(row => row.count));
  const active = rows.find(row => row.label === highlight);
  const activeDetail = active?.detail?.trim().replace(/^[·.\s]+/, '').trim();
  const activePath = active?.path;
  return <section className="midone-panel midone-dashboard-overview space-y-3 rounded-xl border border-slate-200 bg-white p-4" aria-labelledby="operational-overview-title">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="operational-overview-title" className="flex items-center gap-2 font-bold text-slate-900">
        <BarChart3 className="size-4 text-blue-700" aria-hidden /> نظرة على العمل
      </h2>
      {section.id === 'work-log' && fetchLog && <label className="flex items-center gap-2 text-sm">
        الفترة <select className="min-h-11 rounded border border-slate-300 bg-white px-2" value={period} onChange={event => setPeriod(Number(event.target.value))}>
          <option value={1}>اليوم</option><option value={7}>آخر 7 أيام</option><option value={30}>آخر 30 يومًا</option>
        </select>
      </label>}
    </header>
    <div className="flex flex-wrap gap-2" role="group" aria-label="مجال العمل المعروض">
      {sections.map(item => {
        const Icon = labels[item.id].icon;
        return <button key={item.id} type="button" aria-pressed={section.id === item.id}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700 aria-pressed:border-blue-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-800"
          onClick={() => { setSelected(item.id); setHighlight(''); }}>
          <Icon className="size-4" aria-hidden /> {labels[item.id].name}
        </button>;
      })}
    </div>
    {fetchLog && canOpenPersonalLog && canReviewWorkLog && <div className="flex gap-2" role="group" aria-label="نطاق سجل العمل">
      <button type="button" className="min-h-11 rounded border px-3 text-sm aria-pressed:border-blue-600 aria-pressed:bg-blue-50" aria-pressed={!teamLog} onClick={() => setTeamSelected(false)}>سجلي</button>
      <button type="button" className="min-h-11 rounded border px-3 text-sm aria-pressed:border-blue-600 aria-pressed:bg-blue-50" aria-pressed={teamLog} onClick={() => setTeamSelected(true)}>سجل الفريق</button>
    </div>}
    {fetchLog && !workLog && <p role="status" className="text-sm text-slate-600">جارٍ تحميل ملخص سجل العمل…</p>}
    {fetchLog && workLog?.error && <div className="flex flex-wrap items-center gap-2">
      <p role="status" className="text-sm text-slate-700">تعذّر تحميل ملخص سجل العمل.</p>
      <button type="button" onClick={() => setAttempt(value => value + 1)} className="min-h-11 rounded-lg px-2 text-sm font-semibold text-blue-700 hover:bg-blue-50">إعادة المحاولة</button>
    </div>}
    {rows.length > 0 && <ul className="space-y-1" aria-label={'توزيع ' + labels[section.id].name}>
      {rows.map(row => <li key={row.label}>
        <button type="button" aria-controls="operational-overview-detail" aria-pressed={active === row}
          onClick={() => setHighlight(active === row ? '' : row.label)}
          className="grid min-h-11 w-full grid-cols-[minmax(0,1fr)_minmax(2rem,2fr)_auto] items-center gap-3 rounded-md px-2 text-start text-sm hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 aria-pressed:bg-blue-50 aria-pressed:text-blue-900">
          <span>{row.label}</span>
          <span aria-hidden className="h-2.5 overflow-hidden rounded-full bg-slate-100">
            <span className={'block h-full rounded-full ' + (row.tone === 'warning' ? 'bg-amber-600' : 'bg-blue-600')} style={{ width: (row.count / max * 100) + '%' }} />
          </span>
          <strong className="text-end tabular-nums">{row.count}</strong>
        </button>
      </li>)}
    </ul>}
    <p id="operational-overview-detail" role="status" aria-label="تفصيل المؤشر" className={active ? 'rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-900' : 'sr-only'}>
      {active && <><strong>{active.label}</strong>{activeDetail ? ` · ${activeDetail}` : ''}</>}
    </p>
    <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-2">
      {activePath && <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded bg-blue-50 px-3 text-sm font-bold text-blue-800 hover:bg-blue-100"
        onClick={() => onNavigate(activePath)}>عرض سجلات المؤشر <ArrowUpLeft className="size-4" aria-hidden /></button>}
      {(section.id !== 'work-log' || canOpenPersonalLog) && <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded px-2 text-sm font-bold text-blue-700 hover:bg-blue-50"
        onClick={() => onNavigate(section.id)}>{labels[section.id].link} <ArrowUpLeft className="size-4" aria-hidden /></button>}
      {section.id === 'work-log' && canReviewWorkLog && <button type="button" className="min-h-11 rounded px-2 text-sm font-bold text-blue-700 hover:bg-blue-50"
        onClick={() => onNavigate('work-log-reports')}>متابعة سجل الفريق</button>}
    </div>
  </section>;
}
