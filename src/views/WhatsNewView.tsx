import { exportDocument } from '../services/documents/exportDoc';
import { changeLabels, filteredReleases, releaseDate, releaseNotesDocument } from '../services/documents/releaseNotes';
import React, { useEffect, useRef, useState } from 'react';
import { Bookmark, ChevronDown, MonitorDown, Printer, Search, Sparkles, X } from 'lucide-react';
import { navigateTo } from '../services/uiEvents';
import { isKnownScreen, routeToPath } from '../services/router';
import { canOpenDestination } from '../services/navigationAccess';
import { AssistantEntryContext } from '../components/aiWorkspace/AssistantEntry';
import { StaffAccess } from '../components/layout/StaffAccess';
import { canCreateInfographics, canOpenGraphicsControl, graphicsStudioNavigation } from '../components/media/graphicsStudioNavigation';
import { dataStore } from '../services/dataStore';
import type { User } from '../types';
import { CURRENT_VERSION, RELEASES, type ReleaseItem } from '../content/whatsNew';
import { markWhatsNewSeen } from '../services/whatsNewSeen';
import { bookmarkId, releaseBookmarks } from '../services/releaseBookmarks';
import { AppUpdatesPanel } from '../components/settings/AppUpdatesPanel';
import { RbacService } from '../services/rbacService';
import { useUiStyle } from '../hooks/useUiStyle';
import { canOpenStudioApps, playoutDownload, studioAccess, studioVersion } from '../services/studioApps';

const KIND = {
  new: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  improved: 'bg-blue-50 text-blue-700 border-blue-200',
  fixed: 'bg-amber-50 text-amber-800 border-amber-200',
} as const;

type ChangeKind = keyof typeof KIND;
const PAGE_SIZE = 4;

type Shortcut = (item: ReleaseItem) => { label: string; open: () => void } | undefined;

function ReleaseNotesList({ items, saved, toggle, shortcut }: { items: ReleaseItem[]; saved: Set<string>; toggle: (text: string) => void; shortcut: Shortcut }) {
  return (
    <ul className="space-y-2">
      {items.map((item, index) => {
        const link = shortcut(item);
        return <li key={index} className="flex items-start gap-2 text-sm text-slate-700 leading-relaxed">
          <span className={`shrink-0 mt-0.5 px-1.5 py-0.5 rounded-md border text-2xs font-bold ${KIND[item.kind]}`}>{changeLabels[item.kind]}</span>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{item.text}
            {link && <button type="button" className="no-print mx-2 text-xs underline" onClick={link.open}>{link.label}</button>}
          </span>
          <button type="button" className="no-print grid size-11 shrink-0 place-items-center rounded-lg hover:bg-slate-100"
            aria-pressed={saved.has(bookmarkId(item))} aria-label={'حفظ التغيير ' + item.text} onClick={() => toggle(bookmarkId(item))}>
            <Bookmark size={16} fill={saved.has(bookmarkId(item)) ? 'currentColor' : 'none'} />
          </button>
        </li>;
      })}
    </ul>
  );
}

/** Release notes; opening the page clears the «new» badge for this user. */
export const WhatsNewView: React.FC<{ currentUser: User }> = ({ currentUser }) => {
  const storageKey = JSON.stringify(['release-marks', dataStore.workspaceDatabase(currentUser.id), currentUser.id]);
  return <ReleaseHistory key={storageKey} storageKey={storageKey} currentUser={currentUser} />;
};

