import { ChevronDown } from 'lucide-react';
import React, { useEffect, useState } from 'react';

/**
 * Renders a long list a page at a time. After years of work a station holds thousands of guests,
 * tasks, episodes and media items; drawing all of them at once (tens of thousands of DOM nodes)
 * makes the screen slow to open and to scroll. Filters still search the whole list: only the
 * drawing is incremental. The window resets when `resetKey` changes (a new search or filter).
 */
export function useIncremental<T>(items: T[], step = 48, resetKey = '') {
  const [limit, setLimit] = useState(step);
  useEffect(() => setLimit(step), [resetKey, step]);
  return {
    visible: items.length > limit ? items.slice(0, limit) : items,
    remaining: Math.max(0, items.length - limit),
    showMore: () => setLimit((current) => current + step),
    showAll: () => setLimit(items.length),
  };
}

export const ShowMore: React.FC<{ remaining: number; onMore: () => void; onAll?: () => void; noun?: string; className?: string }> = ({ remaining, onMore, onAll, noun = 'عنصر', className = '' }) => {
  if (remaining <= 0) return null;
  return (
    <div className={`flex flex-wrap items-center justify-center gap-2 py-3 ${className}`}>
      <button type="button" onClick={onMore} className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-2 text-sm sm:px-4 font-semibold tabular-nums text-blue-700 transition-colors hover:border-blue-400 hover:bg-blue-50 lg:pointer-fine:min-h-9">
        <ChevronDown className="size-4 shrink-0" aria-hidden />
        عرض المزيد ({remaining} {noun} متبقٍ)
      </button>
      {onAll && remaining > 48 && (
        <button type="button" onClick={onAll} className="min-h-11 px-1.5 sm:px-3 rounded-xl text-sm font-semibold text-blue-700 transition-colors hover:bg-blue-50 lg:pointer-fine:min-h-9">
          عرض الكل
        </button>
      )}
    </div>
  );
};
