import { appLocale, zoneOptions } from '../shared/dateFormat';
import React, { useEffect, useState } from 'react';
import { Printer, Search, Sparkles, X } from 'lucide-react';
import type { User } from '../types';
import { RELEASES, type ReleaseItem } from '../content/whatsNew';
import { markWhatsNewSeen } from '../services/whatsNewSeen';
import { AppUpdatesPanel } from '../components/settings/AppUpdatesPanel';
import { RbacService } from '../services/rbacService';
import { matchesQuery } from '../shared/search';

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
    <div className="space-y-5 max-w-3xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-amber-500" />
            ما الجديد
          </h1>
          <p className="text-xs text-slate-500 mt-1">آخر التحديثات والتحسينات في النظام.</p>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="no-print min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
        >
          <Printer className="w-4 h-4" aria-hidden="true" />
          طباعة ملاحظات الإصدار
        </button>
      </div>
      <AppUpdatesPanel canManage={RbacService.hasPermission(currentUser, 'system.settings')} />
      <div className="no-print flex flex-wrap items-center gap-2 bg-white border border-slate-200 rounded-xl p-2.5">
        <div className="relative flex-1 min-w-[12rem]">
          <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="بحث في ملاحظات الإصدارات..."
            aria-label="بحث في ملاحظات الإصدارات"
            className="w-full min-h-10 pr-9 pl-8 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="مسح البحث" className="absolute left-1 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 hover:text-slate-800">
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
        <div role="group" aria-label="تصفية حسب نوع التغيير" className="flex flex-wrap gap-1">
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
              className={`min-h-10 px-3 py-1.5 rounded-lg text-xs font-bold border ${kindFilter === id ? 'bg-blue-600 text-white border-blue-600' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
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
        <article key={r.version} className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
          <header className="flex flex-wrap items-center gap-2">
            <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white text-xs font-bold font-mono" dir="ltr">
              v{r.version}
            </span>
            {idx === 0 && !query && kindFilter === 'all' && <span className="px-2 py-0.5 rounded-md bg-emerald-700 text-white text-2xs font-bold">الإصدار الحالي</span>}
            <h2 className="text-sm font-bold text-slate-900">{r.title}</h2>
            <time className="text-2xs text-slate-500 mr-auto" dateTime={r.date}>
              {new Date(`${r.date}T12:00:00`).toLocaleDateString(appLocale(), { ...zoneOptions(), dateStyle: 'long' })}
            </time>
          </header>
          {r.sections ? (
            <div className="space-y-4">
              {r.sections.map(section => (
                <section key={section.title} className="space-y-2">
                  <h3 className="text-sm font-bold text-slate-900">{section.title}</h3>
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
