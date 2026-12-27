import { Archive, Captions, ChevronDown, Film, Folder, LockKeyhole, Play, RefreshCcw, X } from 'lucide-react';
import { reviewExcerpts, type ProjectExcerpt } from './reviewExcerpts';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { useUiStyle } from '../../hooks/useUiStyle';
import { AddMediaToProject } from '../media/AddMediaToProject';
import { confirmDialog } from '../../services/dialogs';
import { navigateTo } from '../../services/uiEvents';
import { archiveMediaKind, ArchiveImagePreview, ArchiveThumbnail, type ArchiveMedia } from './ArchiveMediaPreview';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArabicDateInput } from '../common/ArabicDateInput';
import { formatReadingTime } from '../../shared/dateFormat';
import { parseTranscriptCue, transcriptTimecode } from './archiveTranscriptCue';
import { ArchiveFocusLink } from './ArchiveFocusLink';
import { ArchiveAchievements } from './ArchiveAchievements';
import { ArchiveAssistantSource } from './ArchiveAssistantSource';
import { ArchiveSearch } from './ArchiveSearch';
import { createArchiveAttachmentRequests } from './archiveAttachmentPeek';
import { archiveSearchRequest, archiveSearchSample, mergeArchiveSearchSample, type ArchiveSearchMode } from './archiveSearchSupport';

const base = '/api/v1/media-archive';
const button = 'inline-flex max-w-full items-center justify-center gap-1.5 min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600';
const field = 'min-h-11 min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:ring-2 focus-visible:ring-blue-500';
const primary = 'inline-flex max-w-full items-center justify-center gap-1.5 min-h-11 rounded-lg bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60';
const encoded = encodeURIComponent;
const emptySample: string[][] = [];
const storageTypes = [
  { id: 'all', label: 'كل الأنواع' }, { id: 'folder', label: 'مجلدات' },
  { id: 'video', label: 'فيديو' }, { id: 'audio', label: 'صوت' },
  { id: 'image', label: 'صور' }, { id: 'other', label: 'ملفات أخرى' },
] as const;
const storageNameOrder = new Intl.Collator('ar', { numeric: true, sensitivity: 'base' });
type StorageType = typeof storageTypes[number]['id'];
type StorageOrder = 'provider' | 'name-asc' | 'name-desc';
type Target = 'news' | 'episodes' | 'tasks' | 'workFocus';
interface Material extends ArchiveMedia {
  materialId: string; title: string; state: string; canPlay: boolean; summary?: string; tags?: string[];
  matches?: { text: string; startMs: number | null }[];
}
interface Entry extends ArchiveMedia { id: string; kind: string; name: string; relativePath: string; material: Material | null; canPlay?: boolean }
interface Chosen extends ArchiveMedia { durationMs?: number; id: string; title: string; storage?: boolean; canPlay: boolean; startMs: number | null; endMs: number | null; streamPath?: string }
interface Attachment { id: string; startMs: number | null; endMs: number | null; removable?: boolean }
interface Capability {
  enabled: boolean; storage?: boolean; transcript?: boolean; play?: boolean; binding?: string; archiveAchievements?: boolean;
  reason?: 'local' | 'denied' | 'invalid' | 'disabled' | 'rate_limited';
}
interface Page { items: (Material | Entry)[]; nextCursor: string | null; total?: number; coverage?: string; checkedAt?: string }
interface Source { id: string; label: string }
interface Facets { categories: { id: string; label: string }[]; types: string[]; tags: string[] }

function isPlayableArchiveStream(item: ArchiveMedia, title: string): boolean {
  const kind = archiveMediaKind(item, title);
  return kind === 'video' || kind === 'audio';
}

function previewAvailability(item: ArchiveMedia, name: string, canPlay?: boolean): string {
  const kind = archiveMediaKind(item, name);
  if (kind === 'image') return item.canThumbnail === false ? 'تفاصيل فقط' : 'معاينة صورة';
  return canPlay ? 'متاح للتشغيل' : 'تفاصيل فقط';
}


async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(base + path, { ...options, headers: { 'X-NRCS-Client': 'web', 'Content-Type': 'application/json' } });
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    if (path === '/capabilities' && res.status === 403) return { enabled: false, reason: 'local' } as T;
    const { code } = await res.json().catch(() => ({}));
    if (code === 'STORAGE_UNAVAILABLE') throw new Error('تعذّر قراءة هذا المصدر. أعد المحاولة.');
    if (code === 'CURSOR_EXPIRED') throw new Error('انتهت صلاحية هذه الصفحة. ابدأ البحث مجددًا.');
    if (res.status === 403 || res.status === 404) throw new Error('المادة أو الإجراء غير متاح ضمن صلاحياتك.');
    if (code === 'ARCHIVE_SOURCE_CHANGED') throw new Error('تغيّر ربط الأرشيف. أعد البحث أو افتح المادة من جديد.');
    if (code === 'ATTACHMENT_LIMIT') throw new Error('بلغ هذا السجل الحد الأقصى للمرفقات.');
    if (res.status === 409) throw new Error('تغيّر هذا السجل. حدّث النتائج وأعد المحاولة.');
    throw new Error('تعذّر إكمال طلب الأرشيف. أعد المحاولة.');
  }
  return res.json() as Promise<T>;
}
const message = (error: unknown) => error instanceof Error ? error.message : 'تعذّر الوصول إلى الأرشيف.';
const pathFor = (item: Pick<Chosen, 'storage' | 'id'>) => (item.storage ? '/storage/files/' : '/materials/') + encoded(item.id);
const thumbnailFor = (item: ArchiveMedia, id: string, storage = false) =>
  item.canThumbnail === false ? undefined : base + pathFor({ id, storage }) + '/thumbnail';

