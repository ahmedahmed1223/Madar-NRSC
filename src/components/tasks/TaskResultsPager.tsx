import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export type TaskPageSize = '25' | '50';

const button = 'inline-flex min-h-11 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';

export function useTaskResultsPage<T>(items: readonly T[], pageSize: TaskPageSize, resetKey: string) {
  const size = Number(pageSize);
  const key = JSON.stringify([resetKey, pageSize]);
  const [position, setPosition] = useState({ key, page: 1 });
  const pages = Math.max(1, Math.ceil(items.length / size));
  const page = position.key === key ? Math.min(position.page, pages) : 1;
  const offset = (page - 1) * size;
  return {
    page, pages, first: items.length ? offset + 1 : 0,
    last: Math.min(offset + size, items.length), total: items.length,
    items: items.slice(offset, offset + size),
    onPage: (next: number) => setPosition({ key, page: Math.max(1, Math.min(next, pages)) }),
  };
}

export function TaskResultsPager({ page, pages, first, last, total, pageSize, onPage, onPageSize, canLoadMore, onLoadMore }: {
  page: number; pages: number; first: number; last: number; total: number; pageSize: TaskPageSize;
  onPage: (value: number) => void; onPageSize: (size: TaskPageSize) => void;
  canLoadMore?: boolean; onLoadMore?: () => Promise<unknown>;
}) {
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  async function load() {
    if (loading || !onLoadMore) return;
    setLoading(true);
    setFailed(false);
    try { await onLoadMore(); }
    catch { setFailed(true); }
    finally { setLoading(false); }
  }
  return <nav aria-label="صفحات نتائج المهام" className="grid min-w-0 gap-2 border-t border-slate-200 bg-white p-3 text-sm sm:flex sm:flex-wrap sm:items-center sm:justify-between">
    <p role="status" className="text-slate-700 tabular-nums">
      {total ? <>عرض <bdi>{first}–{last}</bdi> من <bdi>{total}</bdi> نتيجة{canLoadMore ? ' محمّلة' : ''}</> : 'لا نتائج للعرض'}
    </p>
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <button type="button" className={button} disabled={page === 1} onClick={() => onPage(page - 1)}><ChevronRight size={16} aria-hidden="true" />السابق</button>
      <span className="text-xs text-slate-700 tabular-nums" aria-label={'صفحة ' + page + ' من ' + pages}><bdi>{page} / {pages}</bdi></span>
      <button type="button" className={button} disabled={page === pages} onClick={() => onPage(page + 1)}>التالي<ChevronLeft size={16} aria-hidden="true" /></button>
      <label className="inline-flex min-w-0 items-center gap-2 text-xs font-semibold">حجم الصفحة
        <select className={button} aria-label="عدد العناصر في الصفحة" value={pageSize} onChange={event => onPageSize(event.target.value as TaskPageSize)}>
          <option value="25">25</option><option value="50">50</option>
        </select>
      </label>
      {canLoadMore && <button className={button} type="button" disabled={loading} onClick={() => void load()}>
        {loading ? 'جارٍ التحميل…' : failed ? 'إعادة محاولة التحميل' : 'تحميل دفعة أخرى'}
      </button>}
    </div>
    {failed && <p role="alert" className="text-rose-800">تعذّر تحميل دفعة أخرى من النتائج.</p>}
  </nav>;
}
