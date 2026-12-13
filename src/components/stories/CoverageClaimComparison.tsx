import { ChevronDown, Sparkles } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { dataStore } from '../../services/dataStore';
import { ApiError, apiFetch } from '../../services/http';
import { createCopilotCaller } from '../../services/copilot';
import { buildCopilotRequest, type AiProviderId } from '../../shared/aiReview';
import type { ClaimComparison, ClaimComparisonPrepared, ClaimEvidenceRelation, ClaimSourceOption } from '../../shared/coverageClaimComparison';
import type { CoverageResearch } from '../../shared/coverageResearch';
import type { CoverageNewsDate } from '../../shared/coverageSourceDate';
import { appLocale, formatDay } from '../../shared/dateFormat';

const field = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-start font-normal text-slate-800';
const button = 'inline-flex min-h-11 items-center justify-center rounded-lg px-3 font-semibold disabled:opacity-50';
const secondary = button + ' border border-slate-300 bg-white hover:bg-slate-50';
const link = 'min-w-0 font-semibold text-blue-700 hover:underline wrap-anywhere';
const outcome: Record<ClaimComparison['status'], string> = {
  supported: 'مدعوم بالاقتباس',
  conflicting: 'متعارض',
  'needs-verification': 'يحتاج تحققًا',
  insufficient: 'غير كافٍ',
};
const reading: Record<ClaimEvidenceRelation, string> = {
  supports: 'يؤيد الادعاء صراحةً',
  contradicts: 'يناقض الادعاء صراحةً',
  unclear: 'دلالته تحتاج تحققًا',
};

type Draft = { wireId: string; quote: string; relation: ClaimEvidenceRelation; reason: string };
const blank: Draft = { wireId: '', quote: '', relation: 'unclear', reason: '' };