function ClipPlayer({ item, onDuration }: { item: Chosen; onDuration?: (seconds: number) => void }) {
  const [failure, setFailure] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pendingCheck = useRef<AbortController | null>(null);
  const pendingStart = useRef<null | { media: HTMLMediaElement; seconds: number }>(null);
  const source = base + (item.streamPath ?? pathFor(item) + '/stream');
  useEffect(() => () => pendingCheck.current?.abort(), []);
  async function inspectFailure(code?: number) {
    pendingCheck.current?.abort();
    const controller = new AbortController();
    pendingCheck.current = controller;
    setFailure('جارٍ التحقق من توفر المقطع…');
    const response = await fetch(source, { method: 'HEAD', cache: 'no-store', signal: controller.signal }).catch(() => null);
    if (controller.signal.aborted) return;
    if (response?.status === 403) setFailure('لا تسمح صلاحيات الأرشيف بتشغيل هذه المادة.');
    else if (response?.status === 404) setFailure('لم يعد الملف متاحًا في مصدر الأرشيف.');
    else if (!response || response.status >= 500) setFailure('تعذّر الاتصال بمصدر الملف. أعد محاولة التشغيل.');
    else if (code === 3 || code === 4) setFailure('استجاب مصدر الملف، لكن المتصفح لم يتمكّن من تشغيل ترميزه.');
    else setFailure('توقّف تشغيل المادة. أعد المحاولة بعد التحقق من الاتصال.');
  }
  const audio = archiveMediaKind(item, item.title) === 'audio';
  const Player = audio ? 'audio' : 'video';
  return <div className="min-w-0 space-y-2">
    <Player key={JSON.stringify([attempt, source, item.startMs])} controls playsInline preload="metadata"
      onPointerDown={() => { pendingStart.current = null; }}
      onPlaying={() => { pendingStart.current = null; }}
      onKeyDown={() => { pendingStart.current = null; }}
      onCanPlay={event => {
        const pending = pendingStart.current;
        const media = event.currentTarget;
        if (!pending || pending.media !== media) return;
        // Windows WebKit can reset a metadata-time seek after canplay. Let the
        // native decoder settle once, and never reposition after user interaction.
        window.setTimeout(() => {
          if (!media.isConnected || pendingStart.current !== pending) return;
          pendingStart.current = null;
          if (media.paused && media.currentTime < 0.05 && pending.seconds > 0.05) media.currentTime = pending.seconds;
        }, 250);
      }}
      className={audio ? 'w-full min-w-0' : 'aspect-video max-h-[50vh] w-full rounded-lg bg-slate-950 object-contain'}
      aria-label={item.title} src={source} {...(!audio && !item.streamPath && { poster: thumbnailFor(item, item.id, item.storage) })}
      onLoadedMetadata={event => {
        const media = event.currentTarget;
        setLoaded(true);
        if (Number.isFinite(media.duration)) onDuration?.(media.duration);
        if (Number.isFinite(media.duration) && ((item.startMs !== null && item.startMs / 1000 >= media.duration) ||
          (item.endMs !== null && item.endMs / 1000 > media.duration))) {
          setFailure('توقيت المعاينة خارج مدة المقطع. عدّل حدود القص ثم أعد المعاينة.'); return;
        }
        if (item.startMs !== null) {
          pendingStart.current = { media, seconds: item.startMs / 1000 };
          media.currentTime = item.startMs / 1000;
        }
      }}
      onPlay={event => { if (failure) event.currentTarget.pause(); }}
      onTimeUpdate={event => { if (item.endMs !== null && event.currentTarget.currentTime >= item.endMs / 1000) event.currentTarget.pause(); }}
      onError={event => { void inspectFailure(event.currentTarget.error?.code); }} />
    {!loaded && !failure && <p role="status" className="text-sm text-slate-600">جارٍ تجهيز المعاينة…</p>}
    {failure && <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 p-3">
      <p role="status" className="text-sm text-slate-800">{failure}</p>
      <button type="button" className={button} onClick={() => {
        pendingCheck.current?.abort(); setFailure(''); setLoaded(false); setAttempt(value => value + 1);
      }}><RefreshCcw size={15} aria-hidden="true" />إعادة محاولة التشغيل</button>
    </div>}
  </div>;
}

type EditorialPreview = {
  expanded: boolean; generation: number;
  onFindLicensedCopy?: (title: string, type: 'IMAGE' | 'VIDEO') => void;
};

