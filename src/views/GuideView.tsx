import { GUIDE_FIGURES } from '../content/userGuideFigures';
import { guideLabel } from '../shared/verificationLabels';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, BookOpenText, Download, Link2, Printer, Search, X } from 'lucide-react';
import type { User } from '../types';
import { previewWorkspacePage } from '../services/documents/printPreview';
import { GUIDE_CHAPTERS, GUIDE_PARTS, GUIDE_TITLE, ROLE_FAMILIES, roleFamilyOf, type GuideChapter, type GuideEntry } from '../content/userGuide';
import { findGuideTarget, guideMetadata, guideSuggestion, searchGuide } from '../shared/userGuideTools';
import { RbacService } from '../services/rbacService';
import { navigateTo, setupCommand, tourCommand } from '../services/uiEvents';
import { toursFor } from '../components/help/TourHost';
import { Highlight } from '../components/common/Highlight';
import { DidYouMean } from '../components/common/SearchHints';
import { EntryLink, GuideBlockView, type GuideActions } from '../components/guide/GuideBlocks';
import { notify } from '../services/notify';
import { countLabel } from '../shared/arabicPlural';
import { useUiStyle } from '../hooks/useUiStyle';
import './guide.css';

interface GuideViewProps {
  currentUser: User;
  /** Chapter or entry in the address (/guide/<id>). */
  focusId?: string | null;
  onFocus: (id: string | null) => void;
}

const anchorId = (id: string) => `guide-${id}`;

/** Who an entry is written for, as role families («يخص: …»). */
function familiesOf(entry: GuideEntry): string {
  if (!entry.roles.length) return '';
  const titles = ROLE_FAMILIES.filter((f) => f.roles.some((r) => entry.roles.includes(r))).map((f) => f.title);
  return titles.length === ROLE_FAMILIES.length ? '' : titles.join('، ');
}

/**
 * «دليل الاستخدام»: the long-form guide (src/content/userGuide.ts) as a reading screen. A table of
 * contents by part (the reader's own role chapter opens first), Arabic-aware search with
 * highlights and «هل تقصد», a comfortable reading column with anchored entries and prev/next, tour
 * and «افتح الشاشة» buttons for what the reader may open, and printing of a chapter or the whole
 * guide.
 */
