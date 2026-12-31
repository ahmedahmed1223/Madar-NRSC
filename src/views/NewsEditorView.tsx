import { GregorianDateField } from '../components/common/GregorianDateReadback';
import { workspaceDraftStorage, sharedTerminalEnabled } from '../services/sharedTerminal';
import { ApprovedOgrafPicker } from '../components/bulletins/ApprovedOgrafPicker';
import { linkedGraphicVideos, useOgrafInstances } from '../components/bulletins/ografInstanceDraft';
import { PrivateOgrafRehearsal } from '../components/bulletins/PrivateOgrafRehearsal';
import { assignedWorkOnly } from '../shared/assignedWork';
import { ApprovedOgrafFields } from '../components/bulletins/ApprovedOgrafFields';
import { boundStaticOgrafSchema } from '../shared/ografEditorialFields';
import { sameApprovedOgrafReference, type ApprovedOgrafReference } from '../shared/ografStory';
import type { BoundStaticOgrafUsage } from '../types';
import { newsReadiness, type GraphicCheck } from '../shared/editorialReadiness';
import { matchesShortcutKey } from '../shared/keyboard';
import { EditorialStage } from '../components/common/EditorialStage';
import { EditorialReadiness } from '../components/common/EditorialReadiness';
import { EditorialReturnNote } from '../components/common/EditorialReturnNote';
import { EditAvailableNotice, EditLeaseNotice } from '../components/common/EditLeaseNotice';
import { NewsRundownAction } from '../components/news/NewsRundownAction';
import { notify } from '../services/notify';
import { authClient } from '../services/authClient';
import { ReviewThreads, type ReviewSeed } from '../components/editor/ReviewThreads';
import { FieldBreakingForm } from '../components/news/FieldBreakingForm';
import { NewsDeskHandoff } from '../components/news/NewsDeskHandoff';
import { spokenReadTime } from '../shared/readTime';
import { dataStore, QUEUED_MESSAGE } from '../services/dataStore';
import { claimReview, passQuality, releaseReview, closeBreakingRequest } from '../services/newsReview';
import { acknowledgeRevision } from '../services/newsReview';
import { RevisionRecipient } from '../components/news/RevisionRecipient';
import { correctionChoices, newsApprovalBlock, urgentApprovalAllowed, type NewsDecisionOptions } from '../shared/newsApproval';
import { activeReviewClaim, canRequestBreaking, canReviewNews, claimDenial, isQualityPassed, qualityPassDenial } from '../shared/newsWorkflow';
import { categoryTree } from '../shared/newsCategories';
import { NewsDelivery } from '../components/news/NewsDelivery';
import { digitalApprovalStatus, digitalCopyOf, digitalPackageError, hasDigitalCopy } from '../shared/digitalPublishing';
import { emptyEditorialPublishing } from '../shared/editorialStylebook';
import { EditorialPublishingPanel } from '../components/editor/EditorialPublishingPanel';
import { appLocale, zoneOptions } from '../shared/dateFormat';
import { PronunciationPanel } from '../components/rundown/PronunciationPanel';
import { NewsCorrectionsPanel } from '../components/editor/NewsCorrectionsPanel';
import { matchingPronunciations } from '../shared/pronunciation';
import { confirmDialog, promptDialog } from '../services/dialogs';
import { contentDenial, fieldIntake, isBreakingLive, isUnderEmbargo, plainText } from '../shared/newsWorkflow';
import { reviewRoute, sameReviewTarget, type ReviewStage } from '../shared/newsReviewQueue';
import { NewsTimeHint } from '../components/news/NewsTimeHint';
import { newsTimeLabel } from '../services/newsTime';
import { newsWallInstant } from '../shared/newsTime';
import { toLocalInputValue, fromLocalInputValue } from '../shared/dates';
import { RequestFormPage, RequestDraft } from '../components/requests/RequestFormPage';
import { MessageOriginLabel } from '../components/messages/MessageOriginLabel';
import { apiService } from '../services/api';
import React, { useState, useEffect, useMemo, useRef, useImperativeHandle, type Ref } from 'react';
import { Modal } from '../components/common/Modal';
import { useNewsDraftPersistence } from '../hooks/useNewsDraftPersistence';
import { NewsDraftRecoveryPanel } from '../components/editor/NewsDraftRecoveryPanel';
import { newsDraftKey } from '../shared/newsDraftKey';
import { stationsOf } from '../shared/stations';
import { NewsVideo, primaryVideoUrl, videosError, videosOf } from '../shared/newsVideos';
import {
  Save,
  Send,
  CheckCircle,
  Radio,
  ArrowRight,
  Flame,
  History,
  Info,
  Clock,
  Lock,
  ShieldCheck,
  Hand,
  SkipForward,
  MessageSquarePlus,
  CornerUpLeft,
  Sparkles,
  SpellCheck,
  Tv,
} from 'lucide-react';
import { NewsItem, NewsStatus, NewsPriority, User, Category, NewsSource } from '../types';
import { RichTextEditor } from '../components/editor/RichTextEditor';
import { Badge } from '../components/common/Badge';
import { RbacService } from '../services/rbacService';
import { useNewsEditLock } from '../hooks/useNewsEditLock';
import { NewsHistoryModal } from '../components/news/NewsHistoryModal';
import { NEWS_STATUS_LABELS, availableTransitions, canEditNewsContent, transitionDenial } from '../shared/newsWorkflow';
import type { Story, NewsDraftSeed } from '../types';
import { LowerThirdGeneratorModal } from '../components/editor/LowerThirdGeneratorModal';
import { editorialDefaults } from '../shared/editorialDefaults';
import { selectedEditorialParagraph } from '../components/editor/editorialParagraphReview';
import { NewsEditorEvidence } from '../components/editor/NewsEditorEvidence';
import { AiNewsCoPilotModal } from '../components/editor/AiNewsCoPilotModal';
import { FieldUndo } from '../components/editor/AiFieldActions';
import { fieldKeywords, fieldParagraphs, type FieldCommand } from '../shared/aiFieldCommands';
import { FieldTool } from '../components/editor/FieldTool';
import { WorkspaceAiInsertionReview, workspaceAiInsertionParagraphs, type WorkspaceAiInsertionOriginal, type WorkspaceAiInsertionTarget } from '../components/editor/WorkspaceAiInsertionReview';
import { draftDifferences, selectedDraftFields, privateRehearsalSchema, type PrivateRehearsal, type DraftDifference } from '../shared/newsDraftRecovery';
import { NewsMetadataPanel } from '../components/editor/NewsMetadataPanel';
import { newsMediaTimelineSchema, newsTimelineError, type NewsMediaCue } from '../shared/newsMediaTimeline';
import { bulletinClipSource } from '../shared/bulletinMediaReview';
import type { TimelineSource } from '../components/news/NewsTimelinePreview';
import { Clapperboard, FilePenLine } from 'lucide-react';

const NewsMediaTimeline = React.lazy(() => import('../components/news/NewsMediaTimeline').then(m => ({ default: m.NewsMediaTimeline })));
import { NewsStoryFields } from '../components/news/NewsStoryFields';
import { NewsAttribution } from '../components/news/NewsAttribution';
import { NewsBroadcastToolsBar } from '../components/editor/NewsBroadcastToolsBar';
import { NewsStatusTransitionModal } from '../components/editor/NewsStatusTransitionModal';
import { AiReviewBadge, AiReviewCheck } from '../components/editor/AiHumanReview';
import { WorkFocusRecordLinks } from '../components/workFocus/WorkFocusRecordLinks';
import { useEditorialArchiveTrigger } from '../components/archive/EditorialArchivePanel';
import { useUiStyle } from '../hooks/useUiStyle';

export type WorkspaceNewsSaveOutcome = { state: 'saved'; item: NewsItem } | { state: 'queued' } | { state: 'failed' };

type NewsEditorPayload = Partial<NewsItem> & { expectedUpdatedAt?: string };

export type WorkspaceNewsEditor = {
  prepareSwitch: () => boolean;
  requestClose: (finish: () => void) => void;
  previewAiInsertion: (text: string) => boolean;
};

interface NewsEditorViewProps {
  recordWorkspace?: Ref<WorkspaceNewsEditor>;
  recordDatabaseId?: string;
  newsItem?: NewsItem | null;
  initialBreaking?: boolean;
  /** Stable identity of a new story tab; omitted for existing stories and explicit legacy recovery. */
  workspaceDraftId?: string;
  /** Converts the originating tab only after its exact local snapshot is cleared. */
  onWorkspaceSave?: (newsData: NewsEditorPayload) => Promise<WorkspaceNewsSaveOutcome>;
  onWorkspaceCommit?: (saved: NewsItem, options: { stay: boolean }) => void;
  currentUser: User;
  categories: Category[];
  sources: NewsSource[];
  stories?: Story[];
  /** Prefilled fields for a new story (e.g. written from an agency wire). */
  seed?: NewsDraftSeed;
  /** Pre-links a new story to a coverage (from the stories desk). */
  defaultStoryId?: string;
  /** Returns the saved story, or null if the save was refused. */
  onSave: (newsData: NewsEditorPayload, opts?: { stay?: boolean }) => Promise<NewsItem | null>;
  onUpdateStatus: (newsId: string, toStatus: NewsStatus, comment?: string, scheduledDate?: string, decision?: NewsDecisionOptions) => Promise<boolean | 'queued'>;
  onCancel: () => void;
  reviewStage?: ReviewStage;
  onNextReview?: (id: string) => void;
  reviewing?: boolean;
  /** The filtered review queue this story was opened from (for «3 من 18»). */
  reviewQueue?: string[];
}

