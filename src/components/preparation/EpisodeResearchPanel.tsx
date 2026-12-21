import { useEffect, useRef, useState } from 'react';
import { ArrowUpLeft, BookOpen, RotateCw } from 'lucide-react';
import { apiFetch, ApiError } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { AiFieldDocument } from '../editor/AiFieldDocument';
import { appLocale, formatDay, zoneOptions } from '../../shared/dateFormat';
import { observeWorkspaceAssistantInvalidation } from '../../services/workspaceAssistant';
import type { CoverageNewsDate } from '../../shared/coverageSourceDate';
import type { EpisodeResearch, EpisodeResearchGap } from '../../shared/episodeResearch';

const gapLabels: Record<EpisodeResearchGap['kind'], string> = {
  'missing-brief': 'أضف فكرة الحلقة أو زاويتها.',
  'no-visible-news': 'لم تظهر أخبار مرتبطة متاحة في ملف البحث.',
  'missing-event-date': 'راجع تاريخ الحدث في بعض المواد المرتبطة.',
  'missing-publication-date': 'راجع تاريخ النشر في بعض المواد المرتبطة.',
  'missing-source-record': 'راجع توثيق مصدر بعض الأخبار.',
  'topic-without-visible-news': 'تحتاج بعض المحاور إلى مراجع متاحة.',
};
const action = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';

function SourceDate({ date, name }: { date?: CoverageNewsDate; name: string }) {
  if (!date) return null;
  const value = date.precision === 'day' ? formatDay(date.value)
    : new Date(date.value).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'medium', timeStyle: 'short' });
  return <div className="space-y-0.5">
    <dt className="text-xs text-slate-600">{name}</dt>
    <dd className="text-xs font-semibold text-slate-800"><time dateTime={date.value}>{value}</time></dd>
  </div>;
}

