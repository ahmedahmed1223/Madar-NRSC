import { useMemo, useState } from 'react';
import { fieldIntake } from '../../shared/newsWorkflow';
import { ArrowUpLeft, ChevronLeft, ChevronRight } from 'lucide-react';
import type { Category, NewsItem } from '../../types';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { Badge } from '../common/Badge';
import { FilterTabs, type FilterTab } from '../common/FilterTabs';

type Queue = 'DRAFT' | 'UNDER_REVIEW' | 'APPROVED' | 'PUBLISHED';
const PAGE_SIZE = 6;
const QUEUES: FilterTab<Queue>[] = [
  { id: 'DRAFT', label: 'مسودات قيد العمل', tone: 'slate' },
  { id: 'UNDER_REVIEW', label: 'بانتظار المراجعة', tone: 'amber' },
  { id: 'APPROVED', label: 'معتمد للنشر', tone: 'blue' },
  { id: 'PUBLISHED', label: 'تم النشر', tone: 'emerald' },
];

export function EditorialQueuePreview({ items, categories, onOpen, onOpenList }: {
  items: NewsItem[];
  categories: Category[];
  onOpen: (id: string) => void;
  onOpenList: () => void;
}) {
  const [active, setActive] = useState<Queue>('UNDER_REVIEW');
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(0);
  const categoryNames = useMemo(() => new Map(categories.map(item => [item.id, item.nameAr])), [categories]);
  const selected = categoryNames.has(category) ? category : '';
  const { tabs, rows } = useMemo(() => {
    const queues: Record<Queue, NewsItem[]> = { DRAFT: [], UNDER_REVIEW: [], APPROVED: [], PUBLISHED: [] };
    for (const item of items) {
      if (item.deletedAt || !Object.hasOwn(queues, item.status) || (item.status === 'UNDER_REVIEW' && fieldIntake(item))) continue;
      if (selected && item.categoryId !== selected &&
          (categoryNames.has(item.categoryId) || item.categoryName !== categoryNames.get(selected))) continue;
      queues[item.status as Queue].push(item);
    }
    return { tabs: QUEUES.map(tab => ({ ...tab, count: queues[tab.id].length })), rows: queues[active] };
  }, [items, active, selected, categoryNames]);
  const lastPage = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const from = currentPage * PAGE_SIZE;
  const visible = rows.slice(from, from + PAGE_SIZE);
  const number = new Intl.NumberFormat(appLocale());
  const time = new Intl.DateTimeFormat(appLocale(), { ...zoneOptions(), hour: '2-digit', minute: '2-digit' });

  return (
    <section aria-labelledby="dashboard-editorial-queue" className="midone-panel midone-dashboard-editorial min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <header className="flex flex-wrap items-center justify-between gap-x-3">
        <h3 id="dashboard-editorial-queue" className="text-base font-bold text-slate-900">طوابير سير العمل التحريري</h3>
        <button type="button" onClick={onOpenList} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-bold text-blue-700 hover:bg-blue-50">
          قائمة الأخبار <ArrowUpLeft className="size-4" aria-hidden />
        </button>
      </header>
      <FilterTabs label="حالة الخبر" tabs={tabs} active={active} onChange={status => { setActive(status); setPage(0); }} />
      {categories.length > 0 && <label className="grid max-w-xs gap-1 text-xs font-semibold text-slate-700">
        التصنيف
        <select value={selected} onChange={event => { setCategory(event.target.value); setPage(0); }}
          className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900">
          <option value="">كل التصنيفات</option>
          {categories.map(item => <option key={item.id} value={item.id}>{item.nameAr}</option>)}
        </select>
      </label>}

      {visible.length ? <ul aria-label="مواد الطابور" className="midone-dashboard-editorial-rows divide-y divide-slate-200 border-y border-slate-200">
        {visible.map(item => {
          const updated = Date.parse(item.updatedAt);
          return <li key={item.id}>
            <button type="button" onClick={() => onOpen(item.id)}
              className="midone-dashboard-editorial-row group flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg p-2.5 text-start hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600">
              <span className="grid min-w-0 flex-1 gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-slate-900 [overflow-wrap:anywhere] group-hover:text-blue-700">{item.title}</span>
                  {['URGENT', 'CRITICAL'].includes(item.priority) && <Badge variant="danger" size="sm">{item.priority === 'CRITICAL' ? 'حرج' : 'عاجل'}</Badge>}
                </span>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-700 [overflow-wrap:anywhere]">
                  <span>{categoryNames.get(item.categoryId) || item.categoryName || 'عام'}</span>
                  <span>{item.authorName}</span>
                  {Number.isFinite(updated) && <span className="tabular-nums">آخر تحديث {time.format(updated)}</span>}
                </span>
              </span>
              <ArrowUpLeft aria-hidden className="size-4 shrink-0 text-slate-500 group-hover:text-blue-700" />
            </button>
          </li>;
        })}
      </ul> : <div className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-sm text-slate-700">
        لا مواد في هذا الطابور{selected ? ' ضمن التصنيف المحدّد' : ''}.
        {selected && <button type="button" onClick={() => { setCategory(''); setPage(0); }}
          className="ms-2 min-h-11 rounded-lg px-2 font-semibold text-blue-700 hover:bg-blue-50">عرض كل التصنيفات</button>}
      </div>}

      {lastPage > 0 && <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-xs tabular-nums text-slate-700">{number.format(from + 1)}–{number.format(from + visible.length)} من {number.format(rows.length)}</p>
        <div className="flex items-center gap-1">
          <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}
            className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-semibold text-blue-700 enabled:hover:bg-blue-50 disabled:text-slate-500">
            <ChevronRight className="size-4" aria-hidden /> السابق
          </button>
          <button type="button" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}
            className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-semibold text-blue-700 enabled:hover:bg-blue-50 disabled:text-slate-500">
            التالي <ChevronLeft className="size-4" aria-hidden />
          </button>
        </div>
      </div>}
    </section>
  );
}
