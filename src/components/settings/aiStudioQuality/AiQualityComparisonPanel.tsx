import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../../../services/http';
import { apiService } from '../../../services/api';
import { checkEditorialStyleCompliance } from '../../../shared/editorialStyleCheck';
import { claimContexts } from '../../aiWorkspace/ClaimReview';

export function reviewChangedClaims(source: string, result: string) {
  const keys = (text: string) => claimContexts(text).map(c => c.context).sort();
  return JSON.stringify(keys(source)) !== JSON.stringify(keys(result));
}

interface ApprovedExemplar {
  id: string;
  title: string;
  domain: 'news' | 'programmes';
  material: string;
}

interface PromptSummary {
  key: string;
  title: string;
  domain: 'news' | 'programmes';
  versions: { number: number; title: string; status: string; publishedAt?: string }[];
}

interface QualityMetricsSnapshot {
  totals: { applied: number; edited: number; dismissed: number; acceptanceRate: number };
  byFeature: { key: string; applied: number; edited: number; dismissed: number; total: number; acceptanceRate: number }[];
  byProvider: { key: string; applied: number; edited: number; dismissed: number; total: number; acceptanceRate: number }[];
}

interface ProviderOption {
  id: string;
  model: string;
}

interface AbSideResult {
  provider: string;
  model: string;
  latencyMs: number;
  result: Record<string, unknown>;
}

interface AbCompareResponse {
  exemplarId: string;
  domain: 'news' | 'programmes';
  mode: string;
  left: AbSideResult;
  right: AbSideResult;
}

const panel = 'min-w-0 rounded-xl border border-slate-200 bg-white p-4';
const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600';
const primary = 'min-h-11 rounded-xl bg-blue-700 px-4 py-2 text-sm font-bold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50';

function extractReadableText(result: Record<string, unknown>): string {
  const plain = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (typeof result.polishedContent === 'string') return plain(result.polishedContent);
  if (typeof result.content === 'string') return plain(result.content);
  if (Array.isArray(result.suggestions)) {
    return (result.suggestions as Array<{ angle?: string; premise?: string }>)
      .map((item, idx) => `${idx + 1}. ${item.angle ?? ''} — ${item.premise ?? ''}`.trim())
      .join('\n');
  }
  return JSON.stringify(result, null, 2);
}

