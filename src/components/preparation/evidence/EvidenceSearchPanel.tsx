import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, apiFetch } from '../../../services/http';
import { dataStore } from '../../../services/dataStore';
import type { StudioEvidenceHit, StudioEvidenceOrder, StudioEvidenceSearch, StudioEvidenceWorkspace } from '../../../shared/studioEvidence';

export interface EvidenceSearchPanelProps {
  workspace: StudioEvidenceWorkspace;
  userId: string;
  storyId?: string;
  episodeId?: string;
  selectedEvidence?: StudioEvidenceHit[];
  onSelectionChange?: (items: StudioEvidenceHit[]) => void;
  onSelect?: (item: StudioEvidenceHit) => void;
  onOpen?: (item: StudioEvidenceHit) => void;
  entry?: string;
  readOnly?: boolean;
  showArchive?: boolean;
  publishedOnly?: boolean;
  allowWires?: boolean;
}

interface ArchiveImageHit { materialId: string; title: string; mediaKind?: string; canThumbnail?: boolean; contentType?: string }

const kindLabel = { news: 'خبر مدار', wire: 'مادة مصدر', story: 'تغطية', episode: 'حلقة', program: 'برنامج' } as const;

/** Local, permission-filtered search for newsroom/programme evidence. Parent owns persistence/insertion. */
export function EvidenceSearchPanel({ workspace, userId, storyId, episodeId, selectedEvidence = [], onSelectionChange, onSelect, onOpen, entry, readOnly = false, showArchive = true, publishedOnly = false, allowWires = false }: EvidenceSearchPanelProps) {
  const queryId = useId();
  const [query, setQuery] = useState('');
  const [data, setData] = useState<StudioEvidenceSearch | null>(null);
  const [ranking, setRanking] = useState<StudioEvidenceOrder>('lexical');
  const [canRank, setCanRank] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [archiveHits, setArchiveHits] = useState<ArchiveImageHit[]>([]);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveError, setArchiveError] = useState('');
  const [previewId, setPreviewId] = useState('');
  const controller = useRef<AbortController | null>(null);
  const archiveController = useRef<AbortController | null>(null);
  const chips = selectedEvidence.slice(0, 12);
  useEffect(() => {
    setData(null); setArchiveHits([]); setCanRank(false); setRanking('lexical'); setQuery('');
    setError(''); setArchiveError(''); setBusy(false); setArchiveBusy(false);
    return () => { controller.current?.abort(); archiveController.current?.abort(); };
  }, [userId, entry, workspace, storyId, episodeId]);

  async function search(event: React.FormEvent) {
    event.preventDefault();
    controller.current?.abort();
    if (query.trim().length < 2) { setError('أدخل حرفين على الأقل للبحث.'); return; }
    if (entry && dataStore.workspaceEntryScope(userId) !== entry) { setError('انتهت جلسة مساحة العمل. أعد فتح البحث.'); return; }
    const current = new AbortController();
    controller.current = current;
    setBusy(true); setError(''); setData(null);
    try {
      const params = new URLSearchParams({ workspace, q: query.trim(), limit: '12', digest: '1' });
      if (canRank && ranking !== 'lexical') params.set('ranking', ranking);
      if (storyId) params.set('storyId', storyId);
      if (episodeId) params.set('episodeId', episodeId);
      const response = await apiFetch<{ data: StudioEvidenceSearch }>('/api/v1/studio/evidence?' + params, { signal: current.signal });
      if (!current.signal.aborted && (!entry || dataStore.workspaceEntryScope(userId) === entry) && response.data.scope.userId === userId &&
          response.data.scope.dbId === dataStore.workspaceDatabase(userId) && response.data.workspace === workspace) {
        setCanRank(!!response.data.ranking);
        if (!response.data.ranking) setRanking('lexical');
        setData(response.data);
      }
    } catch (failure) {
      if (!current.signal.aborted) setError(failure instanceof ApiError ? failure.message : 'تعذّر البحث في الأدلة المتاحة.');
    } finally {
      if (controller.current === current) { controller.current = null; setBusy(false); }
    }
  }

  async function searchArchiveImages() {
    archiveController.current?.abort();
    if (query.trim().length < 2) { setArchiveError('أدخل حرفين على الأقل للبحث.'); return; }
    if (entry && dataStore.workspaceEntryScope(userId) !== entry) { setArchiveError('انتهت جلسة مساحة العمل. أعد فتح البحث.'); return; }
    const current = new AbortController();
    archiveController.current = current;
    setArchiveBusy(true); setArchiveError(''); setArchiveHits([]); setPreviewId('');
    try {
      const params = new URLSearchParams({ q: query.trim(), type: 'image', limit: '12', state: 'all' });
      const response = await apiFetch<{ items?: unknown[] }>('/api/v1/media-archive/materials?' + params, { signal: current.signal, cache: 'no-store' });
      const safe = (response.items || []).flatMap(value => {
        if (!value || typeof value !== 'object') return [];
        const item = value as Record<string, unknown>;
        return typeof item.materialId === 'string' && /^[\w:.-]{1,200}$/.test(item.materialId) && typeof item.title === 'string'
          ? [{ materialId: item.materialId, title: item.title.slice(0, 300), mediaKind: typeof item.mediaKind === 'string' ? item.mediaKind : undefined,
              canThumbnail: item.canThumbnail === true, contentType: typeof item.contentType === 'string' ? item.contentType : undefined }] : [];
      });
      if (!current.signal.aborted && (!entry || dataStore.workspaceEntryScope(userId) === entry)) setArchiveHits(safe.slice(0, 12));
    } catch (failure) {
      if (!current.signal.aborted) setArchiveError(failure instanceof ApiError ? failure.message : 'تعذّر البحث في أرشيف الوسائط.');
    } finally {
      if (archiveController.current === current) { archiveController.current = null; setArchiveBusy(false); }
    }
  }

  function toggle(item: StudioEvidenceHit) {
    const present = chips.some(selected => selected.kind === item.kind && selected.id === item.id);
    const next = present ? chips.filter(selected => selected.kind !== item.kind || selected.id !== item.id) : [...chips, item].slice(-12);
    onSelectionChange?.(next);
    if (!present) onSelect?.(item);
  }

  return <section dir="rtl" aria-label="البحث في الأدلة" className="space-y-3 text-sm">
    <div>
      <h3 className="font-bold text-slate-900">الأدلة والمصادر</h3>
      <p className="text-xs text-slate-600">بحث في السجلات والمصادر التي تسمح بها صلاحيات حسابك ومحطتك.</p>
    </div>
    <form onSubmit={event => void search(event)} className="flex flex-wrap gap-2">
      <label className="sr-only" htmlFor={queryId}>ابحث في الأدلة</label>
      <input id={queryId} value={query} onChange={event => {
        controller.current?.abort(); setBusy(false); setData(null); setQuery(event.target.value);
      }} maxLength={100}
        className="min-h-11 min-w-0 flex-[1_1_11rem] rounded-lg border border-slate-300 bg-white px-3 text-start text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600" placeholder="عنوان، اسم، أو عبارة من المادة" />
      {canRank && <select aria-label="ترتيب أدلة الصفحة" disabled={busy} value={ranking}
        onChange={event => setRanking(event.target.value as StudioEvidenceOrder)}
        className="min-h-11 max-w-full rounded-lg border border-slate-300 bg-white px-2 text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100">
        <option value="lexical">ترتيب نصّي</option>
        <option value="semantic">حسب المعنى</option>
        <option value="hybrid">النص والمعنى</option>
      </select>}
      <button type="submit" disabled={busy} className="min-h-11 rounded-lg bg-blue-600 px-4 font-semibold text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50">{busy ? 'جارٍ البحث…' : 'بحث'}</button>
    </form>
    {data?.ranking && <p role="status" className="text-xs leading-5 text-slate-600 dark:text-slate-300">
      {data.ranking.applied !== data.ranking.requested
        ? 'بقي الترتيب النصّي. تعذّرت المقارنة المحلية أو لم يتوفر مقتطفان منشوران صالحان للمقارنة.'
        : data.ranking.applied === 'lexical'
          ? 'يمكنك إعادة ترتيب الأخبار المنشورة في هذه الصفحة حسب المعنى، محليًا على خادم مدار.'
          : data.ranking.applied === 'semantic' ? 'رُتّبت مقتطفات الصفحة محليًا حسب المعنى.' : 'جُمعت الصلة النصيّة والدلالية لترتيب مقتطفات هذه الصفحة محليًا.'}
    </p>}
    {showArchive && <div className="space-y-2 border-t border-slate-200 pt-3">
      <button type="button" disabled={archiveBusy} onClick={() => void searchArchiveImages()} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-800 disabled:opacity-50">
        {archiveBusy ? 'جارٍ البحث في أرشيف الصور…' : 'البحث في أرشيف الصور'}
      </button>
      <p className="text-xs text-slate-600">المعاينة عبر وسيط الأرشيف المعتمد. صور الأرشيف لا تُضاف إلى الأدلة التي يرسلها المساعد.</p>
      {archiveError && <p role="alert" className="text-rose-700">{archiveError}</p>}
      {archiveHits.length > 0 && <ul className="grid gap-2 sm:grid-cols-2">{archiveHits.map(item => {
        const previewUrl = '/api/v1/media-archive/materials/' + encodeURIComponent(item.materialId) + '/thumbnail';
        const canPreview = item.canThumbnail && (item.mediaKind === 'image' || item.contentType?.startsWith('image/'));
        return <li key={item.materialId} className="rounded-lg border border-slate-200 p-3">
          <p className="font-semibold wrap-anywhere">{item.title}</p>
          {canPreview && <>
            <button type="button" className="mt-2 min-h-11 rounded text-blue-700 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-blue-600" aria-expanded={previewId === item.materialId} onClick={() => setPreviewId(previewId === item.materialId ? '' : item.materialId)}>
              {previewId === item.materialId ? 'إخفاء المعاينة' : 'معاينة الصورة'}
            </button>
            {previewId === item.materialId && <img src={previewUrl} alt={`معاينة ${item.title}`} className="mt-2 max-h-64 w-full rounded-lg bg-slate-100 object-contain" loading="lazy" />}
          </>}
        </li>;
      })}</ul>}
    </div>}
    {error && <p role="alert" className="text-rose-700">{error}</p>}
    {busy && <p role="status">جارٍ البحث في السجلات المسموح بها…</p>}
    {data && <div className="space-y-2">
      {data.digest && <details className="rounded-xl border border-slate-300 p-3 text-sm dark:border-slate-600">
        <summary className="cursor-pointer font-semibold">اسأل أرشيف الأخبار · اقتباسات موثّقة</summary>
        {data.digest.quotes.length < data.digest.minimum
          ? <p className="mt-2" role="status">الأدلة غير كافية. نحتاج إلى {data.digest.minimum} مواد منشورة مختلفة على الأقل. جرّب عبارة أوسع.</p>
          : <ol className="mt-2 space-y-3">{data.digest.quotes.map(ref => {
            const hit = data.items.find(item => item.kind === 'news' && item.id === ref.source);
            return <li key={ref.source}>
              <blockquote dir="auto" className="wrap-anywhere leading-7">«{ref.quote}» <bdi>[{ref.number}]</bdi></blockquote>
              {hit && onOpen ? <button type="button" className="min-h-9 text-start text-blue-800 underline dark:text-blue-200"
                onClick={() => onOpen(hit)}>[{ref.number}] {ref.title}</button> : <p>[{ref.number}] {ref.title}</p>}
            </li>;
          })}</ol>}
      </details>}
      <p className="text-xs text-slate-600">{data.total ? `عُثر على ${data.total} نتيجة` : 'لا توجد نتائج في نطاقك الحالي.'}</p>
      {data.partial && <p role="status" className="text-xs text-amber-800">النتائج جزئية: فُحصت أول 2,000 مادة في مجموعة واحدة أو أكثر. استخدم عبارة أدق أو حدّد السياق.</p>}
      <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200">
        {data.items.map(item => {
          const checked = chips.some(selected => selected.kind === item.kind && selected.id === item.id);
          const attachable = publishedOnly
            ? (item.kind === 'news' && !!item.publishedExcerpt) || (allowWires && item.kind === 'wire' && item.canAttach !== false)
            : item.canAttach !== false;
          return <li key={`${item.kind}:${item.id}`} className={`flex min-h-14 min-w-0 items-start gap-2 p-3${checked ? " bg-blue-50" : ""}`}>
            {!readOnly && <label className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-lg hover:bg-blue-100 focus-within:outline-2 focus-within:outline-blue-600 has-disabled:cursor-not-allowed">
              <input type="checkbox" aria-label={`اختيار ${kindLabel[item.kind]}: ${item.title}`} checked={checked} disabled={!attachable}
                onChange={() => toggle(item)} className="size-5 accent-blue-600 disabled:opacity-40" />
            </label>}
            <div className="min-w-0 flex-1">
              {onOpen && (readOnly || item.kind === 'story')
                ? <button type="button" onClick={() => onOpen(item)} className="font-semibold text-blue-700 hover:underline wrap-anywhere">{item.title}</button>
                : <a href={item.href} className="font-semibold text-blue-700 hover:underline wrap-anywhere">{item.title}</a>}
              <p className="mt-1 text-xs text-slate-600">{kindLabel[item.kind]}{item.source ? ` · ${item.source}` : ''}{item.eventDate ? ` · حدث: ${item.eventDate}` : ''}{item.publishedAt ? ` · نشر: ${item.publishedAt}` : ''}{item.retrievedAt ? ` · جلب: ${item.retrievedAt}` : ''}</p>
              {item.excerpt ? <p dir="auto" className="mt-1 wrap-anywhere text-xs leading-5 text-slate-700">{item.excerpt}</p>
                : item.kind === 'wire' && <p className="mt-1 text-xs text-slate-600">وصل العنوان دون نص من المصدر.</p>}
              {!readOnly && !attachable && <p className="mt-1 text-xs text-amber-800">{publishedOnly && item.kind === 'wire' && !allowWires ? 'للمعاينة فقط. يمكن إرفاق مقتطف من خبر منشور بعد مراجعته.' : publishedOnly && item.kind !== 'wire' ? 'تتاح الإضافة من الأخبار المنشورة المتاحة للحساب.' : item.attachReason || 'لا يمكن استخدام هذه المادة في سياق المساعد.'}</p>}
            </div>
          </li>;
        })}
      </ul>
    </div>}
    {!readOnly && chips.length > 0 && <div className="space-y-1" aria-label="الأدلة المختارة">
      <h4 className="font-semibold">مختار لهذه الجلسة</h4>
      <ul className="flex flex-wrap gap-2">{chips.map(item => <li className="min-w-0 max-w-full" key={`${item.kind}:${item.id}`}>
        <button type="button" onClick={() => toggle(item)} className="min-h-11 max-w-full rounded-lg border border-blue-200 bg-blue-50 px-3 text-start text-xs text-blue-900 wrap-anywhere hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600" aria-label={`إزالة ${item.title} من الأدلة المختارة`}>
          {kindLabel[item.kind]}: {item.title} <span aria-hidden="true">×</span>
        </button>
      </li>)}</ul>
    </div>}
  </section>;
}
