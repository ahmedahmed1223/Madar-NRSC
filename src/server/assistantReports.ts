import { normalizeSearchText } from '../shared/arabicSearch';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import type { AssistantReportQuery } from '../shared/assistantReportQuery';
import { addDaysIso, stationTimeZone } from '../shared/dates';
import { departmentsOf } from '../shared/departments';
import { moduleForScreen } from '../shared/moduleAccess';
import { validProductionRef } from '../shared/productionRelations';
import { sourceLabels, type ManagementDataset, type ManagementMetric, type ManagementQuery } from '../shared/managementReports';
import { findUserRole } from '../shared/rbac';
import { rosterDay, rosterHours } from '../shared/roster';
import { projectRoster } from '../shared/rosterPlans';
import { leavePeriodError } from '../shared/rosterLeaves';
import { canOpenScreen } from '../shared/screens';
import { stationWall } from '../shared/stationTime';
import { stationsOf } from '../shared/stations';
import { pendingCgWorkLog } from '../shared/workLogCompletedWork';
import { workLogPeriodBounds } from '../shared/workLogListFilters';
import { filterWorkLogReportEntries, workLogReportTotals, type WorkLogReportEntry } from '../shared/workLogReport';
import { currentBusinessActor, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { availabilityCounts } from './employeeAvailability';
import { canReadGraphicsReport, graphicsReport } from './graphicsReport';
import { managementProduction } from './managementProduction';
import { reportBoundaries, reportEnabled, reportPageReader } from './managementScope';
import { moduleAllowed } from './moduleAccess';
import { stationBindingVisible } from './policy';
import { relatedReader } from './productionRelations';
import { leaveRequestsForUsers } from './rosterLeaves';
import { usageManagement } from './usageManagement';
import { personalProjectCounts } from './workProjects';
import { completionDate, entryStation, reportCompletions } from './workLog';
import { workLogMonitoring } from './workLogMonitoring';

const denied = { kind: 'unavailable', intent: 'assistant-report' } as const;
type DatedQuery = Extract<AssistantReportQuery, { period: string }>;
type Catalogue = Extract<AssistantReportQuery, { topic: 'inventory' }>['collection'];
type Source = {
  title: string; path: '/work-log' | '/work-log-reports' | '/reports/availability' | '/reports/management' | '/my-roster' | '/work-projects' | `/${Exclude<Catalogue, 'projects'>}`;
  scope: string; from: string; to: string; zone: string; asOf: string; note: string;
};
type Summary = {
  kind: 'assistant-report'; source: Source; state: 'partial' | 'empty' | 'complete';
  metrics?: ManagementMetric[]; totals?: ReturnType<typeof workLogReportTotals>;
  records?: { id: string; date: string; template: string }[];
  days?: {date: string; counted: number}[];
};
type Answer = Summary | typeof denied;

function range(db: NewsroomDatabase, period: string, now: number) {
  const zone = stationTimeZone(db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC';
  const today = stationWall(now, zone).date;
  const unit = period.includes('اسبوع') ? 'week' : period.includes('شهر') ? 'month' : 'day';
  const anchor = period.endsWith('الماضي') ? workLogPeriodBounds(today, unit)!.from : today;
  const date = period.endsWith('الماضي') || period === 'امس' ? addDaysIso(anchor, -1) : today;
  return { ...workLogPeriodBounds(date, unit)!, zone, asOf: new Date(now).toISOString() };
}

// Resolve against the permitted catalogue only. A missing or ambiguous name must not drop the filter.
function select(query: DatedQuery, options: { stations: {id: string; name: string}[]; departments: {id: string; name: string}[] }) {
  const unique = (items: {id: string; name: string}[], value?: string) => {
    const matches = items.filter(item => normalizeSearchText(item.name) === value);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const station = unique(options.stations, query.station);
  const department = unique(options.departments, query.department);
  if ((query.station && !station) || (query.department && !department)) return;
  return { stationId: station?.id, departmentId: department?.id,
    label: [station?.name, department?.name].filter(Boolean).join(' · ') || 'الفريق ضمن صلاحياتك' };
}

function workLogSummary(db: NewsroomDatabase, auth: AuthContext, query: DatedQuery, now: number): Answer {
  const mine = query.topic === 'personal';
  if (!auth.can('tasks.view') || !moduleAllowed(auth, 'tasks')) return denied;
  if (mine && !canOpenScreen('tasks', findUserRole(auth.user, auth.roles), auth.can, auth.user.role === 'SUPER_ADMIN')) return denied;
  const monitoring = mine ? undefined : workLogMonitoring(db, auth);
  const scope = monitoring ? select(query, monitoring) : { label: 'سجلي الشخصي', stationId: undefined, departmentId: undefined };
  if (!scope || (monitoring && (!monitoring.available || !monitoring.permitsFilter(scope)))) return denied;
  const source: Source = {
    ...range(db, query.period, now), title: mine ? 'إنجازاتي' : 'إنجازات الفريق', scope: scope.label,
    path: mine ? '/work-log' : '/work-log-reports',
    note: 'الإنجازات المحتسبة تشمل المسجّل والمعتمد بعد دمج التسليم المرتبط. المعلّق والمعاد خارج العدد.',
  };
  const departments = departmentsOf(db.getRow('settings', 'singleton')?.d);
  const allowed = (item: {employeeId: string; stationId?: string; departmentId?: string}) =>
    (monitoring ? monitoring.allows(item) : item.employeeId === auth.user.id) &&
    moduleAllowed(auth, 'tasks', entryStation(item, departments));
  const reader = reportPageReader(db, 10000);
  // Keep all linked deliveries in the snapshot. A historical production step can be reassigned on review.
  const snapshot = {
    workLogEntries: [...reader.read('workLogEntries', mine ? { employeeId: auth.user.id } : undefined)],
    workLogCompletions: [...reader.read('workLogCompletions')],
    tasks: [...reader.read('tasks')],
    productionCards: [...reader.read('productionCards')],
  };
  const partial: Summary = { kind: 'assistant-report', state: 'partial', source };
  if (reader.partial) return partial;
  const damaged = snapshot.workLogCompletions.filter(({d}) => !d.source?.kind || !d.source?.id ||
    (!d.workDate && !Number.isFinite(Date.parse(d.completedAt))));
  if (damaged.some(({d}) => allowed(d))) return partial;
  if (damaged.length) {
    const invalid = new Set(damaged);
    snapshot.workLogCompletions = snapshot.workLogCompletions.filter(row => !invalid.has(row));
  }
  const filter = { from: source.from, to: source.to, stationId: scope.stationId, departmentId: scope.departmentId };
  const manual = snapshot.workLogEntries.map(({d}) => d).filter(allowed)
    .map(item => ({ ...item, countStationId: entryStation(item, departments) }));
  const photos = new Set(filterWorkLogReportEntries(manual, filter)
    .filter(item => item.templateSnapshot?.profile === 'photography').map(item => item.id));
  const completed = reportCompletions(db, auth, allowed, id => photos.has(id), snapshot);
  if (completed.some(item => !item.workDate && !Number.isFinite(Date.parse(item.completedAt)))) return partial;
  const entries: WorkLogReportEntry[] = [
    ...manual,
    ...completed.map(item => ({ ...item, departmentId: item.departmentId ?? '', templateId: item.source.kind,
      countStationId: entryStation(item, departments), status: item.reviewStatus ?? 'recorded' as const,
      delivery: { completedAt: item.completedAt, stepId: item.stepId }, workDate: completionDate(item, source.zone) })),
    ...snapshot.tasks.flatMap(({d}) => {
      const item = pendingCgWorkLog(d);
      return item && allowed(item) ? [{ ...item, departmentId: item.departmentId ?? '', status: 'pending' as const,
        templateId: item.kind }] : [];
    }),
  ];
  if (entries.some(item => !item.workDate || !rosterDay(item.workDate) ||
    !['approved', 'recorded', 'pending', 'returned'].includes(item.status))) return partial;
  const rows = filterWorkLogReportEntries(entries, filter);
  const totals = workLogReportTotals(rows, entries);
  // A confirmed delivery key includes its work date. Count it once in that day's authorized rows.
  const grouped = new Map<string, WorkLogReportEntry[]>();
  for (const row of rows) {
    const day = grouped.get(row.workDate) ?? [];
    day.push(row);
    grouped.set(row.workDate, day);
  }
  const days = [...grouped].sort(([a], [b]) => a.localeCompare(b))
    .map(([date, items]) => ({date, counted: workLogReportTotals(items).counted}));
  // Deep links open the canonical, re-authorized row. No free-text fields, employee names or notes.
  const records = filterWorkLogReportEntries(manual, filter)
    .filter(item => (item.status === 'recorded' || item.status === 'approved') &&
      typeof item.id === 'string' && ENTITY_ID_PATTERN.test(item.id) && item.id !== '.' && item.id !== '..')
    .sort((a, b) => b.workDate.localeCompare(a.workDate) || a.id.localeCompare(b.id))
    .slice(0, 5).map(item => ({id: item.id, date: item.workDate,
      template: typeof item.templateSnapshot?.title === 'string' ? item.templateSnapshot.title.slice(0, 80) : 'إنجاز'}));
  return { kind: 'assistant-report', state: rows.length ? 'complete' : 'empty', source, totals, records, days };
}

function managementInput(db: NewsroomDatabase, auth: AuthContext, query: DatedQuery, now: number) {
  const topic = query.topic;
  if (topic === 'personal' || topic === 'workLog' || !reportEnabled(db, auth, topic)) return;
  const boundaries = reportBoundaries(db, auth, topic);
  const scope = select(query, boundaries);
  if (!scope || !boundaries.stations.length) return;
  const dates = range(db, query.period, now);
  const today = stationWall(now, dates.zone).date;
  if (dates.to > today) dates.to = today;
  const input: ManagementQuery = {
    source: topic, ...dates, employee: '', employeeStations: [], unit: '', oversight: boundaries.oversight,
    stations: scope.stationId ? [scope.stationId] : topic === 'usage' ? [] : boundaries.stations.map(s => s.id), department: scope.departmentId ?? '',
  };
  const source: Source = { ...dates, title: sourceLabels[topic], path: '/reports/management', scope: scope.label, note: {
    roster: 'الورديات المجدولة لا تثبت الحضور.',
    usage: 'تسجيل الدخول منفصل عن النشاط الوظيفي. عدد العمليات لا يقيس جودة الأداء.',
    tasks: 'يُعتمد تاريخ الإكمال للمكتمل والإنشاء للمفتوح.',
    production: 'النشر لا يثبت البث. تظهر المؤشرات المتاحة لحسابك فقط.',
    graphics: 'المحطة هي وجهة البث. قبول الجسر لا يثبت الظهور الفعلي على الهواء.',
  }[topic] };
  return { source, input };
}

function project(source: Source, dataset: ManagementDataset): Answer {
  if (dataset.partial) return { kind: 'assistant-report', source, state: 'partial' };
  if (!dataset.metrics.length) return denied;
  return { kind: 'assistant-report', source, state: dataset.rows.length ? 'complete' : 'empty',
    metrics: dataset.metrics.map(({id, label, value, unit}) => ({id, label, value, unit})) };
}

function inventory(db: NewsroomDatabase, auth: AuthContext, query: Extract<AssistantReportQuery, {topic:'inventory'}>, now: number): Answer {
  const {collection:kind, window:period, station} = query;
  const title = { projects: 'مشاريعي', requests: 'طلبات الأقسام', programs: 'البرامج', episodes: 'الحلقات',
    bulletins: 'النشرات', media: 'ملفات المكتبة' }[kind];
  const scheduled = kind === 'bulletins' || kind === 'episodes';
  const source: Source = { title, ...range(db, period ?? 'اليوم', now), path: kind === 'projects' ? '/work-projects' : `/${kind}`,
    scope: kind === 'projects' ? 'المشاريع التي أملكها أو أشارك فيها' : 'السجلات المتاحة لحسابك',
    note: !period ? 'العدد الحالي لكل السجلات المرئية، بصرف النظر عن تاريخ الإنشاء.' :
      scheduled ? 'العدد حسب تاريخ البث المخطط، ولا يثبت الإذاعة الفعلية.' : 'العدد حسب تاريخ إنشاء السجل بالتوقيت المعروض.' };
  const partial: Summary = { kind:'assistant-report', state:'partial', source };
  const metrics: ManagementMetric[] = [];
  const counts = new Map<string, number>();
  let total = 0;
  if (kind === 'projects') {
    const result = personalProjectCounts(db, auth);
    if (!result) return denied;
    if (result.partial) return partial;
    total = result.total;
    metrics.push({id:'active', label:'مشاريع جارية', value:result.active});
  } else {
    const module = moduleForScreen(kind);
    if (!module || !moduleAllowed(auth, module) || (kind === 'media' && !auth.can('media.view')) ||
      !canOpenScreen(kind, findUserRole(auth.user, auth.roles), auth.can, auth.user.role === 'SUPER_ADMIN')) return denied;
    const settings = db.getRow('settings', 'singleton')?.d;
    const matches = station ? stationsOf(settings).filter(s => normalizeSearchText(s.name) === station &&
      stationBindingVisible(auth, s.id, settings) && moduleAllowed(auth, module, s.id)) : [];
    if (station && matches.length !== 1) return denied;
    if (station) source.scope += ' · ' + matches[0].name;
    const reader = reportPageReader(db, 2000);
    const access = relatedReader(db, auth);
    for (const row of reader.read(kind)) {
      const ref = validProductionRef(kind, row.id);
      if (!ref || !access.read(ref, row)) continue;
      const assigned = row.d.stationId ?? row.d.ownerStationId;
      if ((station && assigned !== matches[0].id) || !moduleAllowed(auth, module, assigned)) continue;
      if (period) {
        const stamp = row.d.createdAt;
        const date = scheduled ? (kind === 'bulletins' ? row.d.date : row.d.broadcastDate)
          : typeof stamp === 'string' && /T.+(?:Z|[+-]\d{2}:\d{2})$/.test(stamp) && Number.isFinite(Date.parse(stamp))
            ? stationWall(Date.parse(stamp), source.zone).date : undefined;
        if (!rosterDay(date)) return partial;
        if (date < source.from || date > source.to) continue;
        counts.set(date, (counts.get(date) ?? 0) + 1);
      }
      total++;
    }
    if (reader.partial) return partial;
  }
  metrics.unshift({id:'total', label:title, value:total});
  const days = [...counts].sort(([a],[b]) => a.localeCompare(b)).map(([date,counted]) => ({date,counted}));
  return { kind:'assistant-report', state:total ? 'complete' : 'empty', source, metrics, ...(period && {days}) };
}

function personalSchedule(db: NewsroomDatabase, auth: AuthContext, period: string, now: number, leave: boolean): Answer {
  const user = auth.user;
  if (!moduleAllowed(auth, 'planning', user.stationId) ||
      !canOpenScreen('my-roster', findUserRole(user, auth.roles), auth.can, user.role === 'SUPER_ADMIN')) return denied;
  const source: Source = { ...range(db, period, now), path: '/my-roster', scope: 'جدول دوامي',
    title: leave ? 'طلبات إجازاتي' : 'مناوباتي',
    note: leave ? 'كل طلب يتقاطع مع الفترة يُحسب مرة واحدة، بما فيه الطلب الجزئي. الأعداد للطلبات لا لأيام الإجازة.'
      : 'تُحسب الورديات حسب يوم بدايتها، بما فيها الورديات المتكررة. الجدول لا يثبت الحضور.' };
  const partial: Summary = { kind:'assistant-report', state:'partial', source };
  const {from,to} = source;
  if (leave) {
    const history = leaveRequestsForUsers(db, [user.id]);
    if (history.length > 2000 || history.some(row => row.userId !== user.id || leavePeriodError(row))) return partial;
    const rows = history.filter(row => row.from <= to && row.to >= from);
    if (new Set(rows.map(row => row.id)).size !== rows.length) return partial;
    const approved = rows.filter(row => row.status === 'APPROVED').length;
    const pending = rows.filter(row => row.status === 'PENDING').length;
    return { kind:'assistant-report', state:rows.length ? 'complete' : 'empty', source, metrics:[
      { id:'total', label:'إجمالي الطلبات بكل الحالات', value:rows.length },
      { id:'approved', label:'طلبات معتمدة', value:approved },
      { id:'pending', label:'بانتظار الاعتماد', value:pending },
    ] };
  }
  const reader = reportPageReader(db, 10000);
  const entries = [...reader.read('roster')].map(row => row.d).filter(row => row.userId === user.id);
  const plans = [...reader.read('rosterPlans')].map(row => row.d);
  if (reader.partial) return partial;
  const shifts = projectRoster(entries, plans, [user], from, to, departmentsOf(db.getRow('settings','singleton')?.d))
    .filter(row => row.userId === user.id && moduleAllowed(auth, 'planning', row.stationId ?? user.stationId) && rosterHours(row));
  return { kind:'assistant-report', state:shifts.length ? 'complete' : 'empty', source,
    metrics:[{id:'shifts',label:'ورديات مجدولة',value:shifts.length}] };
}

export function assistantReport(db: NewsroomDatabase, auth: AuthContext, query: AssistantReportQuery, now: number): Answer {
  if (!auth.user.isActive || auth.user.deletedAt) return denied;
  if (query.topic === 'inventory') return inventory(db, auth, query, now);
  if (query.topic === 'myLeaves' || query.topic === 'myShifts') return personalSchedule(db, auth, query.window, now, query.topic === 'myLeaves');
  if (query.topic === 'availability') {
    const result = availabilityCounts(db, auth, now);
    if (!result) return denied;
    const { counts } = result;
    const source: Source = { ...range(db, 'اليوم', now), title: 'توفر الموظفين', scope: 'الفريق ضمن صلاحياتك',
      path: '/reports/availability', note: 'نشاط الجلسة خلال خمس دقائق مستقل عن المناوبة ولا يثبت الحضور أو الإنتاجية.' };
    if (result.partial) return { kind: 'assistant-report', source, state: 'partial' };
    return { kind: 'assistant-report', source, state: counts.team ? 'complete' : 'empty', metrics: [
      { id: 'team', label: 'الفريق', value: counts.team },
      { id: 'recent', label: 'نشط الآن', value: counts.recent },
      { id: 'current', label: 'في المناوبة', value: counts.current },
      { id: 'leave', label: 'إجازة معتمدة', value: counts.onLeave },
      { id: 'upcoming', label: 'مناوبة قادمة', value: counts.upcoming },
    ] };
  }
  if (query.topic === 'personal' || query.topic === 'workLog') return workLogSummary(db, auth, query, now);
  if (query.topic === 'graphics' || query.topic === 'usage') return denied; // async scans handled by the router
  const plan = managementInput(db, auth, query, now);
  return plan ? project(plan.source, managementProduction(db, auth, plan.input)) : denied;
}

export async function assistantAsyncReport(db: NewsroomDatabase, auth: AuthContext, query: DatedQuery, signal: AbortSignal, aiEnabled: () => boolean): Promise<Answer> {
  const now = Date.now();
  const plan = managementInput(db, auth, query, now);
  if (!plan || (query.topic !== 'usage' && (query.topic !== 'graphics' || !canReadGraphicsReport(auth)))) return denied;
  const authority = (actor: AuthContext) => JSON.stringify([[...actor.permissions].sort(),
    db.getRow('settings', 'singleton')?.v, db.getMeta('management.oversight.v1.' + actor.user.id), actor.user,
    query.topic === 'usage' && aiEnabled()]);
  const revision = authority(auth);
  let dataset: ManagementDataset;
  try {
    dataset = query.topic === 'usage'
      ? await usageManagement(db, auth, {...plan.input, aiEnabled:aiEnabled()})
      : await graphicsReport(db, auth, plan.input, signal);
  } catch (error) {
    if (error instanceof Error && error.message === 'scope') return denied;
    if (error instanceof Error && error.message === 'large') return {kind:'assistant-report',state:'partial',source:plan.source};
    throw error;
  }
  const fresh = currentBusinessActor(db, {userId: auth.user.id, sessionId: auth.sessionId});
  if (!fresh || authority(fresh) !== revision || (query.topic === 'graphics' && !canReadGraphicsReport(fresh)) ||
    JSON.stringify(managementInput(db, fresh, query, now)) !== JSON.stringify(plan)) return denied;
  return project(plan.source, dataset);
}
