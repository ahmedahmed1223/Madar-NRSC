import { GregorianDateField } from '../common/GregorianDateReadback';
import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, ChevronRight, ClipboardCheck, RefreshCw, Users } from 'lucide-react';
import type { User } from '../../types';
import { apiService } from '../../services/api';
import { apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { RbacService } from '../../services/rbacService';
import { useLiveData } from '../../hooks/useLiveData';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { navigateTo } from '../../services/uiEvents';
import { addDaysIso, arabicDate, stationTimeZone } from '../../shared/dates';
import { stationWall } from '../../shared/stationTime';
import { managementAccess } from '../../shared/managementReports';
import type { RosterCenterResponse, RosterCenterCoverageDay, RosterCenterCoveragePeriod } from '../../shared/rosterCenter';
import type { WorkItem } from '../../shared/workload';
import type { workLogReport } from '../../shared/workLogReport';
import {
  hrReportScopes, validHrRange, summarizeHrRoster, summarizeHrLeaves, scopeHrWorkload, hrConflictLabels,
  type HrReportScope, type HrCoverageSummary, type HrRosterSummary, type HrLeaveSummary, type HrLeaveRow, type HrWorkload,
} from '../../shared/hrReports';
import { TrendChart } from './AnalyticCharts';

const panel = 'min-w-0 rounded-xl border border-slate-200 bg-white p-3 sm:p-4';
const button = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-600';
const field = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900';
const number = new Intl.NumberFormat('ar', { maximumFractionDigits: 1 });
const fmt = (value: number | null | undefined) => typeof value === 'number' && Number.isFinite(value) ? number.format(value) : '—';

export function canOpenHrReports(user: User): boolean {
  const can = (permission: string) => RbacService.hasPermission(user, permission);
  if (!user?.isActive || user.deletedAt || !managementAccess(can) || user.customPermissions?.includes('!reports.view_admin')
    || !RbacService.canOpenScreen(user, 'reports') || !RbacService.canOpenScreen(user, 'roster')) return false;
  return hrReportScopes(user, can, apiService.getSettings()).length > 0;
}

type Source<T> = { kind: 'ready'; data: T } | { kind: 'denied' | 'unavailable' };
type Achievements = { counted: number; employees: { id: string; counted: number }[] };
type Snapshot = { roster: HrRosterSummary; leaves: Source<HrLeaveSummary>; achievements: Source<Achievements>; workload: Source<HrWorkload>; readAt: number };
type Load = { key: string; snapshot?: Snapshot; error?: string };

function sourceStatus<T>(source: Source<T>) {
  return source.kind === 'denied' ? 'غير متاح لهذا الحساب' : source.kind === 'unavailable' ? 'تعذّر تحميل المصدر؛ أعد التحديث' : '';
}
const safeSource = async <T,>(allowed: boolean, read: () => Promise<T>): Promise<Source<T>> => {
  if (!allowed) return { kind: 'denied' };
  try { return { kind: 'ready', data: await read() }; }
  catch { return { kind: 'unavailable' }; }
};
const finiteNonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

async function readHrSnapshot(scope: HrReportScope, zone: string, canLoadWork: boolean, signal: AbortSignal): Promise<Snapshot> {
  const query = new URLSearchParams({ stationId: scope.stationId, departmentId: scope.departmentId, from: scope.from, to: scope.to });
  const center = await apiFetch<RosterCenterResponse>('/api/v1/roster-center?' + query, { signal, cache: 'no-store' });
  // Delegates have limited planning access but are not HR reporting managers.
  if (!center.canManagePolicy) throw new Error('لا تملك صلاحية تقرير هذا القسم والمحطة.');
  const roster = summarizeHrRoster(center, scope, zone);
  // Immediately project the approved roster source. Never put leave/swap notes,
  // personal details, draft contents or raw work titles into React state.
  const members = roster.members.map(({ id, name }) => ({ id, name }));
  const [leaves, achievements, workload] = await Promise.all([
    safeSource(true, async () => {
      const response = await apiFetch<{ rows: HrLeaveRow[]; canManage: boolean }>('/api/v1/roster-leaves?' + new URLSearchParams({
        departmentId: scope.departmentId, from: scope.from, to: scope.to,
      }), { signal, cache: 'no-store' });
      if (!response.canManage || !Array.isArray(response.rows)) throw new Error('leave unavailable');
      return summarizeHrLeaves(response.rows, members, scope);
    }),
    safeSource(center.canReadAchievements && RbacService.hasPermission(apiService.getCurrentUser(), 'workLog.view'), async () => {
      type Report = Pick<ReturnType<typeof workLogReport>, 'totals' | 'employees'>;
      const response = await apiFetch<{ canReport?: boolean; report?: Report }>('/api/v1/work-log?' + new URLSearchParams({ ...Object.fromEntries(query), includeRows: '0' }), { signal, cache: 'no-store' });
      if (!response.canReport || !finiteNonnegative(response.report?.totals.counted) || !Array.isArray(response.report?.employees)) throw new Error('achievements unavailable');
      const ids = new Set(members.map(member => member.id));
      return { counted: response.report!.totals.counted, employees: response.report!.employees
        .filter(row => ids.has(row.id) && finiteNonnegative(row.counted)).map(({ id, counted }) => ({ id, counted })) };
    }),
    safeSource(canLoadWork, async () => {
      const response = await apiFetch<{ complete: boolean; items: WorkItem[] }>('/api/v1/data/workload-summary', { signal, cache: 'no-store' });
      if (response.complete !== true || !Array.isArray(response.items)) throw new Error('workload unavailable');
      const projected = scopeHrWorkload(response.items, members, scope, zone);
      if (!projected) throw new Error('invalid period');
      return projected;
    }),
  ]);
  return { roster, leaves, achievements, workload, readAt: Date.now() };
}

function Metric({ title, value, note }: { title: string; value: number | null; note?: string }) {
  return <div className={panel + ' space-y-1'}>
    <dt className="text-xs font-semibold text-slate-600">{title}</dt>
    <dd className="font-mono text-xl font-bold tabular-nums text-slate-900">{fmt(value)}</dd>
    {note && <p className="text-xs text-slate-600">{note}</p>}
  </div>;
}

function CoverageTable({ summary, title, forecast, details }: { summary: HrCoverageSummary; title: string; forecast?: boolean; details: 'day' | 'shift' }) {
  const rows: (RosterCenterCoverageDay | RosterCenterCoveragePeriod)[] = details === 'day' ? summary.coverage : summary.periodCoverage;
  return <section aria-label={title} className={panel + ' space-y-3 ' + (forecast ? 'border-dashed' : '')}>
    <div className="flex flex-wrap justify-between gap-2">
      <div>
        <h2 className="text-sm font-bold text-slate-900">{title}</h2>
        <p className="text-xs text-slate-600">{forecast ? 'توقّع فقط بعد نشر المسودة المحفوظة، وليس دوامًا منشورًا.' : 'تغطية الجدول المنشور بعد احتساب الإجازات المعتمدة من الخادم.'}</p>
      </div>
      <span className={'self-start rounded-lg px-2 py-1 text-xs font-semibold ' + (summary.shortPeriods || summary.shortDays ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-700')}>
        نقص التغطية: {fmt(summary.shortDays)} يوم · {fmt(summary.shortPeriods)} فترة
      </span>
    </div>
    {!rows.length ? <p className="text-sm text-slate-600">لا توجد فترات معروضة في هذا النطاق.</p> :
      <div role="region" aria-label={title + ' – جدول قابل للتمرير'} tabIndex={0} className="max-h-[28rem] overflow-auto rounded-lg border border-slate-200 focus-visible:ring-2 focus-visible:ring-blue-600">
        <table className="min-w-[36rem] w-full text-sm text-start">
          <thead className="sticky top-0 bg-slate-100 text-xs text-slate-700"><tr>
            <th scope="col" className="p-2 text-start">التاريخ{details === 'shift' ? ' والوردية' : ''}</th>
            <th scope="col" className="p-2 text-start">مجدول</th><th scope="col" className="p-2 text-start">متاح</th>
            <th scope="col" className="p-2 text-start">الحد الأدنى</th><th scope="col" className="p-2 text-start">الحالة</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-200">{rows.map(row => {
            const short = row.minimum > 0 && row.available < row.minimum;
            return <tr key={row.date + ('shiftId' in row ? ':' + row.shiftId : '')} className="align-top">
              <th scope="row" className="p-2 text-start font-semibold"><time dateTime={row.date}>{arabicDate(row.date)}</time>
                {'shiftId' in row && <p className="text-xs font-normal text-slate-600">{row.label} · <bdi dir="ltr">{row.start}–{row.end}</bdi></p>}
              </th>
              <td className="p-2 tabular-nums">{fmt(row.planned)}</td><td className="p-2 tabular-nums">{fmt(row.available)}</td>
              <td className="p-2">{row.minimum > 0 ? fmt(row.minimum) : 'غير محدد'}</td>
              <td className="p-2"><span className={short ? 'font-semibold text-amber-800' : 'text-slate-700'}>{row.minimum <= 0 ? 'دون حد أدنى' : short ? 'نقص التغطية' : 'مستوفى'}</span></td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
  </section>;
}

export function HrReportsView({ onBack }: { onBack: () => void }) {
  const actor = apiService.getCurrentUser();
  const revision = useLiveData(['users', 'roles', 'settings', 'roster', 'rosterPlans']);
  const { isOnline } = useOnlineStatus();
  const settings = apiService.getSettings();
  const zone = stationTimeZone(settings.defaultTimezone) ?? 'UTC';
  const can = (permission: string) => RbacService.hasPermission(actor, permission);
  const allowed = canOpenHrReports(actor);
  const options = useMemo(() => allowed ? hrReportScopes(actor, permission => RbacService.hasPermission(actor, permission), apiService.getSettings()) : [],
    // Settings/roles are authoritative live collections; no old scope can survive their revision.
    [allowed, actor.id, revision]);
  const stations = [...new Map(options.map(option => [option.stationId, option.stationName])).entries()];
  const [stationChoice, setStationChoice] = useState(actor.stationId || '');
  const stationId = stations.some(([id]) => id === stationChoice) ? stationChoice : stations[0]?.[0] || '';
  const departments = options.filter(option => option.stationId === stationId);
  const [departmentChoice, setDepartmentChoice] = useState(actor.departmentId || '');
  const departmentId = departments.some(option => option.departmentId === departmentChoice) ? departmentChoice : departments[0]?.departmentId || '';
  const today = stationWall(Date.now(), zone).date;
  const [range, setRange] = useState(() => ({ from: addDaysIso(today, -6), to: today }));
  const [details, setDetails] = useState<'day' | 'shift'>('shift');
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Load>();
  const scope: HrReportScope = { stationId, departmentId, ...range };
  const sessionScope = dataStore.workspaceEntryScope(actor.id);
  const valid = !!sessionScope && allowed && !!stationId && !!departmentId && validHrRange(range);
  const key = JSON.stringify([sessionScope, revision, stationId, departmentId, range.from, range.to, attempt, isOnline]);
  const canLoadWork = RbacService.canOpenScreen(actor, 'workload') && RbacService.canUseModule(actor, 'reports') &&
    (can('workload.view') || can('workload.view_department') || can('workload.view_all'));
  const snapshot = valid && isOnline && loaded?.key === key ? loaded.snapshot : undefined;
  const error = loaded?.key === key ? loaded.error : undefined;
  useEffect(() => {
    if (!valid || !isOnline || !sessionScope) return;
    const controller = new AbortController();
    const sameScope = () => !controller.signal.aborted && dataStore.workspaceEntryScope(actor.id) === sessionScope;
    void readHrSnapshot(scope, zone, canLoadWork, controller.signal).then(data => {
      if (sameScope()) setLoaded({ key, snapshot: data });
    }).catch(() => {
      if (sameScope()) setLoaded({ key, error: 'تعذّر تحميل تقرير هذا النطاق. تحقق من الاتصال والصلاحية وأعد المحاولة.' });
    });
    return () => controller.abort();
    // The key fences every request to the current scope, range and account.
  }, [valid, key, isOnline, canLoadWork, zone, sessionScope]);

  const setDays = (days: number) => setRange({ from: addDaysIso(today, -(days - 1)), to: today });
  const selected = options.find(option => option.stationId === stationId && option.departmentId === departmentId);
  return <div data-midone-workspace="hr-reports" className="min-w-0 space-y-4">
    <header className="workspace-heading flex flex-wrap items-center justify-between gap-2">
      <div><h1 className="text-xl font-bold text-slate-900">تقارير الموارد البشرية</h1>
        <p className="text-sm text-slate-600">الدوام المخطط والتغطية والإجازات والأعمال الموثقة · قراءة فقط</p></div>
      <button type="button" className={button} onClick={onBack}><ChevronRight size={16} aria-hidden="true" />العودة إلى التقارير</button>
    </header>
    {!allowed ? <p role="status" className={panel}>هذه التقارير متاحة فقط لمن يدير نطاق دوام مصرحًا به.</p> : <>
      <section aria-label="نطاق تقرير الموارد البشرية" className={panel + ' space-y-3'}>
        <div className="grid min-w-0 gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <label className="grid min-w-0 gap-1 text-xs font-semibold">المحطة
            <select aria-label="المحطة" value={stationId} className={field} onChange={event => { setStationChoice(event.target.value); setDepartmentChoice(''); }}>
              {stations.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs font-semibold">القسم
            <select aria-label="القسم" value={departmentId} className={field} onChange={event => setDepartmentChoice(event.target.value)}>
              {departments.map(option => <option key={option.departmentId} value={option.departmentId}>{option.departmentName}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs font-semibold">من يوم
            <GregorianDateField type="date" aria-label="من يوم" className={field} value={range.from} max={range.to || undefined} onChange={event => setRange(value => ({ ...value, from: event.target.value }))} />
          </label>
          <label className="grid min-w-0 gap-1 text-xs font-semibold">إلى يوم
            <GregorianDateField type="date" aria-label="إلى يوم" className={field} value={range.to} min={range.from || undefined} onChange={event => setRange(value => ({ ...value, to: event.target.value }))} />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={button} onClick={() => setDays(7)}>آخر ٧ أيام</button>
          <button type="button" className={button} onClick={() => setDays(30)}>آخر ٣٠ يومًا</button>
          <button type="button" className={button} disabled={!valid || !isOnline} onClick={() => setAttempt(value => value + 1)}><RefreshCw size={15} aria-hidden="true" />تحديث التقرير</button>
          <p className="text-xs text-slate-600">الفترة تشمل أول وآخر يوم حسب توقيت الدوام المخصص للنظام ({zone}). الحد الأقصى ٣١ يومًا.</p>
        </div>
        {!validHrRange(range) && <p role="alert" className="text-sm font-semibold text-amber-800">اختر فترة صحيحة لا تتجاوز ٣١ يومًا.</p>}
      </section>
      {!isOnline && <p role="status" className={panel}>لا يوجد اتصال بالخادم؛ لا نعرض تقريرًا قديمًا على أنه تقرير الفترة الحالية.</p>}
      {valid && isOnline && !snapshot && !error && <p role="status" className={panel}>جارٍ قراءة التقرير المصرح به…</p>}
      {error && <div role="alert" className={panel + ' flex flex-wrap items-center gap-2'}><p className="text-sm text-amber-800">{error}</p><button className={button} onClick={() => setAttempt(value => value + 1)}>إعادة المحاولة</button></div>}
      {snapshot && <div className="min-w-0 space-y-4" data-testid="hr-report-loaded">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
          <span>{selected?.stationName} · {selected?.departmentName} · {arabicDate(range.from)} إلى {arabicDate(range.to)}</span>
          <span>آخر قراءة: <bdi>{new Date(snapshot.readAt).toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit', timeZone: zone })}</bdi> ({zone})</span>
        </div>
        <dl className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
          <Metric title="الأفراد النشطون" value={snapshot.roster.members.length} note="أعضاء القسم والمحطة في مركز الدوام" />
          <Metric title="المناوبات المنشورة" value={snapshot.roster.plannedShifts} />
          <Metric title="ساعات الدوام المخططة" value={snapshot.roster.plannedHours} note="مخططة وليست حضورًا فعليًا" />
          <Metric title="فترات بنقص تغطية" value={snapshot.roster.published.shortPeriods} note={fmt(snapshot.roster.published.thresholdPeriods) + ' فترة بحد أدنى محدد'} />
          <Metric title="الإنجازات المحتسبة" value={snapshot.achievements.kind === 'ready' ? snapshot.achievements.data.counted : null} note={sourceStatus(snapshot.achievements) || 'سجل العمل المؤكد للفترة والنطاق'} />
        </dl>
        <section className={panel + ' space-y-2'}>
          <h2 className="flex items-center gap-2 text-sm font-bold"><CalendarDays size={16} aria-hidden="true" className="text-blue-700" />الدوام المنشور والتغطية</h2>
          {snapshot.roster.published.coverage.length > 1 && <TrendChart title="التغطية المنشورة حسب اليوم" description="المتاح بعد الإجازات؛ لا تظهر حدود دنيا غير محددة على الرسم."
            points={snapshot.roster.published.coverage.map(row => ({ id: row.date, label: row.date.slice(5), values: [row.planned, row.available, row.minimum > 0 ? row.minimum : null] }))}
            series={[{ id:'planned',label:'مجدول',tone:'blue' },{ id:'available',label:'متاح',tone:'emerald' },{ id:'minimum',label:'الحد الأدنى',tone:'amber' }]} unit="فرد" />}
          <div role="group" aria-label="تفصيل التغطية" className="flex flex-wrap gap-2">
            <button type="button" className={button + (details === 'day' ? ' border-blue-600 text-blue-800 bg-blue-50' : '')} aria-pressed={details === 'day'} onClick={() => setDetails('day')}>حسب اليوم</button>
            <button type="button" className={button + (details === 'shift' ? ' border-blue-600 text-blue-800 bg-blue-50' : '')} aria-pressed={details === 'shift'} onClick={() => setDetails('shift')}>حسب الوردية</button>
          </div>
        </section>
        <CoverageTable summary={snapshot.roster.published} title="التغطية المنشورة" details={details} />
        {snapshot.roster.forecast ? <CoverageTable summary={snapshot.roster.forecast} title="التغطية المتوقعة بعد نشر المسودة" details={details} forecast /> :
          <p className={panel + ' text-sm text-slate-600'}>{snapshot.roster.savedDraft ? 'لا توجد تغطية متوقعة قابلة للاعتماد؛ راجع تعارضات المسودة.' : 'لا توجد مسودة محفوظة لهذه الفترة، لذلك لا يوجد توقع للتغطية.'}</p>}
        <section aria-label="الإجازات والموافقات والتعارضات" className={panel + ' space-y-3'}>
          <h2 className="flex items-center gap-2 text-sm font-bold"><ClipboardCheck size={16} aria-hidden="true" className="text-blue-700" />الإجازات والموافقات والتعارضات</h2>
          <p className="text-xs text-slate-600">إجماليات تشغيلية فقط؛ لا تعرض أسباب الإجازات أو الملاحظات الخاصة.</p>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Metric title="إجازات معتمدة في الفترة" value={snapshot.roster.approvedLeaves} note="من مركز الدوام؛ ليست أيام غياب فعلية" />
            <Metric title="مناوبات منشورة تتقاطع مع إجازة" value={snapshot.roster.leaveShiftConflicts} />
            <Metric title="تعارضات المسودة" value={snapshot.roster.draftConflicts.reduce((count, item) => count + item.count, 0)} note={snapshot.roster.savedDraft ? 'عند وجود مسودة لهذه الفترة' : 'لا مسودة محفوظة'} />
            <Metric title="تبديلات ورديات قيد الإجراء" value={snapshot.roster.pendingSwaps} note="بانتظار الموافقة أو قبول الطرف الآخر" />
            <Metric title="تبديلات معتمدة" value={snapshot.roster.approvedSwaps} />
            <Metric title="طلبات إجازة معلقة" value={snapshot.leaves.kind === 'ready' ? snapshot.leaves.data.pending : null} note={sourceStatus(snapshot.leaves)} />
          </dl>
          {snapshot.leaves.kind === 'ready' && <p className="text-xs text-slate-600">حالات طلبات الإجازة ضمن الفترة: معتمدة {fmt(snapshot.leaves.data.approved)} · مرفوضة {fmt(snapshot.leaves.data.rejected)} · مسحوبة {fmt(snapshot.leaves.data.withdrawn)}.</p>}
          {snapshot.roster.draftConflicts.length > 0 && <ul className="flex flex-wrap gap-2" aria-label="تصنيف تعارضات المسودة">{snapshot.roster.draftConflicts.map(item => <li key={item.kind} className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-800">{hrConflictLabels[item.kind]}: {fmt(item.count)}</li>)}</ul>}
          <button type="button" className={button} onClick={() => navigateTo.emit('/roster')}>فتح جدول الدوام ومركز التخطيط والإجازات</button>
        </section>
        <section aria-label="الأعمال والإنجازات حسب الموظف" className={panel + ' space-y-3'}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-bold"><Users size={16} aria-hidden="true" className="text-blue-700" />الأعمال والإنجازات حسب الموظف</h2>
            <div className="flex flex-wrap gap-2">
              {RbacService.canOpenScreen(actor, 'workload') && <button type="button" className={button} onClick={() => navigateTo.emit('/workload')}>الأعباء والأداء</button>}
              {RbacService.canOpenScreen(actor, 'work-log-reports') && <button type="button" className={button} onClick={() => navigateTo.emit('/work-log-reports')}>تقارير سجل العمل</button>}
            </div>
          </div>
          <p className="text-xs text-slate-600">الحمل المفتوح والمتأخر والمتعطل هو الوضع الراهن. الأعمال المكتملة والإنجازات من مصادرها خلال الفترة؛ لا تجمع هذين الرقمين ولا تعتبرهما ساعات حضور.</p>
          {snapshot.workload.kind !== 'ready' && <p role="status" className="text-xs text-slate-600">الأعباء: {sourceStatus(snapshot.workload)}.</p>}
          {snapshot.achievements.kind !== 'ready' && <p role="status" className="text-xs text-slate-600">الإنجازات: {sourceStatus(snapshot.achievements)}.</p>}
          {!snapshot.roster.members.length ? <p className="text-sm text-slate-600">لا يوجد أعضاء نشطون مصرحون في هذا النطاق.</p> :
            <div role="region" aria-label="جدول الموظفين – قابل للتمرير" tabIndex={0} className="max-h-[28rem] overflow-auto rounded-lg border border-slate-200">
              <table className="w-full min-w-[49rem] text-sm">
                <thead className="sticky top-0 bg-slate-100 text-xs text-slate-700"><tr>{['الموظف','مناوبات مخططة','ساعات مخططة','مفتوحة الآن','متأخرة الآن','متعطلة الآن','أعمال مكتملة','إنجازات محتسبة'].map(label => <th className="p-2 text-start" key={label} scope="col">{label}</th>)}</tr></thead>
                <tbody className="divide-y divide-slate-200">{snapshot.roster.members.map(member => {
                  const load = snapshot.workload.kind === 'ready' ? snapshot.workload.data.find(row => row.id === member.id) : undefined;
                  const achieved = snapshot.achievements.kind === 'ready' ? snapshot.achievements.data.employees.find(row => row.id === member.id)?.counted ?? 0 : null;
                  return <tr key={member.id}><th className="p-2 text-start font-semibold" scope="row">{member.name}</th>
                    {[member.plannedShifts, member.plannedHours, load?.open, load?.overdue, load?.blocked, load?.done, achieved].map((value, index) => <td key={index} className="p-2 tabular-nums">{fmt(value)}</td>)}</tr>;
                })}</tbody>
              </table>
            </div>}
        </section>
        <aside className={panel + ' space-y-1'} aria-label="حدود بيانات الموارد البشرية">
          <h2 className="font-semibold text-slate-900 text-sm">حدود مصادر البيانات</h2>
          <p className="text-sm text-slate-600">الحضور الفعلي والانصراف والساعات الإضافية والرواتب: لا يوجد مصدر حضور أو رواتب موثق ضمن هذا التقرير. التدريب: لا يوجد مصدر مصرح به يثبت حضور الدورات أو إتمامها.</p>
        </aside>
      </div>}
    </>}
  </div>;
}
