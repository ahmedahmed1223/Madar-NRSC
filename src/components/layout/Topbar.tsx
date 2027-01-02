import { taskNoticeSnapshot } from '../../shared/taskNotificationTarget';
import { notificationPanel } from './notificationPanel';
import { canRequestBreaking } from '../../shared/newsWorkflow';
import { TopbarClock } from './TopbarClock';
import { Avatar } from '../common/Avatar';
import { ThemeToggle } from '../common/ThemeToggle';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { notify } from '../../services/notify';
import {
  BellRing,
  ListVideo,
  CircleHelp,
  Download,
  Ellipsis,
  Search,
  Bell,
  Plus,
  ChevronDown,
  FileText,
  Files,
  Tv,
  Video,
  CheckSquare,
  Menu,
  ShieldCheck,
  Lock,
  Keyboard,
  KeyRound,
  LogOut,
  MessageSquare,
  ClipboardList,
  Flame,
  Sparkles,
} from 'lucide-react';
import { findUserRole } from '../../shared/rbac';
import { connectionFeedback } from '../../shared/saveFeedback';
import { User, AppNotification } from '../../types';
import { ApiService } from '../../services/api';
import { intercomCommand, intercomState, routeChanged } from '../../services/uiEvents';
import { TwoFactorModal } from '../auth/TwoFactorModal';
import { PWA_INSTALL_LABEL, PWAInstallButton } from '../common/PWAInstallButton';
import { syncAppBadge, usePWAInstall } from '../../hooks/usePWAInstall';
import { dataStore } from '../../services/dataStore';
import { RbacService } from '../../services/rbacService';
import { canOpenDestination } from '../../services/navigationAccess';
import { groupNotifications, isNotificationSnoozed, notificationInboxPath } from '../../shared/notificationInbox';
import { requiresNotificationAcknowledgment } from '../../shared/notifications';
import { useNotificationSnoozes } from '../../hooks/useNotificationSnoozes';
import { useLiveData } from '../../hooks/useLiveData';
import { useUiStyle } from '../../hooks/useUiStyle';
import { canonicalMessageChannel, messageEntryPath, parseChannel } from '../../shared/chat';
import { parsePath } from '../../services/router';

const EMPTY_NOTIFICATIONS: AppNotification[] = [];
const NotificationInbox = React.lazy(() => import('./NotificationInbox').then(module => ({ default: module.NotificationInbox })));

const contextArticle: Readonly<Record<string, string>> = {
  tasks: 'tasks', cards: 'production-cards', requests: 'requests', 'work-log': 'my-work',
  'work-log-settings': 'admin', 'work-log-reports': 'reports-audit', 'work-calendar': 'planning',
  hr: 'roster', roster: 'roster', 'my-roster': 'roster', news: 'write-story', stories: 'write-story',
  bulletins: 'bulletins', programs: 'program-management', episodes: 'episodes',
  'on-air': 'on-air', 'monitor-room': 'broadcast-calendar', media: 'media',
  'media-storage': 'media', 'media-archive': 'media', 'media-projects': 'media', guests: 'guest-directory',
  calendar: 'broadcast-calendar', bookings: 'planning', messages: 'messaging',
  alerts: 'alerts', announcements: 'alerts', reports: 'reports-audit',
  settings: 'admin', users: 'roles-permissions',
};

interface TopbarProps {
  activeScreen?: string;
  currentUser: User;
  onLogout?: () => void;
  onChangePassword?: () => void;
  onOpenSearch?: () => void;
  onOpenCommandPalette?: () => void;
  onOpenShortcuts?: () => void;
  keyboardHelpLabel?: string;
  onCreateNews?: () => void;
  onCreateProgram?: () => void;
  onCreateEpisode?: () => void;
  onCreateTask?: () => void;
  onCreateCard?: () => void;
  onNavigate?: (view: string) => void;
  unreadNotificationsCount?: number;
  onToggleMobileMenu?: () => void;
  isMobileMenuOpen?: boolean;
  isLiveLockActive?: boolean;
  onToggleLiveLock?: () => void;
  notesSlotRef?: React.Ref<HTMLDivElement>;
  mobileWorkspaceTabsOpen?: boolean;
  onToggleWorkspaceTabs?: () => void;
  onOpenAssistant?: () => void;
  onRestoreTicker?: () => void;
  onTickerSettings?: () => void;
}