export function CoverageClaimComparison({ review, entry }: { review: CoverageResearch; entry: string }) {
  const [articleId, setArticleId] = useState(review.articles[0]?.id || '');
  const [prepared, setPrepared] = useState<ClaimComparisonPrepared | null>(null);
  const [claim, setClaim] = useState('');
  const [drafts, setDrafts] = useState<[Draft, Draft]>([blank, blank]);
  const [checked, setChecked] = useState(false);
  const [aiAssisted, setAiAssisted] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [result, setResult] = useState<ClaimComparison | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const articleField = useId();
  const request = useRef<AbortController | null>(null);
  const aiAbort = useRef<AbortController | null>(null);
  const [callCopilot] = useState(createCopilotCaller);
  useEffect(() => () => { request.current?.abort(); aiAbort.current?.abort(); }, []);

  function reset() {
    setPrepared(null);
    setClaim('');
    setDrafts([blank, blank]);
    setChecked(false);
    setAiAssisted(false);
    setResult(null);
    setError('');
  }

  async function ask<T extends ClaimComparison | ClaimComparisonPrepared>(json: object, respond: (data: T) => void) {
    const sameWorkspace = () => dataStore.workspaceEntryScope(review.scope.userId) === entry;
    if (request.current || !sameWorkspace()) return;
    const controller = new AbortController();
    request.current = controller;
    const current = () => !controller.signal.aborted && sameWorkspace();
    setBusy(true);
    setError('');
    try {
      const { data } = await apiFetch<{ data: T }>(
        '/api/v1/stories/' + encodeURIComponent(review.storyId) + '/claim-comparison',
        { method: 'POST', json, signal: controller.signal },
      );
      if (current() && data.storyId === review.storyId && data.scope.userId === review.scope.userId &&
          data.scope.dbId === review.scope.dbId && data.scope.dbId === dataStore.workspaceDatabase(review.scope.userId)) respond(data);
    } catch (failure) {
      if (current()) {
        if (failure instanceof ApiError && [403, 404, 409].includes(failure.status)) reset();
        setError(failure instanceof ApiError ? failure.message : 'تعذّر فحص النصوص المحفوظة. أعد المحاولة.');
      }
    } finally {
      request.current = null;
      if (current()) setBusy(false);
    }
  }

  async function analyzeWithAi() {
    if (!prepared || aiAbort.current || dataStore.workspaceEntryScope(review.scope.userId) !== entry) return;
    const controller = new AbortController();
    aiAbort.current = controller;
    setAiBusy(true);
    setError('');
    try {
      const status = await apiFetch<{
        defaultProvider: AiProviderId | null;
        featureProviders?: Record<string, { provider: AiProviderId; model: string } | null | undefined>;
        featurePolicyRevision?: string;
      }>('/api/v1/ai/status?workspace=newsroom', { signal: controller.signal });
      const route = status.featureProviders?.CLAIM_DIFF;
      if (route === null) {
        setError('تحليل الاختلافات بالذكاء الاصطناعي معطّل في الإعدادات.');
        return;
      }
      const provider = route?.provider ?? status.defaultProvider ?? '';
      if (!provider) {
        setError('لا يوجد مزوّد ذكاء اصطناعي متاح لهذا التحليل.');
        return;
      }
      const payload = buildCopilotRequest({
        mode: 'CLAIM_DIFF',
        provider,
        localOnly: false,
        title: review.articles.find(item => item.id === articleId)?.title || '',
        claimContext: {
          claims: prepared.claim.excerpts.slice(0, 12),
          sources: prepared.sources.slice(0, 8).map(item => ({
            wireId: item.wireId,
            source: item.source,
            excerpts: item.excerpts.slice(0, 8),
          })),
        },
      });
      if (!payload) return;
      const response = await callCopilot<{
        data: { type: 'CLAIM_DIFF'; comparisons: { claim: string; wireId: string; sourceQuote: string; relation: ClaimEvidenceRelation; reason: string }[] };
      }>({ ...payload, workspace: 'newsroom', featurePolicyRevision: status.featurePolicyRevision }, controller.signal);
      if (controller.signal.aborted || response.data?.type !== 'CLAIM_DIFF') return;
      const items = response.data.comparisons ?? [];
      if (!items.length) {
        setError('لم يرصد المساعد اختلافات إضافية بين الاقتباسات المختارة.');
        return;
      }
      const firstClaim = prepared.claim.excerpts.find(c => items.some(it => it.claim === c)) ?? items[0]!.claim;
      const matched = items.filter(it => it.claim === firstClaim).slice(0, 2);
      const nextDrafts: [Draft, Draft] = [blank, blank];
      let slot = 0;
      for (const hit of matched) {
        const src = prepared.sources.find(s => s.wireId === hit.wireId);
        if (!src || slot > 1) continue;
        const quote = src.excerpts.find(q => q === hit.sourceQuote) ?? src.excerpts[0] ?? '';
        if (!quote) continue;
        nextDrafts[slot] = {
          wireId: src.wireId,
          quote,
          relation: prepared.canJudge && src.date ? hit.relation : 'unclear',
          reason: hit.reason.slice(0, 220),
        };
        slot++;
      }
      if (prepared.claim.excerpts.includes(firstClaim)) setClaim(firstClaim);
      setDrafts(nextDrafts);
      setChecked(false);
      setResult(null);
      setAiAssisted(true);
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error ? failure.message : 'تعذّر إتمام التحليل الأولي بالذكاء الاصطناعي.');
      }
    } finally {
      if (aiAbort.current === controller) {
        aiAbort.current = null;
        setAiBusy(false);
      }
    }
  }

  const instant = new Intl.DateTimeFormat(appLocale(), { dateStyle: 'short', timeStyle: 'short', timeZone: review.timeZone });
  const chosen = drafts.flatMap(draft => {
    const source = prepared?.sources.find(item => item.wireId === draft.wireId);
    return source ? [{ ...draft, articleId: source.articleId, version: source.version }] : [];
  });
  const needsReview = chosen.some(item => item.relation !== 'unclear');
  const ready = claim && chosen.every(item => item.quote &&
    (item.relation === 'unclear' || (item.reason.trim().length >= 12 && (item.relation !== 'contradicts' || item.quote !== claim)))) &&
    (!needsReview || checked);

  function update(slot: 0 | 1, value: Draft) {
    setDrafts(([first, second]) => slot === 1 ? [first, value] : [value, value.wireId ? second : blank]);
    setChecked(false);
    setResult(null);
  }

  return <details className="group border-t border-slate-200 pt-2">
    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 font-semibold text-blue-700 hover:underline [&::-webkit-details-marker]:hidden">
      مقارنة ادعاء بالمصادر
      <ChevronDown aria-hidden="true" className="size-4 shrink-0 group-open:rotate-180" />
    </summary>
    <div className="space-y-3 pb-1 text-sm">
      <p>اختر اقتباسًا من الخبر وقارنه بمادة أو مادتين من المصادر المرتبطة بالتغطية.</p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid min-w-0 flex-1 basis-52 gap-1 font-semibold">
          <label htmlFor={articleField}>الخبر محل المراجعة</label>
          <select id={articleField} className={field} value={articleId} disabled={busy} onChange={event => { setArticleId(event.target.value); reset(); }}>
            {review.articles.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </div>
        <button type="button" className={secondary} disabled={busy || !articleId} onClick={() => {
          reset();
          void ask<ClaimComparisonPrepared>({ action: 'prepare', articleId, evidenceArticleIds: review.articles.map(item => item.id) }, setPrepared);
        }}>استرجع الاقتباسات</button>
      </div>
      {busy && <p role="status">جارٍ فحص النصوص والمصادر…</p>}
      {error && <p role="alert" className="text-rose-700">{error}</p>}
      {prepared && !prepared.claim.excerpts.length && <p>لا يوجد اقتباس مناسب في النص المحفوظ. اختر خبرًا آخر.</p>}
      {prepared && !!prepared.claim.excerpts.length && <>
        {prepared.sources.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={secondary + ' border-blue-200 bg-blue-50 text-blue-900 hover:bg-blue-100'} disabled={busy || aiBusy}
              onClick={() => void analyzeWithAi()}>
              <Sparkles className="size-4 me-1.5" aria-hidden="true" />
              {aiBusy ? 'جارٍ التحليل الأولي…' : 'تحليل أولي للاختلافات بالذكاء الاصطناعي'}
            </button>
            {aiAssisted && <span role="status" className="text-xs font-semibold text-amber-800">تحليل أولي — راجع كل اقتباس وأكّد التحقق بنفسك قبل الاعتماد.</span>}
          </div>
        )}
        <QuoteChoice label="اقتباس الادعاء" value={claim} excerpts={prepared.claim.excerpts} disabled={busy}
          onChange={value => { setClaim(value); setChecked(false); setResult(null); }} />
        {prepared.sources.length === 0 && <p>لا توجد نصوص متاحة لمواد مصدر مرتبطة في هذه المراجعة.</p>}
        {prepared.sources.length > 0 && <EvidenceChoice label="المصدر الأول" draft={drafts[0]}
          sources={prepared.sources.filter(item => item.wireId !== drafts[1].wireId)} disabled={busy}
          canJudge={prepared.canJudge} instant={instant} onChange={value => update(0, value)} />}
        {prepared.sources.length > 1 && drafts[0].wireId && <EvidenceChoice label="المصدر الثاني" draft={drafts[1]}
          sources={prepared.sources.filter(item => item.wireId !== drafts[0].wireId)} disabled={busy}
          canJudge={prepared.canJudge} instant={instant} onChange={value => update(1, value)} />}
        {needsReview && <label className="flex min-h-11 items-center gap-2 rounded-lg bg-slate-50 px-3 py-2">
          <input type="checkbox" checked={checked} disabled={busy} className="size-5 shrink-0 accent-blue-600"
            onChange={event => { setChecked(event.target.checked); setResult(null); }} />
          راجعت الاقتباسات وتحققت من أن الدلالة الصريحة تتعلق بالواقعة نفسها.
        </label>}
        <button type="button" className={button + ' bg-blue-600 text-white hover:bg-blue-700'} disabled={busy || !ready} onClick={() => {
          setResult(null);
          void ask<ClaimComparison>({ action: 'compare', scope: prepared.scope, articleId, articleVersion: prepared.claim.version,
            claim, reviewed: checked, evidence: chosen }, setResult);
        }}>{needsReview ? 'أكّد التقييم واعرض المقارنة' : 'اعرض حالة الأدلة'}</button>
      </>}
      {result && <ComparisonResult result={result} instant={instant} />}
    </div>
  </details>;
}

