import { appLocale, zoneOptions } from '../shared/dateFormat';
import React, { useEffect, useState } from 'react';
import { Printer, Search, Sparkles, X } from 'lucide-react';
import type { User } from '../types';
import { RELEASES, type ReleaseItem } from '../content/whatsNew';
import { markWhatsNewSeen } from '../services/whatsNewSeen';
import { AppUpdatesPanel } from '../components/settings/AppUpdatesPanel';
import { RbacService } from '../services/rbacService';
import { matchesQuery } from '../shared/search';
import { useUiStyle } from '../hooks/useUiStyle';

const KIND = {
  new: { label: 'جديد', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  improved: { label: 'تحسين', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  fixed: { label: 'إصلاح', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
} as const;

type ChangeKind = keyof typeof KIND;

function ReleaseNotesList({ items }: { items: ReleaseItem[] }) {
  return (
    <ul className="space-y-2">
      {items.map((item, index) => (
        <li key={index} className="flex items-start gap-2 text-sm text-slate-700 leading-relaxed">
          <span className={`shrink-0 mt-0.5 px-1.5 py-0.5 rounded-md border text-2xs font-bold ${KIND[item.kind].cls}`}>{KIND[item.kind].label}</span>
          <span>{item.text}</span>
        </li>
      ))}
    </ul>
  );
}

/** Release notes; opening the page clears the «new» badge for this user. */
export const WhatsNewView: React.FC<{ currentUser: User }> = ({ currentUser }) => {
  const { isClassic } = useUiStyle();
  useEffect(() => markWhatsNewSeen(currentUser.id), [currentUser.id]);
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | ChangeKind>('all');

  const matchItem = (r: (typeof RELEASES)[number], it: ReleaseItem, sectionTitle?: string) =>
    (kindFilter === 'all' || it.kind === kindFilter) &&
    (!query.trim() || matchesQuery(query, r.version, r.title, sectionTitle, it.text));

  const filtered = RELEASES.map((r) => {
    if (r.sections) {
      const sections = r.sections
        .map((s) => ({ ...s, items: s.items.filter((it) => matchItem(r, it, s.title)) }))
        .filter((s) => s.items.length > 0);
      return { ...r, sections, items: sections.flatMap((s) => s.items) };
    }
    return { ...r, items: r.items.filter((it) => matchItem(r, it)) };
  }).filter((r) => r.items.length > 0);

  return (
    <div className={isClassic ? 'space-y-5 max-w-3xl' : 'space-y-5 max-w-4xl'}>
      <div className={isClassic
        ? 'flex flex-wrap items-end justify-between gap-3'
        : 'flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5 shadow-2xs'}>
        {isClassic ? (
          <div>
            <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-amber-500" />
              ما الجديد
            </h1>
            <p className="text-xs text-slate-500 mt-1">آخر التحديثات والتحسينات في النظام.</p>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl border border-blue-200/80 bg-blue-50 text-blue-700" aria-hidden="true">
              <Sparkles className="size-5" />
            </span>
            <div className="min-w-0">
              <h1 className="no-strap text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900">ما الجديد</h1>
              <p className="text-xs sm:text-sm text-slate-600 mt-1">آخر التحديثات والتحسينات في النظام.</p>
            </div>
          </div>
        )}
        <button
          type="button"
          onClick={() => window.print()}
          className={isClassic
            ? 'no-print min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50'
            : 'no-print min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 shadow-2xs hover:bg-slate-50'}
        >
          <Printer className="w-4 h-4" aria-hidden="true" />
          طباعة ملاحظات الإصدار
        </button>
      </div>
      <AppUpdatesPanel canManage={RbacService.hasPermission(currentUser, 'system.settings')} />
      <div className={isClassic
        ? 'no-print flex flex-wrap items-center gap-2 bg-white border border-slate-200 rounded-xl p-2.5'
        : 'no-print flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200/90 bg-white p-3 shadow-2xs'}>
        <div className="relative flex-1 min-w-[12rem]">
          <Search className="w-4 h-4 text-slate-500 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="بحث في ملاحظات الإصدارات..."
            aria-label="بحث في ملاحظات الإصدارات"
            className={isClassic
              ? 'w-full min-h-10 ps-9 pe-8 py-1.5 border border-slate-300 rounded-lg text-xs bg-white'
              : 'w-full min-h-11 sm:min-h-10 ps-9 pe-8 py-1.5 border border-slate-200 rounded-xl text-xs bg-slate-50/70 focus:bg-white'}
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="مسح البحث" className="absolute end-1 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 hover:text-slate-800">
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
        <div role="group" aria-label="تصفية حسب نوع التغيير" className={isClassic
          ? 'flex flex-wrap gap-1'
          : 'inline-flex w-full sm:w-auto max-w-full min-w-0 flex-wrap gap-1 rounded-xl border border-slate-200/90 bg-slate-50 p-1'}>
          {([
            ['all', 'الكل'],
            ['new', 'جديد'],
            ['improved', 'تحسين'],
            ['fixed', 'إصلاح'],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={kindFilter === id}
              onClick={() => setKindFilter(id)}
              className={isClassic
                ? `min-h-10 px-3 py-1.5 rounded-lg text-xs font-bold border ${kindFilter === id ? 'bg-blue-600 text-white border-blue-600' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`
                : `min-h-10 flex-auto sm:flex-initial px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${kindFilter === id ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-600 hover:bg-white hover:text-slate-900'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {filtered.length === 0 ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-8 text-center space-y-2">
          <p className="text-sm text-slate-600">لا توجد تحديثات مطابقة للبحث أو التصفية.</p>
          <button type="button" onClick={() => { setQuery(''); setKindFilter('all'); }} className="min-h-11 px-3 text-xs font-bold text-blue-700 hover:underline">
            مسح الفلاتر
          </button>
        </div>
      ) : filtered.map((r, idx) => (
        <article key={r.version} className={isClassic
          ? 'bg-white border border-slate-200 rounded-2xl p-5 space-y-3'
          : 'bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-2xs space-y-4'}>
          <header className={isClassic
            ? 'flex flex-wrap items-center gap-2'
            : 'flex flex-wrap items-center gap-2.5 border-b border-slate-100 pb-3.5'}>
            <span className={isClassic
              ? 'px-2 py-0.5 rounded-md bg-slate-900 text-white text-xs font-bold font-mono'
              : 'px-2.5 py-1 rounded-lg bg-slate-900 text-white text-xs font-bold font-mono tabular-nums'} dir="ltr">
              v{r.version}
            </span>
            {idx === 0 && !query && kindFilter === 'all' && (
              <span className={isClassic
                ? 'px-2 py-0.5 rounded-md bg-emerald-700 text-white text-2xs font-bold'
                : 'px-2.5 py-0.5 rounded-full bg-emerald-700 text-white text-2xs font-bold'}>
                الإصدار الحالي
              </span>
            )}
            <h2 className={isClassic ? 'text-sm font-bold text-slate-900' : 'text-base font-extrabold text-slate-900'}>{r.title}</h2>
            <time className={isClassic ? 'text-2xs text-slate-500 mr-auto' : 'text-xs text-slate-500 ms-auto tabular-nums'} dateTime={r.date}>
              {new Date(`${r.date}T12:00:00`).toLocaleDateString(appLocale(), { ...zoneOptions(), dateStyle: 'long' })}
            </time>
          </header>
          {r.sections ? (
            <div className="space-y-4">
              {r.sections.map(section => (
                <section key={section.title} className="space-y-2">
                  <h3 className={isClassic ? 'text-sm font-bold text-slate-900' : 'flex items-center gap-2 text-sm font-extrabold text-slate-900'}>
                    {!isClassic && <span aria-hidden="true" className="inline-block h-3.5 w-1 rounded-full bg-blue-600 shrink-0" />}
                    {section.title}
                  </h3>
                  <ReleaseNotesList items={section.items} />
                </section>
              ))}
            </div>
          ) : <ReleaseNotesList items={r.items} />}
        </article>
      ))}
    </div>
  );
};