export const NewsEditorView: React.FC<NewsEditorViewProps> = ({
  recordWorkspace,
  recordDatabaseId,
  newsItem,
  initialBreaking,
  workspaceDraftId,
  onWorkspaceSave,
  onWorkspaceCommit,
  currentUser,
  categories,
  sources,
  stories = [],
  defaultStoryId,
  seed,
  onSave,
  onUpdateStatus,
  onCancel,
  reviewStage = 'ALL',
  onNextReview,
  reviewing = false,
  reviewQueue = [],
}) => {
  const [storyId, setStoryId] = useState<string>(defaultStoryId || '');
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [focusWriting, setFocusWriting] = useState(false);
  const [showWritingHelp, setShowWritingHelp] = useState(false);
  const writingBody = useRef<HTMLDivElement>(null);
  const writingHelp = useRef<HTMLElement>(null);
  const writingPosition = useRef<{
    anchor: Node; anchorOffset: number; focus: Node; focusOffset: number; viewportY: number;
  } | null>(null);
  const [scheduleAt, setScheduleAt] = useState('');
  // Version of the story this editor is based on; a different server copy means someone else saved.
  const [baseUpdatedAt, setBaseUpdatedAt] = useState<string | undefined>(newsItem?.updatedAt);
  const loadedSnapshotRef = useRef<string>('');

  const can = (perm: string) => RbacService.hasPermission(currentUser, perm);
  const defaults = editorialDefaults(apiService.getSettings(), newsItem?.stationId ?? currentUser.stationId);
  const canUseEditorialAi = defaults.editorAssistantEnabled && RbacService.canUseModule(currentUser, 'editorialAi');
  // Whether this person may change the story at all (before looking at locks).
  const editableStory = canEditNewsContent(can, currentUser.id, newsItem);
  const lock = useNewsEditLock(newsItem?.id, editableStory);
  const lockHolder = lock.holder || lock.readerSees;
  const advisory = defaults.editorialLockMode === 'warn' && !!lock.holder && !lock.holder.revokedAt && editableStory;
  const lockedByOther = (lock.status === 'locked' && !advisory) || !!lock.readerSees;
  const startsInFieldForm = !newsItem && !!initialBreaking && canRequestBreaking(can);
  const [fieldBreaking, setFieldBreaking] = useState(startsInFieldForm);
  const [fieldLine, setFieldLine] = useState('');
  const [rehearsal, setRehearsal] = useState<PrivateRehearsal | null>(null);
  const isFieldForm = fieldBreaking && !newsItem && !rehearsal && canRequestBreaking(can);
  const initialLocation = startsInFieldForm
    ? stationsOf(apiService.getSettings()).find(s => s.id === currentUser.stationId)?.name ?? ''
    : 'المقر الرئيسي';
  const [title, setTitle] = useState('');
  const [shortTitle, setShortTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [content, setContent] = useState('');
  const [digitalDraft, setDigitalDraft] = useState(() => digitalCopyOf(newsItem?.digitalPackage));
  const studioPilot = import.meta.env.VITE_MADAR_GRAPHICS_STUDIO_DRAFTS !== 'false';
  const [grafCheck, setGrafCheck] = useState<GraphicCheck>('unknown');
  const [grafDraft, setGrafDraft] = useState<BoundStaticOgrafUsage | null>(newsItem?.approvedOgrafUsage ?? null);
  const instances = useOgrafInstances(newsItem?.ografInstances);
  const pickGraf = (reference: ApprovedOgrafReference | null) => {
    if (!sameApprovedOgrafReference(reference, grafDraft?.reference)) {
      setGrafDraft(reference ? { mode: 'static', reference, values: [] } : null);
    }
  };
  const categoryOptions = useMemo(() => categoryTree(categories).filter(({ category }) => !category.mergedIntoId || category.id === newsItem?.categoryId), [categories, newsItem?.categoryId]);
  const [categoryId, setCategoryId] = useState('');
  const [editorialFlagId, setEditorialFlagId] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [priority, setPriority] = useState<NewsPriority>(defaults.defaultNewsPriority);
  const [locationName, setLocationName] = useState(initialLocation);
  const [eventDate, setEventDate] = useState(() => toLocalInputValue());
  const [mainImageUrl, setMainImageUrl] = useState('');
  const [videos, setVideos] = useState<NewsVideo[]>([]);
  const [keywords, setKeywords] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [isBreaking, setIsBreaking] = useState(false);
  const [aiAssisted, setAiAssisted] = useState(!!newsItem?.aiAssisted);
  const [aiReviewVersion, setAiReviewVersion] = useState<number>();
  const [internalNotes, setInternalNotes] = useState('');
  // Embargo as a local datetime-local value ('' = none).
  const [embargoUntil, setEmbargoUntil] = useState('');
  const [embargoNote, setEmbargoNote] = useState('');
  const [mediaIds, setMediaIds] = useState<string[]>([]);
  const [mediaTimeline, setMediaTimeline] = useState<NewsMediaCue[]>([]);
  const [workspaceTab, setWorkspaceTab] = useState<'text' | 'montage' | 'graphics'>('text');
  const tabKey = React.useId();
  const [requestDraft, setRequestDraft] = useState<RequestDraft | null>(null);
  const [requestNotice, setRequestNotice] = useState<string | null>(null);

  const [statusComment, setStatusComment] = useState('');
  const [revisionUserId, setRevisionUserId] = useState('');
  const [decisionItem, setDecisionItem] = useState<NewsItem>();
  const showCommentModal = !!decisionItem;
  const [pendingStatus, setPendingStatus] = useState<NewsStatus | null>(null);
  const needsAiReview = pendingStatus === 'APPROVED' && decisionItem?.status === 'UNDER_REVIEW' && aiAssisted;

  // Broadcast Production State
  const [graphicsSource, setGraphicsSource] = useState<'toolbar' | 'ticker'>();
  const [assistant, setAssistant] = useState<{
    command?: FieldCommand;
    paragraph?: ReturnType<typeof selectedEditorialParagraph>;
    initialMode?: 'TV_REWRITE' | 'PROMPTER_POLISH' | 'PROOFREAD' | 'HEADLINES' | 'ANCHOR_LEAD';
    headlineTarget?: 'title' | 'shortTitle';
    initialInstruction?: string;
    fullDiacritics?: boolean;
  } | null>(null);
  const [selectedParagraph, setSelectedParagraph] = useState<ReturnType<typeof selectedEditorialParagraph>>();
  const [workspaceAiInsertion, setWorkspaceAiInsertion] = useState<{ key: number; text: string; original: WorkspaceAiInsertionOriginal } | null>(null);
  const workspaceAiInsertionKey = useRef(0);
  const [hasEmergencyDraft, setHasEmergencyDraft] = useState(false);
  const [draftComparison, setDraftComparison] = useState<{
    key: string; raw: string; snapshot: string; version?: string; fields: DraftDifference[];
    selected: string[]; hasOriginal: boolean; original: boolean;
  }>();
  const [draftVersionChanged, setDraftVersionChanged] = useState(false);
  const [copiedPrompter, setCopiedPrompter] = useState(false);


  const DIRECTIVE_PRESETS = [
    '[للمذيع: نبرة جادة والتركيز على الأرقام]',
    '[للمخرج: كاميرا 2 عند الدقيقة الأولى]',
    '[التحقق من صحة نطق الأسماء الأجنبية]',
    '[إدراج شارة جرافيكس CG عند الفقرة 2]',
  ];

  // Quick picks come from the station's own media library (latest images).
  const IMAGE_PRESETS = useMemo(
    () =>
      apiService
        .getMedia()
        .filter((m) => m.mediaType === 'IMAGE' && (m.url || m.fileUrl))
        .slice(0, 6)
        .map((m) => ({ label: (m.title || m.originalName || m.fileName || 'صورة').slice(0, 24), url: (m.url || m.fileUrl)! })),
    []
  );


  // Drafts are per user so colleagues sharing a workstation never see each other's unsaved text.
  const standaloneFieldDraft = startsInFieldForm && !workspaceDraftId;
  const standbyDraftDatabase = standaloneFieldDraft ? dataStore.workspaceDatabase(currentUser.id) : null;
  const supportsLocalDraft = !standaloneFieldDraft || !!standbyDraftDatabase;
  const draftKey = newsDraftKey(currentUser.id, newsItem?.id,
    standaloneFieldDraft ? 'standalone-field-breaking:' + (standbyDraftDatabase || '') : workspaceDraftId, recordDatabaseId);

  const handleApplyAiChanges = (data: {
    keywords?: string[];
    title?: string;
    summary?: string;
    content?: string;
    shortTitle?: string;
  }) => {
    setAiAssisted(true);
    if (data.title) setTitle(data.title);
    if (data.shortTitle) setShortTitle(data.shortTitle);
    if (data.keywords) setKeywords(data.keywords);
    if (data.summary) setSummary(data.summary);
    if (data.content) setContent(data.content);
    setContentError(previous => previous && data[previous.field] ? null : previous);
  };

  const [fieldUndo, setFieldUndo] = useState<{ key: string; after: string; restore: () => void }>();
  const fieldVersion = (patch: Parameters<typeof handleApplyAiChanges>[0] = {}) =>
    JSON.stringify({ title, shortTitle, summary, content, keywords, ...patch });
  const previousField = (command: FieldCommand) => {
    switch (command) {
      case '/عناوين': return title;
      case '/عاجل': return shortTitle;
      case '/كلمات-مفتاحية': return keywords.join('، ');
      case '/اختصار-للهواء': return plainText(content);
      case '/كايران': return '';
      default: return summary;
    }
  };
  const applyField = (command: FieldCommand, value: string) => {
    const patch = command === '/عناوين' ? { title: value }
      : command === '/عاجل' ? { shortTitle: value }
      : command === '/كلمات-مفتاحية' ? { keywords: fieldKeywords(value) }
      : command === '/كايران' ? { content: content + fieldParagraphs('[CG_TOPIC: ' + value + ']') }
      : command === '/اختصار-للهواء' ? { content: fieldParagraphs(value) }
      : { summary: value };
    setFieldUndo({ key: draftKey, after: fieldVersion(patch), restore: () => {
      setTitle(title); setShortTitle(shortTitle); setSummary(summary); setContent(content); setKeywords(keywords);
      setAiAssisted(aiAssisted);
    } });
    handleApplyAiChanges(patch);
  };

  // One read-time figure (the same function as the body editor's footer): the lead and the body.
  const textStats = useMemo(() => {
    const spoken = spokenReadTime(summary, content);
    const chars = [summary, content.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ')].map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ').length;
    return { words: spoken.words, chars, readingSeconds: spoken.seconds, timeFormatted: spoken.clock, label: spoken.label };
  }, [summary, content]);

  const normalizedGrafDraft = grafDraft ? { ...grafDraft,
    values: grafDraft.values.map(field => ({ ...field, text: field.text.trim() })).filter(field => field.text) } : null;
  const formFields = () => ({
    ...(aiAssisted && { aiAssisted: true }),
    title,
    shortTitle,
    summary,
    content,
    digitalDraft,
    ...(studioPilot ? { grafDraft: normalizedGrafDraft, ografInstances: instances.saved } : {}),
    ...(!newsItem && rehearsal ? { privateRehearsal: rehearsal } : {}),
    categoryId,
    editorialFlagId,
    sourceId,
    priority,
    locationName,
    eventDate,
    mainImageUrl,
    videos,
    keywords,
    isBreaking,
    internalNotes,
    storyId,
    mediaIds,
    mediaTimeline,
    embargoUntil,
    embargoNote,
    tagInput,
    fieldBreaking,
    fieldLine,
  });
  const { isDirty, preserveOriginal, draftSavedMinute, draftStorageFailed, clearDraft: clearPersistedDraft, persistNow: persistDraft, fieldsRef: formFieldsRef } = useNewsDraftPersistence({
    draftKey,
    fields: formFields(),
    baseline: loadedSnapshotRef,
    baseUpdatedAt,
    canPersist: supportsLocalDraft && (editableStory || isFieldForm) && !lockedByOther && !hasEmergencyDraft,
  });

  const clearDraft = (expectedSnapshot?: string) => {
    const cleared = clearPersistedDraft(expectedSnapshot);
    setHasEmergencyDraft(false);
    setDraftComparison(undefined);
    return cleared;
  };

  const compareEmergencyDraft = (original = false) => {
    try {
      const raw = workspaceDraftStorage().getItem(draftKey);
      if (!raw) throw new Error();
      const draft = JSON.parse(raw);
      const current = formFields();
      const fields = draftDifferences(current, original ? draft.originalDraft : draft, !newsItem && canRequestBreaking(can), !newsItem);
      setDraftVersionChanged(!!newsItem && draft.baseUpdatedAt !== newsItem.updatedAt);
      setDraftComparison({
        key: draftKey, raw, snapshot: JSON.stringify(current), version: newsItem?.updatedAt, fields,
        selected: [], hasOriginal: !!draft.originalDraft, original,
      });
    } catch {
      setDraftComparison(undefined);
      notify({ type: 'warning', message: 'تعذّرت قراءة المسودة المحلية. أعد فتح الخبر.' });
    }
  };
  const checkForDraft = (serverUpdatedAt: string | undefined) => {
    if (!supportsLocalDraft) return;
    try {
      const raw = workspaceDraftStorage().getItem(draftKey);
      if (!raw) return;
      const draft = JSON.parse(raw);
      if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return;
      const sameBase = !newsItem?.id || draft.baseUpdatedAt === serverUpdatedAt;
      const { savedAt: _s, baseUpdatedAt: _b, originalDraft, ...fields } = draft;
      const differs = JSON.stringify({ ...JSON.parse(loadedSnapshotRef.current || '{}'), ...fields }) !== loadedSnapshotRef.current;
      if (!differs && !originalDraft) {
        // The server already holds this text (e.g. sent after the connection came back): nothing to recover.
        if (newsItem?.id) workspaceDraftStorage().removeItem(draftKey);
      } else if ((workspaceDraftId || standaloneFieldDraft) && !newsItem?.id) {
        // Both paths are account scoped: the exact workspace tab or the dedicated quick-form entry.
        // Neither adopts text from the legacy catch-all slot.
        if (editableStory || (!newsItem && startsInFieldForm)) restoreDraftFields(draft);
      } else if (sameBase) {
        setHasEmergencyDraft(true);
      } else {
        setDraftVersionChanged(true);
        setHasEmergencyDraft(true);
      }
    } catch {
      // ignore
    }
  };

  const restoreDraftFields = (parsed: Partial<ReturnType<typeof formFields>> & { videoUrl?: string }) => {
    if (parsed.title !== undefined) setTitle(parsed.title);
    if (parsed.shortTitle !== undefined) setShortTitle(parsed.shortTitle);
    if (parsed.summary !== undefined) setSummary(parsed.summary);
    if (parsed.content !== undefined) setContent(parsed.content);
    if (parsed.digitalDraft !== undefined) setDigitalDraft(digitalCopyOf(parsed.digitalDraft));
    if (!newsItem && parsed.privateRehearsal) {
      const local = privateRehearsalSchema.safeParse(parsed.privateRehearsal);
      if (local.success) setRehearsal(local.data);
    }
    if (studioPilot) instances.restore(parsed.ografInstances);
    if (studioPilot && parsed.grafDraft !== undefined) {
      if (parsed.grafDraft === null) setGrafDraft(null);
      else {
        const parsedGraphics = boundStaticOgrafSchema.safeParse(parsed.grafDraft);
        if (parsedGraphics.success) setGrafDraft(parsedGraphics.data);
      }
    }
    if (parsed.categoryId !== undefined) setCategoryId(parsed.categoryId);
    if (typeof parsed.editorialFlagId === 'string') setEditorialFlagId(parsed.editorialFlagId);
    if (parsed.sourceId !== undefined) setSourceId(parsed.sourceId);
    if (parsed.priority) setPriority(parsed.priority);
    if (parsed.locationName !== undefined) setLocationName(parsed.locationName);
    if (parsed.eventDate) setEventDate(parsed.eventDate);
    if (parsed.mainImageUrl !== undefined) setMainImageUrl(parsed.mainImageUrl);
    if (Array.isArray(parsed.videos)) setVideos(parsed.videos);
    else if (parsed.videoUrl) setVideos(videosOf({ videoUrl: parsed.videoUrl }));
    if (Array.isArray(parsed.keywords)) setKeywords(parsed.keywords);
    if (parsed.isBreaking !== undefined) setIsBreaking(parsed.isBreaking);
    if (parsed.aiAssisted) setAiAssisted(true);
    if (parsed.internalNotes !== undefined) setInternalNotes(parsed.internalNotes);
    if (parsed.storyId !== undefined) setStoryId(parsed.storyId);
    if (Array.isArray(parsed.mediaIds)) setMediaIds(parsed.mediaIds);
    const cut = newsMediaTimelineSchema.safeParse(parsed.mediaTimeline);
    if (cut.success) setMediaTimeline(cut.data);
    if (parsed.embargoUntil !== undefined) setEmbargoUntil(parsed.embargoUntil);
    if (parsed.embargoNote !== undefined) setEmbargoNote(parsed.embargoNote);
    if (parsed.tagInput !== undefined) setTagInput(parsed.tagInput);
    if (!newsItem && canRequestBreaking(can)) {
      if (typeof parsed.fieldBreaking === 'boolean' && (editableStory || parsed.fieldBreaking)) setFieldBreaking(parsed.fieldBreaking);
      if (typeof parsed.fieldLine === 'string') setFieldLine(parsed.fieldLine);
    }
  };

  const recoveryContext = useRef('');
  const context = JSON.stringify([draftKey, newsItem?.updatedAt, baseUpdatedAt, lock.status, editableStory, lockedByOther]);
  recoveryContext.current = context;
  const comparison = draftComparison?.key === draftKey && draftComparison.version === newsItem?.updatedAt &&
    draftComparison.snapshot === JSON.stringify(formFields()) ? draftComparison : undefined;

  const handleRestoreEmergencyDraft = async () => {
    if (!canEditContent || newerVersionAvailable || saving) return;
    try {
      const raw = workspaceDraftStorage().getItem(draftKey);
      if (!raw || (comparison && raw !== comparison.raw)) return compareEmergencyDraft();
      const draft = JSON.parse(raw);
      const conflict = !!newsItem && draft.baseUpdatedAt !== newsItem.updatedAt;
      if (!comparison && (conflict || draftComparison || draft.originalDraft)) return compareEmergencyDraft();
      const current = formFields();
      const fields = comparison?.fields ?? draftDifferences(current, draft, !newsItem && canRequestBreaking(can), !newsItem);
      const keys = comparison?.selected ?? fields.map(field => field.key);
      if (!keys.length) return;
      if (comparison && !(await confirmDialog({
        title: conflict ? 'استعادة مسودة من إصدار سابق' : 'استعادة الحقول المحددة',
        message: 'سيُستبدل في المحرر فقط ما اخترته من الحقول التالية. ' +
          fields.filter(field => keys.includes(field.key)).map(field => field.label).join('، '),
        confirmLabel: 'استعادة للمراجعة',
      }))) return;
      if (context !== recoveryContext.current || JSON.stringify(formFieldsRef.current()) !== JSON.stringify(current) ||
          raw !== workspaceDraftStorage().getItem(draftKey) || savingRef.current) {
        setDraftComparison(undefined);
        notify({ type: 'warning', message: 'تغيّرت النسخة أثناء المراجعة. قارن الحقول مجددًا.' });
        return;
      }
      if (comparison) preserveOriginal(draft.originalDraft ?? draft);
      if ((comparison && draft.originalDraft?.aiAssisted) || draft.aiAssisted) setAiAssisted(true);
      restoreDraftFields(selectedDraftFields(current, fields, keys));
      setHasEmergencyDraft(false);
      setDraftComparison(undefined);
    } catch {
      notify({ type: 'warning', message: 'تعذّرت استعادة المسودة المحلية.' });
    }
  };

  const handleCopyPrompterText = () => {
    const cleanContent = content
      .replace(/<h[1-6][^>]*>(.*?)<\/h[1-6]>/gi, '\n--- $1 ---\n')
      .replace(/<p[^>]*>(.*?)<\/p>/gi, '$1\n\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ')
      .trim();

    const prompterScript = `[TITLE: ${title}]\n[LOCATION: ${locationName}]\n[DURATION: ${textStats.timeFormatted}]\n\n${summary ? `=== مقدمة المذيع ===\n${summary}\n\n` : ''}=== نص التقرير ===\n${cleanContent}`;

    navigator.clipboard.writeText(prompterScript);
    setCopiedPrompter(true);
    setTimeout(() => setCopiedPrompter(false), 2500);
  };

  const handleInsertCgTag = (tag: string) => {
    setContent((prev) => `${prev}<p><strong>${tag}</strong></p>`);
  };

  /** Loads a server copy into the form and marks it as the clean baseline. */
  const loadFromItem = (item: NewsItem) => {
    const fields = {
      ...(item.aiAssisted && { aiAssisted: true }),
      title: item.title || '',
      shortTitle: item.shortTitle || '',
      summary: item.summary || '',
      content: item.content || '',
      digitalDraft: digitalCopyOf(item.digitalPackage),
      ...(studioPilot ? { grafDraft: item.approvedOgrafUsage ?? null, ografInstances: item.ografInstances ?? [] } : {}),
      categoryId: item.categoryId || '',
      editorialFlagId: item.editorialFlagId || '',
      sourceId: item.sourceId || '',
      priority: item.priority || 'NORMAL',
      locationName: item.locationName || '',
      // The field shows the station's/device's wall time for the stored instant.
      eventDate: toLocalInputValue(item.eventDate || new Date()),
      mainImageUrl: item.mainImageUrl || '',
      videos: videosOf(item),
      keywords: item.keywords || [],
      isBreaking: !!item.isBreaking,
      internalNotes: item.internalNotes || '',
      storyId: item.storyId || '',
      mediaIds: item.mediaIds || [],
      mediaTimeline: item.mediaTimeline ?? [],
      embargoUntil: item.embargoUntil ? toLocalInputValue(item.embargoUntil) : '',
      embargoNote: item.embargoNote || '',
      tagInput: '',
      fieldBreaking: false,
      fieldLine: '',
    };
    setTitle(fields.title);
    setShortTitle(fields.shortTitle);
    setSummary(fields.summary);
    setContent(fields.content);
    setDigitalDraft(fields.digitalDraft);
    setGrafDraft(item.approvedOgrafUsage ?? null);
    instances.reset(item.ografInstances);
    setCategoryId(fields.categoryId);
    setEditorialFlagId(fields.editorialFlagId);
    setSourceId(fields.sourceId);
    setPriority(fields.priority);
    setLocationName(fields.locationName);
    setEventDate(fields.eventDate);
    setMainImageUrl(fields.mainImageUrl);
    setVideos(fields.videos);
    setKeywords(fields.keywords);
    setIsBreaking(fields.isBreaking);
    setAiAssisted(!!item.aiAssisted);
    setInternalNotes(fields.internalNotes);
    setStoryId(fields.storyId);
    setMediaIds(fields.mediaIds);
    setMediaTimeline(fields.mediaTimeline);
    setEmbargoUntil(fields.embargoUntil);
    setEmbargoNote(fields.embargoNote);
    setTagInput('');
    setFieldBreaking(false);
    setFieldLine('');
    loadedSnapshotRef.current = JSON.stringify(fields);
    setBaseUpdatedAt(item.updatedAt);
  };

  // Load once per story (the editor is re-mounted per story); later refreshes never wipe typing.
  useEffect(() => {
    if (newsItem) {
      setRehearsal(null);
      loadFromItem(newsItem);
    } else {
      const fields = {
        title: '',
        shortTitle: '',
        summary: '',
        content: '',
        digitalDraft: digitalCopyOf(),
        ...(studioPilot ? { grafDraft: null, ografInstances: [] } : {}),
        categoryId: '',
        editorialFlagId: '',
        sourceId: '',
        priority: defaults.defaultNewsPriority,
        locationName: initialLocation,
        eventDate: toLocalInputValue(),
        mainImageUrl: '',
        videos: [],
        keywords: [] as string[],
        isBreaking: false,
        internalNotes: '',
        storyId: defaultStoryId || '',
        mediaIds: [] as string[],
        mediaTimeline: [] as NewsMediaCue[],
        embargoUntil: '',
        embargoNote: '',
        tagInput: '',
        fieldBreaking: startsInFieldForm,
        fieldLine: '',
      };
      setEmbargoUntil('');
      setEmbargoNote('');
      setGrafDraft(null);
      instances.reset();
      setMediaTimeline([]);
      setCategoryId(fields.categoryId);
      setEditorialFlagId(fields.editorialFlagId);
      setSourceId(fields.sourceId);
      setStoryId(fields.storyId);
      setPriority(fields.priority);
      setLocationName(fields.locationName);
      setEventDate(fields.eventDate);
      // An untouched new form is clean: the baseline is exactly what it shows, so nothing is kept as a "draft".
      loadedSnapshotRef.current = JSON.stringify(fields);
      if (seed?.sourceId) setSourceId(seed.sourceId);
      if (seed) {
        setTitle(seed.title);
        setShortTitle(seed.title.slice(0, 80));
        setSummary(seed.summary);
        setContent(seed.content);
        setInternalNotes(seed.internalNotes);
        if (seed.storyId) setStoryId(seed.storyId);
        if (seed.categoryId) setCategoryId(seed.categoryId);
        if (seed.locationName) setLocationName(seed.locationName);
      }
    }
    checkForDraft(newsItem?.updatedAt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newsItem?.id]);

  const newerVersionAvailable = !!newsItem?.updatedAt && !!baseUpdatedAt && newsItem.updatedAt !== baseUpdatedAt;

  // With nothing typed, follow the server copy (e.g. while read-only, or after a colleague releases the story).
  useEffect(() => {
    if (newsItem && newerVersionAvailable && !isDirty) loadFromItem(newsItem);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newsItem?.updatedAt, lock.status]);
  const [saving, setSaving] = useState(false);
  const canEditContent = editableStory && !lockedByOther && !(workspaceDraftId && saving);
  /** Read-only: every field shows the text without accepting input. */
  const ro = !canEditContent;
  const canBindDraft = newsItem?.status === 'DRAFT' && !newsItem.stationId && !newsItem.approvedOgrafUsage && !newsItem.ografInstances?.length &&
    !newsItem.deskAssignment && !newsItem.breakingRequest && newsItem.authorId === currentUser.id;
  const mayReadGraphics = studioPilot && can('media.view') && !assignedWorkOnly(can) && RbacService.canUseModule(currentUser, 'media') &&
    !!currentUser.departmentId && !!currentUser.stationId && (!newsItem || canBindDraft || newsItem.stationId === currentUser.stationId);
  const mayEditNewsGraf = mayReadGraphics && !ro && !isFieldForm && !newerVersionAvailable &&
    (!newsItem || ((newsItem.status === 'DRAFT' || newsItem.status === 'IN_PROGRESS' || newsItem.status === 'NEEDS_REVISION') &&
     (newsItem.stationId === currentUser.stationId || canBindDraft)));
  const mayRehearse = mayEditNewsGraf && !newsItem && !grafDraft && (!instances.items.length || !!rehearsal) && supportsLocalDraft && !assignedWorkOnly(can) &&
    !!currentUser.departmentId && can('media.graphics_design') && can('news.view') && can('news.create') &&
    RbacService.canUseModule(currentUser, 'media') && RbacService.canUseModule(currentUser, 'news');
  const reviewBlock = newsItem && newsApprovalBlock(newsItem, currentUser.id, defaults);
  const urgentException = !!(reviewBlock && newsItem && urgentApprovalAllowed(newsItem, defaults));
  const followup = newsItem?.revisionFollowup;
  const transitions = newsItem?.id ? availableTransitions(can, currentUser.id, newsItem).filter(to => {
    if (to === 'APPROVED') return !fieldIntake(newsItem) && (!reviewBlock || urgentException);
    if (to === 'UNDER_REVIEW' && followup && !followup.completedAt) {
      return followup.userId === currentUser.id && (!!followup.receivedAt || followup.userId === newsItem.authorId);
    }
    return true;
  }) : [];
  // Review mode: the story waits for review and this person reviews or approves.
  const underReview = newsItem?.status === 'UNDER_REVIEW';
  const reviewClaim = activeReviewClaim(newsItem);
  const takeOverReview = async () => {
    if (!reviewClaim || !newsItem) return;
    if (await confirmDialog(`يراجع ${reviewClaim.userName} هذا الخبر الآن. تولّي مراجعته؟`)) {
      void runReview(() => claimReview(newsItem.id), 'تولّيت مراجعة الخبر');
    }
  };
  const mayClaim = underReview && claimDenial(can, currentUser.id, newsItem) === null;
  const mayPassQuality = underReview && (!can('news.approve') || defaults.newsApprovalPolicy !== 'direct') &&
    qualityPassDenial(can, currentUser.id, newsItem) === null;
  const qualityPassed = !!newsItem && isQualityPassed(newsItem);
  // Review mode whenever this person has a review decision to take on the story (not its author's withdraw).
  const reviewMode = underReview && !!newsItem && canReviewNews(can) && (transitions.some((t) => t === 'APPROVED' || t === 'NEEDS_REVISION' || t === 'REJECTED') || mayPassQuality || mayClaim || !!reviewClaim);
  const canFocusWriting = !ro && !reviewMode;
  const focusedWriting = canFocusWriting && focusWriting;
  const assistantOpen = !!assistant && canEditContent && canUseEditorialAi && !reviewMode;
  const showGraphics = mayReadGraphics && (mayEditNewsGraf || grafDraft || instances.items.length > 0);
  const workspaceTabs = ['text', 'montage', ...(showGraphics && !rehearsal ? ['graphics' as const] : [])] as const;
  const currentTab = !assistantOpen && !focusedWriting && !isFieldForm && workspaceTabs.includes(workspaceTab) ? workspaceTab : 'text';
  const timelineActive = currentTab === 'montage';
  const graphicsActive = currentTab === 'graphics';
  const timelineSources = (): TimelineSource[] => {
    const attached = new Set([...mediaIds, ...videos.map(v => v.mediaId)]);
    const media = new Map((can('media.view') ? apiService.getMedia() : [])
      .filter(m => attached.has(m.id) && !m.deletedAt && !m.privateMessageMedia).map(m => [m.id, m]));
    const sources: TimelineSource[] = [];
    for (const v of videos) {
      if (v.kind === 'location') continue;
      const asset = v.mediaId ? media.get(v.mediaId) : undefined;
      sources.push({ kind: 'video', sourceId: v.id, title: v.title || asset?.title || 'فيديو',
        url: v.kind === 'link' ? v.url : bulletinClipSource(asset), seconds: v.seconds ?? asset?.durationSeconds });
    }
    if (mainImageUrl) sources.push({ kind: 'cover', sourceId: 'cover', title: 'صورة الغلاف', url: mainImageUrl });
    for (const id of mediaIds) {
      const asset = media.get(id);
      if (asset && (asset.mediaType === 'IMAGE' || asset.mediaType === 'AUDIO')) {
        sources.push({ sourceId: id, kind: asset.mediaType === 'IMAGE' ? 'image' : 'audio',
          title: asset.title || asset.fileName, url: bulletinClipSource(asset), seconds: asset.durationSeconds });
      }
    }
    return sources;
  };
  const showFieldTools = canFocusWriting && canUseEditorialAi && !assistantOpen;
  useEffect(() => {
    setAssistant(null);
    setSelectedParagraph(undefined);
  }, [newsItem?.id, workspaceDraftId, currentUser.id]);
  useEffect(() => { setSelectedParagraph(undefined); }, [content]);
  const editableWritingBody = () => writingBody.current?.querySelector<HTMLElement>('[contenteditable="true"]');
  const caretTop = (selection: Selection) => {
    const range = document.createRange();
    const { focusNode, focusOffset } = selection;
    if (!focusNode) return 0;
    range.setStart(focusNode, focusOffset);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return rect.height ? rect.top : focusNode.parentElement?.getBoundingClientRect().top ?? 0;
  };
  const rememberWritingPosition = () => {
    const selection = window.getSelection();
    const editor = editableWritingBody();
    const anchor = selection?.anchorNode;
    const focus = selection?.focusNode;
    if (!editor || !selection || !anchor || !focus || !editor.contains(anchor) || !editor.contains(focus)) return;
    writingPosition.current = {
      anchor, anchorOffset: selection.anchorOffset, focus, focusOffset: selection.focusOffset, viewportY: caretTop(selection),
    };
  };
  const returnToWriting = (focusWithoutPosition = false) => {
    const mark = writingPosition.current;
    requestAnimationFrame(() => {
      const editor = editableWritingBody();
      if (!editor) return;
      if (!mark || !editor.contains(mark.anchor) || !editor.contains(mark.focus)) {
        if (focusWithoutPosition) editor.focus({ preventScroll: true });
        return;
      }
      const selection = window.getSelection();
      if (!selection) return;
      // Never replace a newer selection made after the layout switch.
      if (document.activeElement === editor && editor.contains(selection.focusNode) &&
        (selection.focusNode !== mark.focus || selection.focusOffset !== mark.focusOffset)) return;
      editor.focus({ preventScroll: true });
      const bound = (node: Node, offset: number) =>
        Math.min(offset, node.nodeType === Node.TEXT_NODE ? node.textContent?.length ?? 0 : node.childNodes.length);
      selection.setBaseAndExtent(mark.anchor, bound(mark.anchor, mark.anchorOffset), mark.focus, bound(mark.focus, mark.focusOffset));
      const scroller = editor.closest<HTMLElement>('.app-scroll');
      if (scroller) {
        const frame = scroller.getBoundingClientRect();
        const y = Math.min(frame.bottom - 96, Math.max(frame.top + 132, mark.viewportY));
        scroller.scrollTop += caretTop(selection) - y;
      }
    });
  };
  const toggleWritingFocus = () => {
    rememberWritingPosition();
    setShowWritingHelp(false);
    setFocusWriting(active => !active);
    if (writingPosition.current) returnToWriting();
    else if (!focusedWriting) requestAnimationFrame(() => {
      const scroller = writingBody.current?.closest<HTMLElement>('.app-scroll');
      if (scroller) scroller.scrollTop = 0;
    });
  };
  const closeWritingHelp = () => {
    setShowWritingHelp(false);
    returnToWriting(true);
  };
  const canPostReview = !!newsItem?.id && (canEditContent || can('news.review') || can('news.edit_any'));
  const liveRoute = (): { next?: string; position?: string } => {
    if (!reviewing || !newsItem || !reviewQueue.length) return {};
    const actor = authClient.getSession()?.user;
    if (!actor || actor.id !== currentUser.id || actor.stationId !== currentUser.stationId) return {};
    return reviewRoute(reviewQueue, newsItem.id, reviewStage, actor.id,
      permission => RbacService.hasPermission(actor, permission), apiService.getNews(),
      id => dataStore.hasPendingWrite('news', id));
  };
  const { next: nextReviewId, position: queuePosition } = liveRoute();
  const advanceReview = () => {
    const next = liveRoute().next;
    if (next && onNextReview) onNextReview(next);
    else if (reviewing) onCancel();
  };
  const pendingWrite = React.useSyncExternalStore(
    listener => dataStore.subscribe(event => {
      // The final sync-status is emitted after in-flight rows leave the write queue.
      if (event.type === 'sync-status' || event.type === 'data-changed') listener();
    }),
    () => !!newsItem && dataStore.hasPendingWrite('news', newsItem.id),
  );
  const [reviewSeed, setReviewSeed] = useState<ReviewSeed | null>(null);
  const [selectedQuote, setSelectedQuote] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);
  const primaryTransition = ['UNDER_REVIEW', 'APPROVED', 'PUBLISHED'].find(status => transitions.includes(status as NewsStatus)) || transitions[0];
  const canCreateForReview = !newsItem?.id && transitionDenial(can, currentUser.id, null, 'UNDER_REVIEW') === null;


  const handleAddTag = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && tagInput.trim()) {
      e.preventDefault();
      if (!keywords.includes(tagInput.trim())) {
        setKeywords([...keywords, tagInput.trim()]);
      }
      setTagInput('');
    }
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setKeywords(keywords.filter((t) => t !== tagToRemove));
  };

  const embargoInstant = !embargoUntil ? undefined :
    newsItem?.embargoUntil && toLocalInputValue(newsItem.embargoUntil) === embargoUntil
      ? newsItem.embargoUntil : newsWallInstant(embargoUntil);
  const categoryName = categories.find(c => c.id === categoryId)?.nameAr ||
    (categoryId && categoryId === newsItem?.categoryId ? newsItem.categoryName : '') || '';
  const sourceName = sources.find(source => source.id === sourceId)?.name ||
    (sourceId && sourceId === newsItem?.sourceId ? newsItem.sourceName : '') || '';
  const buildPayload = () => {
    const approvedOgrafUsage = normalizedGrafDraft;
    return {
      id: newsItem?.id,
      ...(aiAssisted && { aiAssisted: true }),
      title: title || 'خبر جديد بدون عنوان',
      shortTitle: shortTitle || title,
      summary,
      content,
      digitalPackage: hasDigitalCopy(digitalDraft) || newsItem?.digitalPackage ? digitalDraft : undefined,
      ...(studioPilot && (approvedOgrafUsage || newsItem?.approvedOgrafUsage) ? { approvedOgrafUsage } : {}),
      ...(studioPilot && (instances.saved.length || newsItem?.ografInstances?.length) ? { ografInstances: instances.saved } : {}),
      ...(mayEditNewsGraf && canBindDraft && (approvedOgrafUsage || instances.items.length) ? { stationId: currentUser.stationId } : {}),
      categoryId,
      categoryName,
      editorialFlagId: editorialFlagId || undefined,
      sourceId,
      sourceName,
      priority,
      locationName,
      eventDate: fromLocalInputValue(eventDate) || eventDate,
      mainImageUrl,
      videos,
      videoUrl: primaryVideoUrl(videos, (id) => { const m: any = apiService.getMedia().find((x: any) => x.id === id); return m?.fileUrl || m?.url; }) || undefined,
      keywords,
      isBreaking,
      internalNotes,
      storyId: storyId || undefined,
      mediaIds,
      ...(mediaTimeline.length || newsItem?.mediaTimeline?.length ? { mediaTimeline } : {}),
      wireId: newsItem?.wireId ?? seed?.wireId,
      diaryId: newsItem?.diaryId ?? seed?.diaryId,
      embargoUntil: embargoInstant,
      embargoNote: embargoUntil ? embargoNote.trim() || undefined : undefined,
      expectedUpdatedAt: newsItem?.id ? baseUpdatedAt : undefined,
    };
  };

  /** Saves the text (never the status). Returns the stored story or null. */
  const [saveState, setSaveState] = useState<'idle' | 'saved' | 'failed' | 'queued'>('idle');
  const actionBarRef = useRef<HTMLDivElement>(null);
  const editorWorkspace = useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const grid = editorWorkspace.current;
    const header = actionBarRef.current?.parentElement;
    const scroller = grid?.closest<HTMLElement>('.app-scroll');
    if (!grid || !header || !scroller) return;
    const resize = () => {
      grid.parentElement?.style.setProperty('--news-toolbar-height', header.offsetHeight + 'px');
      grid.style.setProperty('--news-assistant-top', 'calc(var(--workspace-toolbar-height, 4rem) + ' + (header.offsetHeight + 12) + 'px)');
      grid.style.setProperty('--news-assistant-height', scroller.clientHeight + 'px');
    };
    const observer = new ResizeObserver(resize);
    observer.observe(header);
    observer.observe(scroller);
    resize();
    return () => observer.disconnect();
  }, [isFieldForm]);
  const [actionBarHeight, setActionBarHeight] = useState(100);
  useEffect(() => {
    const bar = actionBarRef.current;
    if (!bar) return;
    const observer = new ResizeObserver(() => {
      setActionBarHeight(bar.offsetHeight + 24);
      document.documentElement.style.setProperty('--editor-actions-height', `${bar.offsetHeight + 12}px`);
    });
    observer.observe(bar);
    return () => { observer.disconnect(); document.documentElement.style.removeProperty('--editor-actions-height'); };
  }, [isFieldForm]);
  const savingRef = useRef(false);
  const privateNotice = () => notify({ type: 'warning', message: 'افصل البروفة الخاصة قبل حفظ الخبر على الخادم أو إرساله للمراجعة.' });
  const saveContent = async (stay: boolean, extra: Partial<NewsItem> = {}, quiet = false): Promise<NewsItem | null> => {
    if (savingRef.current) return null;
    if (rehearsal || formFieldsRef.current().privateRehearsal) {
      privateNotice();
      return null;
    }
    if (embargoUntil && !embargoInstant) {
      setFocusWriting(false);
      notify({ type: 'warning', message: 'وقت حظر النشر غير صالح في المنطقة الزمنية المحددة. اختر وقتًا آخر.' });
      requestAnimationFrame(() => document.getElementById('news-embargo')?.focus());
      return null;
    }
    if (!newsItem && fieldLine.trim() && !await confirmDialog({
      title: 'حفظ الخبر في المحرر الكامل',
      message: 'سطر العاجل خاص بالنموذج الميداني ولن يُحفظ مع هذا الخبر. يمكنك الرجوع إلى النموذج قبل المتابعة.',
      confirmLabel: 'حفظ دون سطر العاجل',
      cancelLabel: 'متابعة التحرير',
    })) return null;
    if (savingRef.current) return null;
    const packageProblem = digitalPackageError(extra.digitalPackage || digitalDraft);
    if (packageProblem) {
      notify({ type: 'warning', title: 'راجع حزمة النشر', message: packageProblem });
      return null;
    }
    const cutError = newsTimelineError(mediaTimeline, { videos, mainImageUrl, mediaIds });
    if (cutError) {
      notify({ type: 'warning', title: 'راجع المونتاج', message: cutError });
      setWorkspaceTab('montage');
      return null;
    }
    const badClip = videosError(videos);
    if (badClip) {
      setFocusWriting(false);
      notify({ type: 'warning', title: 'راجع مقاطع الفيديو', message: badClip });
      requestAnimationFrame(() => document.querySelector('[data-testid="news-videos"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
      return null;
    }
    const approvalOnly = !!(extra.digitalPackage?.requestApproval || extra.digitalPackage?.requestOutputApproval);
    const graphicsError = studioPilot && instances.error();
    if (graphicsError && !approvalOnly) {
      notify({ type: 'warning', message: graphicsError });
      if (showGraphics) { setFocusWriting(false); setWorkspaceTab('graphics'); }
      return null;
    }
    if (canBindDraft && mayEditNewsGraf && (grafDraft || instances.items.length) && !approvalOnly) {
      const station = stationsOf(apiService.getSettings()).find(s => s.id === currentUser.stationId)?.name ?? currentUser.stationId;
      if (!await confirmDialog({
        title: 'ربط المسودة بالمحطة',
        message: `لم تُحدّد محطة لهذه المسودة. سيؤدي حفظ قالب الجرافيك إلى ربط الخبر بمحطة «${station}». هل تريد المتابعة؟`,
        confirmLabel: 'ربط وحفظ',
        cancelLabel: 'متابعة التحرير',
      }) || savingRef.current) return null;
    }
    // A private template could have been selected while a confirmation was open.
    if (formFieldsRef.current().privateRehearsal) {
      privateNotice();
      return null;
    }
    const snapshot = JSON.stringify(formFields());
    persistDraft();
    savingRef.current = true;
    setFieldUndo(undefined);
    setSaving(true);
    setSaveState('idle');
    try {
      const payload = approvalOnly && newsItem
        ? { id: newsItem.id, expectedUpdatedAt: baseUpdatedAt, digitalPackage: extra.digitalPackage }
        : { ...buildPayload(), ...extra };
      const scopedResult = workspaceDraftId && onWorkspaceSave ? await onWorkspaceSave(payload) : undefined;
      const saved = scopedResult ? (scopedResult.state === 'saved' ? scopedResult.item : null) : await onSave(payload, { stay: true });
      if (saved) {
        setSaveState('saved');
        loadedSnapshotRef.current = snapshot;
        setBaseUpdatedAt(saved.updatedAt);
        if (snapshot === JSON.stringify(formFieldsRef.current())) {
          const cleared = clearDraft(snapshot);
          if (workspaceDraftId && onWorkspaceCommit) {
            if (cleared) onWorkspaceCommit(saved, { stay });
          } else if (!stay) onCancel();
        }
      }
      else if (scopedResult ? scopedResult.state === 'queued' : waitingForConnection()) {
        // Kept on this device and sent when the connection is back: the text is safe, carry on from it.
        setSaveState('queued');
        if (!quiet) notify({ type: 'warning', title: 'غير متصل: سيُرسل عند عودة الاتصال', message: QUEUED_MESSAGE });
        if (!newsItem?.id) {
          const cleared = clearDraft(snapshot);
          if (cleared || !workspaceDraftId) onCancel();
          return null;
        }
        const local = apiService.getNewsById(newsItem.id);
        if (local) {
          loadedSnapshotRef.current = snapshot;
          setBaseUpdatedAt(local.updatedAt);
          if (!stay && snapshot === JSON.stringify(formFieldsRef.current())) onCancel();
        }
      } else setSaveState('failed');
      return saved;
    } catch {
      setSaveState('failed');
      return null;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  /** No connection: writes stay on this device and are sent when it is back. */
  const waitingForConnection = () => {
    const state = dataStore.syncState();
    return !state.browserOnline || !state.online;
  };

  const handleSaveDraft = () => {
    if (rehearsal) {
      const stored = persistDraft();
      notify({ type: stored ? 'success' : 'warning', message: stored ? 'حُفظت البروفة على هذا الجهاز فقط.' : 'تعذّر حفظ البروفة على هذا الجهاز. أبقِ المحرر مفتوحًا.' });
      return;
    }
    saveContent(true);
  };

  /** Title/body problem that blocks sending this story onwards (drafts may stay incomplete). */
  const [contentError, setContentError] = useState<{ field: 'title' | 'content'; message: string } | null>(null);
  const blockedByContent = (status: NewsStatus) => {
    const problem = contentDenial({ title, content }, status);
    setContentError(problem);
    if (problem) {
      const target = problem.field === 'title' ? document.getElementById('news-headline-input') : document.getElementById('news-body-editor');
      target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      (problem.field === 'title' ? target : target?.querySelector<HTMLElement>('[contenteditable], textarea'))?.focus();
    }
    return !!problem;
  };

  const resetDecision = () => {
    setAiReviewVersion(undefined);
    setRevisionUserId('');
    setDecisionItem(undefined);
    setPendingStatus(null);
    setStatusComment('');
    setScheduleAt('');
  };
  const handleTriggerStatusChange = (status: NewsStatus) => {
    if (statusSubmittingRef.current || savingRef.current || reviewBusy) return;
    if (pendingWrite) {
      notify({ type: 'warning', message: 'انتظر تأكيد الخادم للتغيير السابق أولًا.' });
      return;
    }
    if (blockedByContent(status)) return;
    if (status === 'APPROVED' && newsItem?.status === 'UNDER_REVIEW' && aiAssisted && isDirty) {
      notify({ type: 'warning', message: 'احفظ النص أولًا، ثم راجع النسخة المحفوظة للاعتماد.' });
      return;
    }
    if (!newsItem?.id) {
      saveContent(false, { status });
      return;
    }
    setStatusComment('');
    setScheduleAt('');
    setPendingStatus(status);
    setRevisionUserId(newsItem.authorId);
    setDecisionItem(newsItem);
  };

  // Keyboard: Ctrl+S saves and stays in the editor; Ctrl+Enter sends a draft for review, or approves a story under review.
  const shortcutRef = useRef<(e: KeyboardEvent) => void>(() => {});
  shortcutRef.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.repeat || e.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey || showCommentModal || document.body.classList.contains('form-page-open') || document.querySelector('[role=dialog], [role=alertdialog]')) return;
    if (e.shiftKey && matchesShortcutKey(e, 'f') && canFocusWriting && !isFieldForm) {
      e.preventDefault();
      toggleWritingFocus();
      return;
    }
    if (!e.shiftKey && (e.key === 's' || e.key === 'S' || e.code === 'KeyS')) {
      e.preventDefault();
      if (isFieldForm) {
        persistDraft();
        return;
      }
      if (canEditContent && lock.status !== 'acquiring') handleSaveDraft();
    } else if (rehearsal && e.key === 'Enter') {
      e.preventDefault();
      privateNotice();
    } else if (isFieldForm) {
      if (e.key === 'Enter') e.preventDefault();
      return; // The compact form never issues review or approval commands from the hidden full editor.
    } else if (e.key === 'Enter' && e.shiftKey && reviewMode && transitions.includes('NEEDS_REVISION')) {
      // Ctrl+Shift+Enter: return to the writer with a reason.
      e.preventDefault();
      handleTriggerStatusChange('NEEDS_REVISION');
    } else if (e.key === 'Enter' && reviewMode && transitions.includes('APPROVED')) {
      // Under review: Ctrl+Enter approves, through the same confirmation as the button.
      e.preventDefault();
      handleTriggerStatusChange('APPROVED');
    } else if (e.key === 'Enter' && (canCreateForReview || (newsItem?.id && ['DRAFT', 'IN_PROGRESS', 'NEEDS_REVISION'].includes(newsItem.status) && transitions.includes('UNDER_REVIEW')))) {
      // Drafts: Ctrl+Enter sends for review.
      e.preventDefault();
      handleTriggerStatusChange('UNDER_REVIEW');
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => shortcutRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const overriding = pendingStatus === 'APPROVED' && urgentException;
  const needsComment = pendingStatus === 'NEEDS_REVISION' || pendingStatus === 'REJECTED' || overriding;
  const choices = correctionChoices(decisionItem ?? {});
  const writerName = choices.find(choice => choice.id === revisionUserId)?.name || 'الكاتب';
  const toWriter = revisionUserId === decisionItem?.authorId;
  const dialogCopy =
    overriding ? {
      title: 'اعتماد عاجل باستثناء موثّق',
      explain: 'ستتجاوز مرحلة التدقيق لهذا الخبر فقط. يظهر اسمك وسبب الاستثناء في سجل سير العمل.',
      label: 'سبب استثناء العاجل (مطلوب)',
      placeholder: 'اكتب المبرر التحريري في ٥٠٠ حرف على الأكثر',
      reasons: [],
      confirm: 'تأكيد الاعتماد الاستثنائي',
    } :
    pendingStatus === 'APPROVED' && decisionItem?.status === 'SCHEDULED'
      ? {
          title: 'إلغاء جدولة النشر',
          explain: `موعد النشر الحالي ${decisionItem.scheduledDate ? newsTimeLabel(decisionItem.scheduledDate) : 'غير متاح'}. سيُلغى النشر التلقائي ويعود الخبر إلى «معتمد».`,
          label: 'سبب إلغاء الجدولة (اختياري)',
          placeholder: 'مثال: تغيير موعد النشرة',
          reasons: [],
          confirm: 'تأكيد إلغاء الجدولة',
        }
      : pendingStatus === 'NEEDS_REVISION'
      ? {
          title: toWriter ? 'إعادة الخبر للكاتب' : 'إعادة الخبر للتصحيح',
          explain: `يعود الخبر إلى ${writerName} بحالة «مُعاد للتعديل» ليعدّله ثم يرسله للمراجعة من جديد. يصله سببك في تنبيه وفي سجل سير العمل.`,
          label: 'سبب الإعادة (مطلوب)',
          placeholder: 'مثال: الرقم في الفقرة الثانية يحتاج مصدراً رسمياً',
          reasons: ['المصدر غير موثق', 'أرقام بحاجة لتدقيق', 'الصياغة', 'العنوان لا يطابق النص', 'ينقص رد الطرف الآخر'],
          confirm: toWriter ? 'إعادة للكاتب' : 'إرسال طلب التصحيح',
        }
      : pendingStatus === 'REJECTED'
      ? {
          title: 'رفض الخبر نهائياً',
          explain: 'يخرج الخبر من المراجعة ولا يُنشر ولا يُدرج في النشرات. لا يعود إلى المراجعة إلا إذا أعاده كاتبه مسودةً وبدأ من جديد. إن كان يحتاج تعديلاً فقط فاختر «إعادة مع سبب».',
          label: 'سبب الرفض (مطلوب)',
          placeholder: 'مثال: الخبر غير مؤكد من أي مصدر مستقل',
          reasons: ['غير مؤكد', 'مكرر لخبر منشور', 'خارج سياسة التحرير', 'تجاوزه الحدث'],
          confirm: 'رفض نهائي',
        }
      : {
          title: `نقل الخبر إلى «${pendingStatus ? NEWS_STATUS_LABELS[pendingStatus] : ''}»`,
          explain:
            pendingStatus === 'APPROVED'
              ? 'يصبح الخبر معتمداً وجاهزاً للنشر والإدراج في النشرات. يمكنك إضافة ملاحظة تُسجَّل في سجل سير العمل.'
              : 'أدخل ملاحظات التدقيق أو المراجعة لتسجيلها في سجل سير العمل (اختياري):',
          label: 'ملاحظات المراجعة (اختيارية)',
          placeholder: pendingStatus === 'APPROVED' ? 'مثال: تم تدقيق الأسماء، مطابقة المصادر، والتأكد من الصياغة اللغوية...' : 'ملاحظة للزملاء (اختيارية)',
          reasons: [] as string[],
          confirm: 'تأكيد ونقل الحالة',
        };
  const scheduleInvalid = pendingStatus === 'SCHEDULED' && (!newsWallInstant(scheduleAt) || Date.parse(newsWallInstant(scheduleAt)) < Date.now());

  const [statusSubmitting, setStatusSubmitting] = useState(false);
  const statusSubmittingRef = useRef(false);
  const [workspaceClose, setWorkspaceClose] = useState<{ finish: () => void }>();
  const stayInWorkspace = useRef<HTMLButtonElement>(null);
  const workspaceAiInsertionIsCurrent = (expected?: WorkspaceAiInsertionOriginal) => {
    const actor = authClient.getSession()?.user;
    if (!canEditContent || saving || savingRef.current || statusSubmitting || statusSubmittingRef.current ||
      lockedByOther || (newsItem?.id && lock.status !== 'held') || newerVersionAvailable || !actor || actor.id !== currentUser.id ||
      actor.stationId !== currentUser.stationId || actor.departmentId !== currentUser.departmentId ||
      !dataStore.workspaceEntryScope(actor.id)) return false;
    const freshCanEdit = (permission: string) => RbacService.hasPermission(actor, permission);
    if (!canEditNewsContent(freshCanEdit, actor.id, newsItem)) return false;
    if (newsItem?.id) {
      const confirmed = dataStore.confirmedRow('news', newsItem.id);
      if (!confirmed || confirmed.d?.deletedAt || confirmed.d?.updatedAt !== baseUpdatedAt) return false;
    }
    return !expected || (summary === expected.summary && content === expected.content);
  };
  const applyWorkspaceAiInsertion = (target: WorkspaceAiInsertionTarget, expected: WorkspaceAiInsertionOriginal, value: string) => {
    if (!workspaceAiInsertionIsCurrent(expected)) return false;
    setAiAssisted(true);
    if (target === 'content') setContent(value);
    else setSummary(value);
    setWorkspaceAiInsertion(null);
    return true;
  };
  useImperativeHandle(recordWorkspace, () => ({
    prepareSwitch: () => {
      if (savingRef.current || statusSubmittingRef.current || workspaceClose) return false;
      if (!isDirty || persistDraft()) return true;
      notify({ type: 'warning', title: 'تعذّر حفظ المسودة على الجهاز', message: 'احفظ تعديلات الخبر أو تجاهلها قبل تبديل التبويب.' });
      return false;
    },
    requestClose: finish => {
      if (savingRef.current || statusSubmittingRef.current || workspaceClose) return;
      if (isDirty || hasEmergencyDraft) setWorkspaceClose({ finish });
      else finish();
    },
    previewAiInsertion: text => {
      if (!workspaceAiInsertionIsCurrent()) return false;
      const paragraphs = workspaceAiInsertionParagraphs(text);
      if (!paragraphs) return false;
      workspaceAiInsertionKey.current += 1;
      setWorkspaceAiInsertion({ key: workspaceAiInsertionKey.current, text, original: { summary, content } });
      return true;
    },
  }));

  async function discardNewStory() {
    if (newsItem || savingRef.current || statusSubmitting) return;
    if ((isDirty || hasEmergencyDraft) && !await confirmDialog({
      title: 'إلغاء إنشاء الخبر',
      message: 'ستُحذف تعديلات الخبر غير المحفوظة ونسخة الاستعادة المحلية.',
      confirmLabel: 'إلغاء الإنشاء', cancelLabel: 'متابعة التحرير', danger: true,
    })) return;
    // Prevent the pending recovery timer from persisting the draft again before unmounting.
    loadedSnapshotRef.current = JSON.stringify(formFieldsRef.current());
    clearDraft();
    onCancel();
  }
  const handleConfirmStatus = async () => {
    if (!newsItem?.id || !pendingStatus || !decisionItem || statusSubmittingRef.current) return;
    if (needsAiReview && (!aiReviewVersion || isDirty || dataStore.confirmedRow('news', newsItem.id)?.v !== aiReviewVersion)) {
      resetDecision();
      notify({ type: 'warning', message: 'راجع النسخة المحفوظة وأقرّ بصحة المعلومات قبل الاعتماد.' });
      return;
    }
    if (needsComment && !statusComment.trim()) return;
    if (scheduleInvalid) return;
    if (!sameReviewTarget(decisionItem, apiService.getNewsById(newsItem.id))) {
      resetDecision();
      notify({ type: 'warning', message: 'تغيّر الخبر أو موعده. راجع النسخة الحالية قبل تأكيد القرار.' });
      return;
    }
    statusSubmittingRef.current = true;
    setStatusSubmitting(true);
    let advance = false;
    try {
      // Confirm the text save before changing its editorial status.
      if (isDirty && canEditContent) {
        const snapshot = JSON.stringify(formFields());
        const saved = await saveContent(true, {}, true);
        if (!saved) {
          if (dataStore.hasPendingWrite('news', newsItem.id)) {
            notify({ type: 'warning', message: 'النص بانتظار المزامنة. أعد تأكيد القرار بعد حفظ النص على الخادم.' });
          }
          return;
        }
        if (snapshot !== JSON.stringify(formFieldsRef.current()) || !sameReviewTarget(saved, apiService.getNewsById(newsItem.id)) ||
          saved.status !== decisionItem.status || saved.scheduledDate !== decisionItem.scheduledDate) {
          resetDecision();
          notify({ type: 'warning', message: 'تغيّر الخبر أثناء الحفظ. راجعه قبل تأكيد القرار.' });
          return;
        }
        setDecisionItem(saved);
      }
      // datetime-local is local time; send an absolute instant.
      const accepted = await onUpdateStatus(newsItem.id, pendingStatus, statusComment, pendingStatus === 'SCHEDULED' ? newsWallInstant(scheduleAt) : undefined,
        pendingStatus === 'NEEDS_REVISION' ? { revisionUserId } : overriding || needsAiReview ? {
          ...(overriding && { urgentApprovalReason: statusComment.trim() }), ...(needsAiReview && { aiReviewVersion }),
        } : undefined);
      if (!accepted) return;
      resetDecision();
      if (accepted === 'queued') return;
      const fresh = apiService.getNewsById(newsItem.id);
      if (fresh) setBaseUpdatedAt(fresh.updatedAt);
      // Leave the editor to release its lock for the next colleague.
      if (reviewing && ['APPROVED', 'NEEDS_REVISION', 'REJECTED'].includes(pendingStatus)) advance = true;
      else if (['NEEDS_REVISION', 'UNDER_REVIEW', 'REJECTED'].includes(pendingStatus)) onCancel();
    } finally {
      statusSubmittingRef.current = false;
      setStatusSubmitting(false);
    }
    if (advance) advanceReview();
  };

  /** Review bookkeeping (claim, release, quality pass, breaking request): written, then confirmed. */
  const runReview = async (action: () => NewsItem, done: string): Promise<boolean> => {
    if (!newsItem?.id || reviewBusy) return false;
    setReviewBusy(true);
    try {
      const updated = action();
      // Our own bookkeeping write is the new base: the text in the form stays valid on top of it.
      setBaseUpdatedAt(updated.updatedAt);
      const outcome = await dataStore.awaitWrite('news', newsItem.id);
      if (outcome.ok) {
        const fresh = apiService.getNewsById(newsItem.id);
        if (fresh) setBaseUpdatedAt(fresh.updatedAt);
        notify({ type: 'success', message: done });
      }
      else if (outcome.queued) notify({ type: 'warning', title: 'غير متصل: سيُرسل عند عودة الاتصال', message: QUEUED_MESSAGE });
      else if (outcome.pending) notify({ type: 'warning', title: 'لم يؤكد الخادم بعد', message: outcome.message || '' });
      else notify({ type: 'error', title: 'لم يُسجَّل الإجراء', message: outcome.message || 'تعذر الحفظ' });
      return outcome.ok;
    } catch (err: any) {
      notify({ type: 'error', title: 'لم يُسجَّل الإجراء', message: err?.message || 'تعذر الحفظ' });
      return false;
    } finally {
      setReviewBusy(false);
    }
  };

  const handlePassQuality = async () => {
    if (!newsItem?.id) return;
    const note = await promptDialog({
      title: 'اجتازت التدقيق',
      message: 'يُسجَّل باسمك ووقتك أنك دققت هذا النص، فيخرج من طابور الجودة ويرى المعتمد شارة «اجتازت التدقيق». لا يعني ذلك اعتماده أو نشره.',
      label: 'ملاحظة للمعتمد (اختيارية)',
      placeholder: 'مثال: الأسماء والأرقام مطابقة للمصدر',
      confirmLabel: 'تسجيل اجتياز التدقيق',
    });
    if (note === null) return;
    const ok = await runReview(() => passQuality(newsItem.id, note), `اجتازت التدقيق: «${newsItem.title.slice(0, 40)}»`);
    if (ok && reviewing) advanceReview();
  };

  /** A note on the headline or lead (review threads anchor in the body): goes to the team discussion. */
  const noteOnHeadline = (excerpt: string, note: string) => {
    if (!newsItem?.id) return;
    try {
      apiService.addComment({ kind: 'news', id: newsItem.id, title: newsItem.title }, `ملاحظة تدقيق على العنوان أو المقدمة: «${excerpt}» — ${note}`, []);
      notify({ type: 'success', message: 'أُضيفت الملاحظة إلى نقاش الفريق على الخبر' });
    } catch (err: any) {
      notify({ type: 'error', message: err?.message || 'تعذر إضافة الملاحظة' });
    }
  };

  /** Quotes the text selected in the body for a review note. */
  const trackSelection = () => {
    const sel = window.getSelection();
    const box = document.getElementById('news-body-editor');
    const editor = editableWritingBody();
    setSelectedParagraph(canUseEditorialAi && editor && sel ? selectedEditorialParagraph(editor, sel, content) : undefined);
    if (!sel || sel.isCollapsed || !box || !sel.anchorNode || !box.contains(sel.anchorNode) || !box.contains(sel.focusNode)) {
      setSelectedQuote('');
      return;
    }
    setSelectedQuote(sel.toString().replace(/\s+/g, ' ').trim().slice(0, 2000));
  };

  // One signal colour for the next step; the other decisions are quiet outlines, refusal in red text.
  const TRANSITION_BUTTONS: Partial<Record<NewsStatus, { label: string }>> = {
    UNDER_REVIEW: { label: 'إرسال للمراجعة والتدقيق' },
    APPROVED: { label: 'اعتماد الخبر للنشر' },
    NEEDS_REVISION: { label: 'إعادة للكاتب مع ملاحظات' },
    REJECTED: { label: 'رفض الخبر' },
    PUBLISHED: { label: 'نشر الخبر داخل النظام' },
    SCHEDULED: { label: 'جدولة النشر' },
    UNPUBLISHED: { label: 'سحب النشر' },
    ARCHIVED: { label: 'أرشفة الخبر' },
  };
  const PRIMARY_BUTTON = 'bg-blue-600 hover:bg-blue-700 text-white border border-blue-600 shadow-xs';
  const QUIET_BUTTON = 'bg-white hover:bg-slate-50 text-slate-700 border border-slate-300';
  const transitionClass = (t: NewsStatus) =>
    t === primaryTransition ? PRIMARY_BUTTON : t === 'REJECTED' ? 'bg-white hover:bg-red-50 text-red-700 border border-red-200' : QUIET_BUTTON;

  const { isMidone } = useUiStyle();
  const archiveTrigger = useEditorialArchiveTrigger();
  const activeHandoff = !!(newsItem?.breakingRequest || newsItem?.deskAssignment || newsItem?.deskReceipt);
  const handoffPanel = newsItem && <NewsDeskHandoff key={'desk:' + newsItem.id} item={newsItem} actorId={currentUser.id} can={can}
    busy={reviewBusy || saving || statusSubmitting} pending={pendingWrite} dirty={isDirty} run={runReview} />;
  if (isFieldForm) {
    const fullOnly = { ...formFields(), title: '', locationName: '', mediaIds: [], fieldBreaking: false, fieldLine: '' };
    const baseline = { ...JSON.parse(loadedSnapshotRef.current || '{}'), title: '', locationName: '', mediaIds: [], fieldBreaking: false, fieldLine: '' };
    return (
      <>
      {archiveTrigger && <div className="mb-3 flex justify-end">{archiveTrigger}</div>}
      <FieldBreakingForm
        currentUser={currentUser}
        title={title}
        onTitleChange={value => { setTitle(value); if (contentError?.field === 'title') setContentError(null); }}
        locationName={locationName}
        onLocationChange={setLocationName}
        line={fieldLine}
        onLineChange={setFieldLine}
        mediaIds={mediaIds}
        onMediaChange={setMediaIds}
        draftKey={draftKey}
        draftSnapshot={JSON.stringify(formFields())}
        persistDraft={persistDraft}
        lineLimit={defaults.fieldBreakingLineLimit}
        onConfirmed={snapshot => {
          if (JSON.stringify(formFieldsRef.current()) !== snapshot || !clearDraft(snapshot)) return false;
          onCancel();
          return true;
        }}
        dirty={isDirty}
        draftStored={(!supportsLocalDraft || draftStorageFailed) ? 'failed' : draftSavedMinute !== null && isDirty ? 'saved' : undefined}
        hasFullOnlyChanges={!!loadedSnapshotRef.current && JSON.stringify(fullOnly) !== JSON.stringify(baseline)}
        onCancel={() => { clearDraft(); onCancel(); }}
        onOpenFullEditor={editableStory ? () => {
          setFieldBreaking(false);
          // An original urgent entry still opens flagged for a properly authorized user.
          if (initialBreaking && can('news.breaking_push')) setIsBreaking(true);
        } : undefined}
      />
      </>
    );
  }

  return (
    <div className={`midone-news-editor space-y-2 ${focusedWriting ? '' : 'sm:space-y-6'}`} data-editorial-focus={focusedWriting}
      onFocusCapture={event => {
        if (event.target.matches('#news-headline-input, #news-summary-textarea, #news-short-title-input')) writingPosition.current = null;
      }}>
      {draftStorageFailed && (
        <p role="alert" className="bg-red-50 border border-red-200 p-3 text-sm text-red-800 rounded-lg">
          تعذر حفظ النسخة المحلية. احفظ تغييراتك قبل تحديث الصفحة أو إغلاقها.
        </p>
      )}
      <Modal isOpen={!!workspaceClose} onClose={() => { if (!savingRef.current) setWorkspaceClose(undefined); }}
        title="إغلاق تبويب الخبر" subtitle="توجد تعديلات غير محفوظة في هذا الخبر." initialFocusRef={stayInWorkspace} maxWidth="sm">
        <div className="flex flex-wrap gap-2">
          {rehearsal && <p className="w-full text-sm">افصل البروفة قبل حفظ الخبر على الخادم. لتُبقي مسودتك الخاصة، اختر البقاء ثم انتقل إلى تبويب آخر.</p>}
          <button type="button" disabled={!!rehearsal || !isDirty || hasEmergencyDraft || saving || !canEditContent || lock.status === 'acquiring'}
            className="min-h-11 rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white disabled:opacity-50"
            onClick={async () => {
              if (!workspaceClose || !await saveContent(true)) return;
              workspaceClose.finish();
              setWorkspaceClose(undefined);
            }}>حفظ وإغلاق التبويب</button>
          <button type="button" ref={stayInWorkspace} disabled={saving} onClick={() => setWorkspaceClose(undefined)}
            className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold">البقاء</button>
          <button type="button" disabled={saving} onClick={() => {
            if (!clearDraft()) {
              notify({ type: 'error', title: 'تعذّر حذف المسودة المحلية', message: 'بقي التبويب مفتوحًا لمتابعة العمل.' });
              return;
            }
            workspaceClose?.finish();
            setWorkspaceClose(undefined);
          }} className="min-h-11 rounded-lg px-3 text-sm font-semibold text-red-700">تجاهل التعديلات وإغلاق</button>
        </div>
      </Modal>
      {hasEmergencyDraft && (
        <NewsDraftRecoveryPanel
          versionChanged={draftVersionChanged || (!!draftComparison && !comparison)}
          comparison={comparison}
          disabled={!canEditContent || newerVersionAvailable || saving}
          onToggle={key => setDraftComparison(previous => previous && ({
            ...previous, selected: previous.selected.includes(key)
              ? previous.selected.filter(item => item !== key) : [...previous.selected, key],
          }))}
          onCompare={compareEmergencyDraft}
          onRestore={handleRestoreEmergencyDraft}
          onDiscard={async () => {
            if (await confirmDialog({ title: 'حذف النسخة المحلية', message: 'سيُحذف ما لم يُحفظ من هذه المسودة على الجهاز.', confirmLabel: 'حذف' })) clearDraft();
          }}
        />
      )}

      {/* Edit lock: someone else is editing this story */}
      {lock.holder?.revokedAt && <EditLeaseNotice lease={lock} />}
      {newsItem?.id && <EditAvailableNotice key={'availability:' + newsItem.id} lease={lock} collection="news" entityId={newsItem.id}
        dirty={isDirty || saving || pendingWrite || hasEmergencyDraft} onReload={row => loadFromItem(row.d)} />}
      {(lockedByOther || advisory) && lockHolder && !lock.holder?.revokedAt && (
        <div role="alert" className="bg-amber-50 border border-amber-300 p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-amber-900">
          <div className="flex items-center gap-2.5">
            <Lock className="w-5 h-5 text-amber-700 shrink-0" />
            <div>
              <strong className="text-xs font-bold block">هذا الخبر قيد التحرير الآن لدى {lockHolder.userName}</strong>
              <span className="text-2xs text-amber-700">{advisory ? 'يمكنك التحرير أيضًا. إذا تغيّرت النسخة فستحتاج إلى مراجعتها قبل الحفظ.' : editableStory ? 'يمكنك القراءة فقط حتى ينتهي من التحرير. ستُتاح الكتابة تلقائياً عند إغلاقه للخبر.' : 'يتحدث النص هنا تلقائياً حين يحفظ تعديلاته.'}</span>
            </div>
          </div>
          {editableStory && lock.status === 'locked' && can('news.edit_any') && (
            <button
              type="button"
              onClick={async () => {
                if ((await confirmDialog(`سيفقد ${lock.holder?.userName} أي تعديلات غير محفوظة. تولي تحرير الخبر؟`))) void lock.takeOver();
              }}
              className="min-h-11 sm:min-h-9 px-3 py-1.5 bg-amber-700 hover:bg-amber-800 text-white rounded-lg text-xs font-bold"
            >
              تولي التحرير
            </button>
          )}
        </div>
      )}

      {!lockedByOther && newsItem?.id && !editableStory && (
        <div className="bg-slate-50 border border-slate-200 px-3 py-2 rounded-2xl text-xs text-slate-700 font-semibold flex items-center gap-2">
          <Lock className="w-4 h-4 text-slate-500 shrink-0" />
          للقراءة فقط:{' '}
          {reviewMode
            ? 'راجع النص وحدّد أي مقطع لتضيف عليه ملاحظة للكاتب؛ التعديل لكاتبه أو للمحرر.'
            : newsItem.status === 'PUBLISHED' || newsItem.status === 'APPROVED'
            ? 'تعديل خبر معتمد أو منشور يتطلب صلاحية الاعتماد أو النشر.'
            : 'لا تملك صلاحية تعديل هذا الخبر.'}
        </div>
      )}

      {activeHandoff && handoffPanel}
      {reviewBlock && <p role="status" className="text-sm font-medium text-amber-800">{reviewBlock}</p>}
      {followup && <section aria-label="متابعة التصحيح" className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800">
        <div className="min-w-0 flex-1 basis-64">
          <strong>مسؤول التصحيح · {followup.userName}</strong> · {pendingWrite ? 'بانتظار المزامنة' : followup.completedAt
            ? 'أُنجز وأُعيد للمراجعة' : followup.receivedAt ? 'أكّد الاستلام' : 'بانتظار الاستلام'}
          {!followup.completedAt && <EditorialReturnNote note={followup.note} reviewer={followup.requestedByName} at={followup.at} />}
        </div>
        {!followup.receivedAt && !followup.completedAt && followup.userId === currentUser.id &&
          <button type="button" className={QUIET_BUTTON + ' min-h-11 px-3'} disabled={pendingWrite || reviewBusy || isDirty}
            onClick={() => void runReview(() => acknowledgeRevision(newsItem!.id), 'تم تأكيد استلام التصحيح')}>استلام التصحيح</button>}
      </section>}
      {newsItem?.breakingRequest && (
        <div role="status" className="bg-red-50 border border-red-200 p-3 rounded-2xl text-xs text-red-900 flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold flex items-center gap-2">
            <Flame className="w-4 h-4 text-red-600 shrink-0" />
            عاجل من الميدان: أرسله {newsItem.breakingRequest.byName} {new Date(newsItem.breakingRequest.at).toLocaleTimeString(appLocale(), { ...zoneOptions(), hour: '2-digit', minute: '2-digit' })}.{' '}
            تفعيل شريط مدار مستقل عن قرار البث.
          </span>
          <span className="flex flex-wrap gap-2">
            {can('news.breaking_push') && canEditContent && !isBreaking && (
              <button type="button" onClick={() => setIsBreaking(true)} className="min-h-11 sm:min-h-9 px-3 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold">
                تفعيل العاجل لشريط مدار
              </button>
            )}
            {(can('news.breaking_push') || can('news.approve')) && (
              <button type="button" disabled={reviewBusy} onClick={() => void runReview(() => closeBreakingRequest(newsItem.id), 'أُغلق طلب العاجل')} className="min-h-11 sm:min-h-9 px-3 rounded-lg border border-red-300 text-red-800 font-semibold hover:bg-red-100 disabled:opacity-50">
                إغلاق الطلب
              </button>
            )}
          </span>
        </div>
      )}

      {isUnderEmbargo(newsItem) && (
        <div role="status" className="bg-rose-50 border border-rose-200 p-3 rounded-2xl text-xs text-rose-900 font-semibold flex flex-wrap items-center gap-2">
          <Lock className="w-4 h-4 text-rose-600" />
          تحت الحظر حتى <NewsTimeHint value={newsItem!.embargoUntil!} /> — يمكن تحريره واعتماده، لكن لا يُنشر ولا يُذاع قبل ذلك.
          {newsItem!.embargoNote ? ` (${newsItem!.embargoNote})` : ''}
        </div>
      )}

      {newsItem?.status === 'SCHEDULED' && newsItem.scheduledDate && (
        <div className="bg-sky-50 border border-sky-200 p-3 rounded-2xl text-xs text-sky-900 font-semibold flex flex-wrap items-center gap-2">
          <Clock className="w-4 h-4 text-sky-600" />
          مجدول للنشر تلقائياً في <NewsTimeHint value={newsItem.scheduledDate} />
        </div>
      )}

      {newerVersionAvailable && !lockedByOther && (
        <div className="bg-blue-50 border border-blue-200 p-3 rounded-2xl flex flex-wrap items-center justify-between gap-2 text-xs text-blue-900">
          <span className="font-semibold">حُفظت نسخة أحدث من هذا الخبر على الخادم بعد فتحك له.</span>
          <button
            type="button"
            onClick={() => newsItem && loadFromItem(newsItem)}
            className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold"
          >
            تحميل أحدث نسخة (تُفقد تعديلاتك غير المحفوظة)
          </button>
        </div>
      )}

      {(() => {
        const notes = matchingPronunciations(content, apiService.getPronunciationTerms());
        return notes.length > 0 ? <PronunciationPanel notes={notes} /> : null;
      })()}
      {/* Top Header & Actions Bar: one back control, the status once, then the decisions */}
      <div className={isMidone
        ? 'midone-editor-heading sm:sticky sm:top-[var(--workspace-toolbar-height,4rem)] z-20 bg-white border-b border-slate-200 py-2.5 flex flex-wrap items-center justify-between gap-3'
        : 'midone-editor-heading sm:sticky sm:top-[var(--workspace-toolbar-height,4rem)] z-20 bg-white border-b border-slate-200 py-2 flex flex-wrap items-center justify-between gap-2'}>
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            disabled={saving || statusSubmitting}
            onClick={async () => {
              if (savingRef.current || statusSubmitting) return;
              if (isDirty && !ro) {
                const ok = await confirmDialog({
                  title: 'تغييرات غير محفوظة',
                  message: 'لديك تعديلات غير محفوظة على الخبر. هل تريد المغادرة دون حفظ؟',
                  confirmLabel: 'مغادرة دون حفظ',
                  cancelLabel: 'البقاء في المحرر',
                  danger: true,
                });
                if (!ok) return;
                persistDraft();
              }
              onCancel();
            }}
            className="min-h-11 min-w-11 flex items-center justify-center text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl border border-slate-200/80 bg-white shadow-2xs transition-colors"
            title="العودة لقائمة الأخبار"
            aria-label="العودة لقائمة الأخبار"
          >
            <ArrowRight className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-bold text-slate-900">
              {reviewMode ? 'مراجعة الخبر' : newsItem ? (ro ? 'قراءة الخبر' : 'تحرير الخبر') : 'إنشاء خبر جديد'}
            </h1>
            <MessageOriginLabel origin={newsItem?.messageOrigin} />
            <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
              <Badge variant={newsItem?.status === 'PUBLISHED' ? 'success' : newsItem?.status === 'APPROVED' ? 'primary' : newsItem?.status === 'UNDER_REVIEW' ? 'warning' : 'default'} size="sm">
                {pendingWrite ? 'محليًا' : 'الحالة'}: {newsItem?.status ? NEWS_STATUS_LABELS[newsItem.status] : 'مسودة جديدة'}
              </Badge>
              {pendingWrite && <span role="status" className="text-xs font-bold text-amber-800">بانتظار تأكيد الخادم</span>}
              {queuePosition && (
                <span className="px-2 py-0.5 rounded-full bg-slate-900 text-white text-xs font-bold tabular-nums" aria-label={`الخبر ${queuePosition} في طابور المراجعة`} title="الموضع في طابور المراجعة">
                  {queuePosition}
                </span>
              )}
              {aiAssisted && <AiReviewBadge item={{ aiAssisted, aiReview: !isDirty ? newsItem?.aiReview : undefined }} />}
              {isBreaking && (
                <Badge variant="danger" size="sm" dot>
                  خبر عاجل
                </Badge>
              )}
              {newsItem && isBreakingLive(newsItem) && newsItem.breakingUntil && (
                <span className="text-xs text-rose-800">ينتهي على شريط مدار في <NewsTimeHint value={newsItem.breakingUntil} /></span>
              )}
              {qualityPassed && !pendingWrite && newsItem?.qualityCheck && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold" title={newsItem.qualityCheck.note || undefined}>
                  <ShieldCheck className="w-3.5 h-3.5" />
                  اجتازت التدقيق — {newsItem.qualityCheck.byName}، {new Date(newsItem.qualityCheck.at).toLocaleTimeString(appLocale(), { ...zoneOptions(), hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
              {reviewClaim && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-sky-50 border border-sky-200 text-sky-800 text-xs font-bold">
                  <Hand className="w-3.5 h-3.5" />
                  {reviewClaim.userId === currentUser.id ? 'تراجعها أنت الآن' : `يراجعها الآن ${reviewClaim.userName}`}
                </span>
              )}
              {reviewMode && <span className="text-xs text-slate-600">زمن الإلقاء: <strong className="text-slate-900">{textStats.label}</strong></span>}
            </div>
          </div>
        </div>
        {!focusedWriting && archiveTrigger}

        {/* Action Buttons (only what the server will accept) */}
        <div ref={actionBarRef} role="toolbar" aria-label="إجراءات تحرير الخبر" className="fixed sm:static bottom-0 inset-x-0 sm:inset-auto z-30 bg-white border-t sm:border-t-0 border-slate-200/90 p-3 sm:p-0 flex flex-wrap items-center gap-2 shadow-md sm:shadow-none" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
              {!ro && (
                <div role="status" aria-live="polite" aria-label="حالة حفظ الخبر" className="flex w-full min-w-0 items-center gap-1.5 text-xs font-semibold text-slate-700 empty:hidden lg:w-56 lg:min-h-11 lg:shrink-0">
                  {saving ? 'جارٍ الحفظ على الخادم...' : saveState === 'queued' && !isDirty ? 'غير متصل: محفوظ على جهازك وسيُرسل عند عودة الاتصال' : saveState === 'failed' ? 'تعذر الحفظ؛ تعديلاتك باقية في المحرر' : saveState === 'saved' && !isDirty ? 'تم الحفظ على الخادم' : draftSavedMinute !== null && isDirty && !draftStorageFailed ? (
                    <>
                      <CheckCircle className="w-3 h-3 shrink-0 text-amber-500" />
                      <span>تغييرات غير محفوظة{' '}
                        <span className="font-normal tabular-nums lg:block">{sharedTerminalEnabled() ? 'نسخة مؤقتة في هذه الصفحة' : 'نسخة احتياطية على هذا الجهاز'} {new Date(draftSavedMinute * 60_000).toLocaleTimeString(appLocale(), { ...zoneOptions(), hour: '2-digit', minute: '2-digit' })}</span>
                      </span>
                    </>
                  ) : isDirty ? 'تغييرات غير محفوظة' : newsItem?.id ? 'لا توجد تغييرات غير محفوظة' : null}
                </div>
              )}
          {reviewMode ? (
            <>
              {transitions.includes('APPROVED') && (
                <button
                  type="button"
                  onClick={() => handleTriggerStatusChange('APPROVED')}
                  title="Ctrl+Enter"
                  aria-keyshortcuts="Control+Enter Meta+Enter"
                  className={`min-h-11 flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold shadow-2xs ${PRIMARY_BUTTON}`}
                >
                  <CheckCircle className="w-4 h-4" />
                  {urgentException ? 'اعتماد استثنائي للعاجل' : nextReviewId && onNextReview ? 'اعتماد والتالي' : 'اعتماد الخبر للنشر'}
                </button>
              )}
              {mayPassQuality && (
                <button
                  type="button"
                  onClick={() => void handlePassQuality()}
                  disabled={reviewBusy || isDirty}
                  title={isDirty ? 'احفظ تعديلاتك أولاً' : 'يسجّل أنك دققت النص، دون اعتماده أو نشره'}
                  className={`min-h-11 flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold disabled:opacity-50 ${transitions.includes('APPROVED') ? QUIET_BUTTON : PRIMARY_BUTTON}`}
                >
                  <ShieldCheck className="w-4 h-4" />
                  اجتازت التدقيق
                </button>
              )}
              {transitions.includes('NEEDS_REVISION') && (
                <button
                  type="button"
                  onClick={() => handleTriggerStatusChange('NEEDS_REVISION')}
                  title="Ctrl+Shift+Enter"
                  aria-keyshortcuts="Control+Shift+Enter"
                  className={`min-h-11 flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold ${QUIET_BUTTON}`}
                >
                  <CornerUpLeft className="w-4 h-4" />
                  إعادة مع سبب
                </button>
              )}
              {!reviewClaim && mayClaim && (
                <button type="button" disabled={reviewBusy} onClick={() => void runReview(() => claimReview(newsItem!.id), 'الخبر محجوز لمراجعتك (30 دقيقة)')} title="يحجز الخبر لك كي لا يراجعه زميل في الوقت نفسه" className="hidden sm:flex min-h-11 items-center gap-1.5 px-3 py-2 border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-800 rounded-lg text-xs font-bold disabled:opacity-50">
                  <Hand className="w-4 h-4" />
                  أراجعها الآن
                </button>
              )}
              {reviewClaim?.userId === currentUser.id && (
                <button type="button" disabled={reviewBusy} onClick={() => void runReview(() => releaseReview(newsItem!.id), 'عاد الخبر إلى طابور المراجعة')} className="hidden sm:flex min-h-11 items-center gap-1.5 px-3 py-2 border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-bold disabled:opacity-50">
                  إنهاء استلامي
                </button>
              )}
              {reviewClaim && reviewClaim.userId !== currentUser.id && mayClaim && (
                <button
                  type="button"
                  disabled={reviewBusy}
                  onClick={() => void takeOverReview()}
                  className="hidden sm:flex min-h-11 items-center gap-1.5 px-3 py-2 border border-sky-300 text-sky-800 rounded-lg text-xs font-bold disabled:opacity-50"
                >
                  <Hand className="w-4 h-4" />
                  تولّي المراجعة
                </button>
              )}
              {nextReviewId && onNextReview && (
                <button type="button" disabled={reviewBusy || pendingWrite} onClick={advanceReview} title="الانتقال إلى الخبر التالي في الطابور دون قرار" className="hidden sm:flex min-h-11 items-center gap-1.5 px-3 py-2 border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-bold disabled:opacity-50">
                  <SkipForward className="w-4 h-4 rtl:-scale-x-100" />
                  تخطٍّ
                </button>
              )}
              {canEditContent && (
                <button type="button" onClick={handleSaveDraft} disabled={saving || lock.status === 'acquiring'} title="حفظ (Ctrl+S)" aria-keyshortcuts="Control+S Meta+S" className="flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-3 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-bold disabled:opacity-50">
                  <Save className="w-4 h-4" aria-hidden />
                  <span className={saveState === 'failed' ? '' : 'sr-only sm:not-sr-only'}>{saving ? 'جارٍ الحفظ...' : saveState === 'failed' ? 'إعادة محاولة الحفظ' : 'حفظ التغييرات'}</span>
                </button>
              )}
              {transitions.includes('REJECTED') && (
                <button type="button" onClick={() => handleTriggerStatusChange('REJECTED')} className="hidden sm:flex min-h-11 items-center gap-1.5 px-3 py-2 text-red-700 hover:bg-red-50 rounded-lg text-xs font-bold">
                  رفض نهائي
                </button>
              )}
              <button type="button" onClick={() => setIsHistoryOpen(true)} className="hidden sm:flex min-h-11 items-center gap-1.5 px-3 py-2 text-slate-700 hover:bg-slate-50 rounded-lg text-xs font-bold">
                <History className="w-4 h-4" />
                سجل النسخ
              </button>
            </>
          ) : (
            <>
          {newsItem?.id && (
            <button
              type="button"
              onClick={() => setIsHistoryOpen(true)}
              className="hidden sm:flex min-h-11 items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-bold"
            >
              <History className="w-4 h-4" />
              سجل النسخ
            </button>
          )}
          {canEditContent && (
            <button
              type="button"
              onClick={handleSaveDraft}
              disabled={saving || lock.status === 'acquiring'}
              title="حفظ (Ctrl+S)"
              aria-keyshortcuts="Control+S Meta+S"
              className={`min-h-11 flex items-center gap-1.5 ${focusedWriting ? 'px-2 sm:px-4' : 'px-4'} py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-bold transition-colors disabled:opacity-50`}
            >
              <Save className="w-4 h-4" />
              {rehearsal ? 'حفظ على الجهاز فقط' : saving ? 'جارٍ الحفظ...' : saveState === 'failed' ? 'إعادة محاولة الحفظ' : newsItem?.id ? 'حفظ التغييرات' : 'حفظ كمسودة'}
            </button>
          )}

          {canEditContent && (
             <button type="button" onClick={() => saveContent(false)} disabled={!!rehearsal || saving || lock.status === 'acquiring'}
              className="hidden sm:flex min-h-11 items-center gap-1.5 px-4 py-2 border border-slate-200 text-slate-700 rounded-lg text-xs font-bold hover:bg-slate-50 disabled:opacity-50">
              <Save className="w-4 h-4" /> حفظ وإغلاق
            </button>
          )}

          {canCreateForReview && !rehearsal && (
            <button
              type="button"
              disabled={saving}
              onClick={() => handleTriggerStatusChange('UNDER_REVIEW')}
              title="Ctrl+Enter"
              aria-keyshortcuts="Control+Enter Meta+Enter"
              className={`min-h-11 flex items-center gap-1.5 ${focusedWriting ? 'px-2 sm:px-4' : 'px-4'} py-2 rounded-lg text-xs font-bold transition-colors ${PRIMARY_BUTTON}`}
            >
              <Send className="w-4 h-4" />
              حفظ وإرسال للمراجعة
            </button>
          )}

          {!newsItem && !focusedWriting && canEditContent && <button type="button" onClick={() => void discardNewStory()} disabled={saving || statusSubmitting}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50">
            إلغاء إنشاء الخبر
          </button>}

          {!lockedByOther &&
            transitions
              .filter((t) => TRANSITION_BUTTONS[t])
              .map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => handleTriggerStatusChange(t)}
                  className={`${t === primaryTransition ? 'flex' : 'hidden sm:flex'} min-h-11 items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold transition-colors ${transitionClass(t)}`}
                >
                  {t === 'UNDER_REVIEW' && <Send className="w-4 h-4" />}
                  {t === 'APPROVED' && <CheckCircle className="w-4 h-4" />}
                  {t === 'PUBLISHED' && <Radio className="w-4 h-4" />}
                  {newsItem?.status === 'SCHEDULED' && t === 'APPROVED' ? 'إلغاء الجدولة' : TRANSITION_BUTTONS[t]!.label}
                </button>
              ))}
            </>
          )}
        </div>
      </div>

      {newsItem?.id && !focusedWriting && <details className="sm:hidden border-b border-slate-200">
        <summary className="min-h-11 flex items-center text-sm font-semibold text-slate-700 cursor-pointer">إجراءات إضافية</summary>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setIsHistoryOpen(true)} className="min-h-11 px-3 flex items-center gap-2 text-sm"><History className="w-4 h-4" />سجل النسخ</button>
          {canEditContent && <button type="button" disabled={saving || lock.status === 'acquiring'} onClick={() => void saveContent(false)} className="min-h-11 px-3 flex items-center gap-2 text-sm disabled:opacity-50"><Save className="w-4 h-4" />حفظ وإغلاق</button>}
          {reviewMode && !reviewClaim && mayClaim && <button type="button" disabled={reviewBusy} onClick={() => void runReview(() => claimReview(newsItem.id), 'الخبر محجوز لمراجعتك (30 دقيقة)')} className="min-h-11 px-3 text-sm font-semibold text-sky-700">أراجعها الآن</button>}
          {reviewMode && reviewClaim?.userId === currentUser.id && <button type="button" disabled={reviewBusy} onClick={() => void runReview(() => releaseReview(newsItem.id), 'عاد الخبر إلى طابور المراجعة')} className="min-h-11 px-3 text-sm font-semibold text-slate-700">إنهاء استلامي</button>}
          {reviewMode && reviewClaim && reviewClaim.userId !== currentUser.id && mayClaim && <button type="button" disabled={reviewBusy} onClick={() => void takeOverReview()} className="min-h-11 px-3 text-sm font-semibold text-sky-700">تولّي المراجعة</button>}
          {reviewMode && nextReviewId && onNextReview && <button type="button" disabled={reviewBusy || pendingWrite} onClick={advanceReview} className="min-h-11 px-3 text-sm font-semibold text-slate-700 disabled:opacity-50">تخطٍّ</button>}
          {!lockedByOther && transitions.filter(t => (reviewMode ? t === 'REJECTED' || t === 'DRAFT' : t !== primaryTransition) && TRANSITION_BUTTONS[t]).map(t => <button key={t} type="button" onClick={() => handleTriggerStatusChange(t)} className="min-h-11 px-3 text-sm font-semibold text-blue-700">{t === 'REJECTED' && reviewMode ? 'رفض نهائي' : newsItem?.status === 'SCHEDULED' && t === 'APPROVED' ? 'إلغاء الجدولة' : TRANSITION_BUTTONS[t]!.label}</button>)}
        </div>
      </details>}

      {rehearsal && <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1 text-xs text-amber-900">
        <p>بروفة خاصة على هذا الجهاز. افصل البروفة قبل الحفظ على الخادم أو الإرسال للمراجعة.</p>
        <button type="button" className="min-h-11 font-bold underline" onClick={() => setRehearsal(null)}>فصل البروفة</button>
      </div>}
      {!focusedWriting && !newsItem && !rehearsal && canEditContent && !saving && canRequestBreaking(can) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <button type="button" onClick={() => setFieldBreaking(true)}
            className="min-h-11 rounded-lg border border-rose-200 px-3 text-sm font-semibold text-rose-800 focus-visible:outline-2 focus-visible:outline-rose-700">
            نموذج العاجل الميداني
          </button>
          <p className="text-xs text-slate-600">ينتقل العنوان والمكان والمرفقات بين النموذجين. يبقى نصّ كل نموذج في مسودته.</p>
        </div>
      )}

      {!focusedWriting && !assistantOpen && <div role="tablist" aria-label="مساحة الخبر" className="midone-work-tabs flex gap-1 border-b border-slate-200">
        {workspaceTabs.map((tab, index) => <button key={tab} type="button" role="tab" id={tabKey + tab}
          aria-controls={tabKey + 'workspace'} aria-selected={currentTab === tab} tabIndex={currentTab === tab ? 0 : -1}
          onClick={() => setWorkspaceTab(tab)}
          onKeyDown={event => {
            if (!['ArrowRight','ArrowLeft','Home','End'].includes(event.key)) return;
            event.preventDefault();
            const n = workspaceTabs.length;
            const next = workspaceTabs[event.key === 'End' ? n - 1 : event.key === 'Home' ? 0 :
              (index + (event.key === 'ArrowLeft' ? 1 : -1) + n) % n];
            setWorkspaceTab(next);
            document.getElementById(tabKey + next)?.focus();
          }}
          className={'inline-flex min-h-11 items-center gap-1 border-b-2 px-1 text-xs font-bold sm:gap-2 sm:px-3 sm:text-sm ' +
            (currentTab === tab ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-600 hover:bg-slate-100')}>
          {tab === 'graphics' ? <>الجرافيك{instances.items.length > 0 && <span aria-hidden="true">{instances.items.length}</span>}</>
            : tab === 'montage' ? <><Clapperboard size={17}/>المونتاج{mediaTimeline.length > 0 && <span aria-hidden="true">{mediaTimeline.length}</span>}</>
            : <><FilePenLine size={17}/>تحرير الخبر</>}
        </button>)}
      </div>}
      <div role={focusedWriting || assistantOpen ? undefined : 'tabpanel'} id={tabKey + 'workspace'}
        aria-labelledby={focusedWriting || assistantOpen ? undefined : tabKey + currentTab} className="space-y-4">
      {timelineActive && <React.Suspense fallback={<div role="status" className="min-h-48 rounded-xl bg-slate-100 p-4 motion-safe:animate-pulse">تحميل المونتاج…</div>}>
        <NewsMediaTimeline key={draftKey} cues={mediaTimeline} onChange={setMediaTimeline}
          sources={timelineSources()} graphics={mayReadGraphics ? instances.items : []}
          onGraphicsChange={mayEditNewsGraf && !saving ? instances.props.onChange : undefined}
          onEditGraphics={showGraphics && !rehearsal ? () => setWorkspaceTab('graphics') : undefined}
          onEditSources={() => document.getElementById('news-media-fields')?.scrollIntoView({ block: 'center' })}
          readOnly={ro || saving || newerVersionAvailable} />
      </React.Suspense>}
      <div className={currentTab !== 'text' ? 'hidden' : 'contents'}>
      {/* Broadcast Timing & Production Tools Banner (in review mode the text comes first) */}
      {!reviewMode && !focusedWriting && (
        <NewsBroadcastToolsBar
          textStats={textStats}
          content={content}
          onContentChange={setContent}
          canEditContent={canEditContent}
          saving={saving}
          canUseEditorialAi={canUseEditorialAi}
          assistantOpen={assistantOpen}
          onOpenAiCopilot={() => setAssistant(assistantOpen ? null : {})}
          onOpenAiTool={(initialMode, fullDiacritics) => setAssistant({ initialMode, ...(fullDiacritics ? { fullDiacritics } : {}) })}
          onOpenCgModal={() => setGraphicsSource('toolbar')}
          newsItem={newsItem}
          canCreateRequest={can('requests.create')}
          onCreateRequest={setRequestDraft}
          title={title}
          shortTitle={shortTitle}
          summary={summary}
          priority={priority}
          locationName={locationName}
          keywords={keywords}
          copiedPrompter={copiedPrompter}
          onCopyPrompterText={handleCopyPrompterText}
        />
      )}

      <div className={focusedWriting && !assistantOpen
          ? 'sticky top-[var(--workspace-toolbar-height)] sm:top-[calc(var(--workspace-toolbar-height)+var(--news-toolbar-height,0px))] z-20 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-200 bg-white px-2 py-1.5'
          : 'flex flex-wrap items-center gap-x-3 gap-y-1'}>
          {canFocusWriting && <button type="button" aria-pressed={focusedWriting} aria-controls="news-editor-metadata"
            title="وضع التركيز (Ctrl+Shift+F)" aria-keyshortcuts="Control+Shift+F Meta+Shift+F"
            onPointerDown={rememberWritingPosition} onClick={toggleWritingFocus}
            className={`min-h-11 rounded-lg border px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-blue-600 ${focusedWriting ? 'border-blue-300 bg-blue-50 text-blue-800' : 'border-slate-300 text-slate-700 hover:bg-slate-50'}`}>
            وضع التركيز
          </button>}
          <div className={focusedWriting ? 'hidden lg:contents' : 'contents'}>
            <EditorialStage kind="news" status={newsItem?.status || 'DRAFT'} pending={pendingWrite}
              holder={lock.status === 'held' ? currentUser.fullName : lockHolder?.revokedAt ? undefined : lockHolder?.userName} />
          </div>
          {focusedWriting && <>
            <button type="button" aria-expanded={showWritingHelp} aria-controls="news-writing-help"
              onPointerDown={rememberWritingPosition}
              onClick={() => {
                if (showWritingHelp) { closeWritingHelp(); return; }
                rememberWritingPosition();
                setShowWritingHelp(true);
                requestAnimationFrame(() => writingHelp.current?.focus({ preventScroll: true }));
              }}
              className="min-h-11 rounded-md px-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600">
              مساعدة الكتابة
            </button>
            <span className="hidden tabular-nums text-xs text-slate-700 sm:inline">عدد الكلمات {textStats.words} · زمن الإلقاء {textStats.readingSeconds} ث</span>
            {showWritingHelp && <section ref={writingHelp} id="news-writing-help" tabIndex={-1}
              aria-label="مساعدة الكتابة" className="absolute inset-x-0 top-full space-y-2 rounded-b-lg border border-slate-200 bg-white p-3 shadow-md">
              <p className="text-sm text-slate-800">استخدم «حفظ» للاحتفاظ بالتغييرات، و«وضع التركيز» لإظهار بيانات الخبر مجددًا.</p>
              <button type="button" onClick={closeWritingHelp}
                className="min-h-11 rounded-md border border-slate-300 px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600">
                العودة إلى موضع الكتابة
              </button>
            </section>}
          </>}
      </div>

      </div>
      {/* Main Grid: Content Area & Metadata Sidebar */}
      <div ref={editorWorkspace} className={graphicsActive ? 'min-w-0' : timelineActive ? (showGraphics ? 'grid min-w-0 gap-4 lg:grid-cols-2' : 'min-w-0') : assistantOpen ? 'grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_clamp(20rem,30vw,26rem)]'
        : focusedWriting ? 'mx-auto w-full max-w-5xl' : 'grid grid-cols-1 gap-4 xl:gap-6 lg:grid-cols-3'}>
        <div className={currentTab !== 'text' ? (showGraphics ? 'min-w-0 [&>:not(#news-graphics-fields)]:hidden' : 'hidden') : focusedWriting || assistantOpen ? 'min-w-0 space-y-4' : 'min-w-0 space-y-4 lg:col-span-2'}>
          {fieldUndo && fieldUndo.key === draftKey && !saving && !newerVersionAvailable && canEditContent &&
            fieldVersion() === fieldUndo.after && <FieldUndo undo={() => { fieldUndo.restore(); setFieldUndo(undefined); }} />}
          <NewsStoryFields
            focusedWriting={focusedWriting}
            title={title}
            shortTitle={shortTitle}
            summary={summary}
            readOnly={ro}
            canEditContent={canEditContent}
            canPostReview={canPostReview}
            isNew={!newsItem}
            stationId={currentUser.stationId}
            isBreaking={isBreaking}
            contentError={contentError}
            onTitleChange={value => { setTitle(value); if (contentError?.field === 'title') setContentError(null); }}
            onShortTitleChange={setShortTitle}
            onSummaryChange={setSummary}
            onApplyProofread={(nextTitle, nextSummary) => { setTitle(nextTitle); setSummary(nextSummary); }}
            onNoteOnHeadline={noteOnHeadline}
            toolsDisabled={saving || statusSubmitting || newerVersionAvailable}
            onQuick={showFieldTools ? command => setAssistant({ command }) : undefined}
            onSuggest={showFieldTools ? field => setAssistant(field === 'summary'
              ? { initialMode: 'ANCHOR_LEAD' }
              : { initialMode: 'HEADLINES', headlineTarget: field,
                  initialInstruction: field === 'shortTitle' ? 'اقترح عناوين مناسبة لشريط الأخبار من عشر كلمات على الأكثر، بحد أقصى 120 حرفًا.' : undefined }) : undefined}
            onOpenGraphics={showFieldTools ? () => setGraphicsSource('ticker') : undefined}
          />
          {!focusedWriting && <EditorialReadiness result={newsReadiness({
            title, summary, content, sourceId, sourceName,
            keywords, storyId, priority, isBreaking, locationName, breakingRequest: newsItem?.breakingRequest,
            deskAlertCount: newsItem?.deskAlertCount,
          }, defaults, studioPilot ? instances.readiness(grafDraft ? grafCheck : undefined) : undefined)} />}
          {!focusedWriting && !activeHandoff && handoffPanel}
          {!focusedWriting && newsItem?.id && <div className="max-w-lg"><WorkFocusRecordLinks kind="news" recordId={newsItem.id} /></div>}

          {/* Full Rich Text Editor */}
          <div className={`midone-work-surface rounded-xl border border-slate-200 bg-white shadow-2xs ${focusedWriting ? 'p-2' : 'space-y-2 p-3 sm:p-5'}`}>
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-xs font-bold text-slate-700">{focusedWriting ? 'نص الخبر' : 'محتوى التقرير الصحفي الكامل'} *</span>
                {showFieldTools && <>
                  <FieldTool icon={SpellCheck} label="تدقيق نص الخبر بالمساعد" disabled={saving || statusSubmitting || newerVersionAvailable}
                    onClick={() => setAssistant({ initialMode: 'PROOFREAD' })} />
                  <FieldTool icon={Tv} label="صياغة نص الخبر للتلفزيون" disabled={saving || statusSubmitting || newerVersionAvailable}
                    onClick={() => setAssistant({ initialMode: 'TV_REWRITE' })} />
                </>}
              </div>
              {ro ? (
                canPostReview && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    disabled={!selectedQuote}
                    onClick={() => {
                      setReviewSeed({ quote: selectedQuote, key: Date.now() });
                      setSelectedQuote('');
                    }}
                    title={selectedQuote ? `«${selectedQuote.slice(0, 60)}»` : 'حدّد بالفأرة جملة من النص أولاً'}
                    className="min-h-11 sm:min-h-9 inline-flex items-center gap-1.5 px-3 rounded-lg border border-blue-300 bg-blue-50 text-blue-800 text-xs font-bold disabled:opacity-50"
                  >
                    <MessageSquarePlus className="w-4 h-4" />
                    ملاحظة على المقطع المحدد
                  </button>
                )
              ) : (
                selectedParagraph && canUseEditorialAi && !assistantOpen && !reviewMode
                  ? <button type="button" disabled={saving} onMouseDown={event => event.preventDefault()}
                      onClick={() => setAssistant({ paragraph: selectedParagraph })}
                      className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-50 px-3 text-sm font-semibold text-blue-800 hover:bg-blue-100">
                      <Sparkles size={16} aria-hidden="true" />مراجعة الفقرة المحددة
                    </button>
                  : !focusedWriting && <span className="text-xs text-slate-600">يمكن حفظ مسودة ناقصة؛ العنوان والنص مطلوبان للإرسال للمراجعة والنشر</span>
              )}
            </div>
            {contentError?.field === 'content' && (
              <p id="news-content-error" role="alert" className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                {contentError.message}
              </p>
            )}
            <div id="news-body-editor" ref={writingBody} onBlurCapture={rememberWritingPosition}
              onMouseUp={trackSelection} onKeyUp={trackSelection} onTouchEnd={() => window.setTimeout(trackSelection, 0)}>
            <RichTextEditor
              value={content}
              onChange={(val) => {
                setContent(val);
                if (contentError?.field === 'content') setContentError(null);
              }}
              readOnly={!canEditContent}
              errorDescriptionId={contentError?.field === 'content' ? 'news-content-error' : undefined}
              readTimeLead={summary}
              compactTools={focusedWriting}
              onProofSuggestion={ro && canPostReview ? (sg) => setReviewSeed({ quote: sg.excerpt, note: sg.note, key: Date.now() }) : undefined}
              onAiSelectionAction={canEditContent && canUseEditorialAi && !reviewMode ? ({ selectedText, mode, instruction, fullDiacritics }) => {
                const editor = editableWritingBody();
                const sel = window.getSelection();
                const para = editor && sel ? selectedEditorialParagraph(editor, sel, content) : undefined;
                const mappedMode = mode === 'BROADCAST_FORMAT' ? 'TV_REWRITE' : mode;
                const combinedInstruction = para && mappedMode === 'PROOFREAD'
                  ? instruction
                  : [instruction, `ركّز على هذا الجزء المحدد من النص: «${selectedText.slice(0, 600)}»`].filter(Boolean).join(' ');
                setAssistant({
                  paragraph: mappedMode === 'PROOFREAD' ? para : undefined,
                  initialMode: mappedMode,
                  initialInstruction: combinedInstruction,
                  ...(fullDiacritics ? { fullDiacritics: true } : {}),
                });
              } : undefined}
              minHeight={reviewMode ? '240px' : '400px'}
              placeholder="اكتب تفاصيل القصة الإخبارية كاملة، التصريحات، الخلفيات، والتحليلات الميدانية..."
            />
            </div>
          </div>

          {/* Review notes sit right under the text they quote */}
          {newsItem?.id && (
            <ReviewThreads
              collection="news"
              entityId={newsItem.id}
              text={newsItem.content || ''}
              version={newsItem.updatedAt || 'legacy'}
              canPost={!saving && canPostReview}
              title={newsItem.title}
              seed={reviewSeed}
            />
          )}

          {newsItem?.id && newsItem.stationId && (can('news.publish') || can('news.approve')) && ['APPROVED', 'PUBLISHED'].includes(newsItem.status) && (
            <NewsDelivery key={newsItem.id + ':' + newsItem.updatedAt} item={newsItem} version={dataStore.confirmedRow('news', newsItem.id)?.v}
              blocked={isDirty || newerVersionAvailable || saving || waitingForConnection()} />
          )}
          <EditorialPublishingPanel
            fields={[
              { label: 'العنوان الرئيسي', text: title, change: setTitle },
              { label: 'العنوان المختصر', text: shortTitle, change: setShortTitle },
              { label: 'المقدمة', text: summary, change: setSummary },
              { label: 'نص الخبر', text: content, html: true, change: setContent },
            ]}
            copy={digitalDraft}
            origins={newsItem?.digitalPackage?.origins}
            outputPackage={newsItem?.digitalPackage}
            outputsCurrent={!!newsItem?.id && digitalApprovalStatus(newsItem.status) && !isDirty && !newerVersionAvailable}
            onApproveOutput={(output, expectedVersion) => void saveContent(true, { digitalPackage: { ...digitalDraft, requestOutputApproval: { output, expectedVersion } } })}
            settings={apiService.getSettings().editorialPublishing ?? emptyEditorialPublishing()}
            readOnly={ro}
            saving={saving}
            approved={!!newsItem?.digitalPackage?.approval && digitalApprovalStatus(newsItem.status) && !isDirty && !newerVersionAvailable}
            canCopy={!isUnderEmbargo(newsItem)}
            canApprove={!!newsItem?.id && digitalApprovalStatus(newsItem.status) && can('news.approve') && !isDirty && !newerVersionAvailable && !waitingForConnection()}
            canSave={!rehearsal && isDirty && !newerVersionAvailable}
            onChange={setDigitalDraft}
            onSave={() => void saveContent(true)}
            onApprove={() => void saveContent(true, { digitalPackage: { ...digitalDraft, requestApproval: true } })}
          />

          {showGraphics && <div id="news-graphics-fields" hidden={focusedWriting} className={graphicsActive ? 'flex min-w-0 flex-col gap-3' : 'min-w-0 space-y-3'}>
            {!rehearsal && <ApprovedOgrafPicker key={JSON.stringify([currentUser.id, currentUser.stationId, currentUser.departmentId, draftKey])}
              value={grafDraft?.reference ?? null} onChange={pickGraf} editable={mayEditNewsGraf && !saving}
              instances={{ ...instances.props, context: 'news',
                workspace: graphicsActive ? {
                  videos: linkedGraphicVideos(apiService.getMedia(), [...videos.flatMap(v => v.kind === 'library' && v.mediaId ? [v.mediaId] : []), ...mediaIds]),
                  editClip: mayEditNewsGraf ? () => {
                    setWorkspaceTab('text');
                    requestAnimationFrame(() => document.getElementById('news-media-fields')?.scrollIntoView({ block: 'center' }));
                  } : undefined,
                } : undefined,
                sources: { title: shortTitle.trim() || title, location: locationName, editor: newsItem?.editorName,
                  writer: newsItem?.authorName || (!newsItem ? currentUser.fullName : undefined) } }} />}
            {mayRehearse && !saving && <PrivateOgrafRehearsal
              key={JSON.stringify([currentUser.id, currentUser.stationId, currentUser.departmentId, workspaceDraftId])}
              value={rehearsal} headline={shortTitle.trim() || title.trim()}
              onChange={next => { if (!savingRef.current) setRehearsal(next); }} />}
            {grafDraft && <ApprovedOgrafFields
              key={JSON.stringify([currentUser.id, currentUser.stationId, currentUser.departmentId, grafDraft.reference.candidateId, grafDraft.reference.revision])}
              reference={grafDraft.reference} draft={{ mode: 'static', values: grafDraft.values, start: '', end: '' }}
              onChange={draft => setGrafDraft(current => current && { ...current, values: draft.values })}
              context="news" onReadiness={setGrafCheck} editable={mayEditNewsGraf && !saving} />}
          </div>}

          {/* Embargo */}
          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-2">
            <label htmlFor="news-embargo" className="block text-xs font-bold text-slate-700 flex items-center gap-1.5">
              <Lock className="w-4 h-4 text-rose-500" />
              حظر النشر (Embargo)
            </label>
            <p className="text-2xs text-slate-500">للمواد الواردة تحت حظر زمني: لا يُنشر الخبر ولا يُجدول قبل هذا الموعد، ويظهر تحذير لمحرري النشرات.</p>
            <div className="flex flex-wrap items-center gap-2">
              <GregorianDateField
                id="news-embargo"
                type="datetime-local"
                value={embargoUntil}
                readOnly={ro}
                onChange={(e) => setEmbargoUntil(e.target.value)}
                className="px-3 py-2 border border-slate-300 rounded-xl text-xs"
              />
              {embargoUntil && <NewsTimeHint value={embargoUntil} />}
              <input
                aria-label="مصدر الحظر أو ملاحظته"
                value={embargoNote}
                onChange={(e) => setEmbargoNote(e.target.value)}
                disabled={!embargoUntil}
                readOnly={ro}
                placeholder="مثال: بطلب من الوزارة حتى المؤتمر الصحفي"
                className="flex-1 min-w-[12rem] px-3 py-2 border border-slate-300 rounded-xl text-xs disabled:bg-slate-50"
              />
              {embargoUntil && !ro && (
                <button type="button" onClick={() => { setEmbargoUntil(''); setEmbargoNote(''); }} className="text-2xs text-rose-600 font-bold hover:underline">
                  إزالة الحظر
                </button>
              )}
            </div>
          </div>

          {/* Internal Notes with Quick Directives */}
          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-2">
            <div className="flex items-center justify-between">
              <label htmlFor="news-editor-view-field-1" className="block text-xs font-bold text-slate-700 flex items-center gap-1.5">
                <Info className="w-4 h-4 text-blue-500" />
                ملاحظات الديسك الداخلية · لا تُنشر مع الخبر
              </label>
              {internalNotes && !ro && (
                <button
                  type="button"
                  onClick={() => setInternalNotes('')}
                  className="inline-flex items-center min-h-11 sm:min-h-6 px-1.5 rounded-md text-2xs text-rose-700 hover:text-rose-800 hover:bg-rose-50"
                >
                  مسح
                </button>
              )}
            </div>
            <textarea id="news-editor-view-field-1"
              rows={2}
              value={internalNotes}
              readOnly={ro}
              onChange={(e) => setInternalNotes(e.target.value)}
              placeholder="تعليمات للمذيعين، التحقق من الترجمة، توجيهات المخرج..."
              className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:ring-2 focus:ring-blue-500"
            />
            {!ro && <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-2xs text-slate-500 font-bold">توجيهات نموذجية:</span>
              {DIRECTIVE_PRESETS.map((preset, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() =>
                    setInternalNotes((prev) => (prev ? `${prev} ${preset}` : preset))
                  }
                  className="text-2xs bg-blue-50 hover:bg-blue-100 text-blue-700 px-2 py-0.5 rounded-md transition-colors border border-blue-200/50"
                >
                  {preset}
                </button>
              ))}
            </div>}
          </div>
        </div>

        {/* Right 1 Col: Editorial Metadata & Publishing Controls */}
        <div id="news-editor-metadata" className="min-w-0" hidden={focusedWriting || assistantOpen || graphicsActive}>
        <NewsMetadataPanel
          timelineOnly={timelineActive}
          newsItem={newsItem}
          currentUser={currentUser}
          ro={ro}
          canEditContent={canEditContent}
          canBreakingPush={can('news.breaking_push')}
          isBreaking={isBreaking}
          onBreakingChange={setIsBreaking}
          stories={stories}
          storyId={storyId}
          onStoryIdChange={setStoryId}
          categoryOptions={categoryOptions}
          categoryId={categoryId}
          editorialFlagId={editorialFlagId}
          onEditorialFlagChange={id => setEditorialFlagId(id ?? '')}
          onCategoryIdChange={setCategoryId}
          sources={sources}
          sourceId={sourceId}
          onSourceIdChange={setSourceId}
          priority={priority}
          onPriorityChange={setPriority}
          locationName={locationName}
          onLocationNameChange={setLocationName}
          eventDate={eventDate}
          onEventDateChange={setEventDate}
          mediaIds={mediaIds}
          onMediaIdsChange={setMediaIds}
          onRequestMontage={setRequestDraft}
          mainImageUrl={mainImageUrl}
          onMainImageUrlChange={setMainImageUrl}
          imagePresets={IMAGE_PRESETS}
          videos={videos}
          onVideosChange={setVideos}
          keywords={keywords}
          onKeywordsChange={setKeywords}
          onSuggestKeywords={showFieldTools && !saving && !statusSubmitting && !newerVersionAvailable
            ? () => setAssistant({ command: '/كلمات-مفتاحية' }) : undefined}
          tagInput={tagInput}
          onTagInputChange={setTagInput}
          onAddTag={handleAddTag}
          onRemoveTag={handleRemoveTag}
        />
        </div>
        <AiNewsCoPilotModal
          isOpen={assistantOpen}
          sidePanel
          fields={{ context: 'news', initial: assistant?.command, previous: previousField, apply: applyField, hasStrap: true }}
          sources={RbacService.canOpenScreen(currentUser, 'stories') && <NewsEditorEvidence user={currentUser}
            articleId={newsItem?.id} story={stories.find(story => story.id === storyId)}
            sourceName={sources.find(source => source.id === sourceId)?.name} dirty={isDirty} />}
          initialParagraph={assistant?.paragraph}
          headlineTarget={assistant?.headlineTarget}
          initialMode={assistant?.initialMode ?? (assistant?.paragraph ? 'PROOFREAD' : 'TV_REWRITE')}
          initialInstruction={assistant?.initialInstruction}
          initialFullDiacritics={assistant?.fullDiacritics}
          onClose={() => { setAssistant(null); setSelectedParagraph(undefined); }}
          currentTitle={title}
          currentShortTitle={shortTitle}
          currentSummary={summary}
          currentContent={content}
          broadcastSettings={apiService.getSettings()}
          getEditorRevision={() => {
            const actor = authClient.getSession()?.user;
            const entry = actor && dataStore.workspaceEntryScope(actor.id);
            if (!canEditContent || !canUseEditorialAi || newerVersionAvailable || !actor || actor.id !== currentUser.id || !entry ||
              savingRef.current || statusSubmittingRef.current || (newsItem?.id && lock.status !== 'held') ||
              actor.stationId !== currentUser.stationId || !RbacService.canUseModule(actor, 'editorialAi') ||
              !editorialDefaults(apiService.getSettings(), newsItem?.stationId ?? actor.stationId).editorAssistantEnabled) return null;
            const confirmed = newsItem?.id ? dataStore.confirmedRow('news', newsItem.id) : null;
            if (newsItem?.id && (!confirmed || confirmed.d?.deletedAt || confirmed.d?.updatedAt !== baseUpdatedAt)) return null;
            return JSON.stringify([actor.id, currentUser.stationId, entry, newsItem?.id ?? workspaceDraftId ?? 'new', confirmed?.v ?? 0]);
          }}
          readinessDraftId={canEditContent && canUseEditorialAi && !isDirty && !saving && !newerVersionAvailable &&
            newsItem?.status === 'DRAFT' ? newsItem.id : undefined}
          readinessSavedAt={baseUpdatedAt}
          onApplyChanges={handleApplyAiChanges}
        />
      </div>

      </div>
      {/* Status Transition Comment Modal: returning and rejecting say plainly what each does */}
      <NewsStatusTransitionModal
        isOpen={showCommentModal}
        onClose={resetDecision}
        statusSubmitting={statusSubmitting}
        dialogCopy={dialogCopy}
        isDirty={isDirty}
        canEditContent={canEditContent}
        pendingStatus={pendingStatus}
        scheduleAt={scheduleAt}
        onScheduleAtChange={setScheduleAt}
        statusComment={statusComment}
        onStatusCommentChange={setStatusComment}
        needsComment={needsComment}
        reviewPending={needsAiReview && !aiReviewVersion}
        scheduleInvalid={scheduleInvalid}
        onConfirmStatus={handleConfirmStatus}
      >
        {(pendingStatus === 'UNDER_REVIEW' || pendingStatus === 'APPROVED' && decisionItem?.status !== 'SCHEDULED') &&
          <NewsAttribution item={{ categoryId, categoryName, sourceId, sourceName }} />}
        {needsAiReview && decisionItem && <AiReviewCheck checked={!!aiReviewVersion} disabled={statusSubmitting}
          onChange={checked => setAiReviewVersion(checked ? dataStore.confirmedRow('news', decisionItem.id)?.v : undefined)} />}
        {pendingStatus === 'NEEDS_REVISION' && decisionItem &&
          <RevisionRecipient item={decisionItem} value={revisionUserId} onChange={setRevisionUserId} disabled={statusSubmitting} />}
      </NewsStatusTransitionModal>

      {newsItem?.id && (
        <NewsHistoryModal
          isOpen={isHistoryOpen}
          onClose={() => setIsHistoryOpen(false)}
          newsId={newsItem.id}
          canRestore={canEditContent}
          hasUnsavedChanges={isDirty || !!newerVersionAvailable || saving}
          draftTitleUndo={canEditContent && newsItem.status === 'DRAFT' && newsItem.authorId === currentUser.id &&
            apiService.getSettings().editorialPublishing?.draftTitleUndo?.enabled ? {
              userId: currentUser.id,
              onApplied: updated => {
                loadFromItem(updated);
                setIsHistoryOpen(false);
                setSaveState('saved');
              },
            } : undefined}
          current={{ title, summary, content, aiAssisted, aiReview: !isDirty ? newsItem.aiReview : undefined,
            status: newsItem.status, revisionFollowup: followup, updatedAt: newsItem.updatedAt, updatedByName: undefined }}
          onRestore={(data) => {
            // Loaded as unsaved changes on top of the current version.
            if (data.aiAssisted) setAiAssisted(true);
            setTitle(data.title || '');
            setShortTitle(data.shortTitle || '');
            setSummary(data.summary || '');
            setContent(data.content || '');
            setKeywords(data.keywords || []);
            if (data.categoryId) setCategoryId(data.categoryId);
            if (data.sourceId) setSourceId(data.sourceId);
            setLocationName(data.locationName || '');
            // Historical text snapshots may omit source identities. Keep linked cuts intact.
            if (!mediaTimeline.some(cue => cue.kind === 'cover')) setMainImageUrl(data.mainImageUrl || '');
            if (data.videoUrl && !mediaTimeline.some(cue => cue.kind === 'video')) setVideos(videosOf({ videoUrl: data.videoUrl }));
            setInternalNotes(data.internalNotes || '');
          }}
        />
      )}

      {/* Lower Thirds / CG Graphics Generator Modal */}
      <LowerThirdGeneratorModal
        key={newsItem?.id ?? workspaceDraftId ?? 'new'}
        isOpen={!!graphicsSource}
        tickerTitle={graphicsSource === 'ticker' ? shortTitle.trim() || title : undefined}
        onClose={() => setGraphicsSource(undefined)}
        onInsertTag={handleInsertCgTag}
        defaultTitle={title}
        storyContent={content}
        onSendToGraphics={
          newsItem?.id && can('requests.create')
            ? (tag) => setRequestDraft({ type: 'GRAPHICS', title: `شارات: ${title}`, lines: [tag], link: { kind: 'news', newsId: newsItem.id, title: newsItem.title } })
            : undefined
        }
      />

      {newsItem?.id && <NewsRundownAction news={newsItem} user={currentUser} dirty={isDirty || pendingWrite} />}
      {newsItem?.id && <NewsCorrectionsPanel newsId={newsItem.id} dirty={isDirty} canRegister={can('news.review') || can('news.edit_any')} />}
      <RequestFormPage
        isOpen={!!requestDraft}
        onClose={() => setRequestDraft(null)}
        draft={requestDraft || undefined}
        onCreated={(text) => {
          setRequestNotice(text);
          window.setTimeout(() => setRequestNotice(null), 5000);
        }}
      />
      {requestNotice && (
        <div role="status" className="fixed bottom-20 sm:bottom-6 start-6 z-50 px-4 py-3 rounded-xl bg-emerald-700 text-white text-xs font-bold shadow-lg">
          {requestNotice}
        </div>
      )}

      <WorkspaceAiInsertionReview
        key={workspaceAiInsertion?.key ?? 0}
        isOpen={!!workspaceAiInsertion}
        original={workspaceAiInsertion?.original ?? { summary, content }}
        text={workspaceAiInsertion?.text ?? ''}
        canApply={() => !!workspaceAiInsertion && workspaceAiInsertionIsCurrent(workspaceAiInsertion.original)}
        onClose={() => setWorkspaceAiInsertion(null)}
        onApply={applyWorkspaceAiInsertion}
      />
      <div aria-hidden="true" className="sm:hidden" style={{ height: actionBarHeight }} />
    </div>
  );
};