export const Topbar: React.FC<TopbarProps> = ({
  currentUser,
  activeScreen,
  onLogout = () => {},
  onChangePassword = () => {},
  onOpenSearch,
  onOpenCommandPalette,
  onOpenShortcuts,
  keyboardHelpLabel = '?',
  onCreateNews,
  onCreateProgram,
  onCreateEpisode,
  onCreateTask,
  onCreateCard,
  onNavigate,
  unreadNotificationsCount,
  onToggleMobileMenu,
  isMobileMenuOpen = false,
  isLiveLockActive = false,
  onToggleLiveLock = () => {},
  notesSlotRef,
  mobileWorkspaceTabsOpen = false,
  onToggleWorkspaceTabs,
  onOpenAssistant,
  onRestoreTicker,
  onTickerSettings,
}) => {
  const { isClassic } = useUiStyle();
  const { isInstalled } = usePWAInstall();
  const [isCreateMenuOpen, setIsCreateMenuOpen] = useState(false);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState({ pending: dataStore.pendingCount(), online: dataStore.isServerOnline() });
  const [isTwoFactorOpen, setIsTwoFactorOpen] = useState(false);
  const userId = currentUser.id;
  const [notificationState, setNotificationState] = useState({ userId, items: EMPTY_NOTIFICATIONS });
  const notifications = notificationState.userId === userId ? notificationState.items : EMPTY_NOTIFICATIONS;
  const { entries, now, update: updateSnooze, storageFailed } = useNotificationSnoozes(userId);
  const snoozesRef = useRef(entries);
  snoozesRef.current = entries;
  const inbox = useMemo(() => groupNotifications(notifications, userId, entries, now), [notifications, userId, entries, now]);
  const topbar = useRef<HTMLElement>(null);
  React.useLayoutEffect(() => {
    const bar = topbar.current;
    const scroller = bar?.closest<HTMLElement>('.app-scroll');
    const main = scroller?.querySelector<HTMLElement>('#app-main');
    const forms = scroller?.querySelector<HTMLElement>('#form-page-root');
    if (!bar || !scroller || !main) return;
    // Include forms rendered in the adjacent portal. Feeding the height back to the
    // bar's own min-height would keep a wrapped toolbar tall after resizing.
    const measure = () => {
      const tabs = scroller.querySelector<HTMLElement>('#workspace-records');
      const sticky = tabs && getComputedStyle(tabs).position === 'sticky';
      if (sticky) tabs.style.top = bar.offsetHeight + 'px';
      const height = bar.offsetHeight + (sticky ? tabs.offsetHeight : 0);
      main.style.setProperty('--workspace-toolbar-height', height + 'px');
      forms?.style.setProperty('--workspace-toolbar-height', height + 'px');
      scroller.style.scrollPaddingBlockStart = 'calc(' + height + 'px + 0.75rem)';
    };
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    const slots = new MutationObserver(() => {
      observer.disconnect();
      observer.observe(bar);
      const tabs = scroller.querySelector<HTMLElement>('#workspace-records');
      if (tabs) observer.observe(tabs);
      measure();
    });
    slots.observe(scroller, { childList: true });
    const tabs = scroller.querySelector<HTMLElement>('#workspace-records');
    if (tabs) observer.observe(tabs);
    measure();
    // A desktop breakpoint can put a partially visible heading action under
    // the sticky workspace tabs. Preserve the reading position deeper down.
    let previousWidth = scroller.clientWidth;
    const viewport = new ResizeObserver(() => {
      if (previousWidth === scroller.clientWidth) return;
      previousWidth = scroller.clientWidth;
      const tabs = scroller.querySelector<HTMLElement>('#workspace-records');
      const edge = tabs && getComputedStyle(tabs).position === 'sticky'
        ? tabs.getBoundingClientRect().bottom : bar.getBoundingClientRect().bottom;
      for (const action of main.querySelectorAll<HTMLElement>('.workspace-heading :is(button, a)')) {
        const rect = action.getBoundingClientRect();
        if (rect.top < edge && rect.bottom > edge) {
          scroller.scrollTop = Math.max(0, scroller.scrollTop - (edge - rect.top) - 8);
          break;
        }
      }
    });
    viewport.observe(scroller);
    return () => {
      viewport.disconnect();
      observer.disconnect();
      slots.disconnect();
      main.style.removeProperty('--workspace-toolbar-height');
      forms?.style.removeProperty('--workspace-toolbar-height');
      scroller.style.removeProperty('scroll-padding-block-start');
    };
  }, []);
  const bellButton = useRef<HTMLButtonElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const accountButton = useRef<HTMLButtonElement>(null);
  const closeAccount = () => {
    setIsUserMenuOpen(false);
    accountButton.current?.focus({ preventScroll: true });
  };
  const installButton = useRef<HTMLButtonElement>(null);
  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const pathFor = (notice: AppNotification) => notificationInboxPath(notice.linkUrl, (screen) => canOpenDestination(currentUserRef.current, screen));
  const handleSearchClick = onOpenCommandPalette || onOpenSearch || (() => {});

  useEffect(() => {
    const mine = ApiService.getMyNotifications();
    setNotificationState({ userId, items: mine });
    setIsNotifOpen(false);
    // Do not repeat notices already loaded for this account when opening the app.
    const announced = new Set(mine.map((n) => n.id));
    return dataStore.subscribe((evt) => {
      if (evt.type === 'sync-status') setSyncStatus({ pending: evt.pending, online: evt.online });
      if (evt.type !== 'data-changed' || !evt.collections.includes('notifications')) return;
      if (currentUserRef.current.id !== userId || ApiService.getCurrentUser().id !== userId) return;
      const mine = ApiService.getMyNotifications();
      setNotificationState({ userId, items: mine });
      // Arrivals from the server while the app is open are announced once, with a way to open them.
      const fresh = evt.remote ? mine.filter((n) => !n.resolvedAt && !n.isRead && !announced.has(n.id)) : [];
      mine.forEach((n) => announced.add(n.id));
      const here = window.location.pathname;
      const receivedAt = Date.now();
      const worth = fresh.filter((n) => pathFor(n) !== here && !isNotificationSnoozed(n, snoozesRef.current, receivedAt));
      const ordinary = worth.filter((n) => !n.urgent);
      if (ordinary.length > 3) notify({ type: 'info', title: `${ordinary.length} إشعارات جديدة`, message: 'افتح الجرس لقراءتها.' });
      worth.filter((n) => n.urgent || ordinary.length <= 3).forEach((n) => {
        const taskOnly = taskNoticeSnapshot(n);
        notify({
          type: n.urgent ? 'warning' : 'info',
          title: taskOnly?.title ?? n.title,
          message: taskOnly?.message ?? n.message,
          duration: n.urgent ? 12000 : 7000,
          action: taskOnly ? {
            label: 'الإشعارات',
            run: () => {
              if (currentUserRef.current.id === userId && ApiService.getCurrentUser().id === userId) navigateRef.current?.('/alerts');
            },
          } : pathFor(n) ? {
            label: 'فتح',
            run: () => {
              const path = pathFor(n);
              if (!path || currentUserRef.current.id !== userId || ApiService.getCurrentUser().id !== userId) return;
              if (!requiresNotificationAcknowledgment(n)) ApiService.markNotificationRead(n.id);
              navigateRef.current?.(path);
            },
          } : undefined,
        });
      });
    });
  }, [userId]);

  const canToggleLock = RbacService.canUseModule(currentUser, 'air') && RbacService.hasPermission(currentUser, 'rundown.lock_override');
  const can = (permission: string) => RbacService.hasPermission(currentUser, permission);
  const canOpen = (screen: string) => RbacService.canOpenScreen(currentUser, screen);

  const createActions = [
    { label: 'إنشاء سجل عمل', icon: CheckSquare, run: onNavigate && canOpen('work-log') && can('tasks.view') ? () => onNavigate('/work-log/new') : undefined },
    { label: 'خبر صحفي جديد', icon: FileText, run: canOpen('news-editor') && can('news.create') ? onCreateNews : undefined },
    { label: 'خبر عاجل', icon: Flame, run: onNavigate && canOpen('news-editor') && canRequestBreaking(can) ? () => onNavigate('/news/new?breaking=1') : undefined },
    { label: 'تكليف', icon: ClipboardList, run: canOpen('cards') && can('cards.manage') && RbacService.acceptsNewAssignments(currentUser) ? onCreateCard : undefined },
    { label: 'برنامج تلفزيوني جديد', icon: Tv, run: canOpen('programs') && can('programs.manage') ? onCreateProgram : undefined },
    { label: 'حلقة برنامج جديدة', icon: Video, run: canOpen('episodes') && can('episodes.create') ? onCreateEpisode : undefined },
    { label: 'مهمة تحريرية جديدة', icon: CheckSquare, run: canOpen('tasks') && can('tasks.create_assign') ? onCreateTask : undefined },
  ].filter(action => action.run);

  // Floating menus close on Esc and whenever the screen changes.
  const [chat, setChat] = useState(intercomState.last || { open: false, unread: 0 });
  useEffect(() => intercomState.on(setChat), []);
  const chatVersion = useLiveData(['messages', 'chatReads', 'conversations']);
  const chatSummary = useMemo(() => {
    const seen = ApiService.getChatReads()?.seen ?? {};
    const groups = new Set(ApiService.getConversations().map(group => group.id));
    const unread = ApiService.getMessages().filter(message => {
      if (message.userId === userId || !message.timestamp || message.removedAt) return false;
      const channel = canonicalMessageChannel(message.channel);
      const parsed = parseChannel(channel);
      return (parsed?.kind !== 'group' || groups.has(parsed.id)) && message.timestamp > (seen[channel] || '');
    });
    const last = unread.reduce<(typeof unread)[number] | undefined>((latest, message) =>
      !latest || (message.timestamp ?? '') >= (latest.timestamp ?? '') ? message : latest, undefined);
    return { count: unread.length, last, groups };
  }, [userId, chatVersion]);
  const chatNotices = notifications.filter(notice => !notice.isRead &&
    (notice.category === 'message' || notice.category === 'channel-message') && !isNotificationSnoozed(notice, entries, now));
  const chatUnread = Math.max(chatSummary.count, chatNotices.length);
  const chatLabel = chatUnread > 0 ? `المحادثة الداخلية (${chatUnread} رسالة جديدة)` : 'المحادثة الداخلية';
  const openChat = (opener: HTMLButtonElement) => {
    setIsNotifOpen(false);
    const newest = chatSummary.last;
    const notice = [...chatNotices].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).find(item => {
      const path = pathFor(item);
      if (!path) return false;
      const route = parsePath(path);
      const channel = route.id?.split('/entry/')[0];
      const parsed = parseChannel(channel);
      return route.view === 'messages' && (parsed?.kind !== 'group' || chatSummary.groups.has(parsed.id));
    });
    const noticePath = notice && pathFor(notice);
    const target = newest && (!noticePath || (newest.timestamp ?? '') >= (notice?.createdAt ?? ''))
      ? messageEntryPath(canonicalMessageChannel(newest.channel), newest.id)
      : noticePath;
    if (target && onNavigate) {
      intercomCommand.emit('close');
      if (noticePath === target && notice && !requiresNotificationAcknowledgment(notice)) ApiService.markNotificationRead(notice.id);
      onNavigate(target);
      return;
    }
    intercomCommand.emit({ action: 'toggle', opener });
  };
  useEffect(() => {
    const closeAll = () => {
      setIsNotifOpen(false);
      setIsUserMenuOpen(false);
      setIsCreateMenuOpen(false);
    };
    const offRoute = routeChanged.on(closeAll);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role=alertdialog]')) {
        const expandedButton = [bellButton, createButton, accountButton].find(ref => ref.current?.getAttribute('aria-expanded') === 'true');
        expandedButton?.current?.focus({ preventScroll: true });
        closeAll();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      offRoute();
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const { unreadCount, unreadUrgent } = inbox;
  useEffect(() => {
    const syncVisibleBadge = () => { if (!document.hidden) syncAppBadge(unreadCount); };
    syncVisibleBadge();
    document.addEventListener('visibilitychange', syncVisibleBadge);
    return () => document.removeEventListener('visibilitychange', syncVisibleBadge);
  }, [userId, unreadCount]);
  const closeInbox = () => {
    setIsNotifOpen(false);
    bellButton.current?.focus();
  };

  const handleMarkAllRead = () => {
    ApiService.markAllNotificationsRead();
    setNotificationState({ userId, items: ApiService.getMyNotifications() });
  };

  // The role's own name as defined in «المستخدمون والصلاحيات» (one name everywhere), else the job title.
  const roleName = findUserRole(currentUser, RbacService.getRoleDefinitions())?.nameAr?.split(' (')[0] || currentUser.jobTitle;

  return (
    <header ref={topbar} className="app-topbar workspace-topbar no-print bg-white border-b border-slate-200 sticky top-0 z-30">
      {/* Right side (RTL Start): Station Live Clock & Search */}
      <div className="workspace-toolbar-group">
        {/* Mobile menu trigger */}
        {onToggleMobileMenu && (
          <button
            type="button"
            onClick={onToggleMobileMenu}
            className="workspace-icon-button relative lg:hidden"
            title="فتح القائمة الرئيسية"
            aria-label="فتح القائمة الرئيسية"
            aria-controls="workspace-navigation"
            aria-expanded={isMobileMenuOpen}
          >
            <Menu className="w-5 h-5" />
            {isLiveLockActive && (
              <span className="sm:hidden absolute top-0 end-0 rounded-full bg-red-50 p-0.5 text-red-700" role="status" aria-label="قفل البث المباشر مفعّل" title="قفل البث المباشر مفعّل">
                <Lock className="size-3.5" aria-hidden />
              </span>
            )}
          </button>
        )}

        {onRestoreTicker && <button type="button" className="workspace-icon-button hidden sm:inline-grid" title="إظهار شريط المتابعة" aria-label="إظهار شريط المتابعة" onClick={onRestoreTicker}>
          <ListVideo className="size-5" aria-hidden="true" />
        </button>}
        {/* Station clock + shared on-air lock (enforced by the server for every user) */}
        <div className="workspace-clock-status sm:inline-flex sm:items-center sm:gap-1 sm:rounded-xl sm:border sm:border-slate-200 sm:px-1 dark:sm:border-slate-700">
        <TopbarClock timezone={ApiService.getSettings()?.defaultTimezone} locked={isLiveLockActive} canToggle={canToggleLock} onToggle={onToggleLiveLock} />

        {/* Real synchronisation status with the server */}
        <div
          className={`hidden 2xl:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-2xs font-bold whitespace-nowrap max-w-[16rem] truncate ${
            !syncStatus.online
              ? 'bg-red-50 text-red-700 border-red-200'
              : syncStatus.pending > 0
              ? 'bg-amber-50 text-amber-700 border-amber-200'
              : 'bg-emerald-50 text-emerald-700 border-emerald-200'
          }`}
          title="حالة المزامنة مع الخادم"
          role="status"
        >
          <span className={`w-2 h-2 rounded-full ${!syncStatus.online ? 'bg-red-500' : syncStatus.pending > 0 ? 'bg-amber-500' : 'bg-emerald-500'}`} />
          {connectionFeedback(typeof navigator === 'undefined' || navigator.onLine, syncStatus.online, syncStatus.pending)}
        </div>

        {/* Compact sync indicator for narrower screens (always paired with text label per DESIGN.md) */}
        <span
          role="status"
          title={connectionFeedback(typeof navigator === 'undefined' || navigator.onLine, syncStatus.online, syncStatus.pending)}
          aria-label={!syncStatus.online ? 'غير متصل بالخادم' : syncStatus.pending > 0 ? 'جارٍ المزامنة' : 'متصل بالخادم'}
          className={`max-sm:sr-only sm:inline-flex 2xl:hidden items-center gap-1 px-2 py-1 rounded-lg text-2xs font-bold whitespace-nowrap shrink-0 ${
            !syncStatus.online
              ? 'bg-red-50 text-red-700 border-red-200'
              : syncStatus.pending > 0
              ? 'bg-amber-50 text-amber-700 border-amber-200'
              : 'bg-emerald-50 text-emerald-700 border-emerald-200'
          }`}
        >
          <span
            aria-hidden="true"
            className={`w-2 h-2 rounded-full shrink-0 ${!syncStatus.online ? 'bg-red-500 animate-pulse' : syncStatus.pending > 0 ? 'bg-amber-500' : 'bg-emerald-500'}`}
          />
          <span>{!syncStatus.online ? 'غير متصل' : syncStatus.pending > 0 ? 'مزامنة' : 'متصل'}</span>
        </span>

        </div>

        {/* Mobile Search Button */}
        <button
          type="button"
          onClick={handleSearchClick}
          aria-label="البحث السريع (Ctrl + K)"
          className="workspace-icon-button xl:hidden"
          title="البحث السريع"
        >
          <Search className="w-4 h-4" />
        </button>

        {onToggleWorkspaceTabs && (
          <button id="workspace-tabs-open" type="button" onClick={onToggleWorkspaceTabs}
            className="workspace-icon-button hidden min-[420px]:max-sm:inline-grid sm:[@media(max-height:499px)]:inline-grid"
            aria-label="تبويبات مساحة العمل" title="تبويبات مساحة العمل"
            aria-controls="workspace-records" aria-expanded={mobileWorkspaceTabsOpen}>
            <Files size={17} aria-hidden="true" />
          </button>
        )}

        {/* Global Search Button (Desktop) */}
        <button
          type="button"
          onClick={handleSearchClick}
          aria-label="البحث السريع (Ctrl + K)"
          title="البحث السريع (Ctrl + K)"
          className={`midone-toolbar-search hidden xl:flex min-h-9 shrink-0 items-center gap-2.5 px-3 bg-slate-100/90 hover:bg-slate-100 text-slate-700 ${isClassic ? 'rounded-lg border-slate-200/80' : 'rounded-xl border-slate-200/90'} text-xs transition-colors border`}
        >
          <Search className="w-3.5 h-3.5 text-slate-500" />
          <span className="2xl:hidden">بحث…</span>
          <span className="hidden 2xl:inline">بحث شامل</span>
          <kbd className={`hidden 2xl:inline whitespace-nowrap bg-white px-1.5 py-0.5 rounded-md border ${isClassic ? 'border-slate-300' : 'border-slate-200'} text-2xs font-mono text-slate-500`} dir="ltr">
            Ctrl + K
          </kbd>
        </button>
      </div>

      {/* Left side (RTL End): Quick Actions, Notifications, Role Switcher */}
      <div className="workspace-toolbar-group">
        <div id="workspace-ai-entry" className="empty:hidden" />
        {!isClassic && onOpenAssistant && (
          <button
            type="button"
            onClick={onOpenAssistant}
            aria-label="غرفة AI — مساعد مدار"
            title="غرفة AI — مساعد مدار"
            className="workspace-ai-fallback hidden md:inline-flex items-center gap-1.5 min-h-9 px-3 rounded-xl border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:bg-blue-50/70 hover:text-blue-900 text-xs font-bold shadow-2xs transition-colors whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5 text-blue-600 shrink-0" aria-hidden="true" />
            <span>غرفة AI</span>
          </button>
        )}

        {/* PWA Workstation Install Prompt */}
        <PWAInstallButton buttonRef={installButton} />

        {/* Quick Create Dropdown */}
        {createActions.length > 0 && <div className="sm:relative" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setIsCreateMenuOpen(false);
        }}>
          <button
            ref={createButton}
            type="button"
            onClick={() => {
              setIsUserMenuOpen(false);
              setIsNotifOpen(false);
              setIsCreateMenuOpen(open => !open);
            }}
            aria-label="إنشاء جديد"
            aria-expanded={isCreateMenuOpen}
            aria-controls={isCreateMenuOpen ? 'workspace-create-actions' : undefined}
            className={`midone-toolbar-create flex items-center justify-center gap-1.5 min-w-[44px] min-h-[44px] sm:px-3 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors whitespace-nowrap ${isClassic ? 'rounded-lg' : 'sm:min-h-9 rounded-xl shadow-2xs'}`}
          >
            <Plus className="w-4 h-4" />
            <span className="hidden 2xl:inline">إنشاء جديد</span>
            <span className="hidden xl:inline 2xl:hidden">جديد</span>
            <ChevronDown className="w-3 h-3 opacity-80 hidden xl:block" />
          </button>

          {isCreateMenuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setIsCreateMenuOpen(false)} />
              <div id="workspace-create-actions" className="workspace-popover sm:w-60" role="group" aria-label="خيارات الإنشاء">
                {createActions.map(({ label, icon: Icon, run }) => (
                  <button key={label} type="button" className="workspace-popover-item" onClick={() => {
                    setIsCreateMenuOpen(false);
                    createButton.current?.focus();
                    run?.();
                  }}>
                    <Icon className="size-4 shrink-0 text-blue-700" aria-hidden="true" />
                    {label}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>}

        {canOpen('messages') && <button
          type="button"
          onClick={event => openChat(event.currentTarget)}
          aria-label={chatLabel}
          aria-expanded={chat.open}
          title={chatUnread ? 'فتح أحدث رسالة غير مقروءة' : 'المحادثة الداخلية بين الأقسام'}
          className={`min-h-[44px] min-w-[44px] hidden min-[360px]:inline-flex items-center justify-center gap-1.5 sm:px-2 rounded-lg transition-colors relative ${chat.open ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:text-slate-800 hover:bg-slate-100'}`}
        >
          <MessageSquare className="w-5 h-5" />
          <span className="hidden lg:inline text-xs font-semibold whitespace-nowrap">محادثة الأقسام</span>
          {chatUnread > 0 && (
            <span aria-hidden="true" className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 bg-blue-600 text-white rounded-full text-3xs leading-4 text-center font-bold tabular-nums">
              {chatUnread > 9 ? '9+' : chatUnread}
            </span>
          )}
        </button>}

        {/* Notifications Button */}
        <div>
          <button
            ref={bellButton}
            type="button"
            onClick={() => {
              if (!isNotifOpen) intercomCommand.emit('close');
              setIsCreateMenuOpen(false);
              setIsUserMenuOpen(false);
              setIsNotifOpen(open => !open);
            }}
            aria-label={unreadCount > 0 ? `الإشعارات (${unreadCount} غير مقروء)` : 'الإشعارات'}
            aria-expanded={isNotifOpen}
            aria-controls={isNotifOpen ? 'notification-inbox' : undefined}
            className="workspace-icon-button relative"
            title="الإشعارات التحريرية"
          >
            <Bell className="w-5 h-5" />
            {unreadCount > 0 && (
              <span aria-hidden="true" data-testid="notification-unread-count" dir="ltr" className={`absolute -end-0.5 top-0.5 min-w-4 rounded-full px-1 text-center text-2xs font-bold leading-4 tabular-nums text-white ring-2 ring-white ${unreadUrgent ? 'bg-red-700' : 'bg-blue-700'}`}>
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
          </button>

          {isNotifOpen && <React.Suspense fallback={
            <div id="notification-inbox" role="status" className={notificationPanel}>
              <span className="p-4 text-sm text-slate-700">جارٍ فتح الإشعارات…</span>
            </div>
          }><NotificationInbox
            inbox={inbox}
            userId={userId}
            storageFailed={storageFailed}
            onClose={closeInbox}
            onMarkAllRead={handleMarkAllRead}
            onMarkRead={(id) => {
              ApiService.markNotificationRead(id);
              setNotificationState({ userId, items: ApiService.getMyNotifications() });
            }}
            onSnooze={updateSnooze}
            pathFor={pathFor}
            onNavigate={(path) => {
              closeInbox();
              onNavigate?.(path);
            }}
          /></React.Suspense>}
        </div>

        <div ref={notesSlotRef} className="empty:hidden" />
        <ThemeToggle className="workspace-theme hidden sm:block" />

        {/* Keyboard Shortcuts Trigger Button */}
        {onOpenShortcuts && (
          <button
            type="button"
            onClick={onOpenShortcuts}
            className="hidden 2xl:flex p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-xl transition-colors border border-transparent hover:border-slate-200"
            title={`اختصارات لوحة المفاتيح (${keyboardHelpLabel})`}
            aria-label="اختصارات لوحة المفاتيح"
          >
            <Keyboard className="w-5 h-5" />
          </button>
        )}

        {/* Signed-in user menu */}
        <div className="sm:relative" onBlur={event => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setIsUserMenuOpen(false);
        }}>
          <button
            type="button"
            ref={accountButton}
            id="workspace-account-button"
            onClick={() => {
              setIsNotifOpen(false);
              setIsCreateMenuOpen(false);
              setIsUserMenuOpen(open => !open);
            }}
            className="relative min-h-[44px] min-w-[44px] max-sm:w-[44px] flex items-center justify-center gap-1.5 sm:px-2.5 bg-slate-50 hover:bg-slate-100 border border-slate-200/80 rounded-xl transition-colors"
            title="حسابي والمزيد من أدوات مساحة العمل"
            aria-label={`الحساب ${currentUser.fullName}`}
            aria-describedby="workspace-overflow-hint"
            aria-expanded={isUserMenuOpen}
            aria-controls={isUserMenuOpen ? 'workspace-account-actions' : undefined}
          >
            <span aria-hidden="true" className="inline-flex"><Avatar src={currentUser.avatarUrl} name={currentUser.fullName} className="size-7 rounded-full ring-1 ring-slate-200" /></span>
            <span className="absolute bottom-0 end-0 rounded-md bg-slate-800 px-0.5 text-white sm:hidden" aria-hidden="true"><Ellipsis className="size-4" /></span>
            {canOpen('messages') && chatUnread > 0 && <span className="absolute -top-0.5 -start-0.5 min-w-4 rounded-full bg-blue-700 px-1 text-2xs font-bold text-white min-[360px]:hidden" aria-hidden="true">{chatUnread > 9 ? '9+' : chatUnread}</span>}
            <span className="sr-only sm:hidden" id="workspace-overflow-hint">المزيد من أدوات مساحة العمل والمظهر</span>
            <div className="hidden sm:block text-start max-w-[9rem] min-w-0">
              <span className="text-2xs font-bold text-slate-800 2xl:hidden">الحساب</span>
              <span className="hidden 2xl:block text-xs font-bold text-slate-800 leading-tight truncate">
                {currentUser.fullName}
              </span>
              <span aria-hidden="true" className="hidden 2xl:block text-2xs text-blue-600 font-semibold leading-tight truncate">
                {roleName}
              </span>
            </div>
            <ChevronDown className="w-3.5 h-3.5 text-slate-500 hidden sm:block" />
          </button>

          {isUserMenuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setIsUserMenuOpen(false)} />
              <div id="workspace-account-actions" className="workspace-popover sm:w-72" role="group" aria-label="خيارات الحساب">
                <div className="px-3 py-2 border-b border-slate-100">
                  <span className="text-xs font-bold text-slate-800 block">{currentUser.fullName}</span>
                  <span className="text-2xs text-slate-600 block wrap-anywhere" dir="ltr">
                    {currentUser.email}
                  </span>
                  <span className="text-2xs text-blue-600 font-semibold block mt-0.5">
                    {[roleName, currentUser.department].filter(Boolean).join(' · ')}
                  </span>
                </div>
                <div className="py-1 space-y-0.5">
                  {canOpen('messages') && <button type="button" className="workspace-popover-item min-[360px]:hidden" aria-label={chatLabel} onClick={() => {
                    closeAccount();
                    if (accountButton.current) openChat(accountButton.current);
                  }}>
                    <MessageSquare className="size-4 text-slate-500" aria-hidden />
                    {chatLabel}
                  </button>}
                  {onRestoreTicker && <button type="button" className="workspace-popover-item sm:hidden" onClick={() => {
                    closeAccount();
                    onRestoreTicker();
                  }}>
                    <ListVideo className="size-4 text-slate-500" aria-hidden />
                    إظهار شريط المتابعة
                  </button>}
                  {onToggleWorkspaceTabs && <button type="button" className="workspace-popover-item min-[420px]:hidden"
                    aria-expanded={mobileWorkspaceTabsOpen} aria-controls="workspace-records" onClick={() => {
                      setIsUserMenuOpen(false);
                      onToggleWorkspaceTabs();
                    }}>
                    <Files className="size-4 text-slate-500" aria-hidden="true" />
                    <span>تبويبات مساحة العمل</span>
                  </button>}
                  <div className="sm:hidden" onClick={event => {
                    if ((event.target as Element).closest('[role="menuitemradio"]')) closeAccount();
                  }}>
                    <ThemeToggle className="workspace-overflow-theme" />
                  </div>
                  {!isInstalled && <button type="button"
                    className={'workspace-popover-item ' + (isClassic ? 'md:hidden' : 'xl:hidden')}
                    onClick={() => {
                      closeAccount();
                      installButton.current?.click();
                    }}>
                    <Download className="size-4 shrink-0 text-slate-500" aria-hidden="true" />
                    <span>{PWA_INSTALL_LABEL}</span>
                  </button>}
                  {activeScreen && contextArticle[activeScreen] && RbacService.canOpenScreen(currentUser, 'help') && (
                    <button type="button" className="workspace-popover-item" onClick={() => {
                      setIsUserMenuOpen(false);
                      onNavigate?.('/help/' + contextArticle[activeScreen]);
                    }}>
                      <CircleHelp className="size-4 text-slate-500" aria-hidden="true" />
                      <span>مساعدة هذه الشاشة</span>
                    </button>
                  )}
                  {onTickerSettings && <button type="button" className="workspace-popover-item" onClick={() => {
                    setIsUserMenuOpen(false);
                    accountButton.current?.focus();
                    onTickerSettings();
                  }}>
                    <ListVideo className="size-4 text-slate-500" aria-hidden />
                    <span>إعدادات شريط المتابعة</span>
                  </button>}
                  <button
                    type="button"
                    onClick={() => {
                      setIsUserMenuOpen(false);
                      onNavigate?.('/alerts');
                    }}
                    className="workspace-popover-item"
                  >
                    <BellRing className="w-4 h-4 text-slate-500" />
                    <span>تنبيهاتي (البريد والجوال)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsUserMenuOpen(false);
                      accountButton.current?.focus();
                      onChangePassword();
                    }}
                    className="workspace-popover-item"
                  >
                    <KeyRound className="w-4 h-4 text-slate-500" />
                    <span>تغيير كلمة المرور</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsUserMenuOpen(false);
                      accountButton.current?.focus();
                      setIsTwoFactorOpen(true);
                    }}
                    className="workspace-popover-item"
                  >
                    <ShieldCheck className="w-4 h-4 text-slate-500" />
                    <span>التحقق بخطوتين {currentUser.twoFactorEnabled ? '(مفعّل)' : ''}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsUserMenuOpen(false);
                      onLogout();
                    }}
                    className="workspace-popover-item text-red-700 hover:bg-red-50"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>تسجيل الخروج</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <TwoFactorModal
        isOpen={isTwoFactorOpen}
        onClose={() => setIsTwoFactorOpen(false)}
        isEnabled={!!currentUser.twoFactorEnabled}
        onChanged={() => undefined}
      />

    </header>
  );
};