function Browser({ caps, attach, collect, overview, editorial }: {
  collect?: (item: Chosen) => void;
  caps: Capability; attach?: (item: Chosen) => Promise<void>; overview?: ReactNode; editorial?: EditorialPreview;
}) {
  const [mode, setMode] = useState<ArchiveSearchMode>('materials');
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [sample, setSample] = useState<{ scope: string; rows: string[][] }>();
  const [state, setState] = useState('all');
  const [category, setCategory] = useState('');
  const [tag, setTag] = useState('');
  const [type, setType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [limit, setLimit] = useState('24');
  const [sources, setSources] = useState<Source[]>([]);
  const [facets, setFacets] = useState<Facets>({ categories: [], tags: [], types: [] });
  const [source, setSource] = useState('');
  const [folders, setFolders] = useState<{ id: string; name: string }[]>([]);
  const [deep, setDeep] = useState(true);
  const [storageType, setStorageType] = useState<StorageType>('all');
  const [storageOrder, setStorageOrder] = useState<StorageOrder>('provider');
  const [results, setResults] = useState<{ key: string; page: Page } | null>(null);
  const [cursor, setCursor] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [detailNotice, setDetailNotice] = useState('');
  const [selection, setChosen] = useState<Chosen | null>(null);
  const [duration, setDuration] = useState<number>();
  const [previewRequest, setPreviewRequest] = useState(0);
  const [explicitPlayback, setExplicitPlayback] = useState('');
  const [previewRange, setPreviewRange] = useState<Pick<Chosen, 'startMs' | 'endMs'> | null>(null);
  const [detail, setDetail] = useState<Material | null>(null);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const preview = useRef<HTMLElement>(null);
  const previewTitle = useId();
  const previewId = previewTitle + '-panel';
  const previewOpener = useRef<HTMLButtonElement>(null);
  const heading = useId();
  const Title = attach || editorial ? 'h2' : 'h1';
  const canOpenProjects = RbacService.canOpenScreen(apiService.getCurrentUser(), 'media-projects');
  const playbackKey = editorial ? editorial.generation + ':' + previewRequest : '';
  const editorialPlaying = !!editorial?.expanded && explicitPlayback === playbackKey;
  const sourceLabel = mode === 'storage' ? sources.find(item => item.id === source)?.label || 'مصدر التخزين' : 'فهرس الأرشيف';

  const dateInvalid = mode === 'materials' && !!from && !!to && from > to;
  const filtersActive = mode !== 'storage' && (state !== 'all' || (mode === 'materials' && !!(category || tag || type || from || to)));
  const inputHint = mode === 'storage' ? 'اسم ملف أو مجلد' : mode === 'transcripts' ? 'عبارة من التفريغ' : 'عنوان المادة أو وسمها';
  const request = archiveSearchRequest({ mode, source, folder: folders.at(-1)?.id || '', deep, state, category, tag, type, from, to, limit }, query, cursor);
  const requestUrl = request.path + '?' + request.params;
  const userId = apiService.getCurrentUser()?.id || '';
  const recentScope = 'media-archive:' + (caps.binding || 'connected') + ':' + mode;
  const sampleScope = JSON.stringify([userId, caps.binding, request.scope]);
  const canSearch = !dateInvalid && (mode !== 'storage' || !!source) && (mode !== 'transcripts' || query.length >= 2);
  // Hide prior rows and their actions in the same render, even on a repeat of the same query.
  const resultKey = JSON.stringify([sampleScope, requestUrl, refresh]);
  const page = canSearch && results?.key === resultKey ? results.page : null;
  const chosen = page && !pending ? selection : null;
  const chosenKind = chosen ? archiveMediaKind(detail ?? chosen, chosen.title) : undefined;
  const chosenCanPlay = editorial
    ? caps.play === true && (chosen?.storage ? !!chosen.canPlay : detail?.canPlay === true)
    : detail?.canPlay ?? chosen?.canPlay;
  const canAttach = !saving && chosen?.canPlay && !chosen.storage && caps.play !== false &&
    detail?.canPlay && detail.materialId === chosen.id;
  const storageRows = mode === 'storage' ? (page?.items ?? []).filter((item): item is Entry => {
    if (!('kind' in item)) return false;
    const kind = item.kind === 'folder' ? 'folder' : archiveMediaKind(item.material ?? item, item.name);
    return storageType === 'all' || kind === storageType;
  }) : [];
  if (storageOrder !== 'provider') storageRows.sort((a, b) =>
    (storageOrder === 'name-asc' ? 1 : -1) * storageNameOrder.compare(a.name, b.name));
  const visibleItems = mode === 'storage' ? storageRows : page?.items ?? [];
  const storageViewChanged = storageType !== 'all' || storageOrder !== 'provider';
  const resultCount = !pending && !notice && page && !cursor
    ? page.total ?? (!page.nextCursor ? page.items.length : undefined)
    : undefined;
  useEffect(() => {
    const controller = new AbortController();
    api<Facets>('/facets', { signal: controller.signal }).then(setFacets).catch(() => {});
    if (caps.storage) api<{ items: Source[] }>('/storage/sources', { signal: controller.signal })
      .then(data => { setSources(data.items); setSource(data.items[0]?.id || ''); })
      .catch(error => { if (!controller.signal.aborted) setNotice(message(error)); });
    return () => controller.abort();
  }, [caps.storage]);
  useEffect(() => {
    setChosen(null); setResults(null); setNotice('');
    if (!canSearch) { setPending(false); return; }
    const controller = new AbortController();
    setPending(true);
    api<Page>(requestUrl, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setResults({ key: resultKey, page: result });
      const rows = archiveSearchSample(mode, result.items);
      setSample(previous => ({ scope: sampleScope,
        rows: mergeArchiveSearchSample(rows, previous?.scope === sampleScope ? previous.rows : emptySample) }));
    }).catch(error => {
      if (!controller.signal.aborted) { setSample(undefined); setNotice(message(error)); }
    }).finally(() => { if (!controller.signal.aborted) setPending(false); });
    return () => controller.abort();
  }, [requestUrl, sampleScope, canSearch, mode, resultKey]);
  useEffect(() => {
    setDetail(null); setDetailNotice('');
    if (!chosen) {
      setStart(''); setEnd(''); setDuration(undefined); setPreviewRange(null); setExplicitPlayback('');
      return;
    }
    if (chosen.storage) return;
    const controller = new AbortController();
    api<Material>(pathFor(chosen), { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setDetail(value);
    })
      .catch(error => { if (!controller.signal.aborted) setDetailNotice(message(error)); });
    return () => controller.abort();
  }, [chosen]);
  function first() { setCursor(''); setHistory([]); }
  function search(value: string) {
    first(); setInput(value); setQuery(value); setRefresh(revision => revision + 1);
  }
  function clearFilters() {
    first();
    setState('all');
    setCategory(''); setTag(''); setType('');
    setFrom(''); setTo('');
  }
  function browseFolder(path: typeof folders) {
    first();
    setFolders(path); setInput(''); setQuery(''); setChosen(null);
  }
  function open(item: Chosen, opener: HTMLButtonElement) {
    previewOpener.current = opener;
    setDetail(null);
    setChosen(item); setPreviewRequest(previous => previous + 1); setDuration(undefined); setPreviewRange(null); setStart(item.startMs == null ? '' : String(item.startMs / 1000)); setEnd('');
    requestAnimationFrame(() => preview.current?.focus());
  }
  function openMaterial(item: Material, opener: HTMLButtonElement, startMs: number | null = null) {
    open({ ...item, id: item.materialId, canPlay: item.canPlay, startMs, endMs: null }, opener);
  }
  function closePreview() {
    setChosen(null);
    if (previewOpener.current?.isConnected) previewOpener.current.focus();
  }
  function readRange() {
    const startMs = start === '' ? null : Math.round(Number(start) * 1000);
    const endMs = end === '' ? null : Math.round(Number(end) * 1000);
    if ((startMs !== null && (!Number.isSafeInteger(startMs) || startMs < 0)) ||
        (endMs !== null && (!Number.isSafeInteger(endMs) || endMs <= (startMs ?? 0)))) {
      setDetailNotice('أدخل نطاقًا زمنيًا صالحًا بالثواني. يجب أن تأتي النهاية بعد البداية.'); return null;
    }
    if (duration !== undefined && ((startMs !== null && startMs >= duration * 1000) || (endMs !== null && endMs > duration * 1000))) {
      setDetailNotice('وقت البداية أو النهاية خارج مدة المادة. عدّل التوقيت قبل المتابعة.'); return null;
    }
    setDetailNotice('');
    return { startMs, endMs };
  }
  async function save() {
    if (!chosen || !attach || !canAttach) return;
    const range = readRange();
    if (!range) return;
    setSaving(true);
    try { await attach({ ...chosen, ...range,
      durationMs: duration === undefined ? undefined : Math.floor(duration * 1000),
    }); }
    catch (error) { setDetailNotice(message(error)); }
    finally { setSaving(false); }
  }
  return <section aria-labelledby={heading} dir="rtl" className="@container min-w-0 space-y-4">
    <header className="flex min-w-0 items-start gap-3 border-b border-slate-200 pb-3">
      <Archive className="mt-1 shrink-0 text-blue-700" size={21} aria-hidden="true" />
      <div>
        <Title id={heading} className="text-xl font-bold text-slate-900">أرشيف الوسائط</Title>
        <p className="mt-1 text-sm text-slate-700">ابحث في مواد MediaDB أو تصفّح مصادر التخزين المتاحة لحسابك.</p>
      </div>
    </header>
    {overview}
    <fieldset className="min-w-0 space-y-4" disabled={saving} aria-busy={saving}>
    <div className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
      <div role="group" className="flex flex-wrap gap-2" aria-label="نطاق البحث">
        {([['materials', 'مواد الأرشيف'], ...(caps.storage ? [['storage', 'ملفات التخزين']] : []), ...(caps.transcript ? [['transcripts', 'داخل التفريغ']] : [])] as [ArchiveSearchMode, string][]).map(([id, label]) =>
          <button type="button" key={id} className={mode === id ? primary : button} aria-pressed={mode === id}
            onClick={() => { first(); setMode(id); setQuery(input.trim()); setChosen(null); }}>
            {id === 'storage' ? <Folder size={16} aria-hidden="true" /> : id === 'transcripts'
              ? <Captions size={16} aria-hidden="true" /> : <Film size={16} aria-hidden="true" />}{label}
          </button>)}
      </div>
      <ArchiveSearch key={JSON.stringify([userId, recentScope])} userId={userId} recentScope={recentScope} mode={mode}
        input={input} query={query} placeholder={inputHint} sample={sample?.scope === sampleScope && !dateInvalid ? sample.rows : emptySample}
        resultCount={resultCount} providerSpelling={mode === 'storage' && deep}
        onInput={setInput} onSearch={search} onClear={() => search('')} styles={{ field, button, primary }} />
      {mode !== 'storage' && <div className="grid min-w-0 grid-cols-2 items-end gap-2 border-t border-slate-200 pt-3 @xl:grid-cols-4 @4xl:grid-cols-6">
        <select aria-label="حالة المادة" className={field} value={state} onChange={e => { first(); setState(e.target.value); }}>
          <option value="all">كل الحالات</option><option value="active">نشطة</option><option value="archived">مؤرشفة</option>
        </select>
        {mode === 'materials' && <>
          <select aria-label="التصنيف" className={field} value={category} onChange={event => { first(); setCategory(event.target.value); }}>
            <option value="">التصنيف</option>{facets.categories.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          {([{ label: 'النوع', values: facets.types, value: type, set: setType }, { label: 'الوسم', values: facets.tags, value: tag, set: setTag }]).map(filter =>
            <select key={filter.label} aria-label={filter.label} className={field} value={filter.value} onChange={event => { first(); filter.set(event.target.value); }}>
              <option value="">{filter.label}</option>{filter.values.map(value => <option key={value}>{value}</option>)}
            </select>)}
          <label className="grid min-w-0 gap-1 text-sm">فُهرس من <ArabicDateInput aria-label="فُهرس من" className={field + ' w-full'} value={from} onChange={e => { first(); setFrom(e.target.value); }} /></label>
          <label className="grid min-w-0 gap-1 text-sm">إلى <ArabicDateInput aria-label="إلى" className={field + ' w-full'} value={to} onChange={e => { first(); setTo(e.target.value); }} /></label>
        </>}
      </div>}
      {filtersActive && <button type="button" className={button} onClick={clearFilters}><X size={16} aria-hidden="true" />مسح الفلاتر</button>}
      {dateInvalid && <p role="alert" className="text-sm text-rose-700">تاريخ النهاية يجب أن يساوي تاريخ البداية أو يأتي بعده.</p>}
      {mode === 'storage' && <div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
        <select aria-label="مصدر التخزين" className={field} value={source} onChange={e => { browseFolder([]); setSource(e.target.value); }}>
          {sources.map(value => <option key={value.id} value={value.id}>{value.label}</option>)}
        </select>
        {folders.length > 0 && <button type="button" className={button} onClick={() => browseFolder(folders.slice(0, -1))}>المجلد الأعلى</button>}
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={deep} onChange={e => { first(); setDeep(e.target.checked); }} /> مع المجلدات الفرعية عند البحث
        </label>
      </div>}
      {mode === 'storage' && !!source && <fieldset className="grid min-w-0 grid-cols-2 items-end gap-2 @xl:grid-cols-[minmax(0,12rem)_minmax(0,14rem)_auto]">
        <legend className="mb-1 text-sm font-semibold text-slate-800">عرض الصفحة الحالية</legend>
        <label className="grid min-w-0 gap-1 text-sm text-slate-800">نوع العنصر
          <select className={field} value={storageType} onChange={e => { setChosen(null); setStorageType(e.target.value as StorageType); }}>
            {storageTypes.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-sm text-slate-800">ترتيب الصفحة
          <select className={field} value={storageOrder} onChange={e => setStorageOrder(e.target.value as StorageOrder)}>
            <option value="provider">ترتيب المصدر</option>
            <option value="name-asc">الاسم تصاعديًا</option>
            <option value="name-desc">الاسم تنازليًا</option>
          </select>
        </label>
        {storageViewChanged && <button type="button" className={button + ' col-span-2 justify-self-start @xl:col-span-1'}
          onClick={() => { setChosen(null); setStorageType('all'); setStorageOrder('provider'); }}>
          <X size={16} aria-hidden="true" />إعادة ضبط عرض الملفات
        </button>}
      </fieldset>}
      {mode === 'storage' && folders.length > 0 && <nav aria-label="مسار المجلد الحالي">
        <ol className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <li><button type="button" className={button} onClick={() => browseFolder([])}>جذر المصدر</button></li>
          {folders.map((folder, index) => <li key={folder.id} className="min-w-0 max-w-full wrap-anywhere">
            {index === folders.length - 1 ? <span aria-current="location">{folder.name}</span> :
              <button type="button" className={button + ' wrap-anywhere'} onClick={() => browseFolder(folders.slice(0, index + 1))}>{folder.name}</button>}
          </li>)}
        </ol>
      </nav>}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 className="font-bold text-slate-900">{mode === 'storage' ? 'محتويات التخزين' : 'النتائج'}</h2>
      <p role="status" className="text-sm text-slate-700">
        {pending ? (mode === 'storage' && !query ? 'جارٍ تحميل المجلد…' : 'جارٍ البحث…') :
          page && (mode === 'storage' && storageType !== 'all' ? `عرض ${visibleItems.length} من ${page.items.length} في الصفحة` :
            typeof page.total === 'number' ? `عدد النتائج ${page.total}` : `${page.items.length} عنصرًا في الصفحة`)}
      </p>
      </div>
      {mode === 'materials' && <label className="flex flex-wrap items-center gap-2 text-sm text-slate-800">عدد النتائج في الصفحة
        <select className={field} value={limit} onChange={event => { first(); setLimit(event.target.value); }}>
          <option value="12">12</option><option value="24">24</option><option value="48">48</option>
        </select>
      </label>}
    </div>
    {notice && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{notice}
      <button type="button" className={button} onClick={() => { first(); setRefresh(value => value + 1); }}>
        <RefreshCcw size={15} aria-hidden="true" />إعادة المحاولة
      </button>
    </div>}
    {page?.coverage === 'provider_index' && <p className="text-sm">يعتمد البحث على فهرس التخزين. قد تتأخر الملفات الجديدة في الظهور.</p>}
    {page?.checkedAt && <div className="flex flex-wrap items-center gap-2 text-sm">
      <time dateTime={page.checkedAt}>آخر قراءة <bdi>{formatReadingTime(page.checkedAt)}</bdi></time>
      <button type="button" className={button} disabled={pending} onClick={() => setRefresh(value => value + 1)}><RefreshCcw size={15} aria-hidden="true" />تحديث النتائج</button>
    </div>}
    {page && !page.items.length && <p role="status">{page.nextCursor ? 'لا توجد نتائج في هذه الصفحة. تابع إلى الصفحة التالية.' : 'لا توجد نتائج مطابقة.'}</p>}
    {mode === 'storage' && !!page?.items.length && !visibleItems.length && <p role="status">
      لا توجد عناصر من النوع المحدد في هذه الصفحة.
    </p>}
    {mode === 'transcripts' && query.length < 2 && <p>أدخل حرفين على الأقل للبحث في التفريغ.</p>}
    <div className={'grid min-w-0 items-start gap-4' + (chosen && !!visibleItems.length ? ' @3xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] @7xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]' : '')}>
    <div className="min-w-0 space-y-2">
    {!!visibleItems.length && <ul aria-label="نتائج الأرشيف" className="min-w-0 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
      {visibleItems.map((item, index) => 'kind' in item ? <li key={item.id} className={'grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-3 py-2 @xl:flex' + (chosen?.id === item.id ? ' bg-blue-50' : '')}>
        {item.kind === 'folder' ? <span className="grid h-12 w-20 shrink-0 place-items-center rounded-md bg-slate-100 text-slate-500"><Folder size={20} aria-hidden="true" /></span> :
          <ArchiveThumbnail key={item.id} eager={index < 2} src={thumbnailFor(item.material ?? item, item.material?.materialId ?? item.id, !item.material)}
            kind={archiveMediaKind(item.material ?? item, item.name)} />}
        <span className="min-w-0 flex-1 wrap-anywhere font-semibold">{item.name}
          {item.relativePath !== item.name && <small className="block font-normal text-slate-600" dir="auto">{item.relativePath}</small>}
        </span>
        <div className="grid gap-0.5 text-xs text-slate-600">
          <span>{item.kind === 'folder' ? 'مجلد' : item.material ? 'مسجّل في الأرشيف' : 'غير مسجّل'}</span>
          {item.kind !== 'folder' && <span>{previewAvailability(item.material ?? item, item.name,
            item.material?.canPlay ?? Boolean(caps.play && (item.canPlay ?? isPlayableArchiveStream(item, item.name))))}</span>}
        </div>
        <button type="button" className={button + ' justify-self-end'}
          aria-expanded={item.kind === 'folder' ? undefined : chosen?.id === (item.material?.materialId ?? item.id)}
          aria-controls={chosen?.id === (item.material?.materialId ?? item.id) ? previewId : undefined} onClick={event => {
          if (item.kind === 'folder') browseFolder([...folders, item]);
          else if (item.material) openMaterial(item.material, event.currentTarget);
          else {
            const mediaKind = archiveMediaKind(item, item.name);
            const playable = isPlayableArchiveStream(item, item.name);
            open({ ...item, title: item.name, storage: true, mediaKind,
              canPlay: Boolean(caps.play && (item.canPlay ?? playable)), startMs: null, endMs: null }, event.currentTarget);
          }
        }}>{item.kind === 'folder' ? <><Folder size={15} aria-hidden="true" />فتح المجلد</> : <><Film size={15} aria-hidden="true" />معاينة</>}</button>
      </li> : <li key={item.materialId} className={'space-y-2 px-3 py-2' + (chosen?.id === item.materialId ? ' bg-blue-50' : '')}>
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 @xl:flex">
          <ArchiveThumbnail eager={index < 2} src={thumbnailFor(item, item.materialId)} kind={archiveMediaKind(item, item.title)} />
          <span className="min-w-0 flex-1 wrap-anywhere font-semibold">{item.title}</span>
          <div className="grid gap-0.5 text-xs text-slate-600">
            <span>{item.state === 'archived' ? 'مؤرشفة' : 'نشطة'}</span>
            <span>{previewAvailability(item, item.title, item.canPlay)}</span>
          </div>
          <button type="button" className={button + ' justify-self-end'} aria-expanded={chosen?.id === item.materialId}
            aria-controls={chosen?.id === item.materialId ? previewId : undefined} onClick={event => openMaterial(item, event.currentTarget)}>التفاصيل والمعاينة</button>
        </div>
        {item.matches?.map((match, i) => {
          const start = match.startMs != null && Number.isSafeInteger(match.startMs) && match.startMs >= 0 ? match.startMs : null;
          const time = start === null ? null : <bdi className="font-mono tabular-nums">{transcriptTimecode(start)}</bdi>;
          const active = chosen?.id === item.materialId && chosen.startMs === start;
          return <div key={i} className="space-y-1 rounded bg-slate-50 p-2">
            <p className="wrap-anywhere text-sm" dir="auto">{match.text}</p>
            {start === null ? <span className="text-sm text-slate-700">التوقيت غير متاح</span>
              : item.canPlay && caps.play !== false ? <button type="button" className={button}
                aria-expanded={active} aria-controls={active ? previewId : undefined}
                onClick={event => openMaterial(item, event.currentTarget, start)}>معاينة من {time}</button>
              : <div className="flex flex-wrap items-center gap-x-2 text-sm text-slate-700">
                <span>موضع النص: {time}</span>
                <span>التشغيل غير متاح لهذه المادة</span>
              </div>}
          </div>;
        })}
      </li>)}
    </ul>}
    {(history.length > 0 || page?.nextCursor) && <nav className="flex flex-wrap items-center gap-2" aria-label="صفحات نتائج الأرشيف">
      {history.length > 0 && <button type="button" className={button} onClick={() => { setCursor(history.at(-1) || ''); setHistory(history.slice(0, -1)); }}>الصفحة السابقة</button>}
      {(history.length > 0 || page?.nextCursor) && <span className="text-sm text-slate-700">صفحة {history.length + 1}</span>}
      {page?.nextCursor && <button type="button" className={button} onClick={() => { setHistory([...history, cursor]); setCursor(page.nextCursor || ''); }}>الصفحة التالية</button>}
    </nav>}
    </div>
    {chosen && <section id={previewId} ref={preview} aria-labelledby={previewTitle} tabIndex={-1}
      className={'min-w-0 scroll-mt-4 space-y-3 rounded-xl border border-slate-200 bg-white p-3 focus-visible:outline-2 focus-visible:outline-blue-600 sm:p-4' +
        (!attach && visibleItems.length ? ' @3xl:sticky @3xl:top-[calc(var(--workspace-toolbar-height)+0.75rem)] @3xl:max-h-[calc(100dvh-var(--workspace-toolbar-height)-2rem)] @3xl:overflow-y-auto' : '')}>
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-2">
        <div className="min-w-0">
          <h3 id={previewTitle} className="wrap-anywhere font-bold" dir="auto">{chosen.title}</h3>
          <p className="wrap-anywhere text-xs text-slate-600">{sourceLabel} · {previewAvailability(detail ?? chosen, chosen.title, chosenCanPlay)}</p>
        </div>
        <button type="button" className={button + ' size-11 shrink-0 p-0'} aria-label="إغلاق المعاينة" title="إغلاق المعاينة" onClick={closePreview}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      {detail?.summary && <p className="wrap-anywhere text-sm text-slate-700">{detail.summary}</p>}
      {editorial?.onFindLicensedCopy && (chosen.storage || detail) && (chosenKind === 'image' || chosenKind === 'video') &&
        <button type="button" className={button} onClick={() => editorial.onFindLicensedCopy?.(
          chosen.title, chosenKind === 'image' ? 'IMAGE' : 'VIDEO',
        )}>البحث عن نسخة في مكتبة المحطة</button>}
      {!chosen.storage && detail && <p className="text-sm">{detail.state === 'archived' ? 'مؤرشفة' : 'نشطة'}</p>}
      {chosenKind === 'image'
        ? (detail?.canThumbnail ?? chosen.canThumbnail) === false
          ? <p className="text-sm text-slate-700">لا تتوفر معاينة لهذه الصورة من مصدر التخزين.</p>
          : <ArchiveImagePreview key={chosen.id} title={chosen.title} src={base + pathFor(chosen) + '/thumbnail'} />
        : chosenCanPlay
          ? <>
            {editorial && <button type="button" className={button} aria-pressed={editorialPlaying}
              onClick={() => setExplicitPlayback(editorialPlaying ? '' : playbackKey)}>
              <Play size={15} aria-hidden="true" />{editorialPlaying ? 'إيقاف المعاينة' : chosenKind === 'audio' ? 'تحميل معاينة الصوت' : 'تحميل معاينة الفيديو'}
            </button>}
            {(!editorial || editorialPlaying) && <ClipPlayer key={previewRequest + ':' + chosen.id + ':' + (previewRange?.startMs ?? '') + ':' + (previewRange?.endMs ?? '')}
              item={{ ...chosen, mediaKind: detail?.mediaKind ?? chosen.mediaKind, ...previewRange }} onDuration={setDuration} />}
          </>
          : <div role="status" className="flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-800">
            {caps.play === false && <LockKeyhole size={16} className="mt-0.5 shrink-0" aria-hidden="true" />}
            <p>{chosenKind === 'other'
              ? 'لا تتوفر معاينة لهذه الصيغة في الأرشيف.'
              : caps.play === false
                ? 'حسابك يستطيع تصفّح الأرشيف. تشغيل الفيديو والصوت يتطلب صلاحية من مدير الأرشيف.'
                : 'مصدر التخزين لا يتيح تشغيل هذا الملف. قد تختلف الصلاحية أو الصيغة من ملف إلى آخر.'}</p>
          </div>}
      {!editorial && !attach && !chosen.storage && detail && (chosen.canPlay || chosenCanPlay && canOpenProjects && caps.binding) && (
        <div role="group" aria-label="إجراءات مادة الأرشيف" className="flex min-w-0 flex-wrap items-start gap-2 border-t border-slate-200 pt-2 [&>div:has(form)]:basis-full">
          {canOpenProjects && chosenCanPlay && caps.binding && <>
            {chosenKind !== 'image' && <AddMediaToProject key={'private-project:' + chosen.id}
              source={{ source: 'archive', mediaId: chosen.id, label: chosen.title.slice(0, 300), binding: caps.binding }}
              durationSeconds={duration === undefined && chosen.durationMs !== undefined ? chosen.durationMs / 1000 : duration}
              startAtMs={chosen.startMs ?? undefined} actionLabel="إلحاق بمشروع خاص" />}
            <button type="button" className={button}
              onClick={() => navigateTo.emit('/media-projects/' + encoded('archive:' + caps.binding + ':' + chosen.id))}>
              <Film size={15} aria-hidden="true" />فتح في مساحة المونتاج
            </button>
          </>}
          {chosen.canPlay && <ArchiveFocusLink key={'focus:' + chosen.id} materialId={chosen.id} />}
        </div>
      )}
      {attach && chosen.canPlay && !chosen.storage && <div className="@container min-w-0 space-y-2">
        <div className="grid min-w-0 gap-2 @sm:grid-cols-2">
          <label className="grid min-w-0 gap-1 text-sm">البداية بالثواني<input className={field + ' w-full tabular-nums'} dir="ltr" type="number" min="0" step=".001" value={start} onChange={e => setStart(e.target.value)} /></label>
          <label className="grid min-w-0 gap-1 text-sm">النهاية بالثواني<input className={field + ' w-full tabular-nums'} dir="ltr" type="number" min="0" step=".001" value={end} onChange={e => setEnd(e.target.value)} /></label>
        </div>
        <div className="grid min-w-0 gap-2 @xs:grid-cols-2">
          <button type="button" className={button} disabled={saving} onClick={() => {
            const range = readRange();
            if (range) setPreviewRange(range);
          }}><Play size={15} aria-hidden="true" />معاينة التوقيت</button>
          <button type="button" className={primary} disabled={!canAttach} onClick={() => void save()}>{saving ? 'جارٍ الحفظ…' : 'إرفاق المادة'}</button>
          {collect && <button type="button" className={button + ' @xs:col-span-2'} disabled={!canAttach} onClick={() => {
            if (!canAttach) return;
            const range = readRange();
            if (!range) return;
            const endMs = range.endMs ?? (duration && Math.floor(duration * 1000));
            if (!endMs) return setDetailNotice('حدّد نهاية المقتطف قبل إضافته.');
            collect({ ...chosen, ...range, endMs });
          }}>إضافة إلى قائمة المقتطفات</button>}
        </div>
      </div>}
      {detailNotice && <p role="alert" className="text-sm text-rose-700">{detailNotice}</p>}
    </section>}
    </div>
    </fieldset>
  </section>;
}

function ArchiveAccessNotice({ caps, retry }: { caps: Capability; retry: () => void }) {
  const [title, guidance] = {
    local: ['تعذّر فتح الوسائط في مدار', 'اطلب من مسؤول مدار التحقق من إذن «استعراض مكتبة الوسائط» وإتاحة الوحدة لمحطتك.'],
    denied: ['لم يسمح مَشهد بالوصول إلى الأرشيف لهذا الحساب', 'أرسل معرّفك إلى مسؤول مَشهد للتحقق من ربطه بحساب نشط وصلاحية القراءة والمصادر المسموح بها.'],
    invalid: ['تعذّر توثيق الاتصال بمَشهد', 'اطلب من مسؤول النظام مراجعة إعدادات الربط ومفتاح التوقيع.'],
    disabled: ['خدمة الربط غير متاحة على عنوان الأرشيف', 'اطلب من مسؤول النظام التحقق من عنوان مَشهد وتفعيل خدمة الربط.'],
    rate_limited: ['طلبات كثيرة إلى الأرشيف', 'انتظر قليلًا ثم أعد الفحص.'],
    missing: ['لم يكتمل إعداد الأرشيف', 'اطلب من مسؤول النظام إكمال ربط مَشهد في إعدادات مدار.'],
  }[caps.reason ?? 'missing'];
  const userId = caps.reason === 'denied' && apiService.getCurrentUser()?.id;
  return <section role="status" className="mx-auto max-w-xl space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
    <h2 className="flex items-center gap-2 font-bold text-slate-900">
      <Archive size={20} className="shrink-0 text-blue-700" aria-hidden="true" />{title}
    </h2>
    <p className="text-sm leading-relaxed text-slate-700">{guidance}</p>
    {userId && <label className="block text-sm text-slate-700">معرّف حسابي في مدار
      <input className={field + ' mt-1 block w-full'} dir="ltr" readOnly value={userId} onFocus={event => event.currentTarget.select()} />
    </label>}
    <button type="button" className={button} onClick={retry}>
      <RefreshCcw size={16} aria-hidden="true" />إعادة فحص الوصول
    </button>
  </section>;
}

function useArchive() {
  const [caps, setCaps] = useState<Capability | null>(null);
  const [notice, setNotice] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(15_000);
    api<Capability>('/capabilities', { cache: 'no-store', signal: AbortSignal.any([controller.signal, deadline]) }).then(data => {
      if (controller.signal.aborted) return;
      if (!data || typeof data.enabled !== 'boolean') setNotice('أعاد الأرشيف حالة غير صالحة.');
      else setCaps(data);
    }).catch(error => {
      if (!controller.signal.aborted) setNotice(deadline.aborted ? 'انتهت مهلة الاتصال بالأرشيف.' : message(error));
    });
    return () => controller.abort();
  }, [retry]);
  return { caps, notice, retry: () => { setCaps(null); setNotice(''); setRetry(value => value + 1); } };
}

