import { Archive, CloudUpload, Film, Folder, LibraryBig, Play, RefreshCcw, Search } from 'lucide-react';
import { confirmDialog } from '../../services/dialogs';
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { OfflineMediaQueuePanel } from '../media/OfflineMediaQueuePanel';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
import type { User } from '../../types';

const base = '/api/v1/media-archive';
const button = 'inline-flex max-w-full items-center justify-center gap-1.5 min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600';
const field = 'min-h-11 min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:ring-2 focus-visible:ring-blue-500';
const primary = 'inline-flex max-w-full items-center justify-center gap-1.5 min-h-11 rounded-lg bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60';
const encoded = encodeURIComponent;
type Mode = 'materials' | 'storage' | 'transcripts';
type Target = 'news' | 'episodes' | 'tasks';
interface Material {
  materialId: string; title: string; state: string; canPlay: boolean; summary?: string;
  matches?: { text: string; startMs: number | null }[];
}
interface Entry { id: string; kind: string; name: string; relativePath: string; material: Material | null }
interface Chosen { id: string; title: string; storage?: boolean; canPlay: boolean; startMs: number | null; endMs: number | null; streamPath?: string }
interface Attachment { id: string; startMs: number | null; endMs: number | null; removable?: boolean }
interface Capability { enabled: boolean; storage?: boolean; transcript?: boolean; play?: boolean }
interface Page { items: (Material | Entry)[]; nextCursor: string | null; coverage?: string; checkedAt?: string }
interface Source { id: string; label: string }
interface Facets { categories: { id: string; label: string }[]; types: string[]; tags: string[] }

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(base + path, { ...options, headers: { 'X-NRCS-Client': 'web', 'Content-Type': 'application/json' } });
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    const { code } = await res.json().catch(() => ({}));
    if (code === 'STORAGE_UNAVAILABLE') throw new Error('تعذّر قراءة هذا المصدر. أعد المحاولة.');
    if (code === 'CURSOR_EXPIRED') throw new Error('انتهت صلاحية هذه الصفحة. ابدأ البحث مجددًا.');
    if (res.status === 403 || res.status === 404) throw new Error('المادة أو الإجراء غير متاح ضمن صلاحياتك.');
    if (res.status === 409) throw new Error('بلغ هذا السجل الحد الأقصى للمرفقات.');
    throw new Error('تعذّر إكمال طلب الأرشيف. أعد المحاولة.');
  }
  return res.json() as Promise<T>;
}
const message = (error: unknown) => error instanceof Error ? error.message : 'تعذّر الوصول إلى الأرشيف.';
const pathFor = (item: Chosen) => (item.storage ? '/storage/files/' : '/materials/') + encoded(item.id);

function ClipPlayer({ item, onDuration }: { item: Chosen; onDuration?: (seconds: number) => void }) {
  const [failed, setFailed] = useState(false);
  return <div>
    <video controls playsInline preload="metadata" className="max-h-[45vh] w-full rounded-lg bg-black"
      aria-label={item.title} src={base + (item.streamPath ?? pathFor(item) + '/stream')}
      onLoadedMetadata={event => {
        const media = event.currentTarget;
        if (Number.isFinite(media.duration)) onDuration?.(media.duration);
        if (Number.isFinite(media.duration) && ((item.startMs !== null && item.startMs / 1000 >= media.duration) ||
          (item.endMs !== null && item.endMs / 1000 > media.duration))) {
          setFailed(true); return;
        }
        if (item.startMs !== null) media.currentTime = item.startMs / 1000;
      }}
      onPlay={event => { if (failed) event.currentTarget.pause(); }}
      onTimeUpdate={event => { if (item.endMs !== null && event.currentTarget.currentTime >= item.endMs / 1000) event.currentTarget.pause(); }}
      onError={() => setFailed(true)} />
    {failed && <p role="alert">تعذّر تشغيل الفيديو. تحقّق من اتصال المصدر وصلاحية الوصول.</p>}
  </div>;
}

