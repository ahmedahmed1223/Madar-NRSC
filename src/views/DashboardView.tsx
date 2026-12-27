import '../components/dashboard/midone-dashboard.css';
import { countLabel } from '../shared/labels';
import { FieldModeDashboard } from '../components/dashboard/FieldModeDashboard';
import { StationClock } from '../components/common/StationClock';
import { validZone } from '../shared/dateFormat';
import { arabicDate, localDateString } from '../shared/dates';
import { Avatar } from '../components/common/Avatar';
import React from 'react';
import { useLiveData } from '../hooks/useLiveData';
import { stationWorkDay, stationWorkTime } from '../shared/myWork';
import { Flame, Video, CheckSquare, ClipboardList, Users, ArrowUpRight, Plus, Radio, FileCheck, Calendar as CalendarIcon, AlertTriangle, FolderOpen, NotebookPen } from 'lucide-react';
import { Badge } from '../components/common/Badge';
import { RbacService } from '../services/rbacService';
import { NewsItem, Program, Episode, EditorialTask, Guest, BreakingNews, User, Category } from '../types';
import { AppView } from '../components/layout/Sidebar';

import { EditorialQueuePreview } from '../components/dashboard/EditorialQueuePreview';
import { MyWorkPanel } from '../components/dashboard/MyWorkPanel';
import { PWAMobilePrompt } from '../components/common/PWAMobilePrompt';
import { TodayStatusPanel } from '../components/dashboard/TodayStatusPanel';
import { OperationalOverview, type OverviewSection } from '../components/dashboard/OperationalOverview';
import { dashboardNewsAnalytics } from '../components/dashboard/dashboardChartData';
import { DistributionChart, TrendChart } from '../components/reports/AnalyticCharts';
import { useUiStyle } from '../hooks/useUiStyle';
import { DashboardMetrics } from '../components/dashboard/DashboardMetrics';
import { useDashboardSections } from '../components/dashboard/dashboardSections';
import { DashboardPreferencesDrawer, dashboardPreferencesId, type DashboardPanelGroup } from '../components/dashboard/DashboardPreferencesDrawer';
import type { DashboardPanel } from '../shared/dashboardPreferences';
import { CloudDownload, SlidersHorizontal } from 'lucide-react';
import { offlineReadinessLabel, type OfflineWorkspaceReadiness } from '../services/offlineWorkspacePreference';
import { AirDayPreview } from '../components/dashboard/AirDayPreview';
import { FilterTabs } from '../components/common/FilterTabs';
import { isManagerRole, issuesInScope, managerScope, reviewableNews, stationGroupsOf } from '../shared/managerToday';
import { stationsOf } from '../shared/stations';
import { awaitsMyReview, canRequestBreaking } from '../shared/newsWorkflow';
import { apiService } from '../services/api';
import { useSetupReminder } from '../components/setup/SetupWizard';
import { sectionOrderFor } from '../shared/navigation';
import { setupCommand } from '../services/uiEvents';
import { AdminExceptionSummary, ApprovedMaterialSummary } from '../components/dashboard/DailyDashboardSummaries';
import { canShowAdminExceptions, canShowApprovedMaterial, isApprovedMaterial } from '../shared/dailyDashboardSummaries';
import { isTaskClosed } from '../shared/taskWorkflow';
import { assignedWorkOnly, cardAssignedTo, taskAssigneeId } from '../shared/assignedWork';
import { cardState, isCardLate, isStepOpen } from '../shared/productionCards';
import { episodeReadiness, isRequestClosed } from '../shared/production';
import { departmentIdOf, departmentsOf } from '../shared/departments';
interface DashboardViewProps {
  offlineWorkspace?: { readiness: OfflineWorkspaceReadiness; open: () => void };
  newsList: NewsItem[];
  breakingNews?: BreakingNews[];
  programs?: Program[];
  episodes: Episode[];
  tasks: EditorialTask[];
  guests: Guest[];
  categories?: Category[];
  currentUser: User;
  onNavigate: (view: string) => void;
  onSelectEpisode?: (episodeId: string) => void;
  onSelectNews?: (newsId: string) => void;
  onCreateNews?: () => void;
  onCreateEpisode?: () => void;
  onCreateTask?: () => void;
  onOpenBulletin?: (id: string) => void;
}

const TASK_PRIORITY_LABELS: Record<string, string> = {
  CRITICAL: 'حرجة',
  URGENT: 'عاجلة',
  HIGH: 'عالية',
  MEDIUM: 'متوسطة',
  NORMAL: 'عادية',
  LOW: 'منخفضة',
};