function BoundPreview({ id, binding, onClose, startMs = null }: {
  id: string; binding: string; onClose: () => void; startMs?: number | null;
}) {
  const [material, setMaterial] = useState<Material | null>(null);
  const [notice, setNotice] = useState('');
  const basePath = '/materials/' + encoded(id);
  const bound = '?' + new URLSearchParams({ binding });
  useEffect(() => {
    const controller = new AbortController();
    api<Material>(basePath + bound, { signal: controller.signal }).then(value => {
      if (controller.signal.aborted) return;
      if (!value || value.materialId !== id) throw new Error('تعذّر التحقق من بيانات المادة.');
      setMaterial(value);
    }).catch(error => { if (!controller.signal.aborted) setNotice(message(error)); });
    return () => controller.abort();
  }, [basePath, bound, id]);
  return <section aria-label={startMs === null ? 'معاينة مادة من سجل الإنجاز' : 'معاينة مرجع التفريغ'} className="space-y-2 rounded border border-slate-200 p-2">
    <button type="button" className={button} onClick={onClose}>{startMs === null ? 'إغلاق معاينة الإنجاز' : 'العودة إلى الأرشيف'}</button>
    {startMs !== null && material && <header>
      <h2 className="font-bold wrap-anywhere" dir="auto">{material.title}</h2>
      <p className="text-sm text-slate-700">مشهد · موضع التفريغ <bdi>{transcriptTimecode(startMs)}</bdi></p>
    </header>}
    {notice ? <p role="alert">{notice}</p> : !material ? <p role="status">جارٍ تجهيز المعاينة…</p>
      : material.canPlay === true && isPlayableArchiveStream(material, material.title) ? <ClipPlayer
        item={{ ...material, id, startMs, endMs: null, streamPath: basePath + '/stream' + bound }} />
      : <p>لا يتوفر تشغيل لهذه المادة.</p>}
  </section>;
}

