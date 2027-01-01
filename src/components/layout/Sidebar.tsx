import { APP_ICON_URL, APP_NAME, APP_TAGLINE } from '../../shared/brand';
import { hasSeenWhatsNew, WHATS_NEW_SEEN_EVENT } from '../../services/whatsNewSeen';
import { departmentIdOf } from '../../shared/departments';
import { isApprover } from '../../shared/bulletins';
import { localDateString } from '../../shared/dates';
import { unreadByChannel } from '../../shared/chat';
import { RbacService } from '../../services/rbacService';
import { canOpenDestination } from '../../services/navigationAccess';
import { dataStore } from '../../services/dataStore';
import { useLiveData } from '../../hooks/useLiveData';
import { useUiStyle } from '../../hooks/useUiStyle';
import { apiService } from '../../services/api';
import React, { useEffect, useRef, useState } from 'react';
import { REPORT_SECTION_LABELS, WORK_QUEUE_LABELS, type WorkQueue } from '../../services/router';
import { canCreateInfographics, canOpenGraphicsControl, graphicsStudioNavigation } from '../media/graphicsStudioNavigation';
import { StaffAccess } from './StaffAccess';
import { STAFF_NAV, AUTO_GRAPHICS_NAV, GRAPHICS_CONTROL_NAV, GRAPHICS_STUDIO_NAV, GRAPHICS_ROUTES, NAV_SECTIONS, defaultFolded, isSimpleNavItem, visibleSavedShortcuts, sectionOfScreen, type NavSectionId } from '../../shared/navigation';
import { useSectionOrder } from '../../hooks/useSectionOrder';

const SimpleMenuEditor = React.lazy(() => import('./SimpleMenuEditor').then(module => ({ default: module.SimpleMenuEditor })));

interface NavItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>;
  badge: string | null;
  badgeColor?: string;
  /** What waits there, summed on a folded section. */
  count?: number;
}
import {
  LayoutDashboard,
  Bell,
  Newspaper,
  FolderGit2,
  Flame,
  MonitorPlay,
  MonitorUp,
  BookOpen,
  BookOpenText,
  ArrowLeftRight,
  ClipboardList,
  MessagesSquare,
  Scale,
  CalendarClock,
  Rss,
  Tv,
  Video,
  Users,
  CheckSquare,
  Calendar,
  Image as ImageIcon,
  Archive,
  Film,
  Shapes,
  ChartNoAxesCombined,
  BarChart3,
  ShieldCheck,
  Settings,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  Radio,
  Sparkles,
  UserCog,
  X,
  ListVideo,
  LayoutGrid,
  CalendarDays,
  CalendarRange,
  NotebookPen,
  Target,
  Trash2,
  Megaphone,
} from 'lucide-react';
import { EditorialTask, Episode, NewsItem, User } from '../../types';
import { cardsAwaitingMyDecision, isManagerRole, reviewableNews } from '../../shared/managerToday';
import { stationsOf } from '../../shared/stations';
import { trapTab } from '../../shared/focus';
import { taskAssigneeId } from '../../shared/assignedWork';
import { isTaskClosed } from '../../shared/taskWorkflow';

/**
 * The rail's counts are personal: my open tasks, the stories I can actually review (none for
 * someone who does not review), and episodes ready for air.
 */
export function personalBadgeCounts(user: User | null | undefined, news: NewsItem[] = [], tasks: EditorialTask[] = [], episodes: Episode[] = []) {
  if (!user) return { news: 0, tasks: 0, episodes: 0 };
  const canReview = RbacService.hasPermission(user, 'news.review') || RbacService.hasPermission(user, 'news.approve');
  const stationOf = new Map(apiService.getUsers().map((u) => [u.id, u.stationId]));
  return {
    news: reviewableNews(news, user, { canReview, stations: stationsOf(apiService.getSettings()), stationOf: (id) => stationOf.get(id) }).length,
    tasks: tasks.filter((t) => taskAssigneeId(t) === user.id && !isTaskClosed(t.status)).length,
    episodes: episodes.filter((e) => e.status === 'READY_FOR_BROADCAST').length,
  };
}

export type AppView =
  | 'DASHBOARD'
  | 'NEWS_LIST'
  | 'NEWS_CREATE'
  | 'NEWS_EDIT'
  | 'STORIES'
  | 'BREAKING_NEWS'
  | 'PROGRAMS'
  | 'PROGRAM_DETAIL'
  | 'EPISODES'
  | 'EPISODE_WORKSPACE'
  | 'GUESTS'
  | 'TASKS'
  | 'CALENDAR'
  | 'MEDIA'
  | 'REPORTS'
  | 'AUDIT_LOGS'
  | 'USERS'
  | 'TESTS'
  | 'SETTINGS'
  | 'DATABASE';

export interface SidebarProps {
  currentView?: AppView | string;
  onNavigate?: (view: any) => void;
  activeNav?: string;
  focusId?: string | null;
  workQueue?: WorkQueue;
  onSelectNav?: (navId: string) => void;
  onOpenAssistant?: () => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  isMobileOpen?: boolean;
  onCloseMobile?: () => void;
  breakingCount?: number;
  pendingReviewCount?: number;
  pendingTasksCount?: number;
  currentUser?: User;
  badgeCounts?: {
    news?: number;
    tasks?: number;
    episodes?: number;
  };
}