export const GuideView: React.FC<GuideViewProps> = ({ currentUser, focusId, onFocus }) => {
  const { isClassic } = useUiStyle();
  const metadata = guideMetadata();
  const family = roleFamilyOf(currentUser.role);
  const target = findGuideTarget(focusId);
  const chapter: GuideChapter = target?.chapter || GUIDE_CHAPTERS.find((c) => c.id === family.id) || GUIDE_CHAPTERS[0];
  const chapterIndex = GUIDE_CHAPTERS.indexOf(chapter);
  const prev = GUIDE_CHAPTERS[chapterIndex - 1];
  const next = GUIDE_CHAPTERS[chapterIndex + 1];

  const [query, setQuery] = useState('');
  const [showResults, setShowResults] = useState(false);
  const [printing, setPrinting] = useState<'chapter' | 'all' | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const hits = useMemo(() => searchGuide(query), [query]);
  const suggestion = useMemo(() => (query.trim() ? guideSuggestion(query, hits.length) : null), [query, hits.length]);
  const resultsOpen = showResults && !!query.trim();
  // Words found by the search stay marked in the text after a result is opened.
  const marked = query.trim() && !printing ? query : '';

  const go = useCallback(
    (id: string) => {
      setShowResults(false);
      onFocus(id);
    },
    [onFocus]
  );

  const tours = useMemo(() => new Set(toursFor(currentUser).map((t) => t.id)), [currentUser]);
  const actions: GuideActions = {
    query: marked,
    canOpen: (screen) => RbacService.canOpenScreen(currentUser, screen),
    canTour: (id) => tours.has(id),
    canSetup: RbacService.hasPermission(currentUser, 'system.settings'),
    openScreen: (path) => navigateTo.emit(path),
    startTour: (id) => tourCommand.emit(id),
    openSetup: () => setupCommand.emit('open'),
    openEntry: (id) => go(id),
  };

  // Bring the entry into view when the address names one; a new chapter starts at its top (only
  // when that top has scrolled away, so the title and the search stay in view on arrival).
  useEffect(() => {
    if (resultsOpen) return;
    const el = document.getElementById(target?.entry ? anchorId(target.entry.id) : 'guide-reading');
    if (!el) return;
    if (!target?.entry && el.getBoundingClientRect().top >= 0) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('reduce-motion');
    el.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    if (target?.entry) (el.querySelector('h3, dt') as HTMLElement | null)?.focus({ preventScroll: true });
  }, [focusId, resultsOpen, target?.entry]);

  // Capture the requested chapters before restoring the current reading view.
  useEffect(() => {
    if (!printing) return;
    const frame = window.requestAnimationFrame(() => {
      previewWorkspacePage(printing === 'all' ? GUIDE_TITLE : chapter.title);
      setPrinting(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [printing, chapter.title]);

  const copyLink = async (entry: GuideEntry) => {
    const url = `${window.location.origin}/guide/${encodeURIComponent(entry.id)}`;
    onFocus(entry.id);
    try {
      await navigator.clipboard.writeText(url);
      notify({ type: 'success', message: `نُسخ رابط «${entry.title}»` });
    } catch {
      notify({ type: 'info', message: `رابط القسم: ${url}` });
    }
  };

  const tocLink = (c: GuideChapter, extra?: React.ReactNode) => {
    const active = c.id === chapter.id && !resultsOpen;
    return (
      <li key={c.id}>
        <a
          href={`/guide/${c.id}`}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            go(c.id);
          }}
          aria-current={active ? 'page' : undefined}
          className={isClassic
            ? `flex items-center gap-2 min-h-10 px-3 py-1.5 rounded-md text-sm transition-colors focus-visible:outline-2 focus-visible:outline-blue-500 ${
              active ? 'bg-blue-50 text-blue-900 font-bold' : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
            }`
            : `flex items-center gap-2 min-h-10 px-3 py-1.5 rounded-xl border text-sm transition-colors focus-visible:outline-2 focus-visible:outline-blue-500 ${
              active ? 'bg-blue-50/90 border-blue-200/80 text-blue-900 font-bold shadow-2xs' : 'border-transparent text-slate-700 hover:bg-slate-100 hover:text-slate-900'
            }`}
        >
          <span className="flex-1 min-w-0">{c.title}</span>
          {extra}
        </a>
      </li>
    );
  };

  const chaptersShown = printing === 'all' ? GUIDE_CHAPTERS : [chapter];

  const renderEntry = (c: GuideChapter, entry: GuideEntry) => {
    const forWhom = c.part === 'roles' ? '' : familiesOf(entry);
    const figures = GUIDE_FIGURES[entry.id];
    return (
      <section key={entry.id} id={anchorId(entry.id)} aria-labelledby={`${anchorId(entry.id)}-title`} className="guide-entry scroll-mt-20 pt-8 first:pt-0">
        <div className="group flex items-start gap-2">
          <h3 id={`${anchorId(entry.id)}-title`} tabIndex={-1} className="flex-1 min-w-0 text-lg font-bold text-slate-900 leading-snug outline-none">
            <Highlight text={entry.title} query={marked} />
          </h3>
          <button
            type="button"
            onClick={() => void copyLink(entry)}
            aria-label={`انسخ رابط «${entry.title}»`}
            title="انسخ رابط هذا القسم"
            className="guide-action shrink-0 size-11 sm:size-9 inline-flex items-center justify-center rounded-md text-slate-500 sm:opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-slate-100 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-500"
          >
            <Link2 className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        {forWhom && <p className="text-xs text-slate-600 mt-1">يخص: {forWhom}</p>}
        <div className="guide-prose mt-4 space-y-4">
          {entry.body.map((block, i) => (
            <GuideBlockView key={i} block={block} actions={actions} />
          ))}
        </div>
        {figures && <details className="mt-4 rounded-lg border border-slate-200 bg-white p-3">
          <summary className="cursor-pointer rounded px-1 py-2 text-sm font-semibold text-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600">صور الخطوات من مدار</summary>
          {figures.map((figure) => {
            const src = import.meta.env.BASE_URL + 'guides/screens/' + figure.file;
            return <figure key={figure.file} className="mx-auto my-3 space-y-2">
              <a href={src} target="_blank" rel="noopener noreferrer" aria-label={'فتح الصورة بالحجم الكامل · ' + figure.caption}>
                <img src={src} alt={figure.caption} loading="lazy" width={figure.layout === 'mobile' ? 390 : 1440}
                  height={figure.layout === 'mobile' ? 844 : 930}
                  className={'mx-auto block h-auto w-full rounded border border-slate-200 ' + (figure.layout === 'mobile' ? 'max-w-xs' : '')} />
              </a>
              <figcaption className="text-center text-xs text-slate-700">{figure.caption}</figcaption>
            </figure>;
          })}
        </details>}
      </section>
    );
  };

  const renderChapter = (c: GuideChapter) => {
    const mine = c.id === family.id;
    const glossary = c.part === 'glossary';
    return (
      <article key={c.id} className="guide-chapter" aria-labelledby={`chapter-${c.id}`}>
        <header className="space-y-3 pb-6 border-b border-slate-200">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={`chapter-${c.id}`} className={isClassic ? 'text-xl font-bold text-slate-900' : 'text-xl sm:text-2xl font-extrabold text-slate-900'}>
              {c.title}
            </h2>
            {mine && c.part === 'roles' && <span className={isClassic
              ? 'px-2 py-0.5 rounded-md bg-blue-600 text-white text-2xs font-bold'
              : 'px-2.5 py-0.5 rounded-full bg-blue-600 text-white text-2xs font-bold'}>دورك</span>}
          </div>
          <p className="text-xs text-slate-600">مدار <bdi>{metadata.releaseVersion}</bdi> · نسخة المحتوى <bdi>{metadata.contentRevision}</bdi> · نسخة الفصل <bdi>{guideLabel(c)}</bdi> · تاريخ مراجعة المحتوى <time dateTime={metadata.contentDate}><bdi>{metadata.contentDate}</bdi></time>
            {RbacService.canOpenScreen(currentUser, 'whats-new') && <button className="no-print mx-2 min-h-11 underline" type="button" onClick={() => navigateTo.emit('/whats-new')}>مراجعة المستجدات</button>}
          </p>
          <p className="text-base text-slate-700 leading-[1.9]">{c.intro}</p>
          {c.roles && c.roles.length > 0 && (
            <p className="text-xs text-slate-600">
              الأدوار: {c.roles.map((r) => RbacService.getRoleDefinitions().find((d) => d.roleCode === r)?.nameAr || r).join('، ')}
            </p>
          )}
          {mine && c.part === 'roles' && (
            <p className="guide-action text-sm text-slate-700">
              جديد على «مدار»؟ ابدأ من <EntryLink id="start" onOpen={go}>«ابدأ هنا»</EntryLink>.
            </p>
          )}
          {!glossary && c.entries.length > 2 && (
            <nav aria-label={`في فصل ${c.title}`} className="guide-action pt-1">
              <p className="text-xs font-bold text-slate-600 mb-2">في هذا الفصل</p>
              <ul className={isClassic
                ? 'flex flex-wrap gap-x-4 gap-y-1 text-sm'
                : 'flex flex-wrap gap-2 text-xs [&_a]:inline-flex [&_a]:min-h-9 [&_a]:items-center [&_a]:rounded-full [&_a]:border [&_a]:border-slate-200 [&_a]:bg-slate-50 [&_a]:px-3 [&_a]:py-1 [&_a]:font-bold [&_a]:no-underline [&_a]:hover:border-blue-300 [&_a]:hover:bg-blue-50'}>
                {c.entries.map((e) => (
                  <li key={e.id}>
                    <EntryLink id={e.id} onOpen={go}>
                      {e.title}
                    </EntryLink>
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </header>
        {glossary ? (
          <dl className="guide-prose divide-y divide-slate-200">
            {c.entries.map((e) => (
              <div key={e.id} id={anchorId(e.id)} className="guide-entry scroll-mt-20 py-4 sm:grid sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-6">
                <dt tabIndex={-1} className="font-bold text-slate-900 outline-none">
                  <Highlight text={e.title} query={marked} />
                </dt>
                <dd className="mt-1 sm:mt-0 space-y-3">
                  {e.body.map((block, i) => (
                    <GuideBlockView key={i} block={block} actions={actions} />
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <div className="divide-y divide-slate-200 [&>section]:pb-8 [&>section:last-child]:pb-0 pt-8">{c.entries.map((e) => renderEntry(c, e))}</div>
        )}
      </article>
    );
  };

  return (
    <div data-midone-admin="guide" className="guide-screen space-y-3 sm:space-y-5">
      <div data-midone-admin-heading className={isClassic
        ? 'flex flex-col md:flex-row md:items-end justify-between gap-3'
        : 'flex flex-col md:flex-row md:items-center justify-between gap-4 rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5 shadow-2xs'}>
        {isClassic ? (
          <div>
            <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
              <BookOpenText className="w-5 h-5 text-blue-600" aria-hidden="true" />
              {GUIDE_TITLE}
            </h1>
            <p className="text-sm text-slate-600 mt-2 max-w-[70ch]">كيف تعمل في «مدار»: حسب دورك، شاشة بشاشة، وخطوة بخطوة، مع المصطلحات والأسئلة الشائعة.</p>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-2xs" aria-hidden="true">
              <BookOpenText className="size-5" />
            </span>
            <div className="min-w-0">
              <h1 className="no-strap text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900">{GUIDE_TITLE}</h1>
              <p className="text-xs sm:text-sm text-slate-600 mt-1 max-w-[70ch]">كيف تعمل في «مدار»: حسب دورك، شاشة بشاشة، وخطوة بخطوة، مع المصطلحات والأسئلة الشائعة.</p>
            </div>
          </div>
        )}
        <div className="guide-toolbar grid grid-cols-2 gap-2 sm:flex sm:flex-wrap xl:shrink-0 [&>*]:justify-center [&>a]:col-span-2 [&>button]:max-sm:px-1.5 [&>button:focus-visible]:outline-2 [&>button:focus-visible]:outline-blue-600 no-print">
          <a href={import.meta.env.BASE_URL + 'guides/madar-user-guide-ar.pdf'} download="دليل-استخدام-مدار.pdf"
            className={isClassic
              ? 'inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-blue-700 px-3 text-xs font-bold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600'
              : 'inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 text-xs font-bold text-white shadow-2xs hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600'}>
            <Download className="size-4" aria-hidden="true" />
            تنزيل الدليل PDF
          </a>
          <button
            type="button"
            onClick={() => {
              setShowResults(false);
              setPrinting('chapter');
            }}
            className={isClassic
              ? 'inline-flex items-center gap-1.5 min-h-11 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800'
              : 'inline-flex items-center gap-1.5 min-h-11 px-3.5 rounded-xl border border-slate-200 bg-white shadow-2xs hover:bg-slate-50 text-xs font-bold text-slate-800'}
          >
            <Printer className="w-4 h-4" aria-hidden="true" />
            طباعة الفصل
          </button>
          <button
            type="button"
            onClick={() => {
              setShowResults(false);
              setPrinting('all');
            }}
            className={isClassic
              ? 'inline-flex items-center gap-1.5 min-h-11 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800'
              : 'inline-flex items-center gap-1.5 min-h-11 px-3.5 rounded-xl border border-slate-200 bg-white shadow-2xs hover:bg-slate-50 text-xs font-bold text-slate-800'}
          >
            <Printer className="w-4 h-4" aria-hidden="true" />
            طباعة الدليل كاملاً
          </button>
        </div>
      </div>

      <div className="guide-search no-print space-y-2">
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            setShowResults(true);
          }}
          className="relative"
        >
          <label htmlFor="guide-search-input" className="sr-only">
            بحث في دليل الاستخدام
          </label>
          <Search className="w-4 h-4 text-slate-500 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
          <input
            ref={searchRef}
            id="guide-search-input"
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setShowResults(true);
            }}
            onFocus={() => query.trim() && setShowResults(true)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.preventDefault();
                setQuery('');
                setShowResults(false);
              }
            }}
            placeholder="ابحث في الدليل: كلمة أو سؤال…"
            autoComplete="off"
            className={isClassic
              ? 'w-full min-h-11 ps-9 pe-10 py-2.5 border border-slate-300 rounded-lg text-sm bg-white placeholder:text-slate-500'
              : 'w-full min-h-11 ps-9 pe-10 py-2 border border-slate-200 rounded-xl text-sm bg-slate-50/70 placeholder:text-slate-500 focus:bg-white'}
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setShowResults(false);
                searchRef.current?.focus();
              }}
              aria-label="مسح البحث"
              className="absolute end-0 top-1/2 -translate-y-1/2 size-11 inline-flex items-center justify-center rounded-md text-slate-500 hover:bg-slate-100"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </form>
        {query.trim() && !resultsOpen && (
          <p className="text-xs text-slate-600 px-1">
            الكلمات التي بحثت عنها مُبرزة في النص.{' '}
            <button type="button" onClick={() => setShowResults(true)} className="min-h-11 sm:min-h-0 font-bold text-blue-700 underline underline-offset-4">
              العودة إلى النتائج ({hits.length})
            </button>
          </p>
        )}
      </div>

      {/* Phones: the contents as one list of chapters. */}
      <div className="guide-toc grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 lg:hidden no-print">
        <label htmlFor="guide-chapter-select" className="text-xs font-bold text-slate-700">
          الفصل
        </label>
        <select id="guide-chapter-select" value={chapter.id} onChange={(e) => go(e.target.value)} className={isClassic
          ? 'w-full min-h-11 px-3 border border-slate-300 rounded-lg text-sm bg-white'
          : 'w-full min-h-11 px-3 border border-slate-200 rounded-xl text-sm bg-white shadow-2xs'}>
          {GUIDE_PARTS.map((part) => (
            <optgroup key={part.id} label={part.title}>
              {GUIDE_CHAPTERS.filter((c) => c.part === part.id).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                  {c.id === family.id ? ' (دورك)' : ''}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>

      <div className={isClassic
        ? 'guide-layout lg:grid lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-8 items-start'
        : 'guide-layout lg:grid lg:grid-cols-[16.5rem_minmax(0,1fr)] lg:gap-6 items-start'}>
        <nav aria-label="فهرس الدليل" className={isClassic
          ? 'guide-toc hidden lg:block sticky top-20 max-h-[calc(100dvh-6rem)] overflow-y-auto pe-1 no-print'
          : 'guide-toc hidden lg:block sticky top-20 max-h-[calc(100dvh-6rem)] overflow-y-auto rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs no-print'}>
          {GUIDE_PARTS.map((part) => (
            <div key={part.id} className="mb-4 last:mb-0">
              <h2 className="px-3 mb-1 text-xs font-bold text-slate-600">{part.title}</h2>
              <ul className="space-y-0.5">
                {GUIDE_CHAPTERS.filter((c) => c.part === part.id).map((c) =>
                  tocLink(c, c.id === family.id ? <span className={isClassic
                    ? 'px-1.5 py-0.5 rounded bg-blue-600 text-white text-3xs font-bold shrink-0'
                    : 'px-2 py-0.5 rounded-full bg-blue-600 text-white text-3xs font-bold shrink-0'}>دورك</span> : undefined)
                )}
              </ul>
            </div>
          ))}
        </nav>

        <div className="min-w-0">
          {resultsOpen ? (
            <section aria-labelledby="guide-results-title" className={isClassic
              ? 'bg-white border border-slate-200 rounded-xl p-5 sm:p-8'
              : 'bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-8 shadow-2xs'}>
              <h2 id="guide-results-title" className="text-lg font-bold text-slate-900 [overflow-wrap:anywhere]">
                نتائج البحث عن «{query.trim()}»
              </h2>
              <p className="text-sm text-slate-600 mt-1" role="status">
                {countLabel(hits.length, { zero: 'لا نتائج في الدليل', one: 'نتيجة واحدة', two: 'نتيجتان', few: 'نتائج', many: 'نتيجة' })}.
              </p>
              <DidYouMean
                suggestion={suggestion}
                onPick={(q) => {
                  setQuery(q);
                  setShowResults(true);
                }}
                className="mt-2"
              />
              {hits.length === 0 && <p className="text-sm text-slate-600 mt-3">جرّب كلمة أقل أو مرادفاً، أو تصفّح الفصول من الفهرس.</p>}
              {hits.length > 0 && (
                <ul className="mt-4 divide-y divide-slate-200 border-t border-slate-200">
                  {hits.map((hit) => (
                    <li key={hit.entry.id}>
                      <a
                        href={`/guide/${hit.entry.id}`}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                          e.preventDefault();
                          go(hit.entry.id);
                        }}
                        className="block py-3 px-2 -mx-2 rounded-md hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-500"
                      >
                        <span className="block text-base font-bold text-blue-800">
                          <Highlight text={hit.entry.title} query={query} />
                        </span>
                        <span className="block text-xs text-slate-600 mt-0.5">
                          {GUIDE_PARTS.find((p) => p.id === hit.chapter.part)?.title} ← {hit.chapter.title}
                        </span>
                        {hit.snippet && (
                          <span className="block text-sm text-slate-700 mt-1 leading-relaxed">
                            <Highlight text={hit.snippet} query={query} />
                          </span>
                        )}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : (
            <div id="guide-reading" className={isClassic
              ? 'guide-reading scroll-mt-20 bg-white border border-slate-200 rounded-xl px-5 py-6 sm:px-10 sm:py-10'
              : 'guide-reading scroll-mt-20 bg-white border border-slate-200/90 rounded-2xl px-5 py-6 sm:px-10 sm:py-10 shadow-2xs'}>
              <div className="max-w-[70ch] space-y-14">{chaptersShown.map(renderChapter)}</div>
              {printing !== 'all' && (
                <nav aria-label="التنقل بين الفصول" className="guide-pager max-w-[70ch] mt-12 pt-6 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {prev ? (
                    <a
                      href={`/guide/${prev.id}`}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                        e.preventDefault();
                        go(prev.id);
                      }}
                      className={isClassic
                        ? 'flex items-center gap-3 min-h-14 p-3 rounded-lg border border-slate-200 hover:border-blue-300 hover:bg-blue-50/50'
                        : 'flex items-center gap-3 min-h-14 p-3.5 rounded-2xl border border-slate-200/90 shadow-2xs hover:border-blue-300 hover:bg-blue-50/50'}
                    >
                      <ArrowRight className="w-5 h-5 text-slate-500 shrink-0" aria-hidden="true" />
                      <span className="min-w-0">
                        <span className="block text-xs text-slate-600">الفصل السابق</span>
                        <span className="block text-sm font-bold text-slate-900">{prev.title}</span>
                      </span>
                    </a>
                  ) : (
                    <span />
                  )}
                  {next && (
                    <a
                      href={`/guide/${next.id}`}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                        e.preventDefault();
                        go(next.id);
                      }}
                      className={isClassic
                        ? 'flex items-center justify-end gap-3 min-h-14 p-3 rounded-lg border border-slate-200 hover:border-blue-300 hover:bg-blue-50/50 text-left'
                        : 'flex items-center justify-end gap-3 min-h-14 p-3.5 rounded-2xl border border-slate-200/90 shadow-2xs hover:border-blue-300 hover:bg-blue-50/50 text-left'}
                    >
                      <span className="min-w-0">
                        <span className="block text-xs text-slate-600">الفصل التالي</span>
                        <span className="block text-sm font-bold text-slate-900">{next.title}</span>
                      </span>
                      <ArrowLeft className="w-5 h-5 text-slate-500 shrink-0" aria-hidden="true" />
                    </a>
                  )}
                </nav>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
