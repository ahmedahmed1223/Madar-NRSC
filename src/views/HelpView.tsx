import React, { useMemo, useState } from 'react';
import { ArrowLeft, BookOpen, BookOpenText, GraduationCap, PlayCircle, Search, Settings2, Sparkles } from 'lucide-react';
import type { User } from '../types';
import { HELP_ARTICLES } from '../content/help';
import { scoreFields } from '../shared/arabicSearch';
import { departmentIdOf, departmentName, departmentsOf } from '../shared/departments';
import { toursFor } from '../components/help/TourHost';
import { AcademyView } from '../components/help/AcademyView';
import { navigateTo, setupCommand, tourCommand } from '../services/uiEvents';
import { RbacService } from '../services/rbacService';
import { countLabel } from '../shared/arabicPlural';
import { apiService } from '../services/api';
import { exportDocument } from '../services/documents/exportDoc';
import { useUiStyle } from '../hooks/useUiStyle';

const STEP_FORMS = { one: 'خطوة واحدة', two: 'خطوتان', few: 'خطوات', many: 'خطوة' };
const HELP_DESTINATIONS = [
  { path: '/guide', icon: BookOpenText, primary: true, title: 'دليل الاستخدام', summary: 'الدليل الكامل للقراءة والطباعة: دليلك حسب دورك، كل شاشة وأزرارها، خطوات العمل، المصطلحات والأسئلة الشائعة.', action: 'افتح الدليل' },
  { path: '/help/academy', icon: GraduationCap, primary: false, title: 'أكاديمية مدار', summary: 'تمارين قصيرة تناسب دورك، مع مراجعة الإجابة داخل الصفحة.', action: 'ابدأ التدريب' },
] as const;
function openHelpDestination(event: React.MouseEvent<HTMLAnchorElement>, path: string) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  navigateTo.emit(path);
}


interface HelpViewProps {
  currentUser: User;
  articleId?: string | null;
  onOpenWhatsNew: () => void;
  onOpenShortcuts: () => void;
}

/** Task-based guides, with the ones for the user's department first. */
export const HelpView: React.FC<HelpViewProps> = (props) => props.articleId === 'academy'
  ? <AcademyView currentUser={props.currentUser} />
  : <HelpHome {...props} />;

