import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { dataStore } from '../../services/dataStore';
import { ApiError, apiFetch } from '../../services/http';
import { combineCoverageReviews, COVERAGE_REVIEW_ARTICLE_LIMIT, type CoverageResearch, type CoverageResearchGapKind } from '../../shared/coverageResearch';
import { appLocale, formatDay } from '../../shared/dateFormat';
import type { CoverageNewsDate } from '../../shared/coverageSourceDate';

import { CoverageClaimComparison } from './CoverageClaimComparison';

interface Props { storyId: string; userId: string; articleIds: string[] }

const subscribeWorkspace = (notify: () => void) => dataStore.subscribe(notify);
const linkClass = 'font-semibold text-blue-700 hover:underline wrap-anywhere';
const gaps: Record<CoverageResearchGapKind, string> = {
  'missing-brief': 'ما الهدف التحريري للتغطية؟ أضف وصفًا يحدّد السؤال الذي تريد الإجابة عنه.',
  'missing-location': 'أين وقع الحدث؟ راجع مصدرًا أو إفادة ميدانية لتثبيت الموقع.',
  'no-articles': 'لا توجد أخبار مرتبطة متاحة في هذه المراجعة. اربط مادة يمكن الرجوع إليها.',
  'missing-event-date': 'متى وقع الحدث؟ تحقّق من التاريخ في مادة المصدر لهذه الأخبار.',
  'missing-source-record': 'أين المادة الأصلية لهذه الأخبار؟ أرفق مرجعًا يمكن الرجوع إليه.',
  'different-dates': 'هل تشير التواريخ المختلفة في الأخبار ذات العنوان نفسه إلى الحدث نفسه؟ راجع المواد قبل اعتماد تاريخ.',
};
const angles: Record<CoverageResearch['angles'][number], { title: string; question: string }> = {
  context: { title: 'خلفية تفسيرية', question: 'ما الخلفية التي تسندها المواد المرتبطة، وما الذي يحتاج إلى مرجع مستقل؟' },
  field: { title: 'زاوية ميدانية', question: 'ما الذي يمكن توثيقه في الموقع المسجّل قبل استخدامه في التغطية؟' },
  human: { title: 'زاوية إنسانية', question: 'مَن يمكنه وصف الأثر من المعنيين مباشرة؟ تحقّق من صفته وما يمكن توثيقه من شهادته.' },
};

export function CoverageResearchPanel(props: Props) {
  const entry = useSyncExternalStore(subscribeWorkspace, () => dataStore.workspaceEntryScope(props.userId), () => null);
  const articleIds = [...new Set(props.articleIds)];
  return entry ? <CoverageResearchReview key={JSON.stringify([entry, props.storyId, articleIds])}
    {...props} articleIds={articleIds} entry={entry} />
    : <p className="text-xs text-slate-600">اتصل بمدار لمراجعة الأدلة المسجّلة.</p>;
}

function CoverageResearchReview({ storyId, userId, articleIds, entry }: Props & { entry: string }) {
  const [review, setReview] = useState<CoverageResearch | null>(null);
  const [batch, setBatch] = useState(0);
  const [checked, setChecked] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const cancel = () => {
      request.current?.abort();
      request.current = null;
    };
    const unsubscribe = dataStore.subscribe(event => {
      if (event.type !== 'data-changed' || !event.collections.some(name => name === 'stories' || name === 'news' ||
        name === 'wires' || name === 'sources' || name === 'settings' || name === 'roles' || name === 'users')) return;
      cancel();
      setReview(null);
      setBusy(false);
      setError('');
    });
    return () => { unsubscribe(); cancel(); };
  }, []);

  const inspect = async () => {
    if (request.current || dataStore.workspaceEntryScope(userId) !== entry) return;
    const controller = new AbortController();
    request.current = controller;
    const current = () => request.current === controller && !controller.signal.aborted &&
      dataStore.workspaceEntryScope(userId) === entry;
    setBusy(true);
    setBatch(0);
    setChecked(0);
    setReview(null);
    setError('');
    try {
      const pages: CoverageResearch[] = [];
      for (let i = 0; i < Math.max(1, articleIds.length); i += COVERAGE_REVIEW_ARTICLE_LIMIT) {
        if (!current()) return;
        const { data } = await apiFetch<{ data: CoverageResearch }>('/api/v1/stories/' + encodeURIComponent(storyId) + '/editorial-review', {
          method: 'POST', signal: controller.signal, json: { articleIds: articleIds.slice(i, i + COVERAGE_REVIEW_ARTICLE_LIMIT) },
        });
        if (!current() || data.storyId !== storyId || data.scope.userId !== userId ||
          data.scope.dbId !== dataStore.workspaceDatabase(userId)) return;
        pages.push(data);
        setChecked(Math.min(articleIds.length, i + COVERAGE_REVIEW_ARTICLE_LIMIT));
      }
      setReview(combineCoverageReviews(pages));
    } catch (failure) {
      if (current()) setError(failure instanceof ApiError ? failure.message : 'تعذّر فحص الأدلة. أعد المحاولة.');
    } finally {
      if (current()) {
        request.current = null;
        setBusy(false);
      }
    }
  };

  const start = batch * COVERAGE_REVIEW_ARTICLE_LIMIT;
  const articles = review?.articles.slice(start, start + COVERAGE_REVIEW_ARTICLE_LIMIT) ?? [];
  return <div className="space-y-3 text-xs text-slate-700">
    <button type="button" disabled={busy} onClick={() => void inspect()}
      className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50">مراجعة الأدلة</button>
    {busy && <p role="status">جارٍ فحص المواد المرتبطة… {checked} من {articleIds.length}</p>}
    {error && <p role="alert" className="text-rose-700">{error}</p>}
    {review && <>
      <ResearchResults review={review} limited={review.articles.length < articleIds.length} />
      {review.articles.length > COVERAGE_REVIEW_ARTICLE_LIMIT && <div className="flex gap-3 items-center">
        <button type="button" className="min-h-11" disabled={!batch} onClick={() => setBatch(batch - 1)}>السابق</button>
        <span>مقارنة الادعاءات من {start + 1} إلى {start + articles.length} من {review.articles.length}</span>
        <button type="button" className="min-h-11" disabled={start + articles.length >= review.articles.length} onClick={() => setBatch(batch + 1)}>التالي</button>
      </div>}
      {review.articles.length > 0 && <CoverageClaimComparison key={batch} review={{ ...review, articles }} entry={entry} />}
    </>}
  </div>;
}

