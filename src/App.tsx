import { workspaceSessionStorage, workspaceDraftStorage, sharedTerminalEnabled } from './services/sharedTerminal';
import { isAssistantBlocked } from './shared/assistantSurfaces';
import { breakingPeriod, newsTimeLabel } from './services/newsTime';
import { rememberRecent } from './services/recentItems';
import { currentRecentTitle } from './services/recentRecordAccess';
import { recentRefForScreen } from './shared/commandPalette';
import { useLiveData } from './hooks/useLiveData';
import { useChatPresenceHeartbeat } from './hooks/useChatPresence';
import { useCollection } from './hooks/useCollection';
import { appLocale, zoneOptions } from './shared/dateFormat';
import { confirmSaved } from './services/confirmSave';
import { confirmDialog, confirmNamedChanges } from './services/dialogs';
import { onNotify } from './services/notify';
import { ViewErrorBoundary } from './components/common/ViewErrorBoundary';
import { WorkspaceAssistant } from './components/workspace/WorkspaceAssistant';
import { WorkspaceRecordTabs } from './components/layout/WorkspaceRecordTabs';
import { useWorkspaceLayout } from './hooks/useWorkspaceLayout';
import { useWorkspaceRecords } from './hooks/useWorkspaceRecords';
import { useWorkspaceReadingPosition } from './hooks/useWorkspaceReadingPosition';
import { isWorkspaceRecord, workspaceRecordKey, workspaceRecordKinds, workspaceRecordPath, type WorkspaceRecord } from './services/workspaceRecords';
import { newsDraftKey } from './shared/newsDraftKey';
import type { WorkspaceNewsEditor } from './views/NewsEditorView';
import { DraftTargetContext, type DraftTarget } from './components/editor/draftInsertionTarget';
import type { EpisodeScriptEditor } from './components/episodes/EpisodeScriptInsertion';
import { PrintPreviewHost } from './components/common/PrintPreview';
import { CueAlertOverlay } from './components/common/CueAlertOverlay';
import { lazy, useState, useEffect, useLayoutEffect, useRef, useCallback, Suspense } from 'react';
import {
  NewsItem, Story,
  Program,
  Episode,
  Guest,
  EditorialTask,
  MediaAsset,
  AuditLog,
  User,
  Category,
  NewsSource,
  WireItem,
  NewsDraftSeed,
  NewsStatus,
  RundownSegment,
} from './types';
import { RbacService } from './services/rbacService';
import { canOpenDestination } from './services/navigationAccess';
import { EditorialArchivePanel } from './components/archive/EditorialArchivePanel';
import { apiService } from './services/api';
import { authClient } from './services/authClient';
import { NEWS_STATUS_LABELS, isBreakingLive } from './shared/newsWorkflow';
import { dataStore } from './services/dataStore';
import { ENTITY_ID_PATTERN, type CollectionName } from './shared/collections';
import { screenNeedsCollectionRefresh } from './shared/screenCollections';
import { registerServiceWorker } from './services/push';
import { StaffAccessProvider } from './components/layout/StaffAccess';
import { Sidebar, personalBadgeCounts } from './components/layout/Sidebar';
import { cardProductionAssignment } from './shared/productionCards';
import { assignedWorkOnly } from './shared/assignedWork';
import { Topbar } from './components/layout/Topbar';
import { MobileBottomNav } from './components/layout/MobileBottomNav';
import { BreakingNewsTicker } from './components/layout/BreakingNewsTicker';

import { DashboardView, WiresView, MonitorRoomView, NewsListView, NewsEditorView, ProgramsView, EpisodesView, EpisodeWorkspaceView, GuestsView, TasksView, AnnouncementsView, HrWorkspaceView, WorkCalendarView, CalendarView, MediaLibraryView, ReportsView, AuditLogsView, UsersView, SettingsView, TestingView, OnAirView, StudioScreenView, WallboardView, TrashView, HelpView, GuideView, WhatsNewView, PersonalNotesView, PersonalTasksView, RequestsView, RosterView, MyRosterView, BulletinsView, BulletinRundownView, DatabaseManagerView, ProgramDetailView, StoriesView, DiaryView, BookingsView, ProductionCardsView, MessagesView, WorkloadView, NotificationSettingsView } from './components/layout/appViews';
import { CgNewsroomView, PreparationStudioView, PrompterView, StudioAppsView, WorkFocusView, WorkLogView, ProductionCenterView, WorkProjectsView } from './components/layout/appViews';
import { isSettingsSection, type SettingsSection } from './shared/settingsNavigation';

import { ToastContainer, ToastMessage } from './components/common/Toast';
import { NewsroomIntercomDrawer } from './components/common/NewsroomIntercomDrawer';
import { NetworkStatusBanner } from './components/common/NetworkStatusBanner';
import { KeyboardShortcutsModal } from './components/common/KeyboardShortcutsModal';
import { isEditingTarget, matchesShortcutKey } from './shared/keyboard';
import { matchPersonalKeyboard, personalKeyboardLabel } from './shared/personalKeyboard';
import { usePersonalKeyboard } from './hooks/usePersonalKeyboard';
import { graphicsStudioNavigation } from './components/media/graphicsStudioNavigation';
import { isKnownScreen, notificationAddress, parsePath, routeToPath, sameScreenAddress, screenTitle, type EpisodeStage, type EpisodeWorkspaceRoute, type WorkQueue } from './services/router';
import { MAX_NEWS_WORKSPACE_DRAFTS, readNewsWorkspace, writeNewsWorkspace, type NewsDraftRef } from './services/newsWorkspace';
import { newId } from './shared/ids';
import { workspaceLayoutFor } from './shared/workspaceLayout';
import { SkeletonRows } from './components/common/SkeletonRows';
import { browserAddress, browserHistoryIndex, browserHistoryPosition, writeBrowserHistory } from './services/browserHistory';
import { navigateTo, routeChanged, setupCommand, type SetupCommand } from './services/uiEvents';
import { TourHost } from './components/help/TourHost';
import { PinnedNotesDock } from './components/notes/PinnedNotesDock';
import { SectionTrashLink } from './components/layout/SectionTrashLink';
import { SetupWizard } from './components/setup/SetupWizard';
import { configureDateFormat, onDateFormat } from './shared/dateFormat';
import { bindMotionPreference, applyColorPalette, applyOrganizationUiStyle, broadcastAppearanceActive, setBroadcastAppearance } from './services/theme';
import { resolveOrganizationUiStyle } from './shared/uiStyle';
import { useUiStyle } from './hooks/useUiStyle';
import { CloudDownload } from 'lucide-react';
import type { OfflinePersonalTab } from './components/tasks/OfflinePersonalPanel';
import { offlineReadinessLabel, type OfflineWorkspaceReadiness } from './services/offlineWorkspacePreference';
import type { MediaProjectDraftSession } from './views/MediaProjectsView';
import { AssistantEntryContext } from './components/aiWorkspace/AssistantEntry';
const AiWorkspaceHost = lazy(() => import('./components/aiWorkspace/AiWorkspaceHost'));
const ArchiveAttachments = lazy(() => import('./components/archive/MediaArchive').then(module => ({ default: module.ArchiveAttachments })));
const ArchivePage = lazy(() => import('./components/archive/MediaArchive').then(module => ({ default: module.ArchivePage })));
const MediaStorageView = lazy(() => import('./views/MediaStorageView').then(module => ({ default: module.MediaStorageView })));
const CommandPalette = lazy(() => import('./components/layout/CommandPalette').then(module => ({ default: module.CommandPalette })));
const MediaProjectsView = lazy(() => import('./views/MediaProjectsView').then(module => ({ default: module.MediaProjectsView })));
const MediaNavigation = lazy(() => import('./components/media/MediaNavigation').then(module => ({ default: module.MediaNavigation })));
const MediaLibrarySections = lazy(() => import('./components/media/MediaLibrarySections').then(module => ({ default: module.MediaLibrarySections })));

interface AppProps {
  onLogout: () => void;
  onChangePassword: () => void;
  onOpenOfflineWorkLog: (tab?: OfflinePersonalTab) => void;
  offlineReadiness: OfflineWorkspaceReadiness;
}


