import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { ArrowLeft, ArrowRight, ArrowUp, CalendarDays, Check, ChevronDown, ChevronLeft, Cloud, Download, FileAudio,
  FileImage, FileText, FileVideo, Folder, FolderTree, Link2, RefreshCw, Search, SlidersHorizontal } from 'lucide-react';
import { storageClient, type ExternalFile, type LibraryRoot } from '../../services/storageClient';
import { copyTextToClipboard } from '../../services/clipboard';
import { dataStore } from '../../services/dataStore';
import { sharedTerminalEnabled, workspaceSessionStorage } from '../../services/sharedTerminal';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { matchesQuery } from '../../shared/search';
import { ShowMore, useIncremental } from '../common/ShowMore';

const providers: Record<string, string> = { dropbox: 'Dropbox', gdrive: 'Google Drive', smb: 'SMB', ftp: 'FTP', share: 'المجلد المشترك' };
function rootLabel(root: LibraryRoot) {
  const provider = providers[root.provider] || root.provider;
  return root.label.toLowerCase() === provider.toLowerCase() ? root.label : root.label + ' · ' + provider;
}
const button = 'inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-40 disabled:hover:bg-transparent aria-pressed:bg-blue-50 lg:pointer-fine:min-h-9';
const iconButton = button + ' min-w-11 shrink-0 lg:pointer-fine:min-w-9';
const input = 'min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900 lg:pointer-fine:min-h-9';
const date = (file: ExternalFile) => Date.parse(file.modifiedAt ?? '') || 0;
const size = (value: number) => value >= 1024 ** 3 ? (value / 1024 ** 3).toFixed(1) + ' GB'
  : value >= 1024 ** 2 ? (value / 1024 ** 2).toFixed(1) + ' MB' : Math.ceil(value / 1024) + ' KB';

// A drop on a read-only provider folder must not upload to the unrelated virtual folder behind it.
function blockDrop(event: DragEvent) {
  event.preventDefault();
  event.stopPropagation();
  event.dataTransfer.dropEffect = 'none';
}

type Listing = Awaited<ReturnType<typeof storageClient.libraryFiles>>;
type Location = { root: LibraryRoot; segments: string[] };
const kinds = { all: 'الكل', folder: 'مجلدات', video: 'فيديو', image: 'صور', audio: 'صوت', document: 'مستندات وأخرى' };
const sorts = { recent: 'الأحدث', name: 'الاسم', size: 'الأكبر حجمًا', oldest: 'الأقدم' };
const icons = { video: FileVideo, image: FileImage, audio: FileAudio, document: FileText, folder: Folder };
function kind(file: ExternalFile) {
  if (file.isFolder) return 'folder';
  if (/\.(mp4|mov|mxf|mkv|avi|webm|mpeg|mpg|m4v)$/i.test(file.name)) return 'video';
  if (/\.(jpg|jpeg|png|webp|gif|tiff?|heic)$/i.test(file.name)) return 'image';
  if (/\.(mp3|aac|m4a|wav|ogg|opus|flac)$/i.test(file.name)) return 'audio';
  return 'document';
}

const navigationStorage = () => sharedTerminalEnabled() ? workspaceSessionStorage() : localStorage;
function lastLocation(key: string, roots: LibraryRoot[]) {
  try {
    const { binding, segments } = JSON.parse(navigationStorage().getItem(key) || '{}');
    const root = roots.find(r => r.binding === binding);
    if (root && Array.isArray(segments) && segments.length <= 32 && segments.every(s => typeof s === 'string')) return { root, segments };
  } catch { /* Storage can be disabled on shared workstations. */ }
}

