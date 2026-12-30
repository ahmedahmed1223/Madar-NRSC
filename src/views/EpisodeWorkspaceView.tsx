import { EditLeaseNotice } from '../components/common/EditLeaseNotice';
import { useUiStyle } from '../hooks/useUiStyle';
import { AiReviewBadge, AiReviewCheck } from '../components/editor/AiHumanReview';
import { episodeAiReviewPending, episodeAiText } from '../shared/aiHumanReview';
import { arabicDate, stationTimeZone } from '../shared/dates';
import { plannedRundownTiming, rundownTimingSummary } from '../shared/rundown';
import { minutesOf } from '../shared/durations';
import { countLabel } from '../shared/arabicPlural';
import { EP_NOUNS } from '../shared/episodeNouns';
import { appLocale, zoneOptions } from '../shared/dateFormat';
import { alertDialog, confirmDialog } from '../services/dialogs';
import { ExportMenu, docContext } from '../components/common/ExportMenu';
import { episodeFileDoc, episodeRundownDoc, guestSheetDoc, presenterSheetDoc } from '../services/documents/builders';
import { autocueDoc, episodePreparationDoc, episodeIntroDoc } from '../services/documents/productionScripts';
import { CommentThread } from '../components/comments/CommentThread';
import { apiService } from '../services/api';
import { dataStore } from '../services/dataStore';
import { episodeReadiness } from '../shared/production';
import { episodeStudioBookings, episodeStudioSlot, studioCoverage } from '../shared/productionWorkQueues';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { departmentName } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import { BookingForm } from '../components/planning/BookingForm';
import { ProductionFollowUp } from '../components/common/ProductionFollowUp';
import { ProductionAssignmentForm } from '../components/bulletins/AssignmentForm';
import { LongTextField } from '../components/common/TextSizeControls';
import { bookingStatusOf, type Booking } from '../shared/planning';
import { RbacService } from '../services/rbacService';
import React, { useState, useRef, useEffect, useCallback, useSyncExternalStore} from 'react';
import { CalendarPlus, ArrowRight, FileText, Clock, Tv, Save, X, Copy, Check, Lock, Edit2, Radio, Download } from 'lucide-react';
import { navigateTo } from '../services/uiEvents';
import type { EpisodeStage, EpisodeWorkspaceRoute } from '../services/router';
import { EpisodePreparationNav, type EpisodePreparationTab } from '../components/episodes/EpisodePreparationNav';
import { EpisodePlanner } from '../components/episodes/EpisodePlanner';
import { EpisodeScriptInsertion, EpisodeScriptTools, type EpisodeScriptEditor } from '../components/episodes/EpisodeScriptInsertion';
import { EpisodeEditorialReview } from '../components/episodes/EpisodeEditorialReview';
import { EpisodeGuestsPanel } from '../components/episodes/EpisodeGuestsPanel';
import { EpisodeQuestionsPanel } from '../components/episodes/EpisodeQuestionsPanel';
import { EpisodeDetailsEditor } from '../components/episodes/EpisodeDetailsEditor';
import { EPISODE_STATUS_INFO, episodeStatusInfo } from '../components/episodes/episodeDetails';
import { storyFlagName } from '../shared/storyFlags';
import { Badge } from '../components/common/Badge';
import { episodeGuestList, requestMatchesEpisodeSegment, segmentGuests } from '../shared/episodePlan';
import { Episode, RundownSegment, Guest, NewsItem, User, EpisodeStatus } from '../types';
import { useEditLock } from '../hooks/useNewsEditLock';
import { useFormDraft } from '../hooks/useFormDraft';
import { useUnsavedChangesGuard } from '../hooks/useUnsavedChangesGuard';
import { FormSaveBar } from '../components/common/FormSaveBar';
import { DraftStatus } from '../components/common/DraftStatus';
import { WorkFocusRecordLinks } from '../components/workFocus/WorkFocusRecordLinks';
import { RundownTable } from '../components/rundown/RundownTable';
import { EpisodeTimingReview } from '../components/rundown/EpisodeTimingReview';
import { Breadcrumbs } from '../components/layout/Breadcrumbs';
import { PronunciationPanel } from '../components/rundown/PronunciationPanel';
import { matchingPronunciations } from '../shared/pronunciation';
import { saveFeedback, type SaveState } from '../shared/saveFeedback';

interface EpisodeWorkspaceViewProps {
  episode: Episode;
  scriptEditor?: React.Ref<EpisodeScriptEditor>;
  allGuests: Guest[];
  allNews: NewsItem[];
  currentUser: User;
  onUpdateRundown: (segments: RundownSegment[]) => void;
  onSaveEpisode: (episodeData: Partial<Episode>, scopeIsCurrent?: () => boolean) => boolean | Promise<boolean>;
  onBack: () => void;
  onOpenNews?: (id: string) => void;
  onOpenRequests?: (segmentId: string) => void;
  route: EpisodeWorkspaceRoute;
  onStageChange: (stage: EpisodeStage) => EpisodeWorkspaceRoute;
}

const subscribeWorkspace = (notify: () => void) => dataStore.subscribe(() => notify());

export const EpisodeWorkspaceView: React.FC<EpisodeWorkspaceViewProps> = (props) => {
  const { currentUser, episode, route, onStageChange } = props;
  const userId = currentUser.id;
  const entry = useSyncExternalStore(subscribeWorkspace, () => dataStore.workspaceEntryScope(userId), () => null);
  const [openedEntry] = useState(entry);
  // The notes tab is local to the current episode address.
  const [notesRoute, setNotesRoute] = useState<EpisodeWorkspaceRoute>();
  const segmentId = route.episodeSegmentId;
  const linkedSegment = segmentId && ENTITY_ID_PATTERN.test(segmentId) ? episode.rundown?.find(segment => segment.id === segmentId) : undefined;
  const stageTab = (route.episodeStage ?? 'plan').toUpperCase() as Uppercase<EpisodeStage>;
  const activeTab: EpisodePreparationTab = notesRoute === route ? 'NOTES' : linkedSegment ? 'RUNDOWN' : stageTab;

  const setActiveTab = (tab: EpisodePreparationTab) => {
    if (tab === 'NOTES') {
      setNotesRoute(route);
    } else if (tab !== activeTab || segmentId) {
      setNotesRoute(undefined);
      return onStageChange(tab.toLowerCase() as EpisodeStage);
    }
    return route;
  };
  const dbId = dataStore.workspaceDatabase(userId);

  const entryIsCurrent = useCallback(
    () => !!openedEntry && dataStore.workspaceEntryScope(userId) === openedEntry,
    [openedEntry, userId],
  );
  const can = (perm: string) => RbacService.hasPermission(currentUser, perm);
  const mayEditEpisode = can('episodes.edit');
  const lock = useEditLock('episodes', episode.id,
    mayEditEpisode || can('rundown.edit') || can('rundown.reorder') || can('rundown.presenter_teleprompter'), entryIsCurrent);

  if (!entry || entry !== openedEntry || !dbId) {
    return (
      <section className="py-24 text-center space-y-3" aria-label="تغيّر نطاق عمل الحلقة">
        <p role="status" className="text-sm font-bold text-slate-700">تغيّر نطاق العمل. ارجع إلى قائمة الحلقات للتحقق من صلاحية الوصول.</p>
        <button type="button" onClick={props.onBack} className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold">
          العودة لقائمة الحلقات
        </button>
      </section>
    );
  }
  // The origin isolates installations; the verified logical DB separates replacements.
  // Never read legacy keys: their source database is unknown.
  const draftPrefix = 'episode-workspace:' + JSON.stringify([dbId, userId, episode.id]);
  // A role downgrade retires already hydrated form state and dialogs, not the lease
  // or selected tab. The reader remount starts with the authorized server row.
  return <EpisodeWorkspaceContent {...props} key={mayEditEpisode ? 'editor' : 'reader'}
    lock={lock} entryIsCurrent={entryIsCurrent} draftPrefix={draftPrefix}
    activeTab={activeTab} setActiveTab={setActiveTab} linkedSegment={linkedSegment} />;
};

