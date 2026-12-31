import { UserNameSelect } from '../components/common/UserNameSelect';
import { GregorianDateField } from '../components/common/GregorianDateReadback';
import { downloadApprovedOgrafPackage } from '../services/ografPackage';
import { OgrafRundownSummary, useOgrafNames } from '../components/bulletins/OgrafRundownSummary';
import { linkedGraphicVideos } from '../components/bulletins/ografInstanceDraft';
import { OgrafReadinessPanel } from '../components/bulletins/OgrafReadinessPanel';
import { storyGraphicsStatus } from '../components/bulletins/ografRundownReadiness';
import { assignedWorkOnly } from '../shared/assignedWork';
import { OgrafBundleExport } from '../components/bulletins/OgrafBundleExport';
import { OgrafControlDownloads } from '../components/bulletins/OgrafControlDownloads';
import { AiReviewBadge } from '../components/editor/AiHumanReview';
import { WireStoryDraftModal } from '../components/news/WireStoryDraftModal';
import { TableColumnFilter } from '../components/common/TableColumnFilter';
import { StoryClipLink } from '../components/bulletins/StoryClipLink';
import { RowHighlightToggle, useRowHighlight } from '../components/common/RowHighlightToggle';
import { SizedTable, TableSizeGrip } from '../components/common/SizedTable';
import { useEditLock } from '../hooks/useNewsEditLock';
import { EditLeaseNotice } from '../components/common/EditLeaseNotice';
import { arabicDate } from '../shared/dates';
import { evaluateBulletinReadiness, RUNDOWN_TOLERANCE_SECONDS, stationClock, storyPresenter, timingDelta } from '../shared/bulletinReadiness';
import { storySignals } from '../shared/rundownReadiness';
import { RundownSignals } from '../components/rundown/RundownSignals';
import { usePresenterPaces } from '../hooks/usePresenterPaces';
import { presenterKey } from '../shared/presenterTiming';
import { AR, countLabel } from '../shared/arabicPlural';
import { stationTimeZone } from '../shared/dates';
import { stationsOf } from '../shared/stations';
import { ReadinessPanel } from '../components/bulletins/ReadinessPanel';
import { WorkspaceAssistant } from '../components/workspace/WorkspaceAssistant';
import { ProductionFollowUp } from '../components/common/ProductionFollowUp';
import { AssignmentForm } from '../components/bulletins/AssignmentForm';
import { WorkFocusRecordLinks } from '../components/workFocus/WorkFocusRecordLinks';
import { PULLABLE_NEWS, pullNewsIntoBulletin } from '../services/newsRundown';
import { hasNewsGraphics } from '../services/newsRundownGraphics';
import { appLocale, zoneOptions } from '../shared/dateFormat';
import { confirmDialog, promptDialog } from '../services/dialogs';
import { BulletinApprovalBreakdown } from '../components/bulletins/BulletinApprovalBreakdown';
import { BulkApprovalFeedback, SelectApprovalRows } from '../components/bulletins/BulkApprovalFeedback';
import { approvalLabels, type ApprovalScope, approvalUnavailable, useRundownApproval } from '../components/bulletins/useRundownApproval';
import { isLockActive } from '../shared/collections';
import { ApprovalChainEditor } from '../components/bulletins/ApprovalChainEditor';
import { embargoLabel, isUnderEmbargo } from '../shared/newsWorkflow';
import { matchesQuery } from '../shared/search';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useUnsavedChangesGuard } from '../hooks/useUnsavedChangesGuard';
import { dataStore } from '../services/dataStore';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  CircleSlash,
  Ellipsis,
  SlidersHorizontal,
  Download,
  EyeOff,
  FileInput,
  Film,
  ListChecks,
  ListPlus,
  Plus,
  Radio,
  Rss,
  Save,
  Settings2,
  Sparkles,
  Trash2,
  Type,
  Copy,
} from 'lucide-react';
import type { RundownSegment, User } from '../types';
import { apiService } from '../services/api';
import { saveConfirmedBulletinFormat } from '../services/bulletinFormatSave';
import { newId } from '../shared/ids';
import { navigateTo } from '../services/uiEvents';
import { copyFilters, copyMatches, copyProgress, requestsForBulletin, type CopyFilter } from '../shared/montageRequests';
import { ProductionNameField } from '../components/common/ProductionNameField';
import { RbacService } from '../services/rbacService';
import { editorialDefaults } from '../shared/editorialDefaults';
import { useLiveData } from '../hooks/useLiveData';
import { useCollection } from '../hooks/useCollection';
import { Modal } from '../components/common/Modal';
import { FormPage } from '../components/common/FormPage';
import { TeleprompterModal } from '../components/rundown/TeleprompterModal';
import { approvedStory, narration, presenterCue, reviewed, visible as readerVisible, type ReaderVisibility } from '../shared/prompterCopy';
import { StoryEditor } from '../components/bulletins/StoryEditor';
import { BulletinAirStrip, followBulletinAir, StoryAirBadge } from '../components/bulletins/BulletinAirStrip';
import { useAirConnection } from '../hooks/useAirConnection';
import { ExportMenu, docContext } from '../components/common/ExportMenu';
import { DropEvent, SortableItem, SortableList, SortableScope } from '../components/dnd/Sortable';
import { notify } from '../services/notify';
import { anchorScriptsDoc, bulletinGraphicsDoc, bulletinRundownDoc } from '../services/documents/builders';
import { autocueDoc, bulletinPreparationDoc } from '../services/documents/productionScripts';
import { canControlOnAir } from '../shared/onair';
import { StoryFlagSelect } from '../components/bulletins/StoryFlagSelect';
import {
  Bulletin,
  bulletinKindsOf,
  bulletinStoryChoices,
  bulletinGraphicKindsOf,
  graphicDisplayLines,
  bulletinStoryName,
  bulletinStoryPresentation,
  BulletinKind,
  bulletinAsShow,
  bulletinKindName,
  BulletinStory,
  bulletinTiming,
  byRank,
  clockOf,
  headlinesFrom,
  isApprover,
  mmss,
  rankBetween,
  storyStatusName,
  storyStatusOptions,
  storyStatusError,
  storyTiming,
  storyTypeOf,
  StoryType,
  approvalProgress,
  approvalStepName,
  approvalStepsOf,
  nextApprovalStep,
} from '../shared/bulletins';

interface Props {
  bulletinId: string;
  focusStoryId?: string | null;
  onOpenAssistant?: () => void;
  onClearFocusStory?: () => void;
  currentUser: User;
  onBack: () => void;
  editOnOpen?: boolean;
  onEditOpened?: () => void;
  onOpenOnAir: (id: string) => void;
  onOpenNews?: (id: string) => void;
}

const STATUS_TONE: Record<string, string> = {
  DRAFT: 'bg-slate-100 text-slate-600',
  READY: 'bg-amber-100 text-amber-800',
  APPROVED: 'bg-emerald-100 text-emerald-800',
};

const SHORT_DESKTOP = '(min-width: 64rem) and (max-height: 51rem)';
const NEWS_STATUS: Record<string, string> = { APPROVED: 'معتمد', SCHEDULED: 'مجدول', PUBLISHED: 'منشور', UNDER_REVIEW: 'قيد المراجعة' };

// Reloading a URL or following a notification bypasses the bulletin list's context fetch.
// Never calculate timing, approvals or a missing story from a partial bootstrap page.
export const BulletinRundownView: React.FC<Props> = props => {
  const { bulletinId, onBack } = props;
  useLiveData(['bulletins', 'bulletinStories', 'onAir', 'news', 'editLocks', 'media', 'requests', 'guests', 'settings', 'roles', 'users'], 1000);
  const complete = dataStore.collectionContextComplete('bulletins', bulletinId);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (complete) { setFailed(false); return; }
    if (failed) return;
    let active = true;
    void dataStore.loadCollectionContext('bulletins', bulletinId).then(() => {
      if (active && !dataStore.collectionContextComplete('bulletins', bulletinId)) setFailed(true);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [bulletinId, complete, failed]);
  if (complete) return <BulletinRundown {...props} />;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
      <span role="status">{failed ? 'تعذّر تحميل النشرة كاملة. تحقّق من الاتصال وصلاحية الوصول.' : 'جارٍ تحميل فقرات النشرة…'}</span>
      {failed && <button type="button" onClick={() => setFailed(false)} className="min-h-11 font-bold text-blue-700">إعادة المحاولة</button>}
      <button type="button" onClick={onBack} className="min-h-11 font-bold text-blue-700">العودة للنشرات</button>
    </div>
  );
};

