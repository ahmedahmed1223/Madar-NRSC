import React, { useRef } from 'react';
import { useUiStyle } from '../../hooks/useUiStyle';
import { ChangingCount } from './ChangingCount';

export type TabTone = 'blue' | 'amber' | 'red' | 'emerald' | 'violet' | 'sky' | 'slate' | 'rose';

export interface FilterTab<K extends string = string> {
  id: K;
  label: string;
  count?: number;
  tone?: TabTone;
  /** Secondary tabs (archive, trash…) sit after a divider. */
  secondary?: boolean;
}

const DOT: Record<TabTone, string> = {
  blue: 'bg-blue-500',
  amber: 'bg-amber-500',
  red: 'bg-red-500',
  emerald: 'bg-emerald-500',
  violet: 'bg-violet-500',
  sky: 'bg-sky-500',
  slate: 'bg-slate-400',
  rose: 'bg-rose-500',
};
const ACTIVE_COUNT_MODERN: Record<TabTone, string> = {
  blue: 'bg-black/20 text-white',
  amber: 'bg-black/20 text-white',
  red: 'bg-black/20 text-white',
  emerald: 'bg-black/20 text-white',
  violet: 'bg-black/20 text-white',
  sky: 'bg-black/20 text-white',
  slate: 'bg-black/20 text-white',
  rose: 'bg-black/20 text-white',
};
const ACTIVE_COUNT_CLASSIC: Record<TabTone, string> = {
  blue: 'bg-blue-100 text-blue-800',
  amber: 'bg-amber-100 text-amber-800',
  red: 'bg-red-100 text-red-700',
  emerald: 'bg-emerald-100 text-emerald-800',
  violet: 'bg-violet-100 text-violet-800',
  sky: 'bg-sky-100 text-sky-800',
  slate: 'bg-slate-200 text-slate-700',
  rose: 'bg-rose-100 text-rose-700',
};

/**
 * Status filter as one calm segmented bar: a coloured dot per status, the count in a pill
 * (dimmed when empty), secondary views after a divider, all inside one container (wrapping
 * when narrow); on phones it becomes a single dropdown. Arrow keys, Home and End move.
 */
export function FilterTabs<K extends string>({
  tabs,
  active,
  onChange,
  label,
  className = '',
  visibleOnMobile = false,
}: {
  tabs: FilterTab<K>[];
  active: K;
  onChange: (id: K) => void;
  label: string;
  className?: string;
  visibleOnMobile?: boolean;
}) {
  const { isClassic } = useUiStyle();
  const listRef = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const buttons = Array.from(listRef.current!.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const i = buttons.indexOf(e.currentTarget);
    let next: number;
    if (e.key === 'ArrowLeft') next = (i + 1) % buttons.length;
    else if (e.key === 'ArrowRight') next = (i - 1 + buttons.length) % buttons.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = buttons.length - 1;
    else return;
    e.preventDefault();
    buttons[next].focus();
    onChange(buttons[next].dataset.tab as K);
  };

  return (
    <div className={'midone-filter-shell min-w-0 max-w-full ' + className}>
      {!visibleOnMobile && <label className="grid min-w-0 gap-1 sm:hidden">
        <span className="text-xs font-semibold text-slate-600">{label}</span>
        <select aria-label={label} value={active} onChange={(e) => onChange(e.target.value as K)} className="block w-full min-w-0 min-h-11 px-3 rounded-lg border border-slate-300 bg-white text-base font-semibold text-slate-800 focus-visible:ring-2 focus-visible:ring-blue-500">
          {tabs.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
              {t.count !== undefined ? ` (${t.count})` : ''}
            </option>
          ))}
        </select>
      </label>}

      <div
        ref={listRef}
        role="tablist"
        aria-label={label}
        className={(visibleOnMobile ? 'flex' : 'hidden sm:flex') + (isClassic
          ? ' min-w-0 flex-wrap items-center gap-0.5 max-w-full w-fit p-1 bg-slate-100 border border-slate-200 rounded-2xl text-xs font-semibold'
          : ' workspace-filters min-w-0 flex-wrap items-center gap-0.5 max-w-full w-fit p-1 bg-white border border-slate-200/90 shadow-2xs rounded-2xl text-xs font-semibold')}
      >
        {(() => {
          const renderTab = (t: FilterTab<K>) => {
            const on = t.id === active;
            const tone = t.tone || 'slate';
            const empty = t.count === 0;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                data-tab={t.id}
                aria-selected={on}
                tabIndex={on ? 0 : -1}
                onClick={() => onChange(t.id)}
                onKeyDown={onKeyDown}
                className={`${visibleOnMobile ? 'min-h-11 sm:min-h-9' : 'min-h-9'} max-w-full inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-start transition-colors ${
                  on
                    ? (isClassic ? 'bg-blue-50 text-blue-900 ring-1 ring-inset ring-blue-400' : 'bg-blue-600 text-white shadow-2xs')
                    : (isClassic ? 'text-slate-600 hover:text-slate-900 hover:bg-white/70' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80')
                }`}
              >
                {t.tone && <span aria-hidden className={`w-1.5 h-1.5 rounded-full ${on && !isClassic ? 'bg-white' : DOT[tone]}`} />}
                <span className="min-w-0 [overflow-wrap:anywhere]">{t.label}</span>
                {t.count !== undefined && (
                  <ChangingCount value={t.count}
                    className={`min-w-5 px-1.5 py-px rounded-full text-2xs font-bold text-center tabular-nums ${
                      on
                        ? (isClassic ? ACTIVE_COUNT_CLASSIC[tone] : ACTIVE_COUNT_MODERN[tone])
                        : empty
                          ? 'text-slate-500'
                          : (isClassic ? 'bg-slate-200/80 text-slate-700' : 'bg-slate-100 text-slate-700')
                    }`}
                  />
                )}
              </button>
            );
          };
          const main = tabs.filter((t) => !t.secondary);
          const more = tabs.filter((t) => t.secondary);
          return (
            <>
              <div role="presentation" className="flex min-w-0 flex-wrap items-center gap-0.5">
                {main.map(renderTab)}
              </div>
              {more.length > 0 && (
                // Secondary views stay together and wrap as one group.
                <div role="presentation" className="flex min-w-0 flex-wrap items-center gap-0.5 border-s border-slate-300 ps-1 ms-0.5">
                  {more.map(renderTab)}
                </div>
              )}
            </>
          );
        })()}
      </div>
    </div>
  );
}