function ResearchDate({ date, instant }: { date: CoverageNewsDate; instant: Intl.DateTimeFormat }) {
  return <time dateTime={date.value}>
    {date.precision === 'day' ? formatDay(date.value) : instant.format(Date.parse(date.value))}
  </time>;
}

function ResearchResults({ review, limited }: { review: CoverageResearch; limited: boolean }) {
  const articlesById = new Map(review.articles.map(article => [article.id, article]));
  const instant = new Intl.DateTimeFormat(appLocale(), { dateStyle: 'short', timeStyle: 'short', timeZone: review.timeZone });
  return <div className="space-y-4">
    {(review.context.description || review.context.location) && <section aria-label="السياق المسجّل" className="space-y-1">
      <h4 className="font-bold text-slate-800">السياق المسجّل</h4>
      {review.context.description && <p className="whitespace-pre-line wrap-anywhere">{review.context.description}</p>}
      {review.context.location && <p className="wrap-anywhere">الموقع المسجّل: {review.context.location}</p>}
    </section>}
    <section aria-label="أسئلة التحقق" className="space-y-2 border-t border-slate-200 pt-3">
      <h4 className="font-bold text-slate-800">أسئلة التحقق</h4>
      {review.gaps.length ? <ul className="space-y-2">{review.gaps.map(gap => <li key={gap.kind} className="space-y-1">
        <p>{gaps[gap.kind]}</p>
        {gap.articleIds.length > 0 && <ul className="space-y-0.5 border-s border-slate-200 ps-2">
          {gap.articleIds.map(id => {
            const article = articlesById.get(id);
            return article && <li key={id} className="flex flex-wrap items-baseline gap-x-2">
              <a className={linkClass} href={'/news/' + encodeURIComponent(id)}>{article.title}</a>
              <span>مسؤول المتابعة · {article.responsible || 'غير معيّن'}</span>
              {gap.kind === 'different-dates' && article.eventDate && <ResearchDate date={article.eventDate} instant={instant} />}
            </li>;
          })}
        </ul>}
      </li>)}</ul> : <p>الحقول المفحوصة مكتملة في السجلات المتاحة. راجع الأدلة قبل اعتماد الوقائع.</p>}
    </section>
    {review.angles.length > 0 && <section aria-label="زوايا للبحث" className="space-y-2 border-t border-slate-200 pt-3">
      <h4 className="font-bold text-slate-800">زوايا للبحث</h4>
      <ul className="space-y-2">{review.angles.map(kind => <li key={kind}>
        <p className="font-semibold text-slate-800">{angles[kind].title}</p>
        <p>{angles[kind].question}</p>
      </li>)}</ul>
    </section>}
    {review.articles.length > 0 && <section aria-label="المصادر المسجّلة" className="space-y-2 border-t border-slate-200 pt-3">
      <h4 className="font-bold text-slate-800">المصادر المسجّلة</h4>
      {limited && <p>تعذّر فحص بعض المواد. النتائج تخص الأخبار المتاحة فقط.</p>}
      <ul className="divide-y divide-slate-200">{review.articles.map(article => <li key={article.id} className="space-y-1 py-2">
        <a className={linkClass} href={'/news/' + encodeURIComponent(article.id)}>{article.title}</a>
        {article.source?.kind === 'wire' && <p className="wrap-anywhere">مادة المصدر: <a className={linkClass}
          href={'/wires/' + encodeURIComponent(article.source.id)}>{article.source.title}</a> · {article.source.name}</p>}
        {article.source?.kind === 'catalog' && <p className="wrap-anywhere">اسم المصدر المسجّل: {article.source.name}</p>}
        {article.eventDate && <p>تاريخ الحدث المسجّل: <ResearchDate date={article.eventDate} instant={instant} /></p>}
      </li>)}</ul>
    </section>}
  </div>;
}
