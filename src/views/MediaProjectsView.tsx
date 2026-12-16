import { ArrowDown, ArrowUp, Film, Lock, Pause, Play, Plus, RefreshCw, Scissors, Search, Square, Trash2, X } from 'lucide-react';
import { useLayoutEffect, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, apiFetch } from '../services/http';
import { confirmDialog } from '../services/dialogs';
import { newId } from '../shared/ids';
import { MAX_MEDIA_PROJECT_CLIPS, mediaProjectInputSchema, sharedMediaTimelineInput, type MediaProject, type MediaProjectClip, type SharedMediaProject, type SharedMediaTimeline } from '../shared/mediaProjects';
import { matchesQuery } from '../shared/search';
import { isEditingTarget, matchesShortcutKey } from '../shared/keyboard';
import { MontageTimeline } from '../components/media/MontageTimeline';
import { MontageReview } from '../components/media/MontageReview';
import type { MontageDraft as Draft } from '../components/media/mediaProjectMerge';
import { MontagePreview, type PreviewRequest } from '../components/media/MontagePreview';
import { clipLength, locateMontageFrame, montageSegments, montageTimecode } from '../components/media/montageTime';
import type { MediaAsset } from '../types';
import { confirmUnsavedDiscard, useUnsavedChangesGuard } from '../hooks/useUnsavedChangesGuard';
import { FormSaveBar } from '../components/common/FormSaveBar';
import { useUiStyle } from '../hooks/useUiStyle';

import { loadPrivateMediaProjects, savePrivateMediaProject } from '../components/media/mediaProjectApi';
import { ArchiveProjectMediaPicker } from '../components/archive/MediaArchive';

const localApi = '/api/v1/media-projects';
const archiveApi = '/api/v1/media-archive';
const button = 'inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-50';
const field = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
const label = 'grid min-w-0 gap-1 text-sm font-semibold';
const panel = 'min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4';
const message = (error: unknown) => {
  if (error instanceof ApiError) {
    if (error.code === 'PROJECT_CLIP_UNAVAILABLE') return 'يتضمن المشروع مواد لا يستطيع حسابك معاينتها من الأرشيف. راجع المصدر أو افتح المشروع في الأرشيف.';
    if (error.code === 'PROJECT_TIMELINE_UNSUPPORTED') return 'يتضمن المشروع توقيتات أو عناصر لا يستطيع مدار عرضها في هذه النسخة من الربط. افتحه في الأرشيف للمراجعة.';
    if (error.code === 'DUPLICATE_MEDIA_UNSUPPORTED') return 'يدعم الأرشيف ظهور كل مادة مرة واحدة في المشروع المشترك.';
    if (error.code === 'ARCHIVE_FORBIDDEN') return 'لم يسمح مَشهد بقراءة المشروع أو مواده. راجع صلاحيات هذا الحساب مع مسؤول الأرشيف.';
    if (error.code === 'PROJECT_ACCESS_CHANGED') return 'أكّد مَشهد العملية ثم تغيّر نطاق الوصول. حدّث قائمة المشاريع للتحقق قبل إعادة المحاولة.';
    if (error.code === 'ARCHIVE_SOURCE_CHANGED') return 'تغيّر مصدر الأرشيف. حدّث قائمة المشاريع قبل المتابعة.';
    if (error.code === 'PROJECT_NOT_FOUND') return 'المشروع غير متاح حاليًا. حدّث قائمة المشاريع.';
    if (error.code === 'ARCHIVE_UNAVAILABLE') return 'تعذّر الاتصال بمَشهد. أعد المحاولة لاحقًا.';
  }
  return error instanceof Error ? error.message : 'تعذّر تنفيذ الطلب.';
};
const assetName = (asset: MediaAsset | undefined) => asset?.title || asset?.fileName || 'ملف غير متاح';

interface SharedWorkspace {
  href?: string | null; binding?: string | null; enabled?: boolean; reason?: string;
  projects?: boolean; projectCreate?: boolean; projectTimeline?: boolean; items: SharedMediaProject[];
}
function sharedAccessHint(workspace: SharedWorkspace) {
  if (!workspace.binding) return 'يلزم استكمال ربط مَشهد في إعدادات مدار.';
  if (workspace.enabled === false) {
    if (workspace.reason === 'denied') return 'لم يسمح مَشهد لهذا الحساب بقراءة الأرشيف. افتح «الأرشيف» لمراجعة ربط حسابك.';
    if (workspace.reason === 'rate_limited') return 'طلبات كثيرة إلى مَشهد. انتظر قليلًا ثم حدّث القائمة.';
    return 'الربط بمَشهد غير متاح. راجع إعدادات ربط الأرشيف مع مسؤول النظام.';
  }
  if (!workspace.projects) return 'يتطلب عرض المشاريع المشتركة إذن قراءة المشاريع في مَشهد.';
  if (!workspace.projectTimeline) return 'يلزم تحديث ربط مَشهد لفتح محرّر المشاريع المشتركة داخل مدار.';
  if (!workspace.projectCreate) return 'يمكنك فتح المشاريع المتاحة. يتطلب الإنشاء إذن كتابة المشاريع وحساب محرّر أو مدير في مَشهد.';
  return '';
}
function sharedDraft(project: SharedMediaTimeline, binding: string): Draft {
  const { id, title, clips, ...details } = project;
  return { id, title, version: 0, shared: { ...details, binding },
    clips: clips.map(clip => ({ ...clip, source: 'archive', binding })) };
}
const sharedPath = (id: string, binding: string) => archiveApi + '/projects/' + encodeURIComponent(id) + '?binding=' + binding;
export interface MediaProjectDraftSession { ownerId: string; draft?: Draft; baseline: string }