const SIDEBAR_BADGE_COLLECTIONS = ['roles', 'settings', 'requests', 'onAir', 'bulletins', 'bulletinStories', 'diary', 'messages', 'chatReads', 'productionCards'] as const;

export const Sidebar: React.FC<SidebarProps> = (props) => {
  const { isMobileOpen = false, onCloseMobile, isCollapsed: controlledCollapsed, onToggleCollapse } = props;
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const toggleCollapse = onToggleCollapse ?? (() => setInternalCollapsed(value => !value));
  const [isOnline, setIsOnline] = useState(true);
  useEffect(
    () =>
      dataStore.subscribe((evt) => {
        if (evt.type === 'sync-status') setIsOnline(evt.online);
      }),
    []
  );
  // On phones and narrow tablets, the closed menu stays out of Tab order and screen readers.
  const [isSmallScreen, setIsSmallScreen] = useState(() => typeof window !== 'undefined' && window.matchMedia('(width < 64rem)').matches);
  const isCollapsed = !isSmallScreen && (controlledCollapsed ?? internalCollapsed);
  useEffect(() => {
    const mq = window.matchMedia('(width < 64rem)');
    const on = () => setIsSmallScreen(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  const asideRef = useRef<HTMLElement>(null);
  const closeMobileRef = useRef(onCloseMobile);
  closeMobileRef.current = onCloseMobile;
  useEffect(() => {
    if (!isMobileOpen) return;
    if (!isSmallScreen) {
      closeMobileRef.current?.();
      return;
    }
    const drawer = asideRef.current;
    const opener = document.querySelector<HTMLButtonElement>('[aria-controls="workspace-navigation"]');
    drawer?.querySelector<HTMLElement>('[aria-label="إغلاق القائمة"]')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !drawer) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMobileRef.current?.();
      } else {
        trapTab(e, drawer);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      requestAnimationFrame(() => {
        if (opener?.getClientRects().length && (document.activeElement === document.body || drawer?.contains(document.activeElement))) opener.focus({ preventScroll: true });
      });
    };
  }, [isSmallScreen, isMobileOpen]);

  // Keep the drawer shell addressable from the menu button on cold mobile starts.
  // Mount the live badges and scoped shortcuts on first use, then retain their state.
  const [mounted, setMounted] = useState(!isSmallScreen || isMobileOpen);
  if (!mounted && (!isSmallScreen || isMobileOpen)) setMounted(true);

  return (
    <>
      {/* Mobile backdrop */}
      {isMobileOpen && (
        <div
          className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs z-40 lg:hidden transition-opacity"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        ref={asideRef}
        id="workspace-navigation"
        data-collapsed={isCollapsed}
        aria-label="القائمة الرئيسية"
        {...(isSmallScreen && !isMobileOpen ? { inert: true, 'aria-hidden': true } : {})}
        {...(isSmallScreen && isMobileOpen ? { role: 'dialog', 'aria-modal': true } : {})}
        className={`theme-fixed bg-slate-950 text-slate-300 border-s border-white/5 flex shrink-0 flex-col select-none
          fixed inset-y-0 start-0 z-50 lg:relative lg:z-20 lg:transition-none
          ${isMobileOpen ? 'translate-x-0 shadow-2xl' : 'translate-x-full lg:translate-x-0'}
          ${isCollapsed ? 'w-16' : 'w-64 sm:w-72 lg:w-56 2xl:w-64'} max-w-[calc(100vw-3rem)]
        `}
      >
        {mounted && <RailContents {...props} asideRef={asideRef} isSmallScreen={isSmallScreen}
          isOnline={isOnline} isCollapsed={isCollapsed} toggleCollapse={toggleCollapse} />}
      </aside>
    </>
  );
};

interface RailProps extends SidebarProps {
  asideRef: React.RefObject<HTMLElement | null>;
  isSmallScreen: boolean;
  isOnline: boolean;
  isCollapsed: boolean;
  toggleCollapse: () => void;
}

const RailContents: React.FC<RailProps> = ({
  asideRef,
  isSmallScreen,
  isOnline,
  currentView,
  onNavigate,
  activeNav,
  focusId,
  workQueue,
  onSelectNav,
  onOpenAssistant,
  isCollapsed,
  toggleCollapse,
  isMobileOpen = false,
  onCloseMobile,
  breakingCount = 0,
  pendingReviewCount = 0,
  pendingTasksCount = 0,
  currentUser,
  badgeCounts,
}) => {
  useLiveData([...SIDEBAR_BADGE_COLLECTIONS]);
  const { isClassic, isMidone } = useUiStyle();

  // Determine current active navigation identifier (normalize to lowercase for matching)
  const screen = (activeNav || currentView || 'dashboard').toString().toLowerCase();
  const studio = graphicsStudioNavigation(currentUser);
  const { allowed: staffAllowed } = React.useContext(StaffAccess);
  const activeIdentifier = screen === 'reports' && focusId === 'availability' && staffAllowed === true ? STAFF_NAV :
    screen === 'media' ? GRAPHICS_ROUTES.find(route => route === 'media/' + focusId) ?? screen : screen;

  const handleNavigate = (key: string) => {
    if (onSelectNav) {
      onSelectNav(key);
    } else if (onNavigate) {
      onNavigate(key.toUpperCase() as AppView);
    }
    if (onCloseMobile) {
      onCloseMobile();
    }
  };

  const newsBadge = badgeCounts?.news ?? pendingReviewCount;
  const tasksBadge = badgeCounts?.tasks ?? pendingTasksCount;

  const organizationName = apiService.getSettings()?.organizationName || '';

  // Hide administration screens the signed-in user cannot use (the server enforces this too).
  const canSeeNav = (id: string) => {
    if (id === STAFF_NAV) return staffAllowed === true;
    if (id === GRAPHICS_STUDIO_NAV) return !!studio;
    if (id === GRAPHICS_CONTROL_NAV) return canOpenGraphicsControl(currentUser);
    if (id === AUTO_GRAPHICS_NAV) return canCreateInfographics(currentUser);
    if (!currentUser) return id !== 'studio-apps';
    if (id === 'work-log-settings' && RbacService.canOpenScreen(currentUser, 'settings')) return false;
    return canOpenDestination(currentUser, id);
  };

  // Open requests waiting on my department.
  const myDepartment = currentUser ? departmentIdOf(currentUser) : null;
  const requestsBadge = myDepartment
    ? apiService.getRequests().filter((r) => r.departmentId === myDepartment && (r.status === 'OPEN' || r.status === 'ACCEPTED')).length
    : 0;
  const [whatsNewUnseen, setWhatsNewUnseen] = useState(() => !!currentUser && !hasSeenWhatsNew(currentUser.id));
  useEffect(() => {
    const update = () => setWhatsNewUnseen(!!currentUser && !hasSeenWhatsNew(currentUser.id));
    update();
    window.addEventListener(WHATS_NEW_SEEN_EVENT, update);
    return () => window.removeEventListener(WHATS_NEW_SEEN_EVENT, update);
  }, [currentUser?.id]);
  const liveCount = apiService.getOnAirStates().filter((s) => s.status === 'LIVE').length;
  // Bulletin stories waiting for my approval (as the bulletin's editor or a chief editor).
  const bulletinActor = currentUser
    ? { id: currentUser.id, canApprove: RbacService.hasPermission(currentUser, 'bulletins.approve'), canEdit: RbacService.hasPermission(currentUser, 'bulletins.edit'), role: currentUser.role }
    : null;
  const today = localDateString();
  const myBulletins = bulletinActor ? apiService.getBulletins().filter((b) => b.date >= today && b.status !== 'DONE' && isApprover(b, bulletinActor)).map((b) => b.id) : [];
  const bulletinById = new Map(apiService.getBulletins().map((b) => [b.id, b]));
  const toApprove = myBulletins.length
    ? apiService.getBulletinStories().filter((s) => s.status === 'READY' && !s.killed && myBulletins.includes(s.bulletinId) && isApprover(bulletinById.get(s.bulletinId), bulletinActor!, s)).length
    : 0;
  // Upcoming diary events assigned to me (today onwards).
  const diaryBadge = currentUser ? apiService.getDiary().filter((e) => e.date >= today && e.coverage !== 'SKIP' && e.assigneeIds.includes(currentUser.id)).length : 0;
  // Unread direct and group messages, and unread messages in the open channels I have visited.
  const messagesBadge = currentUser ? [...unreadByChannel(apiService.getMessages(), apiService.getChatReads(), currentUser.id).values()].reduce((sum, n) => sum + n, 0) : 0;
  // Open production-card steps assigned to me, and for managers the cards awaiting my decision (I own them; blocked or late).
  const allCards = currentUser ? apiService.getCards().filter((c) => !c.deletedAt) : [];
  const mySteps = currentUser ? allCards.filter((c) => c.status === 'OPEN').reduce((n, c) => n + c.steps.filter((s) => s.assigneeId === currentUser.id && s.status !== 'DONE' && s.status !== 'SKIPPED').length, 0) : 0;
  const myDecisions = currentUser && isManagerRole(currentUser.role) ? cardsAwaitingMyDecision(allCards, currentUser.id).length : 0;
  const cardsBadge = mySteps + myDecisions;
  const newsBadgeText = newsBadge > 0 ? `${newsBadge} مراجعة` : null;
  // What waits for me reads in the signal colour; broadcast red is kept for breaking news and live air.
  const WAITING = 'bg-blue-600 text-white';
  const ON_AIR = 'bg-red-600 text-white';

  /** Every screen of the rail with its label, icon and the count that waits there. */
  const ITEMS: Record<string, NavItem> = {
    dashboard: { id: 'dashboard', label: 'الرئيسية', icon: LayoutDashboard, badge: null },
    messages: { id: 'messages', label: 'المراسلات', icon: MessagesSquare, badge: messagesBadge > 0 ? `${messagesBadge > 99 ? '99+' : messagesBadge}` : null, badgeColor: WAITING, count: messagesBadge },
    tasks: { id: 'tasks', label: 'المهام', icon: CheckSquare, badge: tasksBadge > 0 ? `${tasksBadge}` : null, badgeColor: WAITING, count: tasksBadge },
    'work-calendar': { id: 'work-calendar', label: 'تقويم العمل', icon: Calendar, badge: null },
    'personal-tasks': { id: 'personal-tasks', label: 'مهامي الشخصية', icon: CheckSquare, badge: null },
    cards: { id: 'cards', label: 'التكليفات', icon: ClipboardList, badge: cardsBadge > 0 ? `${cardsBadge}` : null, badgeColor: WAITING, count: cardsBadge },
    requests: { id: 'requests', label: 'طلبات الأقسام', icon: ArrowLeftRight, badge: requestsBadge > 0 ? `${requestsBadge}` : null, badgeColor: WAITING, count: requestsBadge },
    'news-preparation': { id: 'news-preparation', label: 'الإعداد الذكي', icon: Sparkles, badge: null },
    'programmes-preparation': { id: 'programmes-preparation', label: 'الإعداد الذكي', icon: Sparkles, badge: null },
    news: { id: 'news', label: 'الأخبار', icon: Newspaper, badge: newsBadgeText, badgeColor: WAITING, count: newsBadge },
    'monitor-room': { id: 'monitor-room', label: 'غرفة المراقبة', icon: Tv, badge: null },
    wires: { id: 'wires', label: 'المصادر', icon: Rss, badge: null },
    breaking: { id: 'breaking', label: isMidone ? 'شريط العاجل والجرافيك' : 'إدارة الجرافيك', icon: Flame, badge: breakingCount > 0 ? `${breakingCount}` : null, badgeColor: ON_AIR, count: breakingCount },
    bulletins: { id: 'bulletins', label: 'النشرات', icon: ListVideo, badge: toApprove > 0 ? `${toApprove} اعتماد` : null, badgeColor: WAITING, count: toApprove },
    stories: { id: 'stories', label: 'التغطيات', icon: FolderGit2, badge: null },
    diary: { id: 'diary', label: 'أجندة التغطية', icon: CalendarDays, badge: diaryBadge > 0 ? `${diaryBadge}` : null, badgeColor: WAITING, count: diaryBadge },
    episodes: { id: 'episodes', label: 'الحلقات', icon: Video, badge: null },
    programs: { id: 'programs', label: 'البرامج', icon: Tv, badge: null },
    calendar: { id: 'calendar', label: 'جدول البث', icon: Calendar, badge: null },
    guests: { id: 'guests', label: 'الضيوف', icon: Users, badge: null },
    'on-air': { id: 'on-air', label: 'وضع الهواء', icon: Radio, badge: liveCount > 0 ? 'مباشر' : null, badgeColor: ON_AIR, count: liveCount },
    'studio-screen': { id: 'studio-screen', label: 'شاشة الاستديو', icon: MonitorPlay, badge: null },
    'prompter-control': { id: 'prompter-control', label: 'ملقّن مدار', icon: MonitorUp, badge: null },
    'studio-apps': { id: 'studio-apps', label: 'تطبيقات الاستوديو', icon: LayoutGrid, badge: null },
    wallboard: { id: 'wallboard', label: 'شاشة غرفة الأخبار', icon: MonitorPlay, badge: null },
    media: { id: 'media', label: 'مكتبة الوسائط', icon: ImageIcon, badge: null },
    'media-storage': { id: 'media-storage', label: 'مجلدات التخزين', icon: Archive, badge: null },
    'media-archive': { id: 'media-archive', label: 'الأرشيف', icon: Archive, badge: null },
    'media-projects': { id: 'media-projects', label: 'مشاريع المونتاج', icon: Film, badge: null },
    bookings: { id: 'bookings', label: 'حجز الموارد', icon: CalendarRange, badge: null },
    'my-roster': { id: 'my-roster', label: 'جدول دوامي', icon: CalendarClock, badge: null },
    roster: { id: 'roster', label: 'جدول الدوام', icon: CalendarClock, badge: null },
    hr: { id: 'hr', label: 'الموارد البشرية', icon: Users, badge: null },
    'work-projects': { id:'work-projects',label:'المشاريع',icon:FolderGit2,badge:null },
    'production-center': { id: 'production-center', label: 'مركز الإنتاج', icon: LayoutGrid, badge: null },
    'work-focus': { id: 'work-focus', label: 'المحددات', icon: Target, badge: null },
    'work-log': { id: 'work-log', label: 'سجل العمل', icon: NotebookPen, badge: null },
    'work-log-settings': { id: 'work-log-settings', label: 'الإعدادات', icon: NotebookPen, badge: null },
    'work-log-reports': { id: 'work-log-reports', label: 'متابعة سجل العمل', icon: NotebookPen, badge: null },
    announcements: { id: 'announcements', label: 'التعاميم والإعلانات', icon: Megaphone, badge: null },
    workload: { id: 'workload', label: 'متابعة الفرق والتكليفات', icon: Scale, badge: null },
    [STAFF_NAV]: { id: STAFF_NAV, label: 'متابعة الموظفين', icon: Users, badge: null },
    reports: { id: 'reports', label: 'التقارير', icon: BarChart3, badge: null },
    trash: { id: 'trash', label: 'سلة المحذوفات', icon: Trash2, badge: null },
    audit: { id: 'audit', label: 'سجل التدقيق', icon: ShieldCheck, badge: null },
    tests: { id: 'tests', label: 'تشخيص وحالة النظام', icon: ShieldCheck, badge: null },
    users: { id: 'users', label: 'المستخدمون والصلاحيات', icon: UserCog, badge: null },
    settings: { id: 'settings', label: 'الإعدادات', icon: Settings, badge: null },
    help: { id: 'help', label: 'المساعدة', icon: BookOpen, badge: null },
    guide: { id: 'guide', label: 'دليل الاستخدام', icon: BookOpenText, badge: null },
    'whats-new': { id: 'whats-new', label: 'ما الجديد', icon: Sparkles, badge: whatsNewUnseen ? 'جديد' : null, badgeColor: 'bg-white/10 text-slate-100' },
    'personal-notes': { id: 'personal-notes', label: 'ملاحظاتي', icon: NotebookPen, badge: null },
  };

  // Sections follow the colleague's role; each folds, and the fold is remembered on this device.
  const { order, save: saveOrder, temporary: temporaryOrder } = useSectionOrder(currentUser);
  const foldKey = `madar-nav-folded:${currentUser?.id || 'anon'}`;
  const [folded, setFolded] = useState<Set<NavSectionId>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(foldKey) || 'null');
      if (Array.isArray(saved)) return new Set(saved as NavSectionId[]);
    } catch {
      // Unreadable or blocked storage: start from the defaults.
    }
    return new Set(defaultFolded(order));
  });
  const toggleSection = (id: NavSectionId) =>
    setFolded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(foldKey, JSON.stringify([...next]));
      } catch {
        // Lasts for this visit.
      }
      return next;
    });
  const navigationUserId = currentUser?.id ?? 'guest';
  type NavigationMode = 'simple' | 'professional';
  const [navigationChoices, setNavigationChoices] = useState<Record<string, NavigationMode>>({});
  const navigationModeKey = "madar:" + (isSmallScreen ? 'mobile' : 'desktop') + '-navigation:' + navigationUserId;
  const navigationMode = navigationChoices[navigationModeKey] ?? (() => {
    try { return localStorage.getItem(navigationModeKey) === 'simple' ? 'simple' : 'professional'; }
    catch { return 'professional'; }
  })();
  function changeNavigationMode(mode: NavigationMode) {
    setEditorKey(null);
    setNavigationChoices(current => ({ ...current, [navigationModeKey]: mode }));
    try { localStorage.setItem(navigationModeKey, mode); } catch { /* Applies in this app session. */ }
  }
  const simpleNavigation = navigationMode === 'simple';
  const activeSection = sectionOfScreen(activeIdentifier);
  const programmesHidden = !!currentUser && !RbacService.canUseModule(currentUser, 'programmes');
  const navGroups = order.map((id) => ({
    ...NAV_SECTIONS[id],
    label: id === 'programs' && programmesHidden ? 'جدول البث والضيوف' : NAV_SECTIONS[id].label,
    entries: id === 'graphics' ? [
      { id: GRAPHICS_STUDIO_NAV, label: isMidone ? 'استوديو القوالب (OGraf)' : studio?.label ?? 'استوديو الجرافيك', icon: Shapes, badge: null },
      { id: GRAPHICS_CONTROL_NAV, label: 'كنترول النشرات', icon: MonitorPlay, badge: null },
      { id: AUTO_GRAPHICS_NAV, label: 'الجرافيك الآلي', icon: ChartNoAxesCombined, badge: null },
    ] as NavItem[] : NAV_SECTIONS[id].items.flatMap(item => item === 'reports' ? [ITEMS[STAFF_NAV], ITEMS[item]] : [ITEMS[item]]).filter(Boolean),
  }));

  const shortcutKey = navigationModeKey + ':shortcuts-v1';
  const customizeTrigger = useRef<HTMLButtonElement>(null);
  const [editorKey, setEditorKey] = useState<string | null>(null);
  const [shortcutChoices, setShortcutChoices] = useState<Record<string, string[] | null>>({});
  const [shortcutNoticeKey, setShortcutNoticeKey] = useState<string | null>(null);
  useEffect(() => {
    if ((isSmallScreen && !isMobileOpen) || isCollapsed) setEditorKey(null);
  }, [isSmallScreen, isMobileOpen, isCollapsed]);
  // One authority evaluation per route for this synchronous render. A new render
  // (including an account or permission change) always recomputes the decisions.
  const primary = navGroups.flatMap(group => group.entries.filter(item => canSeeNav(item.id)).map(item => ({...item, group:group.label})));
  const allowed = new Map(primary.map(item => [item.id, item]));
  const visibleGroups = navGroups.filter(group => group.entries.some(item => allowed.has(item.id)));
  const defaultShortcuts = primary.filter(item => isSimpleNavItem(item.id, true)).map(item => item.id);
  const storedShortcuts = Object.hasOwn(shortcutChoices, shortcutKey) ? shortcutChoices[shortcutKey] : (() => {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(shortcutKey) ?? 'null');
      return Array.isArray(raw) ? [...new Set(raw.filter((id): id is string => typeof id === 'string'))] : null;
    } catch { return null; }
  })();
  // Only fixed destinations from the router. Do not accept arbitrary query strings or record ids.
  if (simpleNavigation && (storedShortcuts || editorKey === shortcutKey)) {
    if (canSeeNav('alerts')) {
      allowed.set('alerts', { id: 'alerts', label: 'تنبيهاتي', group: 'عملي', icon: Bell, badge: null });
    }
    for (const name of ['tasks', 'cards']) {
      const parent = allowed.get(name);
      if (!parent) continue;
      for (const [queue,label] of Object.entries(WORK_QUEUE_LABELS)) {
        const id = name + '?queue=' + queue;
        allowed.set(id,{ ...parent,id,label:parent.label+' · '+label,badge:null });
      }
    }
    const reports = allowed.get('reports');
    if (reports && currentUser && RbacService.hasPermission(currentUser,'reports.export')) {
      for (const section of ['work-log','work-focus'] as const) {
        if (section === 'work-log' && !allowed.has('work-log-reports')) continue;
        const id = 'reports/' + section;
        allowed.set(id,{ ...reports,id,label:REPORT_SECTION_LABELS[section],badge:null });
      }
    }
  }
  const available = Array.from(allowed.values());
  const shortcutIds = visibleSavedShortcuts(storedShortcuts, id => allowed.has(id));
  const editingShortcuts = !!currentUser && simpleNavigation && !isCollapsed && editorKey === shortcutKey;
  const closeShortcuts = () => {
    setEditorKey(null);
    requestAnimationFrame(() => customizeTrigger.current?.focus());
  };
  function saveShortcuts(items: string[] | null) {
    setShortcutChoices(current => ({ ...current, [shortcutKey]: items }));
    try {
      if (items === null) localStorage.removeItem(shortcutKey);
      else localStorage.setItem(shortcutKey, JSON.stringify(items));
      setShortcutNoticeKey(null);
    } catch { setShortcutNoticeKey(shortcutKey); }
    closeShortcuts();
  }
  const detail = screen === 'alerts' ? 'alerts' :
    workQueue ? screen+'?queue='+workQueue : screen==='reports' && focusId ? 'reports/'+focusId : '';
  const selectedDetail = detail && shortcutIds?.includes(detail) ? detail : null;
  const isCurrentItem = (item: NavItem) => selectedDetail ? item.id === selectedDetail :
      activeIdentifier === item.id ||
      (item.id === 'news' && ['news_list', 'news_create', 'news_edit', 'news-editor'].includes(activeIdentifier)) ||
      (item.id === 'episodes' && activeIdentifier === 'episode-workspace') ||
      (item.id === 'programs' && ['program-detail', 'program_detail'].includes(activeIdentifier)) ||
      (item.id === 'settings' && ['database', 'alerts', 'work-log-settings'].includes(activeIdentifier));
  const currentUnpinned = shortcutIds && available.find(item => !shortcutIds.includes(item.id) && isCurrentItem(item));
  // Only scroll this rail, never the workspace or its open editor.
  useEffect(() => {
    if (isClassic || editingShortcuts || (isSmallScreen && !isMobileOpen)) return;
    const rail = asideRef.current?.querySelector('nav');
    const selected = rail?.querySelector('[aria-current="page"]');
    if (!rail || !selected) return;
    const item = selected.getBoundingClientRect();
    const box = rail.getBoundingClientRect();
    if (item.top < box.top || item.bottom > box.bottom) {
      const group = selected.closest('[role="group"]')?.getBoundingClientRect();
      const start = group && item.bottom - group.top <= box.height - 8 ? group.top : item.top;
      rail.scrollTop += start - box.top - 4;
    }
  }, [activeIdentifier, navigationMode, isClassic, isCollapsed, editingShortcuts, isSmallScreen, isMobileOpen]);

  const navButton = (item: NavItem) => {
    const Icon = item.icon;
    const isActive = isCurrentItem(item);
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => handleNavigate(item.id)}
        aria-current={isActive ? 'page' : undefined}
        className={`nav-item w-full flex items-center gap-2.5 ${isCollapsed ? 'justify-center px-0' : 'px-2.5'} min-h-11 ${isClassic ? 'rounded-md' : 'rounded-lg'} text-xs lg:pointer-fine:min-h-9 font-semibold relative ${
          isActive
            ? (isClassic ? 'nav-item-active text-white' : 'nav-item-active bg-blue-600 text-white shadow-xs')
            : 'text-slate-300 hover:text-white hover:bg-white/5'
        }`}
        title={isCollapsed ? item.label : undefined}
        aria-label={isCollapsed ? (item.badge ? `${item.label} (${item.badge})` : item.label) : undefined}
      >
        <Icon className={`w-4 h-4 shrink-0 ${isActive ? (isClassic ? 'text-blue-300' : 'text-white') : 'text-slate-400'}`} aria-hidden="true" />
        {!isCollapsed && (
          <>
            {/* The count sits right after its label, so the two read as one. */}
            <span className="min-w-0 text-start leading-snug [overflow-wrap:anywhere]">{item.label}</span>
            {item.badge && (
              <span className={`-ms-1 text-2xs px-1.5 min-w-5 text-center leading-5 rounded-full font-bold shrink-0 tabular-nums ${item.badgeColor || (!isClassic && isActive ? 'bg-black/20 text-white' : 'bg-slate-800 text-slate-300')}`}>{item.badge}</span>
            )}
          </>
        )}
        {isCollapsed && item.badge && <span aria-hidden="true" className={`absolute top-2 end-2 w-2 h-2 rounded-full ${item.badgeColor === ON_AIR ? 'bg-red-500' : 'bg-blue-400'}`} />}
      </button>
    );
  };

  return (
    <>
        {/* Brand Header */}
        <div className={`midone-rail-brand shrink-0 border-b border-white/10 flex items-center gap-1 ${isClassic ? 'min-h-16' : 'min-h-[var(--workspace-toolbar-height)]'} ${isCollapsed ? 'justify-center' : 'justify-between px-4'}`}>
          {!isCollapsed && <div className="flex items-center gap-2.5 overflow-hidden">
              <img src={APP_ICON_URL} alt="" width={32} height={32} className="size-8 rounded-md shrink-0" />
              <div className="truncate">
                <span className="font-sans font-bold text-white text-sm block leading-tight">
                  {APP_NAME}
                </span>
                <span className="text-2xs text-slate-400 block leading-tight">
                  {APP_TAGLINE}
                </span>
              </div>
          </div>}

          <div className="flex items-center gap-1">
            {/* Collapse button on desktop */}
            <button
              type="button"
              onClick={toggleCollapse}
              className="hidden min-h-11 min-w-9 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-white lg:grid"
              title={isCollapsed ? 'توسيع القائمة' : 'طي القائمة'}
              aria-label={isCollapsed ? 'توسيع القائمة' : 'طي القائمة'}
            >
              {isCollapsed ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            </button>

            {/* Close button on mobile */}
            {onCloseMobile && (
              <button
                type="button"
                onClick={onCloseMobile}
                className="min-h-11 min-w-11 inline-grid place-items-center text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors lg:hidden"
                title="إغلاق القائمة"
                aria-label="إغلاق القائمة"
              >
                <X className="w-5 h-5" />
              </button>
            )}
          </div>
        </div>

      {!isCollapsed && <div role="group" aria-label={isSmallScreen ? "وضع واجهة الجوال" : "وضع قائمة سطح المكتب"} data-mode={navigationMode} className="workspace-nav-mode mx-2 mt-2 flex shrink-0 gap-1 rounded-lg bg-slate-800 p-1">
        {(['simple', 'professional'] as const).map(mode => <button key={mode} type="button"
          className={`min-h-11 flex-1 rounded-md px-2 text-xs font-semibold lg:pointer-fine:min-h-9 ${navigationMode === mode ? 'bg-white text-slate-900' : 'text-slate-200'}`}
          aria-pressed={navigationMode === mode} onClick={() => changeNavigationMode(mode)}>
          {mode === 'simple' ? 'مبسّط' : 'احترافي'}
        </button>)}
      </div>}
      {onOpenAssistant && <button type="button" aria-label="مساعد مدار" title="مساعد مدار"
        className={`midone-rail-assistant mx-2 mt-2 flex min-h-11 shrink-0 items-center gap-3 rounded-lg border border-slate-600 text-sm font-semibold text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-white ${isCollapsed ? 'justify-center' : 'px-3'}`}
        onClick={() => { onCloseMobile?.(); onOpenAssistant(); }}>
        <Sparkles className="size-4" aria-hidden />{!isCollapsed && 'مساعد مدار'}
      </button>}
      {!isCollapsed && simpleNavigation && !editingShortcuts && <div className="px-3 pt-2 text-xs leading-5 text-slate-300">
        {currentUser && <button ref={customizeTrigger} type="button" onClick={() => setEditorKey(shortcutKey)}
          className="min-h-11 w-full rounded-md border border-slate-700 px-2 text-start text-xs font-semibold text-white hover:bg-slate-800 lg:pointer-fine:min-h-9">
          تخصيص القائمة المبسّطة
        </button>}
        {shortcutNoticeKey === shortcutKey && <p role="status">تُطبَّق التغييرات الآن، لكن حفظها على هذا الجهاز غير متاح.</p>}
      </div>}
      {/* Navigation List */}
      <nav data-sortable-scroll={editingShortcuts ? 'true' : undefined} className="flex-1 overflow-y-auto overscroll-contain pt-2 pb-4 px-2 space-y-0.5" aria-label="التنقل">
        {editingShortcuts ? <React.Suspense fallback={<span role="status">تحميل الاختصارات…</span>}><SimpleMenuEditor key={shortcutKey} options={available} defaults={defaultShortcuts}
          initial={shortcutIds} save={saveShortcuts} cancel={closeShortcuts} /></React.Suspense> : <>
        {canSeeNav('dashboard') && navButton(ITEMS.dashboard)}
        {currentUser && !isCollapsed && !simpleNavigation && visibleGroups.length > 1 && <details data-dismiss-inline className="px-2 text-xs text-slate-200">
          <summary className="cursor-pointer py-3">ترتيب الأقسام</summary>
          {visibleGroups.map((group, index) => <div key={group.id} className="flex items-center">
            <span className="flex-1">{group.label}</span>
            {[-1, 1].map(direction => <button key={direction} type="button" disabled={!visibleGroups[index + direction]}
              aria-label={(direction < 0 ? 'تقديم ' : 'تأخير ') + group.label} className="size-11 rounded-lg hover:bg-slate-800 disabled:opacity-30"
              onClick={() => {
                const next = [...order];
                const from = next.indexOf(group.id);
                const to = next.indexOf(visibleGroups[index + direction].id);
                [next[from], next[to]] = [next[to], next[from]];
                saveOrder(next);
              }}>{direction < 0 ? '↑' : '↓'}</button>)}
          </div>)}
          <button type="button" className="min-h-11 underline" onClick={() => saveOrder()}>استعادة ترتيب الدور</button>
          {temporaryOrder && <p role="status">تغيّر الترتيب لهذه الجلسة فقط.</p>}
        </details>}
        {simpleNavigation && shortcutIds !== null ? <>
          <div role="group" aria-label="اختصاراتي" className="space-y-0.5">
            {!isCollapsed && <p className="px-2 pt-2 text-xs font-semibold text-slate-300">اختصاراتي</p>}
            {shortcutIds.map(id => navButton(allowed.get(id)!))}
            {!shortcutIds.length && !isCollapsed && <p className="px-2 py-2 text-xs text-slate-300">أضف الصفحات التي تستخدمها من «تخصيص القائمة».</p>}
          </div>
          {currentUnpinned && <div role="group" aria-label="الصفحة الحالية" className="border-t border-slate-800 pt-1">{navButton(currentUnpinned)}</div>}
        </> : navGroups.map((group) => {
          const items = group.entries.filter((item) => simpleNavigation ? isSimpleNavItem(item.id, allowed.has(item.id), item.id === activeIdentifier) : allowed.has(item.id));
          if (!items.length) return null;
          // The section of the open screen never hides it.
          const open = simpleNavigation || isCollapsed || !folded.has(group.id) || activeSection === group.id;
          const waiting = items.reduce((sum, item) => sum + (item.count || 0), 0);
          const listId = `nav-section-${group.id}`;
          const workSubgroups = [
            { label: 'المتابعة والتخطيط', ids: new Set(['work-log', 'work-focus', 'work-calendar', 'my-roster']) },
            { label: 'التنفيذ والتنسيق', ids: new Set(['production-center','work-projects','tasks', 'personal-tasks', 'cards', 'requests', 'messages']) },
            { label: 'الملاحظات والتواصل', ids: new Set(['personal-notes', 'announcements']) },
          ];
          const categorizedIds = new Set(workSubgroups.flatMap((s) => [...s.ids]));
          const uncategorized = group.id === 'work' ? items.filter((i) => !categorizedIds.has(i.id)) : [];
          return (
            <div key={group.id} className="midone-rail-section pt-2" data-nav-section={group.id} role="group" aria-label={group.label}>
              {isCollapsed ? (
                <div className="mx-3 my-1.5 border-t border-slate-800" />
              ) : simpleNavigation ? (
                <p className="px-3 pb-1 text-xs font-semibold text-slate-300">{group.label}</p>
              ) : (
                <button
                  type="button"
                  aria-label={group.label + (open ? '، طي المجموعة' : '، توسيع المجموعة') + (!open && waiting > 0 ? '، ' + waiting : '')}
                  onClick={() => toggleSection(group.id)}
                  aria-expanded={open}
                  aria-controls={listId}
                  className="w-full flex items-center gap-2 px-3 min-h-8 rounded-lg text-2xs font-bold tracking-normal text-slate-400 hover:text-slate-100 hover:bg-white/5"
                >
                  {isMidone && group.id === 'work' ? <ClipboardList className="midone-work-group-icon size-4 shrink-0" aria-hidden="true" /> :
                    <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform ${open ? '' : 'rotate-90'}`} aria-hidden="true" />}
                  <span className="flex-1 text-start">{group.label}</span>
                  {isMidone && group.id === 'work' && <ChevronDown className={`size-3.5 shrink-0 transition-transform ${open ? '' : 'rotate-90'}`} aria-hidden="true" />}
                  {!open && waiting > 0 && (
                    <span className="min-w-5 px-1.5 rounded-full bg-blue-600 text-white text-3xs font-bold tabular-nums leading-5">{waiting > 99 ? '99+' : waiting}</span>
                  )}
                </button>
              )}
              {open && (
                <div id={listId} className="space-y-0.5 mt-0.5">
                  {group.id === 'work' && !isCollapsed && !simpleNavigation && !isClassic ? (
                    <>
                      {workSubgroups.map((sub) => {
                        const subItems = items.filter((item) => sub.ids.has(item.id));
                        if (!subItems.length) return null;
                        return (
                          <div key={sub.label} className="space-y-0.5">
                            <p className="flex items-center gap-2 px-2.5 pt-1.5 pb-0.5 text-2xs font-semibold text-slate-400 after:h-px after:flex-1 after:bg-white/10">{sub.label}</p>
                            {subItems.map(navButton)}
                          </div>
                        );
                      })}
                      {uncategorized.map(navButton)}
                    </>
                  ) : items.map(navButton)}
                </div>
              )}
            </div>
          );
        })}
        </>}
      </nav>

      {/* Footer: organisation, build version and live connection state */}
      {!isCollapsed && (
        <div className={`midone-rail-footer p-3 border-t ${isClassic ? 'border-white/5' : 'border-white/10'} text-2xs tracking-normal text-slate-400`}>
          <div className="flex items-center justify-between text-slate-400 mb-1">
            <span>الإصدار: v{__APP_VERSION__}</span>
            <span className={`flex items-center gap-1 ${isOnline ? 'text-emerald-400' : 'text-red-400'}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${isOnline ? 'bg-emerald-400' : 'bg-red-400'}`} />
              {isOnline ? 'متصل' : 'غير متصل'}
            </span>
          </div>
          <div className="truncate text-slate-300 font-medium">{organizationName}</div>
        </div>
      )}
    </>
  );
};