const BulletinRundown: React.FC<Props> = ({ bulletinId, focusStoryId, onClearFocusStory, onOpenAssistant, currentUser, onBack, onOpenOnAir, onOpenNews, editOnOpen, onEditOpened }) => {
  const settings = apiService.getSettings();
  const bulletin = apiService.getBulletins().find((b) => b.id === bulletinId);
  const stories = useCollection(['bulletinStories'], () => apiService.getBulletinStories());
  const all = useMemo(() => stories.filter(story => story.bulletinId === bulletinId), [stories, bulletinId]);
  const connected = useAirConnection();
  const [toolsOpen, setToolsOpen] = useState(false);
  const [highlightApproved, setHighlightApproved] = useRowHighlight(currentUser.id, 'bulletins');
  const [compact, setCompact] = useState(() => window.matchMedia(SHORT_DESKTOP).matches);
  useEffect(() => {
    const query = window.matchMedia(SHORT_DESKTOP);
    const resize = () => setCompact(query.matches);
    query.addEventListener('change', resize);
    return () => query.removeEventListener('change', resize);
  }, []);
  const [detailedTiming, setDetailedTiming] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const actionStory = all.find(story => story.id === actionId);
  const [showKilled, setShowKilled] = useState(false);
  const batchApproval = useRundownApproval(bulletinId);
  const [rowQuery, setRowQuery] = useState('');
  const [storyKind, setStoryKind] = useState('ALL');
  const [copyFilter, setCopyFilter] = useState<CopyFilter>('ALL');
  const [copyClock, setCopyClock] = useState(Date.now);
  const requests = RbacService.canOpenScreen(currentUser, 'requests') ? apiService.getRequests() : [];
  const deliveries = requestsForBulletin(requests, bulletinId);
  const tracking = deliveries.size > 0;
  useEffect(() => {
    setCopyFilter('ALL');
    if (!tracking) return;
    setCopyClock(Date.now());
    const timer = window.setInterval(() => setCopyClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [bulletinId, tracking]);
  const [approvalStepFilter, setApprovalStepFilter] = useState<string | null>(null);
  useEffect(() => setApprovalStepFilter(null), [bulletinId]);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'DRAFT' | 'READY' | 'APPROVED'>('ALL');
  const [editor, openEditor] = useState<{ story: Partial<BulletinStory>; upcomingAirStartedAt?: string } | null>(null);
  const editing = editor?.story ?? null;
  const setEditing = (story: Partial<BulletinStory> | null, upcomingAirStartedAt?: string) =>
    openEditor(story ? { story, upcomingAirStartedAt } : null);
  const [insertBeforeStory, setInsertBeforeStory] = useState<Pick<BulletinStory, 'id' | 'slug'>>();
  const [editorFocus, setEditorFocus] = useState<string>();
  const openReadiness = () => {
    document.getElementById('bulletin-readiness')?.focus();
  };
  const openedFocusStory = useRef<string | null>(null);
  const focusedStory = focusStoryId ? all.find(story => story.id === focusStoryId) : undefined;
  useEffect(() => {
    if (!focusStoryId) openedFocusStory.current = null;
    if (!focusedStory || openedFocusStory.current === focusedStory.id) return;
    openedFocusStory.current = focusedStory.id;
    setEditorFocus(undefined);
    setInsertBeforeStory(undefined);
    setEditing(focusedStory);
  }, [focusStoryId, focusedStory]);
  useEffect(() => {
    if (focusStoryId) return;
    try {
      if (sessionStorage.getItem('madar-focus-bulletin-readiness') === bulletinId) {
        sessionStorage.removeItem('madar-focus-bulletin-readiness');
        openReadiness();
        return;
      }
      const requested = sessionStorage.getItem('madar-open-bulletin-story');
      if (!requested) return;
      const selected = apiService.getBulletinStories(bulletinId).find(s => s.id === requested);
      if (selected) { sessionStorage.removeItem('madar-open-bulletin-story'); setEditing(selected); }
    } catch {
      // The bulletin itself remains usable when browser storage is unavailable.
    }
  }, [bulletinId, focusStoryId]);
  const [addMenu, setAddMenu] = useState(false);
  const addMenuTrigger = useRef<HTMLButtonElement>(null);
  const storyTypeMenu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (addMenu) storyTypeMenu.current?.querySelector('button')?.focus();
  }, [addMenu]);
  const [source, setSource] = useState<'NEWS' | 'WIRES' | 'COPY' | null>(null);
  const [storyWire, setStoryWire] = useState<ReturnType<typeof apiService.getWires>[number] | null>(null);
  /** Sending copies of this bulletin's stories to another bulletin. */
  const [sendTo, setSendTo] = useState<{ target: string; ids: string[] } | null>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [copyFrom, setCopyFrom] = useState('');
  const [meta, setMeta] = useState<(Omit<Bulletin, 'plannedSeconds' | 'anchors'> & { minutes: string; anchorsText: string }) | null>(null);
  const metaVersion = useRef<number | undefined>(undefined);
  const openMeta = (record: Bulletin, rounded: boolean) => {
    metaVersion.current = dataStore.confirmedRow('bulletins', record.id)?.v;
    const minutes = record.plannedSeconds / 60;
    setMeta({ ...record, minutes: String(rounded ? Math.round(minutes) : minutes), anchorsText: record.anchors.join('، ') });
  };
  const metaLease = useEditLock('bulletins', meta?.id, !!meta);
  const metaBlocked = metaLease.status === 'locked' || metaLease.status === 'acquiring';
  const metaDirty = Boolean(
    meta &&
      bulletin &&
      (meta.title !== bulletin.title ||
        meta.kind !== bulletin.kind ||
        meta.date !== bulletin.date ||
        meta.startTime !== bulletin.startTime ||
        meta.minutes !== String(Math.round(bulletin.plannedSeconds / 60)) ||
        meta.anchorsText !== bulletin.anchors.join('، ') ||
        (meta.studioName || '') !== (bulletin.studioName || '') ||
        (meta.editorId || '') !== (bulletin.editorId || '') ||
        JSON.stringify(meta.approvalSteps || []) !== JSON.stringify(bulletin.approvalSteps || []))
  );
  useUnsavedChangesGuard(metaDirty);
  const [prompter, setPrompter] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const pendingStories = useRef(new Set<string>());
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaError, setMetaError] = useState('');
  const [savingFormat, setSavingFormat] = useState(false);
  const formatAttempt = useRef<{ bulletinId: string; id: string; name: string } | null>(null);
  const [addingSources, setAddingSources] = useState(false);
  const [generatingHeadlines, setGeneratingHeadlines] = useState(false);
  const [sourceError, setSourceError] = useState('');
  const sourceWrites = useRef(new Map<string, string>());
  const activePicker = useRef('');
  useEffect(() => {
    activePicker.current = bulletinId;
    return () => { activePicker.current = ''; };
  }, [bulletinId]);
  const closeSourcePicker = () => {
    if (addingSources) return false;
    setSource(null);
    setPicked([]);
    setCopyFrom('');
    setQuery('');
    setSourceError('');
  };
  const confirmedWrite = async (collection: 'bulletins' | 'bulletinStories' | 'bulletinFormats', id: string) => {
    const outcome = await dataStore.awaitWrite(collection, id);
    if (!outcome.ok) throw new Error(outcome.message || 'لم يؤكد الخادم الحفظ بعد؛ أعد المحاولة');
  };

  const flash = (ok: boolean, text: string) => {
    setMessage({ ok, text });
    window.setTimeout(() => setMessage(null), 4500);
  };
  const attempt = async (fn: () => void, id: string, collection: 'bulletins' | 'bulletinStories' = 'bulletinStories', ok?: string) => {
    try {
      fn();
      await confirmedWrite(collection, id);
      if (ok) flash(true, ok);
      return true;
    } catch (err: any) {
      flash(false, err?.message || 'تعذر تنفيذ العملية');
      return false;
    }
  };

  const can = (p: string) => RbacService.hasPermission(currentUser, p);
  const graphicsScope = bulletin && import.meta.env.VITE_MADAR_GRAPHICS_STUDIO_DRAFTS !== 'false' &&
    can('rundown.view') && can('media.view') && !assignedWorkOnly(can) &&
    RbacService.canUseModule(currentUser, 'media') && RbacService.canUseModule(currentUser, 'bulletins') &&
    currentUser.stationId && currentUser.departmentId && currentUser.stationId === (bulletin.stationId ?? bulletin.ownerStationId) &&
    (!bulletin.ownerStationId || currentUser.stationId === bulletin.ownerStationId)
    ? JSON.stringify([bulletinId, currentUser.id, currentUser.stationId, currentUser.departmentId]) : undefined;
  const ografNames = useOgrafNames(graphicsScope);
  const actor = { id: currentUser.id, canApprove: can('bulletins.approve'), canEdit: can('bulletins.edit'), role: currentUser.role };
  const approver = isApprover(bulletin, actor);
  const canEdit = actor.canEdit || approver;
  const storyAssistant = canEdit && RbacService.canUseModule(currentUser, 'editorialAi') &&
    editorialDefaults(settings, currentUser.stationId).editorAssistantEnabled;
  const canManage = can('bulletins.manage') || (!!bulletin?.editorId && bulletin.editorId === currentUser.id);
  const canRunAir = canControlOnAir(currentUser, can) && RbacService.canOpenScreen(currentUser, 'on-air');

  const paces = usePresenterPaces();
  const paceFor = (story: BulletinStory) => paces.get(presenterKey(bulletin ? storyPresenter(bulletin, story) : story.anchorName));
  const timing = useMemo(() => bulletin ? bulletinTiming(bulletin, all, story => paceFor(story)?.wpm) : null, [bulletin, all, paces]);
  useEffect(() => {
    if (!editOnOpen || !bulletin) return;
    if (canManage && apiService.getOnAir(bulletin.id)?.status !== 'LIVE') {
      openMeta(bulletin, false);
    }
    onEditOpened?.();
  }, [bulletin, canManage, editOnOpen, onEditOpened]);

  const hasBulletin = Boolean(bulletin);
  useEffect(() => {
    if (hasBulletin && window.location.hash === '#bulletin-readiness') openReadiness();
  }, [hasBulletin, bulletinId]);

  if (!bulletin || !timing) {
    return (
      <div className="bg-white p-10 rounded-2xl border border-slate-200 text-center text-sm text-slate-500">
        النشرة غير موجودة أو حُذفت.{' '}
        <button type="button" onClick={onBack} className="text-blue-700 font-bold">
          العودة للنشرات
        </button>
      </div>
    );
  }

  const approvalCounts = new Map<string, number>();
  for (const story of all) {
    if (story.killed || story.status !== 'READY') continue;
    const step = nextApprovalStep(bulletin, story);
    if (step) approvalCounts.set(step.id, (approvalCounts.get(step.id) || 0) + 1);
  }
  const filteredStep = approvalStepFilter && approvalCounts.has(approvalStepFilter) ? approvalStepFilter : null;
  const kindOptions = bulletinStoryChoices(settings).map(({ id, code, name }) => ({ value: id, label: code ? code + ' · ' + name : name }));
  const graphicNames = new Map(bulletinGraphicKindsOf(settings).map(k => [k.id, k.name]));
  const filtersActive = Boolean(rowQuery.trim() || statusFilter !== 'ALL' || storyKind !== 'ALL' || filteredStep || copyFilter !== 'ALL');
  const clearFilters = () => {
    setRowQuery('');
    setStatusFilter('ALL');
    setCopyFilter('ALL');
    setStoryKind('ALL');
    setApprovalStepFilter(null);
  };
  const visible = all.filter(
    (s) => (!filteredStep || (!s.killed && s.status === 'READY' && nextApprovalStep(bulletin, s)?.id === filteredStep)) &&
      (showKilled || !s.killed) && (statusFilter === 'ALL' || s.status === statusFilter) &&
      (copyFilter === 'ALL' || deliveries.get(s.id)?.some(r => !dataStore.hasPendingWrite('requests', r.id) && copyMatches(r, copyFilter, currentUser.id, copyClock))) &&
      (storyKind === 'ALL' || s.type === storyKind || s.storyKindId === storyKind) && matchesQuery(rowQuery, s.slug, s.script, s.anchorName, s.writerName, bulletinStoryName(s, settings))
  );
  const air = all.filter((s) => !s.floated && !s.killed);
  const signalsContext = { requests: apiService.getRequests(), media: apiService.getMedia(), guests: apiService.getGuests() };
  const readinessIssues = evaluateBulletinReadiness(bulletin, all, apiService.getNews(), signalsContext.media, new Date(), settings.defaultTimezone);
  const blockedStories = new Set(readinessIssues.filter(issue => issue.severity === 'blocker').map(issue => issue.storyId));
  const canExportAir = air.length > 0 && !blockedStories.size;
  const approvedCount = air.filter((s) => s.status === 'APPROVED').length;
  const readyCount = air.filter((s) => s.status === 'READY').length;
  const myApprovals = air.filter((s) => s.status === 'READY' && isApprover(bulletin, actor, s)).length;
  const onAir = apiService.getOnAir(bulletin.id);
  const liveId = onAir?.status === 'LIVE' ? onAir.currentSegmentId : null;
  // Air times are station times: count down on the station's clock, not this computer's.
  const clock = stationClock(stationTimeZone(apiService.getSettings()?.defaultTimezone));
  const toAir = bulletin.date === clock.date ? timing.start - clock.seconds : null;
  const locks = apiService.getEditLocks();
  const lockOf = (id: string) => locks.find((l) => l.id === `bulletinStories:${id}` && l.userId !== currentUser.id && isLockActive(l));

  const readyStories = all.filter(story => !story.killed && story.status === 'READY');
  const isUnavailable = (story: BulletinStory) => approvalUnavailable(story, bulletin, actor, lockOf);
  const eligible = readyStories.filter(story => !isUnavailable(story));
  const timedEligible = eligible.filter(story => !story.floated);
  const approveScope = (scope: ApprovalScope) =>
    batchApproval.approve(all, visible, bulletin, actor, lockOf, scope);
  const selectedStories = all.filter(story => batchApproval.selection.has(story.id));
  const visibleApprovalIds = visible.filter(story => !isUnavailable(story)).map(story => story.id);
  const showSelection = approver && (readyStories.length > 0 || selectedStories.length > 0);
  const mine = all.filter(story => !story.killed && !lockOf(story.id) && story.status === 'DRAFT' &&
    (story.writerId === currentUser.id || !story.writerId) && story.script.trim() &&
    !storyStatusError(story, { ...story, status: 'READY' }, bulletin, actor));

  const addStory = (type: StoryType, storyKindId?: string, before?: Pick<BulletinStory, 'id' | 'slug'>) => {
    setAddMenu(false);
    setInsertBeforeStory(before);
    setEditing({ bulletinId: bulletin.id, type, storyKindId, slug: '', script: '', status: 'DRAFT', anchorName: '' });
  };

  /** Dropping a story rewrites only its rank (between its new neighbours); the move can be undone. */
  const dropStory = async ({ id, index }: DropEvent) => {
    const story = all.find((x) => x.id === id);
    if (!story) return;
    const others = visible.filter((x) => x.id !== id);
    const before = others[index - 1];
    const after = others[index];
    const rank = rankBetween(before?.rank, after?.rank);
    const previous = story.rank;
    if (!await saveStoryConfirmed(story, { rank })) return;
    notify({
      type: 'success',
      message: `نُقلت «${story.slug}» إلى الموضع ${index + 1}`,
      action: { label: 'تراجع', run: () => { void toggle(story, { rank: previous }, 'أُعيد ترتيب القصة'); } },
    });
  };

  const saveStoryConfirmed = async (s: BulletinStory, patch: Partial<BulletinStory>): Promise<boolean> => {
    if (pendingStories.current.has(s.id)) return false;
    pendingStories.current.add(s.id);
    try {
      const base = dataStore.confirmedRow('bulletinStories', s.id);
      if (!base) throw new Error('انتظر تأكيد الحفظ السابق لهذه القصة');
      if ((patch.status || 'editorialFlagId' in patch) && (base.d.updatedAt !== s.updatedAt || base.d.status !== s.status ||
          base.d.editorialFlagId !== s.editorialFlagId || dataStore.hasPendingWrite('bulletinStories', s.id))) {
        throw new Error('تغيّرت القصة. راجع النسخة المحفوظة قبل تغيير الحالة.');
      }
      const step = patch.status === 'APPROVED' ? nextApprovalStep(bulletin, base.d) : null;
      if (patch.status === 'APPROVED' && !step) throw new Error('لا توجد خطوة اعتماد متاحة لهذه القصة');
      apiService.saveBulletinStory({ id: s.id, bulletinId: s.bulletinId, ...patch }, base);
      const outcome = await dataStore.awaitWrite('bulletinStories', s.id);
      if (!outcome.ok) throw new Error(outcome.message || 'لم يؤكد الخادم حفظ القصة بعد');
      if (step) {
        const accepted: BulletinStory | undefined = dataStore.confirmedRow('bulletinStories', s.id)?.d;
        if (!accepted?.approvals?.some(a => a.stepId === step.id && a.byId === currentUser.id)) {
          throw new Error('لم يؤكد الخادم اعتمادك لهذه الخطوة. راجع حالة القصة.');
        }
      }
      return true;
    } catch (err: any) {
      flash(false, err?.message || 'تعذر حفظ القصة');
      return false;
    } finally {
      pendingStories.current.delete(s.id);
    }
  };
  const toggle = async (s: BulletinStory, patch: Partial<BulletinStory>, text: string) => {
    if (await saveStoryConfirmed(s, patch)) flash(true, text);
  };

  const makeHeadlines = async () => {
    if (generatingHeadlines) return;
    setGeneratingHeadlines(true);
    try {
      const text = headlinesFrom(all);
      if (!text) throw new Error('لا قصص كافية لتوليد العناوين');
      const existing = all.find((s) => s.type === 'HEADLINES' && !s.killed);
      const saved = existing ? apiService.saveBulletinStory({ id: existing.id, bulletinId: bulletin.id, script: text }) : apiService.saveBulletinStory({ bulletinId: bulletin.id, type: 'HEADLINES', slug: 'العناوين', script: text, rank: rankBetween(undefined, all[0]?.rank) });
      await confirmedWrite('bulletinStories', saved.id);
      flash(true, 'وُلّدت العناوين من أولى قصص النشرة');
    } catch (e: any) { flash(false, e.message || 'تعذر تأكيد حفظ العناوين'); } finally { setGeneratingHeadlines(false); }
  };

  // --- Pull from sources -------------------------------------------------------
  const news = apiService
    .getNews()
    .filter((n) => PULLABLE_NEWS.includes(n.status) && !(n as any).deletedAt)
    .filter((n) => matchesQuery(query, n.title, n.shortTitle, n.summary, n.keywords || []))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const wires = apiService
    .getWires()
    .filter((w) => matchesQuery(query, w.title, w.summary, w.sourceName))
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  const others = apiService
    .getBulletins()
    .filter((b) => b.id !== bulletin.id)
    .sort((a, b) => `${b.date}${b.startTime}`.localeCompare(`${a.date}${a.startTime}`));
  const copyStories = copyFrom ? apiService.getBulletinStories(copyFrom).filter((s) => !s.killed) : [];
  const copiedSources = new Set(all.map(story => story.sourceStoryId).filter(Boolean));
  const copySelection = source === 'COPY' && picked.length
    ? others.flatMap(origin => apiService.getBulletinStories(origin.id)
      .filter(story => picked.includes(story.id))
      .map(story => ({ story, origin }))).sort((a, b) => picked.indexOf(a.story.id) - picked.indexOf(b.story.id))
    : [];
  const copyDuration = copySelection.reduce((total, { story }) => total + storyTiming(story, bulletin.readingWpm ?? paceFor(story)?.wpm).total, 0);
  const materialSource = (story: BulletinStory) => story.newsId ? `news:${story.newsId}` : story.wireId ? `wire:${story.wireId}` : `story:${story.sourceStoryId || story.id}`;
  const targetSources = new Set(all.filter(story => !story.killed).map(materialSource));
  const selectedSourceCounts = new Map<string, number>();
  for (const { story } of copySelection) {
    const key = materialSource(story);
    selectedSourceCounts.set(key, (selectedSourceCounts.get(key) || 0) + 1);
  }
  const inBulletin = new Set(all.filter(s => !s.killed).map(s => s.newsId).filter(Boolean));
  const reviewGraphics = source === 'NEWS' && picked.length > 0 &&
    apiService.getNews().some(n => picked.includes(n.id) && hasNewsGraphics(n));


  /** Adds the picked items; with `approve`, an approver signs the new stories off at once (news already approved upstream). */
  const addPicked = async (approve = false) => {
    if (addingSources || !picked.length) return;
    setAddingSources(true); setSourceError('');
    let completed = 0;
    let signed = 0;
    try {
      for (const id of picked) {
        const key = `${source}:${id}`;
        let storyId = sourceWrites.current.get(key);
        if (!storyId || !apiService.getBulletinStories(bulletin.id).some(s => s.id === storyId)) {
          if (source === 'NEWS') {
            if (apiService.getBulletinStories(bulletin.id).some(story => !story.killed && story.newsId === id)) {
              setPicked(current => current.filter(item => item !== id));
              throw new Error('هذا الخبر موجود في النشرة بالفعل؛ افتح القصة الموجودة بدل إضافة نسخة جديدة.');
            }
            const newsItem = apiService.getNews().find(item => item.id === id);
            if (!newsItem || !PULLABLE_NEWS.includes(newsItem.status)) throw new Error('الخبر المصدر لم يعد متاحًا.');
            if (approve && hasNewsGraphics(newsItem)) throw new Error('أضف الخبر كمسوّدة لمراجعة الجرافيك قبل الاعتماد.');
            storyId = (await pullNewsIntoBulletin(newsItem, bulletin.id, () => activePicker.current === bulletin.id)).id;
          }
          else if (source === 'WIRES') {
            const w = apiService.getWires().find(x => x.id === id)!;
            storyId = apiService.saveBulletinStory({ bulletinId: bulletin.id, slug: w.title, type: 'READER', script: w.summary || '', wireId: w.id, status: 'DRAFT' }).id;
          } else {
            const existing = apiService.getBulletinStories(bulletin.id).find(story => story.sourceStoryId === id);
            const before = new Set(apiService.getBulletinStories(bulletin.id).map(s => s.id));
            if (!existing) apiService.copyStoriesToBulletin([id], bulletin.id);
            storyId = existing?.id || apiService.getBulletinStories(bulletin.id).find(s => !before.has(s.id))?.id;
            if (!storyId) throw new Error('تعذر العثور على القصة المصدر');
          }
          sourceWrites.current.set(key, storyId);
        }
        await confirmedWrite('bulletinStories', storyId);
        if (approve) {
          const story = apiService.getBulletinStories(bulletin.id).find((x) => x.id === storyId);
          if (story && !story.approvedOgraf && !story.ografInstances?.length && !story.aiAssisted && isApprover(bulletin, actor, story)) {
            if (story.status === 'DRAFT' && !(await saveStoryConfirmed(story, { status: 'READY' }))) throw new Error('تعذر إرسال القصة للاعتماد');
            const ready = apiService.getBulletinStories(bulletin.id).find((x) => x.id === storyId) || story;
            if (await saveStoryConfirmed(ready, { status: 'APPROVED' })) signed++;
          }
        }
        completed++;
        sourceWrites.current.delete(key);
        setPicked(current => current.filter(item => item !== id));
      }
      setSource(null);
      setPicked([]);
      setQuery('');
      flash(true, approve ? `أُضيفت ${countLabel(completed, AR.story)} في آخر النشرة، واعتمدتَ ${signed} منها` : `أُضيفت ${countLabel(completed, AR.story)} ${completed === 1 ? 'كمسودة' : 'كمسودات'} في آخر النشرة`);
    } catch (err: any) {
      setSourceError(`تأكد حفظ ${completed} قصة. ${err?.message || 'تعذر الحفظ'}؛ بقيت المواد غير المؤكدة محددة.`);
    } finally { setAddingSources(false); }
  };

  const saveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!meta || savingMeta || metaBlocked) return;
    if (metaVersion.current && dataStore.confirmedRow('bulletins', meta.id)?.v !== metaVersion.current) {
      setMetaError('تغيّرت بيانات النشرة بعد فتحها. راجع النسخة الحالية قبل الحفظ.');
      return;
    }
    setSavingMeta(true); setMetaError('');
    const { minutes, anchorsText, ...rest } = meta;
    try {
      const saved = apiService.saveBulletin({ ...rest, plannedSeconds: Math.round(Number(minutes) * 60), anchors: anchorsText.split(/[،,]/).map((x) => x.trim()).filter(Boolean) });
      await confirmedWrite('bulletins', saved.id);
      setMeta(null);
      flash(true, 'حُفظت بيانات النشرة');
    } catch (err: any) { setMetaError(err?.message || 'لم يؤكد الخادم حفظ بيانات النشرة'); }
    finally { setSavingMeta(false); }
  };

  const saveAsFormat = async () => {
    if (savingFormat) return;
    const previous = formatAttempt.current?.bulletinId === bulletin.id ? formatAttempt.current : null;
    const name = (await promptDialog({ title: 'حفظ النشرة قالباً', label: 'اسم القالب', defaultValue: previous?.name ?? bulletin.title.split(' — ')[0], required: true }))?.trim();
    if (!name) return;
    formatAttempt.current = { bulletinId: bulletin.id, id: previous?.id ?? newId('fmt'), name };
    setSavingFormat(true);
    try {
      await saveConfirmedBulletinFormat({
        id: formatAttempt.current.id,
        name,
        kind: bulletin.kind,
        startTime: bulletin.startTime,
        plannedSeconds: bulletin.plannedSeconds,
        editorId: bulletin.editorId,
        anchors: bulletin.anchors,
        studioName: bulletin.studioName,
        approvalSteps: bulletin.approvalSteps,
        days: [],
        autoCreate: false,
        stories: [...air].sort(byRank).map((s) => ({ slug: s.slug, type: s.type, storyKindId: s.storyKindId, manualSeconds: storyTypeOf(s.type).manual ? s.manualSeconds : undefined })),
      });
      formatAttempt.current = null;
      flash(true, 'حُفظت بنية النشرة كقالب؛ حدد أيام جدولته من «القوالب والجدولة»');
    } catch (err: any) { flash(false, err?.message || 'لم يؤكد الخادم حفظ قالب النشرة'); }
    finally { setSavingFormat(false); }
  };

  const directory = apiService.getUsers();
  const users = directory.filter(user => user.isActive !== false);
  const stations = stationsOf(settings);
  const staffStation = (userId?: string) => stations.find(station => station.id === directory.find(user => user.id === userId)?.stationId)?.name;
  const editorStation = staffStation(bulletin.editorId);
  const show = bulletinAsShow(bulletin, all, liveId || undefined, settings);
  // Keep the director's show and correction revisions intact. Only the reading
  // copy drops production notes and receives a separately authorised cue.
  const readerCopy = () => {
    const stories = new Map(all.map(story => [story.id, story]));
    const station = currentUser.stationId;
    const cuesAllowed = readerVisible(bulletin, station) && reviewed(bulletin as ReaderVisibility);
    return show.rundown.flatMap(segment => {
      const story = stories.get(segment.id);
      if (!story || story.bulletinId !== bulletin.id) return [];
      const approved = cuesAllowed && readerVisible(story, station) && approvedStory(bulletin, story);
      // A floated current slot stays available until the director advances.
      if (!readerVisible(story.id === liveId ? { ...story, floated: false, killed: false } : story, station)) return [];
      return [{ ...segment, notes: '', title: narration(segment.title),
        ...(approved && segment.scriptText.trim() ? presenterCue(story.presenterNote) : {}) }];
    });
  };
  const follow = followBulletinAir(show, onAir, {
    connected,
    synchronized: !onAir || !!dataStore.synchronizedVersions(currentUser.id, [
      { collection: 'bulletins', id: bulletin.id },
      ...all.map(row => ({ collection: 'bulletinStories' as const, id: row.id })),
    ], { collection: 'onAir', id: bulletin.id }),
    mayEdit: id => canEdit && !batchApproval.busy && (!lockOf(id) || settings.editorialLockMode === 'warn'),
    pendingApproval: id => readinessIssues.some(issue => issue.storyId === id && issue.code === 'APPROVAL'),
  });
  const editUpcoming = (id: string) => {
    const target = all.find(row => row.id === id);
    if (!target || !follow?.startedAt || !follow.editable.has(id)) return;
    setInsertBeforeStory(undefined);
    setEditorFocus('SCRIPT');
    setEditing(target, follow.startedAt);
  };
  const delta = timingDelta(timing.overUnder, RUNDOWN_TOLERANCE_SECONDS);

  return (
    <div className="space-y-1.5" data-testid="bulletin-rundown">
      {focusStoryId && !focusedStory && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 text-sm text-amber-900">
          القصة المطلوبة لم تعد متاحة لك في هذه النشرة.
          <button type="button" onClick={onClearFocusStory} className="min-h-11 font-bold underline">عرض النشرة</button>
        </div>
      )}
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl px-2 py-1 space-y-1 sm:px-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <div className="flex items-start gap-3 min-w-0 basis-full lg:flex-1 [overflow-wrap:anywhere]">
            <button type="button" onClick={onBack} aria-label="العودة للنشرات" className="min-h-11 min-w-11 shrink-0 inline-flex items-center justify-center text-slate-600 hover:bg-slate-100 rounded-xl">
              <ArrowRight className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-bold text-slate-800">{bulletin.title}</h1>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1.5 text-2xs text-slate-500">
                <span className="font-bold px-2 py-0.5 rounded bg-blue-50 text-blue-800">{bulletinKindName(bulletin.kind, settings)}</span>
                {bulletin.status === 'DONE' && !follow?.current && <span className="font-bold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700">أُذيعت</span>}
                <span>
                  المحرر: <strong className="text-slate-700">{bulletin.editorName || '—'}{editorStation && ` · ${editorStation}`}</strong> · التقديم: <strong className="text-slate-700">{bulletin.anchors.join('، ') || '—'}</strong>
                  {bulletin.studioName ? ` · ${bulletin.studioName}` : ''}
                </span>
              </p>
            </div>
          </div>
          <button type="button" onClick={openReadiness} className="inline-flex min-h-11 flex-col justify-center items-center 2xl:flex-row 2xl:gap-2 text-sm font-bold text-blue-700 hover:underline">
            <span className="inline-flex items-center gap-1"><ListChecks className="size-4" aria-hidden /> جاهزية النشرة</span>
            <span className="sr-only sm:not-sr-only text-xs font-medium text-slate-700">{!air.length ? 'بانتظار القصص' : canExportAir ? 'لا موانع مسجلة' : 'تحتاج متابعة'}</span>
          </button>
          <RowHighlightToggle label="تمييز المعتمد" enabled={highlightApproved} onChange={setHighlightApproved} />
          {onOpenAssistant && (
            <button type="button" onClick={onOpenAssistant} data-rundown-assistant=""
              aria-label="فتح مساعد مدار للنشرة" title="فتح مساعد مدار للنشرة"
              className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-2.5 text-xs font-bold text-blue-800 hover:bg-blue-100">
              <Sparkles aria-hidden className="size-4" /> مساعد النشرة <bdi>AI</bdi>
            </button>
          )}
          <button type="button" aria-expanded={toolsOpen} aria-controls="rundown-links rundown-tools"
            onClick={() => setToolsOpen(!toolsOpen)}
            className="flex min-h-11 items-center gap-2 text-sm font-semibold text-blue-700 lg:hidden">
            <SlidersHorizontal className="size-4" aria-hidden /> أدوات النشرة والبحث
            {filtersActive && <span className="text-xs text-slate-600">· تصفية نشطة</span>}
          </button>
          <button type="button" aria-expanded={!compact} aria-controls="rundown-links rundown-actions"
            onClick={() => setCompact(value => !value)}
            className="hidden min-h-10 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-blue-700 hover:bg-blue-50 lg:inline-flex">
            <SlidersHorizontal className="size-4" aria-hidden /> {compact ? 'أدوات النشرة' : 'طيّ الأدوات'}
          </button>
          <div id="rundown-links" className={`w-full lg:w-56 lg:has-[[aria-expanded=true]]:w-full ${toolsOpen ? '' : 'hidden'} ${compact ? 'lg:hidden' : 'lg:block'}`}>
            <WorkFocusRecordLinks kind="bulletins" recordId={bulletin.id} />
          </div>
        </div>
        <WorkspaceAssistant key={currentUser.id + ':' + bulletin.id} bulletinId={bulletin.id}
          showTaskSuggestion={false} onNavigate={(path) => {
            if (path === `/bulletins/${encodeURIComponent(bulletin.id)}#bulletin-readiness`) openReadiness();
            else navigateTo.emit(path);
          }} />
        <div id="rundown-tools" className={`space-y-3 lg:space-y-1 ${toolsOpen ? '' : 'hidden lg:block'}`}>
          <div id="rundown-actions" className={`flex flex-wrap items-center gap-1.5 ${compact ? 'lg:hidden' : ''}`}>
            {canManage && onAir?.status !== 'LIVE' && (
              <button
                type="button"
                onClick={() => openMeta(bulletin, true)}
                className="flex items-center gap-1 min-h-11 sm:min-h-9 px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                <Settings2 className="w-4 h-4" /> تعديل النشرة
              </button>
            )}
            <button type="button" onClick={() => setPrompter(true)} className="flex items-center gap-1 min-h-11 sm:min-h-9 px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50">
              <Type className="w-4 h-4" /> الملقن
            </button>
            <OgrafBundleExport key={bulletinId} stories={air} />
            {graphicsScope && <React.Fragment key={graphicsScope}>
              <OgrafControlDownloads bulletin={bulletin} stories={all} />
              <OgrafReadinessPanel bulletin={bulletin} stories={all} {...ografNames} />
            </React.Fragment>}
            <ExportMenu
              items={[
                { id: 'rundown', label: 'رانداون النشرة', hint: 'البداية وBack والمدد والشارات — للمخرج والكنترول', build: () => bulletinRundownDoc(bulletin, all, docContext()) },
                { id: 'scripts', label: 'نصوص المذيع', hint: 'قصة في كل صفحة بخط كبير', build: () => anchorScriptsDoc(bulletin, all, docContext()) },
                { id: 'preparation', label: 'نص إعداد النشرة', hint: 'القصص وحالة اعتمادها وملاحظات الإخراج والاحتياط', build: () => bulletinPreparationDoc(bulletin, all, docContext()) },
                { id: 'autocue', label: 'نص الأوتوكيو', hint: 'نسخة القراءة بترتيب البث', build: () => autocueDoc(bulletin.title, readerCopy(), docContext()) },
                { id: 'cg', label: 'قائمة الشارات', hint: 'لقسم الجرافيك بترتيب البث', build: () => bulletinGraphicsDoc(bulletin, all, docContext()) },
              ]}
            />
            <a href={`/api/v1/bulletins/${encodeURIComponent(bulletin.id)}/mos`} download className="flex items-center gap-1 min-h-11 sm:min-h-9 px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50">
              <Download className="w-4 h-4" /> MOS للتحرير
            </a>
            {canExportAir && (
              <a href={`/api/v1/bulletins/${encodeURIComponent(bulletin.id)}/mos?mode=air`} download className="flex items-center gap-1 min-h-11 sm:min-h-9 px-3 py-2 rounded-xl border border-emerald-200 text-xs font-bold text-emerald-800 hover:bg-emerald-50">
                <Download className="w-4 h-4" /> MOS للبث
              </a>
            )}
            {can('bulletins.manage') && (
              <button type="button" disabled={savingFormat} onClick={saveAsFormat} className="flex items-center gap-1 min-h-11 sm:min-h-9 px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                <Save className="w-4 h-4" /> حفظ كقالب
              </button>
            )}
            <AssignmentForm bulletin={bulletin} stories={all} />
            {canRunAir && (
              <button type="button" onClick={() => onOpenOnAir(bulletin.id)} className="flex items-center gap-1 min-h-11 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-blue-700 text-xs font-bold">
                <Radio className="w-4 h-4" /> وضع الهواء
              </button>
            )}
          </div>

        <label className="inline-flex min-h-11 items-center gap-2 text-xs font-semibold text-slate-700 xl:hidden">
          <input type="checkbox" checked={detailedTiming} onChange={event => setDetailedTiming(event.target.checked)} />
          إظهار أعمدة القراءة واللقطة والتوقيت العكسي
        </label>
        {/* Timing strip */}
        <div className="grid grid-cols-3 lg:grid-cols-6 gap-x-2 gap-y-1 bg-white border border-slate-200/90 text-slate-900 rounded-2xl px-2 py-1 shadow-2xs font-mono text-center" aria-label="توقيت النشرة">
          {[
            { label: 'البداية', value: clockOf(timing.start) },
            { label: 'النهاية المحددة', value: clockOf(timing.hardOut) },
            { label: 'المخطط', value: mmss(timing.planned) },
            { label: 'المجموع', value: mmss(timing.total) },
            { label: delta.state === 'ON_TIME' ? 'ضمن الهامش' : `${delta.verdict} عن المخطط`, value: (timing.overUnder > 0 ? '+' : '') + mmss(timing.overUnder), rtl: false, tone: delta.state === 'ON_TIME' ? 'text-emerald-700' : delta.state === 'OVER' ? 'text-rose-600' : 'text-amber-700' },
            { label: 'حتى الهواء', value: follow?.current ? 'على الهواء' : toAir !== null && toAir > 0 ? clockOf(toAir) : '—', tone: toAir !== null && toAir > 0 && toAir < 900 ? 'text-amber-700' : '' },
          ].map((c) => (
            <div key={c.label} className={compact ? 'lg:flex lg:flex-wrap lg:items-center lg:justify-center lg:gap-x-2' : ''}>
              <div className="text-2xs text-slate-500 font-sans">{c.label}</div>
              <div className={`text-sm sm:text-lg font-bold ${compact ? 'lg:text-base' : ''} ${c.rtl ? 'font-sans' : ''} ${c.tone || ''}`} dir={c.rtl ? 'rtl' : 'ltr'}>
                {c.value}
              </div>
            </div>
          ))}
          {timing.planned > 0 && (
            <div className="col-span-full border-t border-slate-100 flex items-center gap-3 font-sans">
              <div className="flex-1 h-2 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
                <div
                  className={`h-full rounded-full transition-all ${delta.state === 'ON_TIME' ? 'bg-emerald-500' : delta.state === 'OVER' ? 'bg-rose-500' : 'bg-blue-600'}`}
                  style={{ width: `${Math.min(100, Math.round((timing.total / timing.planned) * 100))}%` }}
                />
              </div>
              <span className="text-2xs font-bold tabular-nums text-slate-600">
                {Math.round((timing.total / timing.planned) * 100)}% من المخطط
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 lg:gap-1.5 text-2xs">
          <span className="font-bold text-slate-700">{countLabel(air.length, { ...AR.story, zero: 'لا قصص' })} في ترتيب البث</span>
          <span className="text-emerald-700 font-bold">{approvedCount} معتمدة</span>
          {readyCount > 0 && <span className="text-amber-700 font-bold">{readyCount} بانتظار الاعتماد{myApprovals > 0 ? ` (${myApprovals} بانتظارك)` : ''}</span>}
          <span className={compact ? 'text-slate-500 lg:hidden' : 'text-slate-500'}>مسار الاعتماد: {approvalStepsOf(bulletin).map((st) => approvalStepName(st, bulletin)).join(' ← ')}</span>
          {air.length - approvedCount - readyCount > 0 && <span className="text-slate-500">{countLabel(air.length - approvedCount - readyCount, { one: 'مسودة واحدة', two: 'مسودتان', few: 'مسودات', many: 'مسودة' })}</span>}
          <input
            type="search"
            aria-label="بحث في قصص النشرة"
            value={rowQuery}
            onChange={(e) => setRowQuery(e.target.value)}
            placeholder="بحث في القصص…"
            className="min-h-11 sm:min-h-8 px-2.5 py-1 border border-slate-200 rounded-xl text-2xs bg-white w-40"
          />
          <div role="group" aria-label="تصفية حسب الحالة" className="inline-flex flex-wrap gap-1 rounded-2xl border border-slate-200/80 bg-slate-100/80 p-1">
            {([
              ['ALL', 'الكل'],
              ['READY', 'بانتظار الاعتماد'],
              ['DRAFT', 'مسودات'],
              ['APPROVED', 'معتمدة'],
            ] as const).map(([id, name]) => (
              <button
                key={id}
                type="button"
                aria-pressed={statusFilter === id}
                onClick={() => { setStatusFilter(id); setApprovalStepFilter(null); }}
                className={`min-h-11 sm:min-h-7 px-2.5 py-1 rounded-xl text-2xs font-bold transition-colors ${statusFilter === id ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-600 hover:bg-white hover:text-slate-900'}`}
              >
                {name}
              </button>
            ))}
          </div>
          <label className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-slate-700 lg:hidden">
            نوع القصة
            <select value={storyKind} onChange={event => setStoryKind(event.target.value)}
              className="min-h-11 max-w-44 min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm sm:min-h-9">
              <option value="ALL">كل الأنواع</option>
              {kindOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {tracking && <label className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-slate-700">
            نص الجرافيك
            <select value={copyFilter} onChange={event => setCopyFilter(event.target.value as CopyFilter)}
              className="min-h-11 max-w-48 min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm sm:min-h-9">
              {copyFilters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>}
          {mine.length > 0 && (
            <button type="button" disabled={batchApproval.busy}
              onClick={async () => {
                let saved = 0;
                for (const story of mine) if (await saveStoryConfirmed(story, { status: 'READY' })) saved++;
                flash(saved === mine.length, 'أُرسلت ' + saved + ' من ' + mine.length + ' قصة للاعتماد');
              }}
              className="inline-flex min-h-11 items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-2xs font-bold text-white hover:bg-blue-700 sm:min-h-0">
              إرسال مسوداتي للاعتماد ({mine.length})
            </button>
          )}
          <label className="min-h-11 sm:min-h-0 flex items-center gap-1 text-slate-600 ms-auto cursor-pointer">
            <input type="checkbox" checked={showKilled} onChange={(e) => setShowKilled(e.target.checked)} /> إظهار المستبعدة ({all.filter((s) => s.killed).length})
          </label>
        </div>
          <BulletinApprovalBreakdown bulletin={bulletin} steps={approvalStepsOf(bulletin)} counts={approvalCounts}
            selected={filteredStep} locked={readyStories.filter(story => lockOf(story.id)).length}
            onSelect={stepId => { setApprovalStepFilter(stepId); if (stepId) setStatusFilter('ALL'); }} />
        </div>
      </div>


      <div className="flex flex-wrap items-center justify-between gap-2">
      {showSelection && <div role="group" aria-label="اعتماد قصص النشرة" className="flex flex-wrap items-center gap-1.5">
            <button type="button" disabled={batchApproval.busy || !selectedStories.length}
              onClick={() => void approveScope('selected')}
              className="inline-flex min-h-11 items-center gap-1 rounded-lg bg-blue-600 px-2.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50 sm:min-h-8">
              <CheckCircle2 className="h-4 w-4" aria-hidden /> اعتماد المحدد ({selectedStories.length})
            </button>
            {([
              ['visible', visibleApprovalIds.length],
              ['timed', timedEligible.length],
              ['all', eligible.length],
            ] as const).map(([scope, count]) => (
              <button type="button" key={scope} disabled={batchApproval.busy || !count}
                onClick={() => void approveScope(scope)}
                className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 sm:min-h-8">
                {approvalLabels[scope]} ({count})
              </button>
            ))}
            {selectedStories.length > 0 && <button type="button" disabled={batchApproval.busy}
              onClick={() => batchApproval.select(selectedStories.map(story => story.id), false)}
              className="min-h-11 px-2 text-xs font-semibold text-slate-600 underline sm:min-h-8">إلغاء التحديد</button>}
          </div>}
      {/* Toolbar */}
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2 relative">
          <button ref={addMenuTrigger} type="button" onClick={() => setAddMenu((v) => !v)} aria-haspopup="menu" aria-expanded={addMenu} className="min-h-11 flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold">
            <Plus className="w-4 h-4" /> قصة جديدة
          </button>
          {addMenu && (
            <div ref={storyTypeMenu} role="menu" aria-label="نوع القصة" onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== addMenuTrigger.current) setAddMenu(false);
            }} onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setAddMenu(false);
                addMenuTrigger.current?.focus();
                return;
              }
              const items = [...event.currentTarget.querySelectorAll('button')];
              const index = items.indexOf(document.activeElement as HTMLButtonElement);
              const destination = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                : event.key === 'ArrowDown' ? (index + 1) % items.length
                : event.key === 'ArrowUp' ? (index + items.length - 1) % items.length : -1;
              if (destination < 0) return;
              event.preventDefault();
              items[destination]?.focus();
            }} className="absolute top-full mt-1 start-0 z-20 bg-white border border-slate-200 rounded-xl shadow-lg p-2 grid gap-1 w-64 max-w-[calc(100vw-2rem)] max-h-[50vh] overflow-auto">
              {bulletinStoryChoices(settings).map((t) => (
                <button key={t.id} type="button" role="menuitem" tabIndex={-1} onClick={() => { addMenuTrigger.current?.focus(); addStory(t.base, t.id === t.base ? undefined : t.id); }} className="min-h-11 text-start px-2 py-1.5 rounded-lg hover:bg-blue-50 focus:bg-blue-50 text-xs">
                  {t.code && <bdi className="me-1.5 font-semibold text-blue-700">{t.code}</bdi>}{t.name}
                </button>
              ))}
            </div>
          )}
          <div className={toolsOpen ? 'contents' : 'hidden lg:contents'}>
          <button type="button" onClick={() => setSource('NEWS')} className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50">
            <FileInput className="w-4 h-4" /> من غرفة الأخبار
          </button>
          <button type="button" onClick={() => setSource('WIRES')} className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50">
            <Rss className="w-4 h-4" /> من المصادر
          </button>
          <button type="button" onClick={() => setSource('COPY')} className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50">
            <ListChecks className="w-4 h-4" /> من نشرة أخرى
          </button>
          <button
            type="button"
            onClick={() => setSendTo({ target: '', ids: all.filter((x) => !x.killed).map((x) => x.id) })}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <Copy className="w-4 h-4" /> نسخ إلى نشرة أخرى
          </button>
          <button type="button" disabled={generatingHeadlines} onClick={makeHeadlines} className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50">
            <Sparkles className="w-4 h-4" /> توليد العناوين
          </button>
          </div>
        </div>
      )}

      </div>
      <BulkApprovalFeedback {...batchApproval} />
      {message && (
        <p role="status" className={`text-xs font-bold rounded-xl p-2.5 border ${message.ok ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-rose-50 text-rose-700 border-rose-200'}`}>
          {message.text}
        </p>
      )}

      {/* Rundown */}
      <BulletinAirStrip follow={follow} onEdit={editUpcoming} />
      <div className="grid min-w-0 items-start gap-3 min-[112rem]:grid-cols-[minmax(0,3fr)_minmax(14rem,1fr)]">
      <SortableScope onDrop={dropStory} disabled={!canEdit}>
      <div className="bg-white border border-slate-200 rounded-2xl overflow-x-auto px-px">
        <SizedTable preference="bulletin-rundown" data-detailed-timing={detailedTiming || undefined} className="workspace-dense-table w-full text-xs xl:min-w-[900px] max-sm:[&_td]:px-0.5 max-sm:[&_th]:px-0.5" aria-label="رانداون النشرة">
          <thead className="bg-slate-50 text-slate-500 text-2xs">
            <tr>
              {showSelection && <th className="w-9 p-0 text-center">
                <SelectApprovalRows total={visibleApprovalIds.length} selected={visibleApprovalIds.filter(id => batchApproval.selection.has(id)).length}
                  disabled={batchApproval.busy} onChange={checked => batchApproval.select(visibleApprovalIds, checked)} />
              </th>}
              <th className="p-2 text-start w-8">#</th>
              <th className="p-2 text-start lg:min-w-52" aria-label="القصة">القصة<TableSizeGrip axis="column" id="title" label="القصة" min={144} compactTouch /></th>
              <th className="p-2 text-center hidden sm:table-cell" aria-label="النوع">النوع<TableColumnFilter label="نوع القصة" value={storyKind} allLabel="كل الأنواع"
                options={kindOptions} onChange={setStoryKind} />
                <TableSizeGrip axis="column" id="kind" label="النوع" /></th>
              <th className="p-2 text-start hidden lg:table-cell" aria-label="المذيع">المذيع<TableSizeGrip axis="column" id="anchor" label="المذيع" /></th>
              <th className="p-2 text-center" aria-label="الحالة">الحالة<TableSizeGrip axis="column" id="status" label="الحالة" /></th>
              <th className="p-2 text-center rundown-timing-column hidden xl:table-cell" aria-label="قراءة">قراءة<TableSizeGrip axis="column" id="read" label="قراءة" /></th>
              <th className="p-2 text-center rundown-timing-column hidden xl:table-cell" aria-label="لقطة">لقطة<TableSizeGrip axis="column" id="clip" label="لقطة" /></th>
              <th className="p-2 text-center" aria-label="المدة">المدة<TableSizeGrip axis="column" id="duration" label="المدة" /></th>
              <th className="p-2 text-center hidden sm:table-cell" aria-label="البداية">البداية<TableSizeGrip axis="column" id="start" label="البداية" /></th>
              <th className="p-2 text-center rundown-timing-column hidden xl:table-cell" title="الوقت العكسي: متى يجب أن تبدأ القصة لتنتهي النشرة في موعدها" aria-label="التوقيت العكسي">التوقيت العكسي<TableSizeGrip axis="column" id="backtime" label="التوقيت العكسي" /></th>
              <th className="p-2 text-center"><span className="sr-only sm:not-sr-only">إجراءات</span><TableSizeGrip axis="column" id="actions" label="إجراءات" min={132} /></th>
            </tr>
          </thead>
          <SortableList id="bulletin" as="tbody">
            {visible.length === 0 && (
              <tr>
                <td colSpan={showSelection ? 12 : 11} className="p-8 text-center text-slate-500 space-y-2">
                  <p>{filtersActive ? 'لا توجد قصص تطابق البحث أو التصفية الحالية.' : 'النشرة فارغة. أضف قصة أو اسحب أخباراً معتمدة من غرفة الأخبار.'}</p>
                  {filtersActive && (
                    <button
                      type="button"
                      onClick={clearFilters}
                      className="min-h-10 px-3 text-xs font-bold text-blue-700 hover:underline"
                    >
                      مسح الفلاتر
                    </button>
                  )}
                </td>
              </tr>
            )}
            {visible.map((s) => {
              const pace = paceFor(s);
              const copies = deliveries.get(s.id) ?? [];
              const st = storyTiming(s, bulletin.readingWpm ?? pace?.wpm);
              const row = timing.rows.get(s.id);
              const n = air.findIndex((x) => x.id === s.id);
              const t = bulletinStoryPresentation(s, settings);
              const news = s.newsId ? apiService.getNews().find((x) => x.id === s.newsId) : undefined;
              const changed = !!news && !!s.newsUpdatedAt && news.updatedAt > s.newsUpdatedAt;
              const lock = lockOf(s.id);
              const approvalBlocked = showSelection ? isUnavailable(s) : null;
              const isLive = follow?.current?.id === s.id;
              const isUpcoming = follow?.editable.has(s.id);
              const highlight = highlightApproved && s.status === 'APPROVED' && !isLive && !s.killed && !s.floated
                && !batchApproval.selection.has(s.id) && !blockedStories.has(s.id) && !dataStore.hasPendingWrite('bulletinStories', s.id);
              const idx = all.findIndex((x) => x.id === s.id);
              return (
                <SortableItem
                  as="tr"
                  id={s.id}
                  container="bulletin"
                  label={s.slug}
                  disabled={!canEdit}
                  key={s.id}
                  className={`border-t border-slate-100 ${isLive ? 'bg-red-50' : s.killed ? 'bg-slate-50 line-through text-slate-500' : s.floated ? 'bg-slate-50/70 text-slate-500' : isUpcoming ? 'bg-blue-50 hover:bg-blue-100' : highlight ? 'bg-emerald-50 hover:bg-emerald-100' : 'hover:bg-blue-50/30'}`}
                >
                  {({ handle }) => (
                  <>
                  {showSelection && <td className="p-0 text-center">
                    {s.status === 'READY' || batchApproval.selection.has(s.id) ? (
                      <label className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center pointer-fine:sm:min-h-8" title={approvalBlocked || undefined}>
                        <input type="checkbox" aria-label={'تحديد ' + s.slug} checked={batchApproval.selection.has(s.id)}
                          disabled={batchApproval.busy || (!!approvalBlocked && !batchApproval.selection.has(s.id))}
                          onChange={event => batchApproval.select([s.id], event.target.checked)} />
                      </label>
                    ) : null}
                  </td>}
                  <td className="p-1 font-mono text-slate-500">
                    <span className="flex items-center gap-0.5">
                      {canEdit && handle}
                      {s.floated || s.killed ? '—' : n + 1}
                    </span>
                  </td>
                  <td className="p-2">
                    <TableSizeGrip axis="row" id={s.id} label={s.slug} />
                    <div className="flex min-w-0 items-center justify-between gap-1 max-sm:flex-wrap">
                    <button type="button" onClick={() => setEditing(s)} aria-label={`فتح ${s.slug}`}
                      className="min-w-0 max-w-full text-start font-bold text-slate-800 [overflow-wrap:anywhere] hover:text-blue-700">
                      {highlight && <CheckCircle2 className="me-1 inline size-4 text-emerald-700" aria-hidden />}
                      {s.slug}
                    </button>
                    {storyAssistant && t.read && !lock && !s.killed && (
                      <button type="button" aria-label={`مساعد القصة: ${s.slug}`} title="مساعد القصة · العنوان ونص المذيع"
                        onClick={() => { setEditorFocus('ASSISTANT'); setEditing(s); }}
                        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-lg text-xs font-bold text-blue-800 hover:bg-blue-50 focus-visible:ring-2 lg:pointer-fine:min-h-8">
                        <Sparkles aria-hidden className="size-4" /><bdi>AI</bdi>
                      </button>
                    )}
                    </div>
                    <div className="flex flex-wrap gap-1 mt-0.5">
                      <StoryAirBadge follow={follow} storyId={s.id} onEdit={editUpcoming} />
                      <AiReviewBadge item={s} />
                      {copies.filter((r, i) => copies.findIndex(peer => peer.type === r.type) === i).map(r => {
                        const pending = dataStore.hasPendingWrite('requests', r.id);
                        const late = !pending && copyMatches(r, 'LATE', currentUser.id, copyClock);
                        return <button key={r.id} type="button" disabled={pending}
                          onClick={() => navigateTo.emit('/requests/' + encodeURIComponent(r.id))}
                          className={'inline-flex min-h-11 max-w-full items-center rounded-md border px-2 text-start text-xs font-semibold hover:underline focus-visible:ring-2 sm:pointer-fine:min-h-7 ' +
                            (late ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-slate-200 bg-slate-50 text-slate-700')}>
                          {pending ? 'بانتظار تأكيد الطلب' : copyProgress(r, copyClock)}
                        </button>;
                      })}
                      <OgrafRundownSummary source={s} duration={s.clipSeconds || s.manualSeconds}
                        getVideos={() => linkedGraphicVideos(signalsContext.media, s.clipMediaId ? [s.clipMediaId] : [])}
                        reason={graphicsScope ? storyGraphicsStatus(bulletin, s).reason : undefined} {...ografNames} />
                      <span className="sm:hidden text-xs font-semibold text-blue-700" title={t.code}>{t.name}</span>
                      {!s.floated && !s.killed && <RundownSignals signals={storySignals(s, readinessIssues, signalsContext)} />}
                      {s.floated && <span className="text-2xs font-bold text-slate-500">عائمة (خارج التوقيت)</span>}
                      {s.killed && <span className="text-2xs font-bold text-rose-500">مستبعدة</span>}
                      {changed && <span className="text-2xs font-bold text-blue-700">تحدّث الخبر</span>}
                      {isUnderEmbargo(news) && <span className="text-2xs font-bold text-rose-700">⚠ الخبر محظور حتى {embargoLabel(news!.embargoUntil)}</span>}
                      {lock && <span className="text-2xs font-bold text-amber-700">يحررها {lock.userName}{staffStation(lock.userId) && ` · ${staffStation(lock.userId)}`}</span>}
                      {s.clipMediaId && <Film className="w-3 h-3 text-blue-500" aria-label="لقطة" />}
                      {!s.clipMediaId && t.clip && <StoryClipLink url={s.clipUrl} slug={s.slug} />}
                      {!!s.graphics?.length && (
                        <button type="button" aria-label={`شارات ${s.slug}`}
                          title={s.graphics.map(g => [graphicNames.get(g.graphicKindId || g.kind) || g.kind, ...graphicDisplayLines(g)].join(' · ')).join('\n')}
                          onClick={() => { setEditorFocus('GRAPHICS'); setEditing(s); }}
                          className="inline-flex min-h-11 min-w-0 max-w-full items-center gap-1 rounded-lg px-1 text-xs font-semibold text-blue-700 hover:bg-blue-50 focus-visible:ring-2 lg:pointer-fine:min-h-9">
                          <bdi dir="ltr">CG×{s.graphics.length}</bdi>
                          <span className="max-w-44 truncate">{s.graphics.map(g => graphicNames.get(g.graphicKindId || g.kind) || g.kind).join('، ')}</span>
                        </button>
                      )}
                      {s.newsId && onOpenNews && (
                        <button type="button" onClick={() => onOpenNews(s.newsId!)} className="text-2xs font-semibold text-blue-700 hover:underline">
                            الخبر {apiService.getNewsCorrections().some(r => r.newsId === s.newsId) ? '· تصحيح مسجل' : ''}
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="p-2 text-center font-semibold text-blue-700 hidden sm:table-cell" title={t.code}>
                    {t.name}
                  </td>
                  <td className="p-2 hidden lg:table-cell">
                    {s.anchorName || <span className="text-slate-500" title="مذيع النشرة؛ لم يُحدَّد مذيع لهذه القصة">{storyPresenter(bulletin, s)}</span>}
                  </td>
                  <td className="p-2 text-center max-sm:[&_select]:max-w-24 max-sm:[&_select]:text-xs">
                    {(() => {
                      // Change the status straight from the rundown: only moves this colleague may make.
                      const options = storyStatusOptions(s, bulletin, actor, !!lock);
                      if (options.length < 2) {
                        return <span className={`text-2xs font-bold px-1.5 py-0.5 rounded ${STATUS_TONE[s.status]}`}>{storyStatusName(s.status)}</span>;
                      }
                      return (
                        <select
                          value={s.status}
                          disabled={batchApproval.busy}
                          aria-label={`حالة «${s.slug}»`}
                          title="تغيير حالة القصة"
                          onChange={async (e) => {
                            const to = e.target.value as BulletinStory['status'];
                            if (to === 'APPROVED' && s.aiAssisted) { setEditing(s); return; }
                            let returnNote: string | undefined;
                            if (to === 'DRAFT' && (approver || s.writerId !== currentUser.id)) {
                              returnNote = (await promptDialog({ title: 'إعادة القصة للتعديل', message: s.slug,
                                label: 'سبب الإعادة للكاتب', required: true, multiline: true, confirmLabel: 'تأكيد الإعادة' }))?.trim();
                              if (!returnNote) return;
                            }
                            const pr = approvalProgress(bulletin, s);
                            toggle(
                              s,
                              { status: to, ...(returnNote ? { returnNote } : {}) },
                              to === 'APPROVED'
                                ? pr.total - pr.done > 1
                                  ? `سُجّل اعتمادك لـ«${s.slug}»؛ بانتظار الخطوة التالية`
                                  : `اعتُمدت «${s.slug}» للهواء`
                                : to === 'READY'
                                  ? `«${s.slug}» جاهزة للاعتماد`
                                  : `أُعيدت «${s.slug}» مسودة`
                            );
                          }}
                          className={`min-h-[44px] max-w-full text-2xs font-bold ps-1 pe-4 sm:ps-1.5 sm:pe-5 py-0.5 rounded border-0 cursor-pointer pointer-fine:sm:min-h-0 ${STATUS_TONE[s.status]}`}
                        >
                          {options.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.name}
                            </option>
                          ))}
                        </select>
                      );
                    })()}
                    <StoryFlagSelect value={s.editorialFlagId} label={`الحالة التحريرية «${s.slug}»`}
                      disabled={!canEdit || !!lock || !!s.killed || batchApproval.busy}
                      onChange={editorialFlagId => void toggle(s, { editorialFlagId }, 'حُفظت الحالة التحريرية للقصة')} />
                    {(() => {
                      const pr = approvalProgress(bulletin, s);
                      return pr.total > 1 && s.status !== 'DRAFT' ? (
                        <span className="block text-2xs text-slate-500 mt-0.5" title={pr.next ? `بانتظار: ${pr.nextName}` : 'اكتمل الاعتماد'}>
                          {pr.done}/{pr.total}
                          {pr.next && s.status === 'READY' ? ` · ${pr.nextName}` : ''}
                        </span>
                      ) : null;
                    })()}
                  </td>
                  <td className="p-2 text-center font-mono rundown-timing-column hidden xl:table-cell" dir="ltr">{mmss(st.read)}</td>
                  <td className="p-2 text-center font-mono rundown-timing-column hidden xl:table-cell" dir="ltr">{st.clip || st.manual ? mmss(st.clip + st.manual) : '—'}</td>
                  <td className="p-2 text-center font-mono font-bold" dir="ltr" title={bulletin.readingWpm && st.read ? `سرعة النشرة ${bulletin.readingWpm} كلمة/دقيقة` : pace && st.read ? `تقدير القراءة: ${pace.wpm} كلمة/دقيقة من ${pace.samples} قراءات في ${pace.sessions} عمليات بث` : undefined}>{mmss(st.total)}</td>
                  <td className="p-2 text-center font-mono text-slate-600 hidden sm:table-cell" dir="ltr">{row ? clockOf(row.front) : '—'}</td>
                  <td className="p-2 text-center font-mono text-slate-600 rundown-timing-column hidden xl:table-cell" dir="ltr">{row ? clockOf(row.back) : '—'}</td>
                  <td className="p-2">
                    <div className="flex items-center justify-center gap-0.5">
                      {canEdit && (
                        <span className="hidden xl:contents">
                          <button type="button" disabled={onAir?.status === 'LIVE'} onClick={() => addStory('READER', undefined, s)}
                            aria-label={`إدراج قصة قبل: ${s.slug}`} title="إدراج قصة قبلها"
                            className="inline-grid size-11 shrink-0 place-items-center rounded-lg text-blue-700 hover:bg-blue-50 disabled:opacity-40 pointer-fine:size-8">
                            <ListPlus size={16} aria-hidden="true" />
                          </button>
                          <button type="button" disabled={idx === 0} onClick={() => attempt(() => apiService.moveBulletinStory(s.id, -1), s.id)} aria-label={`تقديم ${s.slug}`} className="inline-flex items-center justify-center min-h-8 min-w-8 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-30">
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button type="button" disabled={idx === all.length - 1} onClick={() => attempt(() => apiService.moveBulletinStory(s.id, 1), s.id)} aria-label={`تأخير ${s.slug}`} className="inline-flex items-center justify-center min-h-8 min-w-8 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-30">
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      )}
                      {isApprover(bulletin, actor, s) && s.status !== 'APPROVED' && !s.killed && !lock && (
                        <button
                          type="button"
                          disabled={batchApproval.busy}
                          onClick={() => s.aiAssisted ? setEditing(s) : toggle(s, { status: 'APPROVED' }, approvalProgress(bulletin, s).total - approvalProgress(bulletin, s).done > 1 ? `سُجّل اعتمادك لـ«${s.slug}»؛ بانتظار الخطوة التالية` : `اعتُمدت «${s.slug}» للهواء`)}
                          aria-label={`اعتماد ${s.slug} (${approvalProgress(bulletin, s).nextName})`}
                          title={`اعتماد: ${approvalProgress(bulletin, s).nextName}`}
                          className="inline-flex items-center justify-center min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 rounded-lg text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                        </button>
                      )}
                      {canEdit && <button type="button" onClick={() => setActionId(s.id)}
                        aria-haspopup="dialog" aria-label={`إجراءات القصة: ${s.slug}`} title="إجراءات القصة"
                        className="inline-flex size-11 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 sm:size-8">
                        <Ellipsis className="size-4" aria-hidden />
                      </button>}
                    </div>
                  </td>
                  </>
                  )}
                </SortableItem>
              );
            })}
          </SortableList>
        </SizedTable>
      </div>
      </SortableScope>
        <div className={air.length === 1 && blockedStories.size ? 'min-w-0 max-sm:order-first' : 'min-w-0'}>
          <ReadinessPanel issues={readinessIssues} stories={all} users={directory} stations={stations}
            onOpen={(story, issue) => { setEditorFocus(issue.code); setEditing(story); }}
            airStoryCount={air.length} timing={timing} />
        </div>
      </div>

      <ProductionFollowUp entityId={bulletin.id} kind="BULLETIN" storyIds={new Set(all.map(story => story.id))} user={currentUser} />

      {canEdit && actionStory && <Modal isOpen title={`إجراءات القصة: ${actionStory.slug}`} maxWidth="sm" onClose={() => setActionId(null)}>
        <div className="grid gap-1">
          {([
            { icon: ListPlus, label: 'إدراج قصة قبلها', disabled: onAir?.status === 'LIVE', run: () => addStory('READER', undefined, actionStory) },
            { icon: ArrowUp, label: 'تقديم القصة', disabled: actionStory.id === all[0]?.id, run: () => attempt(() => apiService.moveBulletinStory(actionStory.id, -1), actionStory.id) },
            { icon: ArrowDown, label: 'تأخير القصة', disabled: actionStory.id === all.at(-1)?.id, run: () => attempt(() => apiService.moveBulletinStory(actionStory.id, 1), actionStory.id) },
            { icon: EyeOff, label: actionStory.floated ? 'إرجاع إلى التوقيت' : 'تعويم خارج التوقيت', run: () => toggle(actionStory, { floated: !actionStory.floated }, actionStory.floated ? 'عادت القصة للتوقيت' : 'أصبحت القصة عائمة خارج التوقيت') },
            { icon: CircleSlash, label: actionStory.killed ? 'إعادة إلى النشرة' : 'استبعاد من النشرة', run: () => toggle(actionStory, { killed: !actionStory.killed }, actionStory.killed ? 'أُعيدت القصة' : 'استُبعدت القصة') },
          ]).map(({ icon: Icon, label, disabled, run }) => <button key={label} type="button" disabled={disabled}
            className="workspace-popover-item disabled:opacity-40" onClick={() => { setActionId(null); void run(); }}>
            <Icon className="size-4" aria-hidden />{label}
          </button>)}
          {(approver || actionStory.writerId === currentUser.id || can('bulletins.manage')) &&
            <button type="button" className="workspace-popover-item border-t border-slate-200 text-rose-700"
              onClick={async () => {
                setActionId(null);
                if (await confirmDialog(`حذف «${actionStory.slug}» نهائياً من النشرة؟`)) {
                  await attempt(() => apiService.deleteBulletinStory(actionStory.id), actionStory.id, 'bulletinStories', 'حُذفت القصة');
                }
              }}><Trash2 className="size-4" aria-hidden />حذف القصة</button>}
        </div>
      </Modal>}
      <StoryEditor bulletin={bulletin} onExportOgraf={downloadApprovedOgrafPackage} rundown={{ stories: all, timing, follow,
        upcomingAirStartedAt: editor?.upcomingAirStartedAt,
        presenterPace: name => bulletin.readingWpm ?? paces.get(presenterKey(name))?.wpm,
        onSelect: next => {
          if (focusStoryId && editing?.id === focusStoryId) onClearFocusStory?.();
          setInsertBeforeStory(undefined);
          setEditorFocus(undefined);
          setEditing(next);
        },
      }} story={editing} focusIssue={editorFocus} currentUser={currentUser} insertBefore={insertBeforeStory} onClose={() => {
        setEditing(null);
        setInsertBeforeStory(undefined);
        setEditorFocus(undefined);
        if (focusStoryId && editing?.id === focusStoryId) onClearFocusStory?.();
      }} onSaved={(t) => flash(true, t)} />

      {/* Source picker */}
      <FormPage isOpen={!!sendTo} onClose={() => { if (addingSources) return false; setSendTo(null); }} title="نسخ قصص إلى نشرة أخرى" subtitle="تصل كمسودات في آخر النشرة الهدف، ويُعاد اعتمادها هناك" maxWidth="2xl">
        {sendTo && (
          <form
            className="space-y-3"
              onSubmit={async (e) => {
              e.preventDefault();
              const target = others.find((b) => b.id === sendTo.target);
              if (!target || !sendTo.ids.length) return;
                if (addingSources) return;
                setAddingSources(true);
                try {
                  let n = 0;
                  for (const id of sendTo.ids) {
                    const key = `send:${target.id}:${id}`;
                    let copiedId = sourceWrites.current.get(key);
                    if (!copiedId || !apiService.getBulletinStories(target.id).some(s => s.id === copiedId)) {
                      const before = new Set(apiService.getBulletinStories(target.id).map(s => s.id));
                      apiService.copyStoriesToBulletin([id], target.id);
                      copiedId = apiService.getBulletinStories(target.id).find(s => !before.has(s.id))?.id;
                      if (!copiedId) throw new Error('تعذر إنشاء النسخة');
                      sourceWrites.current.set(key, copiedId);
                    }
                    await confirmedWrite('bulletinStories', copiedId);
                    sourceWrites.current.delete(key); n++;
                    setSendTo(current => current ? { ...current, ids: current.ids.filter(x => x !== id) } : null);
                  }
                setSendTo(null);
                notify({ type: 'success', message: `نُسخت ${n} قصة إلى «${target.title}»` });
                } catch (error: any) { notify({ type: 'error', message: error.message || 'تعذر تأكيد النسخ؛ أعد محاولة القصص المتبقية' }); }
                finally { setAddingSources(false); }
            }}
          >
            <label className="block text-xs font-bold text-slate-700">
              النشرة الهدف
              <select disabled={addingSources} required value={sendTo.target} onChange={(e) => setSendTo({ ...sendTo, target: e.target.value })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm bg-white">
                <option value="">اختر النشرة…</option>
                {others
                  .filter((b) => b.status !== 'DONE')
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title} — {b.startTime}
                    </option>
                  ))}
              </select>
            </label>
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-700">القصص ({sendTo.ids.length} من {all.length})</span>
              <span className="flex gap-2">
                <button type="button" disabled={addingSources} onClick={() => setSendTo({ ...sendTo, ids: all.map((x) => x.id) })} className="text-blue-700 font-bold">
                  تحديد الكل
                </button>
                <button type="button" disabled={addingSources} onClick={() => setSendTo({ ...sendTo, ids: [] })} className="text-slate-500 font-bold">
                  إلغاء التحديد
                </button>
              </span>
            </div>
            <ul className="max-h-80 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
              {all.map((x) => (
                <li key={x.id}>
                  <label className="flex items-center gap-2 p-2 text-xs cursor-pointer hover:bg-slate-50">
                    <input
                      type="checkbox"
                      checked={sendTo.ids.includes(x.id)}
                      disabled={addingSources}
                      onChange={(e) => setSendTo({ ...sendTo, ids: e.target.checked ? [...sendTo.ids, x.id] : sendTo.ids.filter((i) => i !== x.id) })}
                    />
                    <span className="font-bold text-slate-800">{x.slug}</span>
                    <span className="text-slate-500">{storyStatusName(x.status)}</span>
                    {x.killed && <span className="text-rose-600">مستبعدة</span>}
                  </label>
                </li>
              ))}
            </ul>
            <div className="flex justify-end gap-2">
              <button type="button" disabled={addingSources} onClick={() => setSendTo(null)} className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold">
                إلغاء
              </button>
              <button type="submit" disabled={addingSources || !sendTo.target || !sendTo.ids.length} className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-xs font-bold">
                نسخ {sendTo.ids.length} قصة
              </button>
            </div>
          </form>
        )}
      </FormPage>
      <FormPage
        isOpen={!!source && !storyWire}
        onClose={closeSourcePicker}
        title={source === 'NEWS' ? 'إضافة من غرفة الأخبار' : source === 'WIRES' ? 'إضافة من مواد الوكالات' : 'نسخ قصص من نشرة أخرى'}
        subtitle="تُضاف كمسودات في آخر النشرة، ثم رتّبها وعدّلها"
        maxWidth="3xl"
      >
        <div className="space-y-3">
          {sourceError && <p role="alert" className="text-sm text-rose-700">{sourceError}</p>}
          <fieldset disabled={addingSources} className="space-y-3">
          {source === 'COPY' ? (
            <select aria-label="النشرة المصدر" value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)} className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs bg-white">
              <option value="">— اختر النشرة —</option>
              {others.map((b) => (
                <option key={b.id} value={b.id}>
                  {arabicDate(b.date)} {b.startTime} — {b.title}
                </option>
              ))}
            </select>
          ) : (
            <input aria-label="بحث" data-autofocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ابحث بالعنوان…" className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs" />
          )}
          <ul className="max-h-[55vh] overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
            {(source === 'NEWS' ? news : source === 'WIRES' ? wires : copyStories).map((item: any) => {
              const on = picked.includes(item.id);
              const already = source === 'NEWS' ? inBulletin.has(item.id) : source === 'COPY' && copiedSources.has(item.id);
              return (
                <li key={item.id}>
                  <label className={`flex items-start gap-2 p-2.5 text-xs cursor-pointer ${on ? 'bg-blue-50' : 'hover:bg-slate-50'}`}>
                    <input type="checkbox" checked={on} disabled={already && !on} onChange={() => setPicked(on ? picked.filter((x) => x !== item.id) : [...picked, item.id])} className="mt-0.5" />
                    <span className="flex-1 min-w-0">
                      <span className="font-bold text-slate-800 block">{source === 'COPY' ? item.slug : item.title}</span>
                      <span className="text-2xs text-slate-500">
                        {source === 'NEWS' && `${NEWS_STATUS[item.status] || item.status} · ${item.authorName || ''}`}
                        {source === 'WIRES' && `${item.sourceName} · ${new Date(item.publishedAt).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' })}`}
                        {source === 'COPY' && `${storyTypeOf(item.type).code} · ${mmss(storyTiming(item, bulletin.readingWpm ?? paceFor(item)?.wpm).total)}`}
                      </span>
                      {already && <span className="text-2xs font-bold text-amber-700 ms-2">موجود في النشرة</span>}
                      {source === 'NEWS' && isUnderEmbargo(item) && <span className="text-2xs font-bold text-rose-700 ms-2">محظور حتى {embargoLabel(item.embargoUntil)}</span>}
                    </span>
                  </label>
                  {source === 'WIRES' && canEdit && <button type="button" onClick={() => setStoryWire(item)}
                    className="mx-3 mb-2 min-h-11 rounded-lg px-2 text-xs font-bold text-blue-800 hover:underline">
                    أضف للقصة · نحو ٧٠ كلمة
                  </button>}
                </li>
              );
            })}
            {source === 'WIRES' && wires.length === 0 && <li className="p-6 text-center text-xs text-slate-500">لا مواد متاحة.</li>}
            {source === 'NEWS' && news.length === 0 && <li className="p-6 text-center text-xs text-slate-500">لا أخبار معتمدة أو منشورة مطابقة.</li>}
          </ul>
          {!!copySelection.length && (
            <section aria-label="معاينة القصص المحددة" className="rounded-lg border border-slate-200 p-3 space-y-2 text-xs">
              <p className="font-bold text-slate-800">المدة المضافة {mmss(copyDuration)} · المدة بعد الإضافة {mmss(timing.total + copyDuration)}</p>
              <p className="text-slate-700">تُضاف النسخ كمسودات في النشرة الحالية.</p>
              <ol className="list-decimal ps-5">
                {copySelection.map(({ story, origin }) => (
                  <li key={story.id} className="break-words">
                    {story.slug} · {origin.title}
                    {targetSources.has(materialSource(story)) && <span className="ms-2 font-semibold text-amber-800">لها مادة من المصدر نفسه في النشرة</span>}
                    {(selectedSourceCounts.get(materialSource(story)) || 0) > 1 && <span className="ms-2 font-semibold text-amber-800">مصدر مكرر في التحديد</span>}
                    <button type="button" aria-label={`إلغاء اختيار ${story.slug}`} onClick={() => setPicked(current => current.filter(id => id !== story.id))} className="min-h-11 px-2 text-blue-700 hover:underline">إلغاء الاختيار</button>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button type="button" onClick={closeSourcePicker} className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl">
              إلغاء
            </button>
            <button type="button" disabled={!picked.length} onClick={() => void addPicked(false)} className={`px-5 py-2 text-xs font-bold rounded-xl disabled:opacity-50 ${source === 'NEWS' && approver ? 'border border-slate-300 text-slate-700 bg-white' : 'bg-blue-600 text-white'}`}>
              إضافة {picked.length ? `(${picked.length})` : ''} للنشرة
            </button>
            {/* The news is already approved upstream: an approver of this bulletin signs it off in the same step. */}
            {reviewGraphics && <p className="text-xs">تُضاف الأخبار ذات الجرافيك كمسوّدات للمراجعة قبل اعتمادها.</p>}
            {source === 'NEWS' && approver && !reviewGraphics && (
              <button type="button" disabled={!picked.length} onClick={() => void addPicked(true)} className="px-5 py-2 text-xs font-bold bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl disabled:opacity-50">
                إضافة واعتماد {picked.length ? `(${picked.length})` : ''}
              </button>
            )}
          </div>
          </fieldset>
        </div>
      </FormPage>
      {storyWire && <WireStoryDraftModal key={storyWire.id} wire={storyWire} user={currentUser} bulletinId={bulletin.id}
        onClose={() => setStoryWire(null)} onSaved={(_target, storyId) => {
          setStoryWire(null);
          closeSourcePicker();
          setEditing(apiService.getBulletinStories(bulletin.id).find(story => story.id === storyId) ?? null);
          flash(true, 'حُفظ نص مادة الوكالة كمسودة قصة.');
        }} />}

      {/* Bulletin details */}
      <FormPage isOpen={!!meta} onClose={() => { if (savingMeta) return false; setMeta(null); }} title="بيانات النشرة" maxWidth="xl">
        {meta && (
          <form onSubmit={saveMeta} className="space-y-3">
            <EditLeaseNotice lease={metaLease} />
            {metaError && <p role="alert" className="text-sm text-rose-700">{metaError}</p>}
            <fieldset disabled={savingMeta} className="space-y-3">
            <label className="block text-xs font-bold text-slate-700">
              العنوان
              <input required value={meta.title} onChange={(e) => setMeta({ ...meta, title: e.target.value })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm font-bold" />
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <label className="block text-xs font-bold text-slate-700">
                النوع
                <select value={meta.kind} onChange={(e) => setMeta({ ...meta, kind: e.target.value as BulletinKind })} className="mt-1 w-full px-2 py-2.5 border border-slate-300 rounded-xl text-xs bg-white">
                  {bulletinKindsOf(settings).map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-bold text-slate-700">
                التاريخ
                <GregorianDateField type="date" required value={meta.date} onChange={(e) => setMeta({ ...meta, date: e.target.value })} className="mt-1 w-full px-2 py-2.5 border border-slate-300 rounded-xl text-xs" />
              </label>
              <label className="block text-xs font-bold text-slate-700">
                الموعد
                <input type="time" required value={meta.startTime} onChange={(e) => setMeta({ ...meta, startTime: e.target.value })} className="mt-1 w-full px-2 py-2.5 border border-slate-300 rounded-xl text-xs" />
              </label>
              <label className="block text-xs font-bold text-slate-700">
                المدة (دقائق)
                <input type="number" min={1} step="any" required value={meta.minutes} onChange={(e) => setMeta({ ...meta, minutes: e.target.value })} className="mt-1 w-full px-2 py-2.5 border border-slate-300 rounded-xl text-xs" />
              </label>
            </div>
            <label className="block text-xs font-bold text-slate-700">
              سرعة القراءة للنشرة (كلمة في الدقيقة)
              <input type="number" dir="ltr" min={60} max={300} placeholder="تلقائي" value={meta.readingWpm ?? ''}
                onChange={e => setMeta({ ...meta, readingWpm: e.target.value ? e.target.valueAsNumber : undefined })}
                className="mt-1 w-full rounded-xl border border-slate-300 px-2 py-2.5 text-xs" />
              <span className="mt-1 block font-normal">اتركها فارغة لاحتساب سرعة كل مذيع من قراءاته السابقة أو استخدام السرعة الافتراضية.</span>
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <span className="block text-xs font-bold text-slate-700">
                <UserNameSelect caption="محرر النشرة"
                  value={meta.editorId || ''}
                  disabled={!can('bulletins.manage')}
                  onChange={(e) => setMeta({ ...meta, editorId: e.target.value || undefined })}
                  className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs bg-white"
                >
                  <option value="">— بدون —</option>
                  {users
                    .filter((u) => RbacService.hasPermission(u, 'bulletins.edit') || RbacService.hasPermission(u, 'bulletins.approve'))
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.fullName}
                      </option>
                    ))}
                </UserNameSelect>
              </span>
              <label className="block text-xs font-bold text-slate-700">
                المذيعون
                <ProductionNameField kind="PRESENTER" label="المذيعون" multiple value={meta.anchorsText} onChange={anchorsText => setMeta({ ...meta, anchorsText })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs" />
              </label>
            </div>
            <label className="block text-xs font-bold text-slate-700">
              الاستوديو
              <ProductionNameField kind="STUDIO" label="الاستوديو" value={meta.studioName || ''} onChange={studioName => setMeta({ ...meta, studioName })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs" />
            </label>
            <ApprovalChainEditor
              value={meta.approvalSteps}
              onChange={(approvalSteps) => setMeta({ ...meta, approvalSteps })}
              disabled={!can('bulletins.manage')}
              editorName={users.find((u) => u.id === meta.editorId)?.fullName}
            />
            {!can('bulletins.manage') && <p className="text-2xs text-slate-500">تغيير مسار الاعتماد لمسؤولي النشرات.</p>}
            <div className="flex flex-wrap justify-between gap-2 pt-3 border-t border-slate-100">
              {can('bulletins.manage') && onAir?.status !== 'LIVE' ? (
                <button
                  type="button"
                  onClick={async () => {
                    if (!(await confirmDialog(`نقل «${bulletin.title}» إلى السلة؟`))) return;
                    if (!await attempt(() => apiService.deleteBulletin(bulletin.id), bulletin.id, 'bulletins')) return;
                    setMeta(null);
                    onBack();
                  }}
                  className="px-4 py-2 text-xs font-bold text-rose-700 hover:bg-rose-50 rounded-xl"
                >
                  نقل النشرة إلى السلة
                </button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                <button type="button" onClick={() => setMeta(null)} className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl">
                  إلغاء
                </button>
                <button type="submit" disabled={metaBlocked || savingMeta} className="px-5 py-2 text-xs font-bold disabled:opacity-50 bg-blue-600 text-white rounded-xl">
                  {savingMeta ? 'جارٍ تأكيد الحفظ...' : 'حفظ'}
                </button>
              </div>
            </div>
            </fieldset>
          </form>
        )}
      </FormPage>

      <TeleprompterModal isOpen={prompter} onClose={() => setPrompter(false)} kind="bulletin" segments={prompter ? readerCopy() as unknown as RundownSegment[] : []} episodeTitle={bulletin.title} episodeId={bulletin.id} userId={currentUser.id} />
    </div>
  );
};
