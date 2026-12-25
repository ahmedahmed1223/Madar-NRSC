import { useId, useRef, useState, type ReactNode } from 'react';
import { ArrowDownUp, ListFilter, Search, X } from 'lucide-react';
import { TASK_SORT_OPTIONS, type TaskSort } from './taskUiHelpers';

export const taskFilterInput = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-800 focus-visible:outline-2 focus-visible:outline-blue-600';
export const taskFilterButton = 'inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600';

export interface TaskFilterChip { label: string; clear: () => void }

export function TaskFilterToolbar({ searchQuery, onSearch, unified, sort, onSort, chips, onReset, savedViews, children }: {
  searchQuery: string; onSearch: (value: string) => void; unified: boolean; sort: TaskSort; onSort: (value: TaskSort) => void;
  chips: TaskFilterChip[]; onReset: () => void; savedViews?: ReactNode; children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const filters = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const panelId = useId();
  const dismiss = () => { setExpanded(false); filters.current?.focus(); };
  return <div className="midone-toolbar midone-task-filter grid min-w-0 gap-3 rounded-xl border border-slate-200 bg-white p-2.5">
    <div className="workspace-actions task-quick-filters flex min-w-0 flex-wrap items-center gap-2">
      <div className="relative min-w-0 basis-full sm:flex-1 sm:basis-56">
        <Search size={17} aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-slate-500" />
        <input ref={search} id="tasks-search-input" type="search" aria-label={unified ? 'بحث في عملي الموحّد' : 'بحث في المهام'} value={searchQuery}
          maxLength={160} onChange={event => onSearch(event.target.value)} placeholder="ابحث باسم العمل أو المكلّف أو الرقم"
          className={taskFilterInput + ' pe-12 ps-9 [&::-webkit-search-cancel-button]:hidden'} />
        {searchQuery && <button type="button" aria-label="مسح البحث" onClick={() => { onSearch(''); search.current?.focus(); }}
          className="absolute end-0 top-0 inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600"><X size={17} aria-hidden="true" /></button>}
      </div>
      <button ref={filters} type="button" className={taskFilterButton} aria-expanded={expanded} aria-controls={panelId}
        onClick={() => setExpanded(open => !open)}>
        <ListFilter size={16} aria-hidden="true" />الفلاتر {chips.length > 0 && <bdi className="text-blue-800">{chips.length}</bdi>}
      </button>
      <label className="relative min-w-0 flex-1 sm:flex-none">
        <ArrowDownUp size={16} aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-slate-600" />
        <select aria-label="ترتيب المهام" className={taskFilterInput + ' ps-9'} value={sort} onChange={event => onSort(event.target.value as TaskSort)}>
          {TASK_SORT_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>
    </div>
    {savedViews && <div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-slate-200 pt-2 empty:hidden">{savedViews}</div>}
    <div id={panelId} hidden={!expanded} onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); dismiss(); }
    }} className="midone-task-filter-details rounded-lg border border-slate-200 p-3">
      {children}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className={taskFilterButton} onClick={onReset}>إعادة ضبط الفلاتر</button>
        <button type="button" className={taskFilterButton + ' border-blue-500 text-blue-800'} onClick={dismiss}>عرض النتائج</button>
      </div>
    </div>
    {chips.length > 0 && <ul aria-label="الفلاتر النشطة" className="flex min-w-0 flex-wrap gap-2">
      {chips.map(({ label, clear }) => <li key={label} className="flex min-w-0 max-w-full items-center rounded-lg bg-blue-50 ps-2 text-xs font-semibold text-blue-800">
        <bdi className="min-w-0 [overflow-wrap:anywhere]">{label}</bdi>
        <button type="button" aria-label={'إزالة فلتر ' + label} onClick={() => { clear(); filters.current?.focus(); }}
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-600"><X size={15} aria-hidden="true" /></button>
      </li>)}
    </ul>}
  </div>;
}