function DateDisplay({ date, instant }: { date?: CoverageNewsDate; instant: Intl.DateTimeFormat }) {
  if (!date) return <>غير مسجّل</>;
  return <time dateTime={date.value}>{date.precision === 'day' ? formatDay(date.value) : instant.format(Date.parse(date.value))}</time>;
}

function SourceDate({ source, instant }: {
  source: Pick<ClaimSourceOption, 'date' | 'dateKind' | 'retrievedAt'>; instant: Intl.DateTimeFormat;
}) {
  if (source.date) return <>{source.dateKind === 'observed' ? 'وقت الرصد المسجّل' : 'تاريخ النشر المسجّل'} · <DateDisplay date={source.date} instant={instant} /></>;
  if (source.retrievedAt) return <>وقت الاسترجاع المسجّل · <DateDisplay date={source.retrievedAt} instant={instant} /></>;
  return <>تاريخ المصدر غير مسجّل</>;
}

function QuoteChoice({ label, excerpts, value, disabled, onChange }: {
  label: string; excerpts: string[]; value: string; disabled: boolean; onChange: (quote: string) => void;
}) {
  const quoteField = useId();
  return <div className="grid min-w-0 gap-1">
    <div className="grid min-w-0 gap-1 font-semibold">
      <label htmlFor={quoteField}>{label}</label>
      <select id={quoteField} className={field + ' truncate'} value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
        <option value="">اختر اقتباسًا</option>
        {excerpts.map(text => <option value={text} key={text}>{text.length > 90 ? text.slice(0, 89) + '…' : text}</option>)}
      </select>
    </div>
    {value && <blockquote className="rounded-lg bg-slate-50 px-3 py-2 wrap-anywhere">«{value}»</blockquote>}
  </div>;
}