export default function App({ onLogout, onChangePassword, onOpenOfflineWorkLog, offlineReadiness }: AppProps) {
  const { isClassic, isMidone } = useUiStyle();
  const [activeNav, setActiveNavState] = useState('dashboard');
  const [openingBroadcast, setOpeningBroadcast] = useState(broadcastAppearanceActive);
  const mediaProjectSession = useRef<MediaProjectDraftSession | undefined>(undefined);
  const activeNavRef = useRef(activeNav);
  activeNavRef.current = activeNav;
  const permissionDirty = useRef(false);
  const routeHistoryPosition = useRef(browserHistoryPosition());
  const settingsLeave = useRef<(() => Promise<boolean>) | null>(null);
  const settingsLeaving = useRef(false);
  const settingsLeavePending = useRef(false);
  const guardSettingsLeave = (next: () => void) => {
    const check = settingsLeave.current;
    if (!check || settingsLeaving.current) return false;
    if (settingsLeavePending.current) return true;
    const from = activeNavRef.current;
    const address = routePathRef.current;
    const origin = routeHistoryPosition.current;
    settingsLeavePending.current = true;
    void check().then(accepted => {
      if (check !== settingsLeave.current || activeNavRef.current !== from || routePathRef.current !== address) return;
      if (accepted) {
        settingsLeaving.current = true;
        try { next(); } finally { settingsLeaving.current = false; }
      } else if (!sameScreenAddress(browserAddress(), address)) {
        const target = browserHistoryPosition();
        if (origin && target && origin.source === target.source && origin.index !== target.index) {
          // Return to the still-existing entry, not a replacement for the prior tab.
          window.history.go(origin.index - target.index);
        } else {
          // Legacy or external entry without the SPA's index: keep the visible draft safe.
          writeBrowserHistory('replace', { nrcsRoute: address }, address);
          routeHistoryPosition.current = browserHistoryPosition();
        }
      }
    }).finally(() => { settingsLeavePending.current = false; });
    return true;
  };
  const graphicsLeave = useRef<(() => Promise<boolean>) | null>(null);
  const graphicsLeaving = useRef(false);
  const guardGraphicsLeave = (next: () => void) => {
    const check = graphicsLeave.current;
    if (!check || graphicsLeaving.current) return false;
    void check().then(discard => {
      if (check !== graphicsLeave.current) return;
      if (discard) {
        graphicsLeaving.current = true;
        try { next(); } finally { graphicsLeaving.current = false; }
      } else if (!sameScreenAddress(browserAddress(), routePathRef.current)) {
        writeBrowserHistory('replace', { nrcsRoute: routePathRef.current }, routePathRef.current);
      }
    });
    return true;
  };
  const permissionNavigationPending = useRef(false);
  const confirmPermissionNavigation = (navigate: () => void, enteringAir = false) => {
    if (permissionNavigationPending.current) return;
    permissionNavigationPending.current = true;
    void confirmDialog({
      title: 'تغييرات صلاحيات غير محفوظة',
      message: enteringAir ? 'هل تريد إلغاء مسودة الصلاحيات والانتقال إلى وضع الهواء؟ فتح الشاشة لا يبدأ البث.' : 'هل تريد مغادرة الصفحة وإلغاء مسودة الصلاحيات؟',
      confirmLabel: 'مغادرة وإلغاء المسودة',
      cancelLabel: 'متابعة التحرير',
      danger: true,
    }).then(accepted => {
      if (accepted) { permissionDirty.current = false; navigate(); }
      else writeBrowserHistory('replace', { nrcsRoute: '/users' }, '/users');
    }).finally(() => { permissionNavigationPending.current = false; });
  };
  const airPrompt = useRef(false);
  const airApproved = useRef(false);
  const guardAirSwitch = (target: string, proceed: () => void) => {
    const from = activeNavRef.current;
    const entering = target === 'on-air';
    if (airApproved.current || entering === (from === 'on-air') || !RbacService.canOpenScreen(currentUser, 'on-air')) return false;
    if (airPrompt.current) return true;
    airPrompt.current = true;
    const scope = dataStore.workspaceEntryScope(currentUser.id);
    void confirmDialog({
      title: entering ? 'الانتقال إلى وضع الهواء؟' : 'العودة إلى التطبيق؟',
      message: entering
        ? 'ستفتح شاشة المتابعة. لن يبدأ البث ولن يتغيّر قفل البث المشترك.'
        : 'ستغادر شاشة المتابعة فقط. يستمر أي بث قائم ويبقى قفل البث كما هو.',
      confirmLabel: entering ? 'فتح وضع الهواء' : 'العودة إلى التطبيق',
      cancelLabel: 'البقاء هنا',
      focusCancel: true,
    }).then(accepted => {
      if (activeNavRef.current !== from || dataStore.workspaceEntryScope(currentUser.id) !== scope) return;
      if (accepted) {
        airApproved.current = true;
        try { proceed(); } finally { airApproved.current = false; }
      } else if (!sameScreenAddress(browserAddress(), routePathRef.current)) {
        writeBrowserHistory('replace', { nrcsRoute: routePathRef.current }, routePathRef.current);
      }
    }).finally(() => { airPrompt.current = false; });
    return true;
  };
  const setActiveNav = (target: string) => {
    if (target !== activeNavRef.current && guardSettingsLeave(() => setActiveNav(target))) return;
    if (target !== activeNavRef.current && guardGraphicsLeave(() => setActiveNav(target))) return;
    if (activeNavRef.current === 'on-air' && guardAirSwitch(target, () => setActiveNavState(target))) return;
    if (target === activeNavRef.current || !permissionDirty.current) { setActiveNavState(target); return; }
    confirmPermissionNavigation(() => setActiveNavState(target));
  };
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (permissionDirty.current) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);
  /** Item opened from a notification link (wire, diary entry, booking). */
  const [focusId, setFocusId] = useState<string | null>(null);
  const [queueRoute, setQueueRoute] = useState<{ view: string; queue: WorkQueue }>();
  const workQueue = queueRoute?.view === activeNav ? queueRoute.queue : undefined;
  const clearWorkQueue = () => setQueueRoute(undefined);
  const [createTarget, setCreateTarget] = useState<'programs' | 'episodes' | 'tasks' | 'cards' | null>(null);
  const clearCreateTarget = useCallback(() => setCreateTarget(null), []);
  const openCreate = (target: NonNullable<typeof createTarget>, programId: string | null = null) => {
    if (guardGraphicsLeave(() => openCreate(target, programId))) return;
    if (target === 'episodes') setFilterProgramId(programId);
    if (target === 'programs') setEditProgramId(null);
    setFocusId(null);
    clearWorkQueue();
    setCreateTarget(target);
    setActiveNav(target);
  };
  /** Set when the server answers from different databases (misconfigured multi-instance hosting). */
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<User>(() => apiService.getCurrentUser());
  useChatPresenceHeartbeat(currentUser?.id, RbacService.canOpenScreen(currentUser, 'messages'));
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [mobileWorkspaceTabsOpen, setMobileWorkspaceTabsOpen] = useState(false);
  const [isKeyboardShortcutsOpen, setIsKeyboardShortcutsOpen] = useState(false);
  const [workspaceOpenRequest, requestAssistant] = useState<string>();
  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || document.querySelector('[aria-modal="true"], [role="menu"], [aria-expanded="true"][aria-haspopup]')) return;
      const options = [...document.querySelectorAll<HTMLElement>('details[data-dismiss-inline][open], button[data-dismiss-inline]:enabled')].filter(el => el.getClientRects().length);
      const target = options.find(el => el.closest('form, details')?.contains(document.activeElement)) ?? options.at(-1);
      if (!target) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (target instanceof HTMLDetailsElement) { target.open = false; target.querySelector('summary')?.focus(); }
      else if (target.dataset.dismissInline === 'dirty') {
        void confirmDialog({
          title: 'إلغاء التعديلات؟',
          message: 'لم تُحفظ تغييراتك بعد. سيؤدي إغلاق النموذج إلى فقدها.',
          confirmLabel: 'إغلاق دون حفظ',
          cancelLabel: 'متابعة التحرير',
          danger: true,
        }).then(discard => { if (discard && target.isConnected) target.click(); });
      } else target.click();
    };
    window.addEventListener('keydown', dismiss, true);
    return () => window.removeEventListener('keydown', dismiss, true);
  }, []);
  const [tourOfferSlot, setTourOfferSlot] = useState<HTMLDivElement | null>(null);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [foldedFor, setFoldedFor] = useState<string>();
  const tickerOwner = JSON.stringify([currentUser.id, currentUser.stationId]);
  const [tickerSettings, setTickerSettings] = useState(false);
  // Shared across all workstations and enforced by the server.
  const [isLiveLockActive, setIsLiveLockActive] = useState(() => apiService.getBroadcastState().liveLock);

  // Toasts state
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const addToast = (toast: Omit<ToastMessage, 'id'>) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
  };

  const canToggleLiveLock = RbacService.canUseModule(currentUser, 'air') && RbacService.hasPermission(currentUser, 'rundown.lock_override');
  const liveLockBusy = useRef(false);
  const handleToggleLiveLock = async () => {
    if (liveLockBusy.current || !canToggleLiveLock) return;
    liveLockBusy.current = true;
    try {
      const review = apiService.reviewLiveLock(currentUser.id);
      const next = !review.locked;
      if (!await confirmDialog({
        title: next ? 'تفعيل قفل البث المشترك؟' : 'رفع قفل البث المشترك؟',
        message: next
          ? 'سيُمنع حذف البرامج والحلقات في جميع المحطات حتى رفع القفل. لا يبدأ هذا الإجراء البث.'
          : 'سيتاح حذف البرامج والحلقات حسب الصلاحيات في جميع المحطات. لا يتوقف البث برفع القفل.',
        confirmLabel: next ? 'تفعيل القفل' : 'رفع القفل',
        cancelLabel: 'إلغاء', danger: !next, focusCancel: true,
      })) return;
      await apiService.setLiveLock(review);
      addToast(
        next
          ? {
              type: 'warning',
              title: 'تم تفعيل قفل البث المباشر',
              message: 'لا يمكن لأي مستخدم حذف البرامج أو الحلقات حتى يُرفع القفل.',
            }
          : { type: 'info', title: 'تم رفع قفل البث المباشر', message: 'عاد الحذف متاحاً حسب الصلاحيات.' }
      );
    } catch (err: any) {
      addToast({ type: 'error', title: 'قفل البث المباشر', message: err.message });
    } finally {
      liveLockBusy.current = false;
    }
  };

  /** Runs a data action; a refused action shows its reason instead of crashing the view. */
  const attempt = (title: string, action: () => unknown): boolean => {
    try {
      action();
      return true;
    } catch (err: any) {
      addToast({ type: 'error', title, message: err?.message || 'تعذر تنفيذ العملية' });
      return false;
    }
  };

  // Toasts raised from anywhere in the app (drag-and-drop undo, background actions).
  useEffect(() => onNotify((n) => addToast(n)), []);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Entities state
  const stories = useCollection(['stories', 'categories'], () => apiService.getStories());
  const newsList = useCollection(['news', 'categories', 'sources'], () => apiService.getNews());
  const [reviewQueueIds, setReviewQueueIds] = useState<string[]>([]);
  const [reviewStage, setReviewStage] = useState<'ALL' | 'MINE' | 'QUALITY' | 'DECISION'>('ALL');
  const [newsReturnDesk, setNewsReturnDesk] = useState<'news' | 'breaking' | 'wires' | 'monitor-room'>('news');
  const [newBreaking, setNewBreaking] = useState(false);
  const [workspaceDraftId, setWorkspaceDraftId] = useState<string>();
  const [, refreshWorkspaceDrafts] = useState(0);
  const draftDatabase = dataStore.workspaceDatabase(currentUser.id);
  useLayoutEffect(() => {
    bindMotionPreference(currentUser.id, draftDatabase);
    return () => bindMotionPreference();
  }, [currentUser.id, draftDatabase]);
  const workspaceScope = dataStore.workspaceEntryScope(currentUser.id);
  const workspace = useWorkspaceRecords(currentUser.id, draftDatabase);
  const workspaceLayout = useWorkspaceLayout(currentUser.id, draftDatabase, workspace.records);
  const recordEditor = useRef<WorkspaceNewsEditor>(null);
  const scriptEditor = useRef<EpisodeScriptEditor>(null);
  const [draftTarget, selectDraftTarget] = useState<DraftTarget | null>(null);
  const selectedNewsScope = useRef<string | null>(null);
  const [taskWorkspaceId, setTaskWorkspaceId] = useState<string | null>(null);
  const taskWorkspaceCloser = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (activeNav !== 'tasks') {
      setTaskWorkspaceId(null);
      taskWorkspaceCloser.current = undefined;
    }
  }, [activeNav]);
  const keyboard = usePersonalKeyboard(currentUser.id, draftDatabase);
  const canUseNewsWorkspace = RbacService.canOpenScreen(currentUser, 'news-editor') &&
    RbacService.hasPermission(currentUser, 'news.create');
  const getWorkspaceDrafts = () => {
    if (!canUseNewsWorkspace) return [];
    try { return readNewsWorkspace(workspaceSessionStorage(), draftDatabase, currentUser.id); } catch { return []; }
  };
  const workspaceDrafts = getWorkspaceDrafts();
  const workspaceDraftAllowed = !workspaceDraftId || workspaceDrafts.some(draft => draft.id === workspaceDraftId);
  const saveWorkspaceDrafts = (next: NewsDraftRef[]) => {
    let saved = false;
    try { saved = writeNewsWorkspace(workspaceSessionStorage(), draftDatabase, currentUser.id, next); } catch { /* storage unavailable */ }
    if (saved) refreshWorkspaceDrafts(i => i + 1);
    return saved;
  };
  const forgetWorkspaceDraft = (id: string) => saveWorkspaceDrafts(getWorkspaceDrafts().filter(draft => draft.id !== id));
  const editorOwnerRef = useRef('');
  const savingWorkspaceDrafts = useRef(new Set<string>());
  const [, refreshWorkspaceSaving] = useState(0);
  const [requestSegmentId, setRequestSegmentId] = useState<string | undefined>();
  useEffect(() => {
    if (activeNav !== 'requests') setRequestSegmentId(undefined);
  }, [activeNav]);
  const programs = useCollection(['programs', 'episodes', 'programTypes'], () => apiService.getPrograms());
  const episodes = useCollection(['episodes', 'programs'], () => apiService.getEpisodes());
  const guests = useCollection(['guests', 'episodes'], () => apiService.getGuests());
  const tasks = useCollection(['tasks'], () => apiService.getTasks());
  const mediaAssets = useCollection(['media'], () => apiService.getMediaAssets());
  const categories = useCollection(['categories'], () => apiService.getCategories());
  const sources = useCollection(['sources'], () => apiService.getNewsSources());
  const wires = useCollection(['wires', 'sources'], () => apiService.getWires());
  const [studioEpisodeId, setStudioEpisodeId] = useState<string | null>(null);
  const [bulletinEditId, setBulletinEditId] = useState<string | null>(null);
  const [activeBulletinId, setActiveBulletinId] = useState<string | null>(null);
  const [bulletinStoryId, setBulletinStoryId] = useState<string>();
  const [onAirShowId, setOnAirShowId] = useState<string | null>(null);
  const openBulletin = (id: string | null, storyId?: string) => {
    setActiveBulletinId(id);
    setBulletinStoryId(storyId);
    setActiveNav('bulletins');
  };
  // Prefilled fields for a new story written from an agency wire.
  const [newsSeed, setNewsSeed] = useState<NewsDraftSeed | null>(null);
  const programTypes = useCollection(['programTypes'], () => apiService.getProgramTypes());
  const allUsers = useCollection(['users'], () => apiService.getUsers());

  // Selection state
  const [selectedNewsItem, setSelectedNewsItem] = useState<NewsItem | null>(null);
  const [newNewsStoryId, setNewNewsStoryId] = useState<string | null>(null);
  const [editProgramId, setEditProgramId] = useState<string | null>(null);
  const [selectedEpisodeId, setSelectedEpisodeId] = useState<string | null>(null);
  const [episodeRoute, setEpisodeRoute] = useState<EpisodeWorkspaceRoute>({});
  const [selectedProgramId, setSelectedProgramId] = useState<string | null>(null);
  const [filterProgramId, setFilterProgramId] = useState<string | null>(null);
  // Some child views read smaller collections directly from the store on render.
  const [, renderCollectionReaders] = useState(0);
  useEffect(() => {
    const appStateCollections: ReadonlySet<CollectionName> = new Set([
      'users',
      'broadcastState',
      'programTypes',
      'stories',
      'news',
      'programs',
      'episodes',
      'guests',
      'tasks',
      'media',
      'auditLogs',
      'categories',
      'sources',
      'wires',
    ]);
    const refreshData = (changed?: ReadonlySet<CollectionName>) => {
      const includes = (...names: CollectionName[]) => !changed || names.some(name => changed.has(name));
      if (includes('settings')) {
        const settings = apiService.getSettings();
        configureDateFormat(settings);
        applyColorPalette(settings.colorPalette);
        applyOrganizationUiStyle(resolveOrganizationUiStyle(settings));
      }
      if (includes('users')) {
        setCurrentUser(apiService.getCurrentUser());
      }
      if (includes('broadcastState')) setIsLiveLockActive(apiService.getBroadcastState().liveLock);
      if (changed && [...changed].some((name) => !appStateCollections.has(name)) && screenNeedsCollectionRefresh(activeNavRef.current, changed)) {
        renderCollectionReaders(revision => revision + 1);
      }
    };

    refreshData();
    let frame: number | undefined;
    let changed = new Set<CollectionName>();
    const unsubscribe = dataStore.subscribe((evt) => {
      if (evt.type === 'data-changed') {
        // Editing screens already subscribe directly to their lock collection.
        evt.collections.forEach(collection => { if (collection !== 'editLocks') changed.add(collection); });
        if (changed.size && frame === undefined) frame = requestAnimationFrame(() => {
          const batch = changed;
          changed = new Set();
          frame = undefined;
          refreshData(batch);
        });
      } else if (evt.type === 'sync-error') {
        const titles: Record<string, string> = {
          CONFLICT: 'تعارض في التعديل',
          RETRY: 'تعذر الحفظ على الخادم مؤقتاً',
          FORBIDDEN: 'لم يُحفظ التغيير: صلاحياتك لا تسمح',
          INVALID: 'لم يُحفظ التغيير',
        };
        addToast({
          type: evt.code === 'CONFLICT' || evt.code === 'RETRY' ? 'warning' : 'error',
          title: titles[evt.code] || 'تم رفض العملية من الخادم',
          message: evt.message,
        });
      } else if (evt.type === 'storage-warning') {
        setStorageWarning(evt.message);
      }
    });
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      unsubscribe();
    };
  }, []);

  // Breaking news ticker items
  // This is Madar's internal strip. It does not confirm playout by the CG bridge.
  const breakingNewsItems = newsList
    .filter((n) => isBreakingLive(n))
    .map((n) => ({
      id: n.id,
      newsId: n.id,
      title: n.title,
      time: n.publishDate ? new Date(n.publishDate).toLocaleTimeString(appLocale(), { ...zoneOptions(), hour: '2-digit', minute: '2-digit' }) : 'الآن',
    }));

  // --- NEWS ACTIONS ---
  /** Returns the saved story, or null when the save was refused. `stay` keeps the editor open. */
  /** No connection: the news write is kept on this device (awaitWrite answers at once, `queued`). */
  const queuedOffline = async (newsId: string) => {
    const state = dataStore.syncState();
    if (state.browserOnline && state.online) return false;
    // A short wait: only the immediate «queued» answer counts here; confirmSaved does the real wait.
    return !!(await dataStore.awaitWrite('news', newsId, 1)).queued;
  };

  type NewsSaveResult = { state: 'saved'; item: NewsItem } | { state: 'queued' } | { state: 'failed' };
  const persistNews = async (newsData: Partial<NewsItem> & { expectedUpdatedAt?: string }): Promise<NewsSaveResult> => {
    try {
      const saved = apiService.saveNews(newsData, currentUser);
      // Only the immediate receipt for this exact record counts as queued.
      if (await queuedOffline(saved.id)) return { state: 'queued' };
      if (!await confirmSaved('news', saved.id, `تم حفظ الخبر: «${saved.title?.slice(0, 40)}»`)) return { state: 'failed' };
      return { state: 'saved', item: saved };
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'خطأ في الحفظ',
        message: err.message || 'حدث خطأ أثناء حفظ الخبر',
      });
      return { state: 'failed' };
    }
  };
  const handleSaveNews = async (newsData: Partial<NewsItem> & { expectedUpdatedAt?: string }): Promise<NewsItem | null> => {
    const owner = editorOwnerRef.current;
    const result = await persistNews(newsData);
    if (result.state !== 'saved') return null;
    if (editorOwnerRef.current === owner) {
      selectedNewsScope.current = workspaceScope;
      setSelectedNewsItem(result.item);
    }
    return result.item;
  };
  const handleWorkspaceSave = async (newsData: Partial<NewsItem> & { expectedUpdatedAt?: string }): Promise<NewsSaveResult> => {
    if (!workspaceDraftId || !workspaceDraftAllowed || savingWorkspaceDrafts.current.has(workspaceDraftId)) return { state: 'failed' };
    savingWorkspaceDrafts.current.add(workspaceDraftId);
    refreshWorkspaceSaving(i => i + 1);
    try {
      // A retry after a lost or slow acknowledgement must address the same news record.
      const id = `nws-${workspaceDraftId}`;
      if (dataStore.hasPendingWrite('news', id)) {
        addToast({ type: 'warning', title: 'لم يؤكد الخادم الحفظ بعد', message: 'تعديلاتك باقية في المسودة. انتظر تأكيد المحاولة السابقة ثم أعد الحفظ.' });
        return { state: 'failed' };
      }
      return await persistNews({ ...newsData, id });
    } finally {
      savingWorkspaceDrafts.current.delete(workspaceDraftId);
      refreshWorkspaceSaving(i => i + 1);
    }
  };

  const handleUpdateNewsStatus = async (newsId: string, toStatus: NewsStatus, comment?: string, scheduledDate?: string, decision?: import('./shared/newsApproval').NewsDecisionOptions): Promise<boolean | 'queued'> => {
    try {
      const session = authClient.getSession();
      apiService.updateNewsStatus(newsId, toStatus, currentUser, comment, { ...decision, scheduledDate });
      const outcome = await dataStore.awaitWrite('news', newsId);
      if (!session || session !== authClient.getSession()) return false;
      if (outcome.ok) {
        addToast({ type: 'success', title: 'أكّد الخادم القرار', message: NEWS_STATUS_LABELS[toStatus] || toStatus });
        return true;
      }
      if (outcome.pending || outcome.queued) {
        addToast({ type: 'warning', title: 'القرار بانتظار تأكيد الخادم', message: outcome.queued
          ? 'حُفظ على هذا الجهاز وسيُرسل عند عودة الاتصال.' : 'لا حاجة إلى إعادة إرسال القرار.' });
        return 'queued';
      }
      return false;
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'فشل التحديث',
        message: err.message || 'حدث خطأ أثناء تحديث حالة الخبر',
      });
      return false;
    }
  };

  const handleDeleteNews = async (newsId: string) => {
    try {
      await apiService.deleteNews(newsId, currentUser);
      if (selectedNewsItem?.id === newsId) {
        setSelectedNewsItem(null);
      }
      addToast({
        type: 'warning',
        title: 'حذف الخبر',
        message: 'نُقل الخبر إلى سلة المحذوفات؛ يستعيده من يملك صلاحية الحذف.',
      });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'خطأ في الحذف',
        message: err.message || 'تعذر حذف الخبر',
      });
    }
  };

  /** Applies the action only where the workflow and permissions allow it, and reports what was skipped. */
  const handleBulkAction = async (newsIds: string[], action: 'PUBLISH' | 'APPROVE' | 'ARCHIVE' | 'DELETE') => {
    const target: Record<string, NewsStatus> = { PUBLISH: 'PUBLISHED', APPROVE: 'APPROVED', ARCHIVE: 'ARCHIVED' };
    const comment: Record<string, string> = { PUBLISH: 'نشر جماعي', APPROVE: 'اعتماد جماعي', ARCHIVE: 'أرشفة جماعية' };
    let done = 0;
    const skipped: string[] = [];
    const failures: { id: string; title: string; reason: string }[] = [];
    const session = authClient.getSession();
    for (const id of newsIds) {
      try {
        if (action === 'DELETE') {
          if (!session || authClient.getSession() !== session) throw new Error('انتهت الجلسة قبل نقل الخبر.');
          await apiService.deleteNews(id, currentUser);
        } else {
          if (action === 'APPROVE' && apiService.getNewsById(id)?.status !== 'UNDER_REVIEW') {
            throw new Error('الاعتماد الجماعي للأخبار قيد المراجعة فقط.');
          }
          apiService.updateNewsStatus(id, target[action], currentUser, comment[action]);
          const outcome = await dataStore.awaitWrite('news', id);
          if (!outcome.ok) throw new Error(outcome.message || 'لم يؤكد الخادم تنفيذ الإجراء');
        }
        done++;
      } catch (err: any) {
        const title = newsList.find((n) => n.id === id)?.title || id;
        failures.push({ id, title, reason: err.message || 'تعذر تنفيذ الإجراء' });
        skipped.push(`«${title.slice(0, 30)}»: ${err.message}`);
      }
    }
    if (done > 0) {
      addToast({ type: 'success', title: 'إجراء جماعي', message: `تم تنفيذ الإجراء على ${done} من ${newsIds.length} خبراً` });
    }
    if (skipped.length > 0) {
      addToast({
        type: 'warning',
        title: `تم تخطي ${skipped.length} خبراً`,
        message: skipped.slice(0, 3).join(' — ') + (skipped.length > 3 ? ' …' : ''),
      });
    }
    return { done, failures };
  };

  /** Opens a notification/deep link path ("/tasks", "/episodes/<id>", "/wires/<id>", ...). */
  const openLink = (nav: string, skipAirPrompt = false) => {
    const route = parsePath(nav);
    const { view, id } = route;
    if (!sameScreenAddress(routeToPath({ nav: view, focusId: id }), routePathRef.current) && guardSettingsLeave(() => openLinkRef.current(nav, skipAirPrompt))) return;
    if (!skipAirPrompt && !permissionDirty.current && guardAirSwitch(view, () => openLinkRef.current(nav, true))) return;
    if ((view !== 'media' || id !== focusId) && guardGraphicsLeave(() => openLinkRef.current(nav, skipAirPrompt))) return;
    const sameNews = view === 'news' && id === selectedNewsItem?.id;
    if (!sameNews && recordEditor.current && !recordEditor.current.prepareSwitch()) {
      if (!sameScreenAddress(browserAddress(), routePathRef.current)) {
        writeBrowserHistory('replace', { nrcsRoute: routePathRef.current }, routePathRef.current);
      }
      return;
    }
    workspace.cancelOpen();
    const userSessionsTarget = view === 'users' && id === 'sessions' && RbacService.canViewUserSessions(currentUser);
    // Confirm before changing selected-record context, which can remount a page.
    if (permissionDirty.current && (view !== activeNavRef.current || userSessionsTarget)) {
      confirmPermissionNavigation(() => openLinkRef.current(nav, true), view === 'on-air');
      return;
    }
    if (activeNavRef.current === 'tasks' && view === 'tasks' && taskWorkspaceId && id !== taskWorkspaceId) {
      taskWorkspaceCloser.current?.();
    }
    setQueueRoute(route.workQueue ? { view, queue: route.workQueue } : undefined);
    setFocusId(view === 'users' ? (userSessionsTarget ? 'sessions' : null) : id);
    if (view === 'requests') setRequestSegmentId(route.requestSegmentId);
    if (view === 'episodes' && !id) setFilterProgramId(route.episodeProgramId || null);
    if (view === 'on-air') setOnAirShowId(id);
    if (view === 'studio-screen') setStudioEpisodeId(id);
    if (view === 'episodes' && id) handleSelectEpisode(id, route.episodeSegmentId, route.episodeStage);
    else if (view === 'bulletins') openBulletin(id, route.bulletinStoryId);
    else if (view === 'news' && id === 'new') {
      const draft = route.newsDraftId ? getWorkspaceDrafts().find(item => item.id === route.newsDraftId) : undefined;
      if (route.newsDraftId && !draft) {
        setActiveNav('news');
        addToast({ type: 'warning', title: 'هذه المسودة ليست مفتوحة هنا', message: 'افتح مسوداتك من شاشة الأخبار في تبويب المتصفح الذي أنشأتها فيه.' });
      } else if (draft && savingWorkspaceDrafts.current.has(draft.id)) {
        setActiveNav('news');
        addToast({ type: 'info', title: 'جارٍ حفظ المسودة', message: 'انتظر تأكيد الحفظ ثم افتحها من قائمة الأخبار.' });
      } else openNewStory(draft?.breaking ?? !!route.newsBreaking, draft?.id);
    }
    else if (view === 'news' && id) handleEditNewsClick(id);
    else if (view === 'programs' && id) handleSelectProgram(id);
    else setActiveNav(isKnownScreen(view) ? view : 'dashboard');
    setIsMobileSidebarOpen(false);
  };
  /** The next address change replaces the entry (start-up deep link) instead of adding one. */
  const replaceNextRoute = useRef(false);
  /** Address to push once a closing form page has left its history entry. */
  const pendingRoute = useRef<string | null>(null);
  const openLinkRef = useRef(openLink);
  openLinkRef.current = openLink;
  useEffect(() => {
    // The first render is a provisional dashboard. Let the real route and its
    // permissions replace the bootstrap appearance together in the next render.
    setOpeningBroadcast(false);
    const currentAddress = browserAddress();
    if (browserHistoryIndex() === undefined) writeBrowserHistory('replace', window.history.state, currentAddress);
    routeHistoryPosition.current = browserHistoryPosition();
    const target = notificationAddress(currentAddress);
    if (target) writeBrowserHistory('replace', window.history.state, target);
    // Deep link (address typed, bookmarked, reloaded or from a notification): open that screen.
    const deep = target || currentAddress;
    let canonicalize: number | undefined;
    if (!sameScreenAddress(deep, '/')) {
      replaceNextRoute.current = true;
      openLinkRef.current(deep, true);
      // A link to something gone or not allowed stays on the current screen: fix the address.
      canonicalize = window.setTimeout(() => {
        if (!replaceNextRoute.current) return;
        replaceNextRoute.current = false;
        if (!sameScreenAddress(browserAddress(), routePathRef.current)) writeBrowserHistory('replace', window.history.state, routePathRef.current);
      }, 300);
    }
    registerServiceWorker()?.catch(() => undefined);
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type !== 'open-link' || typeof e.data.url !== 'string') return;
      const path = notificationAddress(e.data.url);
      if (path) openLinkRef.current(path);
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => {
      window.clearTimeout(canonicalize);
      navigator.serviceWorker?.removeEventListener('message', onMessage);
    };
  }, []);

  const handleConvertWire = (wire: WireItem, options?: { breaking: boolean; sources: string[] }) => {
    setWorkspaceDraftId(undefined);
    setNewBreaking(options?.breaking ?? false);
    setNewsReturnDesk(activeNav === 'monitor-room' ? 'monitor-room' : 'wires');
    const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const paragraphs = (wire.summary || '').split('\n').filter(Boolean).map((p) => `<p>${escape(p)}</p>`).join('');
    const known = sources.find((s) => s.id === wire.sourceId);
    setSelectedNewsItem(null);
    setNewNewsStoryId(null);
    setNewsSeed({
      wireId: wire.id,
      title: wire.title,
      summary: (wire.summary || '').slice(0, 400),
      content: `${paragraphs}<p><em>المصدر: ${escape(wire.sourceName)}</em></p>`,
      sourceId: known?.id,
      internalNotes: `محرر من مادة ${wire.sourceName} (${new Date(wire.publishedAt).toLocaleString(appLocale(), zoneOptions())})${wire.link ? `\n${wire.link}` : ''}` + (options?.sources.length ? '\nمصادر المتابعة\n' + options.sources.join('\n') : ''),
    });
    setActiveNav('news-editor');
  };

  const openNewStory = (breaking: boolean, draftId?: string) => {
    setWorkspaceDraftId(draftId);
    setReviewQueueIds([]);
    setNewBreaking(breaking);
    setNewsReturnDesk(activeNav === 'breaking' ? 'breaking' : 'news');
    setNewsSeed(null);
    setNewNewsStoryId(null);
    setSelectedNewsItem(null);
    setActiveNav('news-editor');
  };
  // Only this mounted news list's own most recent creation is a candidate.
  // Restored references and explicit "مسودة جديدة" tabs are always independent.
  const lastListDraft = useRef<{ scope: string; id: string; slot: number } | null>(null);
  const createWorkspaceDraft = (breaking: boolean, fromList = false) => {
    if (!canUseNewsWorkspace || !draftDatabase) { openNewStory(breaking); return; }
    const refs = getWorkspaceDrafts();
    const listScope = fromList && !breaking ? dataStore.workspaceEntryScope(currentUser.id) : null;
    const previous = lastListDraft.current;
    if (listScope && previous?.scope === listScope) {
      const { id, slot } = previous;
      const recordId = `nws-${id}`;
      // The editor flushes dirty fields on unmount. Any value, including a
      // body-only or unreadable snapshot, belongs to a separate draft.
      lastListDraft.current = null;
      if (refs.some(ref => ref.id === id && ref.slot === slot && !ref.breaking) &&
          !savingWorkspaceDrafts.current.has(id) && !dataStore.hasPendingWrite('news', recordId) &&
          !dataStore.confirmedRow('news', recordId)) {
        let untouched = false;
        try { untouched = workspaceDraftStorage().getItem(newsDraftKey(currentUser.id, undefined, id)) === null; }
        catch { /* Unknown state: allocate a new tab instead. */ }
        if (untouched) {
          lastListDraft.current = previous;
          openNewStory(false, id);
          return;
        }
      }
    }
    const slot = Array.from({ length: MAX_NEWS_WORKSPACE_DRAFTS }, (_, i) => i + 1)
      .find(number => !refs.some(ref => ref.slot === number));
    if (slot === undefined) {
      addToast({ type: 'warning', title: 'تبويبات المسودات ممتلئة', message: 'احفظ إحدى المسودات أو ألغِ إنشاءها قبل فتح مسودة أخرى.' });
      return;
    }
    const draft = { id: newId('draft'), breaking, slot };
    if (!saveWorkspaceDrafts([...refs, draft])) {
      addToast({ type: 'warning', title: 'تعذّر فتح تبويب مستقل', message: 'لم يسمح المتصفح بحفظ مرجع المسودة. لم تتغير مسوداتك المفتوحة.' });
      return;
    }
    if (listScope) lastListDraft.current = { scope: listScope, id: draft.id, slot };
    openNewStory(breaking, draft.id);
  };
  const handleCreateNewNewsClick = () => createWorkspaceDraft(false);
  const shortcutState = {
    toggleLiveLock: handleToggleLiveLock,
    createNews: canUseNewsWorkspace ? handleCreateNewNewsClick : undefined,
    bindings: keyboard.bindings,
  };
  const shortcuts = useRef(shortcutState);
  shortcuts.current = shortcutState;

  // Immutable global chords and the two allowlisted personal commands.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.getModifierState('AltGraph') || document.querySelector('[role=dialog], [role=alertdialog]') || document.body.classList.contains('form-page-open') || isEditingTarget(e.target)) return;
      // Command Palette (Ctrl+K or Cmd+K)
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && matchesShortcutKey(e, 'k')) {
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
        return;
      }

      // Live Lock Toggle (Ctrl+Alt+L)
      if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && matchesShortcutKey(e, 'l')) {
        e.preventDefault();
        shortcuts.current.toggleLiveLock();
        return;
      }

      if (document.querySelector('dialog[open], [role=menu]:not([hidden])')) return;
      const action = matchPersonalKeyboard(e, shortcuts.current.bindings);
      if (action === 'help') {
        e.preventDefault();
        setIsKeyboardShortcutsOpen(true);
      } else if (action === 'newDraft' && shortcuts.current.createNews) {
        e.preventDefault();
        shortcuts.current.createNews();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);


  const handleEditNewsClick = (itemOrId: NewsItem | string, reviewing = false) => {
    const targetId = typeof itemOrId === 'string' ? itemOrId : itemOrId.id;
    if (activeNav === 'news-editor' && targetId === selectedNewsItem?.id && selectedNewsScope.current === workspaceScope) return;
    if (recordEditor.current && !recordEditor.current.prepareSwitch()) return;
    // Always recheck the current account's cache, including links opened before the list mounts.
    const found = apiService.getNewsById(targetId);
    if (!found || !RbacService.canOpenScreen(currentUser, 'news-editor')) {
      addToast({ type: 'warning', title: 'الخبر غير متاح', message: 'ربما حُذف الخبر أو لا تملك صلاحية الوصول إليه' });
      return;
    }
    setWorkspaceDraftId(undefined);
    setNewNewsStoryId(null);
    if (activeNav !== 'news-editor') setNewsReturnDesk(activeNav === 'breaking' ? 'breaking' : 'news');
    if (!reviewing) setReviewQueueIds([]);
    setNewsSeed(null);
    selectedNewsScope.current = workspaceScope;
    setSelectedNewsItem(found);
    setActiveNav('news-editor');
  };

  const handleCreateNewsForStory = (storyId: string) => {
    setWorkspaceDraftId(undefined);
    setNewBreaking(false);
    setNewsReturnDesk('news');
    setNewsSeed(null);
    setSelectedNewsItem(null);
    setNewNewsStoryId(storyId);
    setActiveNav('news-editor');
  };

  const handleToggleBreaking = async (item: NewsItem) => {
    try {
      if (dataStore.hasPendingWrite('news', item.id)) {
        addToast({ type: 'warning', title: 'شريط العاجل', message: 'انتظر تأكيد التعديل السابق على الخبر.' });
        return;
      }
      const session = authClient.getSession();
      const on = !isBreakingLive(item);
      const updated = apiService.setBreaking(item.id, on);
      if (!await confirmSaved('news', item.id) || session !== authClient.getSession()) return;
      addToast(
        on
          ? { type: 'success', title: 'أُضيف العاجل إلى شريط مدار', message: `${breakingPeriod(updated, currentUser.stationId)} · ينتهي ${newsTimeLabel(updated.breakingUntil)}` }
          : { type: 'info', title: 'شريط مدار', message: 'أُزيل الخبر من شريط العاجل' }
      );
    } catch (err: any) {
      addToast({ type: 'error', title: 'شريط العاجل', message: err.message });
    }
  };

  // --- PROGRAMS & EPISODES ACTIONS ---
  const handleSaveProgram = async (progData: Partial<Program>): Promise<boolean> => {
    const old = programs.find(program => program.id === progData.id);
    if (old && progData.name?.trim() && progData.name.trim() !== old.name
      && !await confirmNamedChanges(['إعادة تسمية البرنامج «' + old.name + '» إلى «' + progData.name.trim() + '».'])) return false;
    let saved: Program | null = null;
    if (!attempt('حفظ البرنامج', () => (saved = apiService.saveProgram(progData, currentUser)))) return false;
    return confirmSaved('programs', saved!.id, 'حُفظ البرنامج');
  };

  const handleDeleteProgram = (programId: string) => {
    if (isLiveLockActive) {
      addToast({
        title: 'قفل البث المباشر نشط',
        message: 'لا يمكن حذف البرامج أثناء تفعيل وضع البث المباشر (On-Air Lock). قم بتعطيل القفل أولاً.',
        type: 'warning',
      });
      return;
    }
    if (!attempt('حذف البرنامج', () => apiService.deleteProgram(programId, currentUser))) return;
    void confirmSaved('programs', programId, 'نُقل البرنامج إلى سلة المحذوفات');
  };

  const handleSelectProgramEpisodes = (programId: string) => {
    setFilterProgramId(programId);
    setActiveNav('episodes');
  };

  const handleSaveEpisode = async (epData: Partial<Episode>, scopeIsCurrent?: () => boolean): Promise<boolean> => {
    if (scopeIsCurrent && !scopeIsCurrent()) return false;
    const old = episodes.find(episode => episode.id === epData.id);
    if (old) {
      const changes = [];
      if (epData.title?.trim() && epData.title.trim() !== old.title) changes.push('إعادة تسمية الحلقة «' + old.title + '» إلى «' + epData.title.trim() + '».');
      if (epData.programId && epData.programId !== old.programId) {
        const target = programs.find(program => program.id === epData.programId);
        changes.push('نقل الحلقة «' + old.title + '» إلى برنامج «' + (target?.name ?? epData.programId) + '».');
      }
      if (!await confirmNamedChanges(changes)) return false;
    }
    if (scopeIsCurrent && !scopeIsCurrent()) return false;
    let saved: Episode | null = null;
    if (!attempt('حفظ الحلقة', () => (saved = apiService.saveEpisode(epData, currentUser)))) return false;
    return confirmSaved('episodes', saved!.id, 'حُفظت الحلقة');
  };

  const handleDeleteEpisode = (episodeId: string) => {
    if (isLiveLockActive) {
      addToast({
        title: 'قفل البث المباشر نشط',
        message: 'لا يمكن حذف الحلقات والرانداون أثناء وضع البث المباشر (On-Air Lock). قم بتعطيل القفل أولاً.',
        type: 'warning',
      });
      return;
    }
    if (!attempt('حذف الحلقة', () => apiService.deleteEpisode(episodeId, currentUser))) return;
    void confirmSaved('episodes', episodeId, 'نُقلت الحلقة إلى سلة المحذوفات');
    if (selectedEpisodeId === episodeId) {
      setSelectedEpisodeId(null);
      setActiveNav('episodes');
    }
  };

  const handleSelectEpisode = (episodeId: string, episodeSegmentId?: string, episodeStage?: EpisodeStage) => {
    setSelectedEpisodeId(episodeId);
    setEpisodeRoute({ episodeStage, episodeSegmentId });
    setActiveNav('episode-workspace');
  };

  const handleUpdateRundown = (episodeId: string, segments: RundownSegment[]) => {
    if (!attempt('تحديث الرانداون', () => apiService.updateEpisodeRundown(episodeId, segments, currentUser))) return;
  };

  // --- GUESTS ACTIONS ---
  const handleSaveGuest = async (guestData: Partial<Guest>): Promise<boolean> => {
    const old = guests.find(guest => guest.id === guestData.id);
    if (old && guestData.fullName?.trim() && guestData.fullName.trim() !== old.fullName
      && !await confirmNamedChanges(['تعديل اسم الضيف «' + old.fullName + '» إلى «' + guestData.fullName.trim() + '».'])) return false;
    let saved: Guest | null = null;
    if (!attempt('حفظ الضيف', () => (saved = apiService.saveGuest(guestData, currentUser)))) return false;
    return confirmSaved('guests', saved!.id, 'حُفظ الضيف');
  };

  const handleDeleteGuest = (guestId: string) => {
    if (!attempt('حذف الضيف', () => apiService.deleteGuest(guestId, currentUser))) return;
    void confirmSaved('guests', guestId, 'نُقل الضيف إلى سلة المحذوفات');
  };

  // --- TASKS ACTIONS ---
  const handleSaveTask = async (taskData: Partial<EditorialTask>): Promise<boolean> => {
    const existing = taskData.id && apiService.getTasks().some(task => task.id === taskData.id);
    let saved: EditorialTask | null = null;
    if (!attempt('حفظ المهمة', () => (saved = apiService.saveTask(taskData, currentUser)))) return false;
    // Quick status moves confirm quietly; creating or editing a task waits for the server.
    const quickMove = Object.keys(taskData).length <= 2;
    return confirmSaved('tasks', saved!.id, quickMove ? undefined : existing ? 'حُفظت المهمة' : `أُسندت المهمة «${saved!.title}»`);
  };

  const handleDeleteTask = async (taskId: string, quiet = false) => {
    if (!attempt('حذف المهمة', () => apiService.deleteTask(taskId, currentUser))) return false;
    return confirmSaved('tasks', taskId, quiet ? undefined : 'نُقلت المهمة إلى سلة المحذوفات');
  };

  // --- STORIES ACTIONS ---
  const handleSaveStory = async (storyData: Partial<Story>): Promise<boolean> => {
    try {
      const saved = apiService.saveStory(storyData, currentUser);
      return await confirmSaved('stories', saved.id, `حُفظت التغطية «${saved.title}»`);
    } catch (err: any) {
      addToast({ title: 'تعذر حفظ التغطية', message: err?.message || 'حاول مرة أخرى', type: 'error' });
      return false;
    }
  };

  const handleDeleteStory = (id: string) => {
    if (!attempt('تعذر حذف التغطية', () => apiService.deleteStory(id, currentUser))) return;
    if (dataStore.hasPendingWrite('stories', id)) void confirmSaved('stories', id, 'حُذفت التغطية وبقيت أخبارها في قائمة الأخبار.');
  };

  // --- MEDIA ACTIONS ---
  /** True once the server has stored the new library item; the upload page stays open otherwise. */
  const handleUploadMedia = async (mediaData: Partial<MediaAsset>): Promise<boolean> => {
    try {
      const saved = apiService.saveMediaAsset(mediaData, currentUser);
      if (!await confirmSaved('media', saved.id)) return false;
      addToast({
        type: 'success', message: 'حُفظت المادة في مكتبة الوسائط', duration: 9000,
        action: { label: 'فتح المادة', run: () => openLink(routeToPath({ nav: 'media', focusId: saved.id })) },
      });
      return true;
    } catch (err: any) {
      addToast({ type: 'error', title: 'تعذر حفظ المادة', message: err.message || 'حدث خطأ' });
      return false;
    }
  };

  const handleDeleteMedia = async (id: string, quiet = false) => {
    const asset = mediaAssets.find(item => item.id === id);
    if (asset?.privateMessageMedia) {
      if (!attempt('إزالة مرجع المرفق', () => apiService.deleteMediaAsset(id, currentUser))) return false;
      return confirmSaved('media', id, 'أُزيل مرجع المرفق');
    }
    if (!attempt('نقل الوسائط إلى سلة المحذوفات', () => apiService.trashMediaAsset(id))) return false;
    return confirmSaved('media', id, quiet ? undefined : 'نُقلت المادة إلى سلة المحذوفات');
  };

  // --- SETTINGS ACTIONS ---
  /** True once the server has stored the category (a refusal is announced by the sync layer). */
  const handleSaveCategory = async (cat: Partial<Category>): Promise<boolean> => {
    try {
      const isNew = !cat.id;
      const saved = apiService.saveCategory(cat);
      return await confirmSaved('categories', saved.id, isNew ? `أُضيف القسم «${saved.nameAr}»` : `حُفظ القسم «${saved.nameAr}»`);
    } catch (err: any) {
      addToast({
        title: 'خطأ في حفظ القسم',
        message: err.message || 'تعذر حفظ التصنيف',
        type: 'error',
      });
      return false;
    }
  };

  const handleDeleteCategory = (id: string) => {
    if (!attempt('تعذر حذف التصنيف', () => apiService.deleteCategory(id))) return;
    if (dataStore.hasPendingWrite('categories', id)) void confirmSaved('categories', id, 'حُذف التصنيف.');
  };

  const handleSaveSource = async (source: Partial<NewsSource>) => {
    const saved = apiService.saveNewsSource(source);
    const outcome = await dataStore.awaitWrite('sources', saved.id);
    if (!outcome.ok) throw new Error(outcome.message || 'لم يؤكد الخادم حفظ المصدر');
    return true;
  };

  const handleDeleteSource = (id: string) => {
    if (!attempt('حذف المصدر', () => apiService.deleteNewsSource(id))) return;
  };

  // Program selection handler
  const handleSelectProgram = (programId: string) => {
    setSelectedProgramId(programId);
    setActiveNav('program-detail');
  };

  // The editor always receives the latest server copy of the selected story.
  const editorNewsItem = selectedNewsItem && workspaceScope && selectedNewsScope.current === workspaceScope
    ? apiService.getNewsById(selectedNewsItem.id) ?? null : null;
  const editorRecordAllowed = !selectedNewsItem || !!editorNewsItem;

  // Resolve current active episode and active program
  // Never fall back to another record: if the open one was deleted, say so instead of editing a different one.
  const activeEpisode = selectedEpisodeId ? episodes.find((e) => e.id === selectedEpisodeId) : undefined;

  // --- Browser history: the address follows the screen; Back/Forward move between screens. ---
  const routePath = routeToPath({
    nav: activeNav,
    newsId: selectedNewsItem?.id,
    newsBreaking: newBreaking,
    newsDraftId: workspaceDraftAllowed ? workspaceDraftId : undefined,
    episodeId: selectedEpisodeId,
    ...episodeRoute,
    programId: selectedProgramId,
    bulletinId: activeBulletinId,
    bulletinStoryId,
    episodeProgramId: filterProgramId,
    requestSegmentId,
    workQueue,
    airShowId: activeNav === 'studio-screen' ? studioEpisodeId : onAirShowId,
    focusId,
  });
  const editorKey = editorNewsItem?.id || workspaceDraftId ||
    `new-${newBreaking}-${newNewsStoryId || ''}-${newsSeed?.wireId || ''}-${newsSeed?.diaryId || ''}`;
  const editorOwner = JSON.stringify([currentUser.id, draftDatabase, activeNav, editorKey]);
  editorOwnerRef.current = editorOwner;
  const routePathRef = useRef(routePath);
  routePathRef.current = routePath;
  const [notesToolbarSlot, setNotesToolbarSlot] = useState<HTMLDivElement | null>(null);
  const workspaceScroll = useRef<HTMLDivElement>(null);
  useEffect(() => routeChanged.emit(routePath), [routePath]);
  useEffect(() => navigateTo.on((path) => openLinkRef.current(path)), []);
  const [setupOpen, setSetupOpen] = useState<SetupCommand | null>(() => {
    const reviewId = authClient.getSession()?.setupReviewId;
    return reviewId ? { reviewId } : null;
  });
  /** Settings opened on a section from another screen (e.g. «المصادر» → feed settings); cleared on leaving. */
  const [settingsTarget, setSettingsTarget] = useState<{ section: SettingsSection; sourceId?: string } | null>(null);
  useEffect(() => {
    if (activeNav !== 'settings') setSettingsTarget(null);
  }, [activeNav]);
  useEffect(() => setupCommand.on(setSetupOpen), []);
  // Every date and time on screen is formatted during render: redraw when the conventions change.
  const [, setDateFormatTick] = useState(0);
  useEffect(() => onDateFormat(() => setDateFormatTick((t) => t + 1)), []);
  const previousRoute = useRef(routePath);
  useEffect(() => {
    // The first render is still the dashboard. A startup deep link is resolved separately.
    if (previousRoute.current === routePath) return;
    previousRoute.current = routePath;
    if (sameScreenAddress(browserAddress(), routePath)) {
      replaceNextRoute.current = false;
      routeHistoryPosition.current = browserHistoryPosition();
      return;
    }
    if (replaceNextRoute.current) {
      replaceNextRoute.current = false;
      writeBrowserHistory('replace', window.history.state, routePath);
    } else if (window.history.state?.nrcsFormPage) {
      // A form page that just closed is stepping back off its history entry; push after it lands.
      pendingRoute.current = routePath;
      const t = window.setTimeout(() => {
        if (pendingRoute.current === routePath) {
          pendingRoute.current = null;
          writeBrowserHistory('push', { nrcsRoute: routePath }, routePath);
          routeHistoryPosition.current = browserHistoryPosition();
        }
      }, 400);
      return () => window.clearTimeout(t);
    } else writeBrowserHistory('push', { nrcsRoute: routePath }, routePath);
    routeHistoryPosition.current = browserHistoryPosition();
  }, [routePath]);
  useEffect(() => {
    const onPop = () => {
      if (pendingRoute.current) {
        const path = pendingRoute.current;
        pendingRoute.current = null;
        writeBrowserHistory('push', { nrcsRoute: path }, path);
        routeHistoryPosition.current = browserHistoryPosition();
        return;
      }
      // Entries a form page added share the screen's address; the form handles those itself.
      const address = browserAddress();
      if (window.history.state?.nrcsFormPage) return;
      if (sameScreenAddress(address, routePathRef.current)) { routeHistoryPosition.current = browserHistoryPosition(); return; }
      openLinkRef.current(notificationAddress(address) || address);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const routeItemTitle =
    activeNav === 'news-editor'
      ? editorNewsItem?.title || (!selectedNewsItem ? 'خبر جديد' : null)
      : activeNav === 'episode-workspace'
        ? activeEpisode?.title
        : activeNav === 'program-detail'
          ? programs.find((p) => p.id === selectedProgramId)?.name
          : activeNav === 'bulletins' && activeBulletinId
            ? apiService.getBulletins().find((b) => b.id === activeBulletinId)?.title
            : activeNav === 'media' && focusId === 'auto-graphics' ? 'الجرافيك الآلي'
            : activeNav === 'media' && focusId === 'graphics-control' ? 'كنترول النشرات'
            : activeNav === 'media' && focusId === 'graphics-studio'
              ? graphicsStudioNavigation(currentUser)?.label
              : null;
  useEffect(() => {
    document.title = screenTitle(activeNav, routeItemTitle);
  }, [activeNav, routeItemTitle]);
  // A role opens only its own screens, whether reached from the sidebar, a link or the address bar.
  const assignedProduction = activeNav === 'episode-workspace' && activeEpisode
    ? `episode:${activeEpisode.id}`
    : activeNav === 'bulletins' && activeBulletinId && apiService.getBulletins().some((bulletin) => bulletin.id === activeBulletinId)
      ? `bulletin:${activeBulletinId}`
      : null;
  const screenModuleAvailable = RbacService.isScreenModuleAvailable(currentUser, activeNav);
  const screenAllowed = screenModuleAvailable && (canOpenDestination(currentUser, activeNav) ||
    !!assignedProduction && RbacService.canUseModule(currentUser, 'assignments') &&
    !assignedWorkOnly((permission) => RbacService.hasPermission(currentUser, permission)) &&
    apiService.getCards().some((card) => cardProductionAssignment(card, currentUser.id) === assignedProduction));
  const darkBroadcastShell = isMidone && (openingBroadcast ||
    (screenAllowed && ['on-air', 'studio-screen', 'monitor-room', 'breaking'].includes(activeNav)));
  useLayoutEffect(() => {
    setBroadcastAppearance(darkBroadcastShell);
    return () => setBroadcastAppearance(false);
  }, [darkBroadcastShell]);
  const assistantAvailable = !!workspaceScope && !!draftDatabase &&
    dataStore.moduleAvailability(currentUser.id, 'aiWorkspace') === true;
  const draftContext = screenAllowed && workspaceScope && ['tasks', 'personal-tasks', 'work-log', 'roster', 'episode-workspace', 'bulletins'].includes(activeNav) &&
    dataStore.moduleAvailability(currentUser.id, 'aiWorkspace') === true
    ? { screen: activeNav, scope: workspaceScope, user: currentUser, target: draftTarget, select: selectDraftTarget } : null;
  const activeProgram = selectedProgramId ? programs.find((p) => p.id === selectedProgramId) : programs[0];

  // Deep-linked records can arrive after navigation, e.g. via loadReferences().
  useLiveData(['bulletins', 'productionCards', 'stories']);
  const recentRoute = screenAllowed ? recentRefForScreen(activeNav,
    activeNav === 'news-editor' ? editorNewsItem?.id : activeNav === 'episode-workspace' ? activeEpisode?.id :
      activeNav === 'program-detail' ? selectedProgramId : activeNav === 'bulletins' ? activeBulletinId : focusId) : null;
  const recentKind = recentRoute?.kind;
  const recentId = recentRoute?.id;
  const recentAuthorized = recentRoute ? currentRecentTitle(recentRoute, currentUser, draftDatabase) !== null : false;
  useEffect(() => {
    if (!recentAuthorized || !recentKind || !recentId || dataStore.workspaceDatabase(currentUser.id) !== draftDatabase) return;
    rememberRecent({ userId: currentUser.id, databaseId: draftDatabase }, { kind: recentKind, id: recentId });
  }, [recentAuthorized, recentKind, recentId, currentUser.id, draftDatabase]);

  const activeRecord: WorkspaceRecord | undefined =
    activeNav === 'tasks' && taskWorkspaceId ? { kind: 'task', id: taskWorkspaceId }
      : isWorkspaceRecord(recentRoute) ? recentRoute : undefined;
  const activeRecordKey = activeRecord && workspaceRecordKey(activeRecord);
  useWorkspaceReadingPosition(workspaceScroll, workspaceScope, activeNav, activeRecordKey, workspace.records.map(workspaceRecordKey));
  const assistantActiveRecord =
    activeNav === 'news-editor' && editorNewsItem?.id
      ? { kind: 'news' as const, id: editorNewsItem.id, title: editorNewsItem.title || 'خبر قيد التحرير' }
      : activeNav === 'episode-workspace' && activeEpisode?.id
        ? { kind: 'episode' as const, id: activeEpisode.id, title: activeEpisode.title || 'حلقة قيد الإعداد' }
        : activeNav === 'bulletins' && activeBulletinId
          ? { kind: 'bulletin' as const, id: activeBulletinId, title: apiService.getBulletins().find(b => b.id === activeBulletinId)?.title || 'نشرة إخبارية' }
          : activeNav === 'tasks' && activeRecord?.kind === 'task'
            ? { kind: 'task' as const, id: activeRecord.id, title: tasks.find(t => t.id === activeRecord.id)?.title || 'مهمة' }
            : activeNav === 'wires' && focusId && ENTITY_ID_PATTERN.test(focusId)
              ? { kind: 'wire' as const, id: focusId, title: wires.find(w => w.id === focusId)?.title || 'برقية' }
              : activeNav === 'roster' && focusId?.startsWith('handover/') && ENTITY_ID_PATTERN.test(focusId.slice('handover/'.length))
                ? { kind: 'handover' as const, id: focusId.slice('handover/'.length), title: 'تسليم الوردية' }
                : activeRecord && (activeRecord.kind === 'news' || activeRecord.kind === 'story' || activeRecord.kind === 'episode' || activeRecord.kind === 'bulletin' || activeRecord.kind === 'task')
                  ? {
                      kind: activeRecord.kind,
                      id: activeRecord.id,
                      title:
                        activeRecord.kind === 'news' ? (newsList.find(n => n.id === activeRecord.id)?.title || 'خبر')
                          : activeRecord.kind === 'story' ? (stories.find(s => s.id === activeRecord.id)?.title || 'تغطية')
                            : activeRecord.kind === 'episode' ? (episodes.find(e => e.id === activeRecord.id)?.title || 'حلقة')
                              : activeRecord.kind === 'bulletin' ? (apiService.getBulletins().find(b => b.id === activeRecord.id)?.title || 'نشرة')
                                : (tasks.find(t => t.id === activeRecord.id)?.title || 'مهمة'),
                    }
                  : null;
  const canOpenWorkspaceNews = RbacService.canOpenScreen(currentUser, 'news') && RbacService.canOpenScreen(currentUser, 'news-editor');
  const canOpenWorkspaceTasks = RbacService.canOpenScreen(currentUser, 'tasks');
  const workspaceAccess: Record<WorkspaceRecord['kind'], boolean> = {
    news: canOpenWorkspaceNews, task: canOpenWorkspaceTasks,
    story: RbacService.canOpenScreen(currentUser, 'stories'),
    program: RbacService.canOpenScreen(currentUser, 'programs') && RbacService.canOpenScreen(currentUser, 'program-detail'),
    episode: RbacService.canOpenScreen(currentUser, 'episodes') && RbacService.canOpenScreen(currentUser, 'episode-workspace'),
    bulletin: RbacService.canOpenScreen(currentUser, 'bulletins'),
    card: RbacService.canOpenScreen(currentUser, 'cards'),
  };
  const showWorkspaceTabs = Object.values(workspaceAccess).some(Boolean) &&
    !['on-air', 'studio-screen', 'wallboard'].includes(activeNav);
  const workspaceStyle = showWorkspaceTabs && workspaceLayout.layout.width ? { '--custom-workspace-width': workspaceLayout.layout.width + '%' } as React.CSSProperties : undefined;
  const canOpenWorkspaceRecord = ({ kind }: WorkspaceRecord) => workspaceAccess[kind];
  const hasRecordDraft = (ref: WorkspaceRecord) => {
    if (ref.kind !== 'news' || !draftDatabase) return false;
    try { return !!workspaceDraftStorage().getItem(newsDraftKey(currentUser.id, ref.id, undefined, draftDatabase)); } catch { return false; }
  };
  const visibleWorkspaceRecords = workspace.records.flatMap(ref => {
    const title = canOpenWorkspaceRecord(ref) && workspace.names?.get(workspaceRecordKey(ref));
    return title ? [{ ...ref, title, draft: hasRecordDraft(ref) }] : [];
  });
  const rememberWorkspaceTask = (id: string | null, close?: () => void) => {
    setTaskWorkspaceId(id);
    taskWorkspaceCloser.current = close;
    if (id && currentRecentTitle({ kind: 'task', id }, currentUser, draftDatabase) !== null) {
      workspace.remember({ kind: 'task', id });
    }
  };
  useEffect(() => {
    if (screenAllowed && recentAuthorized && isWorkspaceRecord(recentRoute)) workspace.remember(recentRoute);
    // The exact authorized route is the event, rather than the other tabs' refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screenAllowed, recentAuthorized, recentKind, recentId, workspaceScope]);

  const toggleMobileWorkspaceTabs = () => {
    const next = !mobileWorkspaceTabsOpen;
    setMobileWorkspaceTabsOpen(next);
    requestAnimationFrame(() => {
      const trigger = document.getElementById('workspace-tabs-open');
      const target = next ? document.getElementById('workspace-records')
        : trigger?.getClientRects().length ? trigger : document.getElementById('workspace-account-button');
      target?.focus();
    });
  };
  const activateWorkspaceRecord = async (ref: WorkspaceRecord) => {
    if (!canOpenWorkspaceRecord(ref) || activeRecordKey === workspaceRecordKey(ref)) return;
    if (recordEditor.current && !recordEditor.current.prepareSwitch()) return;
    const currentRoute = routePathRef.current;
    const path = workspaceRecordPath(ref);
    const result = await workspace.open(ref, () => routePathRef.current === currentRoute, () => {
      setMobileWorkspaceTabsOpen(false);
      openLinkRef.current(path);
    });
    if (result === 'unavailable') {
      workspace.close(ref);
      addToast({ type: 'warning', title: 'السجل غير متاح الآن', message: 'قد يكون حُذف أو تغيّرت صلاحية الوصول إليه.' });
    } else if (result === 'unverified') {
      addToast({ type: 'warning', title: 'تعذّر التحقق من التبويب', message: 'تحقق من الاتصال وحاول مجددًا.' });
    }
  };
  const closeWorkspaceRecord = async (ref: WorkspaceRecord) => {
    if (activeRecordKey === workspaceRecordKey(ref)) {
      const route = routePathRef.current;
      const finish = () => {
        if (routePathRef.current !== route || !workspace.close(ref)) return;
        if (ref.kind === 'news') {
          setSelectedNewsItem(null);
          setActiveNav(newsReturnDesk);
        } else if (ref.kind === 'task') {
          taskWorkspaceCloser.current?.();
          setTaskWorkspaceId(null);
          setFocusId(null);
        } else {
          openLinkRef.current('/' + workspaceRecordKinds[ref.kind].list);
        }
      };
      if (ref.kind === 'news') recordEditor.current?.requestClose(finish);
      else finish();
    } else {
      if (hasRecordDraft(ref) && !await confirmDialog({
        title: 'تبويب فيه مسودة محلية',
        message: 'ستبقى التعديلات على هذا الجهاز. يمكنك استعادتها من محرر الخبر عند فتحه مجددًا.',
        confirmLabel: 'إغلاق التبويب والاحتفاظ بالمسودة', cancelLabel: 'البقاء', focusCancel: true,
      })) return;
      workspace.close(ref);
    }
  };

  if (activeNav === 'wallboard' && screenAllowed) {
    return <ViewErrorBoundary key={activeNav}><Suspense fallback={<p role="status">جارٍ تحميل شاشة غرفة الأخبار…</p>}><WallboardView /></Suspense></ViewErrorBoundary>;
  }

  let hasLegacyNewsDraft = false;
  if (canUseNewsWorkspace) {
    try { hasLegacyNewsDraft = Boolean(workspaceDraftStorage().getItem(`nrcs_draft_${currentUser.id}_new`)); } catch { /* unavailable */ }
  }

  const inlineTrash = <SectionTrashLink screen={activeNav} user={currentUser} onOpen={openLink} compact />;
  const taskSections = RbacService.canOpenScreen(currentUser, 'tasks') && (
    <nav aria-label="أنواع المهام" className="workspace-actions flex flex-wrap gap-2">
      {[{ id: 'tasks', label: 'مهام العمل' }, { id: 'personal-tasks', label: 'مهامي الشخصية' }].map(({ id, label }) => (
        <button key={id} type="button" aria-current={activeNav === id ? 'page' : undefined} onClick={() => openLink(`/${id}`)}
          className={`min-h-11 rounded-lg border px-3 text-sm font-semibold ${activeNav === id ? 'border-blue-300 bg-blue-50 text-blue-800' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}>
          {label}
        </button>
      ))}
    </nav>
  );
  const settingsSections = (activeNav === 'settings' || activeNav === 'database' || activeNav === 'work-log-settings') &&
    (currentUser.role === 'SUPER_ADMIN' || RbacService.hasPermission(currentUser, 'system.database_manage')) && (() => {
      const visibleSettingsTabs = [
        { id: 'settings', label: 'الإعدادات العامة', show: RbacService.hasPermission(currentUser, 'system.settings') },
        { id: 'database', label: 'النسخ الاحتياطي وقاعدة البيانات', show: RbacService.hasPermission(currentUser, 'system.database_manage') },
      ].filter((t) => t.show);
      const activeSettingsTab = visibleSettingsTabs.some(t => t.id === activeNav) ? activeNav : visibleSettingsTabs[0]?.id;
      return (
        <div
          className={isClassic
            ? 'workspace-actions grid min-w-0 grid-cols-[repeat(auto-fit,minmax(5rem,1fr))] gap-1.5 sm:flex sm:flex-wrap'
            : 'workspace-actions inline-flex w-full sm:w-auto max-w-full min-w-0 flex-wrap gap-1 rounded-2xl border border-slate-200/90 bg-white p-1.5 shadow-2xs'}
          role="tablist"
          aria-label="أقسام الإعدادات"
          onKeyDown={(e) => {
            if (!visibleSettingsTabs.length) return;
            const currentIdx = Math.max(0, visibleSettingsTabs.findIndex(t => t.id === (activeNav === 'work-log-settings' ? 'settings' : activeSettingsTab)));
            let nextIdx: number | null = null;
            if (e.key === 'ArrowLeft') nextIdx = (currentIdx + 1) % visibleSettingsTabs.length;
            else if (e.key === 'ArrowRight') nextIdx = (currentIdx - 1 + visibleSettingsTabs.length) % visibleSettingsTabs.length;
            else if (e.key === 'Home') nextIdx = 0;
            else if (e.key === 'End') nextIdx = visibleSettingsTabs.length - 1;
            if (nextIdx === null) return;
            e.preventDefault();
            const targetTab = visibleSettingsTabs[nextIdx];
            if (!targetTab) return;
            setActiveNav(targetTab.id);
            const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
            buttons[nextIdx]?.focus();
          }}
        >
          {visibleSettingsTabs.map((t) => {
            const selected = activeNav === t.id || (t.id === 'settings' && activeNav === 'work-log-settings');
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveNav(t.id)}
                className={isClassic
                  ? `min-h-11 px-2 py-2 sm:px-4 rounded-lg text-xs font-bold leading-tight border transition-colors ${
                    selected ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`
                  : `min-h-11 flex-auto sm:flex-initial px-3 sm:px-4 py-2 rounded-xl text-xs font-bold leading-tight sm:whitespace-nowrap transition-all ${
                    selected ? 'bg-blue-600 text-white shadow-xs' : 'bg-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      );
    })();

  const renderNewsDesk = (initialTab: 'ALL' | 'BREAKING') => currentUser && (
    <NewsListView
      trashLink={activeNav === 'news' ? inlineTrash : undefined}
      newsList={newsList}
      categories={categories}
      sources={sources}
      currentUser={currentUser}
      onCreateNews={() => createWorkspaceDraft(false, initialTab === 'ALL')}
      onEditNews={handleEditNewsClick}
      onDeleteNews={handleDeleteNews}
      onUpdateStatus={handleUpdateNewsStatus}
      onBulkAction={handleBulkAction}
      onReviewNews={(id, queue, stage) => { setReviewStage(stage); setReviewQueueIds(queue); handleEditNewsClick(id, true); }}
      onToggleBreaking={handleToggleBreaking}
      initialTab={initialTab}
      key={initialTab}
    />
  );

  const layout = workspaceLayoutFor(activeNav, Boolean(activeBulletinId));
  const loadingLabel = `جارٍ تحميل ${screenTitle(activeNav).split(' · ')[0]}…`;
  const loadingCards = ['dashboard', 'guests', 'programs', 'episodes', 'media', 'media-projects', 'reports', 'announcements', 'studio-apps'].includes(activeNav);
  return (
    <div className="app-shell h-dvh overflow-hidden bg-slate-100 flex flex-col font-sans" dir="rtl">
      <a
        href="#app-main"
        onClick={(e) => {
          e.preventDefault();
          const forms = document.querySelectorAll<HTMLElement>('#form-page-root .form-page');
          (forms[forms.length - 1] || document.getElementById('app-main'))?.focus();
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:right-2 focus:z-[200] focus:px-4 focus:py-2 focus:rounded-xl focus:bg-blue-600 focus:text-white focus:text-sm focus:font-bold"
      >
        تخطٍّ إلى المحتوى
      </a>
      {/* Network Connectivity & Offline Resilience Banner */}
      <NetworkStatusBanner />

      <BreakingNewsTicker key={workspaceScope || currentUser.id} account={currentUser}
        folded={foldedFor === tickerOwner} onFold={() => setFoldedFor(tickerOwner)}
        database={draftDatabase} items={breakingNewsItems} wires={wires} sources={sources}
        hidden={isAssistantBlocked(activeNav) || activeNav === 'breaking'}
        onAir={['onair', 'on-air', 'studio', 'studio-screen', 'wallboard'].includes(activeNav)}
        readingDetail={activeNav === 'announcements' && !!focusId}
        onOpen={openLink} settingsOpen={tickerSettings} setSettingsOpen={setTickerSettings}
        onManageSources={() => openLink('/settings/sources')} />

      <StaffAccessProvider actor={currentUser} reportsOpen={activeNav === 'reports'}>
      <div className="app-body flex flex-1 overflow-hidden relative">
        {/* Main Application Sidebar */}
        <Sidebar
          workQueue={workQueue}
          isCollapsed={workspaceLayout.layout.collapsed}
          onToggleCollapse={() => workspaceLayout.update({ collapsed: !workspaceLayout.layout.collapsed })}
          activeNav={activeNav}
          focusId={focusId}
          currentUser={currentUser}
          breakingCount={breakingNewsItems.length}
          isMobileOpen={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
          onOpenAssistant={assistantAvailable && !isAssistantBlocked(activeNav)
            ? () => requestAssistant(crypto.randomUUID()) : undefined}
          onSelectNav={(navId) => openLink(`/${navId}`)}
          badgeCounts={personalBadgeCounts(currentUser, newsList, tasks, episodes)}
        />

        {/* Center Content Area */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
        <div ref={workspaceScroll} inert={isMobileSidebarOpen || undefined} className="app-scroll flex-1 flex flex-col min-w-0 min-h-0 overflow-y-auto">
          {/* Topbar */}
          <Topbar
            currentUser={currentUser}
            onRestoreTicker={foldedFor === tickerOwner ? () => setFoldedFor(undefined) : undefined}
            onTickerSettings={() => setTickerSettings(true)}
            activeScreen={activeNav}
            onLogout={onLogout}
            onChangePassword={onChangePassword}
            onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
            onOpenShortcuts={() => setIsKeyboardShortcutsOpen(true)}
            keyboardHelpLabel={personalKeyboardLabel('help', keyboard.bindings.help)}
            isLiveLockActive={isLiveLockActive}
            onToggleLiveLock={handleToggleLiveLock}
            onNavigate={openLink}
            onToggleMobileMenu={() => setIsMobileSidebarOpen((prev) => !prev)}
            isMobileMenuOpen={isMobileSidebarOpen}
            onCreateNews={handleCreateNewNewsClick}
            onCreateProgram={() => openCreate('programs')}
            onCreateEpisode={() => openCreate('episodes')}
            onCreateTask={() => openCreate('tasks')}
            onCreateCard={() => openCreate('cards')}
            notesSlotRef={setNotesToolbarSlot}
            mobileWorkspaceTabsOpen={mobileWorkspaceTabsOpen}
            onToggleWorkspaceTabs={showWorkspaceTabs ? toggleMobileWorkspaceTabs : undefined}
            onOpenAssistant={assistantAvailable && !isAssistantBlocked(activeNav)
              ? () => requestAssistant(crypto.randomUUID()) : undefined}
          />

          {showWorkspaceTabs && <WorkspaceRecordTabs
            key={workspaceScope} preferences={workspaceLayout}
            records={visibleWorkspaceRecords} active={activeRecordKey}
            mobileOpen={mobileWorkspaceTabsOpen} onToggleMobile={toggleMobileWorkspaceTabs}
            checking={workspace.records.length > 0 && !workspace.names && dataStore.syncState().browserOnline}
            onOpen={ref => void activateWorkspaceRecord(ref)} onClose={ref => void closeWorkspaceRecord(ref)}
            onNews={canOpenWorkspaceNews && activeNav !== 'news' ? () => openLink('/news') : undefined}
            onTasks={canOpenWorkspaceTasks && activeNav !== 'tasks' ? () => openLink('/tasks') : undefined}
          />}
          {/* Dynamic Page Views */}
          {storageWarning && (
            <div role="alert" className="mx-4 sm:mx-6 mt-3 p-3 rounded-xl bg-red-50 border border-red-300 text-red-800 text-xs font-bold leading-relaxed">
              تحذير تخزين: {storageWarning}
            </div>
          )}
          <AssistantEntryContext.Provider value={assistantAvailable && !isAssistantBlocked(activeNav) ? requestAssistant : null}>
          <main id="app-main" tabIndex={-1} data-layout={layout} data-module={activeNav}
            style={workspaceStyle}
            className="workspace-content flex-1 w-full mx-auto pb-12">
            {screenAllowed && activeNav === 'dashboard' && <div ref={setTourOfferSlot} className="mb-4 empty:hidden" />}
            <ViewErrorBoundary key={`${activeNav}:${activeBulletinId || ''}:${selectedEpisodeId || ''}`} onHome={() => setActiveNav('dashboard')}>
            <Suspense
              fallback={layout === 'broadcast'
                ? <div role="status" className="workspace-loading text-sm font-semibold text-slate-600">{loadingLabel}</div>
                : <SkeletonRows className="workspace-loading" showLabel label={loadingLabel} variant={loadingCards ? 'cards' : 'list'} />}
            >
            {!screenAllowed && (
              <div className="max-w-xl mx-auto text-center space-y-3 py-20">
                <h1 className="text-lg font-bold text-slate-900">{screenModuleAvailable ? 'هذه الصفحة ليست ضمن صفحات دورك' : 'هذه الوحدة غير متاحة لهذا الحساب'}</h1>
                <p className="text-sm text-slate-600">{screenModuleAvailable
                  ? 'تُحدَّد صفحات كل دور من «المستخدمون والصلاحيات». إن احتجت إليها في عملك فاطلبها من مدير النظام.'
                  : 'يتحكم مدير النظام في إتاحة الوحدات من الإعدادات العامة.'}</p>
                <button type="button" onClick={() => setActiveNav('dashboard')} className="min-h-11 px-5 rounded-xl bg-blue-600 text-white text-sm font-bold">
                  العودة إلى الرئيسية
                </button>
              </div>
            )}
            {screenAllowed && (<>
             {!['news', 'tasks', ...(!isClassic ? ['stories', 'diary', 'programs', 'episodes', 'guests', 'media', 'bookings', ...(isMidone ? ['cards'] : []), ...(!activeBulletinId ? ['bulletins'] : [])] : [])].includes(activeNav) && (
               <SectionTrashLink screen={activeNav} user={currentUser} onOpen={openLink} />
             )}
            {activeNav === 'dashboard' &&
              <WorkspaceAssistant key={currentUser.id} onNavigate={openLink} showTaskSuggestion={RbacService.canOpenScreen(currentUser, 'tasks')}
                showManagementSuggestion={Boolean(currentUser.stationId) && RbacService.hasPermission(currentUser, 'workload.view_all')} />}
            {canUseNewsWorkspace && draftDatabase && (activeNav === 'news' || activeNav === 'breaking' ||
              (activeNav === 'news-editor' && !reviewQueueIds.length && !newsSeed)) &&
              (workspaceDrafts.length > 0 || hasLegacyNewsDraft) && (
              <nav id="news-workspace-drafts" aria-label="مسودات الأخبار المفتوحة" className="mb-3 flex flex-wrap items-center gap-1.5 border-b border-slate-200 pb-2">
                {workspaceDrafts.map(draft => {
                  const active = activeNav === 'news-editor' && draft.id === workspaceDraftId;
                  return <button key={draft.id} type="button" aria-current={active ? 'true' : undefined} disabled={!active && savingWorkspaceDrafts.current.has(draft.id)}
                    onClick={() => { if (!active) openNewStory(draft.breaking, draft.id); }}
                    className={`min-h-11 rounded-lg border px-3 text-xs font-semibold focus-visible:ring-2 focus-visible:ring-blue-600 ${active ? 'border-blue-300 bg-blue-50 text-blue-800' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}>
                    {draft.breaking ? 'عاجل' : 'مسودة'} {draft.slot}
                  </button>;
                })}
                {hasLegacyNewsDraft && <button type="button" onClick={() => openNewStory(false)}
                  className="min-h-11 rounded-lg px-3 text-xs font-semibold text-blue-700 hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-blue-600">
                  استعادة المسودة السابقة
                </button>}
                <button type="button" onClick={() => createWorkspaceDraft(activeNav === 'breaking' || (activeNav === 'news-editor' && newBreaking))}
                  className="min-h-11 rounded-lg px-3 text-xs font-semibold text-blue-700 hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-blue-600">
                  مسودة جديدة
                </button>
              </nav>
            )}
            {!sharedTerminalEnabled() && ['personal-tasks', 'personal-notes', 'my-roster'].includes(activeNav) && (
              isClassic ? (
                <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 pb-3">
                  <span role="status" className="text-xs text-slate-600">{offlineReadinessLabel(offlineReadiness)}</span>
                  <button type="button" onClick={() => onOpenOfflineWorkLog(
                    activeNav === 'personal-tasks' ? 'tasks' : activeNav === 'personal-notes' ? 'notes' : activeNav === 'my-roster' ? 'roster' : 'achievements',
                  )} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50">
                    <CloudDownload size={17} aria-hidden="true" /> مساحة العمل دون اتصال
                  </button>
                </div>
              ) : (
                <div className={`${isMidone ? 'midone-offline-bar ' : ''}flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pb-2.5 sm:justify-end`}>
                  <span role="status" className="min-w-0 flex-[1_1_8rem] text-2xs leading-snug text-slate-600 sm:flex-initial">
                    {offlineReadinessLabel(offlineReadiness)}
                  </span>
                  <button type="button" onClick={() => onOpenOfflineWorkLog(
                    activeNav === 'personal-tasks' ? 'tasks' : activeNav === 'personal-notes' ? 'notes' : activeNav === 'my-roster' ? 'roster' : 'achievements',
                  )} className="inline-flex min-h-11 sm:min-h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 shadow-2xs transition-colors hover:border-slate-300 hover:bg-slate-50">
                    <CloudDownload size={15} aria-hidden="true" className="text-blue-700" /> مساحة العمل دون اتصال
                  </button>
                </div>
              )
            )}
            {activeNav === 'dashboard' && (
              <DashboardView
                offlineWorkspace={!sharedTerminalEnabled() ? { readiness: offlineReadiness, open: () => onOpenOfflineWorkLog('achievements') } : undefined}
                newsList={newsList}
                episodes={episodes}
                programs={programs}
                tasks={tasks}
                guests={guests}
                categories={categories}
                currentUser={currentUser}
                breakingNews={newsList
                  .filter((n) => isBreakingLive(n))
                  .map((n) => ({
                    id: n.id,
                    newsId: n.id,
                    title: n.title,
                    priority: 'CRITICAL' as const,
                    isActive: true,
                    startedAt: n.publishDate || n.updatedAt,
                    expiresAt: n.breakingUntil || '',
                    createdBy: n.editorName || n.authorName,
                  }))}
                onSelectNews={(id) => handleEditNewsClick(id)}
                onCreateNews={handleCreateNewNewsClick}
                onCreateEpisode={() => openCreate('episodes')}
                onCreateTask={() => openCreate('tasks')}
                onNavigate={(view: any) => {
                  if (String(view).includes('/')) { openLink(String(view).startsWith('/') ? String(view) : `/${view}`); return; }
                  const map: Record<string, string> = { NEWS_LIST: 'news', BREAKING_NEWS: 'breaking' };
                  openLink(`/${map[view] || String(view).toLowerCase().replace(/_/g, '-')}`);
                }}
                onSelectEpisode={handleSelectEpisode}
                onOpenBulletin={(id) => openBulletin(id)}
              />
            )}

            {activeNav === 'stories' && (
              <StoriesView
                trashLink={!isClassic ? inlineTrash : undefined}
                stories={stories}
                focusId={focusId}
                onClearFocus={() => setFocusId(null)}
                newsList={newsList}
                categories={categories}
                currentUser={currentUser}
                onSaveStory={handleSaveStory}
                onDeleteStory={handleDeleteStory}
                onSelectNews={(id) => handleEditNewsClick(id)}
                onSelectEpisode={handleSelectEpisode}
                onCreateNewsForStory={handleCreateNewsForStory}
              />
            )}
            {(activeNav === 'news-preparation' || activeNav === 'programmes-preparation') && (
              <PreparationStudioView
                kind={activeNav === 'news-preparation' ? 'news' : 'programmes'}
                user={currentUser}
                databaseId={draftDatabase}
                news={newsList}
                stories={stories}
                wires={wires}
                episodes={episodes}
                programs={programs}
                onNavigate={openLink}
                onCreateEpisode={() => openCreate('episodes')}
              />
            )}
            {activeNav === 'news' && renderNewsDesk('ALL')}
            {activeNav === 'breaking' && <CgNewsroomView key={currentUser.id} legacy={renderNewsDesk('BREAKING')} />}

            {activeNav === 'monitor-room' && (
              <MonitorRoomView
                key={currentUser.id + ':' + (focusId ?? '')}
                user={currentUser}
                initialStationId={focusId}
                wires={wires}
                sources={sources}
                canCreateNews={RbacService.hasPermission(currentUser, 'news.create')}
                onConvert={handleConvertWire}
                onSources={RbacService.canOpenScreen(currentUser, 'settings') ? () => openLink('/settings/sources') : undefined}
              />
            )}

            {activeNav === 'wires' && (
              <WiresView
                wires={wires}
                sources={sources}
                newsList={newsList}
                currentUser={currentUser}
                onConvert={handleConvertWire}
                onOpenNews={handleEditNewsClick}
                onOpenSettings={(section, sourceId) => {
                  setSettingsTarget(isSettingsSection(section) ? { section, sourceId } : null);
                  openLink(isSettingsSection(section) ? routeToPath({ nav: 'settings', focusId: section }) : '/settings');
                }}
                onOpenAlerts={() => setActiveNav('alerts')}
                focusWireId={focusId}
              />
            )}

            {activeNav === 'diary' && (
              <DiaryView
                trashLink={!isClassic ? inlineTrash : undefined}
                currentUser={currentUser}
                users={allUsers}
                categories={categories}
                stories={stories}
                newsList={newsList}
                focusId={focusId}
                onCreateNews={(seed) => {
                  setWorkspaceDraftId(undefined);
                  setNewBreaking(false);
                  setSelectedNewsItem(null);
                  setNewNewsStoryId(null);
                  setNewsSeed(seed);
                  setNewsReturnDesk('news');
                  setActiveNav('news-editor');
                }}
                onOpenNews={handleEditNewsClick}
              />
            )}

            {activeNav === 'bookings' && <BookingsView currentUser={currentUser} users={allUsers} focusId={focusId} trashLink={!isClassic ? inlineTrash : undefined} />}

            {activeNav === 'alerts' && <NotificationSettingsView currentUser={currentUser} />}

            {activeNav === 'news-editor' && editorNewsItem && <ArchiveAttachments key={'news-archive:' + editorNewsItem.id} type="news" recordId={editorNewsItem.id} />}
            {activeNav === 'news-editor' && !workspaceDraftAllowed && <p role="status" className="text-sm text-slate-700">هذه المسودة غير متاحة في الحساب أو قاعدة البيانات الحالية.</p>}
            {activeNav === 'news-editor' && !editorRecordAllowed && <p role="status" className="text-sm text-slate-700">الخبر غير متاح في سياق العمل الحالي.</p>}
            {activeNav === 'news-editor' && workspaceDraftAllowed && editorRecordAllowed && (
              <EditorialArchivePanel key={editorOwner} available={RbacService.canOpenScreen(currentUser, 'media-archive')}
                label={isMidone && !editorNewsItem ? 'بحث في الأرشيف' : undefined}>
              <NewsEditorView
                key={editorOwner}
                recordWorkspace={recordEditor}
                recordDatabaseId={draftDatabase ?? undefined}
                workspaceDraftId={workspaceDraftId}
                onWorkspaceSave={workspaceDraftId ? handleWorkspaceSave : undefined}
                onWorkspaceCommit={(saved, { stay }) => {
                  if (!workspaceDraftId) return;
                  forgetWorkspaceDraft(workspaceDraftId);
                  if (editorOwnerRef.current === editorOwner) {
                    setWorkspaceDraftId(undefined);
                    selectedNewsScope.current = workspaceScope;
                    setSelectedNewsItem(saved);
                    if (!stay) setActiveNav(newsReturnDesk);
                  }
                }}
                initialBreaking={newBreaking}
                newsItem={editorNewsItem}
                seed={editorNewsItem ? undefined : newsSeed || undefined}
                defaultStoryId={newNewsStoryId || undefined}
                stories={stories}
                currentUser={currentUser}
                categories={categories}
                sources={sources}
                onSave={handleSaveNews}
                onUpdateStatus={handleUpdateNewsStatus}
                onCancel={() => {
                  if (workspaceDraftId) forgetWorkspaceDraft(workspaceDraftId);
                  if (editorOwnerRef.current === editorOwner) setActiveNav(newsReturnDesk);
                }}
                reviewStage={reviewStage}
                reviewing={reviewQueueIds.includes(editorNewsItem?.id || '')}
                onNextReview={id => handleEditNewsClick(id, true)}
                reviewQueue={reviewQueueIds}
              />
              </EditorialArchivePanel>
            )}

            {activeNav === 'programs' && (
              <ProgramsView
                programs={programs}
                programTypes={programTypes}
                currentUser={currentUser}
                onSaveProgram={handleSaveProgram}
                onSelectProgramEpisodes={handleSelectProgramEpisodes}
                onSelectProgram={handleSelectProgram}
                onDeleteProgram={handleDeleteProgram}
                initialEditProgramId={editProgramId}
                onInitialEditHandled={() => setEditProgramId(null)}
                openNewRequest={createTarget === 'programs'}
                onOpenNewHandled={clearCreateTarget}
                trashLink={!isClassic ? inlineTrash : undefined}
              />
            )}

            {(activeNav === 'program-detail' || activeNav === 'program_detail') && !activeProgram && (
              <div className="py-24 text-center space-y-3">
                <p className="text-sm font-bold text-slate-700">هذا البرنامج لم يعد متاحاً (ربما حُذف).</p>
                <button type="button" onClick={() => setActiveNav('programs')} className="min-h-11 px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold">
                  العودة لقائمة البرامج
                </button>
              </div>
            )}

            {(activeNav === 'program-detail' || activeNav === 'program_detail') && activeProgram && (
              <ProgramDetailView
                program={activeProgram}
                allPrograms={programs}
                allEpisodes={episodes}
                currentUser={currentUser}
                onBack={() => setActiveNav('programs')}
                onSelectEpisode={handleSelectEpisode}
                onEditProgram={(p) => {
                  setEditProgramId(p.id);
                  setActiveNav('programs');
                }}
                onCreateEpisodeForProgram={(prgId) => openCreate('episodes', prgId)}
                onOpenWorkspace={(ep) => {
                  setSelectedEpisodeId(ep.id);
                  setActiveNav('episode-workspace');
                }}
                onSwitchProgram={handleSelectProgram}
              />
            )}

            {activeNav === 'episodes' && (
              <EpisodesView
                episodes={episodes}
                programs={programs}
                currentUser={currentUser}
                onSelectEpisode={handleSelectEpisode}
                onSaveEpisode={handleSaveEpisode}
                filterProgramId={filterProgramId}
                onFilterProgramChange={setFilterProgramId}
                onDeleteEpisode={handleDeleteEpisode}
                openNewRequest={createTarget === 'episodes'}
                onOpenNewHandled={clearCreateTarget}
                trashLink={!isClassic ? inlineTrash : undefined}
              />
            )}

            <DraftTargetContext.Provider value={draftContext}>
            {activeNav === 'episode-workspace' && !activeEpisode && (
              <div className="py-24 text-center space-y-3">
                <p className="text-sm font-bold text-slate-700">هذه الحلقة لم تعد متاحة (ربما حُذفت).</p>
                <button type="button" onClick={() => setActiveNav('episodes')} className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold">
                  العودة لقائمة الحلقات
                </button>
              </div>
            )}

            {activeNav === 'episode-workspace' && activeEpisode && (
              <EpisodeWorkspaceView
                key={activeEpisode.id}
                scriptEditor={scriptEditor}
                episode={activeEpisode}
                route={episodeRoute}
                onStageChange={episodeStage => {
                  const next = { episodeStage };
                  setEpisodeRoute(next);
                  return next;
                }}
                allGuests={guests}
                allNews={newsList}
                currentUser={currentUser}
                onUpdateRundown={(segments) => handleUpdateRundown(activeEpisode.id, segments)}
                onSaveEpisode={handleSaveEpisode}
                onBack={() => setActiveNav('episodes')}
                onOpenNews={(id) => handleEditNewsClick(id)}
                onOpenRequests={segmentId => { setRequestSegmentId(segmentId); setFocusId(null); setActiveNav('requests'); }}
              />
            )}

            {activeNav === 'guests' && (
              <GuestsView
                guests={guests}
                currentUser={currentUser}
                onSaveGuest={handleSaveGuest}
                onDeleteGuest={handleDeleteGuest}
                trashLink={!isClassic ? inlineTrash : undefined}
              />
            )}

            {activeNav === 'personal-tasks' && taskSections}
            {activeNav === 'personal-tasks' && (
              <PersonalTasksView key={currentUser.id} userId={currentUser.id} focusId={focusId} onClearFocus={() => setFocusId(null)} />
            )}
            {activeNav === 'tasks' && (
              <TasksView
                taskSections={taskSections} trashLink={inlineTrash}
                focusId={focusId} workQueue={workQueue} onClearQueue={clearWorkQueue}
                onClearFocus={() => setFocusId(null)}
                tasks={tasks}
                currentUser={currentUser}
                onSaveTask={handleSaveTask}
                onDeleteTask={handleDeleteTask}
                onWorkspaceTaskOpen={rememberWorkspaceTask}
                onOpenLink={openLink}
                openNewRequest={createTarget === 'tasks'}
                onOpenNewHandled={clearCreateTarget}
              />
            )}

            {activeNav === 'hr' && <HrWorkspaceView key={currentUser.id} currentUser={currentUser} />}
            {activeNav === 'work-calendar' && <WorkCalendarView currentUser={currentUser} onNavigate={openLink} />}
            {activeNav === 'work-projects' && <WorkProjectsView key={currentUser.id} currentUser={currentUser} projectId={focusId} onNavigate={openLink} onSaveTask={handleSaveTask} />}
            {activeNav === 'production-center' && <ProductionCenterView key={currentUser.id} currentUser={currentUser} onNavigate={openLink} />}
            {activeNav === 'work-focus' && <WorkFocusView key={currentUser.id} focusId={focusId} onNavigate={openLink}
              canCreateTask={RbacService.canOpenScreen(currentUser, 'tasks') && (RbacService.hasPermission(currentUser, 'tasks.create_assign') || RbacService.leadsDepartment(currentUser))}
              canCreateCard={RbacService.canOpenScreen(currentUser, 'cards') && apiService.cardActor(undefined, false).canManage && RbacService.acceptsNewAssignments(currentUser)} />}
            {activeNav === 'work-log' && <WorkLogView key={currentUser.id} initialEntryId={focusId} onOpenNewHandled={() => setFocusId(null)} onOpenLink={openLink} onOpenOffline={sharedTerminalEnabled() ? undefined : () => onOpenOfflineWorkLog()} />}
            {activeNav === 'work-log-reports' && <WorkLogView key={currentUser.id} initialEntryId={focusId} reportOnly />}
            {activeNav === 'announcements' && <AnnouncementsView key={currentUser.id} currentUser={currentUser} focusId={focusId} onClearFocus={() => setFocusId(null)} />}
            {activeNav === 'calendar' && (
              <CalendarView
                episodes={episodes}
                programs={programs}
                onSelectEpisode={handleSelectEpisode}
                onOpenBulletin={(id) => openBulletin(id)}
                onOpenBulletins={() => openBulletin(null)}
              />
            )}

            {activeNav === 'media' && (
              <MediaLibrarySections focusId={focusId} user={currentUser} graphicsLeave={graphicsLeave}><MediaLibraryView
                mediaAssets={mediaAssets}
                currentUser={currentUser}
                onUploadMedia={handleUploadMedia}
                onDeleteMedia={handleDeleteMedia}
                focusId={focusId === 'field-uploads' || focusId === 'graphics-studio' || focusId === 'auto-graphics' || focusId === 'graphics-control' ? undefined : focusId}
                onClearFocus={() => setFocusId(null)}
                trashLink={!isClassic ? inlineTrash : undefined}
              /></MediaLibrarySections>
            )}
            {activeNav === 'media-storage' && <div className="space-y-4">
              <MediaNavigation active="media-storage" user={currentUser} />
              <MediaStorageView key={currentUser.id} currentUser={currentUser} />
            </div>}
            {activeNav === 'media-archive' && <div className="space-y-4">
              <MediaNavigation active="media-archive" user={currentUser} />
              <ArchivePage key={currentUser.id + ':' + (focusId ?? '')} address={focusId} onClose={() => setFocusId(null)} />
            </div>}
            {activeNav === 'media-projects' && <div className="space-y-4">
              <MediaNavigation active="media-projects" user={currentUser} />
              <MediaProjectsView key={currentUser.id} assets={mediaAssets} ownerId={currentUser.id} session={mediaProjectSession}
                archiveClipAddress={focusId?.startsWith('archive:') ? focusId.slice('archive:'.length) : undefined} />
            </div>}

            {activeNav === 'reports' && (
              <ReportsView
                onOpenNews={id => openLink(`/news/${encodeURIComponent(id)}`)}
                reportSection={focusId}
                episodes={episodes}
                guests={guests}
                categories={categories}
              />
            )}

            {activeNav === 'trash' && <TrashView focusId={focusId} user={currentUser} onOpen={openLink} />}
            {activeNav === 'audit' && <AuditLogsView />}

            {activeNav === 'users' && (
              <UsersView currentUser={currentUser} sessionsSelected={focusId === 'sessions'}
                onSessionsChange={selected => setFocusId(selected ? 'sessions' : null)}
                onPermissionDirtyChange={dirty => { permissionDirty.current = dirty; }} />
            )}

            {['settings', 'work-log-settings', 'database'].includes(activeNav) && (
              <div className="space-y-5">
                {activeNav === 'database' && settingsSections}
            {(activeNav === 'settings' || activeNav === 'work-log-settings') && (
              <SettingsView
                sectionTabs={settingsSections}
                categories={categories}
                sources={sources}
                users={allUsers}
                newsList={newsList}
                onSaveCategory={handleSaveCategory}
                onDeleteCategory={handleDeleteCategory}
                onSaveSource={handleSaveSource}
                onDeleteSource={handleDeleteSource}
                onOpenUsers={() => setActiveNav('users')}
                onOpenSystemTool={tool => openLink(tool)}
                settingsLeave={settingsLeave}
                initialSection={activeNav === 'work-log-settings' || focusId === 'workLog' ? 'workLog' :
                  isSettingsSection(focusId) ? focusId : settingsTarget?.section}
                workLogOnly={!RbacService.canOpenScreen(currentUser, 'settings')}
                onSectionChange={section => {
                  if (activeNav === 'work-log-settings' && section !== 'workLog') setActiveNavState('settings'); // SettingsView already confirmed the switch.
                  setFocusId(section);
                  setSettingsTarget(null);
                }}
                focusSourceId={settingsTarget?.sourceId}
              />
            )}

            {activeNav === 'database' && (currentUser.role === 'SUPER_ADMIN' || RbacService.hasPermission(currentUser, 'system.database_manage')) && <DatabaseManagerView />}

              </div>
            )}

            {activeNav === 'tests' && (currentUser.role === 'SUPER_ADMIN' || RbacService.hasPermission(currentUser, 'system.database_manage')) && <TestingView />}

            {activeNav === 'my-roster' && <MyRosterView key={currentUser.id} currentUser={currentUser} />}
            {activeNav === 'roster' && <RosterView users={allUsers} currentUser={currentUser} onNavigate={openLink} focusId={focusId} />}

            {activeNav === 'bulletins' &&
              (activeBulletinId ? (
                <BulletinRundownView
                  key={activeBulletinId}
                  bulletinId={activeBulletinId}
                  focusStoryId={bulletinStoryId}
                  onOpenAssistant={assistantAvailable && !isAssistantBlocked(activeNav)
                    ? () => requestAssistant(crypto.randomUUID()) : undefined}
                  onClearFocusStory={() => {
                    if (!bulletinStoryId) return;
                    const bulletinPath = routeToPath({ nav: 'bulletins', bulletinId: activeBulletinId });
                    writeBrowserHistory('replace', window.history.state, bulletinPath);
                    replaceNextRoute.current = true;
                    setBulletinStoryId(undefined);
                  }}
                  editOnOpen={bulletinEditId === activeBulletinId}
                  onEditOpened={() => setBulletinEditId(null)}
                  currentUser={currentUser}
                  onBack={() => openBulletin(null)}
                  onOpenNews={(id) => handleEditNewsClick(id)}
                  onOpenOnAir={(id) => openLink('/on-air/' + encodeURIComponent(id))}
                />
              ) : (
                <BulletinsView trashLink={!isClassic ? inlineTrash : undefined} currentUser={currentUser} onOpenBulletin={(id, edit) => { setBulletinEditId(edit ? id : null); openBulletin(id); }} />
              ))}
            </DraftTargetContext.Provider>

            {activeNav === 'on-air' && (
              <OnAirView
                currentUser={currentUser}
                selectedShowId={onAirShowId}
                onSelectShow={setOnAirShowId}
                onOpenStudioScreen={(id) => openLink('/studio-screen/' + encodeURIComponent(id))}
              />
            )}

            {activeNav === 'studio-screen' && <StudioScreenView currentUser={currentUser} selectedShowId={studioEpisodeId} onSelectShow={setStudioEpisodeId} />}
            {activeNav === 'prompter-control' && <PrompterView currentUser={currentUser} />}
            {activeNav === 'studio-apps' && <StudioAppsView currentUser={currentUser} onNavigate={openLink} />}

            {activeNav === 'help' && (
              <HelpView key={focusId ?? 'index'} articleId={focusId} currentUser={currentUser} onOpenWhatsNew={() => setActiveNav('whats-new')} onOpenShortcuts={() => setIsKeyboardShortcutsOpen(true)} />
            )}

            {activeNav === 'guide' && <GuideView currentUser={currentUser} focusId={focusId} onFocus={setFocusId} />}

            {activeNav === 'whats-new' && <WhatsNewView currentUser={currentUser} />}
            {activeNav === 'personal-notes' && <PersonalNotesView key={currentUser.id} currentUser={currentUser} focusId={focusId} onClearFocus={() => setFocusId(null)} />}

            {activeNav === 'messages' && <MessagesView currentUser={currentUser} users={allUsers} channel={focusId} onChannel={setFocusId} onOpenLink={openLink} />}

            {activeNav === 'cards' && (
              <ProductionCardsView trashLink={isMidone ? inlineTrash : undefined} workQueue={workQueue} onClearQueue={clearWorkQueue} currentUser={currentUser} users={allUsers} focusId={focusId} onFocus={setFocusId} onOpenNews={handleEditNewsClick} onOpenEpisode={handleSelectEpisode} openNewRequest={createTarget === 'cards'} onOpenNewHandled={clearCreateTarget} />
            )}

            {activeNav === 'workload' && (
              <WorkloadView
                currentUser={currentUser}
                users={allUsers}
                onOpen={(ref) => {
                  if (ref.nav === 'news-editor') handleEditNewsClick(ref.id);
                  else openLink(`/${ref.nav}/${encodeURIComponent(ref.id)}`);
                }}
              />
            )}

            {activeNav === 'requests' && (
              <RequestsView currentUser={currentUser} onOpenNews={handleEditNewsClick} onOpenEpisode={handleSelectEpisode} focusId={focusId} focusSegmentId={requestSegmentId} onClearFocus={() => { setRequestSegmentId(undefined); setFocusId(null); }} />
            )}
            </>)}
            </Suspense>
            </ViewErrorBoundary>
          </main>
          </AssistantEntryContext.Provider>
          <div id="form-page-root"
            style={workspaceStyle}
            className="workspace-content mx-auto flex-1 pb-12 w-full empty:hidden" />
        </div>
          {!['news-editor', 'on-air', 'studio-screen', 'wallboard'].includes(activeNav) && (
            <MobileBottomNav
              currentUser={currentUser}
              activeNav={activeNav}
              onNavigate={(navId) => openLink(`/${navId}`)}
              onOpenMenu={() => setIsMobileSidebarOpen(true)}
              badgeCounts={personalBadgeCounts(currentUser, newsList, tasks, episodes)}
              inert={isMobileSidebarOpen}
            />
          )}
        </div>
      </div>

      </StaffAccessProvider>
      <TourHost currentUser={currentUser} offerSlot={tourOfferSlot} />
      {workspaceScope && draftDatabase && assistantAvailable && (
        <div hidden={isMobileSidebarOpen} inert={isMobileSidebarOpen || undefined} className={isMobileSidebarOpen ? 'hidden' : 'contents'}>
        <Suspense fallback={null}>
          <AiWorkspaceHost openRequest={workspaceOpenRequest} onOpenHandled={requestAssistant} key={workspaceScope} userId={currentUser.id} entryScope={workspaceScope} databaseId={draftDatabase}
            screen={activeNav} onNavigate={openLink}
            canConfigureChat={RbacService.canOpenScreen(currentUser, 'settings') && RbacService.hasPermission(currentUser, 'system.settings') &&
              ['ADMIN', 'SUPER_ADMIN'].includes(currentUser.role)}
            onUseOutput={activeNav === 'news-editor' ? (text) => {
              const accepted = recordEditor.current?.previewAiInsertion(text) ?? false;
              if (!accepted) addToast({ type: 'warning', title: 'يتعذّر معاينة الإدراج', message: 'تحقق من صلاحية التحرير وقفل الخبر ومن طول الرد.' });
              return accepted;
            } : activeNav === 'episode-workspace' && activeEpisode && episodeRoute.episodeStage === 'script' &&
              !episodeRoute.episodeSegmentId && screenAllowed && RbacService.hasPermission(currentUser, 'episodes.edit') ? text => {
              const accepted = scriptEditor.current?.previewAiInsertion(activeEpisode.id, text) ?? false;
              if (!accepted) addToast({ type: 'warning', title: 'تعذّرت مراجعة المقدمة', message: 'افتح نص المقدّم وتحقق من قفل التحرير ونسخة الحلقة وطول الرد.' });
              return accepted;
            } : draftContext && draftTarget ? text => {
              const accepted = draftTarget.current?.preview(text) ?? false;
              if (!accepted) addToast({ type: 'warning', title: 'تعذّرت مراجعة الإدراج', message: 'تحقق من الحقل وصلاحية التحرير وطول الرد.' });
              return accepted;
            } : undefined}
            programId={activeNav === 'program-detail' ? selectedProgramId : null}
            episodeId={['episode-workspace', 'episode-detail', 'rundown'].includes(activeNav) ? selectedEpisodeId : null}
            activeRecord={assistantActiveRecord}
            canOpenNewsroom={RbacService.canOpenScreen(currentUser, 'news-preparation')}
            canOpenProgrammes={RbacService.canOpenScreen(currentUser, 'programmes-preparation')}
            canReviewEditorial={(RbacService.canOpenScreen(currentUser, 'news-preparation') &&
              (RbacService.hasPermission(currentUser, 'news.review') || RbacService.hasPermission(currentUser, 'news.approve'))) ||
              (RbacService.canOpenScreen(currentUser, 'programmes-preparation') && RbacService.hasPermission(currentUser, 'programs.manage'))}
            canOpenArchive={RbacService.canOpenScreen(currentUser, 'media-archive')} />
        </Suspense>
        </div>
      )}
      {activeNav !== 'personal-notes' && RbacService.canOpenScreen(currentUser, 'personal-notes') && <PinnedNotesDock key={currentUser.id} toolbarSlot={notesToolbarSlot} />}
      {setupOpen && RbacService.hasPermission(currentUser, 'system.settings') && (
        <SetupWizard isOpen startAtOrganization={setupOpen !== 'open'} reviewId={typeof setupOpen === 'object' ? setupOpen.reviewId : undefined} onClose={() => setSetupOpen(null)} currentUser={currentUser} />
      )}

      {/* Each search starts with fresh input and deferred results, scoped to this account. */}
      {isCommandPaletteOpen && <Suspense fallback={null}><CommandPalette
        key={JSON.stringify([currentUser.id, draftDatabase])}
        isOpen
        onClose={() => setIsCommandPaletteOpen(false)}
        onNavigate={(nav) => openLink(`/${nav}`)}
        onQuickCreateNews={handleCreateNewNewsClick}
        onOpenLink={openLink}
        newsList={newsList}
        programs={programs}
        episodes={episodes}
        guests={guests}
        onSelectNews={handleEditNewsClick}
        onSelectEpisode={handleSelectEpisode}
        onSelectProgram={handleSelectProgram}
        onSelectGuest={() => openLink('/guests')}
        onSelectTask={(taskId) => openLink(`/tasks/${encodeURIComponent(taskId)}`)}
        currentUser={currentUser}
        recentDatabaseId={draftDatabase}
        personalKeyboard={{ ...keyboard, canCreateNews: canUseNewsWorkspace }}
      /></Suspense>}

      {/* Global Toast Notifications */}
      <ToastContainer toasts={toasts} onDismiss={removeToast} />
      <PrintPreviewHost />


      {/* Keyboard Shortcuts Reference Modal */}
      <KeyboardShortcutsModal
        isOpen={isKeyboardShortcutsOpen}
        onClose={() => setIsKeyboardShortcutsOpen(false)}
        bindings={keyboard.bindings}
        canCreateNews={canUseNewsWorkspace}
        canToggleLiveLock={canToggleLiveLock}
      />

      {/* Global Newsroom Intercom & Audio Production Drawer */}
      {RbacService.canOpenScreen(currentUser, 'messages') && <NewsroomIntercomDrawer currentUser={currentUser} />}
      <CueAlertOverlay currentUser={currentUser} />
    </div>
  );
}
