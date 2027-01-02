import {sourceLabels, type ManagementSource} from '../shared/managementReports';
import './reportMenu.css';
import { UserUsageReportView, canOpenUserUsageReport } from '../components/reports/UserUsageReportView';
import { CustomReportsView, canBuildCustomReports } from '../components/reports/CustomReportsView';
import { QualityReportsView, canOpenQualityReports } from '../components/reports/QualityReportsView';
import { HrReportsView, canOpenHrReports } from '../components/reports/HrReportsView';
import { WorkLogPanel } from '../components/tasks/WorkLogPanel';
import { SkeletonRows } from '../components/common/SkeletonRows';
import { WorkFocusUsageReportView } from '../components/reports/WorkFocusUsageReportView';
import { OperationalReports } from '../components/reports/OperationalReports';
import type { TaskReportSelection } from '../components/reports/OperationalTaskReport';
import type { TaskReportFilter } from '../services/operationalTaskReport';
import { AiAdminUsageReport } from '../components/reports/AiAdminUsageReport';
import { AI_USAGE_REPORT_ENDPOINT } from '../shared/aiAdminUsageReport';
import { countLabel } from '../shared/labels';
import { AR, countLabel as countOf } from '../shared/arabicPlural';
import { downloadCsv } from '../services/csvExport';
import { previewWorkspacePage } from '../services/documents/printPreview';
import { navigateTo } from '../services/uiEvents';
import { isReportSection, REPORT_SECTION_LABELS, type ReportSection } from '../services/router';
import { Breadcrumbs, WorkspaceBack } from '../components/layout/Breadcrumbs';
import { apiService } from '../services/api';
import { RbacService } from '../services/rbacService';
import { stationName, stationsOf } from '../shared/stations';
import { managerScope, stationBranchOptions, stationFilterMatcher, stationGroupsOf } from '../shared/managerToday';
import { productionSummary } from '../shared/workload';
import { stepTypesOf } from '../shared/productionCards';
import { addDaysIso, fromLocalInputValue, localDateString } from '../shared/dates';
import { basisZone } from '../shared/dateFormat';
import { when } from '../components/cards/cardUi';
import React, { useEffect, useRef, useState, useMemo } from 'react';
import { StaffAccess } from '../components/layout/StaffAccess';
import { apiFetch } from '../services/http';
import { useLiveData } from '../hooks/useLiveData';
import { useUiStyle } from '../hooks/useUiStyle';
import { useCompleteCollections, CollectionCompletenessNotice } from '../hooks/useCompleteCollections';
import type { NewsReport } from '../shared/newsReport';
import { BarChart3, Clock, Tv, FileText, Users, Calendar, Printer, Download, Scale, NotebookPen, Target, Bot, ShieldCheck, ChevronDown, SlidersHorizontal, Search, ChartNoAxesCombined } from 'lucide-react';
import { matchesQuery } from '../shared/search';
import { Episode, Guest, Category } from '../types';
import { AiringOutcomes } from '../components/reports/AiringOutcomes';
import { ReportBarChart } from '../components/reports/ReportBarChart';


const PERIODS = [
  { id: 'today', name: 'اليوم' },
  { id: 'week', name: 'آخر 7 أيام' },
  { id: 'month', name: 'آخر 30 يوماً' },
  { id: 'all', name: 'كل الفترات' },
] as const;
const STATION_COLUMNS = [
  { key: 'total', label: 'أخبار' },
  { key: 'published', label: 'منشورة' },
  { key: 'approved', label: 'معتمدة' },
  { key: 'review', label: 'قيد المراجعة' },
  { key: 'drafts', label: 'مسودات' },
  { key: 'cards', label: 'تكليفات شاركت فيها' },
  { key: 'cardSteps', label: 'خطوات تكليفات أنجزتها' },
] as const;
const REPORT_FILTER = 'w-full min-w-0 min-h-11 sm:min-h-9 px-3 bg-white border border-slate-300 rounded-lg text-sm sm:text-xs text-slate-800 focus-visible:ring-2 focus-visible:ring-blue-500';
const REPORT_FILTER_MENU = 'w-full min-w-0 min-h-11 sm:min-h-9 ps-3 pe-8 bg-white border border-slate-300 rounded-lg text-sm sm:text-xs text-slate-800 focus-visible:ring-2 focus-visible:ring-blue-500';

/** A headline figure: what it measures (and over which period), the figure, and how it was counted. */
const Metric: React.FC<{ label: string; scope: string; icon: React.ElementType; value: React.ReactNode; note: React.ReactNode; modern?: boolean }> = ({ label, scope, icon: Icon, value, note, modern = false }) => (
  <div className={modern ? 'min-w-0 bg-white p-2.5 sm:p-4 rounded-2xl border border-slate-200/90 shadow-2xs space-y-2' : 'min-w-0 bg-white p-3 sm:p-5 rounded-xl border border-slate-200 space-y-2'}>
    <div className="flex items-start justify-between gap-2">
      <h2 className="text-xs font-bold text-slate-700">
        {label} <span className="font-normal text-slate-500">({scope})</span>
      </h2>
      {modern ? (
        <span className="hidden sm:inline-flex w-8 h-8 rounded-xl bg-blue-50 text-blue-700 items-center justify-center shrink-0" aria-hidden="true">
          <Icon className="w-4 h-4" />
        </span>
      ) : (
        <Icon className="hidden sm:block w-5 h-5 shrink-0 text-slate-400" aria-hidden="true" />
      )}
    </div>
    <p className={modern ? 'font-mono text-2xl font-bold text-slate-900 tabular-nums' : 'text-2xl font-bold text-slate-900 tabular-nums'}>{value}</p>
    <p className="text-2xs text-slate-600">{note}</p>
  </div>
);

const ManagementReports = React.lazy(() => import('../components/reports/ManagementReports'));
const EmployeeAvailability = React.lazy(() => import('../components/reports/EmployeeAvailability'));