function EvidenceChoice({ label, draft, sources, canJudge, instant, disabled, onChange }: {
  label: string; draft: Draft; sources: ClaimSourceOption[]; canJudge: boolean; instant: Intl.DateTimeFormat;
  disabled: boolean; onChange: (draft: Draft) => void;
}) {
  const fieldId = useId();
  const source = sources.find(item => item.wireId === draft.wireId);
  return <fieldset className="min-w-0 space-y-2 border-t border-slate-200 pt-3" disabled={disabled}>
    <div className="grid min-w-0 gap-1 font-semibold">
      <label htmlFor={fieldId}>{label}</label>
      <select id={fieldId} className={field + ' truncate'} value={draft.wireId} onChange={event => onChange({ ...blank, wireId: event.target.value })}>
        <option value="">اختر مادة مصدر إن توفرت</option>
        {sources.map(item => <option key={item.wireId} value={item.wireId}>{item.title} · {item.source}</option>)}
      </select>
    </div>
    {source && <>
      <p className="flex flex-wrap gap-x-2 text-xs">
        <a href={'/wires/' + encodeURIComponent(source.wireId)} target="_blank" rel="noreferrer" className={link}
          aria-label={'فتح مادة المصدر في تبويب جديد: ' + source.title}>فتح مادة المصدر</a>
        <span><SourceDate source={source} instant={instant} /></span>
      </p>
      <QuoteChoice label={'اقتباس ' + label} excerpts={source.excerpts} value={draft.quote} disabled={disabled}
        onChange={quote => onChange({ ...draft, quote })} />
      {source.date && canJudge ? <div className="grid min-w-0 gap-1 font-semibold">
        <label htmlFor={fieldId + '-relation'}>{'دلالة ' + label}</label>
        <select id={fieldId + '-relation'} className={field} value={draft.relation} onChange={event => onChange({ ...draft, relation: event.target.value as ClaimEvidenceRelation })}>
          {(['unclear', 'supports', 'contradicts'] as const).map(relation => <option key={relation} value={relation}>{reading[relation]}</option>)}
        </select>
      </div> : <p className="text-xs">{source.date ? 'تقييم الدلالة متاح لمن يراجع الأخبار.' : 'تحتاج دلالة هذا المصدر إلى تحقق لأن وقت النشر أو الرصد غير معلوم.'}</p>}
      {draft.relation !== 'unclear' && <div className="grid min-w-0 gap-1 font-semibold">
        <label htmlFor={fieldId + '-reason'}>{'سبب تقييم ' + label}</label>
        <textarea id={fieldId + '-reason'} className={field + ' py-2'} value={draft.reason} rows={2} maxLength={220}
          placeholder="بيّن كيف يصرّح الاقتباس بالموافقة أو المخالفة"
          onChange={event => onChange({ ...draft, reason: event.target.value })} />
      </div>}
    </>}
  </fieldset>;
}

function ComparisonResult({ result, instant }: { result: ClaimComparison; instant: Intl.DateTimeFormat }) {
  return <section aria-label="نتيجة مقارنة الادعاء" className="space-y-3 border-t border-slate-200 pt-3">
    <p role="status" className="font-bold text-slate-800">{outcome[result.status]}</p>
    <div className="space-y-1">
      <a className={link} href={'/news/' + encodeURIComponent(result.claim.articleId)}>{result.claim.title}</a>
      <blockquote className="wrap-anywhere">«{result.claim.quote}»</blockquote>
      <p className="text-xs">تاريخ الحدث في الخبر · <DateDisplay date={result.claim.eventDate} instant={instant} /></p>
    </div>
    <ul className="divide-y divide-slate-200">
      {result.evidence.map(item => <li key={item.wireId} className="space-y-1 py-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <a className={link} href={'/wires/' + encodeURIComponent(item.wireId)}>{item.title}</a>
          <span className="font-semibold text-slate-800">{reading[item.relation]}</span>
        </div>
        <p className="text-xs wrap-anywhere">{item.source} · <SourceDate source={item} instant={instant} /></p>
        <blockquote className="rounded-lg bg-slate-50 px-3 py-2 wrap-anywhere">«{item.quote}»</blockquote>
        {item.reason && <p className="wrap-anywhere">قراءة المحرر · {item.reason}</p>}
      </li>)}
    </ul>
    {!result.evidence.length && <p>لم يُستشهد بمادة مصدر. أضف اقتباسًا متاحًا للمراجعة.</p>}
  </section>;
}