export function ArchiveEditorialBrowser(editorial: EditorialPreview) {
  const { caps, notice, retry } = useArchive();
  if (caps?.enabled) return <Browser caps={caps} editorial={editorial} />;
  if (notice) return <div role="alert" className="space-y-2">
    <p>{notice}</p>
    <button type="button" className={button} onClick={retry}>إعادة الاتصال</button>
  </div>;
  return caps ? <ArchiveAccessNotice caps={caps} retry={retry} /> : <p role="status">جارٍ الاتصال بالأرشيف…</p>;
}

export function ArchivePage({ address, onClose }: { address?: string | null; onClose: () => void }) {
  const { caps, notice, retry } = useArchive();
  const { isClassic } = useUiStyle();
  if (caps?.enabled && address) {
    const cue = parseTranscriptCue(address);
    if (!cue || cue.binding !== caps.binding || !caps.play || !caps.transcript) {
      return <section className="space-y-2">
        <p role="alert">{!cue ? 'رابط المقطع غير صالح.' : cue.binding !== caps.binding
          ? 'تغيّر ربط الأرشيف. ابحث عن المادة مجددًا.' : 'يتطلب فتح المقطع صلاحية التفريغ والتشغيل.'}</p>
        <button type="button" className={button} onClick={onClose}>العودة إلى الأرشيف</button>
      </section>;
    }
    return <BoundPreview key={address} {...cue} onClose={onClose} />;
  }
  if (caps?.enabled) return <Browser caps={caps} overview={
    <ArchiveAchievements key={JSON.stringify([apiService.getCurrentUser().id, caps.binding, caps.archiveAchievements])}
      capability={caps.archiveAchievements}
      renderPreview={caps.play && caps.binding ? (row, onClose) => <BoundPreview key={row.materialId}
        id={row.materialId} binding={caps.binding!} onClose={onClose} /> : undefined} />
  } />;
  if (isClassic) {
    return <div className="space-y-3">
      <h1 className="text-xl font-bold text-slate-900">أرشيف الوسائط</h1>
      {notice ? <section role="alert" className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="font-bold">تعذّر الاتصال بالأرشيف</h2>
        <p className="text-sm text-slate-700">{notice}</p>
        <button type="button" className={button} onClick={retry}>إعادة الاتصال</button>
      </section> : !caps ? <p role="status">جارٍ الاتصال بالأرشيف…</p> : <ArchiveAccessNotice caps={caps} retry={retry} />}
    </div>;
  }
  return <div className="space-y-5">
    <header className="workspace-heading">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">أرشيف الوسائط</h1>
        <p className="text-xs text-slate-600 mt-1 text-pretty">الوصول إلى أرشيف الوسائط المركزي ومواده المعتمدة وفق صلاحيات الحساب.</p>
      </div>
    </header>
    {notice ? <section role="alert" className="space-y-2.5 rounded-2xl border border-slate-200/90 bg-white p-6 shadow-2xs">
      <h2 className="font-bold text-slate-900">تعذّر الاتصال بالأرشيف</h2>
      <p className="text-sm text-slate-700">{notice}</p>
      <button type="button" className={button + ' rounded-xl'} onClick={retry}>إعادة الاتصال</button>
    </section> : !caps ? (
      <div className="rounded-2xl border border-slate-200/90 bg-white p-10 text-center shadow-2xs">
        <p role="status" className="text-sm font-medium text-slate-600">جارٍ الاتصال بالأرشيف…</p>
      </div>
    ) : <ArchiveAccessNotice caps={caps} retry={retry} />}
  </div>;
}