function Browser({ caps, attach }: { caps: Capability; attach?: (item: Chosen) => Promise<void> }) {
  const [mode, setMode] = useState<Mode>('materials');
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [state, setState] = useState('all');
  const [category, setCategory] = useState('');
  const [tag, setTag] = useState('');
  const [type, setType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sources, setSources] = useState<Source[]>([]);
  const [facets, setFacets] = useState<Facets>({ categories: [], tags: [], types: [] });
  const [source, setSource] = useState('');
  const [folders, setFolders] = useState<{ id: string; name: string }[]>([]);
  const [deep, setDeep] = useState(true);
  const [page, setPage] = useState<Page | null>(null);
  const [cursor, setCursor] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [detailNotice, setDetailNotice] = useState('');
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [duration, setDuration] = useState<number>();
  const [previewRange, setPreviewRange] = useState<Pick<Chosen, 'startMs' | 'endMs'> | null>(null);
  const [detail, setDetail] = useState<Material | null>(null);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const preview = useRef<HTMLDivElement>(null);
  const previewOpener = useRef<HTMLButtonElement>(null);
  const heading = useId();
  useEffect(() => {
    const controller = new AbortController();
    api<Facets>('/facets', { signal: controller.signal }).then(setFacets).catch(() => {});
    if (caps.storage) api<{ items: Source[] }>('/storage/sources', { signal: controller.signal })
      .then(data => { setSources(data.items); setSource(data.items[0]?.id || ''); })
      .catch(error => { if (!controller.signal.aborted) setNotice(message(error)); });
    return () => controller.abort();
  }, [caps.storage]);
  useEffect(() => {
    const controller = new AbortController();
    if ((mode === 'storage' && !source) || (mode === 'transcripts' && query.length < 2)) { setPage(null); setPending(false); return; }
    const params = new URLSearchParams({ q: query, state, category, tag, type, cursor });
    if (from) params.set('from', String(Date.parse(from + 'T00:00:00Z')));
    if (to) params.set('to', String(Date.parse(to + 'T23:59:59.999Z')));
    if (mode === 'storage') {
      if (deep) params.set('deep', '1');
      params.set('folder', folders.at(-1)?.id || '');
    }
    const path = mode === 'storage' ? '/storage/' + encoded(source) + '/entries' : '/' + mode;
    setPending(true); setPage(null); setNotice('');
    api<Page>(path + '?' + params, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setPage(result);
    }).catch(error => { if (!controller.signal.aborted) setNotice(message(error)); })
      .finally(() => { if (!controller.signal.aborted) setPending(false); });
    return () => controller.abort();
  }, [mode, query, state, category, tag, type, from, to, source, folders, deep, cursor, refresh]);
  useEffect(() => {
    setDetail(null); setDetailNotice('');
    if (!chosen || chosen.storage) return;
    const controller = new AbortController();
    api<Material>(pathFor(chosen), { signal: controller.signal }).then(setDetail)
      .catch(error => { if (!controller.signal.aborted) setDetailNotice(message(error)); });
    return () => controller.abort();
  }, [chosen]);
  function first() { setCursor(''); setHistory([]); }
  function search(event: FormEvent) { event.preventDefault(); first(); setQuery(input.trim()); setRefresh(value => value + 1); }
  function open(item: Chosen, opener: HTMLButtonElement) {
    previewOpener.current = opener;
    setChosen(item); setDuration(undefined); setPreviewRange(null); setStart(item.startMs == null ? '' : String(item.startMs / 1000)); setEnd('');
    requestAnimationFrame(() => preview.current?.focus());
  }
  function openMaterial(item: Material, opener: HTMLButtonElement, startMs: number | null = null) {
    open({ id: item.materialId, title: item.title, canPlay: item.canPlay, startMs, endMs: null }, opener);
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
    if (!chosen || !attach) return;
    const range = readRange();
    if (!range) return;
    setSaving(true);
    try { await attach({ ...chosen, ...range }); }
    catch (error) { setDetailNotice(message(error)); }
    finally { setSaving(false); }
  }
  return <section aria-labelledby={heading} dir="rtl" className="@container min-w-0 space-y-4">
    <header className="flex min-w-0 items-start gap-3 border-b border-slate-200 pb-3">
      <Archive className="mt-1 shrink-0 text-blue-700" size={21} aria-hidden="true" />
      <div>
        <h2 id={heading} className="text-xl font-bold text-slate-900">أرشيف الوسائط</h2>
        <p className="mt-1 text-sm text-slate-700">ابحث في مواد MediaDB أو تصفّح مصادر التخزين المتاحة لحسابك.</p>
      </div>
    </header>
    <div className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
      <div role="group" className="flex flex-wrap gap-2" aria-label="نطاق البحث">
        {([['materials', 'مواد الأرشيف'], ...(caps.storage ? [['storage', 'ملفات التخزين']] : []), ...(caps.transcript ? [['transcripts', 'داخل التفريغ']] : [])] as [Mode, string][]).map(([id, label]) =>
          <button type="button" key={id} className={mode === id ? primary : button} aria-pressed={mode === id}
            onClick={() => { first(); setMode(id); setQuery(input.trim()); setChosen(null); }}>{label}</button>)}
      </div>
      <form onSubmit={search} className="flex min-w-0 flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-[1_1_10rem] flex-col gap-1 text-sm font-semibold text-slate-800">عبارة البحث
          <input type="search" placeholder="عنوان، وسم أو عبارة من التفريغ" className={field + ' w-full'} value={input} maxLength={200} onChange={event => setInput(event.target.value)} />
        </label>
        <button className={primary}><Search size={16} aria-hidden="true" />بحث</button>
      </form>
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
          <label className="grid min-w-0 gap-1 text-sm">فُهرس من <input className={field + ' w-full'} type="date" value={from} onChange={e => { first(); setFrom(e.target.value); }} /></label>
          <label className="grid min-w-0 gap-1 text-sm">إلى <input className={field + ' w-full'} type="date" value={to} onChange={e => { first(); setTo(e.target.value); }} /></label>
        </>}
      </div>}
      {mode === 'storage' && <div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
        <select aria-label="مصدر التخزين" className={field} value={source} onChange={e => { first(); setFolders([]); setSource(e.target.value); }}>
          {sources.map(value => <option key={value.id} value={value.id}>{value.label}</option>)}
        </select>
        {folders.length > 0 && <button type="button" className={button} onClick={() => { first(); setFolders(folders.slice(0, -1)); }}>المجلد الأعلى</button>}
        {folders.length > 0 && <span className="min-w-0 text-sm wrap-anywhere">{folders.map(folder => folder.name).join(' / ')}</span>}
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={deep} onChange={e => { first(); setDeep(e.target.checked); }} /> مع المجلدات الفرعية عند البحث
        </label>
      </div>}
    </div>
    {notice && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{notice}
      <button type="button" className={button} onClick={() => { first(); setRefresh(value => value + 1); }}>
        <RefreshCcw size={15} aria-hidden="true" />إعادة المحاولة
      </button>
    </div>}
    {pending && <p role="status">جارٍ البحث…</p>}
    {page?.coverage === 'provider_index' && <p className="text-sm">يعتمد البحث على فهرس التخزين. قد تتأخر الملفات الجديدة في الظهور.</p>}
    {page?.checkedAt && <p className="text-sm">آخر قراءة {new Date(page.checkedAt).toLocaleString('ar')}</p>}
    {page && !page.items.length && <p role="status">{page.nextCursor ? 'لا توجد نتائج في هذه الصفحة. تابع إلى الصفحة التالية.' : 'لا توجد نتائج مطابقة.'}</p>}
    {mode === 'transcripts' && query.length < 2 && <p>أدخل حرفين على الأقل للبحث في التفريغ.</p>}
    <div className={'grid min-w-0 items-start gap-4' + (chosen && !!page?.items.length ? ' @3xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]' : '')}>
    {!!page?.items.length && <ul aria-label="نتائج الأرشيف" className="min-w-0 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
      {page.items.map(item => 'kind' in item ? <li key={item.id} className="flex flex-wrap items-center gap-2 p-3">
        <span className="min-w-0 flex-1 wrap-anywhere">{item.name}<small className="block" dir="auto">{item.relativePath}</small></span>
        <span className="text-sm">{item.kind === 'folder' ? 'مجلد' : item.material ? 'مسجّل في الأرشيف' : 'غير مسجّل'}</span>
        <button type="button" className={button} onClick={event => {
          if (item.kind === 'folder') { first(); setFolders([...folders, item]); setInput(''); setQuery(''); }
          else if (item.material) openMaterial(item.material, event.currentTarget);
          else open({ id: item.id, title: item.name, storage: true, canPlay: Boolean(caps.play), startMs: null, endMs: null }, event.currentTarget);
        }}>{item.kind === 'folder' ? <><Folder size={15} aria-hidden="true" />فتح المجلد</> : <><Film size={15} aria-hidden="true" />معاينة</>}</button>
      </li> : <li key={item.materialId} className="space-y-2 p-3">
        <div className="flex flex-wrap items-center gap-3">
          {item.canPlay && <img className="h-12 w-20 rounded object-cover" alt="" loading="lazy" src={base + '/materials/' + encoded(item.materialId) + '/thumbnail'} onError={event => { event.currentTarget.hidden = true; }} />}
          <span className="min-w-0 flex-1 wrap-anywhere font-semibold">{item.title}</span>
          <span className="text-sm">{item.state === 'archived' ? 'مؤرشفة' : 'نشطة'}</span>
          <button type="button" className={button} onClick={event => openMaterial(item, event.currentTarget)}>التفاصيل والمعاينة</button>
        </div>
        {item.matches?.map((match, i) => <div key={i} className="space-y-1 rounded bg-slate-50 p-2">
          <p className="text-sm">{match.text}</p>
          {match.startMs == null ? <span className="text-sm">التوقيت غير متاح</span> :
            <button type="button" className={button} onClick={event => openMaterial(item, event.currentTarget, match.startMs)}>تشغيل من {match.startMs / 1000} ث</button>}
        </div>)}
      </li>)}
    </ul>}
    {chosen && <div ref={preview} tabIndex={-1} className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 focus-visible:outline-2 focus-visible:outline-blue-600">

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 wrap-anywhere font-bold">{chosen.title}</h3>
        <button type="button" className={button} onClick={closePreview}>إغلاق المعاينة</button>
      </div>
      {detail?.summary && <p className="wrap-anywhere text-sm text-slate-700">{detail.summary}</p>}
      {!chosen.storage && detail && <p className="text-sm">{detail.state === 'archived' ? 'مؤرشفة' : 'نشطة'}</p>}
      {chosen.canPlay && <ClipPlayer key={chosen.id + ':' + (previewRange?.startMs ?? '') + ':' + (previewRange?.endMs ?? '')}
        item={{ ...chosen, ...previewRange }} onDuration={setDuration} />}
      {!chosen.canPlay && <p>التشغيل غير متاح لهذه المادة.</p>}
      {attach && chosen.canPlay && !chosen.storage && <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm">البداية بالثواني<input className={field} type="number" min="0" step=".001" value={start} onChange={e => setStart(e.target.value)} /></label>
        <label className="flex flex-col gap-1 text-sm">النهاية بالثواني<input className={field} type="number" min="0" step=".001" value={end} onChange={e => setEnd(e.target.value)} /></label>
        <button type="button" className={button} disabled={saving} onClick={() => {
          const range = readRange();
          if (range) setPreviewRange(range);
        }}><Play size={15} aria-hidden="true" />معاينة التوقيت</button>
        <button type="button" className={primary} disabled={saving || !detail} onClick={() => void save()}>{saving ? 'جارٍ الحفظ…' : 'إرفاق المادة'}</button>
      </div>}
      {detailNotice && <p role="alert">{detailNotice}</p>}
    </div>}
    </div>
    <div className="flex flex-wrap gap-2">
      {history.length > 0 && <button type="button" className={button} onClick={() => { setCursor(history.at(-1) || ''); setHistory(history.slice(0, -1)); }}>الصفحة السابقة</button>}
      {page?.nextCursor && <button type="button" className={button} onClick={() => { setHistory([...history, cursor]); setCursor(page.nextCursor || ''); }}>الصفحة التالية</button>}
    </div>
  </section>;
}

