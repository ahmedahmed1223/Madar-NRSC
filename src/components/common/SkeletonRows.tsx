import React from 'react';

interface SkeletonRowsProps {
  label: string;
  rows?: number;
  className?: string;
  variant?: 'list' | 'cards';
  showLabel?: boolean;
}

export const SkeletonRows: React.FC<SkeletonRowsProps> = ({
  label,
  rows = 3,
  className = '',
  variant = 'list',
  showLabel = false,
}) => {
  const count = Math.max(1, rows);
  const status = <span className={showLabel ? 'col-span-full text-sm font-semibold text-slate-600' : 'sr-only'}>{label}</span>;
  if (variant === 'cards') {
    return (
      <div
        role="status"
        aria-busy="true"
        className={`loading-preview grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3 ${className}`.trim()}
      >
        {status}
        {Array.from({ length: count }).map((_, index) => (
          <div
            key={index}
            aria-hidden="true"
            className="min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-4"
          >
            <div className="flex items-center gap-3">
              <div className="size-10 shrink-0 rounded-full bg-slate-200/80" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="h-3.5 w-3/4 rounded-md bg-slate-200/80" />
                <div className="h-3 w-1/2 rounded-md bg-slate-200/70" />
              </div>
            </div>
            <div className="space-y-2">
              <div className="h-3 w-full rounded-md bg-slate-200/70" />
              <div className="h-3 w-2/3 rounded-md bg-slate-200/60" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div role="status" aria-busy="true" className={`loading-preview min-w-0 space-y-3 ${className}`.trim()}>
      {status}
      {Array.from({ length: count }).map((_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="flex items-center justify-between gap-4 rounded-xl border border-slate-200/80 bg-white/80 p-3"
        >
          <div className="min-w-0 flex-1 space-y-2">
            <div className={`h-3.5 rounded-md bg-slate-200/80 ${index % 2 ? 'w-1/2' : 'w-2/3'}`} />
            <div className="h-3 w-1/3 rounded-md bg-slate-200/70" />
          </div>
          <div className="h-8 w-20 max-w-1/3 shrink-0 rounded-lg bg-slate-200/70" />
        </div>
      ))}
    </div>
  );
};
