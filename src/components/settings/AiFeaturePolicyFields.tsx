import { aiServiceFeatureModes, aiServiceProviders, type AiServiceFeatureStatus,
  type AiServicePreferences, type AiServiceTextRoute } from '../../shared/aiServicePreferences';

type Workspace = keyof typeof aiServiceFeatureModes;
type Mode = (typeof aiServiceFeatureModes.newsroom)[number];
type Routes = AiServicePreferences['featureRoutes'];
type Provider = (typeof aiServiceProviders)[number];
const workspaces = { newsroom: 'الأخبار', programmes: 'البرامج' } as const;
const providerNames: Record<Provider, string> = { openai: 'OpenAI', gemini: 'Gemini', openrouter: 'OpenRouter', anthropic: 'Anthropic', deepseek: 'DeepSeek', ollama: 'Ollama', custom: 'مزوّد مخصّص' };
const workModes: Record<Mode, string> = {
  TV_REWRITE: 'إعادة الصياغة للبث', HEADLINES: 'العناوين', ANCHOR_LEAD: 'مقدمة المذيع',
  PROOFREAD: 'التدقيق', BRIEF: 'الموجز التحريري', IDEAS: 'الأفكار', QUESTIONS: 'الأسئلة', GUESTS: 'اقتراح الضيوف',
  BROADCAST_FORMAT: 'قالب البث المضبوط بالزمن', PROMPTER_POLISH: 'تجهيز النص للتلقين',
  LOWER_THIRDS: 'حزمة شارات الغرافيك', CLAIM_DIFF: 'مقارنة الادعاءات بالمصادر', HANDOVER_BRIEF: 'موجز تسليم الوردية',
};
const field = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600';

export function routeExplanation(settings: AiServicePreferences, route: AiServiceTextRoute | null | undefined, now: number) {
  if (!settings.generationEnabled) return 'التوليد متوقف للمؤسسة';
  if (route === null) return 'الوظيفة متوقفة';
  const provider = route?.provider ?? settings.defaultProvider;
  if (!provider) return 'لم يُحدّد مزوّد افتراضي';
  const model = route?.model ?? settings.models[provider];
  const label = providerNames[provider] + ' / ' + model + ' · ';
  if (!settings.providerEnabled[provider]) return label + 'المزوّد متوقف';
  if (!model.trim()) return label + 'اختر نموذجًا';
  const tariff = settings.textTariffs?.find(t => t.provider === provider && t.modelId === model &&
    Date.parse(t.pricedAt) <= now && now < Date.parse(t.validUntil));
  if (settings.requireKnownAttemptCost || settings.monetaryBudgets.USD?.daily || settings.monetaryBudgets.USD?.monthly) {
    if (!tariff?.maxChargePerAttempt) return label + 'يلزم التحقق من التعرفة وسقف المحاولة';
  }
  return label + (tariff ? 'تعرفة سارية' : 'بلا تعرفة نصية سارية');
}

export function AiFeaturePolicyFields({ routes, models, enabledProviders, onChange, preview }: {
  preview?: AiServicePreferences;
  routes: Routes; models: AiServicePreferences['models']; enabledProviders: AiServicePreferences['providerEnabled'];
  onChange: (routes: Routes) => void;
}) {
  const update = (workspace: Workspace, mode: Mode, route: AiServiceTextRoute | null | undefined) => {
    const next: AiServiceFeatureStatus = { ...routes[workspace] };
    if (route === undefined) delete next[mode]; else next[mode] = route;
    const all = { ...routes };
    if (Object.keys(next).length) all[workspace] = next; else delete all[workspace];
    onChange(all);
  };

  return <section className="space-y-2 border-t border-slate-200 pt-4" aria-label="المزوّد والنموذج لكل ميزة">
    <h3 className="text-sm font-bold text-slate-900">المزوّد والنموذج لكل ميزة</h3>
    {preview && <details className="rounded-lg border p-3 text-sm">
      <summary className="cursor-pointer font-bold">معاينة المسارات والحصص قبل الحفظ</summary>
      <p>تقدير من الإعدادات الحالية دون إرسال طلب. يتحقق الخادم من صلاحية الموظف والاتصال والرصيد عند الاستخدام.</p>
      <p>الحصة اليومية العامة · {preview.dailyRequests}</p>
      {Object.entries(preview.roleLimits).map(([role, limit]) => <p key={role}><bdi>{role}</bdi> · {limit} طلب يوميًا</p>)}
      {(Object.keys(workspaces) as Workspace[]).map(workspace => <div key={workspace} className="mt-2">
        <strong>معاينة مسارات {workspaces[workspace]}</strong>
        {aiServiceFeatureModes[workspace].map(mode => <p className="break-words border-t py-1" key={mode}>
          {workModes[mode]} · <bdi>{routeExplanation(preview, (routes[workspace] as AiServiceFeatureStatus | undefined)?.[mode], Date.now())}</bdi>
        </p>)}
      </div>)}
    </details>}
    <p className="text-xs leading-relaxed text-slate-700">يمكن استخدام الإعداد العام، تثبيت مزوّد ونموذج محددين، أو إيقاف الميزة.</p>
    {(Object.keys(workspaces) as Workspace[]).map(workspace => (
      <details key={workspace} className="border-b border-slate-200">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-2 text-sm font-semibold text-slate-900 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 [&::-webkit-details-marker]:hidden">
          {workspaces[workspace]}
        </summary>
        <div className="divide-y divide-slate-200 px-2 pb-2">
          {aiServiceFeatureModes[workspace].map(mode => {
            const route = (routes[workspace] as AiServiceFeatureStatus | undefined)?.[mode];
            const label = workspaces[workspace] + ' · ' + workModes[mode];
            return <div key={mode} className="grid gap-2 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:items-end">
              <label className="grid min-w-0 gap-1 text-xs font-semibold">
                {workModes[mode]}
                <select className={field} aria-label={'مزوّد ' + label}
                  value={route === null ? 'disabled' : route?.provider || 'inherit'} onChange={event => {
                    const value = event.target.value;
                    if (value === 'inherit') update(workspace, mode, undefined);
                    else if (value === 'disabled') update(workspace, mode, null);
                    else {
                      const provider = value as Provider;
                      update(workspace, mode, { provider, model: models[provider] });
                    }
                  }}>
                  <option value="inherit">الإعداد العام</option>
                  <option value="disabled">إيقاف الميزة</option>
                  {aiServiceProviders.map(provider => <option key={provider} value={provider} disabled={!enabledProviders[provider]}>
                    {providerNames[provider]}{enabledProviders[provider] ? '' : ' · التوليد معطّل'}
                  </option>)}
                </select>
              </label>
              {route && <label className="grid min-w-0 gap-1 text-xs font-semibold">معرّف النموذج
                <input className={field} dir="ltr" aria-label={'نموذج ' + label} maxLength={120} value={route.model}
                  onChange={event => update(workspace, mode, { ...route, model: event.target.value })} />
              </label>}
            </div>;
          })}
        </div>
      </details>
    ))}
  </section>;
}
