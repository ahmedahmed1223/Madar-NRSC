import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { ChevronDown, ChevronLeft, Cloud, FileText, Folder, RefreshCw, Search } from 'lucide-react';
import { storageClient, type ExternalFile, type LibraryRoot } from '../../services/storageClient';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { matchesQuery } from '../../shared/search';
import { ShowMore, useIncremental } from '../common/ShowMore';

const providers: Record<string, string> = { dropbox: 'Dropbox', gdrive: 'Google Drive', smb: 'SMB', ftp: 'FTP', share: 'المجلد المشترك' };
function rootLabel(root: LibraryRoot) {
  const provider = providers[root.provider] || root.provider;
  return root.label.toLowerCase() === provider.toLowerCase() ? root.label : root.label + ' · ' + provider;
}
const button = 'inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 font-semibold text-blue-800 hover:bg-blue-50 lg:pointer-fine:min-h-9';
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

type Listing = { items: ExternalFile[]; hasMore: boolean };
const failure = (err: unknown) => err instanceof Error ? err.message : 'تعذر عرض المجلد. راجع الاتصال وحاول مجددًا.';

/** Remote files stay in the provider. Only the root binding and child names are sent for navigation. */
export function LibraryStorageFiles() {
  const [roots, setRoots] = useState<LibraryRoot[]>();
  const [location, setLocation] = useState<{ root: LibraryRoot; segments: string[] }>();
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
      setLocation(old => {
        const same = next.find(r => r.id === old?.root.id && r.binding === old.root.binding && r.path === old.root.path);
        return same && old ? { root: same, segments: old.segments } : next[0] && { root: next[0], segments: [] };
      });
    }).catch(err => {
      if (!signal.aborted) {
        setError(failure(err));
        setRoots(undefined);
        setLocation(undefined);
      }
    });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    if (!location || !roots) return;
    const controller = new AbortController();
    const { signal } = controller;
    setError('');
    setListing(undefined);
    storageClient.libraryFiles(location.root, location.segments, signal).then(page => {
      if (!signal.aborted) setListing(page);
    }).catch(err => { if (!signal.aborted) setError(failure(err)); });
    return () => controller.abort();
  }, [location, roots]);

  const visible = useMemo(() => (listing?.items ?? []).filter(file => matchesQuery(query, file.name))
    .sort((a, b) => Number(!!b.isFolder) - Number(!!a.isFolder) || date(b) - date(a)
      || a.name.localeCompare(b.name, 'ar', { numeric: true })), [listing, query]);
  const page = useIncremental(visible, 48, JSON.stringify([location?.root.id, location?.segments, query]));
  if (!location && !error) return null;
  const segments = location?.segments ?? [];
  const navigate = (root: LibraryRoot | undefined, path: string[]) => {
    if (!root) return;
    setQuery('');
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
        <nav aria-label="مسار مجلد الحفظ" className="flex min-w-0 flex-wrap items-center text-xs">
          {[location.root.path || 'مجلد الحفظ', ...segments].map((part, index) => <span key={index} className="inline-flex min-w-0 items-center">
            {index > 0 && <ChevronLeft size={14} className="shrink-0 text-slate-500" aria-hidden />}
            <button type="button" className={button} aria-current={index === segments.length ? 'page' : undefined}
              onClick={() => navigate(location.root, segments.slice(0, index))}><bdi className="[overflow-wrap:anywhere]">{part}</bdi></button>
          </span>)}
        </nav>
      </>}
      {error ? <p role="alert" className="text-rose-800">{error}</p>
        : !listing ? <p role="status" className="text-slate-600">جارٍ قراءة الملفات…</p>
          : !visible.length ? <p role="status" className="text-slate-600">{query ? 'لا نتائج مطابقة في هذا المجلد.' : 'لا ملفات أو مجلدات إضافية هنا.'}</p>
            : <div key={JSON.stringify([location?.root.id, segments, query])} className="max-h-44 min-w-0 overflow-auto overscroll-contain border-t border-slate-200">
              <ul aria-label="محتوى مجلد الحفظ" className="divide-y divide-slate-100">
                {page.visible.map((file, index) => <li key={index}>
                  {file.isFolder ? <button type="button" className={button + ' w-full justify-start text-start'}
                    onClick={() => navigate(location?.root, [...segments, file.name])}>
                    <Folder size={17} className="shrink-0 text-amber-600" aria-hidden /><bdi className="[overflow-wrap:anywhere]">{file.name}</bdi>
                    <ChevronLeft size={15} className="ms-auto shrink-0" aria-hidden />
                  </button> : <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-2 py-2">
                    <div className="flex min-w-0 flex-[1_1_14rem] items-center gap-1.5">
                      <FileText size={16} className="shrink-0 text-slate-500" aria-hidden /><bdi className="[overflow-wrap:anywhere]">{file.name}</bdi>
                    </div>
                    <div className="flex flex-wrap gap-2 text-xs tabular-nums text-slate-600">
                      {Number.isFinite(file.size) && <bdi>{size(file.size)}</bdi>}
                      {!!date(file) && <time dateTime={file.modifiedAt}>{new Date(date(file)).toLocaleString(appLocale(), {
                        ...zoneOptions(), dateStyle: 'short', timeStyle: 'short',
                      })}</time>}
                    </div>
                  </div>}
                </li>)}
              </ul>
              <ShowMore remaining={page.remaining} onMore={page.showMore} />
            </div>}
      {listing?.hasMore && <p className="text-xs text-slate-600">القائمة جزئية. يشمل البحث الملفات المعروضة في هذا المجلد فقط.</p>}
    </div>}
  </section>;
}