export function AiQualityComparisonPanel({
  exemplars,
  prompts,
}: {
  exemplars: readonly ApprovedExemplar[];
  prompts: readonly PromptSummary[];
}) {
  const [metrics, setMetrics] = useState<QualityMetricsSnapshot | null>(null);
  const [providers, setProviders] = useState<ProviderOption[]>([]);
  const [exemplarId, setExemplarId] = useState(exemplars[0]?.id ?? '');
  const [mode, setMode] = useState<'PROOFREAD' | 'PROMPTER_POLISH' | 'TV_REWRITE' | 'IDEAS'>('PROOFREAD');
  const [leftProvider, setLeftProvider] = useState('');
  const [leftModel, setLeftModel] = useState('');
  const [leftPrompt, setLeftPrompt] = useState('');
  const [rightProvider, setRightProvider] = useState('');
  const [rightModel, setRightModel] = useState('');
  const [rightPrompt, setRightPrompt] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [comparison, setComparison] = useState<AbCompareResponse | null>(null);
  const [blind, setBlind] = useState(false);
  const [swapped, setSwapped] = useState(false);
  const [verdict, setVerdict] = useState('');
  const [issue, setIssue] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const [review, setReview] = useState({a:'', b:'', changed:false});

  const stylebook = useMemo(() => {
    try { return apiService.getSettings()?.editorialPublishing?.stylebook; }
    catch { return undefined; }
  }, []);

  useEffect(() => {
    if (!exemplars.some(item => item.id === exemplarId)) {
      setExemplarId(exemplars[0]?.id ?? '');
    }
  }, [exemplars, exemplarId]);

  useEffect(() => {
    const controller = new AbortController();
    void apiFetch<{ success: boolean; data: QualityMetricsSnapshot }>('/api/v1/ai/quality-metrics', { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setMetrics(data); })
      .catch(() => { /* Metrics panel stays compact when unavailable. */ });
    void apiFetch<{ providers?: ProviderOption[]; defaultProvider?: string | null }>('/api/v1/ai/status', { signal: controller.signal })
      .then(status => {
        if (controller.signal.aborted) return;
        const available = (status.providers ?? []).filter(item => item.id !== 'google-account');
        setProviders(available);
        if (available[0]) {
          setLeftProvider(current => current || available[0]!.id);
          setLeftModel(current => current || available[0]!.model);
          const second = available[1] ?? available[0]!;
          setRightProvider(current => current || second.id);
          setRightModel(current => current || second.model);
        }
      })
      .catch(() => { /* Status check handled via form disabled state. */ });
    return () => controller.abort();
  }, []);

  const selectedExemplar = exemplars.find(item => item.id === exemplarId);
  const domainPrompts = prompts
    .filter(item => !selectedExemplar || item.domain === selectedExemplar.domain)
    .flatMap(item => item.versions.filter(version => version.status === 'published').map(version => ({
      id: `${item.key}:${version.number}`,
      label: `${item.title} · نسخة ${version.number}`,
      key: item.key,
      version: version.number,
    })));

  const runComparison = async () => {
    if (!selectedExemplar || !leftProvider || !leftModel.trim() || !rightProvider || !rightModel.trim() || !consent || busy) return;
    setBusy(true);
    setComparison(null);
    setVerdict('');
    setIssue('');
    setError('');
    try {
      const parsePrompt = (sel: string) => {
        if (!sel) return {};
        const [promptKey, ver] = sel.split(':');
        return { promptKey, promptVersion: Number(ver) };
      };
      const { data } = await apiFetch<{ success: boolean; data: AbCompareResponse }>('/api/v1/ai-studio/governance/ab-compare', {
        method: 'POST',
        json: {
          domain: selectedExemplar.domain,
          exemplarId: selectedExemplar.id,
          mode,
          left: { provider: leftProvider, model: leftModel.trim(), ...parsePrompt(leftPrompt) },
          right: { provider: rightProvider, model: rightModel.trim(), ...parsePrompt(rightPrompt) },
          consentConfirmed: true,
        },
      });
      const swap = crypto.getRandomValues(new Uint8Array(1))[0] < 128;
      const paths = [data.left, data.right].map((side,i) =>
        [side.provider, side.model, (i ? rightPrompt : leftPrompt) || 'افتراضي'].join(' / '));
      setReview({a: paths[Number(swap)], b: paths[Number(!swap)],
        changed:[data.left, data.right].some(side => reviewChangedClaims(selectedExemplar.material, extractReadableText(side.result)))});
      setSwapped(swap);
      setBlind(true);
      setComparison(data);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'تعذّر تنفيذ مقارنة النموذجين.');
    } finally {
      setBusy(false);
    }
  };

  const totalFeedback = metrics ? metrics.totals.applied + metrics.totals.edited + metrics.totals.dismissed : 0;

  return (
    <div dir="rtl" className="grid gap-4">
      <section className={panel} aria-label="مؤشرات قبول مخرجات الذكاء الاصطناعي">
        <h3 className="font-bold text-slate-900">مؤشرات الأداء التحريري (إجمالية بدون نصوص)</h3>
        {!metrics || totalFeedback === 0 ? (
          <p className="mt-2 text-sm text-slate-600">لم تُسجّل تفاعلات تطبيق أو تجاهل كافية بعد لعرض المؤشرات.</p>
        ) : (
          <div className="mt-3 grid gap-3 sm:grid-cols-4">
            <div className="rounded-lg bg-slate-50 p-3 text-sm">
              <span className="block text-xs text-slate-500">نسبة القبول</span>
              <strong className="text-lg text-blue-700">{metrics.totals.acceptanceRate}%</strong>
            </div>
            <div className="rounded-lg bg-slate-50 p-3 text-sm">
              <span className="block text-xs text-slate-500">تطبيق مباشر</span>
              <strong className="text-lg text-emerald-700">{metrics.totals.applied}</strong>
            </div>
            <div className="rounded-lg bg-slate-50 p-3 text-sm">
              <span className="block text-xs text-slate-500">تطبيق مع تعديل</span>
              <strong className="text-lg text-amber-700">{metrics.totals.edited}</strong>
            </div>
            <div className="rounded-lg bg-slate-50 p-3 text-sm">
              <span className="block text-xs text-slate-500">تجاهل / رفض</span>
              <strong className="text-lg text-slate-700">{metrics.totals.dismissed}</strong>
            </div>
          </div>
        )}
        {metrics && metrics.byProvider.length > 0 && (
          <ul className="mt-3 grid gap-1 text-xs text-slate-700 sm:grid-cols-2">
            {metrics.byProvider.slice(0, 6).map(item => (
              <li key={item.key} className="flex items-center justify-between rounded border border-slate-100 px-2 py-1.5">
                <bdi>{item.key}</bdi>
                <span>قبول {item.acceptanceRate}% ({item.total})</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={panel} aria-label="مقارنة A/B بين نموذجين أو تعليمتين">
        <h3 className="font-bold text-slate-900">مقارنة مزدوجة (A/B) على مثال معتمد</h3>
        <p className="mt-1 text-sm text-slate-600">تعمل هذه المقارنة على الأمثلة المعتمدة فقط وتحتسب كل جهة ضمن الحصة والإنفاق المستقلين.</p>
        {!exemplars.length || !providers.length ? (
          <p className="mt-3 text-sm text-slate-600">
            {!exemplars.length ? 'اعتمد مثالًا تحريريًا واحدًا على الأقل لتشغيل المقارنة.' : 'لا يتوفر مزوّد ذكاء اصطناعي مفعّل حاليًا.'}
          </p>
        ) : (
          <div className="mt-3 grid gap-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm font-semibold">المثال المعتمد
                <select className={`${input} mt-1`} value={exemplarId} onChange={e => setExemplarId(e.target.value)}>
                  {exemplars.map(item => <option key={item.id} value={item.id}>{item.title} · {item.domain === 'news' ? 'الأخبار' : 'البرامج'}</option>)}
                </select>
              </label>
              <label className="text-sm font-semibold">نوع المهمة
                <select className={`${input} mt-1`} value={mode} onChange={e => setMode(e.target.value as typeof mode)}>
                  <option value="PROOFREAD">تدقيق لغوي</option>
                  <option value="PROMPTER_POLISH">تهيئة للقراءة (تلقين)</option>
                  <option value="TV_REWRITE">صياغة تلفزيونية</option>
                  <option value="IDEAS">زوايا وتناول</option>
                </select>
              </label>
            </div>

            <div className="grid gap-3 lg:grid-cols-2">
              <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                <h4 className="text-sm font-bold">المسار (أ)</h4>
                <label className="block text-xs font-semibold">المزوّد
                  <select className={`${input} mt-1`} value={leftProvider} onChange={e => {
                    const next = e.target.value;
                    setLeftProvider(next);
                    const found = providers.find(item => item.id === next);
                    if (found) setLeftModel(found.model);
                  }}>
                    {providers.map(item => <option key={item.id} value={item.id}>{item.id}</option>)}
                  </select>
                </label>
                <label className="block text-xs font-semibold">النموذج
                  <input className={`${input} mt-1`} dir="ltr" value={leftModel} onChange={e => setLeftModel(e.target.value)} maxLength={120} />
                </label>
                <label className="block text-xs font-semibold">التعليمة المنشورة (اختياري)
                  <select className={`${input} mt-1`} value={leftPrompt} onChange={e => setLeftPrompt(e.target.value)}>
                    <option value="">تعليمات النطاق الافتراضية</option>
                    {domainPrompts.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                  </select>
                </label>
              </div>

              <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                <h4 className="text-sm font-bold">المسار (ب)</h4>
                <label className="block text-xs font-semibold">المزوّد
                  <select className={`${input} mt-1`} value={rightProvider} onChange={e => {
                    const next = e.target.value;
                    setRightProvider(next);
                    const found = providers.find(item => item.id === next);
                    if (found) setRightModel(found.model);
                  }}>
                    {providers.map(item => <option key={item.id} value={item.id}>{item.id}</option>)}
                  </select>
                </label>
                <label className="block text-xs font-semibold">النموذج
                  <input className={`${input} mt-1`} dir="ltr" value={rightModel} onChange={e => setRightModel(e.target.value)} maxLength={120} />
                </label>
                <label className="block text-xs font-semibold">التعليمة المنشورة (اختياري)
                  <select className={`${input} mt-1`} value={rightPrompt} onChange={e => setRightPrompt(e.target.value)}>
                    <option value="">تعليمات النطاق الافتراضية</option>
                    {domainPrompts.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                  </select>
                </label>
              </div>
            </div>

            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
              أوافق على إرسال المثال التحريري المعتمد إلى المسارين للمقارنة والاحتساب ضمن الحصة.
            </label>
            {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
            <div>
              <button type="button" className={primary} disabled={busy || !consent || !leftModel.trim() || !rightModel.trim()} onClick={() => void runComparison()}>
                {busy ? 'جارٍ تشغيل المقارنة…' : 'تشغيل المقارنة بين النموذجين'}
              </button>
            </div>
          </div>
        )}

        {comparison && (
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            {([['المسار (أ)', swapped ? comparison.right : comparison.left], ['المسار (ب)', swapped ? comparison.left : comparison.right]] as const).map(([label, side]) => {
              const text = extractReadableText(side.result);
              const report = stylebook ? checkEditorialStyleCompliance(text, stylebook) : null;
              return (
                <article key={label} className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong>{label} {!blind && <bdi>{side.provider}/{side.model} · {side.latencyMs} مللي ثانية</bdi>}</strong>
                  </div>
                  <p className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-white p-3 text-sm leading-6 text-slate-900" dir="auto">{text}</p>
                  {report && (
                    <p className="text-xs text-slate-600">
                      فحص الأسلوب: {report.compliant ? 'متوافق مع دليل الأسلوب' : `${report.count} ملاحظات أسلوبية`}
                    </p>
                  )}
                </article>
              );
            })}
            {blind && <div className="flex flex-wrap gap-2 lg:col-span-2">
              {review.changed && <p className="w-full" role="status">تغيّرت أرقام أو سياقاتها. يلزم تدقيق بشري قبل استخدام النص.</p>}
              <select aria-label="تقييم المقارنة العمياء" className={input} value={verdict} onChange={e => setVerdict(e.target.value)}>
                <option value="">اختر النتيجة قبل كشف النموذجين</option>
                {['أ', 'ب', 'تعادل', 'رفض الاثنين'].map(v => <option key={v}>{v}</option>)}
              </select>
              <select aria-label="نوع ملاحظة الجودة" className={input} value={issue} onChange={e => setIssue(e.target.value)}>
                <option value="">صنّف الملاحظة</option>
                {['سليم', 'الأسلوب', 'الأرقام', 'المصدر', 'تغيير المعنى'].map(v => <option key={v}>{v}</option>)}
              </select>
              <button type="button" className={primary} disabled={!issue || !verdict} onClick={() => {
                const line = [new Date().toISOString(), comparison.exemplarId, comparison.mode, 'أ ' + review.a, 'ب ' + review.b,
                  'الاختيار ' + verdict, issue, issue !== 'سليم' || review.changed || verdict === 'رفض الاثنين' ? 'يلزم تدقيق بشري' : 'تقييم فقط'].join(' · ');
                setLog(old => [line, ...old]);
                setBlind(false);
              }}>تسجيل التقييم وكشف النموذجين</button>
            </div>}
          </div>
        )}
        {log.length > 0 && <details><summary>تقييمات هذه الجلسة فقط ({log.length})</summary>
          <a download="madar-quality.txt" className="underline" href={'data:text/plain;charset=utf-8,' + encodeURIComponent(log.join('\n'))}>تنزيل التقييمات دون نصوص المواد</a>
          <ol>{log.map((line, i) => <li key={i}>{line}</li>)}</ol></details>}
      </section>
    </div>
  );
}

export default AiQualityComparisonPanel;