const EpisodeWorkspaceContent: React.FC<EpisodeWorkspaceViewProps & {
  lock: ReturnType<typeof useEditLock>;
  entryIsCurrent: () => boolean;
  draftPrefix: string;
  activeTab: EpisodePreparationTab;
  setActiveTab: (tab: EpisodePreparationTab) => EpisodeWorkspaceRoute;
  linkedSegment?: RundownSegment;
}> = ({
  episode,
  allGuests,
  allNews,
  currentUser,
  onUpdateRundown,
  onSaveEpisode,
  onBack,
  onOpenNews,
  onOpenRequests,
  route,
  linkedSegment,
  lock,
  entryIsCurrent,
  draftPrefix,
  scriptEditor,
  activeTab,
  setActiveTab,
}) => {
  const { isMidone } = useUiStyle();

  // What this user may change (mirrors the server's episodesPolicy).
  const can = (perm: string) => RbacService.hasPermission(currentUser, perm);
  const mayEditEpisode = can('episodes.edit');
  const mayEditRundown = mayEditEpisode || can('rundown.edit') || can('rundown.reorder');
  const mayEditQuestions = mayEditEpisode || can('rundown.presenter_teleprompter');

  const lockedByOther = lock.status === 'locked';
  const users = apiService.getUsers();
  const stations = stationsOf(apiService.getSettings());
  const staffStation = (userId?: string) => stations.find(station => station.id === users.find(user => user.id === userId)?.stationId)?.name;
  const lockStation = staffStation(lock.holder?.userId);
  const canEditEpisode = mayEditEpisode && !lockedByOther;
  const canEditRundown = mayEditRundown && !lockedByOther;
  const canEditQuestions = mayEditQuestions && !lockedByOther;

  // Script state (follows the server copy unless the user has unsaved edits)
  const [introScript, setIntroScript] = useState(episode.introScript || '');
  const loadedScriptRef = useRef(episode.introScript || '');
  const [introAiAssisted, setIntroAiAssisted] = useState(!!episode.introAiAssisted);
  const scriptDraft = useFormDraft(draftPrefix + ':script', mayEditEpisode, { introScript, introAiAssisted },
    value => { setIntroScript(value.introScript); setIntroAiAssisted(value.introAiAssisted || !!episode.introAiAssisted); },
    [], text => ({ introScript: text, introAiAssisted: !!episode.introAiAssisted }));
  const aiPending = episodeAiReviewPending(episode);
  const aiText = episodeAiText(episode);
  const [reviewVersion, setReviewVersion] = useState<number>();
  const [reviewBusy, setReviewBusy] = useState(false);
  const canReviewAi = canEditEpisode && lock.status === 'held' && !reviewBusy && !scriptDraft.dirty &&
    !dataStore.hasPendingWrite('episodes', episode.id);
  const reviewCurrent = () => entryIsCurrent() && !!reviewVersion && dataStore.confirmedRow('episodes', episode.id)?.v === reviewVersion;
  useEffect(() => { setReviewVersion(undefined); }, [episode.id, episode.updatedAt, currentUser.id, scriptDraft.dirty]);
  const confirmAiReview = async () => {
    if (!canReviewAi || !reviewCurrent()) return;
    setReviewBusy(true);
    try {
      await onSaveEpisode({ id: episode.id, aiReviewVersion: reviewVersion }, reviewCurrent);
    } finally { setReviewBusy(false); setReviewVersion(undefined); }
  };
  useUnsavedChangesGuard(mayEditEpisode && scriptDraft.dirty && !scriptDraft.error);
  const [undoScript, setUndoScript] = useState<string | null>(null);
  const changeScript = (next: string) => {
    setUndoScript(introScript);
    setIntroScript(next);
  };
  const changeAiScript = (next: string) => {
    setIntroAiAssisted(true);
    changeScript(next);
  };
  useEffect(() => {
    const incoming = episode.introScript || '';
    if (incoming !== loadedScriptRef.current && introScript === loadedScriptRef.current) {
      setIntroScript(incoming);
      setIntroAiAssisted(!!episode.introAiAssisted);
      loadedScriptRef.current = incoming;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episode.introScript]);
  const [copiedScript, setCopiedScript] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);
  const statusInfo = episodeStatusInfo(episode.status);

  const handleCopyScript = () => {
    if (!introScript) return;
    navigator.clipboard.writeText(introScript);
    setCopiedScript(true);
    setTimeout(() => setCopiedScript(false), 2000);
  };

  // Status updates
  const [, refreshPreparation] = useState(0);
  useEffect(() => dataStore.subscribe(event => {
    if (event.type === 'sync-status' || (event.type === 'data-changed' && event.collections.some(collection => ['requests', 'media', 'bookings', 'resources', 'onAir'].includes(collection)))) {
      refreshPreparation(revision => revision + 1);
    }
  }), []);
  const requests = apiService.getRequests();
  const readiness = episodeReadiness(episode, { requests, media: apiService.getMedia(), timeZone: apiService.getSettings().defaultTimezone });
  const timing = plannedRundownTiming(episode.rundown || [], episode.durationMinutes);
  const { knownSeconds, slotSeconds } = timing;
  const timingGap = slotSeconds ? knownSeconds - slotSeconds : 0;
  const outsideTolerance = !!slotSeconds && Math.abs(timingGap) > Math.max(60, slotSeconds * 0.05);
  const [showBlockers, setShowBlockers] = useState(false);
  const [segmentFocus, setSegmentFocus] = useState<{ route: EpisodeWorkspaceRoute; id: string; key: string; sequence: number }>();
  const focusSegment = segmentFocus?.route === route ? segmentFocus : undefined;
  const initialSegmentId = route.episodeSegmentId;
  useEffect(() => {
    if (initialSegmentId && linkedSegment) {
      setSegmentFocus({ route, id: initialSegmentId, key: 'link', sequence: Date.now() });
    }
  }, [route, initialSegmentId, !!linkedSegment]);
  const resolveBlocker = (blocker: typeof readiness.blockers[number]) => {
    if (blocker.key.startsWith('req:')) { onOpenRequests?.(blocker.segmentId); return; }
    const target = setActiveTab(blocker.key === 'guest' ? 'GUESTS' : blocker.key === 'questions' ? 'QUESTIONS' : 'RUNDOWN');
    setSegmentFocus({ route: target, id: blocker.segmentId, key: blocker.key, sequence: Date.now() });
  };
  useEffect(() => {
    if (!focusSegment || activeTab !== 'GUESTS') return;
    const segment = episode.rundown.find(s => s.id === focusSegment.id);
    const guestId = segmentGuests(segment)[0]?.guestId;
    const frame = requestAnimationFrame(() => {
      const target = guestId ? document.getElementById(`episode-guest-${guestId}`) : document.querySelector('[data-testid="episode-guests"]');
      target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      (target as HTMLElement | null)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusSegment, activeTab]);
  const [booking, setBooking] = useState<{ data: Partial<Booking>; studioOnly: boolean } | null>(null);
  const canBook = RbacService.hasPermission(currentUser, 'resources.book') || RbacService.hasPermission(currentUser, 'resources.manage');
  const canSeeBookings = canBook || RbacService.canOpenScreen(currentUser, 'bookings');
  const resources = canSeeBookings ? apiService.getResources() : [];
  const allBookings = canSeeBookings ? apiService.getBookings() : [];
  const studioBookings = episodeStudioBookings(episode.id, allBookings, resources);
  const studioSlot = episodeStudioSlot(episode, new Date(), stationTimeZone(apiService.getSettings().defaultTimezone));
  const settledSlots = studioBookings.filter(item => !dataStore.hasPendingWrite('bookings', item.id));
  const studioIds = [...new Set(studioBookings.map(item => item.resourceId))];
  const namedStudios = resources.filter(r => r.kind === 'STUDIO' && !r.deletedAt && r.name === episode.studioName
    && (!episode.stationId || !r.stationId || r.stationId === episode.stationId));
  const coverage = (namedStudios.length ? namedStudios.map(r => r.id) : studioIds)
    .map(id => ({ id, ...studioCoverage(id, studioSlot.scheduledStart, episode.durationMinutes, settledSlots, allBookings) }))
    .sort((a, b) => a.missingMinutes - b.missingMinutes)[0];
  const openBooking = (studioOnly: boolean) => {
    const studio = namedStudios.find(resource => resource.isActive !== false)
      || resources.find(resource => resource.kind === 'STUDIO' && resource.isActive !== false &&
        (!episode.stationId || !resource.stationId || resource.stationId === episode.stationId));
    const title = `${episode.programName} — ${episode.title}`;
    setBooking({ studioOnly, data: { resourceId: studioOnly ? studio?.id : undefined, title, start: studioSlot.from, end: studioSlot.to, link: { kind: 'episode', id: episode.id, title } } });
  };
  const guestCount = episodeGuestList(episode).length;
  const guestWait = readiness.blockers.some(blocker => blocker.key === 'guest');
  const openPreparationTab = (tab: EpisodePreparationTab) => {
    setActiveTab(tab);
    requestAnimationFrame(() => {
      const control = document.getElementById(`episode-tab-${tab}`);
      if (window.matchMedia('(max-width: 767px)').matches) {
        control?.closest('nav')?.scrollIntoView({ block: 'start' });
      }
      control?.focus({ preventScroll: true });
    });
  };
  const checkReadiness = () => {
    setActiveTab('RUNDOWN');
    setShowBlockers(true);
    requestAnimationFrame(() => document.getElementById('episode-readiness')?.focus());
  };
  const preparationSteps = [
    { label: 'الفكرة', detail: episode.brief?.idea ? 'موجز الفكرة مسجل' : 'راجع موجز الحلقة', action: () => openPreparationTab('PLAN') },
    { label: 'الإعداد', detail: `${(episode.topics || []).length} محور مدرج`, action: () => openPreparationTab('PLAN') },
    { label: 'الضيوف والحقوق', detail: guestCount ? 'راجع الحجوزات واستخدام المواد' : 'راجع ضيوف الحلقة واستخدام المواد', action: () => openPreparationTab('GUESTS') },
    { label: 'الفقرات', detail: `${readiness.total} فقرة في خطة البث`, action: () => openPreparationTab('RUNDOWN') },
    { label: 'المراجعة والجاهزية', detail: readiness.ready ? 'لا موانع للفقرات' : 'راجع نواقص الفقرات', action: checkReadiness },
    { label: 'البث والأرشفة', detail: episode.status === 'ARCHIVED' ? 'أُرشفت الحلقة' : episode.status === 'BROADCASTED' ? 'أُذيعت الحلقة' : episode.status === 'ON_AIR' ? 'على الهواء' : 'راجع تعليمات الإخراج قبل البث', action: () => openPreparationTab('NOTES') },
  ];

  const [savingStatus, setSavingStatus] = useState(false);
  const savingStatusRef = useRef(false);
  const handleUpdateStatus = async (newStatus: EpisodeStatus) => {
    if (!entryIsCurrent() || !canEditEpisode || lock.status === 'acquiring' || savingStatusRef.current) return;
    const version = dataStore.confirmedRow('episodes', episode.id)?.v;
    const reviewIsCurrent = () => entryIsCurrent() && dataStore.confirmedRow('episodes', episode.id)?.v === version;
    const approving = newStatus === 'READY_FOR_BROADCAST' && episode.status !== 'READY_FOR_BROADCAST';
    if (approving && !readiness.ready) {
      setShowBlockers(true);
      void alertDialog({ title: 'الحلقة غير جاهزة للبث', message:
        readiness.total === 0
          ? 'لا يمكن اعتماد حلقة بلا فقرات للبث.'
          : `لا يمكن اعتماد الحلقة للبث بعد. النواقص: ${countLabel(readiness.blockers.length, EP_NOUNS.item)}.\n\n` +
              readiness.blockers.slice(0, 6).map((b) => `• ${b.segmentTitle}: ${b.detail} (${departmentName(b.departmentId)})`).join('\n')
       });
      return;
    }
    const incompleteTiming = timing.missing > 0 || timing.slotSeconds === null;
    if (approving && (incompleteTiming || outsideTolerance)) {
      const timingWarning = incompleteTiming
        ? 'خطة الوقت غير مكتملة. ' + rundownTimingSummary(timing) + '.'
        : rundownTimingSummary(timing) + '.';
      if (!(await confirmDialog(timingWarning + '\n\nاعتماد الحلقة للبث رغم ذلك؟'))) return;
    }
    if (!reviewIsCurrent()) {
      if (entryIsCurrent()) void alertDialog('تغيّرت نسخة الحلقة. راجع آخر توقيت وحالة الجاهزية قبل الحفظ.');
      return;
    }
    savingStatusRef.current = true;
    setSavingStatus(true);
    try {
      await onSaveEpisode({ id: episode.id, status: newStatus }, reviewIsCurrent);
    } finally {
      savingStatusRef.current = false;
      setSavingStatus(false);
    }
  };

  const [savingScript, setSavingScript] = useState(false);
  const [scriptSaveState, setScriptSaveState] = useState<SaveState>('idle');
  const savingScriptRef = useRef(false);
  const canChangeScript = canEditEpisode && lock.status !== 'acquiring' && !savingScript;
  const scriptFeedback = saveFeedback(savingScript, scriptSaveState, introScript !== loadedScriptRef.current);
  const handleSaveIntroScript = async () => {
    if (savingScriptRef.current || !canChangeScript || !entryIsCurrent()) return;
    savingScriptRef.current = true;
    const savedText = introScript;
    setSavingScript(true);
    try {
      if (await onSaveEpisode({ id: episode.id, introScript: savedText, ...(introAiAssisted && { introAiAssisted: true }) }, entryIsCurrent)) {
        loadedScriptRef.current = savedText;
        scriptDraft.clearDraft();
        setScriptSaveState('saved');
      } else {
        setScriptSaveState('failed');
      }
    } catch {
      setScriptSaveState('failed');
    } finally { savingScriptRef.current = false; setSavingScript(false); }
  };

  const readinessPanel = (
      <section id="episode-readiness" data-midone-prep-section tabIndex={-1} aria-label="قائمة تحضير الحلقة" className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-600">
        <h2 className="text-sm font-bold text-slate-900 mb-3">قائمة تحضير الحلقة</h2>
        <ul className="divide-y divide-slate-200 text-sm">
        <li className="py-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-800">
              {readiness.total === 0
                ? 'جاهزية مواد الفقرات: لا فقرات مضافة بعد'
                : `جاهزية مواد الفقرات: ${readiness.readySegments} من ${countLabel(readiness.total, EP_NOUNS.segment)} جاهزة`}
            </h3>
            <p className="text-2xs text-slate-500 mt-0.5">
              {readiness.ready
                ? 'كل الأقسام سلّمت المواد المطلوبة.'
                : readiness.total === 0
                ? 'أضف فقرات الرانداون أولاً.'
                : `بانتظار التحرير أو المونتاج أو الأقسام الأخرى: ${countLabel(readiness.blockers.length, EP_NOUNS.item)}.`}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="h-2 w-28 max-w-full rounded-full bg-slate-200 overflow-hidden" aria-hidden>
              <div className={`h-full ${readiness.ready ? 'bg-emerald-500' : 'bg-amber-500'}`} style={{ width: `${readiness.total ? (readiness.readySegments / readiness.total) * 100 : 0}%` }} />
            </div>
            {readiness.blockers.length > 0 && (
              <button type="button" onClick={() => setShowBlockers((v) => !v)} aria-expanded={showBlockers} className="min-h-11 text-xs font-bold text-blue-700 hover:underline">
                {showBlockers ? 'إخفاء النواقص' : 'عرض النواقص'}
              </button>
            )}
          </div>
        </div>
        {showBlockers && readiness.blockers.length > 0 && (
          <ul className="mt-3 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-1 gap-1.5 text-xs">
            {readiness.blockers.map((b, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2 p-2 rounded-lg bg-amber-50/70 border border-amber-200">
                <span className="font-bold text-slate-800 break-words min-w-0">{b.segmentTitle}</span>
                <span className="text-amber-800">{b.detail}</span>
                <span className="text-xs text-slate-600">المسؤول: {departmentName(b.departmentId)}{requests.filter(r => !r.deletedAt && requestMatchesEpisodeSegment(r.link, episode.id, b.segmentId) && r.departmentId === b.departmentId && ['OPEN', 'ACCEPTED'].includes(r.status)).map(r => [r.assigneeName || r.addressedToName, staffStation(r.assigneeId || r.addressedToId)].filter(Boolean).join(' · ')).filter(Boolean).filter((name, i, all) => all.indexOf(name) === i).map(name => `، ${name}`).join('')}</span>
                <button type="button" aria-label={`معالجة النقص: ${b.segmentTitle} - ${b.label}`} onClick={() => resolveBlocker(b)} className="min-h-11 ms-auto px-3 text-blue-700 font-semibold hover:underline">معالجة النقص</button>
              </li>
            ))}
          </ul>
        )}
        </li>
        <EpisodeEditorialReview episode={episode} onOpen={openPreparationTab} />
        <li className="py-2 flex flex-wrap items-center justify-between gap-x-3">
          <div className={isMidone ? "min-w-0 flex-1" : undefined}>
            <h3 className="font-bold text-slate-800">خطة الوقت</h3>
            {isMidone && !!timing.slotSeconds && timing.knownSeconds > 0 && <div className="mt-1.5 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs">
                <span className="text-slate-600">المدد المدخلة من مدة الحلقة</span>
                <span className="font-semibold tabular-nums text-slate-800">{minutesOf(timing.knownSeconds, timing.slotSeconds)}</span>
              </div>
              <div role="meter" aria-label="المدد المدخلة من مدة الحلقة" aria-valuemin={0} aria-valuemax={timing.slotSeconds}
                aria-valuenow={Math.min(timing.knownSeconds, timing.slotSeconds)} aria-valuetext={rundownTimingSummary(timing)}
                className="flex h-2 min-w-0 overflow-hidden rounded-full bg-slate-200">
                <div aria-hidden="true" className={timing.knownSeconds > timing.slotSeconds || timing.missing ? 'bg-amber-500' : 'bg-blue-600'}
                  style={{ width: `${Math.min(100, timing.knownSeconds / timing.slotSeconds * 100)}%` }} />
              </div>
            </div>}
            <p className="text-xs text-slate-600">{rundownTimingSummary(timing)}</p>
          </div>
          <button type="button" onClick={() => openPreparationTab('RUNDOWN')} className="min-h-11 text-xs font-bold text-blue-700 hover:underline">مراجعة الرانداون</button>
        </li>
        <li className="py-2 flex flex-wrap items-center justify-between gap-x-3">
          <div className="min-w-0">
            <h3 className="font-bold text-slate-800">الضيوف</h3>
            <p className="text-xs text-slate-600">{!guestCount ? 'لا يوجد ضيوف مدرجون' : guestWait || readiness.warnings.length ? 'توجد حجوزات أو تجهيزات تحتاج متابعة' : 'لا توجد متابعة معلّقة للضيوف'}</p>
            {readiness.warnings.length > 0 && <ul className="mt-1 space-y-1 text-xs text-amber-800 break-words">{readiness.warnings.map((warning, index) => <li key={index}>{warning.guestName}: {warning.detail}</li>)}</ul>}
          </div>
          <button type="button" onClick={() => openPreparationTab('GUESTS')} className="min-h-11 text-xs font-bold text-blue-700 hover:underline">متابعة الضيوف</button>
        </li>
        <li className="py-2 flex flex-wrap items-center justify-between gap-x-3">
          <div className="min-w-0">
            <h3 className="font-bold text-slate-800">حجز الاستوديو</h3>
            {coverage && coverage.missingMinutes > 0 && <p role="status" className="text-xs font-semibold text-amber-800">
              {resources.find(r => r.id === coverage.id)?.name} · ينقص الحجز {coverage.missingMinutes} دقيقة من الحلقة.
              {coverage.conflict && ' يتعارض التمديد مع حجز آخر.'}
            </p>}
            {!canSeeBookings ? <p className="text-xs text-slate-600">تحتاج صلاحية عرض الحجوزات.</p> : studioBookings.length === 0 ? <p className="text-xs text-slate-600">لا يوجد حجز استوديو مرتبط بالحلقة.</p> : (
              <ul className="mt-1 space-y-1 text-xs text-slate-600">
                {studioBookings.map(item => {
                  const owner = apiService.getUsers().find(user => user.id === (item.assigneeId || item.bookedById))?.fullName || item.bookedByName;
                  const canEditBooking = canBook && (RbacService.hasPermission(currentUser, 'resources.manage') || item.bookedById === currentUser.id);
                  const extension = coverage?.extension;
                  return (
                    <li key={item.id} className="flex flex-wrap items-center gap-x-2 break-words">
                      <span>{resources.find(resource => resource.id === item.resourceId)?.name} · {new Date(item.start).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' })} · {dataStore.hasPendingWrite('bookings', item.id) ? 'بانتظار تأكيد الخادم' : bookingStatusOf(item.status).name}{owner ? ` · ${owner}` : ''}</span>
                      {canEditBooking && <button type="button" className="min-h-11 font-bold text-blue-700 hover:underline" onClick={() => setBooking({ data: item, studioOnly: true })}>تعديل حجز الاستديو</button>}
                      {canEditBooking && extension?.id === item.id && <button type="button" className="min-h-11 font-bold text-blue-700 hover:underline"
                        onClick={() => setBooking({ data: extension, studioOnly: true })}>مراجعة تمديد الحجز</button>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {canBook && <button type="button" onClick={() => openBooking(true)} className="min-h-11 inline-flex items-center gap-1.5 text-xs font-bold text-blue-700 hover:underline"><CalendarPlus className="w-4 h-4" />حجز استوديو</button>}
        </li>
        </ul>
      </section>
  );

  return (
    <div className="space-y-6" data-midone-preparation={activeTab !== 'RUNDOWN' && episode.status !== 'ON_AIR' ? true : undefined}>
      {/* Contextual Navigation Breadcrumbs */}
      <div className="hidden sm:block">
      <Breadcrumbs
        items={[
          { label: 'دليل الحلقات', onClick: onBack },
          {
            label: episode.programName,
            onClick: episode.programId ? () => navigateTo.emit(`/programs/${encodeURIComponent(episode.programId)}`) : undefined,
          },
          { label: `حلقة ${episode.episodeNumber}` },
        ]}
        statusBadge={{
          label: statusInfo.label,
          variant: statusInfo.variant === 'purple' || statusInfo.variant === 'info' ? 'primary' : statusInfo.variant,
        }}
        onBack={onBack}
        backLabel="العودة للحلقات"
      />
      </div>

      {lock.holder?.revokedAt && <EditLeaseNotice lease={lock} />}
      {lockedByOther && lock.holder && !lock.holder?.revokedAt && (
        <div role="alert" className="bg-amber-50 border border-amber-300 p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-amber-900">
          <div className="flex items-center gap-2.5">
            <Lock className="w-5 h-5 text-amber-700 shrink-0" />
            <div>
              <strong className="text-xs font-bold block">هذه الحلقة قيد التحرير الآن لدى {lock.holder.userName}{lockStation && ` · ${lockStation}`}</strong>
              <span className="text-2xs text-amber-700">يمكنك المتابعة للقراءة فقط، وستُتاح الكتابة تلقائياً عند إغلاقه لمساحة العمل.</span>
            </div>
          </div>
          {can('rundown.lock_override') && (
            <button
              type="button"
              onClick={async () => {
                if ((await confirmDialog(`سيفقد ${lock.holder?.userName} أي تعديلات غير محفوظة. تولي تحرير الحلقة؟`))) void lock.takeOver();
              }}
              className="px-3 py-1.5 bg-amber-700 hover:bg-amber-800 text-white rounded-lg text-xs font-bold"
            >
              تولي التحرير
            </button>
          )}
        </div>
      )}

      {/* Top Episode Banner */}
      <div className={isMidone
        ? 'rounded-xl border border-slate-200 border-s-4 border-s-blue-600 bg-white p-4 shadow-2xs space-y-4'
        : 'border-b border-slate-200 pb-4 space-y-4'}>
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onBack}
              className="sm:hidden min-h-11 min-w-11 inline-flex items-center justify-center shrink-0 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-xl transition-colors"
              aria-label="العودة للحلقات"
              title="العودة للحلقات"
            >
              <ArrowRight className="w-5 h-5" aria-hidden />
            </button>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                {episode.programId ? (
                  <button
                    type="button"
                    onClick={() => navigateTo.emit(`/programs/${encodeURIComponent(episode.programId)}`)}
                    className="text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 px-2.5 py-0.5 rounded-md"
                  >
                    {episode.programName}
                  </button>
                ) : (
                  <span className="text-xs font-bold text-blue-700 bg-blue-50 px-2.5 py-0.5 rounded-md">
                    {episode.programName}
                  </span>
                )}
                <span className="text-xs text-slate-500 tabular-nums">
                  حلقة {episode.episodeNumber} · الموسم {episode.seasonNumber}
                </span>
                {episode.editorialFlagId && <Badge variant="purple" size="sm" className="max-w-full whitespace-normal! wrap-anywhere">{storyFlagName(apiService.getSettings(), episode.editorialFlagId)}</Badge>}
              </div>
              <h1 className="text-lg sm:text-xl font-bold text-slate-800 mt-1 break-words">
                {episode.title}
              </h1>
            </div>
          </div>

          {/* Episode Live Status Controller */}
          <div className="flex flex-wrap items-center gap-2 self-start md:self-center">
            {RbacService.canOpenScreen(currentUser, 'on-air') && (
              <button
                type="button"
                onClick={() => navigateTo.emit(`/on-air/${encodeURIComponent(episode.id)}`)}
                className={`min-h-11 inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-bold ${episode.status === 'ON_AIR' ? 'bg-red-600 hover:bg-red-700 text-white' : 'border border-slate-300 bg-white hover:bg-slate-50 text-slate-700'}`}
              >
                <Radio className="w-4 h-4" aria-hidden="true" />
                وضع الهواء
              </button>
            )}
            <a
              href={apiService.getMosExportUrl(episode.id)}
              download
              className="min-h-11 inline-flex items-center gap-1.5 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700"
              title="تصدير الرانداون بصيغة MOS XML"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              MOS
            </a>
            {mayEditEpisode && (
              <button
                type="button"
                onClick={() => setEditingDetails(true)}
                disabled={!canEditEpisode || lock.status === 'acquiring'}
                title={lockedByOther ? `الحلقة قيد التحرير لدى ${lock.holder?.userName || 'زميل آخر'}` : 'تعديل العنوان والرقم وموعد البث والطاقم'}
                className="min-h-11 inline-flex items-center gap-1.5 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 disabled:opacity-50"
              >
                <Edit2 className="w-4 h-4" />
                تعديل بيانات الحلقة
              </button>
            )}
            {canBook && <button type="button" onClick={() => openBooking(false)} className="min-h-11 inline-flex items-center gap-1.5 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700"><CalendarPlus className="w-4 h-4" />حجز مورد</button>}
            <ExportMenu
              items={[
                { id: 'file', label: 'ملف الحلقة الكامل', hint: 'الملخص والرانداون حسب المحاور والضيوف والأسئلة', build: () => episodeFileDoc(episode, allGuests, docContext()) },
                { id: 'preparation', label: 'نص إعداد الحلقة', hint: 'المحاور ونصوص الفقرات والأسئلة وملاحظات الفريق', build: () => episodePreparationDoc(episode, docContext()) },
                { id: 'autocue', label: 'نص الأوتوكيو', hint: 'نصوص الفقرات بترتيب الرانداون', build: () => autocueDoc(episode.title, episode.rundown || episode.rundownSegments || [], docContext()) },
                { id: 'rundown', label: 'رانداون الحلقة', hint: 'للمخرج والكنترول', build: () => episodeRundownDoc(episode, docContext()) },
                { id: 'presenter', label: 'ورقة المذيع', hint: 'المقدمة ونصوص الفقرات والأسئلة', build: () => presenterSheetDoc(episode, docContext()) },
                { id: 'guests', label: 'ورقة الضيوف والشارات', hint: 'الحجز والهواتف ونصوص الشارات', build: () => guestSheetDoc(episode, allGuests, docContext()) },
              ]}
            />
            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-slate-500 font-semibold">حالة الحلقة:</span>
              <select
                aria-label="حالة الحلقة"
                value={episode.status}
                onChange={(e) => handleUpdateStatus(e.target.value as EpisodeStatus)}
                aria-busy={savingStatus}
                disabled={!canEditEpisode || lock.status === 'acquiring' || savingStatus}
                className="min-h-11 px-3 border border-slate-300 rounded-lg text-xs font-bold bg-white focus:ring-2 focus:ring-blue-500"
              >
                {EPISODE_STATUS_INFO.map((s) => (
                  <option key={s.id} value={s.id} disabled={aiPending && ['READY_FOR_BROADCAST', 'ON_AIR'].includes(s.id)}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {episode.aiAssisted && <AiReviewBadge item={episode} />}
        {aiPending && <details className="rounded-xl border border-amber-300 p-3 text-sm">
          <summary className="cursor-pointer font-bold">مراجعة النصوص المحفوظة قبل البث</summary>
          <div className="mt-3 space-y-3">
            {aiText.intro && <p dir="auto" className="whitespace-pre-wrap break-words">{aiText.intro}</p>}
            {aiText.questions.map(q => <div className="break-words" key={q.id}>
              <strong>{q.topic} {q.guest}</strong><p dir="auto">{q.text}</p>{q.notes && <p dir="auto">{q.notes}</p>}
            </div>)}
            {canEditEpisode && <>
              <AiReviewCheck checked={!!reviewVersion} disabled={!canReviewAi}
                onChange={checked => setReviewVersion(checked ? dataStore.confirmedRow('episodes', episode.id)?.v : undefined)} />
              <button type="button" disabled={!canReviewAi || !reviewVersion} onClick={() => void confirmAiReview()}
                className="min-h-11 rounded-lg bg-blue-700 px-3 font-semibold text-white disabled:opacity-50">تسجيل الإقرار</button>
            </>}
          </div>
        </details>}
        <div className="max-w-lg"><WorkFocusRecordLinks kind="episodes" recordId={episode.id} /></div>

        {editingDetails && (
          <EpisodeDetailsEditor
            episode={episode}
            episodes={apiService.getEpisodes()}
            currentUser={currentUser}
            onClose={() => setEditingDetails(false)}
            onSaveEpisode={onSaveEpisode}
            lock={{ status: lock.status, holderName: lock.holder?.userName }}
          />
        )}
        {booking && <BookingForm isOpen confirmOnSave reconfirmOnReschedule={booking.studioOnly} resourceKind={booking.studioOnly ? 'STUDIO' : undefined} onClose={() => setBooking(null)} currentUser={currentUser} users={apiService.getUsers()} booking={booking.data} />}

        {/* Episode Info Bar */}
        <div className="flex flex-wrap items-center gap-4 sm:gap-8 pt-3 border-t border-slate-100 text-xs text-slate-600">
          <div className="flex items-center gap-1.5">
            <Clock className="w-4 h-4 text-slate-500" />
            <span>موعد البث:</span>
            <strong className="text-slate-800 tabular-nums">
              {arabicDate(episode.broadcastDate)} ({episode.startTime} - {episode.endTime})
            </strong>
          </div>
          <div className="flex items-center gap-1.5">
            <Tv className="w-4 h-4 text-slate-500" />
            <span>الاستوديو:</span>
            <strong className="text-slate-800">{episode.studioName}</strong>
          </div>
          <div className="flex items-center gap-1.5">
            <span>المقدم:</span>
            <strong className="text-slate-800">{episode.presenterName}</strong>
          </div>
          <div className="flex items-center gap-1.5">
            <span>المنتج:</span>
            <strong className="text-slate-800">{episode.producerName}</strong>
          </div>
        </div>
      </div>

      {initialSegmentId && !linkedSegment && <p role="status" className="text-sm text-slate-600">الفقرة المطلوبة غير متاحة؛ يمكنك متابعة العمل من الحلقة.</p>}
      <EpisodePreparationNav active={activeTab} episode={episode} guests={guestCount}
        notes={apiService.getComments({ kind: 'episode', id: episode.id }).length} onChange={openPreparationTab} />

      {isMidone && !!timing.slotSeconds && (() => {
        const deltaSeconds = timing.slotSeconds - timing.knownSeconds;
        const absDelta = Math.abs(deltaSeconds);
        const deltaLabel = `${deltaSeconds >= 0 ? '+' : '-'}${String(Math.floor(absDelta / 60)).padStart(2, '0')}:${String(absDelta % 60).padStart(2, '0')}`;
        const fillPct = Math.min(100, Math.round((timing.knownSeconds / timing.slotSeconds) * 100));
        const overOrMissing = timing.knownSeconds > timing.slotSeconds || !timing.gap;
        return (
          <section aria-label="ميزانية زمن الحلقة" className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 shadow-2xs">
            <div className="flex items-center gap-2 shrink-0">
              <Clock className="size-4 text-blue-700" aria-hidden="true" />
              <span className="text-xs font-bold text-slate-800">ميزانية زمن الحلقة</span>
            </div>
            <div role="meter" aria-label="تقدّم زمن فقرات الحلقة" aria-valuemin={0} aria-valuemax={timing.slotSeconds}
              aria-valuenow={Math.min(timing.knownSeconds, timing.slotSeconds)} aria-valuetext={rundownTimingSummary(timing)}
              className="h-2.5 min-w-24 flex-1 overflow-hidden rounded-full bg-slate-100">
              <div aria-hidden="true" className={`h-full rounded-full transition-all ${overOrMissing ? 'bg-amber-500' : 'bg-blue-600'}`}
                style={{ width: `${fillPct}%` }} />
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <span className="font-mono text-xs font-semibold tabular-nums text-slate-800">{minutesOf(timing.knownSeconds, timing.slotSeconds)}</span>
              <span className={`rounded-md border px-2 py-0.5 font-mono text-2xs font-bold tabular-nums ${overOrMissing ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-blue-200 bg-blue-50 text-blue-800'}`}>
                {timing.gap ? <span>{deltaSeconds === 0 ? 'مطابق للمدة' : deltaSeconds > 0 ? 'المتبقي' : 'التجاوز'} <bdi dir="ltr">{deltaLabel}</bdi></span> : <span>الفرق غير محسوم</span>}
              </span>
            </div>
          </section>
        );
      })()}

      {activeTab === 'NOTES' && (
        <div className="midone-episode-notes bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs">
          <CommentThread target={{ kind: 'episode', id: episode.id, title: `${episode.programName} — ${episode.title}` }} currentUser={currentUser} />
        </div>
      )}

      {activeTab === 'RUNDOWN' && (
        <div className="grid min-w-0 items-start gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(14rem,1fr)]">
          <div className="min-w-0 xl:order-2">{readinessPanel}</div>
          <div className="min-w-0">
            <RundownTable
              userId={currentUser.id}
              segments={episode.rundown || []}
              plannedDurationMinutes={episode.durationMinutes}
              onUpdateRundown={onUpdateRundown}
              timingReview={(mayEditEpisode || can('rundown.edit')) && (
                <EpisodeTimingReview episodeId={episode.id} userId={currentUser.id}
                  entryIsCurrent={entryIsCurrent} canReview={lock.status === 'held'} />
              )}
              guests={allGuests}
              newsList={allNews}
              defaultPresenter={episode.presenterName}
              canEdit={canEditRundown}
              episodeId={episode.id}
              topics={episode.topics || []}
              focusSegment={focusSegment}
            />
          </div>
        </div>
      )}

      {activeTab === 'QUESTIONS' && <EpisodeQuestionsPanel episode={episode} canEdit={canEditQuestions} canImport={mayEditEpisode && lock.status === 'held'}
        userId={currentUser.id} entryIsCurrent={entryIsCurrent} onSaveEpisode={onSaveEpisode} focusSegment={focusSegment} />}

      {activeTab === 'GUESTS' && (
        <EpisodeGuestsPanel
          episode={episode}
          allGuests={allGuests}
          currentUser={currentUser}
          canEditEpisode={canEditEpisode}
          canEditRundown={canEditRundown}
          onSaveEpisode={onSaveEpisode}
          onUpdateRundown={onUpdateRundown}
        />
      )}

      {/* TAB 4: SCRIPT & AUTOCUE */}
      {activeTab === 'SCRIPT' && (
        <div className="midone-episode-script bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-slate-100 pb-3 gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-800">
                سكريبت المقدمة الترحيبية
              </h3>
              <p className="text-xs text-slate-500">
                النص الكامل لقراءة المذيع في افتتاحية الحلقة على شاشة الأوتوكيو
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {introScript.trim() && <ExportMenu label="طباعة المقدمة" items={[{
                id: 'intro', label: 'مقدمة الحلقة',
                build: () => episodeIntroDoc(episode.title, introScript, introScript !== loadedScriptRef.current, docContext()),
              }]} />}
              {introScript && (
                <button
                  type="button"
                  onClick={handleCopyScript}
                  className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all"
                  title="نسخ السكريبت"
                >
                  {copiedScript ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-700" />
                      <span className="text-emerald-700">تم النسخ</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      <span>نسخ النص</span>
                    </>
                  )}
                </button>
              )}
              {introScript && (
                <button
                  type="button"
                  disabled={!canChangeScript}
                  onClick={() => changeScript('')}
                  className="flex items-center gap-1 px-3 py-2 bg-slate-50 hover:bg-rose-50 text-slate-500 hover:text-rose-600 rounded-xl text-xs font-bold transition-all"
                  title="مسح النص"
                >
                  <X className="w-4 h-4" />
                  <span>مسح</span>
                </button>
              )}
            </div>
          </div>

          <PronunciationPanel notes={matchingPronunciations(introScript, apiService.getPronunciationTerms())} />
          {canEditEpisode && undoScript !== null && (
            <button type="button" disabled={!canChangeScript} onClick={() => { setIntroScript(undoScript); setUndoScript(null); }}
              className="min-h-11 px-3 text-sm text-blue-700 font-semibold">
              تراجع عن تعديل النص
            </button>
          )}

          {/* Quick Script Presets */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-2xs font-bold text-slate-500 ml-1">قوالب جاهزة:</span>
            {[
              {
                label: 'نشرة الأخبار الرئيسية',
                text: `أهلاً بكم مشاهدينا الكرام في هذه النشرة الإخبارية الرئيسية من برنامج ${episode.programName}، نسلط الضوء الليلة على أبرز الملفات والتطورات السياسية والاقتصادية على الساحتين الإقليمية والدولية. نبدأ معكم بأبرز العناوين...`,
              },
              {
                label: 'تغطية خاصة وعاجلة',
                text: `مشاهدونا الأعزاء، نرحب بكم في هذه التغطية المباشرة والمفتوحة لمواكبة التطورات المتسارعة، حيث نتابع مع شبكة مراسلينا وضيوفنا تفاصيل المشهد والقرارات الحاسمة الصادرة للتو...`,
              },
              {
                label: 'برنامج حواري مسائي',
                text: `مساء الخير وأهلاً بكم في حلقة جديدة من ${episode.programName}. ملفات ساخنة وقراءة في كواليس الأحداث نناقشها الليلة مع ضيوفنا في الاستوديو وعبر الأقمار الصناعية...`,
              },
            ].map((preset) => (
              <button
                key={preset.label}
                type="button"
                disabled={!canChangeScript}
                onClick={() => changeScript(introScript ? `${introScript}\n\n${preset.text}` : preset.text)}
                title={`إضافة ${preset.label} إلى النص`}
                className="text-2xs bg-slate-100 hover:bg-blue-50 text-slate-600 hover:text-blue-700 px-2.5 py-1 rounded-lg transition-colors font-medium"
              >
                +{preset.label}
              </button>
            ))}
          </div>

          {scriptEditor && mayEditEpisode && dataStore.moduleAvailability(currentUser.id, 'aiWorkspace') === true && (
            <EpisodeScriptInsertion editor={scriptEditor} episode={episode} user={currentUser}
              entryIsCurrent={entryIsCurrent} editable={canChangeScript && lock.status === 'held'}
              script={introScript} savedScript={loadedScriptRef.current} onChange={changeAiScript} />
          )}
          <LongTextField
            id="intro-script-textarea"
            name="مقدمة الحلقة"
            sizeKey="anchor-script"
            label="نص مقدمة الحلقة للمذيع"
            fieldTools={<EpisodeScriptTools episode={episode} user={currentUser} entryIsCurrent={entryIsCurrent}
              editable={canChangeScript && lock.status === 'held'} script={introScript}
              savedScript={loadedScriptRef.current} onChange={changeScript} onAiChange={changeAiScript} />}
            rows={10}
            value={introScript}
            readOnly={!canChangeScript}
            onChange={(e) => setIntroScript(e.target.value)}
            onKeyDown={event => {
              if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.nativeEvent.isComposing || event.key.toLowerCase() !== 's') return;
              event.preventDefault();
              if (!event.repeat) void handleSaveIntroScript();
            }}
            placeholder="أهلاً بكم مشاهدينا الكرام في حلقة جديدة ومباشرة من برنامج..."
            className="min-h-0 p-4 bg-white border border-slate-300 rounded-xl text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            footer={<div className="contents [[aria-modal=true]_&]:block [[aria-modal=true]_&]:shrink-0 [[aria-modal=true]_&]:space-y-1">
              <div className="hidden [[aria-modal=true]_&]:block"><EditLeaseNotice lease={lock} /></div>
              <DraftStatus draft={scriptDraft} />
              <details className="hidden [[aria-modal=true]_&]:block text-xs text-slate-700">
                <summary className="min-h-11 cursor-pointer py-3 font-semibold text-blue-700">مساعدة الكتابة</summary>
                <p className="pb-2">اضغط <kbd dir="ltr">Esc</kbd> لإنهاء ملء الشاشة.
                  {canEditEpisode && <> استخدم زر الحفظ أو <kbd dir="ltr">Ctrl+S</kbd> أو <kbd dir="ltr">⌘+S</kbd> أثناء الكتابة.</>}
                </p>
              </details>
              {canEditEpisode && <FormSaveBar statusLabel="حالة حفظ السكريبت" status={scriptFeedback}
                error={scriptSaveState === 'failed' && !savingScript ? scriptFeedback : undefined}>
                <button type="button" onClick={handleSaveIntroScript} disabled={!canChangeScript}
                  className="min-h-11 flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs disabled:opacity-50">
                  <Save className="w-4 h-4" />
                  {savingScript ? 'جارٍ حفظ السكريبت...' : scriptSaveState === 'failed' ? 'إعادة محاولة حفظ السكريبت' : 'حفظ السكريبت'}
                </button>
              </FormSaveBar>}
            </div>}
          />

          <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between text-xs text-slate-500">
            <span>الكلمات: <strong>{introScript.split(/\s+/).filter(Boolean).length}</strong></span>
            <span>الزمن التقديري للإلقاء: <strong>{Math.ceil(introScript.split(/\s+/).filter(Boolean).length / 2.5)} ثانية</strong></span>
          </div>
        </div>
      )}

      <React.Suspense fallback={null}>
        <EpisodeAttachments key={episode.id} type="episodes" recordId={episode.id} />
      </React.Suspense>
      <details data-episode-steps className="rounded-xl border border-slate-200 bg-white px-3">
        <summary className="min-h-11 py-2.5 cursor-pointer text-sm font-bold text-slate-900">مراحل الحلقة <span className="ms-2 text-xs font-semibold text-slate-700">{statusInfo.label}</span></summary>
        <p className="text-xs text-slate-700 mb-1">المنتج المسؤول {episode.producerName || 'غير مسند'}{episode.broadcastDate ? ` · موعد البث ${arabicDate(episode.broadcastDate)} ${episode.startTime || ''}` : ''}</p>
        <ol className="divide-y divide-slate-200">
          {preparationSteps.map(step => <li key={step.label} className="flex flex-wrap items-center gap-x-3">
            <button type="button" onClick={step.action} className="min-h-11 text-sm font-semibold text-blue-700 hover:underline">{step.label}</button>
            <span className="text-xs text-slate-700">{step.detail}</span>
          </li>)}
        </ol>
      </details>
      {activeTab !== 'RUNDOWN' && readinessPanel}

      <div className="space-y-2">
        <ProductionAssignmentForm target={{ kind: 'EPISODE', id: episode.id, title: episode.title, segments: episode.rundown || episode.rundownSegments }} />
        <ProductionFollowUp entityId={episode.id} kind="EPISODE" user={currentUser} />
      </div>

      {activeTab === 'PLAN' && (
        <EpisodePlanner
          draftPrefix={draftPrefix}
          episode={episode}
          allGuests={allGuests}
          allNews={allNews}
          currentUser={currentUser}
          canEditEpisode={canEditEpisode}
          canEditRundown={canEditRundown}
          onSaveEpisode={onSaveEpisode}
          onUpdateRundown={onUpdateRundown}
          onOpenNews={onOpenNews}
        />
      )}

    </div>
  );
};

const EpisodeAttachments = React.lazy(() => import('../components/archive/MediaArchive').then(module => ({ default: module.ArchiveAttachments })));