export function EpisodeResearchPanel({ episodeId, userId, onNavigate, onRead }: {
  episodeId: string;
  userId: string;
  onNavigate: (href: string) => void;
  onRead?: (research: EpisodeResearch | undefined) => void;
}) {
  const [summary, setSummary] = useState<EpisodeResearch>();
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState('');
  const current = useRef<AbortController | null>(null);

  useEffect(() => {
    const stop = observeWorkspaceAssistantInvalidation(listener => dataStore.subscribe(listener), () => {
      current.current?.abort();
      current.current = null;
      setSummary(undefined);
      onRead?.(undefined);
      setLoading(false);
    });
    return () => { current.current?.abort(); current.current = null; stop(); };
  }, [onRead]);

  const load = async () => {
    if (current.current) return;
    const entry = dataStore.workspaceEntryScope(userId);
    const dbId = dataStore.workspaceDatabase(userId);
    const version = dataStore.confirmedRow('episodes', episodeId)?.v;
    if (!entry || !dbId || !version) {
      setFeedback('ثبّت النسخة المحفوظة للحلقة واتصل بمدار لقراءة ملف البحث.');
      return;
    }
    const controller = new AbortController();
    current.current = controller;
    setSummary(undefined);
    onRead?.(undefined);
    setLoading(true);
    setFeedback('');
    try {
      const { data } = await apiFetch<{ data: EpisodeResearch }>(
        '/api/v1/episodes/' + encodeURIComponent(episodeId) + '/research',
        { signal: controller.signal, cache: 'no-store' },
      );
      if (controller.signal.aborted || dataStore.workspaceEntryScope(userId) !== entry) return;
      if (data.scope.userId !== userId || data.scope.dbId !== dbId || data.episode.id !== episodeId ||
        data.episode.version !== version || dataStore.confirmedRow('episodes', episodeId)?.v !== version) {
        setFeedback('تغيّرت نسخة الحلقة. حدّث سجلها ثم أعد قراءة ملف البحث.');
        return;
      }
      setSummary(data);
      onRead?.(data);
    } catch (error) {
      if (!controller.signal.aborted) {
        onRead?.(undefined);
        setFeedback(error instanceof ApiError && [403, 404].includes(error.status)
          ? 'ملف البحث غير متاح ضمن صلاحياتك الحالية.' : 'تعذّر تحميل ملف البحث. حاول مرة أخرى.');
      }
    } finally {
      if (current.current === controller) {
        current.current = null;
        setLoading(false);
      }
    }
  };

  const link = (href: string, title: string) => (
    <a href={href} className="inline-flex min-h-11 min-w-0 items-center gap-1.5 text-sm font-semibold text-blue-700 hover:underline wrap-anywhere"
      onClick={event => {
        if (event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        onNavigate(href);
      }}>{title}<ArrowUpLeft size={15} className="shrink-0" aria-hidden="true" /></a>
  );

  return (
    <section className="min-w-0 space-y-3 rounded-lg border border-slate-200 p-3" aria-labelledby="episode-research">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 id="episode-research" className="font-bold text-slate-900">ملف بحث الحلقة</h4>
        <button type="button" className={action} disabled={loading} onClick={() => void load()}>
          {summary ? <RotateCw size={16} aria-hidden="true" /> : <BookOpen size={16} aria-hidden="true" />}
          {summary ? 'تحديث المصادر' : 'راجع المصادر المرتبطة'}
        </button>
      </div>
      <AiFieldDocument key={JSON.stringify([episodeId, userId])} workspace="programmes" />
      {loading && <p className="text-sm text-slate-700" role="status">جارٍ التحقق من روابط البحث…</p>}
      {feedback && <p className="text-sm text-slate-700" role="status">{feedback}</p>}
      {summary && <div className="space-y-3">
        {summary.episode.brief?.angle && <p className="whitespace-pre-line wrap-anywhere text-sm text-slate-800">{summary.episode.brief.angle}</p>}
        {summary.episodeHistoryUnavailable && <p role="status" className="text-sm text-slate-700">تعذّر تحديث الحلقات السابقة. بقية مراجع الحلقة متاحة.</p>}
        {summary.previousEpisodes?.length > 0 && (
          <section aria-label="حلقات سابقة من البرنامج" className="space-y-1 border-b border-slate-200 pb-2">
            <h5 className="text-sm font-semibold text-slate-900">حلقات سابقة من البرنامج</h5>
            <ul className="divide-y divide-slate-200">
              {summary.previousEpisodes.map(episode => (
                <li key={episode.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                  {link(episode.path, episode.title)}
                  <time dateTime={episode.broadcastDate.value} className="text-xs text-slate-600">
                    {formatDay(episode.broadcastDate.value.slice(0, 10))}
                  </time>
                </li>
              ))}
            </ul>
          </section>
        )}
        {!summary.newsAccess && <p className="text-sm text-slate-700">تتطلب قراءة الأخبار المرتبطة صلاحية عرض الأخبار.</p>}
        {summary.articles.length > 0 && <ul className="divide-y divide-slate-200">
          {summary.articles.map(article => <li key={article.id} className="space-y-2 py-2">
            {link(article.path, article.title)}
            <dl className="flex flex-wrap gap-x-4 gap-y-1">
              <SourceDate date={article.eventDate} name="تاريخ الحدث" />
              <SourceDate date={article.publicationDate} name="تاريخ نشر الخبر" />
              {article.source?.kind === 'wire' && <SourceDate date={article.source.date}
                name={article.source.dateKind === 'observed' ? 'تاريخ رصد المصدر' : 'تاريخ نشر المصدر'} />}
              {article.source?.kind === 'wire' && <SourceDate date={article.source.retrievedAt} name="وقت استرجاع المصدر" />}
            </dl>
            {article.source && <p className="text-xs text-slate-700">
              {article.source.kind === 'wire' ? <>{article.source.name} · {link(article.source.path, article.source.title)}</> : article.source.name}
            </p>}
          </li>)}
        </ul>}
        {summary.gaps.length > 0 && <div className="space-y-1 rounded-lg bg-slate-50 p-3">
          <h5 className="text-sm font-bold text-slate-900">بنود تحتاج إلى مراجعة</h5>
          <ul className="list-disc space-y-1 ps-5 text-sm text-slate-700">
            {summary.gaps.map(gap => <li key={gap.kind}>{gapLabels[gap.kind]}</li>)}
          </ul>
        </div>}
        {summary.topics.length > 0 && <ul className="flex flex-wrap gap-1.5" aria-label="محاور الحلقة">
          {summary.topics.map(topic => <li key={topic.id} className="rounded-full border border-slate-200 px-2 py-1 text-xs text-slate-700">{topic.title}</li>)}
        </ul>}
        {summary.archive === 'separate-rights-check' && <p className="text-xs text-slate-600">تُراجع حقوق مواد مَشهد في مرفقات الحلقة عند اختيار المادة.</p>}
      </div>}
    </section>
  );
}
