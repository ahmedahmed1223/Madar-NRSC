import { approvedOgrafStudioUrl } from '../../shared/ografStudioUrl';
import { assignedWorkOnly } from '../../shared/assignedWork';
import { AiReviewBadge, AiReviewCheck } from '../editor/AiHumanReview';
import { ografVideoMime } from '../../shared/ografExport';
import { editorialDefaults } from '../../shared/editorialDefaults';
import { storyPresenter } from '../../shared/bulletinReadiness';
import { authClient } from '../../services/authClient';
import { AiNewsCoPilotModal } from '../editor/AiNewsCoPilotModal';
import { FieldUndo } from '../editor/AiFieldActions';
import type { FieldCommand } from '../../shared/aiFieldCommands';
import { StoryRundownPanel, type StoryRundownContext } from './StoryRundownPanel';
import { BulletinAirStrip, upcomingSaveIssue } from './BulletinAirStrip';
import { FormSaveBar } from '../common/FormSaveBar';
import { storyReadiness, type GraphicCheck } from '../../shared/editorialReadiness';
import { KnowledgeInsert } from '../preparation/KnowledgeInsert';
import type { KnowledgeLink } from '../../shared/editorialKnowledge';
import { matchesShortcutKey } from '../../shared/keyboard';
import { EditorialStage } from '../common/EditorialStage';
import { EditorialReadiness } from '../common/EditorialReadiness';
import { EditorialReturnNote } from '../common/EditorialReturnNote';
import { EditAvailableNotice, EditLeaseNotice } from '../common/EditLeaseNotice';
import { TaskCustomFieldInput } from '../tasks/TaskCustomFieldInput';
import type { StoryFieldValues } from '../../shared/bulletinStoryFields';
import { countLabel } from '../../shared/arabicPlural';
import { LongTextField } from '../common/TextSizeControls';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { validClipUrl, type BulletinRemoteGuest } from '../../shared/bulletins';
import { StoryClipLink } from './StoryClipLink';
import { ENTITY_ID_PATTERN, type EntityRow } from '../../shared/collections';
import { BulletinGuestFields } from './BulletinGuestFields';
import { StoryMediaReview } from './StoryMediaReview';
import { StoryHistory } from './StoryHistory';
import { MontageTextDelivery } from './MontageTextDelivery';
import { montageRequestForStory } from '../../shared/montageRequests';
import { StoryFlagSelect } from './StoryFlagSelect';
import { AssistantEntry } from '../aiWorkspace/AssistantEntry';
import { StoryTitleInsertion } from './StoryTitleInsertion';
import { bulletinClipSource, bulletinClipUploadId, mayReviewBulletinMedia } from '../../shared/bulletinMediaReview';
import { MAX_BULLETIN_DURATION_SECONDS, parseBulletinDuration } from '../../shared/bulletinImport';
import { readClipDuration } from './readClipDuration';
import { dataStore } from '../../services/dataStore';
import { ReviewThreads } from '../editor/ReviewThreads';
import { useFormDraft } from '../../hooks/useFormDraft';
import { confirmDialog, promptDialog } from '../../services/dialogs';
import { AlertTriangle, Captions, CheckCircle2, Film, Lock, Mic, Plus, RefreshCw, Send, Sparkles, SpellCheck, Undo2, WandSparkles, X } from 'lucide-react';
import { FieldTool } from '../editor/FieldTool';
import { StripDiacriticsButton } from '../editor/WritingAids';
import type { CopilotTemplateMode } from '../../shared/aiWorkspaceMemory';
import type { User } from '../../types';
import { apiService } from '../../services/api';
import { ProductionNameField } from '../common/ProductionNameField';
import { RbacService } from '../../services/rbacService';
import { anchorCopyFromNews } from '../../services/newsRundown';
import { useEditLock } from '../../hooks/useNewsEditLock';
import { FormPage } from '../common/FormPage';
import { StoryGraphicEditor } from './StoryGraphicEditor';
import { ApprovedOgrafFields, type StoryGrafDraft } from './ApprovedOgrafFields';
import { ografEditorialUsageSchema, type OgrafEditorialUsage } from '../../shared/ografEditorialFields';
import { parseOgrafTimeMs } from '../../shared/ografTime';
import { StoryOgrafEditor } from './StoryOgrafEditor';
import { ApprovedOgrafPicker } from './ApprovedOgrafPicker';
import { useOgrafInstances } from './ografInstanceDraft';
import { primaryOgrafLayer, type OgrafInstance } from '../../shared/ografInstances';
import { FilterTabs } from '../common/FilterTabs';
import { NewsMediaTimeline } from '../news/NewsMediaTimeline';
import type { TimelineSource } from '../news/NewsTimelinePreview';
import { newsMediaTimelineSchema, storyTimelineChanged, storyTimelineError, type NewsMediaCue } from '../../shared/newsMediaTimeline';
import { ografCueError, sameApprovedOgrafReference, type ApprovedOgrafReference, type StoryOgrafCue } from '../../shared/ografStory';
import { MediaPicker } from '../media/MediaPicker';
import { WorkFocusRecordLinks } from '../workFocus/WorkFocusRecordLinks';
import {
  Bulletin,
  BulletinStory,
  bulletinGraphicKindsOf,
  graphicDisplayLines,
  graphicFieldValueError,
  graphicForKind,
  prepareStoryGraphics,
  bulletinStoryChoice,
  bulletinStoryChoices,
  bulletinStoryOptionLabel,
  bulletinStoryPresentation,
  MONTAGE_GRAPHIC_TEXT_MAX,
  montageGraphicTextChanged,
  PRESENTER_NOTE_MAX,
  presenterNoteChanged,
  presenterNoteError,
  isOovGraphic,
  isApprover,
  mmss,
  nextApprovalStep,
  plainText,
  rankBetween,
  StoryGraphic,
  storyStatusName,
  storyStatusOptions,
  storyTiming,
  StoryType,
  approvalProgress,
} from '../../shared/bulletins';

type StoryTool = Extract<CopilotTemplateMode, 'PROOFREAD' | 'TV_REWRITE' | 'HEADLINES' | 'PROMPTER_POLISH'>;

interface Props {
  bulletin: Bulletin;
  rundown?: StoryRundownContext;
  /** Story to edit, or a new-story draft (no id yet). */
  story: Partial<BulletinStory> | null;
  currentUser: User;
  focusIssue?: string;
  insertBefore?: Pick<BulletinStory, 'id' | 'slug'>;
  onClose: () => void;
  onSaved?: (text: string) => void;
  onExportOgraf?: (input: { bulletinId: string; storyId: string; expectedVersion: number }) => Promise<void>;
}

const ISSUE_FIELDS: Record<string, string> = {
  SCRIPT: '#story-script',
  GRAPHICS: '[data-graphic-text]',
  DURATION: '#story-manual-seconds, #story-clip-seconds, #story-script',
  VIDEO: '#story-media',
  MEDIA_REVIEW: '#story-media',
  MEDIA_RIGHTS: '#story-media',
  APPROVAL: '#story-approval',
  EMBARGO: '#story-source',
  SOURCE_CHANGED: '#story-source',
  SOURCE_DELETED: '#story-source',
  PRESENTER: '#story-presenter input',
};

const STATUS_TONE: Record<string, string> = {
  DRAFT: 'bg-slate-100 text-slate-600',
  READY: 'bg-amber-100 text-amber-800',
  APPROVED: 'bg-emerald-100 text-emerald-800',
};

async function confirmStoryWrite(id: string): Promise<EntityRow> {
  const outcome = await dataStore.awaitWrite('bulletinStories', id);
  if (!outcome.ok) throw new Error(outcome.message || 'لم يؤكد الخادم حفظ القصة بعد؛ بقيت الحقول لإعادة المحاولة');
  const row = dataStore.confirmedRow('bulletinStories', id);
  if (!row?.d || row.d.deletedAt) throw new Error('تعذر تأكيد النسخة المحفوظة من القصة');
  return row;
}

function hasStoryApproval(story: BulletinStory | undefined, stepId: string, userId: string): boolean {
  return (story?.status === 'READY' || story?.status === 'APPROVED') &&
    !!story.approvals?.some(approval => approval.stepId === stepId && approval.byId === userId);
}