export const DashboardView: React.FC<DashboardViewProps> = ({
  offlineWorkspace,
  newsList = [],
  breakingNews = [],
  programs = [],
  episodes = [],
  tasks = [],
  guests = [],
  categories = [],
  currentUser,
  onNavigate,
  onSelectEpisode = (_id: string) => {},
  onSelectNews = (_id: string) => {},
  onCreateNews = () => {},
  onCreateEpisode = () => {},
  onCreateTask,
  onOpenBulletin,
}) => {
  const { style: uiStyle } = useUiStyle();
  useLiveData(['settings', 'roles', 'productionCards', 'requests', 'bulletins', 'media'], 60_000);
  const referenceTime = Date.now();
  const stationZone = apiService.getSettings().defaultTimezone;
  const can = (permission: string) => RbacService.hasPermission(currentUser, permission);
  const canOpen = (screen: string) => RbacService.canOpenScreen(currentUser, screen);
  const restrictedToOwnWork = assignedWorkOnly(can);

  const underReviewCount = (newsList || []).filter((n) => n.status === 'UNDER_REVIEW').length;
  // Only what this colleague can act on: others' stories, and for a branch manager their stations' writers.
  const canReview = can('news.review') || can('news.approve');
  const stationOfUser = new Map(apiService.getUsers().map((u) => [u.id, u.stationId]));
  const stations = stationsOf(apiService.getSettings());
  const reviewQueue = reviewableNews(newsList, currentUser, { canReview, stations, stationOf: (id) => stationOfUser.get(id) });
  const pendingReviewNewsCount = reviewQueue.length;
  const isManager = isManagerRole(currentUser.role);
  const activeBreaking = (breakingNews || []).filter(b => b.isActive && (!b.expiresAt || Date.parse(b.expiresAt) > referenceTime));
  const activeBreakingCount = activeBreaking.length;
  const todayKey = stationWorkDay(new Date(referenceTime), stationZone);
  // Upcoming = on air now, or scheduled from today on and not yet aired; earliest first.
  const nowKey = `${todayKey} ${stationWorkTime(new Date(referenceTime), stationZone)}`;
  const upcomingEpisodes = (episodes || [])
    .filter((e) => e.status === 'ON_AIR' || (!['CANCELLED', 'ARCHIVED', 'BROADCASTED'].includes(e.status) && `${(e.broadcastDate || '').slice(0, 10)} ${e.endTime || e.startTime || ''}` >= nowKey))
    .sort((a, b) => `${a.broadcastDate} ${a.startTime}`.localeCompare(`${b.broadcastDate} ${b.startTime}`));
  const todayEpisodes = (episodes || []).filter(
    (e) => e.status === 'ON_AIR' || ((e.broadcastDate || '').slice(0, 10) === todayKey && !['CANCELLED', 'ARCHIVED', 'BROADCASTED'].includes(e.status))
  );
  const visibleTasks = restrictedToOwnWork
    ? (tasks || []).filter((t) => taskAssigneeId(t) === currentUser.id)
    : (tasks || []);
  const openTasks = visibleTasks.filter((t) => !isTaskClosed(t.status));
  const myOpenTasks = openTasks.filter((t) => taskAssigneeId(t) === currentUser.id);
  const overdueTasks = openTasks.filter((t) => t.dueDate && Date.parse(t.dueDate) < referenceTime).length;
  const stationDate = new Intl.DateTimeFormat('en-CA', { timeZone: validZone(stationZone), year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayOf = (iso?: string) => (iso && Number.isFinite(Date.parse(iso)) ? stationDate.format(new Date(iso)) : '');
  const newsToday = (newsList || []).filter((n) => dayOf(n.createdAt) === todayKey).length;
  const newsAnalytics = uiStyle === 'midone' && canOpen('news') ? dashboardNewsAnalytics(newsList, todayKey, dayOf) : undefined;
  const publishedToday = (newsList || []).filter((n) => n.status === 'PUBLISHED' && dayOf(n.publishDate || n.updatedAt) === todayKey).length;

  // CRITICAL Priority News
  const criticalNews = (newsList || []).filter((n) => n.priority === 'CRITICAL' && n.status !== 'ARCHIVED' && n.status !== 'UNPUBLISHED'
    && !(canOpen('breaking') && activeBreaking.some(item => item.newsId === n.id)));

  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'DRAFT': return 'مسودات قيد العمل';
      case 'UNDER_REVIEW': return 'بانتظار المراجعة';
      case 'APPROVED': return 'معتمد للنشر';
      case 'PUBLISHED': return 'تم النشر';
      default: return status;
    }
  };

  const canSetup = can('system.settings');
  // Each role sees the panels of its job: the news queues for writers and editors, the broadcast
  // schedule for programme and air staff and for managers, the guest directory for those who book guests.
  const workFirst = !canOpen('news') && !canOpen('episodes');
  const canAssignTasks = canOpen('tasks') && (can('tasks.create_assign') || RbacService.leadsDepartment(currentUser));
  const allCards = apiService
    .getCards()
    .filter((c) => !c.deletedAt && (!restrictedToOwnWork || cardAssignedTo(c, currentUser.id)));
  const openCards = allCards.filter((c) => c.status === 'OPEN');
  const lateCardsCount = openCards.filter((c) => isCardLate(c, referenceTime)).length;
  const blockedCardsCount = openCards.filter((card) => cardState(card, referenceTime) === 'BLOCKED').length;
  const myOpenCardSteps = openCards
    .flatMap((c) => c.steps || [])
    .filter((s) => isStepOpen(s) && (s.assigneeId === currentUser.id || s.reviewerId === currentUser.id));

  const userDeptId = departmentIdOf(currentUser);
  const deptRequests = apiService
    .getRequests()
    .filter(
      (r) =>
        !r.deletedAt &&
        ((userDeptId && r.departmentId === userDeptId) ||
          r.requesterId === currentUser.id ||
          r.assigneeId === currentUser.id ||
          r.addressedToId === currentUser.id)
    );
  const openDeptRequests = deptRequests.filter((r) => !isRequestClosed(r.status));
  const urgentDeptRequests = openDeptRequests.filter((r) => r.priority === 'URGENT').length;

  const completedTasksToday = visibleTasks.filter(
    (t) => isTaskClosed(t.status) && t.status !== 'CANCELLED' && dayOf(t.completedAt) === todayKey
  ).length;
  const completedStepsToday = allCards
    .flatMap((c) => c.steps || [])
    .filter((s) => s.status === 'DONE' && dayOf(s.doneAt) === todayKey && (!restrictedToOwnWork || s.assigneeId === currentUser.id))
    .length;
  const completedTodayCount = completedTasksToday + completedStepsToday;

  const domain = sectionOrderFor(currentUser)[1];
  const inPreparation = upcomingEpisodes.filter(episode => !episode.deletedAt && !['ON_AIR', 'READY_FOR_BROADCAST'].includes(episode.status));
  const nextEpisode = inPreparation.find(episode => episode.producerId === currentUser.id) || inPreparation[0];
  const nextReview = reviewQueue.find(item => awaitsMyReview(can, currentUser.id, item, referenceTime));
  const canCreateNews = canOpen('news') && can('news.create');
  const canCreateEpisode = canOpen('episodes') && can('episodes.create');
  const canTrackCards = isManager && canOpen('cards') && can('cards.view');
  const nextIssue = canTrackCards
    ? issuesInScope(apiService.getCards(), managerScope(currentUser, stations, can('workload.view_all'), stationGroupsOf(apiService.getSettings())), referenceTime)[0]
    : undefined;
  const canRecordWork = canOpen('work-log');
  const nextActionDetail = nextIssue
    ? [nextIssue.card.title, nextIssue.step?.title, nextIssue.step?.assigneeName].filter(Boolean).join(' · ')
    : undefined;
  const primaryAction = canTrackCards
    ? nextIssue
      ? { label: nextIssue.blocked ? 'متابعة تكليف متعطل' : 'متابعة تكليف متأخر', Icon: AlertTriangle, run: () => onNavigate(`/cards/${encodeURIComponent(nextIssue.card.id)}`) }
      : { label: 'متابعة التكليفات', Icon: ClipboardList, run: () => onNavigate('/cards?queue=open') }
    : currentUser.role === 'MEDIA' && canOpen('media')
      ? { label: 'فتح مكتبة الوسائط', Icon: FolderOpen, run: () => onNavigate('media') }
    : workFirst
      ? canAssignTasks
        ? { label: 'إسناد مهمة جديدة', Icon: Plus, run: () => (onCreateTask ? onCreateTask() : onNavigate('tasks')) }
        : canOpen('tasks') && myOpenTasks.length > 0
          ? { label: 'متابعة مهامي المفتوحة', Icon: CheckSquare, run: () => onNavigate('/tasks?queue=mine') }
          : canOpen('cards')
            ? { label: 'فتح تكليفاتي', Icon: ClipboardList, run: () => onNavigate('/cards?queue=mine') }
            : null
      : domain === 'programs' && canOpen('episodes')
        ? nextEpisode && canOpen('episode-workspace')
          ? { label: 'متابعة تجهيز الحلقة', Icon: Video, run: () => onSelectEpisode(nextEpisode.id) }
          : canCreateEpisode
            ? { label: 'إعداد حلقة جديدة', Icon: Video, run: onCreateEpisode }
            : { label: 'فتح الحلقات', Icon: Video, run: () => onNavigate('episodes') }
        : canOpen('news') && nextReview
          ? { label: 'مراجعة خبر ينتظر قرارك', Icon: FileCheck, run: () => onSelectNews(nextReview.id) }
          : canCreateNews
            ? { label: 'خبر صحفي جديد', Icon: Plus, run: onCreateNews }
            : canCreateEpisode
              ? { label: 'إعداد حلقة جديدة', Icon: Video, run: onCreateEpisode }
              : null;
  const airAccess = canOpen('episodes') || canOpen('bulletins') || canOpen('breaking');
  const adminAccess = canShowAdminExceptions(can, canOpen);
  const { tabs, authorized, selected, select, preferences, save, scope, status } = useDashboardSections(currentUser.id, airAccess, isManager || adminAccess);
  const [customizingScope, setCustomizingScope] = React.useState<string | null>(null);
  const customizing = !!scope && customizingScope === scope;
  const work = selected.id === 'work';
  const air = selected.id === 'air';
  const management = selected.id === 'management';
  const panelVisible = (key: DashboardPanel) => !preferences.hiddenPanels.includes(key);
  const canSeeQueues = canOpen('news') && (can('news.create') || canReview);
  const canSeeGuests = canOpen('guests') && (domain === 'programs' || domain === 'admin' || can('guests.manage'));
  const airPanelKeys: DashboardPanel[] = ['air-metrics', ...(canOpen('bulletins') || canOpen('breaking') ? ['air-preview' as const] : []), ...(canOpen('episodes') ? ['air-schedule' as const] : []), ...(canSeeGuests ? ['air-guests' as const] : [])];
  const forceAirMetrics = airPanelKeys.every(key => !panelVisible(key));
  const showQueues = work && canSeeQueues && panelVisible('work-queue');
  const showSchedule = air && canOpen('episodes') && panelVisible('air-schedule');
  const showGuests = (air || (!airAccess && work)) && canSeeGuests && panelVisible(air ? 'air-guests' : 'work-guests');
  const showTasks = work && canOpen('tasks') && panelVisible('work-tasks');
  const showBroadcast = air && (canOpen('bulletins') || canOpen('breaking')) && panelVisible('air-preview');
  const readiness = showSchedule ? { media: apiService.getMedia(), requests: apiService.getRequests(), timeZone: stationZone } : undefined;
  const setup = useSetupReminder(currentUser);
  const sideOnly = !showSchedule && !showQueues && !showBroadcast;
  const metrics = workFirst
    ? [
        canOpen('tasks')
          ? {
              label: 'مهام مفتوحة',
              period: 'الآن',
              value: openTasks.length,
              note: `${overdueTasks} متأخرة · من ${visibleTasks.length} في كل الفترات`,
              tone: overdueTasks ? 'text-amber-700' : 'text-slate-900',
              onSelect: () => onNavigate('/tasks?queue=open'),
            }
          : null,
        canOpen('cards')
          ? {
              label: 'تكليفات جارية',
              period: 'الآن',
              value: openCards.length,
              note: `${lateCardsCount} متأخرة · ${blockedCardsCount} متعطلة`,
              tone: blockedCardsCount ? 'text-red-700' : lateCardsCount ? 'text-amber-700' : 'text-slate-900',
              onSelect: () => onNavigate('/cards?queue=open'),
            }
          : null,
        canOpen('requests')
          ? {
              label: 'طلبات القسم',
              period: 'الآن',
              value: openDeptRequests.length,
              note: urgentDeptRequests ? `${urgentDeptRequests} عاجلة · من ${deptRequests.length} طلباً` : `من ${deptRequests.length} طلباً مرتبطاً بقسمك`,
              tone: urgentDeptRequests ? 'text-amber-700' : 'text-slate-900',
              onSelect: () => onNavigate('requests'),
            }
          : null,
        canOpen('tasks') || canOpen('cards')
          ? {
              label: 'أُنجز اليوم',
              period: 'اليوم',
              value: completedTodayCount,
              note: `${completedTasksToday} مهام · ${completedStepsToday} خطوات تكليف`,
              tone: completedTodayCount > 0 ? 'text-emerald-700' : 'text-slate-900',
            }
          : null,
      ].filter((m): m is NonNullable<typeof m> => m !== null)
    : [
        { screen: 'news', label: 'أخبار', period: 'اليوم', value: newsToday, trend: newsAnalytics?.trend.map(point => point.values[0]), trendLabel: 'الأخبار المضافة حسب اليوم خلال آخر 7 أيام', note: `${publishedToday} نُشر اليوم · ${underReviewCount} قيد المراجعة الآن`, tone: 'text-slate-900' },
        { screen: 'breaking', label: 'العاجل على الشريط', period: 'الآن', value: activeBreakingCount, note: `من ${breakingNews.length} عاجل مسجل`, tone: activeBreakingCount ? 'text-red-700' : 'text-slate-900' },
        { screen: 'episodes', label: 'حلقات', period: 'اليوم', value: todayEpisodes.length, note: `${countLabel(upcomingEpisodes.length, { zero: 'لا حلقات قادمة', one: 'حلقة قادمة واحدة', two: 'حلقتان قادمتان', few: 'حلقات قادمة', many: 'حلقة قادمة' })} · ${countLabel(programs.length, { zero: 'لا برامج', one: 'برنامج واحد', two: 'برنامجان', few: 'برامج', many: 'برنامجاً' })}`, tone: 'text-slate-900' },
        { screen: 'tasks', label: 'مهام مفتوحة', period: 'الآن', value: openTasks.length, note: `${overdueTasks} متأخرة · من ${visibleTasks.length} في كل الفترات`, tone: overdueTasks ? 'text-amber-700' : 'text-slate-900' },
      ].filter(metric => canOpen(metric.screen)).map(({ screen, ...metric }) => ({ ...metric, onSelect: () => onNavigate(screen === 'tasks' ? '/tasks?queue=open' : screen) }));
  const dailyBulletins = canOpen('bulletins') ? apiService.getBulletins().filter(bulletin => bulletin.date === todayKey && !bulletin.deletedAt) : [];
  const airMetrics = [
    { screen: 'bulletins', label: 'نشرات', value: dailyBulletins.length, note: `${dailyBulletins.filter(b => b.status === 'PLANNING').length} قيد الإعداد` },
    { screen: 'episodes', label: 'حلقات متبقية', value: todayEpisodes.length, note: 'مجدولة أو على الهواء' },
    { screen: 'breaking', label: 'عواجل نشطة', value: activeBreakingCount, note: 'على الشريط الآن' },
    { screen: 'guests', label: 'دليل الضيوف', value: guests.length, note: 'الضيوف المتاحون لك' },
  ].filter(item => canOpen(item.screen)).map(({ screen, ...item }) => ({
    ...item, period: screen === 'breaking' || screen === 'guests' ? 'الآن' : 'اليوم', tone: 'text-slate-900', onSelect: () => onNavigate(screen),
  }));
  const visibleOverview: OverviewSection[] = [
    { id: 'tasks', rows: [
      { label: 'مفتوحة ضمن المهلة', count: openTasks.length - overdueTasks, detail: 'المهام المفتوحة التي لم يفت موعدها، مع المهام التي لا موعد لها.' },
      { label: 'متأخرة', count: overdueTasks, detail: 'المهام المفتوحة التي تجاوزت موعد التنفيذ.', tone: 'warning', path: '/tasks?queue=late' },
      { label: 'أُنجزت اليوم', count: completedTasksToday, detail: 'المهام التي سُجّل إنجازها في يوم عمل المحطة.' },
    ] },
    { id: 'cards', rows: [
      { label: 'تكليفات جارية', count: openCards.length, detail: 'بطاقات التكليف المفتوحة ضمن نطاق عملك.', path: '/cards?queue=open' },
      { label: 'منها متأخرة', count: lateCardsCount, detail: 'البطاقات المفتوحة التي تجاوزت موعدها.', tone: 'warning', path: '/cards?queue=late' },
      { label: 'منها متعطلة', count: blockedCardsCount, detail: 'البطاقات المفتوحة التي فيها خطوة متعطلة واحدة على الأقل.', tone: 'warning', path: '/cards?queue=blocked' },
    ] },
    { id: 'bulletins', rows: [
      { label: 'قيد الإعداد اليوم', count: dailyBulletins.filter(item => item.status === 'PLANNING').length, detail: 'نشرات يوم المحطة التي ما زالت في مرحلة الإعداد.' },
      { label: 'على الهواء', count: dailyBulletins.filter(item => item.status === 'ON_AIR').length, detail: 'نشرات اليوم المسجلة بحالة «على الهواء».' },
      { label: 'أُذيعت اليوم', count: dailyBulletins.filter(item => item.status === 'DONE').length, detail: 'نشرات اليوم المسجلة بحالة «أُذيعت».' },
    ] },
    { id: 'programs', rows: [
      { label: 'نشطة', count: programs.filter(item => item.status === 'ACTIVE').length, detail: 'البرامج المستمرة في دليل البرامج، بما فيها البرامج التي لا حلقة مجدولة لها اليوم.' },
      { label: 'متوقفة مؤقتًا', count: programs.filter(item => item.status === 'HIATUS').length, detail: 'البرامج التي سجّل المسؤول توقفها المؤقت.' },
      { label: 'مؤرشفة', count: programs.filter(item => item.status === 'ARCHIVED').length, detail: 'البرامج المحفوظة في الأرشيف.' },
    ] },
    { id: 'work-log', rows: [] },
  ];
  const overview = visibleOverview.filter(item => canOpen(item.id) || (item.id === 'work-log' && canOpen('work-log-reports')));
  const hour = Number(stationWorkTime(new Date(referenceTime), stationZone).slice(0, 2));
  const greeting = hour < 12 ? 'صباح الخير' : 'مساء الخير';
  const stationName = stations.find(item => item.id === currentUser.stationId)?.name;
  const departmentName = departmentsOf(apiService.getSettings()).find(item => item.id === userDeptId)?.name;
  const todaySummary = (workFirst
    ? [
        canOpen('tasks') &&
          countLabel(myOpenTasks.length, {
            zero: 'لا مهام مفتوحة بانتظارك',
            one: 'مهمة واحدة مفتوحة بانتظارك',
            two: 'مهمتان مفتوحتان بانتظارك',
            few: 'مهام مفتوحة بانتظارك',
            many: 'مهمة مفتوحة بانتظارك',
          }),
        canOpen('cards') &&
          countLabel(myOpenCardSteps.length, {
            zero: 'لا خطوات تكليف بانتظارك',
            one: 'خطوة تكليف واحدة بانتظارك',
            two: 'خطوتا تكليف بانتظارك',
            few: 'خطوات تكليف بانتظارك',
            many: 'خطوة تكليف بانتظارك',
          }),
      ]
    : [
        canOpen('episodes') && countLabel(todayEpisodes.length, { zero: 'لا حلقات مجدولة', one: 'حلقة واحدة مجدولة', two: 'حلقتان مجدولتان', few: 'حلقات مجدولة', many: 'حلقة مجدولة' }),
        canOpen('news') && canReview && countLabel(pendingReviewNewsCount, { zero: 'لا أخبار تنتظر مراجعتك', one: 'خبر واحد ينتظر مراجعتك', two: 'خبران ينتظران مراجعتك', few: 'أخبار تنتظر مراجعتك', many: 'خبراً ينتظر مراجعتك' }),
      ]
  ).filter(Boolean).join(' · ');
  const fieldScope = JSON.stringify([currentUser.stationId, currentUser.id]);
  const openApprovedMaterial = (id: string) => {
    const viewer = apiService.getCurrentUser();
    if (viewer.id !== currentUser.id || !canShowApprovedMaterial((permission) => RbacService.hasPermission(viewer, permission), (screen) => RbacService.canOpenScreen(viewer, screen))) return false;
    const item = apiService.getNewsById(id);
    if (!item || !isApprovedMaterial(item)) return false;
    onSelectNews(id);
    return true;
  };

  const liveBulletins = dailyBulletins.filter(item => item.status === 'ON_AIR');
  const criticalAir = (canOpen('breaking') && activeBreaking.length > 0) || (canOpen('bulletins') && liveBulletins.length > 0);
  const availableGroups: DashboardPanelGroup[] = [
    { tab: 'work', title: 'المؤشرات', sections: metrics.length ? [{ key: 'work-metrics', title: 'مؤشرات غرفة الأخبار اليوم' }] : [] },
    { tab: 'work', title: 'الإعداد', sections: canSetup && setup.pending ? [{ key: 'setup', title: 'الإعداد السريع' }] : [] },
    { tab: 'work', title: 'الملخصات والرسوم', sections: [
      ...(overview.length ? [{ key: 'work-overview' as const, title: 'نظرة تشغيلية' }] : []),
      ...(canShowApprovedMaterial(can, canOpen) ? [{ key: 'work-approved' as const, title: 'المواد المعتمدة والمنشورة' }] : []),
      ...(newsAnalytics ? [{ key: 'work-trend' as const, title: 'التدفق التحريري · آخر 7 أيام' }, { key: 'work-distribution' as const, title: 'حالات الأخبار المتاحة' }] : []),
    ] },
    { tab: 'work', title: 'طوابير التحرير', sections: canSeeQueues ? [{ key: 'work-queue', title: 'طوابير التحرير' }] : [] },
    { tab: 'work', title: 'متابعة المهام والضيوف', sections: [
      ...(canOpen('tasks') ? [{ key: 'work-tasks' as const, title: 'المهام المفتوحة' }] : []),
      ...(!airAccess && canSeeGuests ? [{ key: 'work-guests' as const, title: 'بنك الضيوف والخبراء' }] : []),
    ] },
    { tab: 'air', title: 'مؤشرات البث', sections: [{ key: 'air-metrics', title: 'مؤشرات البث اليوم', mandatory: forceAirMetrics, mandatoryReason: 'يجب إبقاء بطاقة واحدة على الأقل في هذا التبويب.' }] },
    { tab: 'air', title: 'متابعة البث', sections: [
      ...(canOpen('bulletins') || canOpen('breaking') ? [{ key: 'air-preview' as const, title: 'نشرات اليوم والعواجل' }] : []),
      ...(canOpen('episodes') ? [{ key: 'air-schedule' as const, title: 'جدول البث والحلقات القادمة' }] : []),
    ] },
    { tab: 'air', title: 'الضيوف', sections: canSeeGuests ? [{ key: 'air-guests', title: 'بنك الضيوف والخبراء' }] : [] },
    { tab: 'management', title: 'متابعة الإدارة', sections: [
      ...(isManager ? [{ key: 'management-today' as const, title: 'حالة العمل اليوم', mandatory: !adminAccess, mandatoryReason: 'يجب إبقاء بطاقة متاحة في مؤشرات الإدارة.' }] : []),
      ...(adminAccess ? [{ key: 'management-exceptions' as const, title: 'استثناءات النظام', mandatory: true, mandatoryReason: 'تظل حالة الاستثناءات التشغيلية متاحة.' }] : []),
    ] },
  ];
  const panelGroups = availableGroups.filter(group => authorized.some(tab => tab.id === group.tab));
  const orderedPanels = (keys: readonly DashboardPanel[]) => preferences.panelOrder.filter(key => keys.includes(key));

  const offlineStatus = offlineWorkspace && offlineReadinessLabel(offlineWorkspace.readiness);
  const prepared = offlineWorkspace?.readiness.startsWith('ready:');
  return (
    <div className="midone-dashboard-page @container/dashboard min-w-0 space-y-2 max-sm:[&>div:has([data-field-active=true])~*]:hidden">
      <div className="flex flex-wrap items-center justify-between gap-x-1 mb-1 sm:justify-end">
      <FieldModeDashboard key={fieldScope} scope={fieldScope} today={todayKey} zone={stationZone}
        tasks={canOpen('tasks') ? myOpenTasks : undefined}
        breaking={canOpen('breaking') ? activeBreaking : undefined}
        reports={canOpen('news') ? newsList : undefined}
        episodes={canOpen('episodes') ? todayEpisodes : undefined}
        bulletins={canOpen('bulletins') ? dailyBulletins : undefined}
        report={canOpen('news') && canRequestBreaking(can)} upload={canOpen('media') && can('media.upload')}
        navigate={onNavigate} openEpisode={canOpen('episode-workspace') ? onSelectEpisode : undefined} />
        {offlineWorkspace && <div className="midone-offline-bar flex min-w-0 items-center gap-1 text-xs text-slate-600 sm:gap-2">
          <span role="status" className={prepared ? 'max-lg:sr-only' : 'min-w-0 text-balance'}>{offlineStatus}</span>
          <button type="button" onClick={offlineWorkspace.open} aria-label="مساحة العمل دون اتصال" title={offlineStatus}
            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2 font-semibold text-blue-800 hover:bg-blue-50 sm:min-h-9 pointer-coarse:min-h-11">
            <CloudDownload size={16} aria-hidden="true" />
            <span><span className="hidden sm:inline">مساحة العمل </span>دون اتصال</span>
            {prepared && <span className="text-emerald-700 lg:hidden">· جاهز</span>}
          </button>
        </div>}
      </div>
      <header className="midone-dashboard-heading workspace-heading flex flex-col items-stretch justify-between gap-1.5 border-b border-slate-200/90 pb-2 @2xl/dashboard:flex-row @2xl/dashboard:items-end">
        <div className="min-w-0 flex-none space-y-1 @2xl/dashboard:flex-[1_1_19rem]">
          <h1 className="text-xl font-bold leading-relaxed sm:text-2xl">{greeting}، <bdi>{currentUser.fullName}</bdi></h1>
          {(stationName || departmentName) && <p className="text-sm font-medium text-slate-700">{[stationName, departmentName].filter(Boolean).join(' · ')}</p>}
          {todaySummary && <p className="max-w-2xl text-sm leading-relaxed text-slate-600">{todaySummary}</p>}
          <div className="lg:hidden">
            <StationClock className="flex-wrap" />
          </div>
        </div>

        <div className="min-w-0 space-y-1.5 self-start @2xl/dashboard:self-end">
          <div className="workspace-actions flex flex-wrap items-center gap-2">
            {primaryAction && <button type="button" onClick={primaryAction.run} aria-describedby={nextActionDetail ? 'dashboard-next-action' : undefined} className="min-h-11 inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-xs font-bold text-white shadow-2xs transition-colors hover:bg-blue-700">
              <primaryAction.Icon className="size-4" aria-hidden="true" />
              {primaryAction.label}
            </button>}
            {canAssignTasks && primaryAction?.label !== 'إسناد مهمة جديدة' && (
              <button type="button" onClick={onCreateTask ?? (() => onNavigate('tasks'))} className="min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-700 shadow-2xs transition-colors hover:bg-slate-50">
                <CheckSquare className="size-4 text-blue-600" aria-hidden="true" />
                مهمة جديدة
              </button>
            )}
            {canRecordWork && <button type="button" aria-label="تسجيل إنجاز في سجل العمل" onClick={() => onNavigate('/work-log')} className="min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-700 shadow-2xs transition-colors hover:bg-slate-50">
              <NotebookPen className="size-4 text-blue-600" aria-hidden="true" />
              تسجيل إنجاز
            </button>}
          </div>
          {nextActionDetail && <p id="dashboard-next-action" className="max-w-lg text-sm text-slate-700 [overflow-wrap:anywhere]">{nextActionDetail}</p>}
        </div>
      </header>

      <div className="flex min-w-0 items-center gap-2">
        {tabs.length > 1 && <FilterTabs label="أقسام الرئيسية" tabs={tabs} active={selected.id} onChange={select}
          visibleOnMobile className="midone-dashboard-tabs min-w-0 grow basis-0 max-sm:[&_[role=tablist]]:w-full max-sm:[&_[role=presentation]]:w-full max-sm:[&_[role=presentation]]:flex-nowrap max-sm:[&_[role=tab]]:min-w-0 max-sm:[&_[role=tab]]:flex-1 max-sm:[&_[role=tab]]:justify-center max-sm:[&_[role=tab]]:px-1 max-sm:[&_[role=tab]]:text-center" />}
        <button type="button" aria-controls={dashboardPreferencesId} aria-expanded={customizing} aria-label="تخصيص الرئيسية" title="تخصيص الرئيسية"
          disabled={!scope} onClick={() => setCustomizingScope(scope)}
          className="min-h-11 min-w-11 inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2 sm:px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50">
          <SlidersHorizontal size={16} aria-hidden="true" /><span className={tabs.length > 1 ? "hidden sm:inline" : undefined}>تخصيص الرئيسية</span>
        </button>
      </div>
      <div role={tabs.length > 1 ? 'tabpanel' : undefined} aria-label={tabs.length > 1 ? selected.label : undefined} className="midone-dashboard-section min-w-0 space-y-3 sm:space-y-4">
      {work && panelVisible('work-metrics') && <DashboardMetrics label="مؤشرات غرفة الأخبار اليوم" metrics={metrics} />}
      {air && (panelVisible('air-metrics') || forceAirMetrics) && <DashboardMetrics label="مؤشرات البث اليوم" metrics={airMetrics} />}

      {canOpen('news') && criticalNews.length > 0 && (
        <section aria-labelledby="dashboard-critical-title" className="rounded-2xl border border-red-200 bg-red-50 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 pb-2">
            <h2 id="dashboard-critical-title" className="flex items-center gap-2 text-sm font-bold text-red-800">
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
              مواد بأولوية حرجة <span className="font-mono tabular-nums">{criticalNews.length}</span>
            </h2>
            {criticalNews.length > 2 && (
              <button type="button" onClick={() => onNavigate('NEWS')} className="text-xs font-bold text-red-800 hover:underline">
                عرض الكل ({criticalNews.length})
              </button>
            )}
          </div>
          <ul className="divide-y divide-red-200 border-t border-red-200">
            {criticalNews.slice(0, 2).map(item => (
              <li key={item.id}>
                <button type="button" onClick={() => onSelectNews(item.id)} className="flex min-h-11 w-full flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-4 py-2 text-start hover:bg-red-100 focus-visible:outline-offset-[-2px]">
                  <span className="min-w-0 text-xs font-bold text-red-900 [overflow-wrap:anywhere]">{item.title}</span>
                  <span className="text-2xs font-semibold text-red-800">{getStatusLabel(item.status)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {criticalAir && !showBroadcast && <div aria-label="تنبيهات البث النشطة" className="space-y-2">
        <AirDayPreview bulletins={canOpen('bulletins') && liveBulletins.length ? liveBulletins : undefined}
          breaking={canOpen('breaking') && activeBreaking.length ? activeBreaking : undefined} onOpen={onOpenBulletin} onNavigate={onNavigate} />
      </div>}

      {work && canSetup && setup.pending && panelVisible('setup') && (
        <section data-tour="setup-wizard" aria-label="الإعداد السريع" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-2xl border border-blue-200 bg-blue-50/90 px-4 py-2.5 shadow-2xs">
          <div className="flex-1 min-w-0">
            <h2 className="text-sm font-bold text-slate-900">أكمل إعداد «مدار» لفريقك</h2>
            <p className="text-xs text-slate-700 mt-0.5 tabular-nums">{setup.done} من {setup.total} خطوات مكتملة</p>
          </div>
          <div className="hidden h-1.5 w-24 overflow-hidden rounded-full bg-white @2xl/dashboard:block" aria-hidden="true">
            <div className="h-full bg-blue-600" style={{ width: `${(setup.done / setup.total) * 100}%` }} />
          </div>
          <button type="button" onClick={() => setupCommand.emit('open')} className="min-h-11 shrink-0 rounded-xl px-2.5 text-xs font-bold text-blue-800 hover:bg-blue-100">
            {setup.done ? 'متابعة الإعداد' : 'بدء الإعداد السريع'}
          </button>
        </section>
      )}

      {management && orderedPanels(['management-today', 'management-exceptions']).map(key => key === 'management-today'
        ? isManager && (panelVisible(key) || !adminAccess) && <TodayStatusPanel key={key}
            currentUser={currentUser} episodes={episodes} onOpenEpisode={onSelectEpisode}
            onOpenBulletin={onOpenBulletin} onNavigate={(v) => onNavigate(v as AppView)} />
        : adminAccess && <AdminExceptionSummary key={key + '-' + currentUser.id} onOpenMonitor={() => onNavigate('/settings/monitor')} />)}
      {!management && adminAccess && !tabs.some(tab => tab.id === 'management') && <AdminExceptionSummary key={'exceptions-' + currentUser.id} onOpenMonitor={() => onNavigate('/settings/monitor')} />}

      {!work && !tabs.some(tab => tab.id === 'work') && <MyWorkPanel alertsOnly
        referenceTime={referenceTime} currentUser={currentUser} newsList={newsList} episodes={episodes} tasks={tasks}
        onOpenNews={onSelectNews} onOpenEpisode={onSelectEpisode} onNavigate={(v) => onNavigate(v as AppView)} onOpenBulletin={onOpenBulletin} />}

      {work && <div className="midone-dashboard-work-layout space-y-3 sm:space-y-4">
      <MyWorkPanel
        referenceTime={referenceTime}
        currentUser={currentUser}
        newsList={newsList}
        episodes={episodes}
        tasks={tasks}
        onOpenNews={onSelectNews}
        onOpenEpisode={onSelectEpisode}
        onNavigate={(v) => onNavigate(v as AppView)}
        onOpenBulletin={onOpenBulletin}
      />
      <div className="midone-dashboard-work-context space-y-3 sm:space-y-4">
      {orderedPanels(['work-overview', 'work-approved', 'work-trend', 'work-distribution']).filter(panelVisible).map(key => {
        if (key === 'work-overview') return <OperationalOverview key={key + currentUser.id} sections={overview} today={todayKey}
          canOpenPersonalLog={canOpen('work-log')} canReviewWorkLog={canOpen('work-log-reports')} onNavigate={onNavigate} />;
        if (key === 'work-approved') return canShowApprovedMaterial(can, canOpen) ? <ApprovedMaterialSummary key={key + currentUser.id} items={newsList} now={referenceTime} onOpen={openApprovedMaterial} /> : null;
        if (!newsAnalytics) return null;
        if (!newsAnalytics.distribution.length) return key === 'work-distribution'
          ? <p key={key} role="status" className="text-xs text-slate-600">لا توجد أخبار متاحة لعرض المؤشرات ضمن نطاقك.</p>
          : null;
        if (key === 'work-trend' && !newsAnalytics.trend.some(day => day.values.some(value => value != null && value > 0))) return null;
        if (key === 'work-trend') return <TrendChart key={key} title="التدفق التحريري · آخر 7 أيام" description="من المواد المتاحة لنطاق عملك، حسب توقيت المحطة. المنشورة هنا هي المواد المنشورة حالياً بتاريخ نشر مسجل." points={newsAnalytics.trend} series={[{ id:'created', label:'أخبار مضافة',tone:'blue' }, { id:'published', label:'أخبار منشورة حالياً',tone:'emerald' }]} unit="مادة" area />;
        return <DistributionChart key={key} title="حالات الأخبار المتاحة" description="الحالة الحالية لكل مادة، دون تكرار." rows={newsAnalytics.distribution} unit="مادة" />;
      })}
      </div>
      </div>}


      {/* Main Two-Column Operational Layout */}
      {!management && <div className={`midone-dashboard-columns grid grid-cols-1 gap-4 ${sideOnly || (!showTasks && !showGuests) ? '' : '@4xl/dashboard:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]'}`}>
        {/* Left Column (2 Cols in Arabic RTL): Upcoming Broadcast Schedule & News Flow */}
        {!sideOnly && <div className="min-w-0 space-y-4">
          {orderedPanels(['air-preview', 'air-schedule']).map(key => key === 'air-preview'
            ? showBroadcast && <AirDayPreview key={key} bulletins={canOpen('bulletins') ? dailyBulletins : undefined}
                breaking={canOpen('breaking') ? activeBreaking : undefined} onOpen={onOpenBulletin} onNavigate={onNavigate} />
            : showSchedule && (
          <div key={key} className="midone-panel midone-dashboard-detail bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <CalendarIcon className="w-5 h-5 text-blue-600" />
                <h3 className="font-bold text-slate-800 text-sm sm:text-base">
                  جدول البث المباشر والحلقات القادمة
                </h3>
              </div>
              <button
                onClick={() => onNavigate('EPISODES')}
                className="text-xs font-semibold text-blue-600 hover:underline flex items-center gap-1"
              >
                عرض كل الحلقات <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="space-y-3">
              {upcomingEpisodes.length === 0 && <p className="text-xs text-slate-500 text-center py-6">لا حلقات قادمة مجدولة.</p>}
              {upcomingEpisodes.slice(0, 3).map((ep) => (
                <button
                  key={ep.id}
                  type="button"
                  onClick={() => canOpen('episode-workspace') ? onSelectEpisode(ep.id) : onNavigate('episodes')}
                  className="midone-dashboard-schedule-row w-full text-start p-4 rounded-xl border border-slate-200/80 hover:border-blue-300 hover:bg-blue-50/20 focus-visible:ring-2 focus-visible:ring-blue-500 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <span className="block space-y-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-bold text-slate-800 text-sm">{ep.title}</span>
                      <Badge variant="primary" size="sm">
                        {ep.programName}
                      </Badge>
                      <span className="text-xs text-slate-500 whitespace-nowrap">الحلقة <span className="font-mono tabular-nums">{ep.episodeNumber}</span></span>
                    </span>
                    <span className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                      <span>تقديم: <strong className="text-slate-700">{ep.presenterName}</strong></span>
                      <span>•</span>
                      <span>إنتاج: <strong className="text-slate-700">{ep.producerName}</strong></span>
                      <span>•</span>
                      <span>الاستوديو: <strong className="text-slate-700">{ep.studioName}</strong></span>
                    </span>
                  </span>

                  <span className="flex items-center gap-4 self-end sm:self-center shrink-0">
                    <span className="text-left text-xs">
                      <span className="text-slate-500 block text-2xs whitespace-nowrap">{arabicDate((ep.broadcastDate || '').slice(0, 10))}</span>
                      <strong className="text-slate-800 font-bold font-mono tabular-nums whitespace-nowrap" dir="ltr">{ep.startTime}–{ep.endTime}</strong>
                    </span>
                    <span className="px-3 py-1 text-xs font-bold rounded-lg bg-blue-50 text-blue-700 whitespace-nowrap">
                      {readiness && episodeReadiness(ep, readiness).ready ? 'جاهزة' : 'تحتاج متابعة'}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
          ))}

          {showQueues && <EditorialQueuePreview items={newsList} categories={categories}
            onOpen={onSelectNews} onOpenList={() => onNavigate('NEWS_LIST')} />}
        </div>}

        {/* Right Column: Editorial Tasks & Guest Directory Preview (side by side when they are all there is) */}
        {(showTasks || showGuests) && <div className={sideOnly ? `grid grid-cols-1 gap-4 items-start ${showGuests && showTasks ? 'lg:grid-cols-2' : ''}` : 'space-y-6'}>
          {orderedPanels(air ? ['air-guests'] : ['work-tasks', 'work-guests']).map(key => key === 'work-tasks'
          ? showTasks && <div key={key} className="midone-panel midone-dashboard-detail bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <CheckSquare className="w-5 h-5 text-amber-700" />
                <h3 className="font-bold text-slate-800 text-sm">{workFirst ? 'مهام العمل المفتوحة' : 'مهام التحرير المفتوحة'}</h3>
              </div>
              <button
                onClick={() => onNavigate('TASKS')}
                className="text-xs font-semibold text-blue-600 hover:underline"
              >
                إدارة المهام
              </button>
            </div>

            <div className={sideOnly && !showGuests ? 'grid gap-2.5 lg:grid-cols-2' : 'space-y-2.5'}>
              {openTasks.length === 0 && (
                <p className="text-xs text-slate-500 text-center py-4">لا توجد مهام مفتوحة</p>
              )}
              {[...openTasks]
                .sort((a, b) => {
                  const urgent = (priority: string) => Number(['CRITICAL', 'URGENT'].includes(priority));
                  const due = (date: string) => Number.isFinite(Date.parse(date)) ? Date.parse(date) : Infinity;
                  return urgent(b.priority) - urgent(a.priority) || due(a.dueDate) - due(b.dueDate) || a.id.localeCompare(b.id);
                })
                .slice(0, 4)
                .map((task) => (
                <button
                  type="button"
                  key={task.id}
                  onClick={() => onNavigate(`/tasks/${encodeURIComponent(task.id)}`)}
                  className="midone-dashboard-task-row w-full text-right p-3 rounded-xl bg-slate-50/70 hover:bg-slate-100/80 border border-slate-200/60 space-y-1.5 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-bold text-slate-800 leading-snug">
                      {task.title}
                    </span>
                    <Badge
                      variant={['CRITICAL', 'URGENT'].includes(task.priority) ? 'danger' : task.priority === 'HIGH' ? 'warning' : 'default'}
                      size="sm"
                    >
                      {TASK_PRIORITY_LABELS[task.priority] || task.priority}
                    </Badge>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-2xs text-slate-500">
                    <span className="min-w-0 truncate">المسند إليه: {task.assigneeName || task.assignedToName || '—'}</span>
                    <span className="text-2xs shrink-0 tabular-nums">
                      {task.dueDate && Date.parse(task.dueDate) < Date.now() && !isTaskClosed(task.status) ? (
                        <span className="text-rose-700 font-bold">
                          متأخرة {countLabel(Math.max(1, Math.floor((Date.now() - Date.parse(task.dueDate)) / 86_400_000)), { zero: '', one: 'يوماً واحداً', two: 'يومين', few: 'أيام', many: 'يوماً' })}
                        </span>
                      ) : (
                        <>استحقاق: {task.dueDate ? arabicDate(localDateString(new Date(task.dueDate))) : '—'}</>
                      )}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </div>
          : showGuests && (
          <div key={key} className="midone-panel midone-dashboard-detail bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-purple-600" />
                <h3 className="font-bold text-slate-800 text-sm">بنك الضيوف والخبراء</h3>
              </div>
              <button
                onClick={() => onNavigate('GUESTS')}
                className="text-xs font-semibold text-blue-600 hover:underline"
              >
                تصفح البنك
              </button>
            </div>

            <div className="space-y-2">
              {guests.slice(0, 3).map((guest) => (
                <button
                  type="button"
                  key={guest.id}
                  onClick={() => onNavigate('GUESTS')}
                  className="w-full text-right flex items-center gap-3 p-1.5 -mx-1.5 rounded-lg hover:bg-slate-50 transition-colors"
                >
                  <Avatar src={guest.avatarUrl} name={guest.fullName} className="w-10 h-10 rounded-full ring-1 ring-slate-200" />
                  <div className="truncate flex-1">
                    <span className="text-xs font-bold text-slate-800 block truncate">
                      {guest.fullName}
                    </span>
                    <span className="text-2xs text-slate-500 block truncate">
                      {guest.jobTitle} - {guest.organization}
                    </span>
                  </div>
                  <span className="text-2xs text-slate-500 shrink-0 tabular-nums">
                    {guest.totalAppearances ? `${guest.totalAppearances} ظهور` : 'جديد'}
                  </span>
                </button>
              ))}
            </div>
          </div>
          ))}
        </div>}
      </div>}
      </div>
      <DashboardPreferencesDrawer open={customizing} onClose={() => setCustomizingScope(null)}
        authorized={authorized} groups={panelGroups} preferences={preferences} save={save} status={status} />
      <PWAMobilePrompt key={'pwa-' + currentUser.id} userId={currentUser.id} />
    </div>
  );
};