export function ArchiveProjectMediaPicker({ onSelect, onClose }: {
  onSelect: (clips: ProjectExcerpt[]) => void;
  onClose: () => void;
}) {
  const { caps, notice, retry } = useArchive();
  const dialog = useRef<HTMLDialogElement>(null);
  const [basket, setBasket] = useState<ProjectExcerpt[]>([]);
  const [checking, setChecking] = useState(false);
  const [feedback, setFeedback] = useState('');
  const deliver = async (clips: ProjectExcerpt[]) => {
    if (checking) return;
    setChecking(true);
    setFeedback('');
    try {
      const { allowed, rejected } = await reviewExcerpts(clips, caps?.binding, async clip => {
        if (!dialog.current?.open) throw new Error();
        return api<Material>(pathFor(clip) + '?' + new URLSearchParams({ binding: clip.binding }), { cache: 'no-store' });
      });
      if (!dialog.current?.open) return;
      if (allowed.length) onSelect(allowed);
      if (rejected.length) {
        setBasket(rejected);
        setFeedback(`أُضيف ${allowed.length} إلى المشروع. تعذّر التحقق من إتاحة: ${rejected.map(item => item.title).join('، ')}`);
      } else onClose();
    } catch (error) { setFeedback(message(error)); }
    finally { setChecking(false); }
  };
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} aria-label="اختيار مقطع من الأرشيف" dir="rtl"
    className="m-auto max-h-[90dvh] w-[min(95vw,60rem)] overflow-auto rounded-xl bg-white p-4 text-slate-900 backdrop:bg-slate-950/60"
    onClose={onClose}>
    <button type="button" className={button + ' mb-3'} onClick={onClose}>إغلاق اختيار المقاطع</button>
    {notice && <div role="alert" className="mb-3 flex flex-wrap gap-2">
      <p>{notice}</p><button type="button" className={button} onClick={retry}>إعادة الاتصال</button>
    </div>}
    {!caps && !notice && <p role="status">جارٍ الاتصال بأرشيف الوسائط…</p>}
    {feedback && <p role="status">{feedback}</p>}
    {basket.length > 0 && <section aria-label="قائمة المقتطفات" className="mb-3 rounded-lg border p-3">
      <ul>{basket.map((item, i) => <li key={i} className="flex flex-wrap items-center gap-2">
        {item.title} <bdi>{transcriptTimecode(item.startMs)} – {transcriptTimecode(item.endMs)}</bdi>
        <button type="button" className={button} disabled={checking} onClick={() => setBasket(old => old.filter(row => row !== item))}>إزالة المقتطف</button>
      </li>)}</ul>
      <button type="button" className={primary} disabled={checking} onClick={() => void deliver(basket)}>
        {checking ? 'جارٍ التحقق…' : `إضافة المتاح إلى المشروع (${basket.length})`}
      </button>
    </section>}
    {caps?.enabled && caps.binding ? <Browser caps={caps} collect={item => {
      if (checking) return;
      const clip = { id: item.id, title: item.title, binding: caps.binding!, startMs: item.startMs ?? 0, endMs: item.endMs! };
      if (basket.some(row => row.id === clip.id && row.startMs === clip.startMs && row.endMs === clip.endMs)) return;
      setBasket(old => [...old, clip]);
      setFeedback('أُضيف المقتطف إلى القائمة. يمكنك متابعة البحث في الصفحات الأخرى.');
    }} attach={async item => {
      const endMs = item.endMs ?? item.durationMs;
      if (!endMs) throw new Error('حدّد نهاية المقطع بالثواني، أو انتظر تحميل مدة المادة.');
      if (basket.length) throw new Error('أضف المقتطف إلى القائمة أولًا، ثم أرسل القائمة إلى المشروع.');
      await deliver([{ id: item.id, title: item.title, binding: caps.binding!,
        startMs: item.startMs ?? 0, endMs }]);
    }} /> : caps && (caps.enabled ? <p>أرشيف الوسائط غير متاح للإضافة.</p> : <ArchiveAccessNotice caps={caps} retry={retry} />)}
  </dialog>;
}