function HelpHome({ currentUser, articleId, onOpenWhatsNew, onOpenShortcuts }: HelpViewProps) {
  const { isClassic } = useUiStyle();
  const departments = departmentsOf(apiService.getSettings());
  const myDept = departmentIdOf(currentUser, departments);
  const [query, setQuery] = useState('');
  const [onlyMine, setOnlyMine] = useState(false);
  const [activeId, setActiveId] = useState<string>(articleId ?? HELP_ARTICLES[0].id);

  // Arabic-aware search over the whole guide; with a query the best match comes first.
  const articles = useMemo(() => {
    const mine = (a: (typeof HELP_ARTICLES)[number]) => Number(a.departments.includes(myDept));
    return HELP_ARTICLES.filter((a) => !onlyMine || a.departments.length === 0 || a.departments.includes(myDept))
      .map((a) => ({ a, score: query.trim() ? scoreFields(query, a.title, a.summary, a.keywords, a.sections.flatMap((s) => [s.heading, ...s.steps])) : 0 }))
      .filter((x) => x.score !== null)
      .sort((x, y) => (y.score ?? 0) - (x.score ?? 0) || mine(y.a) - mine(x.a))
      .map((x) => x.a);
  }, [query, onlyMine, myDept]);

  const active = articles.find((a) => a.id === activeId) || articles[0];
  const tours = toursFor(currentUser).map(tour => ({ id: tour.id, title: tour.title, summary: tour.summary, badge: countLabel(tour.steps.length, STEP_FORMS), setup: false }));
  if (RbacService.hasPermission(currentUser, 'system.settings')) tours.push({ id: 'setup', title: 'الإعداد السريع للنظام', summary: 'المؤسسة، المحطات، الأقسام، الفريق، الأمان والنسخ الاحتياطي.', badge: 'إرشادي', setup: true });

  return (
    <div data-midone-admin="help" className="space-y-5">
      <div data-midone-admin-heading className={isClassic
        ? 'flex flex-col md:flex-row md:items-end justify-between gap-3'
        : 'flex flex-col md:flex-row md:items-center justify-between gap-4 rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5 shadow-2xs'}>
        {isClassic ? (
          <div>
            <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-blue-600" />
              المساعدة
            </h1>
            <p className="text-xs text-slate-500 mt-1">دليل العمل اليومي وجولات حسب صلاحياتك. قسمك: {departmentName(myDept)}.</p>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl border border-blue-200/80 bg-blue-50 text-blue-700" aria-hidden="true">
              <BookOpen className="size-5" />
            </span>
            <div className="min-w-0">
              <h1 className="no-strap text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900">المساعدة</h1>
              <p className="text-xs sm:text-sm text-slate-600 mt-1">دليل العمل اليومي وجولات حسب صلاحياتك. قسمك: {departmentName(myDept)}.</p>
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1 sm:gap-2 max-sm:[&>button]:px-2">
          <button
            type="button"
            title="بحث في المساعدة"
            onClick={() => {
              const search = document.getElementById('help-search');
              search?.focus({ preventScroll: true });
              search?.scrollIntoView({ block: 'start' });
            }}
            className="inline-flex min-h-11 min-w-11 justify-center items-center gap-1.5 rounded-lg px-2 text-xs font-bold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            <Search className="size-4" aria-hidden="true" />
            <span className="max-sm:sr-only">بحث في المساعدة</span>
          </button>
          <a href="#help-tours-title" className="inline-flex min-h-11 items-center px-2 text-xs font-bold text-blue-700 underline-offset-2 hover:underline">الجولات</a>
          <button
            type="button"
            onClick={onOpenShortcuts}
            className={isClassic
              ? 'min-h-10 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold'
              : 'inline-flex items-center min-h-11 px-3.5 rounded-xl border border-slate-200 bg-white shadow-2xs hover:bg-slate-50 text-slate-800 text-xs font-bold'}
          >
            اختصارات لوحة المفاتيح
          </button>
          <button
            type="button"
            onClick={onOpenWhatsNew}
            className={isClassic
              ? 'inline-flex items-center gap-1.5 min-h-10 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold'
              : 'inline-flex items-center gap-1.5 min-h-11 px-3.5 rounded-xl border border-slate-200 bg-white shadow-2xs hover:bg-slate-50 text-slate-800 text-xs font-bold'}
          >
            <Sparkles className={isClassic ? 'w-3.5 h-3.5' : 'w-3.5 h-3.5 text-blue-600'} aria-hidden="true" />
            ما الجديد
          </button>
        </div>
      </div>

      {articleId && active?.id === articleId && <a href="#help-article" className="inline-flex min-h-11 items-center text-sm font-bold text-blue-800 underline">
        انتقل إلى إرشادات {active.title}
      </a>}

      <div className={isClassic ? 'grid gap-3' : 'grid grid-cols-1 md:grid-cols-2 gap-3.5'}>
        {HELP_DESTINATIONS.map(({ path, icon: Icon, primary, title, summary, action }) => (
          <a key={path} href={path} onClick={event => openHelpDestination(event, path)}
            className={`flex gap-3.5 border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${isClassic ? 'flex-wrap items-center rounded-lg p-4' : 'flex-col justify-between rounded-2xl p-5 shadow-2xs'} ${primary ? 'border-blue-200 bg-blue-50 hover:border-blue-400' : 'border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50/60'}`}>
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <span className={isClassic ? 'shrink-0 text-blue-700' : `inline-flex size-11 shrink-0 items-center justify-center rounded-xl ${primary ? 'bg-blue-600 text-white' : 'border border-blue-200/70 bg-blue-50 text-blue-700'}`} aria-hidden="true"><Icon className={isClassic ? 'size-6' : 'size-5'} /></span>
              <span className="min-w-0 flex-1">
                <span className={isClassic ? 'block text-sm font-bold text-slate-900' : 'block text-base font-extrabold text-slate-900'}>{title}</span>
                <span className="block text-xs text-slate-700 mt-1 leading-relaxed">{summary}</span>
              </span>
            </div>
            {(!isClassic || primary) && <span className={`inline-flex shrink-0 items-center gap-1.5 min-h-10 px-3.5 rounded-lg text-xs font-bold ${!isClassic ? 'self-start' : ''} ${primary ? 'bg-blue-600 text-white' : 'border border-slate-200 bg-slate-50 text-slate-800'}`}>
              {action}<ArrowLeft className="size-3.5" aria-hidden="true" />
            </span>}
          </a>
        ))}
      </div>


      <div className={isClassic
        ? 'flex flex-col sm:flex-row gap-2'
        : 'flex flex-col sm:flex-row sm:items-center gap-3 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs'}>
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-slate-500 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
          <input
            id="help-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="ابحث: كيف أرسل طلب مونتاج؟ كيف أجدول خبراً؟..."
            aria-label="بحث في المساعدة"
            className={isClassic
              ? 'w-full min-h-11 scroll-mt-24 ps-9 pe-3 py-2.5 border border-slate-300 rounded-xl text-sm bg-white'
              : 'w-full min-h-11 scroll-mt-24 ps-9 pe-3 py-2 border border-slate-200 rounded-xl text-sm bg-slate-50/70 focus:bg-white'}
          />
        </div>
        <label className={isClassic
          ? 'flex items-center gap-2 text-xs font-bold text-slate-700 px-2'
          : 'inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 text-xs font-bold text-slate-800 shrink-0 cursor-pointer'}>
          <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} />
          ما يخص قسمي فقط
        </label>
      </div>

      {articles.length === 0 ? (
        <div className="text-center text-xs text-slate-500 py-10 bg-white border border-dashed border-slate-300 rounded-2xl space-y-2">
          <p>لا توجد نتائج. جرّب كلمات أخرى.</p>
          {(query || onlyMine) && (
            <button
              type="button"
              onClick={() => { setQuery(''); setOnlyMine(false); }}
              className="min-h-11 px-3 text-xs font-bold text-blue-700 hover:underline"
            >
              مسح البحث وعرض كل المقالات
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 items-start gap-4">
          <nav aria-label="موضوعات المساعدة" className={isClassic
            ? 'bg-white border border-slate-200 rounded-2xl p-2 max-h-[36dvh] lg:max-h-[70dvh] lg:sticky lg:top-20 overflow-y-auto space-y-1'
            : 'bg-white border border-slate-200/90 rounded-2xl p-2.5 max-h-[36dvh] lg:max-h-[70dvh] lg:sticky lg:top-20 overflow-y-auto space-y-1.5 shadow-2xs'}>
            {articles.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => {
                  setActiveId(a.id);
                  requestAnimationFrame(() => {
                    const article = document.getElementById('help-article');
                    article?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
                    article?.scrollIntoView({ block: 'start' });
                  });
                }}
                aria-controls="help-article"
                aria-current={active?.id === a.id ? 'page' : undefined}
                className={`w-full text-start p-3 rounded-xl transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 ${active?.id === a.id
                  ? isClassic
                    ? 'bg-blue-50 border border-blue-200'
                    : 'bg-blue-50/90 border border-blue-200 shadow-2xs'
                  : 'hover:bg-slate-50 border border-transparent'}`}
              >
                <span className="block text-xs font-bold text-slate-800">{a.title}</span>
                <span className="block text-2xs text-slate-500 mt-0.5 line-clamp-2">{a.summary}</span>
                {a.departments.includes(myDept) && <span className="inline-block mt-1.5 px-1.5 py-px rounded bg-blue-50 text-2xs font-bold text-blue-700">لقسمك</span>}
              </button>
            ))}
          </nav>
          {active && (
            <article id="help-article" className={isClassic
              ? 'scroll-mt-20 lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-5 space-y-5'
              : 'scroll-mt-20 lg:col-span-2 bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 space-y-5 shadow-2xs'}>
              <header className={isClassic
                ? 'flex flex-wrap items-start justify-between gap-2'
                : 'flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4'}>
                <div className="min-w-0 flex-1">
                  <h2 tabIndex={-1} aria-live="polite" className="text-lg font-bold text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600">{active.title}</h2>
                  <p className="text-xs text-slate-500 mt-1">{active.summary}</p>
                   <a href={`/help/${encodeURIComponent(active.id)}`} className="no-print inline-flex min-h-10 items-center text-xs font-semibold text-blue-700 underline underline-offset-2">رابط الموضوع</a>
                  {active.departments.length > 0 && (
                    <p className="text-2xs text-slate-500 mt-1">الأقسام: {active.departments.map((id) => departmentName(id, departments)).join('، ')}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void exportDocument({
                    title: active.title, fileName: active.title, subtitle: active.summary,
                    blocks: active.sections.flatMap(section => [
                      { t: 'heading' as const, text: section.heading },
                      { t: 'list' as const, ordered: true, items: section.steps },
                    ]),
                  }, 'print')}
                  className={isClassic
                    ? 'no-print min-h-10 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700'
                    : 'no-print min-h-10 px-3.5 py-1.5 rounded-xl border border-slate-200 bg-white shadow-2xs hover:bg-slate-50 text-xs font-bold text-slate-700'}
                >
                  طباعة الدليل
                </button>
              </header>
              {active.sections.map((s) => (
                <section key={s.heading} className="space-y-2">
                  <h3 className="text-sm font-bold text-slate-800">{s.heading}</h3>
                  <ol className="space-y-2">
                    {s.steps.map((step, i) => (
                      <li key={i} className="flex gap-2.5 text-sm text-slate-700 leading-relaxed">
                        <span className="w-6 h-6 rounded-full bg-blue-50 text-blue-700 text-xs font-bold flex items-center justify-center shrink-0 tabular-nums">{i + 1}</span>
                        <span>{step}</span>
                      </li>
                    ))}
                  </ol>
                </section>
              ))}
            </article>
          )}
        </div>
      )}

      <section aria-labelledby="help-tours-title" className="space-y-2.5 [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-blue-600">
        <h2 id="help-tours-title" className={isClassic ? 'scroll-mt-24 text-sm font-bold text-slate-900' : 'scroll-mt-24 text-base font-extrabold text-slate-900'}>جولات تفاعلية</h2>
        <p className="text-xs text-slate-600">اختر مسار العمل. تنتقل الجولة بين الشاشات وتوضح خطواته دون تغيير البيانات. استخدم الأسهم للتنقل وEsc للإنهاء.</p>
        <ul className={`grid sm:grid-cols-2 xl:grid-cols-3 ${isClassic ? 'gap-2' : 'gap-3'}`}>
          {tours.map(({ id, title, summary, setup, badge }) => {
            const Icon = setup ? Settings2 : PlayCircle;
            return <li key={id}>
              <button type="button" onClick={() => setup ? setupCommand.emit('open') : tourCommand.emit(id)}
                className={`w-full h-full text-start flex items-start gap-3 border bg-white hover:border-blue-300 hover:bg-blue-50/40 ${isClassic ? 'p-3 rounded-lg border-slate-200' : 'p-4 rounded-2xl border-slate-200/90 shadow-2xs'}`}>
                <span className={isClassic ? 'shrink-0 mt-0.5 text-blue-600' : 'inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700'} aria-hidden="true"><Icon className={isClassic ? 'size-5' : 'size-4.5'} /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                    <span className="text-sm font-bold text-slate-900 leading-snug">{title}</span>
                    {!isClassic && <span className={`rounded-full border px-2 py-0.5 text-2xs font-bold tabular-nums shrink-0 ${setup ? 'border-blue-200/70 bg-blue-50 text-blue-700' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>{badge}</span>}
                  </span>
                  <span className="block text-xs text-slate-600 mt-1 leading-relaxed">{summary}{isClassic && !setup && ` · ${badge}`}</span>
                </span>
              </button>
            </li>;
          })}
        </ul>
      </section>
    </div>
  );
}