function StorageRow({ file, location }: { file: ExternalFile; location: Location }) {
  const [copy, setCopy] = useState<'copied' | 'failed'>();
  const [failed, setFailed] = useState(false);
  const [large, setLarge] = useState(false);
  const preview = useRef<HTMLButtonElement>(null);
  const [nearby, setNearby] = useState(false);
  useEffect(() => {
    if (!preview.current) return;
    if (typeof IntersectionObserver === 'undefined') { setNearby(true); return; }
    // Native image lazy-loading may preload an entire subscroll region. Avoid issuing
    // provider requests until a file approaches the visible rows of this folder.
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      setNearby(true);
      observer.disconnect();
    }, { rootMargin: '80px' });
    observer.observe(preview.current);
    return () => observer.disconnect();
  }, []);
  const url = (action: 'thumbnail' | 'download') => storageClient.libraryFileUrl(location.root, location.segments, file.ref, action);
  const Icon = icons[kind(file)];
  useEffect(() => {
    if (!copy) return;
    const timer = setTimeout(() => setCopy(undefined), 2400);
    return () => clearTimeout(timer);
  }, [copy]);
  return <div className="flex min-w-0 items-center gap-2 px-1 py-1.5">
    {file.thumbnail && !failed ? <button ref={preview} type="button" aria-label={`تكبير مصغّرة ${file.name}`} aria-pressed={large}
      className="grid min-h-11 w-14 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500 aria-pressed:w-24 @md:w-20 @md:aria-pressed:w-48"
      onClick={() => setLarge(value => !value)}>
      {nearby ? <img alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" src={url('thumbnail')} onError={() => setFailed(true)}
        className={large ? 'h-24 w-full rounded-lg object-contain @md:h-32' : 'h-11 w-full rounded-lg object-cover'} />
        : <Icon size={20} aria-hidden />}
    </button> : <span className="grid h-11 w-14 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500 @md:w-20">
      <Icon size={20} aria-hidden />
    </span>}
    <div className="min-w-0 flex-1">
      <bdi className="font-semibold [overflow-wrap:anywhere]">{file.name}</bdi>
      <div className="flex flex-wrap gap-x-2 text-xs tabular-nums text-slate-600">
        {Number.isFinite(file.size) && <bdi>{size(file.size)}</bdi>}
        {!!date(file) && <time dateTime={file.modifiedAt}>{new Date(date(file)).toLocaleString(appLocale(), {
          ...zoneOptions(), dateStyle: 'short', timeStyle: 'short',
        })}</time>}
        {copy && <span role="status">{copy === 'copied' ? 'تم نسخ الرابط' : 'تعذّر النسخ. انسخ الرابط من زر التنزيل.'}</span>}
      </div>
    </div>
    {file.downloadable && <div className="flex shrink-0">
      <button type="button" className={iconButton} title="نسخ رابط التنزيل للمخوّلين" aria-label={`نسخ رابط ${file.name}`}
        onClick={async event => setCopy(await copyTextToClipboard(new URL(url('download'), window.location.origin).href, event.currentTarget)
          ? 'copied' : 'failed')}>
        {copy === 'copied' ? <Check size={17} aria-hidden /> : <Link2 size={17} aria-hidden />}
      </button>
      <a className={iconButton} href={url('download')} download={file.name} title="تنزيل الملف" aria-label={`تنزيل ${file.name}`}>
        <Download size={17} aria-hidden />
      </a>
    </div>}
  </div>;
}
const failure = (err: unknown) => err instanceof Error ? err.message : 'تعذر عرض المجلد. راجع الاتصال وحاول مجددًا.';