type AttachmentPeek =
  | { item: Attachment; state: 'loading' }
  | { item: Attachment; state: 'ready'; file: Material }
  | { item: Attachment; state: 'failed'; message: string };

export function ArchiveAttachments({ type, recordId }: { type: Target; recordId: string }) {
  const userId = apiService.getCurrentUser()?.id || '';
  return <AttachmentSection key={JSON.stringify([userId, type, recordId])} type={type} recordId={recordId} />;
}

function AttachmentSection({ type, recordId }: { type: Target; recordId: string }) {
  const { caps } = useArchive();
  const [items, setItems] = useState<Attachment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [expanded, setExpanded] = useState<boolean>();
  const sectionId = useId();
  const [editable, setEditable] = useState(false);
  const [notice, setNotice] = useState('');
  const [peek, setPeek] = useState<AttachmentPeek | null>(null);
  const [requests] = useState(createArchiveAttachmentRequests);
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const preview = useRef<HTMLElement>(null);
  const previewOpener = useRef<{ id: string; element: HTMLButtonElement }>(null);
  const previewId = useId();
  const [open, setOpen] = useState(false);
  const path = '/attachments/' + type + '/' + encoded(recordId);
  const previewedId = peek?.item.id;
  useEffect(() => () => requests.cancel(), [requests]);
  useEffect(() => { if (previewedId) preview.current?.focus(); }, [previewedId]);
  useEffect(() => {
    if (!caps?.enabled) return;
    const controller = new AbortController();
    api<{ items: Attachment[]; editable: boolean }>(path, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setItems(data.items); setEditable(data.editable); setLoaded(true);
    }).catch(error => { if (!controller.signal.aborted) setNotice(message(error)); });
    return () => controller.abort();
  }, [caps, path]);
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else if (dialog.current?.open) dialog.current.close();
  }, [open]);
  if (!caps?.enabled) return null;

  const closePeek = () => {
    requests.cancel();
    setPeek(null);
    if (previewOpener.current?.element.isConnected) previewOpener.current.element.focus();
    previewOpener.current = null;
  };
  async function openPeek(item: Attachment, opener: HTMLButtonElement) {
    if (item.id === previewedId) { closePeek(); return; }
    const request = requests.begin();
    previewOpener.current = { id: item.id, element: opener };
    setPeek({ item, state: 'loading' });
    try {
      const file = await api<Material>(path + '/' + encoded(item.id), { cache: 'no-store', signal: request.signal });
      if (!requests.isCurrent(request)) return;
      if (!file || typeof file.materialId !== 'string' || typeof file.title !== 'string') throw new Error('تعذّر قراءة تفاصيل المرفق.');
      setPeek({ item, state: 'ready', file });
    } catch (error) {
      if (requests.isCurrent(request)) setPeek({ item, state: 'failed', message: message(error) });
    }
  }
  const streamPath = peek && path + '/' + encoded(peek.item.id) + '/stream';
  const playable = peek?.state === 'ready' && peek.file.canPlay === true && caps.play !== false;
  const episode = type === 'episodes';
  const visible = !episode || (expanded ?? items.length > 0);
  return <section className={episode ? 'rounded-xl border border-slate-200 bg-white px-3' : 'my-3 space-y-2 rounded-xl border border-slate-200 p-3'} aria-label="مرفقات الأرشيف">
    {episode && <h3>
      <button type="button" aria-expanded={visible} aria-controls={sectionId} className="flex min-h-11 w-full items-center gap-2 text-start text-sm font-bold text-slate-900 hover:text-blue-700"
        onClick={() => { if (visible && peek) { requests.cancel(); setPeek(null); previewOpener.current = null; } setExpanded(!visible); }}>
        <Archive size={16} aria-hidden="true" /> مرفقات الأرشيف
        {loaded && <span className="text-xs font-semibold tabular-nums text-slate-600">{items.length}</span>}
        <ChevronDown size={16} className={visible ? 'ms-auto rotate-180' : 'ms-auto'} aria-hidden="true" />
      </button>
    </h3>}
    {notice && <p role="status" className="pb-2 text-sm">{notice}</p>}
    <div id={sectionId} hidden={!visible} className={episode ? 'space-y-2 pb-3' : 'space-y-2'}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      {!episode && <h3 className="font-bold">مرفقات الأرشيف</h3>}
      {editable && <button ref={trigger} type="button" className={button} disabled={busy} onClick={() => setOpen(true)}>إرفاق من الأرشيف</button>}
    </div>
    {!loaded && !notice && <p role="status" className="text-sm">جارٍ تحميل المرفقات…</p>}
    {loaded && !items.length && <p className="text-sm">لا توجد مرفقات.</p>}
    <ul>{items.map((item, i) => <li key={item.id} className="flex flex-wrap items-center gap-2 py-1">
      <button type="button" className={button} aria-expanded={item.id === previewedId}
        aria-controls={item.id === previewedId ? previewId : undefined} onClick={event => void openPeek(item, event.currentTarget)}>فتح المرفق {i + 1}</button>
      {item.startMs !== null && <span className="text-sm">من {item.startMs / 1000} ث</span>}
      {item.endMs !== null && <span className="text-sm">إلى {item.endMs / 1000} ث</span>}
      {item.removable && <button type="button" className={button} disabled={busy} onClick={async () => {
        if (!await confirmDialog({ title: 'إزالة مرفق الأرشيف', message: 'تُزال الإشارة من السجل وتبقى المادة في أرشيف MediaDB.', confirmLabel: 'إزالة المرفق', danger: true })) return;
        setBusy(true);
        void api(path + '/' + encoded(item.id), { method: 'DELETE' }).then(() => {
          setItems(current => current.filter(value => value.id !== item.id));
          if (previewOpener.current?.id === item.id) closePeek();
          setNotice('أُزيل المرفق.');
        }).catch(error => setNotice(message(error))).finally(() => setBusy(false));
      }}>إزالة المرفق {i + 1}</button>}
    </li>)}</ul>
    {peek && <section id={previewId} ref={preview} tabIndex={-1} aria-label="معاينة مرفق الأرشيف"
      className="space-y-3 rounded-lg border border-slate-200 p-3 focus-visible:outline-2 focus-visible:outline-blue-600"
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault(); event.stopPropagation(); closePeek();
      }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="min-w-0 break-words font-semibold text-slate-900">
          {peek.state === 'ready' ? peek.file.title : 'معاينة المرفق'}
        </h4>
        <button type="button" className={button} onClick={closePeek}><X size={16} aria-hidden="true" />إغلاق معاينة المرفق</button>
      </div>
      {peek.state === 'loading' && <p role="status" className="text-sm text-slate-600">جارٍ تحميل تفاصيل المرفق…</p>}
      {peek.state === 'failed' && <p role="status" className="text-sm text-slate-700">{peek.message}</p>}
      {peek.state === 'ready' && (playable && streamPath
        ? <>
          <ClipPlayer key={streamPath} item={{ ...peek.file, id: peek.file.materialId, streamPath,
            startMs: peek.item.startMs, endMs: peek.item.endMs }} />
          <a className={button} href={base + streamPath} target="_blank" rel="noreferrer">فتح ملف المصدر في تبويب جديد</a>
        </>
        : <p className="text-sm text-slate-700">تفاصيل فقط. تشغيل ملف المصدر غير متاح لهذا المرفق.</p>)}
      {peek.state === 'ready' && (type === 'news' || type === 'episodes') &&
        <ArchiveAssistantSource key={peek.item.id} target={type} targetId={recordId} attachmentId={peek.item.id} actionClass={button} />}
    </section>}
    <dialog ref={dialog} aria-label="إرفاق من أرشيف MediaDB" dir="rtl" className="m-auto max-h-[90dvh] w-[min(95vw,60rem)] overflow-auto rounded-xl bg-white p-4 text-slate-900 backdrop:bg-slate-950/60"
      onClose={() => { setOpen(false); trigger.current?.focus(); }}>
      {open && <>
        <button type="button" className={button + ' mb-3'} onClick={() => setOpen(false)}>إغلاق</button>
        <Browser caps={caps} attach={async item => {
          // Closing the dialog cannot cancel an in-flight write or start another one.
          setBusy(true); setNotice('جارٍ حفظ المرفق…');
          try {
            const saved = await api<Attachment>(path, { method: 'POST', body: JSON.stringify({ materialId: item.id, startMs: item.startMs, endMs: item.endMs }) });
            setItems(current => current.some(value => value.id === saved.id) ? current : [...current, saved]);
            setNotice('حُفظ المرفق.'); setOpen(false);
          } catch (error) {
            setNotice(message(error));
            throw error;
          } finally { setBusy(false); }
        }} />
      </>}
    </dialog>
    </div>
  </section>;
}
