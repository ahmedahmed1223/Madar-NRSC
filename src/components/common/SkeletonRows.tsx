import React from 'react';

interface SkeletonRowsProps {
  label: string;
  rows?: number;
  className?: string;
  variant?: 'list' | 'cards';
}

export const SkeletonRows: React.FC<SkeletonRowsProps> = ({
  label,
  rows = 3,
  className = '',
  variant = 'list',
}) => {
  const count = Math.max(1, rows);
  if (variant === 'cards') {
    return (
      <div
        role="status"
        aria-busy="true"
        className={`grid gap-3 sm:grid-cols-2 lg:grid-cols-3 ${className}`.trim()}
      >
        <span className="sr-only">{label}</span>
        {Array.from({ length: count }).map((_, index) => (
          <div
            key={index}
            aria-hidden="true"
            className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 motion-safe:animate-pulse"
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
    <div role="status" aria-busy="true" className={`space-y-3 ${className}`.trim()}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }).map((_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="flex items-center justify-between gap-4 rounded-xl border border-slate-200/80 bg-white/80 p-3 motion-safe:animate-pulse"
        >
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-3.5 w-2/3 rounded-md bg-slate-200/80" />
            <div className="h-3 w-1/3 rounded-md bg-slate-200/70" />
          </div>
          <div className="h-8 w-20 shrink-0 rounded-lg bg-slate-200/70" />
        </div>
      ))}
    </div>
  );
};