function useArchive() {
  const [caps, setCaps] = useState<Capability | null>(null);
  const [notice, setNotice] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<Capability>('/capabilities', { signal: controller.signal }).then(setCaps)
      .catch(error => { if (!controller.signal.aborted) setNotice(message(error)); });
    return () => controller.abort();
  }, [retry]);
  return { caps, notice, retry: () => { setNotice(''); setRetry(value => value + 1); } };
}

export function ArchivePage() {
  const { caps, notice, retry } = useArchive();
  if (notice) return <div role="alert">{notice} <button type="button" className={button} onClick={retry}>حاول مجددًا</button></div>;
  if (!caps) return <p role="status">جارٍ الاتصال بالأرشيف…</p>;
  return caps.enabled ? <Browser caps={caps} /> : <p>الأرشيف غير متاح لهذا الحساب.</p>;
}

export function ArchiveAttachments({ type, recordId }: { type: Target; recordId: string }) {
  const { caps } = useArchive();
  const [items, setItems] = useState<Attachment[]>([]);
  const [editable, setEditable] = useState(false);
  const [notice, setNotice] = useState('');
  const [openItem, setOpenItem] = useState<Chosen | null>(null);
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const path = '/attachments/' + type + '/' + encoded(recordId);
  useEffect(() => {
    if (!caps?.enabled) return;
    const controller = new AbortController();
    api<{ items: Attachment[]; editable: boolean }>(path, { signal: controller.signal }).then(data => {
      setItems(data.items); setEditable(data.editable);
    }).catch(error => { if (!controller.signal.aborted) setNotice(message(error)); });
    return () => controller.abort();
  }, [caps, path]);
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else if (dialog.current?.open) dialog.current.close();
  }, [open]);
  if (!caps?.enabled) return null;
  async function play(item: Attachment) {
    try {
      const file = await api<Material>(path + '/' + encoded(item.id));
      if (!file.canPlay) { setNotice('التشغيل غير متاح لهذه المادة.'); return; }
      setOpenItem({ id: file.materialId, title: file.title, canPlay: true, startMs: item.startMs, endMs: item.endMs,
        streamPath: path + '/' + encoded(item.id) + '/stream' });
      setNotice('');
    } catch (error) { setOpenItem(null); setNotice(message(error)); }
  }
  return <section className="my-3 space-y-2 rounded-xl border border-slate-200 p-3" aria-label="مرفقات الأرشيف">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-bold">مرفقات الأرشيف</h3>
      {editable && <button ref={trigger} type="button" className={button} onClick={() => setOpen(true)}>إرفاق من الأرشيف</button>}
    </div>
    {notice && <p role="status">{notice}</p>}
    {!items.length && <p className="text-sm">لا توجد مرفقات.</p>}
    <ul>{items.map((item, i) => <li key={item.id} className="flex flex-wrap items-center gap-2 py-1">
      <button type="button" className={button} onClick={() => void play(item)}>فتح المرفق {i + 1}</button>
      {item.startMs !== null && <span className="text-sm">من {item.startMs / 1000} ث</span>}
      {item.endMs !== null && <span className="text-sm">إلى {item.endMs / 1000} ث</span>}
      {item.removable && <button type="button" className={button} disabled={busy} onClick={async () => {
        if (!await confirmDialog({ title: 'إزالة مرفق الأرشيف', message: 'تُزال الإشارة من السجل وتبقى المادة في أرشيف MediaDB.', confirmLabel: 'إزالة المرفق', danger: true })) return;
        setBusy(true);
        void api(path + '/' + encoded(item.id), { method: 'DELETE' }).then(() => {
          setItems(current => current.filter(value => value.id !== item.id)); setOpenItem(null); setNotice('أُزيل المرفق.');
        }).catch(error => setNotice(message(error))).finally(() => setBusy(false));
      }}>إزالة المرفق {i + 1}</button>}
    </li>)}</ul>
    {openItem && <ClipPlayer key={openItem.id + ':' + openItem.startMs + ':' + openItem.endMs} item={openItem} />}
    <dialog ref={dialog} aria-label="إرفاق من أرشيف MediaDB" dir="rtl" className="m-auto max-h-[90dvh] w-[min(95vw,60rem)] overflow-auto rounded-xl bg-white p-4 text-slate-900 backdrop:bg-slate-950/60"
      onClose={() => { setOpen(false); trigger.current?.focus(); }}>
      {open && <>
        <button type="button" className={button + ' mb-3'} onClick={() => setOpen(false)}>إغلاق</button>
        <Browser caps={caps} attach={async item => {
          const saved = await api<Attachment>(path, { method: 'POST', body: JSON.stringify({ materialId: item.id, startMs: item.startMs, endMs: item.endMs }) });
          setItems(current => current.some(value => value.id === saved.id) ? current : [...current, saved]);
          setNotice('حُفظ المرفق.'); setOpen(false);
        }} />
      </>}
    </dialog>
  </section>;
}

