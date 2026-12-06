import { ArrowDown, ArrowUp, Film, Play, Plus, Trash2, X } from 'lucide-react';
import { useLayoutEffect, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, apiFetch } from '../services/http';
import { confirmDialog } from '../services/dialogs';
import { newId } from '../shared/ids';
import { MAX_MEDIA_PROJECT_CLIPS, mediaProjectInputSchema, sharedMediaTimelineInput, type MediaProject, type MediaProjectClip, type SharedMediaProject, type SharedMediaTimeline } from '../shared/mediaProjects';
import { matchesQuery } from '../shared/search';
import type { MediaAsset } from '../types';
import { confirmUnsavedDiscard, useUnsavedChangesGuard } from '../hooks/useUnsavedChangesGuard';
import { FormSaveBar } from '../components/common/FormSaveBar';

import { ArchiveProjectMediaPicker } from '../components/archive/MediaArchive';

const localApi = '/api/v1/media-projects';
const archiveApi = '/api/v1/media-archive';
const button = 'inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-50';
const field = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
const label = 'grid min-w-0 gap-1 text-sm font-semibold';
const panel = 'min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4';
const message = (error: unknown) => error instanceof Error ? error.message : 'تعذّر تنفيذ الطلب.';
const assetName = (asset: MediaAsset | undefined) => asset?.title || asset?.fileName || 'ملف غير متاح';
const ms = (clip: MediaProjectClip) => clip.endMs - clip.startMs;
const timestamp = (value: number) => {
  const [minutes, remainder] = [Math.floor(value / 60_000), value % 60_000];
  return `${minutes}:${(remainder / 1000).toFixed(3).replace(/\.?0+$/, '').padStart(2, '0')}`;
};