export const StoryEditor: React.FC<Props> = ({ bulletin, rundown, story, currentUser, focusIssue, insertBefore, onClose, onSaved, onExportOgraf }) => {
  const isOpen = !!story;
  const isNew = !story?.id;
  const [base, setBase] = useState<EntityRow | null>(null);
  const [aiAssisted, setAiAssisted] = useState(false);
  const [aiReviewVersion, setAiReviewVersion] = useState<number>();
  const [pendingId, setPendingId] = useState<string>();
  const savedStory: Partial<BulletinStory> | null = base && base.id === (story?.id || pendingId) ? base.d : story;
  const actor = { id: currentUser.id, canApprove: RbacService.hasPermission(currentUser, 'bulletins.approve'), canEdit: RbacService.hasPermission(currentUser, 'bulletins.edit'), role: currentUser.role };
  const approver = isApprover(bulletin, actor);
  /** May give the story's next sign-off now. */
  const approverNow = isApprover(bulletin, actor, { approvals: isNew ? [] : savedStory?.approvals });
  const progress = savedStory ? approvalProgress(bulletin, { status: savedStory.status || 'DRAFT', approvals: savedStory.approvals }) : null;
  const mayEdit = actor.canEdit || approver;
  const lock = useEditLock('bulletinStories', story?.id, isOpen && !isNew && mayEdit);
  const advisory = apiService.getSettings().editorialLockMode === 'warn' && !!lock.holder && !lock.holder.revokedAt && mayEdit;
  const lockedByOther = lock.status === 'locked' && !advisory;
  const canEdit = mayEdit && !lockedByOther;
  const upcomingAirStartedAt = rundown?.upcomingAirStartedAt;
  const upcomingIssue = upcomingSaveIssue(rundown?.follow, story?.id, upcomingAirStartedAt);
  const canDesignOgraf = RbacService.hasPermission(currentUser, 'bulletins.manage') ||
    RbacService.hasPermission(currentUser, 'system.settings');
  const ografDesigner = canDesignOgraf ? {
    url: approvedOgrafStudioUrl(import.meta.env.VITE_MADAR_OGRAF_STUDIO_URL,
      typeof window === 'undefined' ? '' : window.location.origin),
  } : undefined;

  const [slug, setSlug] = useState('');
  const [suggestedTitle, setSuggestedTitle] = useState<{ before: string; after: string }>();
  const [scriptUndo, setScriptUndo] = useState<{ before: string; after: string }>();
  const scriptTool = useRef<(mode: CopilotTemplateMode, fullDiacritics?: boolean) => boolean>(null);
  const [type, setType] = useState<StoryType>('READER');
  const [storyKindId, setStoryKindId] = useState<string>();
  const [editorialFlagId, setEditorialFlagId] = useState<string>();
  const [customFieldValues, setCustomFieldValues] = useState<StoryFieldValues>({});
  const [remoteGuest, setRemoteGuest] = useState<BulletinRemoteGuest>();
  const [anchorName, setAnchorName] = useState('');
  const [knowledgeRefs, setKnowledgeRefs] = useState<KnowledgeLink[]>([]);
  const [script, setScript] = useState('');
  const [montageGraphicText, setMontageGraphicText] = useState('');
  const [montageTextExpanded, setMontageTextExpanded] = useState(false);
  const [clipMediaId, setClipMediaId] = useState<string | undefined>();
  const [clipUrl, setClipUrl] = useState('');
  const [editorTab, setEditorTab] = useState<'story' | 'montage' | 'graphics'>('story');
  const [mediaTimeline, setMediaTimeline] = useState<NewsMediaCue[]>([]);
  const montage = editorTab === 'montage';
  const invalidClipUrl = !!clipUrl.trim() && !validClipUrl(clipUrl.trim());
  const [clipSeconds, setClipSeconds] = useState('');
  const clipProbe = useRef<AbortController | null>(null);
  const [clipTimingHint, setClipTimingHint] = useState('');
  const [detectingClip, setDetectingClip] = useState(false);
  useEffect(() => () => clipProbe.current?.abort(), []);
  const cancelClipDetection = () => {
    clipProbe.current?.abort();
    clipProbe.current = null;
    setDetectingClip(false);
    setClipTimingHint('');
  };
  const detectClipDuration = async (url?: string, libraryDuration?: number) => {
    cancelClipDetection();
    setError(null);
    const known = typeof libraryDuration === 'number' && Number.isFinite(libraryDuration) && libraryDuration > 0 && libraryDuration <= MAX_BULLETIN_DURATION_SECONDS;
    if (!known && !url) return;
    const probe = new AbortController();
    clipProbe.current = probe;
    setDetectingClip(true);
    try {
      const duration = known ? libraryDuration : await readClipDuration(url!, probe.signal);
      if (probe.signal.aborted) return;
      if (duration > MAX_BULLETIN_DURATION_SECONDS) throw new Error('مدة طويلة');
      const seconds = Math.max(1, Math.round(duration));
      setClipSeconds(String(seconds));
      setClipTimingHint('تم كشف مدة اللقطة: ' + mmss(seconds));
    } catch {
      if (!probe.signal.aborted) setClipTimingHint('تعذّر كشف المدة. استخدم رابط ملف فيديو مباشر مدعوم أو أدخل المدة يدويًا.');
    } finally {
      if (clipProbe.current === probe) { clipProbe.current = null; setDetectingClip(false); }
    }
  };
  const [manualSeconds, setManualSeconds] = useState('');
  const [graphics, setGraphics] = useState<StoryGraphic[]>([]);
  const [ografCue, setOgrafCue] = useState<StoryOgrafCue>();
  const [approvedOgraf, setApprovedOgraf] = useState<ApprovedOgrafReference | null>(null);
  const instances = useOgrafInstances();
  const [grafDraft, setGrafDraft] = useState<StoryGrafDraft | null>();
  const selectApprovedOgraf = (next: ApprovedOgrafReference | null) => {
    if (!sameApprovedOgrafReference(approvedOgraf, next)) setGrafDraft(null);
    setApprovedOgraf(next);
  };
  const studioPilot = import.meta.env.VITE_MADAR_GRAPHICS_STUDIO_DRAFTS !== 'false';
  const canReadStudio = RbacService.hasPermission(currentUser, 'media.view') && RbacService.canUseModule(currentUser, 'media') &&
    !!currentUser.departmentId && !!currentUser.stationId && currentUser.stationId === (bulletin.stationId ?? bulletin.ownerStationId) &&
    (!bulletin.ownerStationId || currentUser.stationId === bulletin.ownerStationId) &&
    !assignedWorkOnly(permission => RbacService.hasPermission(currentUser, permission));
  const mayChooseStudio = canEdit && bulletin.status === 'PLANNING' && canReadStudio;
  const hasGraphicsTab = studioPilot && canReadStudio && (mayChooseStudio || !!approvedOgraf || instances.items.length > 0);
  const graphicsView = editorTab === 'graphics' && hasGraphicsTab;
  const storyView = !montage && !graphicsView;
  const [presenterNote, setPresenterNote] = useState('');
  const [directorNotes, setDirectorNotes] = useState('');
  const [grafCheck, setGrafCheck] = useState<GraphicCheck>('unknown');
  const [returnNote, setReturnNote] = useState('');
  const [newsStamp, setNewsStamp] = useState<string | undefined>();
  const [assistantTool, setAssistantTool] = useState<StoryTool>();
  const [quickCommand, setQuickCommand] = useState<FieldCommand>();
  const [fieldUndo, setFieldUndo] = useState<{ after: string; restore: () => void }>();
  const [assistantFullDiacritics, setAssistantFullDiacritics] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [initialized, setInitialized] = useState('');
  const editorForm = useRef<HTMLFormElement>(null);
  const showStoryField = (selector: string) => {
    setEditorTab(selector === '#story-studio-graphics' && hasGraphicsTab ? 'graphics' : 'story');
    requestAnimationFrame(() => {
      const target = editorForm.current?.querySelector<HTMLElement>(selector);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'center' });
    });
  };
  const applySuggestedTitle = (text: string) => {
    const title = text.trim();
    if (!title) return;
    setAiAssisted(true);
    setSlug(title);
    setSuggestedTitle({ before: slug, after: title });
    requestAnimationFrame(() => {
      const input = editorForm.current?.querySelector<HTMLInputElement>('#story-slug');
      input?.focus({ preventScroll: true });
      input?.scrollIntoView({ block: 'center' });
    });
  };
  const storyId = story?.id;
  useEffect(() => {
    if (!focusIssue || !storyId || initialized !== storyId) return;
    const field = ISSUE_FIELDS[focusIssue];
    if (!field) return;
    const frame = requestAnimationFrame(() => {
      const target = editorForm.current?.querySelector<HTMLElement>(field);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusIssue, initialized, storyId]);
  const graphicsRequestId = useRef<string | undefined>(undefined);
  const [sourceSnapshot, setSourceSnapshot] = useState<string | undefined>();
  const [comparison, setComparison] = useState<{ script: string; stamp: string } | null>(null);
  const [sourceUndo, setSourceUndo] = useState<{ script: string; stamp?: string; snapshot?: string; applied: string } | null>(null);
  const [latest, setLatest] = useState<EntityRow | null>(null);
  const [legacyDraft, setLegacyDraft] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const loadSavedStory = (value: Partial<BulletinStory>, source: EntityRow | null) => {
    setAiAssisted(!!value.aiAssisted);
    setAiReviewVersion(undefined);
    cancelClipDetection();
    setSlug(value.slug || '');
    setSuggestedTitle(undefined);
    setScriptUndo(undefined);
    setType(value.type || 'READER');
    setStoryKindId(value.storyKindId);
    setEditorialFlagId(value.editorialFlagId);
    setCustomFieldValues(value.customFieldValues ?? {});
    setRemoteGuest(value.remoteGuest);
    setAnchorName(value.anchorName || '');
    setScript(value.script || '');
    setMontageGraphicText(value.montageGraphicText ?? '');
    setMontageTextExpanded(false);
    setKnowledgeRefs(value.knowledgeRefs ?? []);
    setClipMediaId(value.clipMediaId);
    setClipUrl(value.clipUrl || '');
    setMediaTimeline(value.mediaTimeline ?? []);
    setClipSeconds(value.clipSeconds ? String(value.clipSeconds) : '');
    setManualSeconds(value.manualSeconds ? String(value.manualSeconds) : '');
    setGraphics(value.graphics || []);
    setOgrafCue(value.ografCue);
    setApprovedOgraf(value.approvedOgraf ?? null);
    instances.reset(value.ografInstances);
    const usage = value.approvedOgrafUsage;
    setGrafDraft(!usage ? undefined : usage.mode === 'static'
      ? { mode: 'static', values: usage.values, start: '', end: '' }
      : { mode: 'timed', values: usage.values, uploadId: usage.uploadId, start: String(usage.inMs / 1000), end: String(usage.outMs / 1000) });
    setPresenterNote(value.presenterNote ?? '');
    setDirectorNotes(value.directorNotes || '');
    setReturnNote('');
    setNewsStamp(value.newsUpdatedAt);
    setSourceSnapshot(value.newsSourceSnapshot);
    setComparison(null); setSourceUndo(null); setPendingId(isNew ? source?.id : undefined); graphicsRequestId.current = undefined;
    setBase(source); setLatest(null); setLegacyDraft(false); setError(null);
  };

  useEffect(() => {
    setEditorTab('story');
    setAssistantTool(focusIssue === 'ASSISTANT' ? 'PROOFREAD' : undefined);
    setQuickCommand(undefined);
    setFieldUndo(undefined);
    setAssistantFullDiacritics(false);
    if (!story) { cancelClipDetection(); setInitialized(''); setHistoryOpen(false); return; }
    const source = story.id ? dataStore.confirmedRow('bulletinStories', story.id) : null;
    loadSavedStory(source?.d ?? story, source);
    setInitialized(story.id || `new:${bulletin.id}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [story?.id, isOpen]);

  const editorialSettings = apiService.getSettings();
  const graphicKinds = bulletinGraphicKindsOf(editorialSettings);
  const defaultGraphic = graphicKinds.find(k => !k.archived);
  const fieldType = storyKindId || type;
  const customFields = editorialSettings.bulletinStoryFields?.[fieldType] ?? [];
  const meta = bulletinStoryPresentation({ type, storyKindId }, editorialSettings);
  const montageStory: BulletinStory | undefined = base && base.id === (storyId || pendingId) && base.d?.bulletinId === bulletin.id
    ? base.d : undefined;
  const showMontageText = montageTextExpanded || !!montageGraphicText || !!savedStory?.montageGraphicText || isOovGraphic(meta) ||
    !!(montageStory && montageRequestForStory(apiService.getRequests(), bulletin.id, montageStory.id));
  const wordsPerMinute = rundown?.presenterPace(storyPresenter(bulletin, { anchorName }));
  const parsedClipSeconds = clipSeconds.trim() ? parseBulletinDuration(clipSeconds) : undefined;
  const invalidClipSeconds = Boolean(clipSeconds.trim()) && parsedClipSeconds === undefined;
  const timing = storyTiming({ type, script, clipSeconds: parsedClipSeconds ?? 0, manualSeconds: Number(manualSeconds) || 0 }, wordsPerMinute);
  const clip = clipMediaId ? apiService.getMedia().find((m) => m.id === clipMediaId) : undefined;
  const ografUploadId = clip?.mediaType === 'VIDEO' && RbacService.hasPermission(currentUser, 'media.view')
    ? bulletinClipUploadId(clip) : undefined;
  const ografMediaUrl = ografUploadId ? '/api/v1/media/files/' + encodeURIComponent(ografUploadId) : undefined;
  const outgoingOgraf = meta.clip && ografCue ? { ...ografCue, title: ografCue.title.trim(), subtitle: ografCue.subtitle.trim() } : undefined;
  const hasOgrafClip = !!(clipMediaId || validClipUrl(clipUrl.trim()));
  const clipFields = {
    clipMediaId: meta.clip ? clipMediaId : undefined,
    clipUrl: meta.clip && !clipMediaId ? clipUrl.trim() || undefined : undefined,
    clipSeconds: meta.clip ? parsedClipSeconds : undefined,
  };
  const montageNeedsSave = !isNew && (storyTimelineChanged(savedStory, { ...clipFields, mediaTimeline }) ||
    montageGraphicTextChanged(savedStory, { montageGraphicText }));
  const outgoingNote = presenterNote === savedStory?.presenterNote ? presenterNote : presenterNote.trim();
  const noteNeedsSave = !isNew && presenterNoteChanged(savedStory, { presenterNote: outgoingNote });
  const noteIssue = presenterNoteError(presenterNote);
  const timelineSources = (): TimelineSource[] => {
    const sources: TimelineSource[] = [];
    const canReadMedia = RbacService.hasPermission(currentUser, 'media.view');
    if (meta.clip && hasOgrafClip) {
      sources.push({
        sourceId: 'story-clip', kind: 'video', title: 'لقطة القصة',
        url: clipMediaId ? (canReadMedia && !clip?.deletedAt ? bulletinClipSource(clip) : undefined) : clipUrl.trim(),
        seconds: parsedClipSeconds,
      });
    }
    if (canReadMedia) for (const item of apiService.getMedia()) {
      if (item.deletedAt || item.privateMessageMedia || item.id === 'story-clip') continue;
      const kind = item.mediaType === 'VIDEO' ? 'video' : item.mediaType === 'IMAGE' ? 'image' : item.mediaType === 'AUDIO' ? 'audio' : null;
      if (kind) sources.push({ sourceId: item.id, kind, title: item.title || item.fileName, url: bulletinClipSource(item), seconds: item.durationSeconds });
    }
    return sources;
  };
  const news = savedStory?.newsId ? apiService.getNews().find((n) => n.id === savedStory.newsId) : undefined;
  const wireId = savedStory?.wireId;
  const wireAvailable = useMemo(() => !!wireId && apiService.getWires().some(wire => wire.id === wireId && !!wire.sourceName),
    [wireId, currentUser.id, currentUser.stationId, isOpen]);
  const newsChanged = !!news && !!newsStamp && news.updatedAt > newsStamp;
  const status = savedStory?.status || 'DRAFT';
  const statusOptions = storyStatusOptions(savedStory || {}, bulletin, actor, !canEdit);
  const canSend = status === 'DRAFT' && statusOptions.some(option => option.id === 'READY');
  const canReturn = status !== 'DRAFT' && statusOptions.some(option => option.id === 'DRAFT');

  const grafVideoSeconds = clip?.durationSeconds;
  const guestSource = remoteGuest && (type === 'LIVE' || type === 'PHONE')
    ? apiService.getGuests().find(person => person.id === remoteGuest.guestId) : undefined;
  const instanceDuration = meta.clip ? parsedClipSeconds : meta.manual ? Number(manualSeconds) || undefined : undefined;
  const grafTimedUpload = meta.clip && typeof grafVideoSeconds === 'number' && Number.isFinite(grafVideoSeconds) &&
    grafVideoSeconds > 0 ? ografUploadId : undefined;
  const grafLimit = typeof grafVideoSeconds === 'number' ? Math.min(grafVideoSeconds, parsedClipSeconds ?? grafVideoSeconds) * 1000 : 0;
  const grafStart = grafDraft?.mode === 'timed' ? parseOgrafTimeMs(grafDraft.start) : null;
  const grafEnd = grafDraft?.mode === 'timed' ? parseOgrafTimeMs(grafDraft.end) : null;
  const invalidGrafTime = grafDraft?.mode === 'timed' && (!grafTimedUpload || grafDraft.uploadId !== grafTimedUpload ||
    grafStart === null || grafEnd === null || grafStart >= grafEnd || grafEnd > grafLimit);
  const primaryTiming = approvedOgraf && !invalidGrafTime && grafStart !== null && grafEnd !== null
    ? { mode: 'timed' as const, inMs: grafStart, outMs: grafEnd } : undefined;
  // A preview-only cue uses the same implicit layer and trimmed values as the handoff.
  const primaryCue = useMemo<OgrafInstance | null | undefined>(() => {
    if (!approvedOgraf || grafDraft?.mode !== 'timed') return undefined;
    if (invalidGrafTime || grafStart === null || grafEnd === null) return null;
    return { id: 'primary', reference: approvedOgraf, layer: primaryOgrafLayer, hidden: false,
      startMs: grafStart, durationMs: grafEnd - grafStart,
      values: grafDraft.values.map(v => ({ ...v, text: v.text.trim() })).filter(v => v.text) };
  }, [approvedOgraf, grafDraft, invalidGrafTime, grafStart, grafEnd]);
  const invalidGraphic = !!ografCueError(outgoingOgraf, parsedClipSeconds, hasOgrafClip) ||
    graphics.some(graphic => graphic.lines.some((line, i) => graphicFieldValueError(graphic.fieldTypes?.[i], line)));
  const primaryCheck = invalidGraphic || (studioPilot && approvedOgraf && invalidGrafTime) ? 'incomplete'
    : studioPilot && approvedOgraf ? grafCheck : outgoingOgraf || prepareStoryGraphics(graphics).length ? 'complete' : undefined;
  const graphicCheck = studioPilot ? instances.readiness(primaryCheck) : primaryCheck;
  const payload = (id?: string, grafUsage?: OgrafEditorialUsage | null): Partial<BulletinStory> & { bulletinId: string } => ({
    id,
    ...(aiAssisted && { aiAssisted: true }),
    bulletinId: bulletin.id,
    ...(story?.rank !== undefined && !story.id ? { rank: story.rank } : {}),
    ...(savedStory?.newsId ? { newsId: savedStory.newsId, newsUpdatedAt: newsStamp, newsSourceSnapshot: sourceSnapshot } : {}),
    ...(savedStory?.wireId ? { wireId: savedStory.wireId } : {}),
    slug: slug.trim(),
    type,
    storyKindId,
    editorialFlagId,
    ...(Object.keys(customFieldValues).length ? { customFieldValues } : {}),
    remoteGuest: type === 'LIVE' || type === 'PHONE' ? remoteGuest : undefined,
    anchorName: anchorName.trim() || undefined,
    script,
    ...(outgoingNote || savedStory?.presenterNote ? { presenterNote: outgoingNote } : {}),
    ...(montageGraphicText || savedStory?.montageGraphicText ? { montageGraphicText } : {}),
    ...(knowledgeRefs.length || savedStory?.knowledgeRefs?.length ? { knowledgeRefs } : {}),
    ...clipFields,
    ...(mediaTimeline.length || savedStory?.mediaTimeline?.length ? { mediaTimeline } : {}),
    manualSeconds: meta.manual && manualSeconds ? Number(manualSeconds) : undefined,
    graphics: prepareStoryGraphics(graphics),
    ografCue: outgoingOgraf,
    ...(studioPilot && (instances.saved.length || savedStory?.ografInstances?.length) ? { ografInstances: instances.saved } : {}),
    ...(studioPilot ? { approvedOgraf, ...(grafUsage !== undefined ? { approvedOgrafUsage: grafUsage } : {}) } : {}),
    directorNotes: directorNotes.trim() || undefined,
  });

  const recovery = useFormDraft(`bulletin-story:${currentUser.id}:${story?.id || (insertBefore ? bulletin.id + ':before:' + insertBefore.id : bulletin.id)}`, isOpen && canEdit && initialized === (story?.id || `new:${bulletin.id}`),
    { aiAssisted, slug, type, storyKindId, editorialFlagId: editorialFlagId || '', customFieldValues, script, presenterNote, montageGraphicText, knowledgeRefs, anchorName, clipMediaId: clipMediaId || '', clipUrl, clipSeconds, mediaTimeline, manualSeconds, graphics, ografCue: ografCue ?? null, ...(studioPilot ? { approvedOgraf, grafDraft, ografInstances: instances.saved } : {}), directorNotes, newsStamp: newsStamp || '', sourceSnapshot: sourceSnapshot ?? '', remoteGuest, base, pendingId },
    value => {
      if (value.aiAssisted) setAiAssisted(true);
      setSlug(value.slug); setType(value.type); setStoryKindId(value.storyKindId); setScript(value.script); setKnowledgeRefs(value.knowledgeRefs ?? value.base?.d.knowledgeRefs ?? []); setAnchorName(value.anchorName);
      if (value.editorialFlagId !== undefined) setEditorialFlagId(value.editorialFlagId || undefined);
      if (value.customFieldValues) setCustomFieldValues(value.customFieldValues);
      if (typeof value.montageGraphicText === 'string') setMontageGraphicText(value.montageGraphicText);
      if (typeof value.presenterNote === 'string') setPresenterNote(value.presenterNote);
      cancelClipDetection();
      setClipMediaId(value.clipMediaId || undefined); setClipSeconds(value.clipSeconds); setManualSeconds(value.manualSeconds);
      setClipUrl(value.clipUrl || '');
      const draftCut = newsMediaTimelineSchema.safeParse(value.mediaTimeline ?? value.base?.d.mediaTimeline ?? []);
      if (draftCut.success) setMediaTimeline(draftCut.data);
      else setError('تعذّرت استعادة توقيتات المسودة. راجع الشريط المحفوظ قبل المتابعة.');
      if (value.ografCue !== undefined) setOgrafCue(value.ografCue ?? undefined);
      if (studioPilot) instances.restore(value.ografInstances);
      if (studioPilot && value.approvedOgraf !== undefined) {
        setApprovedOgraf(value.approvedOgraf);
        if (value.grafDraft !== undefined) setGrafDraft(value.grafDraft);
        else if (!sameApprovedOgrafReference(approvedOgraf, value.approvedOgraf)) setGrafDraft(null);
      }
      setGraphics(value.graphics); setDirectorNotes(value.directorNotes); setNewsStamp(value.newsStamp || undefined); setSourceSnapshot(value.sourceSnapshot || undefined);
      setRemoteGuest(value.remoteGuest);
      const recoveredBase = value.base;
      if (recoveredBase?.c === 'bulletinStories' && Number.isSafeInteger(recoveredBase.v) && recoveredBase.v > 0 &&
          (story?.id ? recoveredBase.id === story.id : recoveredBase.d?.bulletinId === bulletin.id && recoveredBase.d?.writerId === currentUser.id)) {
        if (isNew) setPendingId(recoveredBase.id);
        setBase(recoveredBase); setLegacyDraft(false);
      } else if (story?.id) {
        setLegacyDraft(true);
      } else {
        setPendingId(typeof value.pendingId === 'string' && ENTITY_ID_PATTERN.test(value.pendingId) ? value.pendingId : undefined);
        setBase(null);
      }
    }, ['base', 'pendingId', 'ografCue', 'approvedOgraf', 'grafDraft', 'ografInstances', 'aiAssisted', 'mediaTimeline', 'montageGraphicText', 'presenterNote']);
  const mayExportOgraf = actor.canEdit || actor.canApprove ||
    RbacService.hasPermission(currentUser, 'bulletins.manage') || RbacService.hasPermission(currentUser, 'onair.control');
  const mediaApproved = base?.d.mediaReview?.state === 'APPROVED' && base.d.mediaReview.mediaId === clipMediaId &&
    base.d.mediaReview.uploadId === ografUploadId;
  const exportOgraf = mayExportOgraf && mediaApproved && !recovery.dirty && !recovery.recovered && !saving &&
    base?.d.status === 'APPROVED' && outgoingOgraf && base.d.clipMediaId === clipMediaId && ografMediaUrl &&
    !!ografVideoMime(clip?.mimeType) && onExportOgraf && storyId
    ? async () => {
      if (dataStore.confirmedRow('bulletinStories', storyId)?.v !== base.v) {
        throw new Error('تغيّرت نسخة القصة. أعد فتح النسخة المعتمدة قبل تنزيل الحزمة.');
      }
      await onExportOgraf({ bulletinId: bulletin.id, storyId, expectedVersion: base.v });
    }
    : undefined;
  // A save can change the recovery snapshot while the server acknowledges each step.
  const clearSavedDraft = useRef(recovery.clearDraft);
  clearSavedDraft.current = recovery.clearDraft;
  const validateGraphics = () => {
    for (const [i, graphic] of graphics.entries()) {
      const controls = editorForm.current?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        `[data-graphic-index="${i}"] [data-graphic-text]`
      );
      for (const [j, label] of (graphic.fields || []).entries()) {
        const error = graphicFieldValueError(graphic.fieldTypes?.[j], graphic.lines[j] || '');
        const control = controls?.[j];
        if (!error && !control?.validity.badInput) continue;
        setError(`الشارة ${i + 1} · ${label} — ${error || 'أكمل إدخال القيمة أو امسحها.'}`);
        setEditorTab('story');
        requestAnimationFrame(() => control?.focus());
        return false;
      }
    }
    return true;
  };
  const needsSaveBeforeReview = !base || recovery.dirty || !!latest || !!recovery.recovered;
  const aiReviewPending = aiAssisted && (needsSaveBeforeReview || !aiReviewVersion || aiReviewVersion !== base?.v);
  useEffect(() => { if (needsSaveBeforeReview) setAiReviewVersion(undefined); }, [needsSaveBeforeReview]);
  const save = async (statusChange?: BulletinStory['status'], extra: Partial<BulletinStory> = {}) => {
    if (saving || upcomingIssue || !canEdit || !validateGraphics()) return;
    if (noteIssue) { setError(noteIssue); showStoryField('#story-presenter-note'); return; }
    if (statusChange === 'APPROVED' && aiReviewPending) return;
    if (statusChange === 'APPROVED' && noteNeedsSave) { setError('احفظ ملاحظة المذيع ثم راجع النسخة المحفوظة لاعتمادها.'); return; }
    if (statusChange === 'APPROVED' && montageNeedsSave) { setError('احفظ المونتاج ثم راجع النسخة المحفوظة لاعتمادها.'); return; }
    if (meta.clip && detectingClip) { setError('انتظر اكتمال كشف مدة اللقطة أو أدخلها يدويًا.'); return; }
    if (meta.clip && invalidClipSeconds) {
      setError('أدخل مدة اللقطة بالثواني أو بصيغة دقائق:ثوانٍ مثل 04:30.');
      showStoryField('#story-clip-seconds');
      return;
    }
    const timelineIssue = storyTimelineError(mediaTimeline, clipFields);
    if (timelineIssue) { setEditorTab('montage'); setError(timelineIssue); return; }
    const ografIssue = ografCueError(outgoingOgraf, parsedClipSeconds, hasOgrafClip);
    if (ografIssue) {
      setError(ografIssue);
      showStoryField('#story-ograf select');
      return;
    }
    const instanceIssue = studioPilot && instances.error(instanceDuration, primaryTiming);
    if (instanceIssue) { setError(instanceIssue); showStoryField('#story-studio-graphics'); return; }
    let grafUsage: OgrafEditorialUsage | null | undefined;
    if (studioPilot && grafDraft !== undefined) {
      if (!approvedOgraf || grafDraft === null) grafUsage = null;
      else {
        const values = grafDraft.values.map(item => ({ ...item, text: item.text.trim() })).filter(item => item.text);
        if (invalidGrafTime) {
          setError('راجع توقيت القالب: البداية قبل النهاية وضمن مدة الفيديو الحالي، مثل 00:01 إلى 00:04.');
          showStoryField('#story-studio-graphics');
          return;
        }
        const parsed = ografEditorialUsageSchema.safeParse(grafDraft.mode === 'static'
          ? { mode: 'static', values }
          : { mode: 'timed', values, uploadId: grafDraft.uploadId, inMs: grafStart, outMs: grafEnd });
        if (!parsed.success) { setError('راجع قيم حقول قالب الجرافيك.'); showStoryField('#story-studio-graphics'); return; }
        grafUsage = parsed.data;
      }
    }
    setSaving(true); setError(null);
    const approveNew = isNew && statusChange === 'APPROVED';
    let saveBase = base;
    let id = story?.id || pendingId;
    try {
      if (story?.id && !base) throw new Error('انتظر تأكيد القصة ثم افتحها مجدداً قبل الحفظ');
      if (legacyDraft && !await confirmDialog({ title: 'مراجعة مسودة مستعادة', message: 'لم تُحفظ النسخة المرجعية لهذه المسودة القديمة. راجع النص المحفوظ في سجل النسخ قبل تطبيق المسودة.', confirmLabel: 'تطبيق المسودة' })) return;
      let confirmed: EntityRow | null = null;
      if (isNew && id) {
        const outcome = await dataStore.awaitWrite('bulletinStories', id);
        if (outcome.pending) throw new Error(outcome.message || 'انتظر تأكيد الحفظ السابق لهذه القصة');
        confirmed = dataStore.confirmedRow('bulletinStories', id);
        if (confirmed && (confirmed.d?.bulletinId !== bulletin.id || confirmed.d?.writerId !== currentUser.id)) {
          throw new Error('تعذر استعادة المسودة لهذه النشرة');
        }
        if (confirmed && !saveBase) { saveBase = confirmed; setBase(confirmed); }
      }
      let placement: Partial<BulletinStory> = {};
      if (isNew && insertBefore && !saveBase) {
        if (apiService.getOnAir(bulletin.id)?.status === 'LIVE') throw new Error('انتظر انتهاء البث قبل إدراج قصة في هذا الموضع.');
        const stories = apiService.getBulletinStories(bulletin.id);
        const index = stories.findIndex(item => item.id === insertBefore.id);
        if (index < 0) throw new Error('لم تعد القصة المرجعية في النشرة. بقيت بيانات المسودة.');
        const next = stories[index].rank;
        const previous = stories[index - 1]?.rank;
        const rank = rankBetween(previous, next);
        if (!Number.isFinite(rank) || rank >= next || (previous !== undefined && rank <= previous)) {
          throw new Error('تعذّر تحديد موضع بين القصتين. رتّب القصص ثم أعد المحاولة.');
        }
        placement = { rank };
      }
      if (approveNew && !saveBase) {
        // Creation only saves the draft. A separate update records the authorized sign-off.
        const draft = apiService.saveBulletinStory({ ...payload(id, grafUsage), ...placement, status: 'DRAFT' });
        placement = {};
        id = draft.id;
        setPendingId(id);
        saveBase = await confirmStoryWrite(draft.id);
        setBase(saveBase);
      }

      const fields = payload(id, grafUsage);
      const step = statusChange === 'APPROVED' ? nextApprovalStep(bulletin, approveNew ? null : saveBase?.d) : null;
      if (statusChange === 'APPROVED' && !step) throw new Error('لا توجد خطوة اعتماد متاحة لهذه القصة');
      let accepted: BulletinStory;
      if (approveNew && step && confirmed && hasStoryApproval(confirmed.d, step.id, currentUser.id)) {
        // The previous request may have completed after the user saw a timeout. Avoid signing the next step.
        const guest: BulletinRemoteGuest | undefined = confirmed.d.remoteGuest;
        const sameGuest = guest?.guestId === fields.remoteGuest?.guestId && guest?.confirmed === fields.remoteGuest?.confirmed;
        const changedFields = Object.entries(fields).some(([key, value]) => key !== 'remoteGuest' && JSON.stringify(confirmed.d[key]) !== JSON.stringify(value));
        if (!sameGuest || changedFields) {
          throw new Error('سُجل اعتماد النسخة السابقة؛ حمّل النسخة المحفوظة قبل متابعة تعديل القصة');
        }
        accepted = confirmed.d;
      } else {
        const saved = apiService.saveBulletinStory(aiAssisted && statusChange === 'APPROVED'
          ? { id, bulletinId: bulletin.id, status: 'APPROVED', aiReviewVersion }
          : { ...fields, ...placement, ...(statusChange ? { status: statusChange } : {}), ...extra },
          saveBase ?? undefined, upcomingAirStartedAt);
        id = saved.id;
        if (isNew) setPendingId(id);
        accepted = (await confirmStoryWrite(saved.id)).d;
      }
      if (step && !hasStoryApproval(accepted, step.id, currentUser.id)) throw new Error('لم يؤكد الخادم تسجيل اعتمادك لهذه الخطوة');
      const text =
        statusChange === 'APPROVED'
          ? accepted.status === 'APPROVED' ? 'اعتُمدت القصة للهواء' : 'سُجل اعتمادك؛ القصة بانتظار الخطوة التالية'
          : statusChange === 'READY'
          ? 'أُرسلت القصة لمحرر النشرة للاعتماد'
          : statusChange === 'DRAFT' && status !== 'DRAFT'
          ? 'أُعيدت القصة للتعديل'
          : status === 'APPROVED' && accepted.status !== 'APPROVED'
          ? 'حُفظت التعديلات وأُعيدت القصة للاعتماد'
          : 'حُفظت القصة';
      onSaved?.(text);
      clearSavedDraft.current();
      onClose();
    } catch (err: any) {
      const message = err?.message || 'تعذر حفظ القصة';
      const current = id ? dataStore.confirmedRow('bulletinStories', id) : null;
      const draftWasSaved = approveNew && saveBase?.d.status === 'DRAFT' && (!current || current.d.status === 'DRAFT');
      setError(draftWasSaved ? `حُفظت القصة كمسودة. ${message}` : message);
      if (current && saveBase && current.v !== saveBase.v) {
        setLatest(current);
        setEditorTab('story');
      }
    } finally { setSaving(false); }
  };

  const refreshFromNews = () => {
    if (!news) return;
    setComparison({ script: anchorCopyFromNews(news), stamp: news.updatedAt });
  };

  const changeStatus = async (next: BulletinStory['status']) => {
    if (saving || next === status || !statusOptions.some(item => item.id === next)) return;
    if (next === 'DRAFT' && (approver || savedStory?.writerId !== currentUser.id)) {
      const note = await promptDialog({ title: 'إعادة القصة للتعديل', message: 'ستعود «' + slug + '» إلى المسودة مع تغييراتك الحالية.',
        label: 'سبب الإعادة للكاتب', required: true, multiline: true, defaultValue: returnNote, confirmLabel: 'تأكيد الإعادة' });
      if (!note?.trim()) return;
      setReturnNote(note);
      await save('DRAFT', { returnNote: note.trim() });
      return;
    }
    const label = next === 'APPROVED' && progress && progress.total - progress.done > 1
      ? 'تسجيل اعتمادي لخطوة ' + progress.nextName : 'تغيير الحالة إلى «' + storyStatusName(next) + '»';
    if (await confirmDialog({ title: label, message: 'ستُحفظ تعديلاتك الحالية على القصة مع تغيير الحالة.', confirmLabel: 'حفظ وتأكيد' })) {
      await save(next);
    }
  };

  const replaceGraphic = (i: number, next: StoryGraphic) => setGraphics(graphics.map((g, j) => j === i ? next : g));
  const moveGraphic = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || from >= graphics.length || to >= graphics.length) return;
    const next = [...graphics];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setGraphics(next);
  };
  const duplicateGraphic = (index: number) => {
    const source = graphics[index];
    if (!source) return;
    if (graphics.length >= 20) { setError('يمكن إضافة ٢٠ شارة لكل قصة. احذف شارة قبل إضافة أخرى.'); return; }
    const clone: StoryGraphic = {
      ...source,
      lines: [...source.lines],
      ...(source.fields ? { fields: [...source.fields] } : {}),
      ...(source.fieldTypes ? { fieldTypes: [...source.fieldTypes] } : {}),
    };
    const next = [...graphics];
    next.splice(index + 1, 0, clone);
    setGraphics(next);
  };
  const addGraphic = (graphic: StoryGraphic, focusField?: number) => {
    if (graphics.length >= 20) { setError('يمكن إضافة ٢٠ شارة لكل قصة. احذف شارة قبل إضافة أخرى.'); return; }
    setGraphics([...graphics, graphic]);
    requestAnimationFrame(() => editorForm.current?.querySelectorAll<HTMLElement>(
      `[data-graphic-index="${graphics.length}"] ${focusField == null ? 'select' : '[data-graphic-text]'}`
    )[focusField ?? 0]?.focus());
  };

  const sendGraphics = async () => {
    if (!story?.id || saving || !validateGraphics()) return;
    const lines = prepareStoryGraphics(graphics).flatMap(graphicDisplayLines);
    if (!lines.length) return;
    setSaving(true); setError(null);
    try {
      const request = apiService.createRequest({
        id: graphicsRequestId.current,
        type: 'GRAPHICS',
        title: `شارات: ${slug} — ${bulletin.title}`,
        lines,
        dueAt: new Date(`${bulletin.date}T${bulletin.startTime}:00`).toISOString(),
        link: { kind: 'episode', episodeId: bulletin.id, segmentId: story.id, title: `${bulletin.title} — ${slug}` },
      });
      graphicsRequestId.current = request.id;
      const result = await dataStore.awaitWrite('requests', request.id);
      if (!result.ok) throw new Error(result.message || 'لم يؤكد الخادم إرسال الشارات');
      graphicsRequestId.current = undefined;
      onSaved?.('أُرسلت الشارات لقسم الجرافيك');
    } catch (err: any) {
      setError(err?.message || 'تعذر إرسال الطلب');
    } finally { setSaving(false); }
  };

  const words = (script.replace(/\[[^\]]*\]/g, ' ').match(/\S+/g) || []).length;

  const canAssist = isOpen && meta.read && canEdit && RbacService.canUseModule(currentUser, 'editorialAi') &&
    editorialDefaults(editorialSettings, currentUser.stationId).editorAssistantEnabled;
  const showAssistant = !!assistantTool && canAssist;
  const openTool = (mode: StoryTool, fullDiacritics = false) => {
    if (!showAssistant) {
      setQuickCommand(undefined);
      setAssistantFullDiacritics(fullDiacritics);
      setAssistantTool(mode);
    } else if (!scriptTool.current?.(mode, fullDiacritics)) {
      setError('انتظر انتهاء الطلب الحالي قبل تغيير الأداة.');
    } else {
      setAssistantFullDiacritics(fullDiacritics);
    }
  };
  const titleField = (kind: typeof graphicKinds[number]) =>
    kind.fieldTypes?.findIndex(type => type === 'text' || type === 'long') ?? 0;
  const strapKind = graphicKinds.find(k => !k.archived && k.base === 'TITLE' && titleField(k) >= 0);
  const openQuick = (command: FieldCommand) => {
    setQuickCommand(command);
    setAssistantTool('TV_REWRITE');
  };
  const [focusStory, setFocusStory] = useState(false);
  useEffect(() => { if (!isOpen) setFocusStory(false); }, [isOpen]);
  const showRundown = !!rundown && !!storyId && !focusStory && storyView;
  const assistantRevision = () => {
    const user = authClient.getSession()?.user;
    const scope = user && dataStore.workspaceEntryScope(user.id);
    if (!canAssist || saving || latest || !user || user.id !== currentUser.id || !scope ||
        !RbacService.canUseModule(user, 'editorialAi') ||
        !editorialDefaults(apiService.getSettings(), user.stationId).editorAssistantEnabled) return null;
    if (storyId && (base?.id !== storyId || lock.status !== 'held' || apiService.getForeignLock(storyId, 'bulletinStories') ||
        dataStore.confirmedRow('bulletinStories', storyId)?.v !== base.v)) return null;
    return JSON.stringify([scope, user.id, bulletin.id, storyId, base?.v, type, storyKindId]);
  };
  const applySuggestedGraphic = (text: string) => {
    if (!strapKind || !assistantRevision()) return;
    if (graphics.some(g => g.lines.join('\n').trim() === text)) { setError('هذه الشارة موجودة في القصة.'); return; }
    if (graphics.length >= 20) { setError('يمكن إضافة ٢٠ شارة لكل قصة. احذف شارة قبل إضافة أخرى.'); return; }
    const index = titleField(strapKind);
    const graphic = graphicForKind(strapKind);
    graphic.lines[index] = text;
    setAiAssisted(true);
    addGraphic(graphic, index);
    return [...graphics, graphic];
  };
  const applySuggestedStory = (patch: { title?: string; content?: string }) => {
    if (!assistantRevision()) { setError('تغيّرت نسخة القصة أو صلاحية التحرير. راجع القصة قبل المحاولة من جديد.'); return; }
    if (patch.title?.trim()) applySuggestedTitle(patch.title);
    if (patch.content?.trim()) {
      setScriptUndo({ before: script, after: patch.content });
      setScript(patch.content);
    }
    if (patch.title?.trim() || patch.content?.trim()) setAiAssisted(true);
  };
  const applyField = (command: FieldCommand, text: string) => {
    if (!assistantRevision()) return;
    const title = command === '/عناوين';
    const strap = command === '/كايران';
    const nextGraphics = strap ? applySuggestedGraphic(text) : graphics;
    if (!nextGraphics) return;
    if (!strap) applySuggestedStory(title ? { title: text } : { content: text });
    setFieldUndo({
      after: JSON.stringify([storyId, title ? text : slug, title || strap ? script : text, nextGraphics]),
      restore: () => {
        setSlug(slug); setScript(script); setGraphics(graphics);
        setScriptUndo(undefined); setSuggestedTitle(undefined); setFieldUndo(undefined);
        setAiAssisted(aiAssisted);
      },
    });
  };
  const switchStory = async (next: BulletinStory) => {
    if (!rundown || saving || next.id === storyId) return;
    await recovery.close(() => {
      const target = apiService.getBulletinStories(bulletin.id).find(row => row.id === next.id && !row.killed && !row.floated);
      if (!target) { setError('تغيّر ترتيب النشرة ولم تعد القصة متاحة.'); return; }
      setAssistantTool(undefined);
      setAssistantFullDiacritics(false);
      rundown.onSelect(target);
      requestAnimationFrame(() => {
        const form = editorForm.current;
        if (!form) return;
        const field = form.querySelector<HTMLElement>('#story-script') ?? form.querySelector<HTMLElement>('#story-slug');
        field?.focus({ preventScroll: true });
        field?.scrollIntoView({ block: 'center' });
      });
    });
  };

  return (
    <FormPage isOpen={isOpen} onClose={() => { if (saving) return false; onClose(); }} draft={recovery} title={isNew ? (insertBefore ? 'إدراج قصة في النشرة' : 'قصة جديدة في النشرة') : `قصة: ${slug.trim() || story?.slug || ''}`}
      subtitle={isNew && insertBefore ? bulletin.title + ' · قبل «' + insertBefore.slug + '»' : bulletin.title} maxWidth={!storyView || showRundown || showAssistant ? "6xl" : "4xl"}>
      <div className="@container" data-editorial-focus={focusStory}>
      {!saving && <BulletinAirStrip follow={rundown?.follow} />}
      {upcomingAirStartedAt && !upcomingIssue && !saving && <p className="my-2 text-sm text-blue-900">
        تعديل قبل البث · قد يحتاج النص المعدّل إلى اعتماد جديد قبل ظهوره للمذيع.
      </p>}
      <div className={'grid min-w-0 items-start gap-4 [--news-assistant-top:var(--workspace-toolbar-height,1rem)] ' +
        (showAssistant && storyView ? (showRundown
          ? 'lg:@[38rem]:grid-cols-[minmax(0,1fr)_minmax(18rem,32%)] lg:@[65rem]:grid-cols-[27%_minmax(0,1fr)_30%]'
          : 'lg:@[38rem]:grid-cols-[minmax(0,1fr)_minmax(18rem,34%)]')
          : showRundown ? '@[46rem]:grid-cols-[35%_minmax(0,1fr)]' : '')}>
      {showRundown && <StoryRundownPanel currentId={storyId} rundown={rundown} settings={editorialSettings}
        draftSeconds={timing.total} disabled={saving} assistantOpen={showAssistant} onSelect={next => void switchStory(next)} />}
      <div className="min-w-0">
      {savedStory?.id && <div hidden={!storyView} className="mb-4 max-w-lg"><WorkFocusRecordLinks key={savedStory.id} kind="bulletinStories" recordId={savedStory.id} /></div>}
      {story && (
        <form
          onInvalidCapture={event => {
            if (storyView || !(event.target instanceof HTMLElement) || !event.target.closest('#story-fields [hidden], #story-fields[hidden]')) return;
            event.preventDefault();
            const first = editorForm.current?.querySelector<HTMLElement>('#story-fields :is(input,select,textarea):invalid');
            if (first === event.target) {
              setEditorTab('story');
              requestAnimationFrame(() => { first.focus(); editorForm.current?.reportValidity(); });
            }
          }}
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
          onKeyDown={(e) => {
            // Ctrl+S saves; Ctrl+Enter saves and sends a draft for approval.
            if (e.defaultPrevented || e.repeat || e.nativeEvent.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey || document.querySelector('[role=dialog][aria-modal=true], [role=alertdialog]')) return;
            if (e.shiftKey && matchesShortcutKey(e, 'f')) {
              e.preventDefault();
              setFocusStory(value => !value);
              return;
            }
            if (lockedByOther) return;
            if (e.key === 's' || e.key === 'S' || e.code === 'KeyS') {
              e.preventDefault();
              save();
            } else if (e.key === 'Enter') {
              e.preventDefault();
              save(canSend && script.trim() ? 'READY' : undefined);
            }
          }}
          aria-keyshortcuts="Control+S Meta+S Control+Enter Meta+Enter"
          className="min-w-0 scroll-mt-20 space-y-4"
          key={storyId}
          ref={editorForm}
          data-testid="story-editor"
        >
          <fieldset disabled={saving} className="min-w-0 space-y-4 [&_button]:min-h-11">
            <FilterTabs<'story' | 'montage' | 'graphics'> label="أدوات القصة" visibleOnMobile
              tabs={[{ id: 'story', label: 'تحرير القصة' }, { id: 'montage', label: 'المونتاج', count: mediaTimeline.length || undefined },
                ...(hasGraphicsTab ? [{ id: 'graphics' as const, label: 'الجرافيك', count: instances.items.length || undefined }] : [])]}
              active={storyView ? 'story' : editorTab} onChange={setEditorTab} />
            {storyView && fieldUndo && canEdit && !latest && fieldUndo.after === JSON.stringify([storyId, slug, script, graphics]) &&
              <FieldUndo undo={fieldUndo.restore} />}
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            {storyView && <button type="button" aria-pressed={focusStory} aria-keyshortcuts="Control+Shift+F Meta+Shift+F"
              title="وضع التركيز (Ctrl+Shift+F)" onClick={() => setFocusStory(value => !value)}
              className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 aria-pressed:border-blue-300 aria-pressed:bg-blue-50 aria-pressed:text-blue-800">
              وضع التركيز
            </button>}
            <EditorialStage kind="story" status={status} returned={!!savedStory?.returnNote} killed={savedStory?.killed}
              holder={lock.status === 'held' ? currentUser.fullName : (lock.holder?.revokedAt ? undefined : lock.holder?.userName) || lock.readerSees?.userName} />
          </div>
          {storyView && canAssist && <AssistantEntry />}
          {lock.holder?.revokedAt && <EditLeaseNotice lease={lock} />}
          {story.id && <EditAvailableNotice key={story.id} lease={lock} entityId={story.id} collection="bulletinStories"
            dirty={recovery.dirty || saving} onReload={row => loadSavedStory(row.d, row)} />}
          {(lockedByOther || advisory) && lock.holder && !lock.holder?.revokedAt && (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-xs font-bold text-amber-900 bg-amber-50 border border-amber-300 rounded-xl p-3">
              <Lock className="w-4 h-4" /> القصة قيد التحرير الآن لدى {lock.holder.userName}.
              {advisory ? 'يمكنك التحرير أيضًا. إذا تغيّرت النسخة فستحتاج إلى مراجعتها قبل الحفظ.' : 'يمكنك القراءة فقط.'}
              {actor.canApprove && <button type="button" className="ms-auto min-h-11 rounded-lg bg-amber-800 px-3 text-white" onClick={async () => {
                if (await confirmDialog(`سيُسحب القفل من ${lock.holder?.userName}. هل تريد تولّي تحرير القصة؟`)) void lock.takeOver();
              }}>تولّي التحرير</button>}
            </div>
          )}
          {lock.readerSees && <p role="status" className="text-sm text-amber-800">القصة قيد التحرير الآن لدى {lock.readerSees.userName}</p>}
          {montage && <NewsMediaTimeline cues={mediaTimeline} onChange={setMediaTimeline} sources={timelineSources()}
            graphics={studioPilot && canReadStudio ? instances.items : []}
            onGraphicsChange={studioPilot && mayChooseStudio && !saving ? instances.props.onChange : undefined}
            readOnly={!canEdit || saving}
            onEditGraphics={studioPilot && mayChooseStudio ? () => showStoryField('#story-studio-graphics') : undefined}
            onEditSources={() => showStoryField(meta.clip ? '#story-media' : '#bulletin-story-type')} />}
          <div id="story-fields" hidden={montage} className="min-w-0 space-y-4">
          <div hidden={graphicsView} className="min-w-0 space-y-4">
          {!focusStory && <EditorialReadiness result={storyReadiness({
            slug, script, timing, reads: !!meta.read, clip: !!meta.clip, news, graphic: graphicCheck,
            linkedSource: wireId ? wireAvailable : savedStory?.newsId ? false : undefined,
            videoReady: (clipMediaId ? clip?.mediaType === 'VIDEO' : validClipUrl(clipUrl.trim())) && !!parsedClipSeconds,
          }, editorialDefaults(editorialSettings, currentUser.stationId))} />}
          {savedStory?.returnNote && status === 'DRAFT' && <EditorialReturnNote note={savedStory.returnNote}
            reviewer={savedStory.returnedByName} at={savedStory.returnedAt} />}
            <div className="flex flex-wrap items-center gap-2 text-2xs">
              <label className="inline-flex min-w-0 items-center gap-2 text-xs font-semibold">حالة القصة
                <select value={status} disabled={statusOptions.length < 2}
                  onChange={event => void changeStatus(event.target.value as BulletinStory['status'])}
                  className={`min-h-11 min-w-0 rounded-lg px-2 font-bold ${STATUS_TONE[status]}`}>
                  {statusOptions.map(option => <option key={option.id} value={option.id}
                    disabled={option.id === 'APPROVED' && option.id !== status && noteNeedsSave}>{option.name}</option>)}
                </select>
              </label>
              <StoryFlagSelect value={editorialFlagId} onChange={setEditorialFlagId} disabled={!canEdit || !!savedStory?.killed} label="الحالة التحريرية" />
              {RbacService.hasPermission(currentUser, 'system.settings') && RbacService.canOpenScreen(currentUser, 'settings') &&
                <a href="/settings/bulletins" target="_blank" rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center text-xs font-semibold text-blue-700 underline underline-offset-4">
                  إدارة الحالات التحريرية<span className="sr-only"> في تبويب جديد</span>
                </a>}
              {savedStory?.writerName && <span className="text-slate-500">كتبها: {savedStory.writerName}</span>}
              {savedStory?.approvedByName && <span className="text-emerald-700">اعتمدها: {savedStory.approvedByName}</span>}
              {status === 'APPROVED' && !approver && canEdit && <span className="text-amber-700 font-bold">أي تعديل على النص سيعيدها للاعتماد</span>}
              {!isNew && <button type="button" onClick={() => setHistoryOpen(true)} className="rounded-lg border border-slate-300 px-2 text-sm font-semibold">سجل النسخ</button>}
            </div>

          {latest?.d && <section aria-label="أحدث نسخة محفوظة" className="space-y-2 rounded-lg border border-amber-300 p-3 text-sm">
            <p className="font-semibold">النسخة المحفوظة الآن ({latest.v}) · {latest.d.slug}</p>
            <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{plainText(latest.d.script || '') || 'لا نص في هذه النسخة.'}</p>
            {(latest.d.presenterNote || presenterNote) && <div>
              <strong>ملاحظة للمذيع</strong>
              <p dir="auto" className="break-words">{latest.d.presenterNote || 'لا توجد ملاحظة للمذيع في هذه النسخة.'}</p>
            </div>}
            {(latest.d.montageGraphicText || montageGraphicText) && <div>
              <strong>نص الجرافيك للمونتاج</strong>
              <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{latest.d.montageGraphicText || 'لا يوجد نص للمونتاج في هذه النسخة.'}</p>
            </div>}
            <button type="button" onClick={async () => {
              if (recovery.dirty && !await confirmDialog({ title: 'تحميل النسخة المحفوظة', message: 'سيُستبدل النص الموجود في الحقول. انسخ تعديلك أولاً إن أردت الاحتفاظ به.', confirmLabel: 'تحميل النسخة' })) return;
              recovery.clearDraft();
              loadSavedStory(latest.d, latest);
            }} className="rounded-lg border border-slate-300 px-3 font-semibold">تحميل النسخة المحفوظة</button>
          </section>}

          {newsChanged && (
            <div id="story-source" tabIndex={-1} role="status" className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-blue-900 bg-blue-50 border border-blue-200 rounded-xl p-3">
              <span className="flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" /> تحدّث الخبر في غرفة الأخبار بعد إضافته للنشرة.
              </span>
              {canEdit && (
                <button type="button" onClick={refreshFromNews} className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 text-white">
                  <RefreshCw className="w-3.5 h-3.5" /> تحديث النص من الخبر
                </button>
              )}
            </div>
          )}
          {!newsChanged && focusIssue && ISSUE_FIELDS[focusIssue] === '#story-source' && (
            <p id="story-source" tabIndex={-1} className="rounded-xl border border-slate-200 p-3 text-xs text-slate-700">
              {focusIssue === 'EMBARGO' ? 'الخبر الأصلي تحت حظر النشر. راجع حالة المصدر قبل البث.' :
                focusIssue === 'SOURCE_DELETED' ? 'الخبر الأصلي محذوف. راجع ارتباط هذه القصة بالمصدر.' : 'راجع حالة الخبر الأصلي.'}
            </p>
          )}
          {comparison && <section aria-label="مقارنة نص الخبر" className="border-y border-slate-200 py-3 space-y-3">
            <div className="grid sm:grid-cols-2 gap-3">
              <div><h3 className="font-bold">نص النشرة الحالي</h3><p className="whitespace-pre-wrap break-words">{script}</p></div>
              <div><h3 className="font-bold">آخر نص من غرفة الأخبار</h3><p className="whitespace-pre-wrap break-words">{comparison.script}</p></div>
            </div>
            {sourceSnapshot === undefined ? <p>النسخة المستوردة الأصلية غير متاحة لهذه القصة القديمة.</p> : <details><summary>النص المستورد سابقاً</summary><p className="whitespace-pre-wrap break-words">{sourceSnapshot}</p></details>}
            <div className="flex flex-wrap gap-2">
              <button type="button" className="min-h-11 px-3 border rounded-lg" onClick={() => setComparison(null)}>إلغاء المقارنة</button>
              <button type="button" className="min-h-11 px-3 bg-blue-600 text-white rounded-lg" onClick={async () => {
                const latest = apiService.getNews().find(n => n.id === story.newsId);
                if (!latest) { setError('الخبر الأصلي غير متاح'); return; }
                if (latest.updatedAt !== comparison.stamp) { setComparison({ script: anchorCopyFromNews(latest), stamp: latest.updatedAt }); setError('تغير الخبر مرة أخرى؛ راجع المقارنة الجديدة'); return; }
                if (!await confirmDialog({ title: 'استبدال نص النشرة', message: 'سيُستبدل نص النشرة بالنص المعروض. يبقى التغيير غير محفوظ حتى تأكيد الحفظ.', confirmLabel: 'استبدال النص' })) return;
                if (apiService.getNews().find(n => n.id === story.newsId)?.updatedAt !== comparison.stamp) { setError('تغير الخبر أثناء التأكيد؛ افتح المقارنة مجدداً'); setComparison(null); return; }
                setSourceUndo({ script, stamp: newsStamp, snapshot: sourceSnapshot, applied: comparison.script });
                if (latest.aiAssisted) setAiAssisted(true);
                setScript(comparison.script); setSourceSnapshot(comparison.script); setNewsStamp(comparison.stamp); setComparison(null);
              }}>استبدال النص من الخبر</button>
            </div>
          </section>}
          {sourceUndo && <button type="button" className="min-h-11 text-blue-700 flex items-center gap-2" onClick={async () => {
            if (script !== sourceUndo.applied && !await confirmDialog({ title: 'استعادة النص السابق', message: 'الاستعادة ستستبدل تعديلات النص اللاحقة. متابعة؟', confirmLabel: 'استعادة النص' })) return;
            setScript(sourceUndo.script); setNewsStamp(sourceUndo.stamp); setSourceSnapshot(sourceUndo.snapshot); setSourceUndo(null);
          }}><Undo2 className="w-4 h-4" />تراجع عن تحديث النص</button>}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2 min-w-0">
              <label htmlFor="story-slug" className="block text-xs font-bold text-slate-700">عنوان القصة (Slug) *</label>
              <div className="mt-1 flex min-w-0 items-center gap-1">
                <input id="story-slug" data-autofocus required readOnly={!canEdit} value={slug} onChange={(e) => { setSlug(e.target.value); setSuggestedTitle(undefined); }} className="min-w-0 flex-1 px-3 py-2.5 border border-slate-300 rounded-xl text-sm font-bold" />
                {canAssist && <FieldTool label="اقتراح عنوان" icon={WandSparkles} onClick={() => openTool('HEADLINES')} />}
              </div>
              {suggestedTitle && suggestedTitle.after === slug && <p role="status" className="mt-1 text-xs text-blue-800">تغيّر عنوان المسودة. احفظ القصة لتحديث الرانداون.
                {canEdit && <button type="button" className="px-2 font-bold underline" onClick={() => {
                  setSlug(suggestedTitle.before); setSuggestedTitle(undefined);
                }}>تراجع عن العنوان</button>}
              </p>}
              {canAssist && <StoryTitleInsertion key={storyId || 'new'} title={slug} script={script} revision={assistantRevision} onChange={applySuggestedTitle} />}
            </div>
            <label id="story-presenter" className="block text-xs font-bold text-slate-700">
              المذيع
              <ProductionNameField kind="PRESENTER" label="المذيع" fallbackNames={bulletin.anchors} readOnly={!canEdit} value={anchorName} placeholder={bulletin.anchors[0] || ''} onChange={setAnchorName} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl text-xs" />
            </label>
          </div>

          <div>
            <label htmlFor="bulletin-story-type" className="mb-1 block text-xs font-bold text-slate-700">نوع القصة</label>
            <select id="bulletin-story-type" value={storyKindId || type} disabled={!canEdit}
              aria-describedby="bulletin-story-type-help"
              onChange={(event) => {
                const choice = bulletinStoryChoice(event.target.value, editorialSettings);
                if (!choice) return;
                setType(choice.type);
                setStoryKindId(choice.storyKindId);
              }} className="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 disabled:opacity-75">
              {bulletinStoryChoices(editorialSettings).map(choice =>
                <option key={choice.id} value={choice.id}>{bulletinStoryOptionLabel(choice)}</option>)}
            </select>
            <div id="bulletin-story-type-help" className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-slate-700">
              {meta.code && <bdi className="rounded-md bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-900">{meta.code}</bdi>}
              <span className="font-semibold">{meta.name}</span>
              <span className="text-slate-600">{meta.hint}</span>
            </div>
          </div>
          {customFields.some(field => !field.archived || customFieldValues[fieldType]?.[field.id] !== undefined) &&
            <fieldset className="grid gap-3 rounded-xl border border-slate-200 p-3 sm:grid-cols-2">
              <legend className="px-1 text-sm font-semibold text-slate-800">حقول {meta.name}</legend>
              {customFields.filter(field => !field.archived || customFieldValues[fieldType]?.[field.id] !== undefined).map(field =>
                <TaskCustomFieldInput key={field.id} field={{ ...field, label: field.label + (field.archived ? ' (مؤرشف)' : field.requiredForReview ? ' (مطلوب للمراجعة)' : '') }}
                  value={customFieldValues[fieldType]?.[field.id]} disabled={!canEdit || saving || field.archived}
                  onChange={value => setCustomFieldValues(previous => ({ ...previous, [fieldType]: { ...previous[fieldType], [field.id]: value } }))} />)}
            </fieldset>}
          {story && (type === 'LIVE' || type === 'PHONE') && <BulletinGuestFields value={remoteGuest} onChange={setRemoteGuest} story={story} bulletinId={bulletin.id} editorId={bulletin.editorId} disabled={!canEdit || saving} />}

          {meta.read && (
            <div className="space-y-1">
            <LongTextField
              id="story-script"
              name="نص المذيع"
              sizeKey="anchor-script"
              fieldTools={(canAssist || canEdit) ? <>
                {canAssist && <>
                  <FieldTool label="تدقيق لغوي" icon={SpellCheck} onClick={() => openTool('PROOFREAD')} />
                  <FieldTool label="مساعد نص المذيع" tooltip="صياغة نص المذيع" icon={Mic} onClick={() => openTool('TV_REWRITE')} />
                  {!showAssistant && <FieldTool label="توليد سريع لملخص سطرين" icon={WandSparkles} onClick={() => openQuick('/ملخص')} />}
                  <FieldTool label="تشكيل كامل" tooltip="تشكيل كامل لنص المذيع للقراءة على الهواء" icon={Sparkles} onClick={() => openTool('PROMPTER_POLISH', true)} />
                </>}
                {canEdit && <StripDiacriticsButton value={script} fieldLabel="نص المذيع" onStrip={(next) => { setScriptUndo({ before: script, after: next }); setScript(next); }} />}
              </> : undefined}
              footer={canEdit && scriptUndo && script === scriptUndo.after && <button type="button"
                className="text-xs font-bold underline text-blue-800" onClick={() => {
                  setScript(scriptUndo.before); setScriptUndo(undefined);
                }}>تراجع عن تعديل المساعد</button>}
              label={`نص المذيع ${meta.clip ? '(المقدمة / الربط)' : ''}`}
              aside={
                <span className="text-2xs tabular-nums text-slate-700 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md">
                  {countLabel(words, { one: 'كلمة واحدة', two: 'كلمتان', few: 'كلمات', many: 'كلمة', zero: 'لا كلمات' })} · قراءة <span className="font-mono">{mmss(timing.read)}</span> ({timing.read} ث)
                </span>
              }
              rows={8}
              readOnly={!canEdit}
              value={script}
              onChange={(e) => { setScript(e.target.value); setScriptUndo(undefined); }}
              placeholder="النص كما سيقرؤه المذيع على الملقن. ضع التوجيهات بين أقواس مربعة [كاميرا 2] ولن تُحسب في زمن القراءة."
              className="px-3.5 py-3 border border-slate-300 rounded-xl bg-white"
            />
            {isOpen && (canEdit || knowledgeRefs.length > 0) && <KnowledgeInsert
              key={JSON.stringify([currentUser.id, currentUser.stationId, currentUser.departmentId, storyId, bulletin.id])}
              user={currentUser} preferred="news" links={knowledgeRefs}
              disabled={!canEdit || saving || bulletin.status !== 'PLANNING' || apiService.getOnAir(bulletin.id)?.status === 'LIVE'}
              onInsert={(copy, link) => {
                setScript(previous => previous ? previous + '\n\n' + copy : copy);
                setScriptUndo(undefined);
                setKnowledgeRefs(previous => [...previous, link]);
              }} onUnlink={id => setKnowledgeRefs(previous => previous.filter(row => row.id !== id))} />}
            </div>
          )}

          {showMontageText ? (
            <section className="min-w-0 space-y-2 rounded-xl border border-slate-200 p-3" aria-labelledby="story-montage-copy-label">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label id="story-montage-copy-label" htmlFor="story-montage-graphic-text" className="text-sm font-bold text-slate-800">
                  نص الجرافيك للمونتاج
                </label>
                <bdi dir="ltr" className="text-xs tabular-nums text-slate-600">{montageGraphicText.length} / {MONTAGE_GRAPHIC_TEXT_MAX}</bdi>
              </div>
              <p id="story-montage-copy-help" className="text-xs leading-relaxed text-slate-600">
                يُستخدم هذا النص عند إعداد الفيديو. لا يظهر في الملقّن أو شارات البث ولا يُحتسب في زمن القراءة.
              </p>
              <textarea id="story-montage-graphic-text" dir="auto" rows={5} maxLength={MONTAGE_GRAPHIC_TEXT_MAX}
                aria-describedby="story-montage-copy-help" readOnly={!canEdit} value={montageGraphicText}
                onChange={event => setMontageGraphicText(event.target.value)}
                placeholder="اكتب النص كما سيظهر على الفيديو، مع فواصل الأسطر."
                className="block w-full resize-y rounded-xl border border-slate-300 bg-white px-3 py-2 text-base leading-7" />
              <MontageTextDelivery key={montageStory?.id} story={montageStory} bulletin={bulletin} text={montageGraphicText} canEdit={canEdit} />
            </section>
          ) : canEdit && (
            <button type="button" className="flex min-h-11 items-center gap-1.5 text-xs font-bold text-blue-700 hover:underline"
              onClick={() => {
                setMontageTextExpanded(true);
                requestAnimationFrame(() => editorForm.current?.querySelector<HTMLTextAreaElement>('#story-montage-graphic-text')?.focus());
              }}>
              <Plus aria-hidden className="size-4" /> إضافة نص الجرافيك للمونتاج
            </button>
          )}

          {meta.clip && (
            <div id="story-media" tabIndex={-1} className="p-3 rounded-xl border border-slate-200 bg-slate-50/60 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <Film className="w-4 h-4 text-blue-600" /> اللقطة / الفيديو
                </span>
                {canEdit && (
                  <button type="button" onClick={() => setPickerOpen(true)} className="min-h-11 text-xs font-bold text-blue-700 hover:underline lg:pointer-fine:min-h-8">
                    {clipMediaId ? 'تغيير' : clipUrl.trim() ? 'استبدال الرابط بلقطة من المكتبة' : 'اختيار من مكتبة الوسائط'}
                  </button>
                )}
              </div>
              {clipMediaId ? (
                <p className="text-xs text-slate-700 flex items-center gap-2">
                  <strong>{clip ? (clip as any).title || clip.originalName || clip.fileName : 'لقطة المكتبة غير متاحة'}</strong>
                  {canEdit && (
                    <button type="button" onClick={() => { cancelClipDetection(); setClipMediaId(undefined); setClipSeconds(''); }} aria-label="إزالة اللقطة" className="flex min-h-11 items-center gap-1 text-slate-700 hover:text-rose-600 lg:pointer-fine:min-h-8">
                      <X aria-hidden className="w-3.5 h-3.5" /> إزالة لاستخدام رابط
                    </button>
                  )}
                </p>
              ) : canEdit || clipUrl ? (
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <label htmlFor="story-clip-url" className="text-xs font-bold text-slate-700">رابط فيديو خارجي</label>
                    <StoryClipLink url={clipUrl.trim()} slug={slug} />
                  </div>
                  <input id="story-clip-url" type="url" dir="ltr" readOnly={!canEdit} spellCheck={false}
                    value={clipUrl} onChange={event => {
                      if (event.target.value.trim() !== clipUrl.trim()) { cancelClipDetection(); setClipSeconds(''); }
                      setClipUrl(event.target.value);
                    }} placeholder="https://…"
                    aria-invalid={invalidClipUrl} aria-describedby={invalidClipUrl ? 'story-clip-error' : undefined}
                    className="min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus-visible:ring-2" />
                  {invalidClipUrl && <p id="story-clip-error" className="text-xs text-amber-800">استخدم رابط HTTP أو HTTPS دون بيانات دخول وبحد أقصى ٢٠٠٠ حرف.</p>}
                </div>
              ) : (
                <p className="text-2xs text-slate-500">لم تُختر لقطة بعد.</p>
              )}
              <div className="flex flex-wrap items-end gap-2">
                <label className="grid gap-1 text-xs font-bold text-slate-700" htmlFor="story-clip-seconds">
                  مدة اللقطة (ثوانٍ أو دقائق:ثوانٍ)
                  <input id="story-clip-seconds" type="text" dir="ltr" readOnly={!canEdit} value={clipSeconds}
                    aria-invalid={invalidClipSeconds} aria-describedby="story-clip-timing-help"
                    onChange={(e) => { cancelClipDetection(); setClipSeconds(e.target.value); }} placeholder="04:30 أو 270"
                    className="min-h-11 w-32 rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
                </label>
                {canEdit && <button type="button" disabled={detectingClip || (clipMediaId ? !clip : !validClipUrl(clipUrl.trim()))}
                  onClick={() => void detectClipDuration(clipMediaId ? bulletinClipSource(clip) : clipUrl.trim(), clip?.durationSeconds)}
                  className="min-h-11 rounded-lg border border-blue-300 px-3 text-xs font-bold text-blue-700 disabled:opacity-50">
                  {detectingClip ? 'جارٍ كشف المدة…' : 'كشف المدة تلقائيًا'}
                </button>}
              </div>
              <p id="story-clip-timing-help" className="text-xs text-slate-600">
                {invalidClipSeconds ? 'أدخل الثواني أو دقائق:ثوانٍ مثل 04:30.' : 'يمكنك تعديل المدة التي اكتشفها مدار يدويًا.'}
              </p>
              {clipTimingHint && <p role="status" className="text-xs text-slate-700">{clipTimingHint}</p>}
              {story?.id && clipMediaId && <StoryMediaReview bulletinId={bulletin.id} storyId={story.id} clipMediaId={clipMediaId}
                durationChanged={invalidClipSeconds || ((parsedClipSeconds || 0) !== (savedStory?.clipSeconds || 0))}
                allowed={mayReviewBulletinMedia(bulletin, actor)} />}
              {clipMediaId && story?.clipMediaId !== clipMediaId && <p className="text-xs text-slate-700">احفظ القصة لتأكيد اختيار المادة.</p>}
            </div>
          )}

          {meta.manual && (
            <label className="flex items-center gap-2 text-xs font-bold text-slate-700">
              المدة المقدرة {type === 'BREAK' ? 'للفاصل' : 'للمداخلة'} (ثوانٍ)
              <input id="story-manual-seconds" type="number" min={0} readOnly={!canEdit} value={manualSeconds} onChange={(e) => setManualSeconds(e.target.value)} className="w-24 px-2 py-1.5 border border-slate-300 rounded-lg text-xs" />
            </label>
          )}

          <div className="flex flex-wrap items-center gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 text-xs font-mono" dir="ltr" aria-label="توقيت القصة">
            <span>READ {mmss(timing.read)}</span>
            {meta.clip && <span>CLIP {mmss(timing.clip)}</span>}
            {meta.manual && <span>EST {mmss(timing.manual)}</span>}
            <span className="font-bold text-emerald-700">TOTAL {mmss(timing.total)}</span>
          </div>

          {meta.clip && (canEdit || ografCue) && <StoryOgrafEditor designer={ografDesigner} key={storyId ?? 'new'} cue={ografCue} duration={parsedClipSeconds}
            hasClip={hasOgrafClip} mediaUrl={ografMediaUrl} editable={canEdit} disabled={saving}
            onChange={setOgrafCue} onExport={exportOgraf} />}
          </div>
          {hasGraphicsTab && isOpen && <div id="story-studio-graphics" tabIndex={-1} className={graphicsView ? 'flex min-w-0 flex-col gap-3' : 'space-y-4'}>
            <ApprovedOgrafPicker key={JSON.stringify([currentUser.id, currentUser.stationId, currentUser.departmentId, storyId])}
              value={approvedOgraf} onChange={selectApprovedOgraf} editable={mayChooseStudio && !saving}
              instances={{ ...instances.props, context: 'story', type, duration: instanceDuration, primaryTiming, primaryCue,
                anchorScript: { text: script, wpm: wordsPerMinute },
                workspace: graphicsView ? {
                  uploadId: meta.clip && !clip?.deletedAt && !clip?.privateMessageMedia ? ografUploadId : undefined,
                  editClip: meta.clip && mayChooseStudio ? () => showStoryField('#story-media') : undefined,
                } : undefined,
                sources: { title: slug, presenter: storyPresenter(bulletin, { anchorName }), location: news?.locationName,
                  bulletin: bulletin.title, editor: bulletin.editorName, writer: savedStory?.writerName || (isNew ? currentUser.fullName : undefined),
                  guest: guestSource?.fullName, jobTitle: guestSource?.jobTitle } }} /></div>}
          {studioPilot && canReadStudio && isOpen && approvedOgraf && <ApprovedOgrafFields
            key={JSON.stringify([currentUser.id, currentUser.stationId, currentUser.departmentId, approvedOgraf.candidateId, approvedOgraf.revision])}
            reference={approvedOgraf} onReadiness={setGrafCheck} draft={grafDraft} onChange={setGrafDraft}
            editable={mayChooseStudio && !saving} uploadId={grafTimedUpload} />}
          <div hidden={graphicsView} className="min-w-0 space-y-4">
          {!meta.clip && ografCue && <p className="text-xs text-slate-600">هذا النوع لا يتضمن فيديو؛ سيُزال ارتباط قالب OGraf عند الحفظ.</p>}

          <fieldset className="min-w-0 p-3 rounded-xl border border-slate-200 space-y-2">
            <legend className="px-1 text-xs font-bold text-slate-700">الشارات والجرافيك ({graphics.length})
              {canAssist && strapKind && <FieldTool icon={Captions} label="اقتراح شارة" onClick={() => openTool('HEADLINES')} />}
              {canAssist && strapKind && !showAssistant && <FieldTool icon={WandSparkles} label="توليد سريع للكايران" onClick={() => openQuick('/كايران')} />}
            </legend>
            {graphics.map((graphic, index) => (
              <StoryGraphicEditor key={index} graphic={graphic} index={index} kinds={graphicKinds} canEdit={canEdit}
                canMoveUp={index > 0}
                canMoveDown={index < graphics.length - 1}
                canDuplicate={graphics.length < 20}
                onChange={next => replaceGraphic(index, next)}
                onMoveUp={() => moveGraphic(index, index - 1)}
                onMoveDown={() => moveGraphic(index, index + 1)}
                onDuplicate={() => duplicateGraphic(index)}
                onRemove={() => setGraphics(graphics.filter((_, j) => j !== index))} />
            ))}
            <div className="flex flex-wrap gap-3">
              {canEdit && !defaultGraphic && <span className="text-xs text-slate-600">لا توجد قوالب نشطة. راجع إعدادات الشارات والجرافيك.</span>}
              {canEdit && (
                <button type="button" disabled={!defaultGraphic || graphics.length >= 20} onClick={() => defaultGraphic && addGraphic(graphicForKind(defaultGraphic))}
                  className="flex min-h-11 items-center gap-1 text-xs font-bold text-blue-700 hover:underline disabled:text-slate-500">
                  <Plus className="w-3.5 h-3.5" /> شارة
                </button>
              )}
              {!isNew && graphics.some((g) => g.lines.some((l) => l.trim())) && RbacService.hasPermission(currentUser, 'requests.create') && (
                <button type="button" disabled={saving} onClick={sendGraphics} className="flex min-h-11 items-center gap-1 text-xs font-bold text-blue-700 hover:underline disabled:text-slate-500">
                  <Send className="w-3.5 h-3.5" /> إرسال لقسم الجرافيك
                </button>
              )}
            </div>
          </fieldset>

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="story-presenter-note" className="text-xs font-bold text-slate-700">ملاحظة للمذيع</label>
              <bdi dir="ltr" className="text-xs tabular-nums text-slate-600">{presenterNote.length} / {PRESENTER_NOTE_MAX}</bdi>
            </div>
            <input id="story-presenter-note" type="text" dir="auto" readOnly={!canEdit} maxLength={PRESENTER_NOTE_MAX}
              aria-describedby="story-presenter-note-help" aria-invalid={!!noteIssue} value={presenterNote} onChange={event => setPresenterNote(event.target.value)}
              placeholder="مثال: توقّف لحظة قبل قراءة الأسماء"
              className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm leading-relaxed" />
            <p id="story-presenter-note-help" className="text-xs leading-relaxed text-slate-600">
              {noteIssue || 'يظهر للمذيع منفصلًا عن نص الإلقاء بعد اعتماد القصة.'}
            </p>
          </div>

          <label className="block text-xs font-bold text-slate-700">
            ملاحظات للمخرج والكنترول
            <textarea readOnly={!canEdit} rows={2} dir="auto" value={directorNotes} onChange={(e) => setDirectorNotes(e.target.value)} placeholder="مثال: كاميرا 2، خط SNG-1" className="mt-1 w-full resize-y rounded-xl border border-slate-300 px-3 py-2.5 text-sm leading-relaxed" />
          </label>

          {story.id && <ReviewThreads collection="bulletinStories" entityId={story.id} title={story.slug} text={script} version={story.updatedAt || 'legacy'} canPost={canEdit && !saving} />}
          {aiAssisted && <div className="space-y-2">
            <AiReviewBadge item={{ aiAssisted, aiReview: recovery.dirty ? undefined : savedStory?.aiReview }} />
            {approverNow && !lockedByOther && !savedStory?.killed && (status !== 'APPROVED' || progress?.next) &&
              (needsSaveBeforeReview ? <p className="text-sm">احفظ النص ثم افتح القصة لمراجعة النسخة المحفوظة واعتمادها.</p> :
              <AiReviewCheck checked={!aiReviewPending} disabled={saving}
                onChange={checked => setAiReviewVersion(checked ? base?.v : undefined)} />)}
          </div>}
          </div>
          </div>
          <FormSaveBar draft={recovery} error={error ?? undefined} saving={saving}>
            <div id="story-approval" tabIndex={-1} className="flex min-w-0 flex-wrap items-center gap-2">
              {upcomingIssue && !saving && <span role="alert" className="text-xs font-bold text-amber-900">{upcomingIssue}</span>}
              {montageNeedsSave && canEdit && (approverNow || !!progress?.done || status === 'APPROVED') &&
                <span className="text-xs text-amber-800">يتطلب تعديل المونتاج حفظ القصة ثم اعتمادها من جديد.</span>}
              {noteNeedsSave && canEdit && (approverNow || !!progress?.done || status === 'APPROVED') &&
                <span className="text-xs text-amber-800">يتطلب تعديل ملاحظة المذيع حفظ القصة ثم اعتمادها من جديد.</span>}
              {canSend && (
                <button type="button" disabled={!!upcomingIssue} onClick={() => save('READY')} className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-xs font-bold disabled:opacity-50">
                  <Send className="w-4 h-4" /> حفظ وإرسال للاعتماد
                </button>
              )}
              {approverNow && !lockedByOther && !savedStory?.killed && (status !== 'APPROVED' || progress?.next) && (
                <button type="button" disabled={!!upcomingIssue || aiReviewPending || montageNeedsSave || noteNeedsSave} onClick={() => save('APPROVED')} className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold disabled:opacity-50">
                  <CheckCircle2 className="w-4 h-4" />
                  {progress && progress.total - progress.done > 1 ? `اعتمادي (${progress.nextName})` : 'حفظ واعتماد للهواء'}
                </button>
              )}
              {progress && progress.total > 1 && status !== 'DRAFT' && (
                <span className="text-2xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1" aria-label="تقدم الاعتماد">
                  الاعتماد {progress.done}/{progress.total}
                  {progress.next ? ` — بانتظار: ${progress.nextName}` : ''}
                  {(story?.approvals || []).length > 0 && ` (${(story!.approvals || []).map((a) => a.byName).join('، ')})`}
                </span>
              )}
              {canReturn && !isNew && (
                <button type="button" disabled={!!upcomingIssue} onClick={() => void changeStatus('DRAFT')} className="flex items-center gap-1 px-3 py-2 rounded-xl border border-rose-200 text-rose-700 text-xs font-bold hover:bg-rose-50 disabled:opacity-50">
                  <Undo2 className="w-4 h-4" /> إعادة للتعديل
                </button>
              )}
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => void recovery.close(onClose)} className="rounded-lg px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100">
                إغلاق
              </button>
              {canEdit && (
                <button type="submit" disabled={!!upcomingIssue} className="px-5 py-2 text-xs font-bold bg-blue-600 text-white rounded-xl disabled:opacity-50">
                  حفظ
                </button>
              )}
            </div>
          </FormSaveBar>

          </fieldset>
          <MediaPicker
            isOpen={pickerOpen}
            onClose={() => setPickerOpen(false)}
            selectedIds={clipMediaId ? [clipMediaId] : []}
            forBroadcast
            canUpload={RbacService.hasPermission(currentUser, 'media.upload')}
            onPick={(ids) => {
              const id = ids.find((x) => x !== clipMediaId) || ids[0];
              setClipMediaId(id);
              if (id) setClipUrl('');
              const m = apiService.getMedia().find((x) => x.id === id);
              if (id !== clipMediaId) {
                cancelClipDetection();
                setClipSeconds('');
                if (id && m) void detectClipDuration(bulletinClipSource(m), m.durationSeconds);
              }
              setPickerOpen(false);
            }}
          />
          {historyOpen && story?.id && <StoryHistory bulletinId={bulletin.id} storyId={story.id} allowRestore={!recovery.dirty && !lockedByOther}
            onClose={() => setHistoryOpen(false)} onRestored={row => {
              recovery.clearDraft();
              loadSavedStory(row.d, row);
              setHistoryOpen(false);
              onSaved?.('استُعيدت النسخة كمسودة');
            }} />}
        </form>
      )}
      </div>
      {showAssistant && <div className={!storyView ? 'hidden' : 'contents'}><AiNewsCoPilotModal key={storyId} isOpen sidePanel scriptOnly workspace="newsroom"
        currentTitle={slug} initialMode={assistantTool} initialFullDiacritics={assistantFullDiacritics}
        scriptToolRef={scriptTool}
        fields={{ context: 'story', hasStrap: !!strapKind, wpm: wordsPerMinute, initial: quickCommand,
          previous: command => command === '/عناوين' ? slug : command === '/كايران' ? '' : script, apply: applyField }}
        onAddStrap={strapKind ? applySuggestedGraphic : undefined}
        currentContent={script.split('\n').map(line => '<p>' + line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</p>').join('')}
        getEditorRevision={assistantRevision}
        onClose={() => { setAssistantTool(undefined); setAssistantFullDiacritics(false); setQuickCommand(undefined); }}
        onApplyChanges={patch => applySuggestedStory({ title: patch.title, content: patch.content && plainText(patch.content) })} /></div>}
      </div>
      </div>
    </FormPage>
  );
};
