import { useId } from 'react';
import { aiImageModels } from '../../shared/aiImageModels';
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
  const routerModels = useId();
  const { assistant, transcription, speech } = routes;
  const images = routes.images ?? [];
  const update = (workspace: Workspace, mode: Mode, route: AiServiceTextRoute | null | undefined) => {
    const next: AiServiceFeatureStatus = { ...routes[workspace] };
    if (route === undefined) delete next[mode]; else next[mode] = route;
    const all = { ...routes };
    if (Object.keys(next).length) all[workspace] = next; else delete all[workspace];
    onChange(all);
  };

  return <section className="space-y-2 border-t border-slate-200 pt-4" aria-label="المزوّد والنموذج لكل ميزة">
    <h3 className="text-sm font-bold text-slate-900">المزوّد والنموذج لكل ميزة</h3>
    <datalist id={routerModels}>
      <option value="openrouter/auto">Auto Router</option>
      <option value="openrouter/free">Free Router</option>
    </datalist>
    <div className="grid min-w-0 gap-2 text-xs font-semibold sm:grid-cols-2">
      <label className="grid min-w-0 gap-1">المساعد التشغيلي
        <select className={field} value={assistant === null ? 'disabled' : assistant?.provider ?? 'inherit'}
          onChange={event => {
            const value = event.target.value;
            const provider = value as Provider;
            onChange({ ...routes, assistant: value === 'disabled' ? null : value === 'inherit' ? undefined
              : { provider, model: models[provider] } });
          }}>
          <option value="inherit">النماذج المسموحة للمحادثة</option>
          <option value="disabled">إيقاف المساعد</option>
          {aiServiceProviders.map(id => <option key={id} value={id} disabled={!enabledProviders[id]}>{providerNames[id]}</option>)}
        </select>
      </label>
      {assistant && <label className="grid min-w-0 gap-1">نموذج المساعد
        <input className={field} dir="ltr" maxLength={120} value={assistant.model}
          list={assistant.provider === 'openrouter' ? routerModels : undefined}
          onChange={event => onChange({ ...routes, assistant: { ...assistant, model: event.target.value } })} />
      </label>}
      <p className="font-normal leading-relaxed sm:col-span-2">يجب أن يكون النموذج ضمن قائمة المحادثة المسموحة. يتوقف الإرسال إذا لم يكن المسار المحدد متاحًا لحساب المستخدم.</p>
      <label className="grid min-w-0 gap-1">تفريغ الصوت على الخادم
        <select className={field} value={transcription === null ? 'disabled' : transcription?.provider ?? 'inherit'}
          onChange={event => {
            const value = event.target.value;
            onChange({ ...routes, transcription: value === 'disabled' ? null
              : value === 'openai' ? { provider: 'openai', model: 'whisper-1' }
              : value === 'gemini' ? { provider: 'gemini', model: models.gemini }
              : value === 'local-whisper' ? { provider: 'local-whisper', model: 'whisper-local' } : undefined });
          }}>
          <option value="inherit">اختيار تلقائي</option>
          <option value="disabled">إيقاف التفريغ على الخادم</option>
          <option value="local-whisper">Whisper محلي</option>
          <option value="openai" disabled={!enabledProviders.openai}>OpenAI · whisper-1</option>
          <option value="gemini" disabled={!enabledProviders.gemini}>Gemini</option>
        </select>
      </label>
      {transcription?.provider === 'gemini' && <label className="grid min-w-0 gap-1">نموذج التفريغ
        <input className={field} dir="ltr" maxLength={120} value={transcription.model}
          onChange={event => onChange({ ...routes, transcription: { provider: 'gemini', model: event.target.value } })} />
      </label>}
      <details className="space-y-2 sm:col-span-2">
        <summary className="cursor-pointer">صور الجرافيك الآلي · {images.length ? images[0].model : 'تصميم محلي فقط'}</summary>
        <p className="font-normal">اختر نماذج الصور المسموحة. يلزم تفعيل القياس واتصال المزوّد في الخزنة والسماح به في المحادثة. تتطلب مشاركة الصورة إذن إرسال السياق.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {aiImageModels.map(({provider,model,label}) => {
            const selected = images.some(item => item.provider === provider && item.model === model);
            return <label key={provider+model} className="flex items-center gap-2">
              <input type="checkbox" checked={selected} disabled={!enabledProviders[provider] && !selected}
                onChange={() => onChange({...routes, images: selected ?
                  images.filter(item => item.provider !== provider || item.model !== model) : [...images,{provider,model}]})}/>
              <bdi>{label}</bdi>
            </label>;
          })}
        </div>
        {images.length > 0 && <label className="grid gap-1">نموذج الصور الافتراضي
          <select className={field} value="0" onChange={event => {
            const ordered = images.slice();
            ordered.unshift(...ordered.splice(Number(event.target.value),1));
            onChange({...routes,images:ordered});
          }}>{images.map((item,i) => <option key={item.provider+item.model} value={i}>{item.provider} · {item.model}</option>)}</select>
        </label>}
      </details>
      <label className="grid min-w-0 gap-1">قراءة ردود المساعد
        <select className={field} value={speech === null ? 'disabled' : speech ?? 'browser'}
          onChange={event => onChange({ ...routes, speech: event.target.value === 'disabled' ? null :
            event.target.value === 'gpt-4o-mini-tts' ? 'gpt-4o-mini-tts' : 'browser' })}>
          <option value="browser">صوت المتصفح المحلي المجاني</option>
          <option value="gpt-4o-mini-tts" disabled={!enabledProviders.openai}>OpenAI · gpt-4o-mini-tts</option>
          <option value="disabled">إيقاف القراءة</option>
        </select>
      </label>
      {speech === 'gpt-4o-mini-tts' && <p className="self-end text-xs leading-relaxed text-slate-700">
        يتطلب ربط OpenAI من الخزنة للأخبار وإتاحة سياق المحادثات أو سجلها، وميزانية بالدولار وتعرفة سارية بسقف لكل طلب. يراجع المستخدم نص الرد ويوافق قبل كل إرسال.
      </p>}
    </div>
    {preview && <details className="rounded-lg border p-3 text-sm">
      <summary className="cursor-pointer font-bold">معاينة المسارات والحصص قبل الحفظ</summary>
      <p>تقدير من الإعدادات الحالية دون إرسال طلب. يتحقق الخادم من صلاحية الموظف والاتصال والرصيد عند الاستخدام.</p>
      <p>الحصة اليومية العامة · {preview.dailyRequests}</p>
      <p>النقاط اليومية · {preview.pointLimits?.daily ?? 'دون حدّ إضافي'} · الشهرية · {preview.pointLimits?.monthly ?? 'دون حدّ إضافي'}</p>
      <p>المساعد التشغيلي · <bdi>{assistant === undefined ? 'النماذج المسموحة للمحادثة' : routeExplanation(preview, assistant, Date.now())}</bdi></p>
      <p>تفريغ الصوت · <bdi>{transcription === null ? 'متوقف' : transcription ? transcription.provider + ' / ' + transcription.model : 'اختيار تلقائي'}</bdi></p>
      <p>قراءة الردود · {speech === null ? 'متوقفة' : speech === 'gpt-4o-mini-tts' ? 'OpenAI · gpt-4o-mini-tts' : 'صوت المتصفح المحلي'}</p>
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
                  list={route.provider === 'openrouter' ? routerModels : undefined}
                  onChange={event => update(workspace, mode, { ...route, model: event.target.value })} />
              </label>}
            </div>;
          })}
        </div>
      </details>
    ))}
  </section>;
}