interface ReportsViewProps {
  episodes: Episode[];
  guests: Guest[];
  categories: Category[];
  onOpenNews: (id: string) => void;
  reportSection?: string | null;
}

export const ReportsView: React.FC<ReportsViewProps> = (props) => {
  const currentUser = apiService.getCurrentUser();
  const { isClassic } = useUiStyle();
  const refresh = useLiveData(['users', 'roles', 'settings']);
  const canRead = RbacService.canViewAiUsageReport(currentUser);
  const canExport = RbacService.hasPermission(currentUser, 'reports.export');
  const adminRead = RbacService.hasPermission(currentUser,'reports.view_admin');
  const scope = JSON.stringify([currentUser.id, currentUser.stationId, currentUser.departmentId]);
  const check = scope + ':' + refresh;
  // Keep only the submitted criteria across access revalidation. Results must be fetched again.
  const [submittedTasks, keepTasks] = useState<{ scope: string; filter: TaskReportFilter }>();
  const [availability, setAvailability] = useState<{ check: string; available: boolean }>();
  const { allowed: staffAllowed, retry: retryStaff } = React.useContext(StaffAccess);
  const [access,setAccess]=useState<{check:string;covered:string[];management:boolean;sources?:ManagementSource[]}>();
  useEffect(()=>{
    if(!canExport&&!adminRead)return;
    const controller=new AbortController();
    const args={cache:'no-store' as const,signal:controller.signal};
    void apiFetch<{data:{covered:string[];available:boolean;sources?:ManagementSource[]}}>('/api/v1/reports/management/access',args).then((a)=>{if(!controller.signal.aborted)setAccess({check,covered:a.data.covered,sources:a.data.sources,management:a.data.available})})
      .catch(()=>{if(!controller.signal.aborted)setAccess({check,covered:['unavailable'],management:true})});
    return ()=>controller.abort();
  },[canExport,adminRead,check]);
  const ready=access?.check===check;
  const limited=!ready||access.covered.some(id=>['production','tasks','unavailable'].includes(id));
  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    void apiFetch<{ data: { available: boolean } }>(AI_USAGE_REPORT_ENDPOINT + '/availability', {
      cache: 'no-store', signal: controller.signal,
    }).then(({ data }) => {
      if (!controller.signal.aborted) setAvailability({ check, available: data.available === true });
    }).catch(() => {
      if (!controller.signal.aborted) setAvailability({ check, available: false });
    });
    return () => controller.abort();
  }, [canRead, check]);

  const available = canRead && availability?.check === check && availability.available;
  const requested = isReportSection(props.reportSection) ? props.reportSection : null;
  const go = (section?: ReportSection) => navigateTo.emit(section ? '/reports/' + section : '/reports');
  const back = () => go();
  const options: { id: ReportSection | 'overview'; label: string; icon: React.ElementType; show: boolean }[] = [
    { id: 'overview', label: 'نظرة عامة', icon: BarChart3, show: canExport },
    { id: 'management', label: REPORT_SECTION_LABELS.management, icon: ChartNoAxesCombined, show: ready&&access.management },
    { id: 'availability', label: REPORT_SECTION_LABELS.availability, icon: Users, show: ready && staffAllowed === true },
    { id: 'user-usage', label: REPORT_SECTION_LABELS['user-usage'], icon: Users, show: ready&&access.management && canOpenUserUsageReport(currentUser) },
    { id: 'work-log', label: REPORT_SECTION_LABELS['work-log'], icon: NotebookPen, show: canExport && RbacService.canOpenScreen(currentUser, 'work-log-reports') },
    { id: 'quality', label: REPORT_SECTION_LABELS.quality, icon: ShieldCheck, show: canExport && canOpenQualityReports(currentUser) },
    { id: 'hr', label: REPORT_SECTION_LABELS.hr, icon: Users, show: (canExport||adminRead) && canOpenHrReports(currentUser) },
    { id: 'work-focus', label: REPORT_SECTION_LABELS['work-focus'], icon: Target, show: canExport },
    { id: 'custom', label: REPORT_SECTION_LABELS.custom, icon: BarChart3, show: canExport && canBuildCustomReports(currentUser) },
    { id: 'ai', label: REPORT_SECTION_LABELS.ai, icon: Bot, show: available },
  ];
  const visible = options.filter(option => {
    if(!option.show)return false;
    if(['management','availability','user-usage','work-log','ai'].includes(option.id))return true;
    if(!ready||access.covered.includes('unavailable'))return false;
    if(option.id==='hr')return !access.covered.some(id=>['roster','tasks','workLog'].includes(id));
    if(option.id==='custom'||option.id==='quality')return !access.covered.some(id=>['production','tasks','workLog','roster'].includes(id));
    return option.id==='work-focus'||!limited;
  });
  const active = requested ?? (canExport&&!limited ? 'overview' : adminRead||canExport ? 'management' : 'ai');
  const permitted = visible.some(option => option.id === active);
  const activeOption = options.find(option => option.id === active);
  const buttonClass = 'inline-flex min-h-11 lg:min-h-9 pointer-coarse:min-h-11 min-w-0 shrink-0 items-center justify-start gap-1.5 rounded-lg border px-2 py-1 text-xs font-semibold leading-snug motion-safe:transition-colors';
  const [allSections, setAllSections] = useState(false);
  const [searchReport, setSearchReport] = useState('');
  const [targetReport,setTargetReport]=useState<ManagementSource>();
  const keyword=searchReport.trim();
  const matchedSource=keyword&&ready?access.sources?.find(id=>matchesQuery(keyword,sourceLabels[id],id==='usage'?'ملخص نشاط محطة نقطة مستخدمين':undefined)):undefined;
  const found = allSections ? visible.filter(o => matchesQuery(keyword,o.label)||o.id==='management'&&matchedSource) : visible;
  const menuButton = useRef<HTMLButtonElement>(null);
  const searchBox=useRef<HTMLInputElement>(null);
  useEffect(()=>{if(allSections)searchBox.current?.focus({preventScroll:true});},[allSections]);
  const collapse=()=>{setAllSections(false);setSearchReport('');menuButton.current?.focus({preventScroll:true});};
  let content: React.ReactNode;
  if (active === 'ai' && canRead && (!canExport || requested === 'ai')) {
    content = <div className="space-y-4">
      <div className="workspace-heading">
        <h1 className="text-xl font-bold text-slate-900">التقارير</h1>
        {canExport && <WorkspaceBack onBack={back} label="العودة إلى التقارير" />}
      </div>
      {available ? <AiAdminUsageReport key={check} /> : <p role="status" className="text-sm text-slate-700">
        {availability?.check !== check ? 'جارٍ التحقق من إتاحة تقرير استخدام المساعد…' : 'تقرير استخدام المساعد غير متاح لحسابك حاليًا.'}
      </p>}
    </div>;
  } else if ((!ready || (active === 'availability' && staffAllowed === 'checking')) && (canExport||adminRead)){
    content = <p role="status">جارٍ التحقق من نطاق التقارير…</p>;
  } else if (active === 'availability' && staffAllowed === 'unavailable') {
    content = <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      تعذّر التحقق من صلاحية متابعة الموظفين.
      <button type="button" className={buttonClass} onClick={retryStaff}>إعادة المحاولة</button>
    </div>;
  } else if (!permitted) {
    content = <div className="rounded-xl border border-slate-200 bg-white p-4">
      <h1 className="text-xl font-bold text-slate-900">التقارير</h1>
      <p role="status" className="mt-2 text-sm text-slate-700">هذا التقرير غير متاح لحسابك حاليًا. اختر تقريرًا مسموحًا من أقسام التقارير.</p>
    </div>;
  } else if (active === 'management') content = <React.Suspense fallback={<p role="status">جارٍ تجهيز لوحة الإدارة…</p>}><ManagementReports key={check+targetReport} initialSource={targetReport}/></React.Suspense>;
  else if (active === 'availability') content = <React.Suspense fallback={<p role="status">جارٍ تحميل متابعة الموظفين…</p>}><EmployeeAvailability key={check} actor={currentUser}/></React.Suspense>;
  else if (active === 'custom') content = <CustomReportsView key={scope} categories={props.categories || []} onBack={back} onManagement={() => go('management')} />;
  else if (active === 'quality') content = <QualityReportsView key={check} onBack={back} />;
  else if (active === 'user-usage') content = <UserUsageReportView key={check} onBack={back} />;
  else if (active === 'hr') content = <HrReportsView key={check} onBack={back} />;
  else if (active === 'work-log') content = <WorkLogPanel reportOnly onClose={back} />;
  else if (active === 'work-focus') content = <WorkFocusUsageReportView key={scope} onBack={back} canExport={canExport} />;
  else content = <NewsroomReportsView {...props}
    taskFilter={submittedTasks?.scope === scope ? submittedTasks.filter : undefined}
    onTaskFilter={filter => keepTasks(filter ? { scope, filter } : undefined)}
  />;

  return <div className="min-w-0 space-y-2">
    <div className="no-print min-w-0">
      <Breadcrumbs items={requested && permitted && activeOption
        ? [{ label: 'التقارير', onClick: back }, { label: activeOption.label }]
        : [{ label: 'التقارير' }]} />
      {visible.length > 0 && <nav aria-label="أقسام التقارير" data-expanded={allSections} data-current={permitted} className="report-switcher rounded-xl border border-slate-200 bg-white" onKeyDown={e=>{if(e.key==='Escape'&&allSections){e.stopPropagation();e.preventDefault();collapse();}}}>
        <div id="report-section-rail" className="report-options">
        {allSections&&<div className="col-span-full flex items-center gap-2 border-b border-slate-200 px-2">
          <Search size={16} aria-hidden/><input ref={searchBox} type="search" aria-label="بحث في التقارير" placeholder="ابحث عن تقرير…" value={searchReport}
            onChange={e=>setSearchReport(e.target.value)} className="min-h-11 min-w-0 flex-1 bg-transparent text-sm"/>
          <span className="text-xs text-slate-500">{found.length} تقارير</span>
        </div>}
        {!found.length&&<span className="p-2 text-sm" role="status">لا يوجد تقرير مطابق.</span>}
        {found.map(({ id, label, icon: Icon }) => <button type="button" key={id}
          className={buttonClass + (id === active ? ' border-blue-300 bg-blue-50 text-blue-800' : ' border-transparent text-slate-700 hover:border-slate-200 hover:bg-slate-50')}
          aria-current={id === active ? 'page' : undefined} onClick={() => { setTargetReport(id==='management'?matchedSource:undefined);if(allSections)collapse();go(id === 'overview' ? undefined : id); }}>
          <Icon size={16} className="shrink-0" aria-hidden="true" /><span className="min-w-0">{label}</span>
        </button>)}
      {canExport && (!allSections||!searchReport) && <div role="group" aria-label="تقارير مرتبطة" className="report-links">
        {RbacService.canOpenScreen(currentUser,'work-projects')&&<button type="button" className={buttonClass+' border-slate-200 bg-white text-slate-700'} onClick={()=>navigateTo.emit('/work-projects')}>محفظة المشاريع</button>}
        {RbacService.canOpenScreen(currentUser, 'roster') && <button type="button" className={buttonClass + ' border-slate-200 bg-white text-slate-700 hover:bg-slate-50'} onClick={() => navigateTo.emit('/roster')}><Calendar size={16} className="shrink-0" aria-hidden="true"/>جدول الدوام والتغطية</button>}
        {!isClassic && RbacService.canOpenScreen(currentUser, 'workload') && <button type="button" className={buttonClass + ' border-slate-200 bg-white text-slate-700 hover:bg-slate-50'} onClick={() => navigateTo.emit('/workload')}><Scale size={16} className="shrink-0" aria-hidden="true"/>أعباء العمل والأداء</button>}
      </div>}
        </div>
        {(allSections||visible.length>1||!permitted||canExport) && <button ref={menuButton} type="button" aria-label={allSections ? 'طي أقسام التقارير' : 'عرض كل أقسام التقارير'}
          title={allSections ? 'طي أقسام التقارير' : 'عرض كل أقسام التقارير'} aria-expanded={allSections} aria-controls="report-section-rail"
          onClick={() => {if(allSections)collapse();else setAllSections(true);}} className="inline-flex min-h-11 lg:min-h-9 pointer-coarse:min-h-11 shrink-0 items-center justify-center rounded-lg border border-slate-200 px-3 text-xs font-bold text-blue-700 hover:bg-blue-50">
          <span>{allSections?'طي':'كل التقارير'}</span>
          <ChevronDown size={16} className={allSections ? 'rotate-180' : ''} aria-hidden="true" />
        </button>}
      </nav>}
    </div>
    {content}
  </div>;
};

