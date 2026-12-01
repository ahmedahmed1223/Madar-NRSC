import { ChevronLeft, ChevronRight } from 'lucide-react';
import { appLocale } from '../../shared/dateFormat';
import { WORK_LOG_PAGE_SIZES, type WorkLogPage, type WorkLogPageSize } from '../../shared/workLogListFilters';

const action = 'flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40';

export function WorkLogPagination({ pagination, busy, onChange }: {
  pagination: WorkLogPage;
  busy?: boolean;
  onChange: (page: number, pageSize: WorkLogPageSize) => void;
}) {
  const { page, pageSize, total, totalPages } = pagination;
  const offset = (page - 1) * pageSize;
  const count = new Intl.NumberFormat(appLocale());
  return <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-3 py-3 sm:px-5">
    <p aria-live="polite" className="text-sm text-slate-700">
      {total ? <>{count.format(offset + 1)}–{count.format(Math.min(offset + pageSize, total))} من {count.format(total)}</> : 'صفر نتائج'}
    </p>
    <nav aria-label="صفحات سجل العمل" className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">نتائج في الصفحة
        <select className="min-h-11 rounded-lg border border-slate-300 bg-white px-2" value={pageSize} disabled={busy}
          onChange={event => onChange(1, Number(event.target.value) as WorkLogPageSize)}>
          {WORK_LOG_PAGE_SIZES.map(size => <option value={size} key={size}>{count.format(size)}</option>)}
        </select>
      </label>
      <button type="button" className={action} aria-label="الصفحة السابقة" title="الصفحة السابقة" disabled={busy || page === 1}
        onClick={() => onChange(page - 1, pageSize)}><ChevronRight size={18} aria-hidden="true" /></button>
      <button type="button" className={action} aria-label="الصفحة التالية" title="الصفحة التالية" disabled={busy || page === totalPages}
        onClick={() => onChange(page + 1, pageSize)}><ChevronLeft size={18} aria-hidden="true" /></button>
    </nav>
  </footer>;
}
