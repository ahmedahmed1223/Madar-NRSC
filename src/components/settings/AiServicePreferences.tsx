import { useEffect, useId, useState } from 'react';
import { aiHostedServiceProviders, aiServicePreferencesSchema, aiServiceProviders, aiServiceQuotaScopes, type AiServicePreferences as Preferences } from '../../shared/aiServicePreferences';
import { ApiError, apiFetch } from '../../services/http';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { FormSaveBar } from '../common/FormSaveBar';
import { AiFeaturePolicyFields } from './AiFeaturePolicyFields';
import { AiProviderModelDirectory } from './AiProviderModelDirectory';
import { AiMonetaryBudgetFields, AiTextTariffFields, type AiSpendSnapshot } from './AiSpendPolicyFields';
import { AiEstimateFields, AiFinOpsFields, estimateError, webSearchNotice } from './AiFinOpsFields';
import type { AiFinOpsDashboard } from '../../shared/aiFinOps';

type QualitySummary = { totals: { applied: number; edited: number; dismissed: number; acceptanceRate: number } };

type Snapshot = {
  canSetConversationDays?: boolean;
  version: string; values: Preferences; saved: boolean; encryptionConfigured: boolean;
  spend?: AiSpendSnapshot; inheritedTextTariffs?: NonNullable<Preferences['textTariffs']>; finOps?: AiFinOpsDashboard;
};
const url = '/api/v1/admin/ai/service-settings';
const providers = { openai: 'OpenAI', gemini: 'Gemini', openrouter: 'OpenRouter', anthropic: 'Anthropic', deepseek: 'DeepSeek', ollama: 'Ollama', custom: 'مزوّد مخصّص' };
function isHostedProvider(id: keyof typeof providers): id is (typeof aiHostedServiceProviders)[number] {
  return aiHostedServiceProviders.some(provider => provider === id);
}
const scopes = { organization: 'المؤسسة', station: 'كل محطة', department: 'كل قسم', user: 'كل موظف', role: 'كل دور', feature: 'كل ميزة' };
const field = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600';
const button = 'min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-bold focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';
const primary = 'min-h-11 rounded-lg bg-blue-700 px-4 text-sm font-bold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';
const toggles = [
  ['generationEnabled', 'السماح بطلبات التوليد'],
  ['catalogEnabled', 'إظهار إدارة المزوّدين ومراجع الاتصال'],
  ['meteringEnabled', 'تسجيل الاستهلاك وعرض الاستخدام الشخصي'],
  ['reportsEnabled', 'إتاحة تقارير الاستخدام الإدارية والتصدير'],
  ['requireKnownAttemptCost', 'رفض الطلب إذا تعذّر ضمان تكلفته قبل الإرسال'],
] as const;

export type AiServiceReadiness = {
  encrypted: boolean; generationEnabled: boolean; catalogEnabled: boolean;
};