/** Remote files stay in the provider. Only the root binding and child names are sent for navigation. */
export function LibraryStorageFiles({ userId, stationId }: { userId: string; stationId?: string | null }) {
  const storageKey = 'madar.media.cloud-location:' + JSON.stringify([dataStore.workspaceDatabase(userId), userId, stationId]);
  const [roots, setRoots] = useState<LibraryRoot[]>();
  const [location, setLocation] = useState<Location>();
  const [past, setPast] = useState<Location[]>([]);
  const [future, setFuture] = useState<Location[]>([]);
  const [tree, setTree] = useState(false);
  const [filters, setFilters] = useState(false);
  const [filter, setFilter] = useState<keyof typeof kinds>('all');
  const [sort, setSort] = useState<keyof typeof sorts>('recent');
  const [listing, setListing] = useState<Listing>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError('');
    setListing(undefined);
    storageClient.libraryRoots(signal).then(next => {
      if (signal.aborted) return;
      setRoots(next);
      setPast(stack => stack.filter(item => next.some(root => root.binding === item.root.binding)));
      setFuture(stack => stack.filter(item => next.some(root => root.binding === item.root.binding)));
      setLocation(old => {
        const same = next.find(r => r.id === old?.root.id && r.binding === old.root.binding && r.path === old.root.path);
        return same && old ? { root: same, segments: old.segments } : lastLocation(storageKey, next) ?? (next[0] && { root: next[0], segments: [] });
      });
    }).catch(err => {
      if (!signal.aborted) {
        setError(failure(err));
        setRoots(undefined);
        setLocation(undefined);
      }
    });
    return () => controller.abort();
  }, [refresh, storageKey]);

  useEffect(() => {
    if (!location || !roots || collapsed) return;
    const controller = new AbortController();
    const { signal } = controller;
    setError('');
    setListing(undefined);
    storageClient.libraryFiles(location.root, location.segments, signal).then(page => {
      if (signal.aborted) return;
      setListing(page);
      try {
        navigationStorage().setItem(storageKey, JSON.stringify({ binding: location.root.binding, segments: location.segments }));
      } catch { /* Optional per-account preference. */ }
    }).catch(err => { if (!signal.aborted) setError(failure(err)); });
    return () => controller.abort();
  }, [location, roots, collapsed, storageKey]);

  const visible = useMemo(() => (listing?.items ?? []).filter(file =>
    (filter === 'all' || kind(file) === filter) && matchesQuery(query, file.name))
    .sort((a, b) => Number(!!b.isFolder) - Number(!!a.isFolder)
      || (sort === 'size' ? b.size - a.size : sort === 'recent' ? date(b) - date(a) : sort === 'oldest' ? date(a) - date(b) : 0)
      || a.name.localeCompare(b.name, 'ar', { numeric: true })), [listing, query, filter, sort]);
  const listKey = JSON.stringify([location?.root.binding, location?.segments, query, filter, sort]);
  const page = useIncremental(visible, 48, listKey);
  if (!location && !error) return null;
  const segments = location?.segments ?? [];
  const navigate = (root: LibraryRoot | undefined, path: string[], direction: 'past' | 'future' | 'new' = 'new') => {
    if (!root) return;
    if (location) {
      setPast(stack => direction === 'past' ? stack.slice(0, -1) : [...stack.slice(-39), location]);
      setFuture(stack => direction === 'future' ? stack.slice(0, -1) : direction === 'past' ? [...stack, location] : []);
    }
    setQuery('');
    setFilter('all');
    setListing(undefined);
    setError('');
    setLocation({ root, segments: path });
  };
  return <section aria-label="ملفات مجلدات الحفظ" className="@container min-w-0 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800"
    onDragOver={blockDrop} onDrop={blockDrop}>
    <div className="flex min-w-0 flex-wrap items-center gap-2 py-1.5">
      <button type="button" className={button + ' px-0'} aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>
        <Cloud size={17} aria-hidden />ملفات مجلدات الحفظ
        <ChevronDown size={15} aria-hidden className={collapsed ? 'rotate-90' : ''} />
      </button>
      <span className="text-xs text-slate-600">عرض مباشر دون استيراد</span>
      {!collapsed && <button className={button + ' ms-auto'} type="button" aria-label="تحديث مجلدات الحفظ" title="تحديث مجلدات الحفظ"
        onClick={() => setRefresh(n => n + 1)}><RefreshCw size={16} aria-hidden />تحديث</button>}
    </div>
    {!collapsed && <div className="grid min-w-0 gap-1 pb-2">
      {location && roots && <>
        <div className="grid min-w-0 gap-2 @lg:grid-cols-2">
          {roots.length > 1 ? <select className={input} aria-label="وجهة عرض الملفات" value={location.root.id}
            onChange={event => navigate(roots.find(root => root.id === event.target.value), [])}>
            {roots.map(root => <option key={root.id} value={root.id}>{rootLabel(root)}</option>)}
          </select> : <strong className="self-center [overflow-wrap:anywhere]">{rootLabel(location.root)}</strong>}
          <label className="relative min-w-0">
            <Search size={16} aria-hidden className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-500" />
            <input type="search" aria-label="بحث في مجلد الحفظ الحالي" placeholder="بحث في مجلد الحفظ الحالي" value={query}
              onChange={event => setQuery(event.target.value)} className={input + ' w-full ps-9'} />
          </label>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs">
          <button type="button" className={iconButton} aria-label="شجرة مجلدات الحفظ" title="شجرة مجلدات الحفظ" aria-pressed={tree}
            onClick={() => setTree(value => !value)}><FolderTree size={17} aria-hidden /></button>
          <button type="button" disabled={!past.length} className={iconButton} aria-label="رجوع في مجلدات الحفظ" title="رجوع"
            onClick={() => navigate(past.at(-1)?.root, past.at(-1)?.segments ?? [], 'past')}><ArrowRight size={16} aria-hidden /></button>
          <button type="button" disabled={!future.length} className={iconButton} aria-label="تقدّم في مجلدات الحفظ" title="تقدّم"
            onClick={() => navigate(future.at(-1)?.root, future.at(-1)?.segments ?? [], 'future')}><ArrowLeft size={16} aria-hidden /></button>
          <button type="button" disabled={!segments.length} className={iconButton} aria-label="مجلد الحفظ الأعلى" title="المجلد الأعلى"
            onClick={() => navigate(location.root, segments.slice(0, -1))}><ArrowUp size={16} aria-hidden /></button>
          {listing?.today && <button type="button" className={button} aria-label="مجلد حفظ اليوم" title="فتح مجلد حفظ اليوم"
            onClick={() => navigate(location.root, listing.today!)}><CalendarDays size={16} aria-hidden />اليوم</button>}
          <button type="button" className={iconButton + ' ms-auto'} aria-label="تصفية ملفات الحفظ وترتيبها" title="التصفية والترتيب"
            aria-expanded={filters} onClick={() => setFilters(value => !value)}>
            <SlidersHorizontal size={16} aria-hidden />
            {filter !== 'all' && kinds[filter]}{sort !== 'recent' && sorts[sort]}
          </button>
          {listing && <span className="tabular-nums text-slate-600">{visible.length} عنصر</span>}
        </div>
        {filters && <div className="grid min-w-0 gap-1.5 @md:grid-cols-2">
          <select aria-label="نوع ملف الحفظ" value={filter} className={input} onChange={e => setFilter(e.target.value as keyof typeof kinds)}>
            {Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <select aria-label="ترتيب ملفات الحفظ" value={sort} className={input} onChange={e => setSort(e.target.value as keyof typeof sorts)}>
            {Object.entries(sorts).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </div>}
        <nav aria-label="مسار مجلد الحفظ" className="flex min-w-0 flex-wrap items-center text-xs">
          {[location.root.path || 'مجلد الحفظ', ...segments].map((part, index) => <span key={index} className="inline-flex min-w-0 items-center">
            {index > 0 && <ChevronLeft size={14} className="shrink-0 text-slate-500" aria-hidden />}
            <button type="button" className={button + ' aria-[current=page]:text-slate-700'} aria-current={index === segments.length ? 'page' : undefined}
              onClick={() => navigate(location.root, segments.slice(0, index))}><bdi className="[overflow-wrap:anywhere]">{part}</bdi></button>
          </span>)}
        </nav>
      </>}
      <div className={'grid min-w-0 gap-2 ' + (tree && location ? '@2xl:grid-cols-[12rem_minmax(0,1fr)]' : '')}>
      {tree && location && <nav aria-label="شجرة وجهات الحفظ" className="max-h-52 min-w-0 overflow-y-auto rounded-lg bg-slate-50 p-1 text-xs @2xl:max-h-72">
        {roots?.map(root => <div key={root.binding}>
          <button type="button" className={button + ' w-full justify-start text-start'} onClick={() => navigate(root, [])}>
            <Cloud size={15} aria-hidden className="shrink-0" /><bdi className="truncate">{rootLabel(root)}</bdi>
          </button>
          {root.binding === location.root.binding && <div className="ps-2">
            {segments.map((segment, i) => <button key={i} type="button" className={button + ' w-full justify-start text-start'}
              aria-current={i === segments.length - 1 ? 'page' : undefined} style={{ paddingInlineStart: Math.min(i + 1, 5) * 9 }}
              onClick={() => navigate(root, segments.slice(0, i + 1))}>
              <ChevronDown size={14} aria-hidden className="shrink-0" /><bdi className="truncate">{segment}</bdi>
            </button>)}
            {listing?.items.filter(file => file.isFolder).map(file => <button key={file.ref} type="button"
              className={button + ' w-full justify-start text-start'} style={{ paddingInlineStart: Math.min(segments.length + 1, 5) * 9 }}
              onClick={() => navigate(root, [...segments, file.name])}>
              <Folder size={14} aria-hidden className="shrink-0 text-amber-600" /><bdi className="truncate">{file.name}</bdi>
            </button>)}
          </div>}
        </div>)}
      </nav>}
      {error ? <p role="alert" className="text-rose-800">{error}</p>
        : !listing ? <div role="status" className="grid gap-2 py-2 text-slate-600">
          <span className="sr-only">جارٍ قراءة الملفات…</span>
          <div aria-hidden className="h-11 rounded-lg bg-slate-100 motion-safe:animate-pulse" />
          <div aria-hidden className="h-11 rounded-lg bg-slate-100 motion-safe:animate-pulse" />
        </div>
          : !visible.length ? <p role="status" className="text-slate-600">{query || filter !== 'all' ? 'لا نتائج مطابقة في هذا المجلد.' : 'لا ملفات أو مجلدات إضافية هنا.'}</p>
            : <div key={listKey} className="max-h-64 min-w-0 overflow-auto overscroll-contain border-t border-slate-200 @2xl:max-h-72">
              <ul aria-label="محتوى مجلد الحفظ" className="divide-y divide-slate-100">
                {page.visible.map(file => <li key={file.name + ':' + file.ref}>
                  {file.isFolder ? <button type="button" className={button + ' w-full justify-start text-start'}
                    onClick={() => navigate(location?.root, [...segments, file.name])}>
                    <Folder size={17} className="shrink-0 text-amber-600" aria-hidden /><bdi className="[overflow-wrap:anywhere]">{file.name}</bdi>
                    <ChevronLeft size={15} className="ms-auto shrink-0" aria-hidden />
                  </button> : location && <StorageRow location={location} file={file} />}
                </li>)}
              </ul>
              <ShowMore remaining={page.remaining} onMore={page.showMore} />
            </div>}
      </div>
      {listing?.hasMore && <p className="text-xs text-slate-600">القائمة جزئية. يشمل البحث الملفات المعروضة في هذا المجلد فقط.</p>}
    </div>}
  </section>;
}
