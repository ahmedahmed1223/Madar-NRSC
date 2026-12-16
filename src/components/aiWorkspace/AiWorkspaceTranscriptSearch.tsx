import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Captions, Play } from 'lucide-react';
import { z } from 'zod';
import { ApiError, apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { observeWorkspaceAssistantInvalidation } from '../../services/workspaceAssistant';
import { transcriptCuePath, transcriptTimecode } from '../archive/archiveTranscriptCue';

const base = '/api/v1/media-archive';
const capabilities = z.object({ enabled: z.literal(true), transcript: z.literal(true),
  localRanking: z.boolean().optional(),
  play: z.boolean(), binding: z.string().regex(/^[a-f0-9]{64}$/) });
const results = z.object({
  items: z.array(z.object({
    materialId: z.string().regex(/^[\w:.-]{1,200}$/).refine(id => id !== '.' && id !== '..'),
    title: z.string().trim().min(1), canPlay: z.boolean(),
    matches: z.array(z.object({ text: z.string().trim().min(1), startMs: z.int().nonnegative().nullable() })).min(1),
  })),
  nextCursor: z.string().nullable(),
  ranking: z.enum(['lexical', 'semantic', 'hybrid']).optional(),
});
type Search = { binding: string; play: boolean; items: z.infer<typeof results>['items']; partial: boolean };

// References remain in this panel only by default; optional attach feeds explicit workspace evidence review.
export function AiWorkspaceTranscriptSearch({ userId, entry, onOpen, onAttachTranscript }: {
  userId: string; entry: string; onOpen: (path: string) => void;
  onAttachTranscript?: (item: { binding: string; query: string; materialId: string; title: string; startMs: number | null; quote: string }) => void;
}) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<Search>();
  const [limit, setLimit] = useState(12);
  const [order, setOrder] = useState('lexical');
  const [canRank, setCanRank] = useState(false);
  const [applied, setApplied] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);

  function clear() {
    active.current?.abort();
    active.current = null;
    setPage(undefined);
    setLimit(12);
    setApplied('');
    setError('');
    setBusy(false);
  }

  useEffect(() => {
    const stop = observeWorkspaceAssistantInvalidation(listener => dataStore.subscribe(listener), clear);
    return () => { stop(); active.current?.abort(); };
  }, [userId, entry]);

  async function search(event: FormEvent) {
    event.preventDefault();
    const q = query.trim();
    if (q.length < 2 || active.current) return;
    clear();
    if (dataStore.workspaceEntryScope(userId) !== entry) {
      setError('تغيّرت جلسة العمل. أعد فتح المساعد.');
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    const current = () => !controller.signal.aborted && dataStore.workspaceEntryScope(userId) === entry;
    const options = { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]), cache: 'no-store' as const };
    setBusy(true);
    try {
      const caps = capabilities.safeParse(await apiFetch(base + '/capabilities', options));
      if (!current()) return;
      if (!caps.success) {
        setError('البحث في التفريغات غير متاح لهذا الحساب أو المصدر.');
        return;
      }
      const { play, binding } = caps.data;
      setCanRank(!!caps.data.localRanking);
      const params = new URLSearchParams({ q, state: 'all', binding });
      if (caps.data.localRanking && order !== 'lexical') params.set('ranking', order);
      const response = results.parse(await apiFetch(base + '/transcripts?' + params, options));
      if (!current()) return;
      const partial = !!response.nextCursor;
      const items = response.items;
      setApplied(response.ranking ?? 'lexical');
      setPage({ binding, play, items, partial });
    } catch (cause) {
      if (!current()) return;
      setError(cause instanceof ApiError && [401, 403].includes(cause.status) ? 'لا توجد صلاحية لقراءة التفريغات الآن.'
        : cause instanceof ApiError && cause.status === 409 ? 'تغيّر ربط الأرشيف. أعد البحث.'
        : 'تعذّر جلب التفريغات من مشهد. أعد المحاولة.');
    } finally {
      if (active.current === controller) { active.current = null; setBusy(false); }
    }
  }

  return <section aria-label="تفريغات مشهد" className="mb-4 grid min-w-0 gap-2 border-y border-slate-200 py-3 text-sm text-slate-900">
    <h3 className="flex items-center gap-2 font-bold"><Captions size={18} aria-hidden="true" />تفريغات مشهد</h3>
    <p className="text-xs leading-5 text-slate-600">ابحث عن عبارة لفتح موضعها في التسجيل. تظهر النتائج هنا فقط ولا تُرسل إلى النموذج.</p>
    <form className="flex flex-wrap gap-2" onSubmit={search}>
      <input className="min-h-11 min-w-0 flex-1 basis-40 rounded-lg border border-slate-300 bg-white px-3 text-base"
        type="search" aria-label="عبارة من التفريغ" placeholder="عبارة من التفريغ" value={query} maxLength={100}
        onChange={event => { clear(); setQuery(event.target.value); }} />
      {canRank && <select className="min-h-11 rounded-lg border border-slate-300 bg-white px-2" aria-label="ترتيب التفريغات" value={order}
        onChange={event => { clear(); setOrder(event.target.value); }}>
        <option value="lexical">ترتيب مَشهد</option>
        <option value="semantic">حسب المعنى</option>
        <option value="hybrid">النص والمعنى</option>
      </select>}
      <button type="submit" disabled={busy || query.trim().length < 2}
        className="min-h-11 rounded-lg bg-blue-700 px-3 font-bold text-white disabled:opacity-50">بحث في التفريغ</button>
    </form>
    {busy && <p role="status">جارٍ البحث في التفريغات…</p>}
    {page && applied !== order && <p role="status">تعذّر ترتيب النتائج محليًا. نعرض ترتيب مَشهد.</p>}
    {error && <p role="alert" className="text-rose-800">{error}</p>}
    {page && !page.items.length && <p role="status">لا توجد مقاطع مطابقة متاحة لحسابك.</p>}
    {page && page.items.length > 0 && <ul className="grid min-w-0 gap-3" aria-label="مراجع التفريغات">
      {page.items.slice(0, limit).map(item => <li key={item.materialId} className="min-w-0 wrap-anywhere">
        <h4 className="font-bold" dir="auto">{item.title}</h4>
        {item.matches.map((match, index) => {
          const time = match.startMs === null ? null : transcriptTimecode(match.startMs);
          const path = page.play && item.canPlay && match.startMs !== null
            ? transcriptCuePath(page.binding, item.materialId, match.startMs) : undefined;
          return <div className="mt-1 rounded-lg bg-slate-50 px-3 py-2" key={index}>
            <p dir="auto">{match.text}</p>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {path ? <a href={path} aria-label={`فتح ${item.title} من ${time}`}
                className="inline-flex min-h-11 items-center gap-2 font-semibold text-blue-800 underline"
                onClick={event => {
                  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  if (dataStore.workspaceEntryScope(userId) === entry) onOpen(path);
                  else clear();
                }}>
                <Play size={15} aria-hidden="true" />فتح من <bdi className="font-mono">{time}</bdi>
              </a> : <p className="text-xs text-slate-600">{time
                ? <><bdi className="font-mono">{time}</bdi> · التشغيل غير متاح لهذه المادة</>
                : 'التوقيت غير متاح'}</p>}
              {onAttachTranscript && (
                <button
                  type="button"
                  className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-blue-200 bg-white px-2.5 text-xs font-semibold text-blue-800 hover:bg-blue-50"
                  onClick={() => {
                    if (dataStore.workspaceEntryScope(userId) === entry) {
                      onAttachTranscript({
                        binding: page.binding, query: query.trim(),
                        materialId: item.materialId,
                        title: item.title,
                        startMs: match.startMs,
                        quote: match.text.slice(0, 500).trim(),
                      });
                    } else clear();
                  }}
                >
                  {time ? 'إرفاق المقطع مع توقيته' : 'إرفاق الاقتباس'}
                </button>
              )}
            </div>
          </div>;
        })}
      </li>)}
    </ul>}
    {page && limit < page.items.length && <button className="min-h-11 font-semibold underline" type="button"
      onClick={() => setLimit(n => n + 12)}>عرض المزيد من المواد ({page.items.length - limit})</button>}
    {page?.partial && <p>تظهر بعض النتائج. حدّد عبارة أدق أو افتح الأرشيف لمراجعة المزيد.</p>}
  </section>;
}