const NewsroomReportsView: React.FC<ReportsViewProps & TaskReportSelection> = ({
  taskFilter,
  onTaskFilter,
  episodes = [],
  guests = [],
  categories = [],
  onOpenNews,
}) => {
  const { isClassic } = useUiStyle();
  const [selectedPeriod, setSelectedPeriod] = useState<'today' | 'week' | 'month' | 'all'>('all');
  const completeness = useCompleteCollections(["productionCards", "episodes", "guests"]);
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [selectedStation, setSelectedStation] = useState<string>('ALL');
  const [filtersOpen, setFiltersOpen] = useState(true);

  // Stations this reader follows (all for central management), and the station groups among them.
  const currentUser = apiService.getCurrentUser();
  const settings = apiService.getSettings();
  const allStations = stationsOf(settings);
  const scope = managerScope(currentUser, allStations, RbacService.hasPermission(currentUser, 'workload.view_all'));
  const stations = allStations.filter((s) => scope.has(s.id));
  const branches = stationBranchOptions(stations);
  const groups = stationGroupsOf(settings).filter((g) => g.stationIds.some((id) => scope.has(id)));
  const seesAll = stations.length === allStations.length;
  const inStation = stationFilterMatcher(selectedStation, groups, allStations);
  const stationLabel = selectedStation === 'ALL'
    ? (seesAll ? 'كل المحطات' : 'محطاتي')
    : branches.find(option => option.value === selectedStation)?.label
      || groups.find(g => `group:${g.id}` === selectedStation)?.name
      || stationName(allStations, selectedStation);

  const today = localDateString();
  // Start of the selected reporting window in the configured time basis.
  const periodStart = useMemo(() => {
    if (selectedPeriod === 'all') return null;
    const lookback = selectedPeriod === 'week' ? 6 : selectedPeriod === 'month' ? 29 : 0;
    return new Date(fromLocalInputValue(`${addDaysIso(today, -lookback)}T00:00`));
  }, [selectedPeriod, today]);
  const periodLabel = { today: 'اليوم', week: 'آخر 7 أيام', month: 'آخر 30 يوماً', all: 'كل الفترات' }[selectedPeriod];

  const periodEnd = periodStart ? Date.parse(fromLocalInputValue(`${addDaysIso(today, 1)}T00:00`)) : null;
  const inPeriod = (value?: string) => {
    if (!periodStart) return true;
    if (!value) return false;
    const t = Date.parse(value.length === 10 ? fromLocalInputValue(`${value}T00:00`) : value);
    return Number.isFinite(t) && t >= periodStart.getTime() && periodEnd !== null && t < periodEnd;
  };

  const since = periodStart?.toISOString();
  const params = new URLSearchParams({ category: selectedCategory, station: selectedStation });
  if (since) params.set('since', since);
  if (periodEnd !== null) params.set('until', new Date(periodEnd).toISOString());
  const reportUrl = `/api/v1/reports/news?${params}`;
  const [records, setRecords] = useState<{ status: 'ALL' | 'PUBLISHED'; page: number } | null>(null);
  const focusReportRecords = useRef(false);
  const showReportRecords = () => {
    focusReportRecords.current = true;
    setRecords({ status: 'ALL', page: 1 });
  };
  type RecordsPage = { rows: { id: string; title: string | null; summary: string | null; updatedAt: string | null }[]; hasMore: boolean };
  const recordsUrl = records ? `${reportUrl}&records=${records.status}&page=${records.page}` : null;
  const [recordsResult, setRecordsResult] = useState<{ url: string; value?: RecordsPage; error?: string }>();
  useEffect(() => {
    if (!recordsUrl) return;
    const controller = new AbortController();
    void apiFetch<{ data: RecordsPage }>(recordsUrl, { signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) setRecordsResult({ url: recordsUrl, value: data });
    }).catch(error => {
      if (!controller.signal.aborted) setRecordsResult({ url: recordsUrl, error: error instanceof Error ? error.message : 'تعذّر تحميل سجلات التقرير' });
    });
    return () => controller.abort();
  }, [recordsUrl]);
  const sourcePage = recordsResult?.url === recordsUrl ? recordsResult : undefined;
  const reportRevision = useLiveData(['news', 'users', 'settings', 'episodes', 'guests', 'productionCards'], 60_000);
  const [attempt, setAttempt] = useState(0);
  const [reportState, setReportState] = useState<{ url: string; data?: NewsReport; updatedAt?: string; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    void apiFetch<{ data: NewsReport }>(reportUrl, { signal: controller.signal, cache: 'no-store' })
      .then(({ data }) => {
        if (!controller.signal.aborted) setReportState({ url: reportUrl, data, updatedAt: new Date().toISOString() });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setReportState({
          url: reportUrl, error: error instanceof Error ? error.message : 'تعذّر تحميل التقرير.',
        });
      });
    return () => controller.abort();
  }, [reportUrl, reportRevision, attempt]);
  const currentReport = reportState?.url === reportUrl ? reportState : undefined;
  const report = currentReport?.data;
  const { total: newsTotal, published: publishedCount, approved: approvedCount, review: reviewCount, drafts: draftCount } =
    report?.totals ?? { total: 0, published: 0, approved: 0, review: 0, drafts: 0 };
  const avgApprovalMinutes = report?.avgApprovalMinutes ?? null;

  // Per station: the stories its writers worked on in the period, and the production cards it finished.
  const periodRange = useMemo(() => ({ from: periodStart ? periodStart.getTime() : 0, to: periodEnd ?? Date.now() + 1 }), [periodStart, periodEnd]);
  const production = useMemo(() => productionSummary(apiService.getCards(), stepTypesOf(settings), periodRange), [periodRange, settings, reportRevision]);
  const stationBreakdown = stations
    .filter((st) => inStation(st.id))
    .map((st) => {
      const own = report?.byStation[st.id];
      const cards = production.byStation.find((r) => r.stationId === st.id);
      return {
        id: st.id,
        name: st.name,
        total: own?.total ?? 0,
        published: own?.published ?? 0,
        approved: own?.approved ?? 0,
        review: own?.review ?? 0,
        drafts: own?.drafts ?? 0,
        cards: cards?.cards || 0,
        cardSteps: cards?.steps || 0,
      };
    });

  const periodEpisodes = useMemo(
    () => episodes.filter((e) => inPeriod(e.broadcastDate)),
    [episodes, periodStart, periodEnd]
  );

  // Share of episodes whose rundown adds up to within a minute of the planned duration.
  const rundownAccuracy = useMemo(() => {
    const withRundown = periodEpisodes.filter((e) => Array.isArray(e.rundown) && e.rundown.length > 0 && e.durationMinutes > 0);
    const onTime = withRundown.filter((e) => {
      const total = e.rundown.reduce((sum, seg) => sum + (Number(seg.durationSeconds) || 0), 0);
      return Math.abs(total - e.durationMinutes * 60) <= 60;
    }).length;
    return { onTime, total: withRundown.length };
  }, [periodEpisodes]);

  const totalEpisodes = periodEpisodes.length;
  const readyEpisodes = periodEpisodes.filter((e) => e.status === 'READY_FOR_BROADCAST').length;
  const completedEpisodes = periodEpisodes.filter((e) => e.status === 'BROADCASTED').length;
  const notAired = periodEpisodes.filter((e) => !['BROADCASTED', 'CANCELLED', 'ARCHIVED'].includes(e.status)).length;
  /** The period in words for a sentence: «اليوم», «في آخر 7 أيام»… */
  const inPeriodWords = selectedPeriod === 'today' ? 'اليوم' : selectedPeriod === 'all' ? 'في كل الفترات' : `في ${periodLabel}`;
  const preparedAt = currentReport?.updatedAt ? when(currentReport.updatedAt) : '—';

  const handlePrint = () => {
    if (report) previewWorkspacePage('التقارير');
  };

  const handleExportCsv = () => {
    if (!report) return;
    const categoryLabel = selectedCategory === 'ALL' ? 'كل التصنيفات' : categories.find((c) => c.id === selectedCategory)?.nameAr || selectedCategory;
    const approvalLabel = avgApprovalMinutes === null ? 'لا توجد أخبار معتمدة' : countOf(avgApprovalMinutes, { ...AR.minute, zero: 'أقل من دقيقة' });
    const csvRows: unknown[][] = [
      ['المؤشر الإحصائي', 'القيمة'],
      ['المؤسسة', settings?.organizationName || ''],
      ['أُعدّ في', preparedAt],
      ['الفترة', periodLabel],
      ['نطاق الأخبار', 'آخر تحديث أو تاريخ الإنشاء عند غياب التحديث'],
      ['نطاق الحلقات', 'تاريخ البث ضمن الفترة'],
      ['نطاق التكليفات', 'الإنجاز خلال الفترة'],
      ...(since && periodEnd ? [['البداية المشمولة UTC', since], ['النهاية غير المشمولة UTC', new Date(periodEnd).toISOString()]] : []),
      ['تصنيف الأخبار', categoryLabel],
      ['المحطة', stationLabel],
      ['إجمالي الأخبار المرشحة', newsTotal],
      ['الأخبار المنشورة', publishedCount],
      ['الأخبار المعتمدة', approvedCount],
      ['أخبار قيد المراجعة', reviewCount],
      ['المسودات الأولية', draftCount],
      ['متوسط زمن الاعتماد (من الإنشاء حتى الاعتماد)', approvalLabel],
      ['إجمالي الحلقات التلفزيونية', totalEpisodes],
      ['حلقات جاهزة للبث (لم تُبث بعد)', readyEpisodes],
      ['حلقات لم تُبث بعد', notAired],
      ['حلقات تم بثها', completedEpisodes],
      ['إجمالي الضيوف المعتمدين (كل الفترات)', guests.length],
      ['دقة توقيت الرانداون', `${rundownAccuracy.onTime}/${rundownAccuracy.total}`],
      [],
      ['المحطة', 'أخبار في الفترة', 'منشورة', 'معتمدة', 'قيد المراجعة', 'مسودات', 'تكليفات شاركت فيها', 'خطوات تكليفات أنجزتها'],
      ...stationBreakdown.map((r) => [r.name, r.total, r.published, r.approved, r.review, r.drafts, r.cards, r.cardSteps]),
    ];
    const categorySlug = selectedCategory === 'ALL' ? 'all' : selectedCategory;
    downloadCsv(`nrcs_performance_report_${selectedPeriod}_${categorySlug}_${selectedStation === 'ALL' ? 'all' : selectedStation.replace(':', '-')}_${localDateString()}.csv`, csvRows);
  };

  return (
    <div data-midone-daily="reports" className="space-y-2">
      <CollectionCompletenessNotice state={completeness} label="الحلقات والضيوف والتكليفات" />
      {/* Header with Actions (on paper the sheet heading below replaces it) */}
      <div className="no-print workspace-heading max-sm:grid! max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-1!">
        <div className="max-sm:contents">
          <div className="flex flex-wrap items-center gap-2 max-sm:contents">
            <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-blue-600" />
              التقارير
            </h1>
            {!isClassic && report && (
              <span className="inline-flex items-center gap-1.5 text-xs tabular-nums text-slate-600 max-sm:col-span-full max-sm:row-start-2">
                <Clock className="size-3.5 shrink-0" aria-hidden="true" />
                آخر تحديث {preparedAt} · توقيت الفلاتر {basisZone() || 'توقيت الجهاز'}
              </span>
            )}
          </div>
          <p className="sr-only">
            ما أُنتج من أخبار وحلقات، وسرعة الاعتماد، ودقة توقيت الرانداون، لكل محطة وتصنيف.
          </p>

        </div>

        <div role="group" aria-label="تصدير وطباعة التقرير" className="workspace-actions flex flex-wrap gap-2 [&>button]:justify-center max-sm:col-start-2 max-sm:row-start-1 max-sm:[&>button]:w-11 max-sm:[&>button]:px-2">
          <button
            type="button"
            onClick={handleExportCsv}
            title="تصدير تقرير CSV"
            disabled={!report || completeness.status !== 'ready'}
            className="flex items-center gap-2 min-h-11 px-4 py-2 disabled:opacity-50 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-bold shadow-2xs transition-colors"
          >
            <Download className="w-4 h-4" />
            <span className="max-sm:sr-only">تصدير تقرير CSV</span>
          </button>
          <button
            type="button"
            onClick={handlePrint}
            title="طباعة التقرير"
            disabled={!report || completeness.status !== 'ready'}
            className="flex items-center gap-2 min-h-11 px-4 py-2 disabled:opacity-50 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-2xs transition-colors"
          >
            <Printer className="w-4 h-4" />
            <span className="max-sm:sr-only">طباعة التقرير</span>
          </button>
        </div>
      </div>

      {isClassic && report && <p className="no-print text-xs text-slate-600">آخر تحديث لنتائج الأخبار {preparedAt} · توقيت الفلاتر {basisZone() || 'توقيت الجهاز'}</p>}

      {/* On paper: who, what period and which filters, and when it was prepared. */}
      <div className="hidden print-only print-keep text-xs">
        <p>{settings?.organizationName}</p>
        <h2 className="text-lg font-bold">التقارير</h2>
        <p>الفترة: {periodLabel} · التصنيف: {selectedCategory === 'ALL' ? 'كل التصنيفات' : categories.find((c) => c.id === selectedCategory)?.nameAr} · المحطة: {stationLabel} · أُعدّ في {preparedAt}</p>
      </div>

      {/* Filter & Period Toolbar */}
      <div role="group" aria-label="تصفية التقارير" className="no-print min-w-0 rounded-xl border border-slate-200 bg-white px-2 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <button type="button" className="inline-flex min-h-11 lg:min-h-9 pointer-coarse:min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-1.5 font-semibold text-blue-800 hover:bg-blue-50"
            aria-controls="report-filters" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
            <SlidersHorizontal size={15} aria-hidden="true" /> الفلاتر <ChevronDown size={14} className={filtersOpen ? 'rotate-180' : ''} aria-hidden="true" />
          </button>
          <p className="min-w-0 text-slate-700 [overflow-wrap:anywhere]" aria-label="نطاق التقرير">
            <strong className="sr-only">نطاق تقرير الأخبار</strong>
            {stationLabel} · {periodLabel} · {categories.find(category => category.id === selectedCategory)?.nameAr || 'كل التصنيفات'}
          </p>
        </div>
        <div id="report-filters" hidden={!filtersOpen}>
        <div className="grid grid-cols-2 lg:grid-cols-4 items-end gap-2 pb-2 max-[360px]:[&_select]:ps-1 max-[360px]:[&_select]:text-xs">
        <div className="col-span-full lg:col-span-2 grid gap-1 min-w-0">
          <span id="reports-period-label" className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
            <Calendar className="w-4 h-4 text-slate-500" aria-hidden="true" /> الفترة
          </span>
          <div role="group" aria-labelledby="reports-period-label" className="grid grid-cols-4 rounded-xl border border-slate-200/80 bg-slate-100/80 p-1 gap-1">
            {PERIODS.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={selectedPeriod === p.id}
                onClick={() => setSelectedPeriod(p.id)}
                className={`min-h-11 sm:min-h-9 px-0.5 sm:px-1 py-1 rounded-lg font-bold text-xs text-balance motion-safe:transition-colors ${
                  selectedPeriod === p.id ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-600 hover:bg-white hover:text-slate-900'
                }`}
              >
                {p.name}
              </button>
            ))}
          </div>
        </div>

        {(stations.length > 1 || groups.length > 0) && (
          <div className="grid gap-1 min-w-0">
            <label htmlFor="reports-station-filter" className="text-slate-700 font-semibold">المحطة</label>
            <select
              id="reports-station-filter"
              value={selectedStation}
              onChange={(e) => setSelectedStation(e.target.value)}
              className={isClassic ? REPORT_FILTER : REPORT_FILTER_MENU}
            >
              <option value="ALL">{seesAll ? 'كل المحطات' : 'كل محطاتي'}</option>
              {branches.length > 0 && (
                <optgroup label="المحطات وتوابعها">
                  {branches.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </optgroup>
              )}
              {groups.length > 0 && (
                <optgroup label="مجموعات المحطات">
                  {groups.map((g) => <option key={g.id} value={`group:${g.id}`}>{g.name}</option>)}
                </optgroup>
              )}
              {stations.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
            </select>
          </div>
        )}

        <div className={`grid gap-1 min-w-0 ${stations.length > 1 || groups.length > 0 ? '' : 'col-span-full lg:col-span-2'}`}>
          <label htmlFor="reports-category-filter" className="text-slate-700 font-semibold">التصنيف</label>
          <select
            id="reports-category-filter"
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            className={isClassic ? REPORT_FILTER : REPORT_FILTER_MENU}
          >
            <option value="ALL">كل التصنيفات</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nameAr}
              </option>
            ))}
          </select>
        </div>

        </div>
        </div>
      </div>

      {currentReport?.error && (
        <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
          {currentReport.error}{' '}
          <button type="button" onClick={() => setAttempt((value) => value + 1)} className="min-h-11 px-2 font-bold underline">
            إعادة المحاولة
          </button>
        </div>
      )}
      {!report && !currentReport?.error && <SkeletonRows showLabel variant="cards" label="جارٍ تحميل أرقام التقرير من الخادم…" />}
      {(() => {
        const recordsSection = report && records && (
          <section className={isClassic
            ? 'no-print scroll-mt-24 space-y-3 rounded-xl border border-slate-200 bg-white p-4 focus-visible:outline-2 focus-visible:outline-blue-600'
            : 'no-print scroll-mt-24 space-y-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs focus-visible:outline-2 focus-visible:outline-blue-600'}
            aria-label="سجلات تقرير الأخبار" tabIndex={-1} ref={element => {
              if (!element || !focusReportRecords.current) return;
              focusReportRecords.current = false;
              element.scrollIntoView({ block: 'start' });
              element.focus({ preventScroll: true });
            }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900">سجلات تقرير الأخبار</h2>
              <div className="flex flex-wrap gap-1 text-xs">
                <button type="button" aria-pressed={records.status === 'ALL'} onClick={() => setRecords({ status: 'ALL', page: 1 })} className="min-h-11 px-2 font-semibold">كل أخبار الفترة</button>
                <button type="button" aria-pressed={records.status === 'PUBLISHED'} onClick={() => setRecords({ status: 'PUBLISHED', page: 1 })} className="min-h-11 px-2 font-semibold">المنشورة</button>
                <button type="button" onClick={() => setRecords(null)} className="min-h-11 px-2 text-blue-700">إغلاق</button>
              </div>
            </div>
            {sourcePage?.error ? <p role="alert" className="text-sm text-rose-800">{sourcePage.error}</p> : !sourcePage?.value ? <SkeletonRows showLabel label="جارٍ تحميل السجلات…" /> : <>
              {sourcePage.value.rows.length ? <ul className="divide-y divide-slate-200">
                {sourcePage.value.rows.map(row => <li key={row.id} className="py-2 text-sm">
                  {apiService.getNews().some(news => news.id === row.id)
                    ? <button type="button" onClick={() => onOpenNews(row.id)} className="min-h-9 text-start font-semibold text-blue-700 hover:underline">{row.title || row.id}</button>
                    : <p className="font-semibold text-slate-900">{row.title || row.id}</p>}
                  {row.summary && <p className="mt-1 break-words text-xs text-slate-600">{row.summary}</p>}
                </li>)}
              </ul> : <p className="text-sm text-slate-600">لا سجلات تطابق الفلاتر الحالية.</p>}
              <div className="flex items-center gap-2 text-xs text-slate-700">
                <button type="button" disabled={records.page === 1} className="min-h-11 px-3 disabled:opacity-50" onClick={() => setRecords({ ...records, page: records.page - 1 })}>السابق</button>
                <span>صفحة {records.page}</span>
                <button type="button" disabled={!sourcePage.value.hasMore || records.page >= 1000} className="min-h-11 px-3 disabled:opacity-50" onClick={() => setRecords({ ...records, page: records.page + 1 })}>التالي</button>
              </div>
            </>}
          </section>
        );
        const categoryWorkflowCharts = report && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Category Breakdown */}
            <div className={isClassic ? 'bg-white p-5 rounded-2xl border border-slate-200 space-y-4' : 'bg-white p-5 rounded-2xl border border-slate-200/90 shadow-2xs space-y-4'}>
              <h2 className="text-sm font-bold text-slate-800">
                الأخبار حسب التصنيف <span className="text-2xs font-normal text-slate-500">({periodLabel})</span>
              </h2>
              <div className="space-y-3">
                {categories.map((cat) => {
                  const count = Object.hasOwn(report.byCategory, cat.id) ? report.byCategory[cat.id] : 0;
                  const pct = report.categoryTotal > 0 ? Math.round((count / report.categoryTotal) * 100) : 0;

                  return (
                    <div key={cat.id} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-slate-700">{cat.nameAr}</span>
                        <span className="tabular-nums text-slate-600">
                          {countLabel(count, { zero: 'لا أخبار', one: 'خبر واحد', two: 'خبران', few: 'أخبار', many: 'خبراً' })} ({pct}%)
                        </span>
                      </div>
                      <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden" aria-hidden="true">
                        <div
                          className="h-full bg-blue-600 rounded-full"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Workflow Breakdown */}
            <div className={isClassic ? 'bg-white p-5 rounded-2xl border border-slate-200 space-y-4' : 'bg-white p-5 rounded-2xl border border-slate-200/90 shadow-2xs space-y-4'}>
              <ReportBarChart title={`الأخبار حسب مرحلة التحرير (${periodLabel})`} rows={[
                { id: 'draft', label: 'مسودات', value: draftCount },
                { id: 'review', label: 'قيد المراجعة', value: reviewCount },
                { id: 'approved', label: 'معتمدة', value: approvedCount },
                { id: 'published', label: 'منشورة', value: publishedCount },
              ]} />

              <p className="p-4 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-700 leading-relaxed">
                <strong className="text-slate-900">سرعة الاعتماد:</strong>{' '}
                {avgApprovalMinutes === null
                  ? 'لا توجد أخبار معتمدة في الفترة المحددة لحساب متوسط زمن الاعتماد.'
                  : <>متوسط الوقت من إنشاء الخبر حتى اعتماده <strong>{avgApprovalMinutes >= 120 ? countOf(Math.round(avgApprovalMinutes / 60), AR.hour) : countOf(avgApprovalMinutes, { ...AR.minute, zero: 'أقل من دقيقة' })}</strong>.</>}
              </p>
            </div>
          </div>
        );
        // This overview mounts only after the management scope check. Start
        // both independent reads now, keeping the same display gate as before.
        const operationalSection = (
          <div hidden={!report} className="min-w-0 max-w-full [&_select]:min-w-0 [&_select]:max-w-full [&_input]:min-w-0 [&_input]:max-w-full">
            <OperationalReports key={currentUser.id} deferDisplay={!report} taskFilter={taskFilter} onTaskFilter={onTaskFilter} />
          </div>
        );
        const airingSection = report && (
          <AiringOutcomes accepts={(session, item) => inPeriod(session.startedAt) &&
            (seesAll || !!item.stationId && scope.has(item.stationId)) && inStation(item.stationId) &&
            (selectedCategory === 'ALL' || item.categoryId === selectedCategory)} />
        );
        return <>
      {/* Top Metric Cards */}
      {report && <div data-midone-kpis className={isClassic ? 'grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-4' : 'grid grid-cols-2 lg:grid-cols-4 gap-3'}>
        <Metric
          modern={!isClassic}
          label="معدل نشر الأخبار"
          scope={periodLabel}
          icon={FileText}
          value={`${newsTotal > 0 ? Math.round((publishedCount / newsTotal) * 100) : 0}%`}
          note={newsTotal > 0 ? <>
            نُشر {publishedCount} من {newsTotal}{' '}
            <button type="button" className="no-print min-h-11 px-1 font-semibold text-blue-700 hover:underline" onClick={showReportRecords}>عرض سجلات الفترة</button>
          </> : 'لا أخبار في هذه الفترة'}
        />
        <Metric
          modern={!isClassic}
          label="جاهزية الحلقات للبث"
          scope={`${periodLabel}، كل المحطات`}
          icon={Tv}
          value={notAired > 0 ? `${readyEpisodes} من ${notAired}` : '—'}
          note={<>{notAired > 0 ? 'جاهزة من الحلقات التي لم تُبث بعد' : `لا حلقات تنتظر البث ${inPeriodWords}`} · {countOf(completedEpisodes, { ...AR.episode, zero: 'لا حلقات' })} بُثّت</>}
        />
        <Metric
          modern={!isClassic}
          label="دقة توقيت الرانداون"
          scope={periodLabel}
          icon={Clock}
          value={rundownAccuracy.total > 0 ? `${Math.round((rundownAccuracy.onTime / rundownAccuracy.total) * 100)}%` : '—'}
          note={
            rundownAccuracy.total > 0
              ? `${rundownAccuracy.onTime} من ${rundownAccuracy.total}: مجموع الفقرات ضمن ±60 ثانية من المدة المخططة`
              : 'لا حلقات بفقرات رانداون بعد'
          }
        />
        <Metric modern={!isClassic} label="الضيوف في الدليل" scope="العدد الكلي" icon={Users} value={guests.length} note="لا يتأثر بالفترة ولا بالمحطة." />
      </div>}

      {isClassic ? <>
        {operationalSection}
        {airingSection}
        {recordsSection}
        {categoryWorkflowCharts}
      </> : <>
        {recordsSection}
        {categoryWorkflowCharts}
        {airingSection}
        {operationalSection}
      </>}

      {/* Per station: a story counts for its writer's station; cards for each station that finished a step on them. */}
      {report && stationBreakdown.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-slate-800">حسب المحطة <span className="text-2xs font-normal text-slate-500">({periodLabel})</span></h2>
          <ReportBarChart title="عدد الأخبار حسب محطة الكاتب" selectedId={selectedStation}
            onSelect={id => {
              setSelectedStation(id === selectedStation ? 'ALL' : id);
              showReportRecords();
            }} rows={stationBreakdown
            .map(station => ({ id: station.id, label: station.name, value: station.total }))
            .sort((a, b) => b.value - a.value)} />
          <div role="region" tabIndex={0} aria-label="جدول المحطات" className={isClassic ? 'bg-white border border-slate-200 rounded-xl sm:overflow-x-auto print:overflow-visible' : 'bg-white border border-slate-200/90 rounded-2xl shadow-2xs sm:overflow-x-auto print:overflow-visible'}>
            <table role="table" className="workspace-dense-table max-sm:block w-full sm:min-w-[40rem] print:min-w-0 text-xs">
              <thead role="rowgroup" className="max-sm:sr-only">
                <tr role="row" className={isClassic ? 'text-slate-600 border-b border-slate-200' : 'bg-slate-50/80 text-slate-600 border-b border-slate-200'}>
                  <th role="columnheader" scope="col" className={`sticky right-0 p-3 text-start font-bold ${isClassic ? 'bg-white' : 'bg-slate-50'}`}>المحطة</th>
                  {STATION_COLUMNS.map(({ key, label }) => (
                    <th role="columnheader" key={key} scope="col" className="p-3 font-bold text-start whitespace-nowrap print:whitespace-normal">{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody role="rowgroup" className="max-sm:block">
                {stationBreakdown.map((r) => (
                  <tr role="row" key={r.id} className="max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-3 max-sm:gap-y-2.5 max-sm:p-3 border-b border-slate-200 last:border-0">
                    <th role="rowheader" scope="row" className="max-sm:col-span-full sm:p-3 text-start font-bold text-slate-900 max-sm:text-sm sm:whitespace-nowrap sm:sticky sm:right-0 bg-white [overflow-wrap:anywhere]">{r.name}</th>
                    {STATION_COLUMNS.map(({ key, label }) => (
                      <td role="cell" key={key} className="sm:p-3 tabular-nums">
                        <span aria-hidden="true" className="block sm:hidden text-slate-600">{label}</span>
                        <span className="max-sm:font-semibold">{r[key]}</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-2xs text-slate-500">يُنسب الخبر إلى محطة كاتبه. الحلقات لا تُنسب إلى محطة، فأرقامها تخص كل المحطات.</p>
        </section>
      )}
      </>;
      })()}
    </div>
  );
};