function ReleaseHistory({ currentUser, storageKey }: { currentUser: User; storageKey: string }) {
  const { isClassic } = useUiStyle();
  useEffect(() => markWhatsNewSeen(currentUser.id), [currentUser.id]);
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | ChangeKind>('all');

  const [view, setView] = useState<'all' | 'role' | 'saved'>('all');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const firstAdded = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (limit > PAGE_SIZE) {
      firstAdded.current?.focus({ preventScroll: true });
      firstAdded.current?.scrollIntoView({ block: 'center' });
    }
  }, [limit]);
  const [initial] = useState(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      const values = JSON.parse(raw ?? '[]');
      if (Array.isArray(values) && values.every(value => typeof value === 'string')) {
        return { raw, saved: releaseBookmarks(values, RELEASES) };
      }
    } catch { /* Preserve unreadable storage and allow session-only bookmarks. */ }
    return { raw: undefined, saved: new Set<string>() };
  });
  const [saved, setSaved] = useState(initial.saved);
  useEffect(() => {
    const { raw } = initial;
    const next = JSON.stringify([...initial.saved]);
    if (raw && raw !== next) {
      try {
        if (localStorage.getItem(storageKey) === raw) localStorage.setItem(storageKey, next);
      } catch { /* Migration can run again on next open. */ }
    }
  }, [initial, storageKey]);
  const openAssistant = React.useContext(AssistantEntryContext);
  const { allowed: staffAllowed } = React.useContext(StaffAccess);
  const scopeFilter = useRef<HTMLSelectElement>(null);
  const shortcut: Shortcut = ({ screen, focusId, action, access }) => {
    if (action === 'assistant') {
      if (!openAssistant || !canOpenDestination(currentUser, 'work-log')) return;
      return { label: 'فتح المساعد', open: () => openAssistant('free') };
    }
    if (action === 'saved' && view !== 'saved') return { label: 'عرض المحفوظات', open: () => {
      setView('saved');
      setQuery('');
      setKindFilter('all');
      setLimit(PAGE_SIZE);
      scopeFilter.current?.focus();
    } };
    if (!screen || !isKnownScreen(screen) || !canOpenDestination(currentUser, screen)) return;
    if (access === 'oversight' || access === 'affiliation') {
      if (currentUser.role !== 'SUPER_ADMIN' || !RbacService.hasPermission(currentUser, 'users.manage_roles_permissions')) return;
      if (access === 'affiliation' && !['users.view', 'system.settings'].every(p => RbacService.hasPermission(currentUser, p))) return;
    } else if (access && !studioAccess(currentUser)[access]) return;
    if (screen === 'reports' && focusId === 'availability' && staffAllowed !== true) return;
    if (screen === 'media' && focusId === 'graphics-control' && !canOpenGraphicsControl(currentUser)) return;
    if (screen === 'media' && focusId === 'graphics-studio' && !graphicsStudioNavigation(currentUser)) return;
    if (screen === 'media' && focusId === 'auto-graphics' && !canCreateInfographics(currentUser)) return;
    const label = screen === 'help' && focusId === 'getting-started' ? 'طريقة التخصيص'
      : screen === 'studio-apps' ? 'تطبيقات الاستوديو' : 'فتح القسم';
    return { label, open: () => navigateTo.emit(routeToPath({ nav: screen, focusId })) };
  };
  const toggle = (text: string) => {
    const next = new Set(saved);
    if (!next.delete(text)) next.add(text);
    setSaved(next);
    try { if (initial.raw !== undefined) localStorage.setItem(storageKey, JSON.stringify([...next])); } catch { /* available in this session */ }
  };
  const visible = (item: ReleaseItem) => view === 'saved' ? saved.has(bookmarkId(item))
    : view === 'all' || (!item.screen && !item.action) || !!shortcut(item);
  // Keep search and print scoped to the full selection. Only paginate the rendered cards.
  const matches = filteredReleases(RELEASES, query, kindFilter);
  const filtered = view === 'all' ? matches : matches.map(release => ({
    ...release, items: release.items.filter(visible), sections: release.sections?.map(section => ({
      ...section, items: section.items.filter(visible),
    })).filter(section => section.items.length),
  })).filter(release => release.items.length);
  const shown = filtered.slice(0, limit);

  return (
    <div data-midone-admin="updates" className={isClassic ? 'space-y-5 max-w-3xl' : 'space-y-5 max-w-4xl'}>
      <div data-midone-admin-heading className={isClassic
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
          disabled={!filtered.length}
          onClick={() => void exportDocument(releaseNotesDocument(filtered, query, kindFilter), 'print')}
          className={isClassic
            ? 'no-print min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50'
            : 'no-print min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 shadow-2xs hover:bg-slate-50 disabled:opacity-50'}
        >
          <Printer className="w-4 h-4" aria-hidden="true" />
          طباعة ملاحظات الإصدار
        </button>
      </div>
      <div className="no-print"><AppUpdatesPanel canManage={RbacService.hasPermission(currentUser, 'system.settings')} /></div>
      <div className={isClassic
        ? 'no-print flex flex-wrap items-center gap-2 bg-white border border-slate-200 rounded-xl p-2.5'
        : 'no-print flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200/90 bg-white p-3 shadow-2xs'}>
        <select ref={scopeFilter} aria-label="نطاق المستجدات" className="max-w-full min-w-0 min-h-11 rounded-lg border border-slate-300 px-2 text-sm" value={view} onChange={e => { setView(e.target.value as typeof view); setLimit(PAGE_SIZE); }}>
          <option value="all">سجل الإصدارات كاملًا</option>
          <option value="role">العام والمتاح لدوري</option>
          <option value="saved">المحفوظ على الجهاز ({saved.size})</option>
        </select>
        <div className="relative flex-1 min-w-[min(12rem,100%)]">
          <Search className="w-4 h-4 text-slate-500 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setLimit(PAGE_SIZE); }}
            placeholder="ابحث برقم الإصدار أو كلمة"
            aria-label="بحث في ملاحظات الإصدارات"
            className={isClassic
              ? 'w-full min-h-10 ps-9 pe-8 py-1.5 border border-slate-300 rounded-lg text-xs bg-white'
              : 'w-full min-h-11 sm:min-h-10 ps-9 pe-8 py-1.5 border border-slate-200 rounded-xl text-xs bg-slate-50/70 focus:bg-white'}
          />
          {query && (
            <button type="button" onClick={() => { setQuery(''); setLimit(PAGE_SIZE); }} aria-label="مسح البحث" className="absolute end-1 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 hover:text-slate-800">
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
              onClick={() => { setKindFilter(id); setLimit(PAGE_SIZE); }}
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
          <button type="button" onClick={() => { setQuery(''); setKindFilter('all'); setView('all'); setLimit(PAGE_SIZE); }} className="min-h-11 px-3 text-xs font-bold text-blue-700 hover:underline">
            مسح الفلاتر
          </button>
        </div>
      ) : shown.map((r, idx) => (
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
            {r.version === CURRENT_VERSION && (
              <span className={isClassic
                ? 'px-2 py-0.5 rounded-md bg-emerald-700 text-white text-2xs font-bold'
                : 'px-2.5 py-0.5 rounded-full bg-emerald-700 text-white text-2xs font-bold'}>
                الإصدار الحالي
              </span>
            )}
            <h2 tabIndex={-1} ref={idx === limit - PAGE_SIZE ? firstAdded : undefined}
              className={isClassic ? 'text-sm font-bold text-slate-900' : 'text-base font-extrabold text-slate-900'}>{r.title}</h2>
            <time className={isClassic ? 'text-2xs text-slate-500 mr-auto' : 'text-xs text-slate-500 ms-auto tabular-nums'} dateTime={r.date}>
              {releaseDate(r.date)}
            </time>
          </header>
          {r.version === studioVersion && canOpenStudioApps(currentUser) && (
            <div className="no-print flex flex-wrap gap-x-5 gap-y-1 text-sm font-bold">
              <button type="button" className="inline-flex min-h-11 items-center gap-2 underline underline-offset-4"
                onClick={() => navigateTo.emit('/studio-apps')}>
                <MonitorDown aria-hidden size={18} /> تنزيل تطبيقات الاستوديو
              </button>
              {studioAccess(currentUser).playout && (
                <a className="inline-flex min-h-11 items-center underline underline-offset-4"
                  href={playoutDownload} rel="noopener noreferrer" target="_blank">
                  تنزيل برنامج التشغيل لويندوز مع أداة فحص المتطلبات
                </a>
              )}
            </div>
          )}
          {r.sections ? (
            <div className="space-y-4">
              {r.sections.map(section => (
                <section key={section.title} className="space-y-2">
                  <h3 className={isClassic ? 'text-sm font-bold text-slate-900' : 'flex items-center gap-2 text-sm font-extrabold text-slate-900'}>
                    {!isClassic && <span aria-hidden="true" className="inline-block h-3.5 w-1 rounded-full bg-blue-600 shrink-0" />}
                    {section.title}
                  </h3>
                  <ReleaseNotesList items={section.items} saved={saved} toggle={toggle} shortcut={shortcut} />
                </section>
              ))}
            </div>
          ) : <ReleaseNotesList items={r.items} saved={saved} toggle={toggle} shortcut={shortcut} />}
        </article>
      ))}
      {filtered.length > 0 && (
        <div className="no-print flex flex-wrap items-center justify-center gap-x-5 gap-y-2 pb-4">
          <span role="status" className="text-xs tabular-nums text-slate-600">المعروض {shown.length} من {filtered.length} إصدارًا</span>
          {shown.length < filtered.length && (
            <button type="button" onClick={() => setLimit(n => n + PAGE_SIZE)}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-blue-700 hover:bg-slate-50 motion-safe:transition-colors">
              عرض المزيد <ChevronDown size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  );
};