export function MediaLibraryArchive({ children, focusId, user }: { children: ReactNode; focusId?: string | null; user: User }) {
  const { caps, notice, retry } = useArchive();
  const [archive, setArchive] = useState(false);
  const canUpload = RbacService.hasPermission(user, 'media.upload');
  const uploads = canUpload && focusId === 'field-uploads';
  const libraryId = useId();
  const archiveId = useId();
  const uploadId = useId();
  useLiveData(uploads ? ['news', 'tasks'] : []);
  const contexts = uploads ? [
    ...apiService.getTasks().slice(0, 40).map(row => ({ kind: 'task' as const, id: row.id, title: row.title })),
    ...apiService.getNews().filter(row => !row.deletedAt).slice(0, 40).map(row => ({ kind: 'news' as const, id: row.id, title: row.title })),
  ] : [];
  useEffect(() => {
    if (focusId) setArchive(false);
  }, [focusId]);
  return <div className="min-w-0 space-y-4">
    <header className="space-y-3 border-b border-slate-200 pb-3">
      <div className="min-w-0">
        <h1 className="text-xl font-bold text-slate-900">مكتبة الوسائط</h1>
        <p className="mt-1.5 text-sm text-slate-600">الصور والفيديو والصوت والوثائق، مع الوسوم والبحث.</p>
      </div>
      {(caps?.enabled || notice || archive || canUpload) && <nav aria-label="أقسام مكتبة الوسائط"
        className="flex w-fit max-w-full flex-wrap gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1">
        <button type="button" aria-pressed={!archive && !uploads} aria-controls={libraryId} className={archive || uploads ? button : primary}
          onClick={() => { setArchive(false); if (uploads) navigateTo.emit('/media'); }}>
          <LibraryBig size={16} className="shrink-0" aria-hidden="true" />مكتبة الوسائط
        </button>
        {(caps?.enabled || notice || archive) && <button type="button" aria-pressed={archive && !uploads} aria-controls={archiveId}
          className={archive && !uploads ? primary : button} onClick={() => { if (uploads) navigateTo.emit('/media'); setArchive(true); }}>
          <Archive size={16} className="shrink-0" aria-hidden="true" />الأرشيف
        </button>}
        {canUpload && <button type="button" aria-pressed={uploads} aria-controls={uploadId} className={uploads ? primary : button}
          onClick={() => navigateTo.emit('/media/field-uploads')}>
          <CloudUpload size={16} className="shrink-0" aria-hidden="true" />الرفع
        </button>}
      </nav>}
    </header>
    <div id={libraryId} hidden={archive || uploads}>{children}</div>
    <div id={uploadId} hidden={!uploads}>
      {uploads && <OfflineMediaQueuePanel key={user.id} userId={user.id} contexts={contexts} />}
    </div>
    <div id={archiveId} hidden={!archive || uploads}>
      {archive && !uploads && (notice ? <section role="alert" className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="font-bold">تعذّر الاتصال بالأرشيف</h2>
        <p className="text-sm text-slate-700">{notice}</p>
        <button type="button" className={button} onClick={retry}>إعادة الاتصال</button>
      </section> : !caps ? <p role="status">جارٍ الاتصال بالأرشيف…</p> : caps.enabled ? <Browser caps={caps} />
        : <p className="text-sm text-slate-700">الأرشيف غير متاح لهذا الحساب.</p>)}
    </div>
  </div>;
}