interface SharedWorkspace { binding?: string | null; projects?: boolean; projectCreate?: boolean; projectTimeline?: boolean; items: SharedMediaProject[] }
type Draft = Omit<MediaProject, 'updatedAt'> & { shared?: {
  binding: string; revision: string; description: string; editable: boolean; lockedReason?: string;
} };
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
  const [projectQuery, setProjectQuery] = useState('');
  const [items, setItems] = useState<MediaProject[]>([]);
  const [draft, setDraft] = useState<Draft | undefined>(() => session.current?.ownerId === ownerId ? session.current.draft : undefined);
  const [baseline, setBaseline] = useState(() => session.current?.ownerId === ownerId ? session.current.baseline : '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [shared, setShared] = useState<SharedWorkspace>();
  const [sharedFailure, setSharedFailure] = useState('');
  const [sharedBusy, setSharedBusy] = useState(false);
  const [newShared, setNewShared] = useState<SharedMediaProject>();
  const [archivePicker, setArchivePicker] = useState(false);
  const [filter, setFilter] = useState('');
  const [mediaId, setMediaId] = useState('');
  const [playing, setPlaying] = useState<number>();
  const [playAll, setPlayAll] = useState(false);
  const [incoming, setIncoming] = useState<Extract<MediaProjectClip, { source: 'archive' }>>();
  const [incomingError, setIncomingError] = useState('');
  const privateCreate = useRef<HTMLButtonElement>(null);
  const sharedCreate = useRef<HTMLButtonElement>(null);
  const privateTitle = useRef<HTMLInputElement>(null);
  const playable = assets.filter(asset => !asset.deletedAt && ['VIDEO', 'AUDIO'].includes(asset.mediaType) && !!(asset.fileUrl || asset.url));
  const assetFor = (id: string) => playable.find(asset => asset.id === id);
  const clipAsset = (clip: MediaProjectClip): MediaAsset | undefined => {
    if (clip.source === 'library') return assetFor(clip.mediaId);
    if (!shared?.binding || clip.binding !== shared.binding) return;
    return { id: clip.mediaId, fileName: clip.label, tags: [],
      mediaType: /\.(mp3|wav|m4a|ogg|aac|flac)$/i.test(clip.label) ? 'AUDIO' : 'VIDEO',
      url: archiveApi + '/materials/' + encodeURIComponent(clip.mediaId) + '/stream?binding=' + clip.binding };
  };
  const selected = playing === undefined ? undefined : draft?.clips[playing];
  const selectedAsset = selected && clipAsset(selected);
  const incomingDuplicate = !!draft?.shared && draft.clips.some(clip => clip.mediaId === incoming?.mediaId);
  const readOnly = draft?.shared?.editable === false;
  const draftDirty = !!draft && baseline !== JSON.stringify(draft);
  const sharedDirty = !!(newShared?.title.trim() || newShared?.description.trim());
  useUnsavedChangesGuard(draftDirty || sharedDirty);
  useLayoutEffect(() => { session.current = { ownerId, draft, baseline }; }, [ownerId, draft, baseline, session]);
  const timelineDuration = draft?.clips.reduce((total, clip) => total + Math.max(0, ms(clip)), 0) ?? 0;

  async function loadLocal(signal?: AbortSignal) {
    setFailure('');
    try {
      const data = await apiFetch<{ items: MediaProject[] }>(localApi, { signal, cache: 'no-store' });
      if (!signal?.aborted) setItems(data.items);
    } catch (error) { if (!signal?.aborted) setFailure(message(error)); }
  }
  async function loadShared(signal?: AbortSignal) {
    setSharedFailure('');
    try {
      const workspace = await apiFetch<{ binding?: string | null }>(archiveApi + '/project-workspace', { signal });
      if (!workspace.binding) { if (!signal?.aborted) setShared({ ...workspace, items: [] }); return; }
      const caps = await apiFetch<{ projects?: boolean; projectCreate?: boolean; projectTimeline?: boolean }>(archiveApi + '/capabilities', { signal });
      const list = caps.projects ? await apiFetch<{ items: SharedMediaProject[] }>(archiveApi + '/projects?binding=' + workspace.binding, { signal }) : { items: [] };
      if (!signal?.aborted) setShared({ ...workspace, ...caps, items: list.items });
    } catch (error) { if (!signal?.aborted) setSharedFailure(message(error)); }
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
    setPlaying(undefined); setArchivePicker(false);
    setDraft(next); setBaseline(JSON.stringify(next));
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
    setDraft(undefined); setBaseline(''); setPlaying(undefined);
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
    if (!draft || busy || readOnly) return;
    if (draft.shared) { await saveShared(draft, draft.shared); return; }
    const input = mediaProjectInputSchema.safeParse({ title: draft.title, clips: draft.clips, version: draft.version });
    if (!input.success) { setFailure('أدخل عنوانًا وتأكد أن وقت نهاية كل مقطع بعد بدايته.'); return; }
    setBusy(true); setFailure(''); setNotice('');
    try {
      const saved = await apiFetch<MediaProject>(localApi + '/' + encodeURIComponent(draft.id), { method: 'PUT', json: input.data });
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
      if (error instanceof ApiError && error.code === 'PROJECT_VERSION_CONFLICT') {
        setFailure('تغيّر المشروع لدى زميل. بقيت تعديلاتك في المحرّر. احفظ ما تحتاجه منها قبل فتح أحدث نسخة.');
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
      setDraft(undefined); setBaseline(''); setPlaying(undefined); setNotice('حُذف المشروع.');
    } catch (error) { setFailure(message(error)); }
    finally { setBusy(false); }
  }
  function changeClips(next: MediaProjectClip[]) {
    if (!draft || readOnly) return;
    setPlaying(undefined);
    setDraft({ ...draft, clips: next });
  }
  function reorder(index: number, change: number) {
    if (!draft) return;
    const clips = [...draft.clips];
    const other = index + change;
    if (other < 0 || other >= clips.length) return;
    [clips[index], clips[other]] = [clips[other], clips[index]];
    changeClips(clips);
  }
  function addMedia() {
    const asset = assetFor(mediaId);
    if (!draft || !asset || draft.clips.length >= MAX_MEDIA_PROJECT_CLIPS) return;
    const endMs = Math.max(1, Math.min(86_400_000, Math.round((asset.durationSeconds || 10) * 1000)));
    changeClips([...draft.clips, { id: newId('clip'), source: 'library', mediaId: asset.id, startMs: 0, endMs }]);
    setMediaId('');
  }
  function finishClip() {
    if (playAll && playing !== undefined && draft && playing + 1 < draft.clips.length) setPlaying(playing + 1);
    else setPlaying(undefined);
  }
  async function openShared(id: string) {
    const binding = shared?.binding;
    if (!binding || !shared.projectTimeline || busy || sharedBusy || !await canSwitch()) return;
    setSharedBusy(true); setSharedFailure('');
    try {
      activate(sharedDraft(await apiFetch<SharedMediaTimeline>(sharedPath(id, binding)), binding));
    } catch (error) { setSharedFailure(message(error)); }
    finally { setSharedBusy(false); }
  }

  async function createShared(event: FormEvent) {
    event.preventDefault();
    const binding = shared?.binding;
    if (!newShared || !binding || !shared.projectCreate || !shared.projectTimeline || busy || sharedBusy || !await canSwitch()) return;
    setSharedBusy(true); setSharedFailure('');
    try {
      const saved = await apiFetch<SharedMediaProject>(archiveApi + '/projects?binding=' + binding, { method: 'POST', json: newShared });
      setShared(current => current && { ...current, items: [saved, ...current.items.filter(item => item.id !== saved.id)] });
      setNewShared(undefined);
      activate(sharedDraft(await apiFetch<SharedMediaTimeline>(sharedPath(saved.id, binding)), binding));
    } catch (error) { setSharedFailure(message(error)); }
    finally { setSharedBusy(false); }
  }

  return <div className="min-w-0 space-y-4">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3">
      <h1 className="flex items-center gap-2 text-xl font-bold"><Film size={21} aria-hidden="true" />مشاريع المونتاج</h1>
      <button ref={privateCreate} type="button" className={primary} disabled={busy || sharedBusy} onClick={() => void edit({ id: newId('montage'), title: '', clips: [], version: 0 })}>
        <Plus size={16} aria-hidden="true" />مشروع خاص جديد
      </button>
    </header>
    {failure && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{failure}</p>}
    {notice && <p role="status" className="text-sm text-green-800">{notice}</p>}
    {incomingError && <p role="alert" className="text-sm text-rose-700">{incomingError}</p>}
    {incoming && <div className={panel}>
      <p className="wrap-anywhere">مقطع من الأرشيف <bdi className="font-bold">{incoming.label}</bdi></p>
      <div className="flex flex-wrap gap-2">
        {draft && <button type="button" className={button} disabled={busy || sharedBusy || readOnly || incomingDuplicate || draft.clips.length >= MAX_MEDIA_PROJECT_CLIPS}
          onClick={() => { changeClips([...draft.clips, incoming]); setIncoming(undefined); }}>إضافة إلى المشروع المفتوح</button>}
        {incomingDuplicate && <p className="text-sm">هذه المادة موجودة في المشروع المشترك.</p>}
        {!draft && <button type="button" className={primary} onClick={() => {
          void edit({ id: newId('montage'), title: '', clips: [incoming], version: 0 }); setIncoming(undefined);
        }}>بدء مشروع بهذا المقطع</button>}
      </div>
    </div>}
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(16rem,1fr)_minmax(0,3fr)]">
      <div className="min-w-0 space-y-4">
        <label className={label}>البحث في المشاريع الخاصة والمشتركة<input className={field} type="search" value={projectQuery} onChange={event => setProjectQuery(event.target.value)} /></label>
        {projectQuery && ![...items, ...(shared?.items ?? [])].some(item => matchesQuery(projectQuery, item.title)) && <p role="status">لا يوجد مشروع مطابق.</p>}
        <section aria-labelledby="private-projects" className={panel}>
          <h2 id="private-projects" className="font-bold">مشاريعي الخاصة</h2>
          <button type="button" className={button} onClick={() => void loadLocal()}>تحديث القائمة</button>
          {items.length ? <ul className="space-y-2">{items.filter(item => matchesQuery(projectQuery, item.title)).map(item => <li key={item.id}>
            <button type="button" className={button + ' w-full justify-start text-start wrap-anywhere'} aria-pressed={draft?.id === item.id}
              onClick={() => void edit({ id: item.id, title: item.title, clips: item.clips, version: item.version })}>{item.title}</button>
          </li>)}</ul> : <p className="text-sm text-slate-600">لا توجد مشاريع خاصة محفوظة.</p>}
        </section>
        <section aria-labelledby="archive-projects" className={panel}>
          <h2 id="archive-projects" className="font-bold">مشاريع MediaDB</h2>
          {shared?.projectCreate && shared.projectTimeline && !newShared && <button ref={sharedCreate} type="button" className={button}
            onClick={() => setNewShared({ id: crypto.randomUUID(), title: '', description: '' })}>مشروع مشترك جديد</button>}
          {newShared && <form className="space-y-2" onSubmit={createShared} aria-busy={sharedBusy}>
            <fieldset className="space-y-2" disabled={sharedBusy}>
              <label className={label}>اسم المشروع المشترك<input className={field} required maxLength={200} value={newShared.title}
                onChange={event => setNewShared({ ...newShared, title: event.target.value })} /></label>
              <label className={label}>وصف المشروع<textarea className={field} maxLength={2000} value={newShared.description}
                onChange={event => setNewShared({ ...newShared, description: event.target.value })} /></label>
            </fieldset>
            <FormSaveBar saving={sharedBusy} docked={false}>
              <button className={primary} disabled={sharedBusy}>إنشاء وفتح المحرر</button>
              <button type="button" className={button} disabled={sharedBusy} onClick={() => void cancelShared()}>
                <X size={16} aria-hidden="true" />إلغاء
              </button>
            </FormSaveBar>
          </form>}
          {sharedFailure && <p role="alert" className="text-sm text-rose-700">{sharedFailure}</p>}
          {sharedFailure && <button type="button" className={button} onClick={() => void loadShared()}>إعادة المحاولة</button>}
          {!!shared?.items.length && <ul className="space-y-2">{shared.items.filter(item => matchesQuery(projectQuery, item.title)).map(item => <li key={item.id}>
            <button type="button" className={button + ' w-full justify-start text-start wrap-anywhere'}
              aria-pressed={draft?.id === item.id} disabled={busy || sharedBusy || !shared.projectTimeline}
              onClick={() => void openShared(item.id)}>{item.title}</button>
          </li>)}</ul>}
          {sharedBusy && <p role="status" className="text-sm">جارٍ فتح المشروع المشترك…</p>}
          {shared?.projects && !shared.projectTimeline && <p className="text-sm">يلزم تحديث ربط MediaDB لفتح محرّر المشاريع المشتركة داخل مدار.</p>}
          {shared && !shared.projectCreate && <p className="text-sm text-slate-600">يتطلب إنشاء مشروع مشترك صلاحية المشاريع في MediaDB.</p>}
        </section>
      </div>
      {draft && <form className={panel} aria-label="محرر الخط الزمني" aria-busy={busy} onSubmit={save}>
        <h2 className="font-bold">{draft.shared ? 'مونتاج مشروع مشترك' : 'مونتاج مشروع خاص'}</h2>
        {readOnly && <p role="status">{draft.shared?.lockedReason || 'هذا المشروع متاح للمعاينة فقط.'}</p>}
        <fieldset disabled={busy || sharedBusy} className="min-w-0 space-y-4">
          <label className={label}>{draft.shared ? 'اسم المشروع المشترك' : 'اسم المشروع الخاص'}<input ref={privateTitle} readOnly={readOnly} className={field} required maxLength={200} value={draft.title}
            onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
          {draft.shared && <label className={label}>وصف المشروع<textarea className={field} readOnly={readOnly} maxLength={2000}
            value={draft.shared.description} onChange={event => {
              if (draft.shared) setDraft({ ...draft, shared: { ...draft.shared, description: event.target.value } });
            }} /></label>}
          {shared?.binding && !readOnly && <button type="button" className={button}
            disabled={draft.clips.length >= MAX_MEDIA_PROJECT_CLIPS} onClick={() => setArchivePicker(true)}>
            <Plus size={16} aria-hidden="true" />إضافة مقطع من الأرشيف
          </button>}
          {!draft.shared && <div className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <label className={label}>البحث في ملفات المكتبة<input className={field} type="search" value={filter} onChange={event => setFilter(event.target.value)} /></label>
            <label className={label}>ملف الوسائط<select className={field} value={mediaId} onChange={event => setMediaId(event.target.value)}>
              <option value="">اختر ملف فيديو أو صوت</option>
              {playable.filter(asset => matchesQuery(filter, assetName(asset), asset.originalName) || asset.id === mediaId).map(asset =>
                <option key={asset.id} value={asset.id}>{assetName(asset)}</option>)}
            </select></label>
            <button type="button" className={button} disabled={!mediaId || draft.clips.length >= MAX_MEDIA_PROJECT_CLIPS} onClick={addMedia}>إضافة مقطع</button>
          </div>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-bold">الخط الزمني</h2>
            <p className="text-sm text-slate-700">المدة الإجمالية <bdi>{timestamp(timelineDuration)}</bdi></p>
            <button type="button" className={button} disabled={!draft.clips.length || draft.clips.some(clip => !clipAsset(clip) || ms(clip) <= 0)}
              onClick={() => { setPlayAll(true); setPlaying(0); }}><Play size={15} aria-hidden="true" />معاينة التسلسل</button>
          </div>
          {!!draft.clips.length && <div className="flex min-w-0 gap-0.5 overflow-hidden rounded-lg bg-slate-100 p-1" aria-hidden="true">
            {draft.clips.map((clip, index) => <div key={clip.id} className={'h-6 min-w-0 overflow-hidden rounded px-1 text-xs leading-6 ' +
              (playing === index ? 'bg-blue-700 text-white' : 'bg-blue-100 text-blue-900')}
              style={{ flex: Math.max(1, ms(clip)) + ' 1 0%' }}><bdi>{index + 1}</bdi></div>)}
          </div>}
          {selectedAsset && selected && playing !== undefined && <PreviewClip key={selected.id} asset={selectedAsset} clip={selected} onEnd={finishClip} />}
          {!draft.clips.length && <p className="text-sm text-slate-600">{readOnly ? 'لا توجد مقاطع في الخط الزمني.' : draft.shared ? 'أضف أول مقطع من الأرشيف.' : 'أضف أول مقطع من المكتبة أو الأرشيف.'}</p>}
          <ol className="space-y-2" aria-label="مقاطع الخط الزمني">{draft.clips.map((clip, index) => {
            const asset = clipAsset(clip);
            const change = (key: 'startMs' | 'endMs', value: string) =>
              changeClips(draft.clips.map(item => item === clip ? { ...item, [key]: Math.round(Number(value) * 1000) } : item));
            return <li key={clip.id} className="space-y-2 rounded-lg border border-slate-200 p-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 wrap-anywhere font-semibold">{clip.source === 'archive' ? clip.label : assetName(asset)}
                  {clip.source === 'archive' && <small className="block text-xs font-normal text-slate-600">MediaDB</small>}</span>
                <div className="flex flex-wrap gap-1">
                  <button type="button" className={button} aria-label={'معاينة المقطع ' + (index + 1)} disabled={!asset || ms(clip) <= 0}
                    onClick={() => { setPlayAll(false); setPlaying(index); }}><Play size={15} aria-hidden="true" /></button>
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
        </fieldset>
        <FormSaveBar saving={busy} status={draftDirty ? 'تعديلات بانتظار الحفظ' : undefined}>
          {!readOnly && <button className={primary} disabled={busy || sharedBusy}>حفظ المشروع</button>}
          <button type="button" className={button} disabled={busy || sharedBusy} onClick={() => void cancelPrivate()}>
            <X size={16} aria-hidden="true" />{draft.shared || draft.version ? 'إغلاق المحرر' : 'إلغاء إنشاء المشروع'}
          </button>
          {!!draft.version && <button type="button" className={button + ' text-rose-700'} disabled={busy} onClick={() => void remove()}>حذف المشروع</button>}
        </FormSaveBar>
      </form>}
    </div>
    {archivePicker && draft && <ArchiveProjectMediaPicker onClose={() => setArchivePicker(false)} onSelect={async clip => {
      if (draft.shared && clip.binding !== draft.shared.binding) throw new Error('تغيّر مصدر المشروع. أعد فتحه قبل إضافة المقاطع.');
      if (draft.shared && draft.clips.some(item => item.mediaId === clip.id)) throw new Error('هذه المادة موجودة في المشروع المشترك.');
      changeClips([...draft.clips, { id: newId('clip'), source: 'archive', mediaId: clip.id,
        label: clip.title.slice(0, 300), binding: clip.binding, startMs: clip.startMs, endMs: clip.endMs }]);
    }} />}
  </div>;
}

function PreviewClip({ asset, clip, onEnd }: { asset: MediaAsset; clip: MediaProjectClip; onEnd: () => void }) {
  const [error, setError] = useState('');
  const Element = asset.mediaType === 'AUDIO' ? 'audio' : 'video';
  return <div className="space-y-2">
    <Element controls playsInline className="max-h-[45vh] w-full rounded-lg bg-black" aria-label={assetName(asset)}
      src={asset.fileUrl || asset.url} preload="metadata" onError={() => setError('تعذّر تشغيل هذا الملف.')}
      onLoadedMetadata={event => {
        const media = event.currentTarget;
        if (Number.isFinite(media.duration) && (clip.startMs >= media.duration * 1000 || clip.endMs > media.duration * 1000 + 1)) {
          setError('راجع توقيت القص، فهو خارج مدة الملف.');
          return;
        }
        media.currentTime = clip.startMs / 1000;
        void media.play().catch(() => {});
      }}
      onPlay={event => { if (error) event.currentTarget.pause(); }}
      onTimeUpdate={event => { if (event.currentTarget.currentTime >= clip.endMs / 1000) { event.currentTarget.pause(); onEnd(); } }}
      onEnded={onEnd} />
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
  </div>;
}