export function MediaProjectsView({ assets, archiveClipAddress, ownerId, session }: {
  assets: readonly MediaAsset[]; archiveClipAddress?: string; ownerId: string; session: { current: MediaProjectDraftSession | undefined };
}) {
  const { isClassic } = useUiStyle();
  const [projectQuery, setProjectQuery] = useState('');
  const [items, setItems] = useState<MediaProject[]>([]);
  const [draft, setDraft] = useState<Draft | undefined>(() => session.current?.ownerId === ownerId ? session.current.draft : undefined);
  const [baseline, setBaseline] = useState(() => session.current?.ownerId === ownerId ? session.current.baseline : '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [shared, setShared] = useState<SharedWorkspace>();
  const [sharedFailure, setSharedFailure] = useState('');
  const [failedSharedId, setFailedSharedId] = useState<string>();
  const [sharedBusy, setSharedBusy] = useState(false);
  const [refreshingShared, setRefreshingShared] = useState(false);
  const [conflict, setConflict] = useState<{ latest?: Draft }>();
  const [projectAccess, setProjectAccess] = useState<Pick<SharedMediaTimeline, 'id' | 'editable' | 'lockedReason'>>();
  const [newShared, setNewShared] = useState<SharedMediaProject>();
  const [archivePicker, setArchivePicker] = useState(false);
  const [filter, setFilter] = useState('');
  const [sourcesOpen, setSourcesOpen] = useState(!draft?.clips.length);
  const [mediaId, setMediaId] = useState('');
  const [preview, setPreview] = useState<PreviewRequest>();
  const [sourcePosition, setSourcePosition] = useState<number>();
  const [transportPlaying, setTransportPlaying] = useState(false);
  const [history, setHistory] = useState<{ before: MediaProjectClip[][]; after: MediaProjectClip[][] }>({ before: [], after: [] });
  const [incoming, setIncoming] = useState<Extract<MediaProjectClip, { source: 'archive' }>>();
  const [incomingError, setIncomingError] = useState('');
  const privateCreate = useRef<HTMLButtonElement>(null);
  const sharedCreate = useRef<HTMLButtonElement>(null);
  const privateTitle = useRef<HTMLInputElement>(null);
  const previewPanel = useRef<HTMLElement>(null);
  const workstation = useRef<HTMLDivElement>(null);
  const playable = assets.filter(asset => !asset.deletedAt && ['VIDEO', 'AUDIO'].includes(asset.mediaType) && !!(asset.fileUrl || asset.url));
  const assetFor = (id: string) => playable.find(asset => asset.id === id);
  const clipAsset = (clip: MediaProjectClip): MediaAsset | undefined => {
    if (clip.source === 'library') return assetFor(clip.mediaId);
    if (!shared?.binding || clip.binding !== shared.binding) return;
    return { id: clip.mediaId, fileName: clip.label, tags: [],
      mediaType: /\.(mp3|wav|m4a|ogg|aac|flac)$/i.test(clip.label) ? 'AUDIO' : 'VIDEO',
      url: archiveApi + '/materials/' + encodeURIComponent(clip.mediaId) + '/stream?binding=' + clip.binding };
  };
  const segments = montageSegments(draft?.clips ?? []);
  const playing = preview ? segments.findIndex(({ clip }) => clip.id === preview.id) : -1;
  const focusedSegment = segments[playing];
  const selected = focusedSegment?.clip;
  const selectedAsset = selected && clipAsset(selected);
  const rawPosition = sourcePosition ?? preview?.sourceMs ?? 0;
  const position = focusedSegment ? Math.max(focusedSegment.start, Math.min(focusedSegment.end,
    focusedSegment.start + rawPosition - focusedSegment.clip.startMs)) : 0;
  const incomingDuplicate = !!draft?.shared && draft.clips.some(clip => clip.mediaId === incoming?.mediaId);
  const sharedUnavailable = draft?.shared && (!shared?.projects || !shared.projectTimeline ||
    shared.binding !== draft.shared.binding || projectAccess?.id !== draft.id);
  const readOnly = !!draft?.shared && (!!sharedUnavailable || !projectAccess?.editable || refreshingShared);
  const accessHint = shared && sharedAccessHint(shared);
  const canCreateShared = !!(shared?.binding && shared.projects && shared.projectCreate && shared.projectTimeline && shared.enabled !== false);
  const draftDirty = !!draft && baseline !== JSON.stringify(draft);
  const sharedDirty = !!(newShared?.title.trim() || newShared?.description.trim());
  useUnsavedChangesGuard(draftDirty || sharedDirty);
  useLayoutEffect(() => { session.current = { ownerId, draft, baseline }; }, [ownerId, draft, baseline, session]);

  async function loadLocal(signal?: AbortSignal) {
    setFailure('');
    try {
      const data = await loadPrivateMediaProjects(signal);
      if (!signal?.aborted) setItems(data.items);
    } catch (error) { if (!signal?.aborted) setFailure(message(error)); }
  }
  async function loadShared(signal?: AbortSignal) {
    setConflict(undefined);
    setSharedFailure(''); setFailedSharedId(undefined); setRefreshingShared(true);
    try {
      const workspace = await apiFetch<{ href?: string | null; binding?: string | null }>(archiveApi + '/project-workspace', { signal });
      if (!workspace.binding) { if (!signal?.aborted) setShared({ ...workspace, items: [] }); return; }
      const caps = await apiFetch<Omit<SharedWorkspace, 'items' | 'href'>>(archiveApi + '/capabilities', { signal, cache: 'no-store' });
      if (caps.binding && caps.binding !== workspace.binding) throw new Error('تغيّر مصدر الأرشيف. حدّث قائمة المشاريع.');
      const list = caps.enabled !== false && caps.projects ? await apiFetch<{ items: SharedMediaProject[] }>(archiveApi + '/projects?binding=' + workspace.binding, { signal }) : { items: [] };
      // Recheck the open project itself. The permission to create projects does
      // not describe edit rights on this timeline. Keep unsaved edits untouched.
      if (draft?.shared && caps.enabled !== false && caps.projects && caps.projectTimeline && workspace.binding === draft.shared.binding) {
        try {
          const timeline = await apiFetch<SharedMediaTimeline>(sharedPath(draft.id, workspace.binding), { signal, cache: 'no-store' });
          if (!signal?.aborted && session.current?.ownerId === ownerId && session.current.draft === draft) {
            const { id, editable, lockedReason } = timeline;
            if (!draftDirty && (timeline.revision !== draft.shared.revision || !editable || !draft.shared.editable)) {
              // A preview can gain or lose clips after edits in Mashhad.
              // Never replace a local draft or revive an editor the user closed.
              activate(sharedDraft(timeline, workspace.binding));
              setTransportPlaying(false);
            } else {
              setProjectAccess({ id, editable, lockedReason });
              if (editable && draftDirty && timeline.revision !== draft.shared.revision) {
                setConflict({ latest: sharedDraft(timeline, workspace.binding) });
                setArchivePicker(false);
                setPreview(undefined); setTransportPlaying(false);
              }
              if (editable) setFailure('');
            }
          }
        } catch (error) {
          if (!signal?.aborted) { setProjectAccess(undefined); setSharedFailure(message(error)); }
        }
      }
      if (!signal?.aborted) setShared({ ...workspace, ...caps, items: list.items });
    } catch (error) {
      if (!signal?.aborted) { setShared(undefined); setSharedFailure(message(error)); }
    } finally { if (!signal?.aborted) setRefreshingShared(false); }
  }
  useEffect(() => {
    const controller = new AbortController();
    void loadLocal(controller.signal);
    void loadShared(controller.signal);
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setIncoming(undefined); setIncomingError('');
    const selectedClip = /^([a-f0-9]{64}):(id:[\w:.-]{1,197})$/.exec(archiveClipAddress ?? '');
    if (!selectedClip || !shared?.binding) return () => controller.abort();
    const [, binding, archiveClipId] = selectedClip;
    if (binding !== shared.binding) {
      setIncomingError('تغيّر مصدر الأرشيف. افتح المادة من المصدر الحالي لإضافتها.');
      return () => controller.abort();
    }
    void apiFetch<{ title: string; canPlay: boolean }>(archiveApi + '/materials/' + encodeURIComponent(archiveClipId) + '?binding=' + binding, { signal: controller.signal })
      .then(material => {
        if (controller.signal.aborted) return;
        if (!material.canPlay) { setIncomingError('هذه المادة متاحة للبحث، وتحتاج إلى صلاحية التشغيل لإضافتها.'); return; }
        setIncoming({ id: newId('clip'), source: 'archive', mediaId: archiveClipId, label: material.title.slice(0, 300), binding, startMs: 0, endMs: 1000 });
      })
      .catch(error => { if (!controller.signal.aborted) setIncomingError(message(error)); });
    return () => controller.abort();
  }, [archiveClipAddress, shared?.binding]);

  function canSwitch() {
    return confirmUnsavedDiscard(draftDirty, {
      message: 'سيؤدي فتح مشروع آخر إلى تجاهل التغييرات الحالية.',
      confirmLabel: 'تجاهل التغييرات', cancelLabel: 'البقاء',
    });
  }

  async function edit(next: Draft) {
    if (busy || sharedBusy || !await canSwitch()) return;
    activate(next);
  }

  function activate(next: Draft) {
    setConflict(undefined);
    setProjectAccess(next.shared ? { id: next.id, editable: next.shared.editable, lockedReason: next.shared.lockedReason } : undefined);
    setPreview(undefined); setSourcePosition(undefined); setHistory({ before: [], after: [] }); setArchivePicker(false);
    setDraft(next); setBaseline(JSON.stringify(next));
    setSourcesOpen(!next.clips.length);
    setFailure(''); setNotice('');
    setFilter(''); setMediaId('');
    requestAnimationFrame(() => privateTitle.current?.focus());
  }

  async function cancelPrivate() {
    if (busy || sharedBusy || !await confirmUnsavedDiscard(draftDirty, {
      message: 'هل تريد إغلاق محرر المشروع وتجاهل التعديلات الحالية؟',
      confirmLabel: 'تجاهل التغييرات',
      cancelLabel: 'البقاء',
    })) return;
    setDraft(undefined); setBaseline(''); setPreview(undefined); setSourcePosition(undefined);
    setFilter(''); setMediaId(''); setFailure(''); setNotice('');
    requestAnimationFrame(() => (draft?.shared ? sharedCreate : privateCreate).current?.focus());
  }

  async function cancelShared() {
    if (sharedBusy || !await confirmUnsavedDiscard(sharedDirty, {
      message: 'هل تريد إلغاء إنشاء المشروع المشترك وتجاهل البيانات المدخلة؟',
      confirmLabel: 'تجاهل التغييرات',
      cancelLabel: 'البقاء',
    })) return;
    setNewShared(undefined);
    setSharedFailure('');
    requestAnimationFrame(() => sharedCreate.current?.focus());
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || busy || readOnly || (draft.shared && conflict)) return;
    if (draft.shared) { await saveShared(draft, draft.shared); return; }
    const input = mediaProjectInputSchema.safeParse({ title: draft.title, clips: draft.clips, version: draft.version });
    if (!input.success) { setFailure('أدخل عنوانًا وتأكد أن وقت نهاية كل مقطع بعد بدايته.'); return; }
    setBusy(true); setFailure(''); setNotice('');
    try {
      const saved = await savePrivateMediaProject(draft.id, input.data);
      const next = { id: saved.id, title: saved.title, clips: saved.clips, version: saved.version };
      setDraft(next); setBaseline(JSON.stringify(next));
      setItems(current => [saved, ...current.filter(item => item.id !== saved.id)]);
      setNotice('حُفظ المشروع.');
    } catch (error) { setFailure(message(error)); }
    finally { setBusy(false); }
  }

  async function saveShared(current: Draft, details: NonNullable<Draft['shared']>) {
    const clips = current.clips.flatMap(clip => {
      if (clip.source !== 'archive' || clip.binding !== details.binding) return [];
      const { id, mediaId, label, startMs, endMs } = clip;
      return [{ id, mediaId, label, startMs, endMs }];
    });
    const input = sharedMediaTimelineInput.safeParse({
      title: current.title, description: details.description, revision: details.revision, clips,
    });
    if (!input.success || clips.length !== current.clips.length) {
      setFailure('راجع عنوان المشروع وتوقيت المقاطع ومصدرها.'); return;
    }
    setBusy(true); setFailure(''); setNotice('');
    try {
      const saved = await apiFetch<SharedMediaTimeline>(sharedPath(current.id, details.binding), { method: 'PUT', json: input.data });
      activate(sharedDraft(saved, details.binding));
      setShared(state => state && { ...state, items: state.items.map(item => item.id === saved.id
        ? { id: saved.id, title: saved.title, description: saved.description } : item) });
      setNotice('حُفظ المشروع المشترك.');
    } catch (error) {
      if (error instanceof ApiError && error.code === 'PROJECT_ACCESS_CHANGED') {
        setFailure(message(error));
        setBaseline('');
        setDraft(undefined); setPreview(undefined); setShared(undefined);
      } else if (error instanceof ApiError && error.status === 403) {
        setFailure('لم يُحفظ المشروع. راجع إذن تعديل المشروع في مَشهد. بقيت تعديلاتك في المحرّر.');
        setProjectAccess({ id: current.id, editable: false, lockedReason: 'توقفت الكتابة. حدّث المشاريع والصلاحيات قبل محاولة الحفظ مجددًا.' });
      } else if (error instanceof ApiError && error.code === 'PROJECT_VERSION_CONFLICT') {
        setFailure('تغيّر المشروع لدى زميل. بقيت تعديلاتك في المحرّر. راجع نسخة الفريق قبل الحفظ.');
        setConflict({});
      } else if (error instanceof ApiError && error.code === 'PROJECT_CLIP_UNAVAILABLE') {
        setFailure('أحد المقاطع غير متاح في مصدر الأرشيف أو توقيته خارج مدة الملف.');
      } else setFailure(message(error));
    }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!draft?.version || busy || !await confirmDialog({
      title: 'حذف المشروع', message: 'يُحذف الخط الزمني للمشروع وتبقى ملفات الوسائط في المكتبة.',
      confirmLabel: 'حذف المشروع', cancelLabel: 'إلغاء', danger: true,
    })) return;
    setBusy(true); setFailure('');
    try {
      await apiFetch(localApi + '/' + encodeURIComponent(draft.id) + '?version=' + draft.version, { method: 'DELETE' });
      setItems(current => current.filter(item => item.id !== draft.id));
      setDraft(undefined); setBaseline(''); setPreview(undefined); setSourcePosition(undefined); setNotice('حُذف المشروع.');
    } catch (error) { setFailure(message(error)); }
    finally { setBusy(false); }
  }
  function applyClips(next: MediaProjectClip[]) {
    if (!draft || readOnly) return;
    const current = preview && next.find(clip => clip.id === preview.id);
    setDraft({ ...draft, clips: next });
    if (current && clipLength(current)) {
      const sourceMs = Math.min(current.endMs - 1, Math.max(current.startMs, rawPosition));
      setPreview({ id: current.id, sourceMs, autoplay: false });
      setSourcePosition(sourceMs);
    } else {
      setPreview(undefined);
      setSourcePosition(undefined);
    }
  }
  function changeClips(next: MediaProjectClip[]) {
    if (!draft || readOnly) return;
    setHistory(previous => ({ before: [...previous.before.slice(-39), draft.clips], after: [] }));
    applyClips(next);
  }
  function undo() {
    const previous = history.before.at(-1);
    if (!draft || !previous || readOnly) return;
    setHistory({ before: history.before.slice(0, -1), after: [...history.after, draft.clips] });
    applyClips(previous);
  }
  function redo() {
    const next = history.after.at(-1);
    if (!draft || !next || readOnly) return;
    setHistory({ before: [...history.before, draft.clips], after: history.after.slice(0, -1) });
    applyClips(next);
  }
  function reorder(index: number, change: number) {
    if (!draft) return;
    const clips = [...draft.clips];
    const other = index + change;
    if (other < 0 || other >= clips.length) return;
    [clips[index], clips[other]] = [clips[other], clips[index]];
    changeClips(clips);
  }
  function dragClip(id: string, target: string, after: boolean) {
    const moved = draft?.clips.find(clip => clip.id === id);
    if (!draft || readOnly || !moved || id === target) return;
    const clips = draft.clips.filter(clip => clip.id !== id);
    const index = clips.findIndex(clip => clip.id === target);
    if (index < 0) return;
    clips.splice(index + Number(after), 0, moved);
    if (clips.some((clip, at) => clip !== draft.clips[at])) changeClips(clips);
  }
  const mark = sourcePosition === undefined ? undefined : Math.round(sourcePosition);
  const insideCut = !!(selected && mark !== undefined && mark > selected.startMs && mark < selected.endMs);
  function trimAtMonitor(kind: 'in' | 'out' | 'split') {
    if (!draft || !selected || !insideCut || mark === undefined || readOnly) return;
    if (kind === 'split' && (draft.shared || draft.clips.length >= MAX_MEDIA_PROJECT_CLIPS)) return;
    changeClips(draft.clips.flatMap(clip => {
      if (clip.id !== selected.id) return [clip];
      if (kind === 'in') return [{ ...clip, startMs: mark }];
      if (kind === 'out') return [{ ...clip, endMs: mark }];
      return [{ ...clip, endMs: mark }, { ...clip, id: newId('clip'), startMs: mark }];
    }));
  }
  function addMedia() {
    const asset = assetFor(mediaId);
    if (!draft || !asset || draft.clips.length >= MAX_MEDIA_PROJECT_CLIPS) return;
    const endMs = Math.max(1, Math.min(86_400_000, Math.round((asset.durationSeconds || 10) * 1000)));
    changeClips([...draft.clips, { id: newId('clip'), source: 'library', mediaId: asset.id, startMs: 0, endMs }]);
    setMediaId('');
  }
  const canPreview = (clip: MediaProjectClip) => Boolean(clipAsset(clip) && clipLength(clip));
  const clipTitle = (clip: MediaProjectClip) => clip.source === 'archive' ? clip.label : assetName(clipAsset(clip));
  function startPreview(index: number, sequence = false) {
    const clip = draft?.clips[index];
    if (!clip || !canPreview(clip)) return;
    setSourcePosition(undefined);
    setTransportPlaying(false);
    setPreview({ id: clip.id, sourceMs: clip.startMs, autoplay: true, sequence });
    requestAnimationFrame(() => {
      const target = window.matchMedia('(width < 64rem)').matches ? previewPanel.current : workstation.current;
      target?.scrollIntoView({ block: 'nearest' });
    });
  }
  function seekPreview(at: number) {
    const point = locateMontageFrame(segments, at);
    if (!point) return;
    setSourcePosition(point.sourceMs);
    setTransportPlaying(false);
    setPreview({ ...point, autoplay: false });
  }
  function finishClip() {
    const next = segments[playing + 1];
    if (preview?.sequence && next && canPreview(next.clip)) {
      setSourcePosition(undefined);
      setPreview({ id: next.clip.id, sourceMs: next.clip.startMs, autoplay: true, sequence: true });
    }
  }
  async function openShared(id: string) {
    const binding = shared?.binding;
    if (!binding || !shared.projectTimeline || busy || sharedBusy || !await canSwitch()) return;
    setSharedBusy(true); setSharedFailure(''); setFailedSharedId(undefined);
    try {
      activate(sharedDraft(await apiFetch<SharedMediaTimeline>(sharedPath(id, binding)), binding));
    } catch (error) {
      setSharedFailure(message(error));
      if (error instanceof ApiError && error.status === 422) setFailedSharedId(id);
    }
    finally { setSharedBusy(false); }
  }

  async function createShared(event: FormEvent) {
    event.preventDefault();
    const binding = shared?.binding;
    if (!newShared || !binding || !canCreateShared || busy || sharedBusy || refreshingShared || !await canSwitch()) return;
    setSharedBusy(true); setSharedFailure('');
    let created = false;
    try {
      const saved = await apiFetch<SharedMediaProject>(archiveApi + '/projects?binding=' + binding, { method: 'POST', json: newShared });
      created = true;
      setShared(current => current && { ...current, items: [saved, ...current.items.filter(item => item.id !== saved.id)] });
      setNewShared(undefined);
      activate(sharedDraft(await apiFetch<SharedMediaTimeline>(sharedPath(saved.id, binding)), binding));
    } catch (error) {
      if (created) setSharedFailure('أُنشئ المشروع، وتعذّر فتحه. ' + message(error));
      else if (error instanceof ApiError && error.code === 'PROJECT_ACCESS_CHANGED') {
        setNewShared(undefined); setShared(undefined); setSharedFailure(message(error));
      } else if (error instanceof ApiError && error.status === 403) {
        setSharedFailure('لم يُنشأ المشروع. يتطلب الإنشاء إذن كتابة المشاريع وحساب محرّر أو مدير في مَشهد.');
      } else setSharedFailure(message(error));
    }
    finally { setSharedBusy(false); }
  }

  const cardPanel = isClassic ? panel : 'min-w-0 space-y-4 rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5 shadow-2xs flex flex-col';

  return <div className="min-w-0 space-y-4">
    {isClassic ? (
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3">
        <h1 className="flex items-center gap-2 text-xl font-bold"><Film size={21} aria-hidden="true" />مشاريع المونتاج</h1>
        <button ref={privateCreate} type="button" className={primary} disabled={busy || sharedBusy} onClick={() => void edit({ id: newId('montage'), title: '', clips: [], version: 0 })}>
          <Plus size={16} aria-hidden="true" />مشروع خاص جديد
        </button>
      </header>
    ) : (
      <header className="workspace-heading">
        <div>
          <h1 className="flex items-center gap-2 text-xl sm:text-2xl font-bold text-slate-900 tracking-tight"><Film size={22} className="text-blue-600" aria-hidden="true" />مشاريع المونتاج</h1>
          <p className="text-xs text-slate-600 mt-1">إدارة مشاريع القص والمونتاج الخاصة بك ومشاريع الأرشيف المشتركة.</p>
        </div>
        <button ref={privateCreate} type="button" className="inline-flex min-h-11 sm:min-h-10 items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 px-4 text-xs font-bold text-white shadow-2xs transition-colors disabled:opacity-50" disabled={busy || sharedBusy} onClick={() => void edit({ id: newId('montage'), title: '', clips: [], version: 0 })}>
          <Plus size={16} aria-hidden="true" />مشروع خاص جديد
        </button>
      </header>
    )}
    {failure && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{failure}</p>}
    {notice && <p role="status" className="text-sm text-green-800">{notice}</p>}
    {incomingError && <p role="alert" className="text-sm text-rose-700">{incomingError}</p>}
    {incoming && <div className={panel}>
      <p className="wrap-anywhere">مقطع من الأرشيف <bdi className="font-bold">{incoming.label}</bdi></p>
      <div className="flex flex-wrap gap-2">
        {draft && <button type="button" className={button} disabled={busy || sharedBusy || readOnly || !!conflict?.latest || incomingDuplicate || draft.clips.length >= MAX_MEDIA_PROJECT_CLIPS}
          onClick={() => { changeClips([...draft.clips, incoming]); setIncoming(undefined); }}>إضافة إلى المشروع المفتوح</button>}
        {incomingDuplicate && <p className="text-sm">هذه المادة موجودة في المشروع المشترك.</p>}
        {!draft && <button type="button" className={primary} onClick={() => {
          void edit({ id: newId('montage'), title: '', clips: [incoming], version: 0 }); setIncoming(undefined);
        }}>بدء مشروع بهذا المقطع</button>}
      </div>
    </div>}
    <div className={'grid items-start gap-4 ' + (draft ? 'xl:grid-cols-[minmax(13rem,19rem)_minmax(0,1fr)]' : '')}>
      <div className={'min-w-0 space-y-3 ' + (draft ? '' : isClassic ? 'md:grid md:grid-cols-2 md:items-start md:gap-4 md:space-y-0' : 'md:grid md:grid-cols-2 md:items-stretch md:gap-4 md:space-y-0')}>
        {isClassic ? (
          <div className="min-w-0 space-y-2 md:col-span-2">
          <label className={label}>البحث في المشاريع الخاصة والمشتركة<input className={field} type="search" value={projectQuery} onChange={event => setProjectQuery(event.target.value)} /></label>
          {projectQuery && ![...items, ...(shared?.items ?? [])].some(item => matchesQuery(projectQuery, item.title)) && <p role="status">لا يوجد مشروع مطابق.</p>}
          </div>
        ) : (
          <div className="min-w-0 space-y-2 md:col-span-2">
            <label htmlFor="media-projects-search" className="sr-only">البحث في المشاريع الخاصة والمشتركة</label>
            <div className="relative min-w-0">
              <Search className="w-4 h-4 text-slate-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
              <input id="media-projects-search" className="w-full min-h-11 sm:min-h-10 ps-10 pe-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-500 focus-visible:ring-2 focus-visible:ring-blue-500 transition-colors" type="search" placeholder="ابحث في المشاريع الخاصة والمشتركة..." value={projectQuery} onChange={event => setProjectQuery(event.target.value)} />
            </div>
            {projectQuery && ![...items, ...(shared?.items ?? [])].some(item => matchesQuery(projectQuery, item.title)) && <p role="status" className="text-xs font-medium text-slate-600">لا يوجد مشروع مطابق.</p>}
          </div>
        )}
        <section aria-labelledby="private-projects" className={cardPanel}>
          <header className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 id="private-projects" className="font-bold text-slate-900">مشاريعي الخاصة</h2>
              {!isClassic && <span className="inline-flex items-center px-2 py-0.5 rounded-full text-2xs font-bold bg-slate-100 text-slate-700 border border-slate-200/80 font-mono tabular-nums">{items.length}</span>}
            </div>
            <button type="button" className={isClassic
              ? 'min-h-11 rounded-lg px-2 text-sm font-semibold text-blue-800 hover:bg-blue-50'
              : 'inline-flex min-h-11 sm:min-h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-3 text-xs font-bold text-blue-700 shadow-2xs transition-colors'} onClick={() => void loadLocal()}>
              {!isClassic && <RefreshCw size={14} aria-hidden="true" />}
              تحديث القائمة
            </button>
          </header>
          {items.length ? <ul className="space-y-2">{items.filter(item => matchesQuery(projectQuery, item.title)).map(item => <li key={item.id}>
            <button type="button" className={button + ' w-full justify-start text-start wrap-anywhere'} aria-pressed={draft?.id === item.id}
              aria-label={item.title} aria-describedby={`private-clip-count-${item.id}`} onClick={() => void edit({ id: item.id, title: item.title, clips: item.clips, version: item.version })}>
              <span className="min-w-0 flex-1 wrap-anywhere">{item.title}</span>
              <span id={`private-clip-count-${item.id}`} className="shrink-0 text-xs text-slate-600"><bdi>{item.clips.length}</bdi> مقطع</span>
            </button>
          </li>)}</ul> : isClassic ? (
            <p className="text-sm text-slate-600">لا توجد مشاريع خاصة محفوظة.</p>
          ) : (
            <div className="flex-1 flex items-center gap-2.5 py-2 sm:flex-col sm:justify-center sm:py-8 sm:text-center">
              <div className="size-10 shrink-0 sm:size-11 rounded-xl bg-slate-100 text-slate-500 border border-slate-200/80 grid place-items-center" aria-hidden="true">
                <Film className="w-5 h-5" />
              </div>
              <p className="text-sm text-slate-600">لا توجد مشاريع خاصة محفوظة.</p>
            </div>
          )}
        </section>
        <section aria-labelledby="archive-projects" className={cardPanel}>
          {isClassic ? (
            <h2 id="archive-projects" className="font-bold">مشاريع الأرشيف المشتركة</h2>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 md:min-h-9">
              <h2 id="archive-projects" className="font-bold text-slate-900">مشاريع الأرشيف المشتركة</h2>
              <span className="rounded-full bg-blue-50 text-blue-700 border border-blue-200/70 px-2.5 py-0.5 text-2xs font-mono font-bold">MediaDB</span>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {canCreateShared && !newShared && <button ref={sharedCreate} type="button" className={button} disabled={refreshingShared || sharedBusy || busy}
              onClick={() => setNewShared({ id: crypto.randomUUID(), title: '', description: '' })}>مشروع مشترك جديد</button>}
            <button type="button" className={button} disabled={refreshingShared || sharedBusy || busy} onClick={() => void loadShared()}>
              <RefreshCw size={15} aria-hidden="true" />{refreshingShared ? 'جارٍ التحقق…' : 'تحديث المشاريع والصلاحيات'}
            </button>
          </div>
          {newShared && <form className="space-y-2" onSubmit={createShared} aria-busy={sharedBusy}>
            <fieldset className="space-y-2" disabled={sharedBusy}>
              <label className={label}>اسم المشروع المشترك<input className={field} required maxLength={200} value={newShared.title}
                onChange={event => setNewShared({ ...newShared, title: event.target.value })} /></label>
              <label className={label}>وصف المشروع<textarea className={field} maxLength={2000} value={newShared.description}
                onChange={event => setNewShared({ ...newShared, description: event.target.value })} /></label>
            </fieldset>
            <FormSaveBar saving={sharedBusy} docked={false}>
              <button className={primary} disabled={sharedBusy || refreshingShared || !canCreateShared}>إنشاء وفتح المحرر</button>
              <button type="button" className={button} disabled={sharedBusy} onClick={() => void cancelShared()}>
                <X size={16} aria-hidden="true" />إلغاء
              </button>
            </FormSaveBar>
          </form>}
          {sharedFailure && <p role="alert" className="text-sm text-rose-700">{sharedFailure}</p>}
          {sharedFailure && failedSharedId && <div className="flex flex-wrap gap-2">
            <button type="button" className={button} onClick={() => void openShared(failedSharedId)}>إعادة المحاولة</button>
            {shared?.href && <a className={button} href={shared.href.replace(/\/$/, '') + '/' + encodeURIComponent(failedSharedId)}
              target="_blank" rel="noopener noreferrer">فتح هذا المشروع في الأرشيف</a>}
          </div>}
          {!!shared?.items.length && <ul className="space-y-2">{shared.items.filter(item => matchesQuery(projectQuery, item.title)).map(item => <li key={item.id}>
            <button type="button" className={button + ' w-full justify-start text-start wrap-anywhere'}
              aria-pressed={draft?.id === item.id} disabled={busy || sharedBusy || refreshingShared || !shared.projectTimeline}
              onClick={() => void openShared(item.id)}>{item.title}</button>
          </li>)}</ul>}
          {sharedBusy && <p role="status" className="text-sm">جارٍ فتح المشروع المشترك…</p>}
          {accessHint && <p className="flex items-start gap-2 text-sm leading-relaxed text-slate-600">
            <Lock size={15} className="mt-1 shrink-0" aria-hidden="true" />{accessHint}
          </p>}
        </section>
      </div>
      {sharedUnavailable && <section className={panel}>
        <p role="status">{refreshingShared ? 'جارٍ التحقق من إتاحة المشروع…' : 'تعذّر التحقق من صلاحية هذا المشروع. حدّث المشاريع والصلاحيات.'}</p>
        <button type="button" className={button} onClick={() => void cancelPrivate()}>إغلاق المحرر</button>
      </section>}
      {draft && !sharedUnavailable && <form className={panel + ' @container/montage-editor'} aria-label="محرر الخط الزمني" aria-busy={busy} onSubmit={save}
        onKeyDown={event => {
          if (readOnly || busy || sharedBusy || conflict?.latest || event.defaultPrevented || event.nativeEvent.isComposing || isEditingTarget(event.target)) return;
          if ((event.ctrlKey || event.metaKey) && !event.altKey && matchesShortcutKey(event, 'z')) {
            event.preventDefault();
            if (event.shiftKey) redo(); else undo();
          } else if (!event.ctrlKey && !event.metaKey && !event.altKey && insideCut) {
            const key = matchesShortcutKey(event, 'i') ? 'in' : matchesShortcutKey(event, 'o') ? 'out' : undefined;
            if (key) { event.preventDefault(); trimAtMonitor(key); }
          }
        }}>
        <h2 className="font-bold">{draft.shared ? 'مونتاج مشروع مشترك' : 'مونتاج مشروع خاص'}</h2>
        {draft.shared && !readOnly && conflict?.latest && <>
          <MontageReview baseline={baseline} local={draft} latest={conflict.latest} apply={merged => {
            activate(merged);
            setBaseline(JSON.stringify(conflict.latest));
            setNotice('طُبّق الدمج في المحرّر. راجع المقاطع قبل الحفظ.');
          }} />
          <button className={button} type="button" onClick={() => setConflict({})}>متابعة تعديل مسودتي</button>
        </>}
        {readOnly && <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 space-y-1 text-sm leading-6">
            <p role="status">{refreshingShared ? 'جارٍ التحقق من الصلاحيات…' : projectAccess?.lockedReason || 'هذا المشروع متاح للمعاينة فقط.'}</p>
            {!refreshingShared && !draftDirty && <p>يعرض مدار عدد المقاطع المتاحة ومدتها فقط. قد يضمّ الأصل مواد أخرى. حدّد نهاية القص في مَشهد ثم اضغط «تحديث المشاريع والصلاحيات».</p>}
          </div>
          {shared?.href && <a className={button} href={shared.href.replace(/\/$/, '') + '/' + encodeURIComponent(draft.id)}
            target="_blank" rel="noopener noreferrer">فتح المصدر في الأرشيف</a>}
        </div>}
        <fieldset disabled={busy || sharedBusy || !!conflict?.latest} className="min-w-0 space-y-4">
          <div className="flex min-w-0 flex-wrap items-end gap-2">
          <label className={label + ' flex-[1_1_15rem]'}>{draft.shared ? 'اسم المشروع المشترك' : 'اسم المشروع الخاص'}<input ref={privateTitle} readOnly={readOnly} className={field} required maxLength={200} value={draft.title}
            onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
          {shared?.binding && !readOnly && <button type="button" className={button}
            disabled={draft.clips.length >= MAX_MEDIA_PROJECT_CLIPS} onClick={() => setArchivePicker(true)}>
            <Plus size={16} aria-hidden="true" />إضافة مقطع من الأرشيف
          </button>}
          </div>
          {draft.shared && <label className={label}>وصف المشروع<textarea className={field} readOnly={readOnly} maxLength={2000}
            value={draft.shared.description} onChange={event => {
              if (draft.shared) setDraft({ ...draft, shared: { ...draft.shared, description: event.target.value } });
            }} /></label>}
          {!draft.shared && <details open={sourcesOpen} onToggle={event => setSourcesOpen(event.currentTarget.open)}
            className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 px-2">
            <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-semibold text-slate-800">مصادر المشروع</summary>
            <div className="grid min-w-0 items-end gap-2 border-t border-slate-200 py-2 @lg/montage-editor:grid-cols-[1fr_1fr_auto]">
            <label className={label}>البحث في ملفات المكتبة<input className={field} type="search" value={filter} onChange={event => setFilter(event.target.value)} /></label>
            <label className={label}>ملف الوسائط<select className={field} value={mediaId} onChange={event => setMediaId(event.target.value)}>
              <option value="">اختر ملف فيديو أو صوت</option>
              {playable.filter(asset => matchesQuery(filter, assetName(asset), asset.originalName) || asset.id === mediaId).map(asset =>
                <option key={asset.id} value={asset.id}>{assetName(asset)}</option>)}
            </select></label>
            <button type="button" className={button} disabled={!mediaId || draft.clips.length >= MAX_MEDIA_PROJECT_CLIPS} onClick={addMedia}>إضافة مقطع</button>
            </div>
          </details>}
          <div className="grid min-w-0 items-start gap-3 @4xl/montage-editor:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <div ref={workstation} className="min-w-0 space-y-2 scroll-mb-20 @4xl/montage-editor:sticky @4xl/montage-editor:top-[calc(var(--workspace-toolbar-height)+0.75rem)]">
            <section ref={previewPanel} aria-label="معاينة المونتاج"
              className="min-w-0 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <h3 className="font-bold">المعاينة</h3>
                {preview && selected && <div className="flex flex-wrap gap-1.5">
                  <button type="button" className={button} disabled={sourcePosition === undefined}
                    onClick={() => setPreview({ ...preview, sourceMs: rawPosition >= selected.endMs ? selected.startMs : rawPosition, autoplay: !transportPlaying })}>
                    {transportPlaying ? <><Pause size={14} aria-hidden="true" />إيقاف مؤقت</> : <><Play size={14} aria-hidden="true" />تشغيل المعاينة</>}
                  </button>
                  <button type="button" className={button} onClick={() => { setPreview(undefined); setSourcePosition(undefined); setTransportPlaying(false); }}>
                    <Square size={13} aria-hidden="true" />إيقاف المعاينة
                  </button>
                </div>}
              </div>
              {draft.shared && !readOnly && <p className="text-sm text-slate-700">
                التقسيم غير متاح في المشروع المشترك حاليًا. يمكنك قص المقطع وحفظه.
              </p>}
              {selectedAsset && selected && preview ? <>
                <div className="flex min-w-0 flex-wrap justify-between gap-1">
                  <p className="wrap-anywhere text-sm font-semibold">{assetName(selectedAsset)} · <bdi>{playing + 1}/{draft.clips.length}</bdi></p>
                  <p className="text-xs text-slate-700">موضع المصدر <bdi className="tabular-nums">{montageTimecode(rawPosition)}</bdi></p>
                </div>
                <MontagePreview key={selected.id} asset={selectedAsset} clip={selected} request={preview} onFrame={setSourcePosition} onTransport={setTransportPlaying} onEnd={finishClip} />
                {!readOnly && <div className="flex flex-wrap gap-1.5" role="group" aria-label="القص من المعاينة">
                  <button type="button" className={button} disabled={!insideCut} onClick={() => trimAtMonitor('in')} aria-keyshortcuts="I">تعيين نقطة الدخول</button>
                  <button type="button" className={button} disabled={!insideCut} onClick={() => trimAtMonitor('out')} aria-keyshortcuts="O">تعيين نقطة الخروج</button>
                  {!draft.shared && <button type="button" className={button} disabled={!insideCut || draft.clips.length >= MAX_MEDIA_PROJECT_CLIPS} onClick={() => trimAtMonitor('split')}>
                    <Scissors size={15} aria-hidden="true" />تقسيم عند المؤشر
                  </button>}
                </div>}
              </> : <p className="text-sm text-slate-700">{draft.clips.length ? 'اختر مقطعًا أو شغّل التسلسل.' :
                readOnly ? 'لم يُرجع مَشهد مقاطع قابلة للمعاينة.' : draft.shared ? 'أضف أول مقطع من الأرشيف.' : 'أضف أول مقطع من المكتبة أو الأرشيف.'}</p>}
            </section>
          <MontageTimeline segments={segments} position={position} activeId={preview?.id} readOnly={readOnly}
            canUndo={history.before.length > 0} canRedo={history.after.length > 0}
            titleFor={clipTitle} canPreview={canPreview} onSeek={seekPreview} onPlayClip={startPreview}
            onPlaySequence={() => startPreview(0, true)} onMove={dragClip} onUndo={undo} onRedo={redo} />
            </div>
          <ol className="min-w-0 divide-y divide-slate-200 rounded-lg border border-slate-200 empty:hidden @4xl/montage-editor:max-h-[min(47dvh,34rem)] @4xl/montage-editor:overflow-y-auto @4xl/montage-editor:overscroll-contain" aria-label="مقاطع الخط الزمني">{draft.clips.map((clip, index) => {
            const asset = clipAsset(clip);
            const change = (key: 'startMs' | 'endMs', value: string) =>
              changeClips(draft.clips.map(item => item === clip ? { ...item, [key]: Math.round(Number(value) * 1000) } : item));
            return <li key={clip.id} className={'space-y-2 p-2' + (playing === index ? ' bg-blue-50' : '')}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-start gap-2 text-sm">
                  <bdi className="shrink-0 rounded bg-blue-100 px-1.5 font-semibold tabular-nums text-blue-900">{index + 1}</bdi>
                  <div className="min-w-0 wrap-anywhere">
                    <strong>{clip.source === 'archive' ? clip.label : assetName(asset)}</strong>
                    <small className="block text-xs text-slate-700">{clip.source === 'archive' ? 'الأرشيف' : 'المكتبة'} · <bdi>{clipLength(clip) > 0 ? montageTimecode(clipLength(clip)) : 'راجع مدة القص'}</bdi></small>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1">
                  <button type="button" className={button} aria-label={'معاينة المقطع ' + (index + 1)} disabled={!canPreview(clip)}
                    onClick={() => startPreview(index)}><Play size={15} aria-hidden="true" /></button>
                  <button type="button" className={button} aria-label={'تقديم المقطع ' + (index + 1)} disabled={readOnly || !index} onClick={() => reorder(index, -1)}><ArrowUp size={15} aria-hidden="true" /></button>
                  <button type="button" className={button} aria-label={'تأخير المقطع ' + (index + 1)} disabled={readOnly || index === draft.clips.length - 1} onClick={() => reorder(index, 1)}><ArrowDown size={15} aria-hidden="true" /></button>
                  <button type="button" className={button} aria-label={'إزالة المقطع ' + (index + 1)} disabled={readOnly} onClick={() => changeClips(draft.clips.filter(item => item !== clip))}><Trash2 size={15} aria-hidden="true" /></button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className={label}>بداية المقطع {index + 1} بالثواني<input type="number" readOnly={readOnly} className={field} min="0" max="86400" step=".001" required value={clip.startMs / 1000} onChange={event => change('startMs', event.target.value)} /></label>
                <label className={label}>نهاية المقطع {index + 1} بالثواني<input type="number" readOnly={readOnly} className={field} min=".001" max="86400" step=".001" required value={clip.endMs / 1000} onChange={event => change('endMs', event.target.value)} /></label>
              </div>
            </li>;
          })}</ol>
          </div>
        </fieldset>
        <FormSaveBar saving={busy} status={draftDirty ? 'تعديلات بانتظار الحفظ' : undefined}>
          {!readOnly && (draft.shared && conflict
            ? !conflict.latest && <button type="button" className={primary} disabled={busy || sharedBusy} onClick={() => void loadShared()}>مقارنة مع نسخة الفريق</button>
            : <button className={primary} disabled={busy || sharedBusy}>حفظ المشروع</button>)}
          <button type="button" className={button} disabled={busy || sharedBusy} onClick={() => void cancelPrivate()}>
            <X size={16} aria-hidden="true" />{draft.shared || draft.version ? 'إغلاق المحرر' : 'إلغاء إنشاء المشروع'}
          </button>
          {!!draft.version && <button type="button" className={button + ' text-rose-700'} disabled={busy} onClick={() => void remove()}>حذف المشروع</button>}
        </FormSaveBar>
      </form>}
    </div>
    {archivePicker && draft && !readOnly && !conflict?.latest && <ArchiveProjectMediaPicker key={JSON.stringify([draft.id, draft.shared?.binding])} onClose={() => setArchivePicker(false)} onSelect={clips => {
      if (draft.clips.length + clips.length > MAX_MEDIA_PROJECT_CLIPS) throw new Error('تجاوز عدد المقتطفات الحد المسموح للمشروع.');
      if (draft.shared && clips.some(clip => clip.binding !== draft.shared!.binding)) throw new Error('تغيّر مصدر المشروع. أعد فتحه قبل إضافة المقاطع.');
      if (draft.shared && new Set([...draft.clips.map(item => item.mediaId), ...clips.map(clip => clip.id)]).size !== draft.clips.length + clips.length) throw new Error('يتكرر استخدام مادة في المشروع المشترك.');
      changeClips([...draft.clips, ...clips.map(clip => ({ id: newId('clip'), source: 'archive' as const, mediaId: clip.id,
        label: clip.title.slice(0, 300), binding: clip.binding, startMs: clip.startMs, endMs: clip.endMs }))]);
    }} />}
  </div>;
}