export function AiServicePreferences({ onSaved, onReadiness }: {
  onSaved: () => void; onReadiness?: (value: AiServiceReadiness | undefined) => void;
}) {
  const heading = useId();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [draft, setDraft] = useState<Preferences>();
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const [role, setRole] = useState('');
  const [qualityMetrics, setQualityMetrics] = useState<QualitySummary | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setSnapshot(undefined); setDraft(undefined); setReview(false); setError('');
    void apiFetch<{ data: Snapshot }>(url, { signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) { setSnapshot(data); setDraft(data.values); }
    }).catch(() => { if (!controller.signal.aborted) setError('تعذّر تحميل إعدادات خدمة الذكاء الاصطناعي.'); });
    void apiFetch<{ success: boolean; data: QualitySummary }>('/api/v1/ai/quality-metrics', { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setQualityMetrics(data); })
      .catch(() => { /* Quality metrics summary stays optional. */ });
    return () => controller.abort();
  }, [reload]);
  useEffect(() => {
    onReadiness?.(snapshot && {
      encrypted: snapshot.encryptionConfigured,
      generationEnabled: snapshot.values.generationEnabled,
      catalogEnabled: snapshot.values.catalogEnabled,
    });
  }, [snapshot, onReadiness]);
  const change = (next: Preferences) => { setDraft(next); setReview(false); setNotice(''); setError(''); };
  const save = async () => {
    if (!snapshot || !draft || !review || busy) return;
    const result = aiServicePreferencesSchema.safeParse(draft);
    if (!result.success) { setError(estimateError(draft) || 'تحقق من معرّفات النماذج والحصص. يتطلب التقرير الإداري تسجيل الاستهلاك.'); setReview(false); return; }
    setBusy(true); setError('');
    try {
      const { data } = await apiFetch<{ data: Snapshot }>(url, {
        method: 'PUT', json: { expectedVersion: snapshot.version, values: result.data,
          ...(result.data.finOps.conversationDays && result.data.finOps.conversationDays !== snapshot.values.finOps.conversationDays &&
            { confirmConversationDays: result.data.finOps.conversationDays }) },
      });
      setSnapshot(data); setDraft(data.values); setReview(false); setNotice('حُفظت إعدادات الخدمة. تُطبّق على الطلبات الجديدة دون إعادة تشغيل.');
      onSaved();
    } catch (cause) {
      setReview(false);
      setError(cause instanceof ApiError ? cause.message : 'تعذّر تأكيد الحفظ. حدّث الإعدادات قبل إعادة المحاولة.');
    } finally { setBusy(false); }
  };
  const dirty = !!snapshot && !!draft && JSON.stringify(snapshot.values) !== JSON.stringify(draft);
  const canReview = !!snapshot && !!draft && (dirty || !snapshot.saved);
  const beginReview = () => {
    if (!draft) return;
    if (!aiServicePreferencesSchema.safeParse(draft).success) {
      setError(estimateError(draft) || 'تحقق من النماذج والحصص وإعدادات التقارير.');
      setReview(false);
    } else {
      setError('');
      setReview(true);
    }
  };
  const discard = () => {
    setDraft(snapshot?.values);
    setReview(false);
    setError('');
    setNotice('');
  };
  useSettingsFormGuard(dirty, busy, discard);
  const status = notice || (review ? 'راجع اختياراتك قبل الحفظ.' : dirty ? 'تغييرات غير محفوظة' : snapshot?.saved ? 'الإعدادات محفوظة' : 'القيم الحالية من الخادم');
  return <section aria-labelledby={heading} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 id={heading} className="min-w-0 text-base font-bold text-slate-900">إعدادات خدمة الذكاء الاصطناعي</h2>
      <button type="button" className={button} disabled={busy || dirty || review}
        onClick={() => { setNotice(''); setReload(n => n + 1); }}>تحديث الإعدادات</button>
    </div>
    <p className="text-sm text-slate-600">يحفظ مدار السياسة داخل المؤسسة. يبدأ فحص المزوّد أو تحميل نماذجه عند طلبك.</p>
    <nav aria-label="أقسام إعدادات خدمة الذكاء الاصطناعي" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {[
        ['ai-settings-providers', 'المزوّدون والنماذج'],
        ['ai-settings-features', 'توجيه الميزات'],
        ['ai-settings-spend', 'الإنفاق والتكاليف'],
        ['ai-settings-limits', 'حصص الطلبات'],
      ].map(([id, label]) => <a key={id} href={'#' + id}
        className="flex min-h-11 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-3 text-center text-sm font-semibold text-slate-800 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600">
        {label}
      </a>)}
    </nav>
    {!snapshot && error && <p role="alert" className="text-sm font-bold text-rose-700">{error}</p>}
    {!draft || !snapshot ? (!error && <p role="status">جارٍ تحميل إعدادات الخدمة…</p>) :
      <fieldset disabled={busy || review} className="space-y-5">
        <p className="text-sm text-slate-600">{snapshot.saved ? 'المصدر: إعدادات مدار المحفوظة' : 'المصدر: القيم الحالية على الخادم؛ احفظها لتصبح إعدادات مدار.'}</p>
        {!snapshot.encryptionConfigured && <p role="status" className="rounded-lg border border-amber-300 p-3 text-sm text-amber-800">خزنة المفاتيح تحتاج مفتاح التشفير الدائم على الخادم. لا تُحفظ مفاتيح API بدون تشفير.</p>}
        <div id="ai-settings-providers" className="scroll-mt-24 space-y-3">
          <h3 className="text-sm font-bold text-slate-900">المزوّدون والنماذج</h3>
          <div className="space-y-2 rounded-xl border border-blue-200 bg-blue-50/70 p-3">
            <p className="text-xs font-bold text-slate-900">أنماط التهيئة السريعة (تُطبّق على المسودة للمراجعة قبل الحفظ)</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={button + ' bg-white'} onClick={() => change({
                ...draft,
                generationEnabled: true,
                catalogEnabled: true,
                checks: { openai: true, gemini: true, openrouter: true, anthropic: true, deepseek: true },
                meteringEnabled: true,
                reportsEnabled: true,
                defaultProvider: draft.defaultProvider && draft.defaultProvider !== 'ollama' ? draft.defaultProvider : 'openai',
                fallbackProviders: ['gemini', 'openrouter'],
                providerEnabled: { openai: true, gemini: true, openrouter: true, anthropic: true, deepseek: true, ollama: false, custom: false },
              })}>الوضع السحابي الموصى به (حاليًا)</button>
              <button type="button" className={button + ' bg-white'} onClick={() => change({
                ...draft,
                generationEnabled: true,
                catalogEnabled: true,
                checks: { openai: true, gemini: true, openrouter: true, anthropic: true, deepseek: true },
                meteringEnabled: true,
                reportsEnabled: true,
                fallbackProviders: ['gemini', 'openrouter'],
                providerEnabled: { openai: true, gemini: true, openrouter: true, anthropic: true, deepseek: true, ollama: true, custom: true },
              })}>الوضع الهجين (سحابي + محلي)</button>
              <button type="button" className={button + ' bg-white'} onClick={() => change({
                ...draft,
                generationEnabled: true,
                meteringEnabled: true,
                reportsEnabled: true,
                defaultProvider: 'ollama',
                fallbackProviders: [],
                providerEnabled: { openai: false, gemini: false, openrouter: false, anthropic: false, deepseek: false, ollama: true, custom: true },
              })}>الوضع المحلي (للمستقبل عبر Ollama)</button>
            </div>
          </div>
          <div className="grid gap-2 md:grid-cols-2">
            {toggles.map(([key, label]) => <label key={key} className="flex min-h-11 items-center gap-2 text-sm font-semibold">
              <input type="checkbox" id={key === 'meteringEnabled' ? 'ai-settings-metering' : undefined}
                className="scroll-mt-24" checked={draft[key]} disabled={key === 'reportsEnabled' && !draft.meteringEnabled}
                onChange={event => change({ ...draft, [key]: event.target.checked, ...(key === 'meteringEnabled' && !event.target.checked ? { reportsEnabled: false } : {}) })} />
              {label}
            </label>)}
          </div>
          {!draft.meteringEnabled && <p className="text-sm text-amber-800">عند إيقاف التسجيل، لن تُسجل المحاولات الجديدة في تقرير الاستخدام. تظل حصص الطلبات قائمة.</p>}
          {draft.requireKnownAttemptCost && <p className="text-sm text-amber-800">يحتاج كل نموذج مستخدم إلى تعرفة سارية وسقف تكلفة للمحاولة حتى يسمح مدار بالتوليد.</p>}
          <div className="grid gap-3 md:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm font-bold">المزوّد الافتراضي
              <select className={field} value={draft.defaultProvider ?? ''} onChange={event => change({ ...draft, defaultProvider: event.target.value as Preferences['defaultProvider'] || null })}>
                <option value="">تلقائي حسب الاتصال المتاح</option>
                {aiServiceProviders.map(id => <option key={id} value={id}>{providers[id]}</option>)}
              </select>
            </label>
            <div className="flex flex-col gap-1 text-sm font-bold">
              <span>المزوّدون الاحتياطيون عند التعطّل (حتى 3)</span>
              <div className="flex flex-wrap gap-1.5">
                {draft.fallbackProviders.map((fb, idx) => (
                  <span key={fb} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-2.5 text-xs font-semibold">
                    {idx + 1}. {providers[fb]}
                    <button type="button" className="text-rose-700 hover:underline" aria-label={'إزالة ' + providers[fb]}
                      onClick={() => change({ ...draft, fallbackProviders: draft.fallbackProviders.filter(item => item !== fb) })}>×</button>
                  </span>
                ))}
                {draft.fallbackProviders.length < 3 && (
                  <select aria-label="إضافة مزوّد احتياطي" className={field + ' sm:w-48'} value="" onChange={event => {
                    const nextProvider = event.target.value as Preferences['fallbackProviders'][number];
                    if (nextProvider && !draft.fallbackProviders.includes(nextProvider)) {
                      change({ ...draft, fallbackProviders: [...draft.fallbackProviders, nextProvider] });
                    }
                  }}>
                    <option value="">+ إضافة مزوّد احتياطي</option>
                    {aiHostedServiceProviders.filter(id => !draft.fallbackProviders.includes(id) && draft.providerEnabled[id]).map(id => (
                      <option key={id} value={id}>{providers[id]}</option>
                    ))}
                  </select>
                )}
              </div>
              <span className="text-xs font-normal text-slate-600">يُستخدم تلقائيًا فقط إذا تعذّر الاتصال بالمزوّد الأساسي (429/5xx/انقطاع) قبل بدء الرد.</span>
            </div>
            {aiServiceProviders.map(id => <div key={id} className="min-w-0 space-y-1">
              <label className="flex min-h-11 items-center gap-2 text-sm font-semibold">
                <input type="checkbox" checked={draft.providerEnabled[id]}
                  onChange={event => change({ ...draft, providerEnabled: { ...draft.providerEnabled, [id]: event.target.checked } })} />
                إتاحة التوليد عبر {providers[id]}
              </label>
              <label className="flex flex-col gap-1 text-sm font-bold">نموذج {providers[id]}
                <input className={field} dir="ltr" value={draft.models[id]} maxLength={120}
                  onChange={event => change({ ...draft, models: { ...draft.models, [id]: event.target.value } })}/>
              </label>
              {isHostedProvider(id) && <>
                <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={draft.checks[id]}
                  onChange={event => change({ ...draft, checks: { ...draft.checks, [id]: event.target.checked } })}/> إتاحة فحص اتصال {providers[id]}</label>
                {snapshot.values.checks[id] && <AiProviderModelDirectory provider={id} label={providers[id]} selected={draft.models[id]}
                  onChoose={model => change({ ...draft, models: { ...draft.models, [id]: model } })} />}
              </>}
            </div>)}
          </div>
        </div>
        <div id="ai-settings-features" className="scroll-mt-24">
          <AiFeaturePolicyFields routes={draft.featureRoutes} models={draft.models} enabledProviders={draft.providerEnabled}
            preview={{ ...draft, textTariffs: draft.textTariffs ?? snapshot.inheritedTextTariffs ?? null }}
            onChange={featureRoutes => change({ ...draft, featureRoutes })} />
        </div>
        <div id="ai-settings-spend" className="scroll-mt-24 space-y-3">
          <h3 className="border-t border-slate-200 pt-4 text-sm font-bold text-slate-900">الإنفاق والتكاليف</h3>
          <AiEstimateFields preferences={draft} dashboard={snapshot.finOps} onChange={finOps => change({ ...draft, finOps })} />
          <AiMonetaryBudgetFields value={draft.monetaryBudgets} spend={snapshot.spend}
            onChange={monetaryBudgets => change({ ...draft, monetaryBudgets })} />
          <AiTextTariffFields value={draft.textTariffs} inherited={snapshot.inheritedTextTariffs}
            onChange={textTariffs => change({ ...draft, textTariffs })} />
          <AiFinOpsFields value={draft.finOps} dashboard={snapshot.finOps} onChange={finOps => change({ ...draft, finOps })} />
          {snapshot.canSetConversationDays && <div className="space-y-2 text-sm">
            <label className="grid gap-1 font-bold">مدة الاحتفاظ بالمحادثات في جميع المحطات بالأيام
              <input className={field} dir="ltr" type="number" min={0} max={3650} step={1} placeholder="0"
                value={draft.finOps.conversationDays ?? ''} onChange={event => change({ ...draft,
                  finOps: { ...draft.finOps, conversationDays: Number(event.target.value) } })} />
            </label>
            <p>الصفر يوقف الحذف. اختر من 30 إلى 3650 يومًا. يحذف الفحص اليومي المحادثات الخاملة ورسائلها نهائيًا من قاعدة العمل، بما فيها المؤرشفة ومحادثات المشاريع. يستثني المسودات غير الفارغة ولا يمسّ النسخ الاحتياطية.</p>
          </div>}
          {qualityMetrics && (qualityMetrics.totals.applied + qualityMetrics.totals.edited + qualityMetrics.totals.dismissed) > 0 && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700" aria-label="مؤشرات قبول مخرجات الذكاء الاصطناعي">
              <strong className="block text-slate-900 mb-1">مؤشرات قبول المقترحات التحريرية</strong>
              <div className="flex flex-wrap gap-3">
                <span>نسبة القبول: <b>{qualityMetrics.totals.acceptanceRate}%</b></span>
                <span>تطبيق مباشر: <b>{qualityMetrics.totals.applied}</b></span>
                <span>مع تعديل: <b>{qualityMetrics.totals.edited}</b></span>
                <span>مرفوض: <b>{qualityMetrics.totals.dismissed}</b></span>
              </div>
            </div>
          )}
        </div>
        <div id="ai-settings-limits" className="scroll-mt-24 space-y-2 border-t border-slate-200 pt-4">
          <h3 className="text-sm font-bold">حصص الطلبات</h3>
          <fieldset className="grid grid-cols-2 gap-2">
            <legend className="text-sm font-semibold">حدّ النقاط الموزونة لكل حساب</legend>
            {(['daily', 'monthly'] as const).map(period => <label key={period} className="min-w-0 text-xs">
              {period === 'daily' ? 'النقاط اليومية' : 'النقاط الشهرية'}
              <input className={field} type="number" min={0} max={1000000} step={1}
                placeholder="دون حدّ إضافي" value={draft.pointLimits?.[period] ?? ''}
                onChange={event => {
                  const limits = { ...draft.pointLimits };
                  if (event.target.value === '') delete limits[period]; else limits[period] = Number(event.target.value);
                  change({ ...draft, pointLimits: Object.keys(limits).length ? limits : undefined });
                }} />
            </label>)}
            <p className="col-span-2 text-xs leading-relaxed">تُحتسب المحاولة عند قبولها. رسالة أو أمر بنقطة، ومرفق بنقطتين، وصورة أو تفريغ صوتي بعشر نقاط. يتجدد الرصيد عند منتصف الليل بتوقيت UTC وأول الشهر. الصفر يمنع الطلبات.</p>
          </fieldset>
          <label className="block text-sm font-semibold">الحد اليومي لكل حساب<input className={field} type="number" min={0} max={1000000} step={1} value={draft.dailyRequests} onChange={event => change({ ...draft, dailyRequests: Number(event.target.value) })}/></label>
          <p className="text-xs text-slate-600">الصفر يمنع الطلبات، والحقل الفارغ في حصص النطاق يعني عدم ضبط حد إضافي. هذه حدود عدد الطلبات وليست سقوفًا نقدية.</p>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-2 items-center">
            <span className="text-xs font-bold">النطاق</span><span className="text-xs font-bold">يومي</span><span className="text-xs font-bold">شهري</span>
            {aiServiceQuotaScopes.map(scope => <div key={scope} className="contents">
              <span className="text-sm">{scopes[scope]}</span>
              {(['daily','monthly'] as const).map(period => <input key={period} aria-label={scopes[scope] + (period === 'daily' ? ' يومي' : ' شهري')} className={field} type="number" min={0} max={1000000} step={1} value={draft.scopedRequestLimits[scope]?.[period] ?? ''}
                onChange={event => {
                  const next = { ...draft.scopedRequestLimits };
                  const limit = { ...next[scope] };
                  if (event.target.value === '') delete limit[period]; else limit[period] = Number(event.target.value);
                  if (!Object.keys(limit).length) delete next[scope]; else next[scope] = limit;
                  change({ ...draft, scopedRequestLimits: next });
                }}/>)}
            </div>)}
          </div>
          <h4 className="text-sm font-bold">حد يومي خاص برمز الدور</h4>
          {Object.entries(draft.roleLimits).map(([code, limit]) => <div key={code} className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-mono">{code}</span><input aria-label={'حد ' + code} type="number" min={0} max={1000000} step={1} className={field + ' sm:w-32'} value={limit}
              onChange={event => change({ ...draft, roleLimits: { ...draft.roleLimits, [code]: Number(event.target.value) } })}/>
            <button type="button" className={button} onClick={() => { const next = { ...draft.roleLimits }; delete next[code]; change({ ...draft, roleLimits: next }); }}>إزالة</button>
          </div>)}
          <div className="flex flex-wrap gap-2"><input aria-label="رمز الدور" className={field + ' sm:w-52'} dir="ltr" value={role} maxLength={40} onChange={event => setRole(event.target.value.toUpperCase())}/>
            <button type="button" className={button} disabled={!/^[A-Z][A-Z0-9_]{0,39}$/.test(role) || Object.hasOwn(draft.roleLimits, role)}
              onClick={() => { change({ ...draft, roleLimits: { ...draft.roleLimits, [role]: draft.dailyRequests } }); setRole(''); }}>إضافة حد للدور</button>
          </div>
        </div>
      </fieldset>}
    {snapshot && draft && <FormSaveBar className="px-7 md:px-0" saving={busy} error={error} status={status}>
      {review ? <div role="group" aria-label="تأكيد إعدادات الخدمة" className="flex flex-wrap items-center gap-2">
        {!!draft.finOps.conversationDays && draft.finOps.conversationDays !== snapshot.values.finOps.conversationDays &&
          <p role="alert" className="w-full text-sm font-bold text-rose-800">تأكيد الحفظ يُفعّل الحذف النهائي للمحادثات الخاملة منذ {draft.finOps.conversationDays} يومًا في كل المحطات.</p>}
        <p className="w-full text-xs text-slate-700">تُطبّق السياسة بعد الحفظ على الطلبات الجديدة للمستخدمين المخوّلين. يبدأ فحص الاتصال أو التوليد عند طلبه.</p>
        {draft.finOps.monthlyEstimateUsd && <p className="w-full text-xs text-slate-700">التقدير الشهري للتنبيه فقط <bdi>{draft.finOps.monthlyEstimateUsd} USD</bdi>.</p>}
        {draft.finOps.providerManagedWebSearch && <p className="w-full text-xs font-semibold text-amber-900">{webSearchNotice(draft)}</p>}
        <button type="button" className={button} disabled={busy} onClick={() => setReview(false)}>إلغاء المراجعة</button>
        <button type="button" className={primary} disabled={busy} onClick={() => void save()}>تأكيد حفظ إعدادات الخدمة</button>
      </div> : <>
        {dirty && <button type="button" className={button} disabled={busy} onClick={discard}>إلغاء التعديلات</button>}
        {canReview && <button type="button" className={primary} disabled={busy} onClick={beginReview}>مراجعة إعدادات الخدمة</button>}
      </>}
    </FormSaveBar>}
  </section>;
}
