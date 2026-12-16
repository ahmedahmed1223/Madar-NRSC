import { useCallback, useEffect, useState } from 'react';
import { apiService } from '../../services/api';
import { stationsOf } from '../../shared/stations';
import type { AiWorkspaceGenerationAvailability } from '../../shared/aiWorkspaceGeneration';
import { z } from 'zod';
import { aiServiceProviders, textRoute, type AiServicePreferences, type AiServiceTextRoute } from '../../shared/aiServicePreferences';
import { providerName, routeKey } from '../aiWorkspace/WorkspaceDisclosure';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { ApiError, apiFetch } from '../../services/http';
import {
  defaultWorkspaceCapabilities, localWorkspaceModelAlias, localWorkspacePolicySchema,
  type LocalWorkspacePolicyValues, type WorkspaceGenerationCapabilities,
} from '../../shared/aiWorkspaceLocalSettings';

const endpoint = '/api/v1/admin/ai/workspace-local-settings';
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const snapshotSchema = z.object({
  version: digest,
  policy: z.object({ revision: z.uuid().nullable(), ...localWorkspacePolicySchema.shape }),
  saved: z.boolean(),
  serviceCloudDisabled: z.boolean(),
});
type Snapshot = z.infer<typeof snapshotSchema>;
type Draft = { capabilities: WorkspaceGenerationCapabilities; remote?: LocalWorkspacePolicyValues['remote']; enabled: boolean; modelsText: string; defaultModel: string };
const checkResultSchema = z.strictObject({ model: z.string(), status: z.literal('available'), checkedAt: z.iso.datetime() });
type CheckResult = z.infer<typeof checkResultSchema>;
const field = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const button = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60';
const initialDraft = (): Draft => ({ capabilities: defaultWorkspaceCapabilities, enabled: false, modelsText: '', defaultModel: '' });
const makeDraft = (policy: LocalWorkspacePolicyValues): Draft => ({
  capabilities: policy.capabilities ?? defaultWorkspaceCapabilities,
  remote: policy.remote, enabled: policy.enabled, modelsText: policy.allowedModels.join('\n'), defaultModel: policy.defaultModel ?? '',
});
const modelsFrom = (draft: Draft) => draft.modelsText.split(/\r?\n/).map(model => model.trim()).filter(Boolean);

// Only offer configured editorial connections. Personal accounts and unsupported
// aliases must not become organisation-wide chat routes.
function editorialChoices(status: { providers: { id: string; model: string }[]; defaultProvider?: string | null }) {
  return status.providers.flatMap(({ id, model }) => {
    const result = textRoute.safeParse({ provider: id, model });
    if (!result.success || (id === 'ollama' && !localWorkspaceModelAlias.safeParse(model).success)) return [];
    return [result.data];
  }).sort((a, b) => Number(b.provider === status.defaultProvider) - Number(a.provider === status.defaultProvider));
}

const capabilityLabels: Record<keyof WorkspaceGenerationCapabilities, string> = {
  history: 'سجل المحادثة',
  personalMemory: 'الذاكرة الشخصية',
  sharedMemory: 'ذاكرة العمل المشتركة',
  projectMemory: 'ذاكرة المشروع والبرنامج',
  evidence: 'المصادر والأدلة',
  agents: 'الوكلاء المتخصصون',
  editorialInstructions: 'تعليمات التحرير والمشروع ودليل الأسلوب',
  temporaryChat: 'المحادثة المؤقتة',
  regeneration: 'إعادة توليد الرد',
  branching: 'التفرّع لتعديل الرسالة',
  formattedAnswers: 'تنسيق الردود',
};
const capabilityKeys = Object.keys(capabilityLabels) as (keyof WorkspaceGenerationCapabilities)[];
const contextGroups = [
  { title: 'السياق والتحرير', keys: ['history', 'editorialInstructions', 'evidence', 'agents'] },
  { title: 'الذاكرة', keys: ['personalMemory', 'sharedMemory', 'projectMemory'] },
] as const;
const chatFeatures = [
  ['temporaryChat', 'السماح بمحادثة لا تُضاف إلى السجل. إيقافها ينهي الجلسات المؤقتة عند تحديث السياسة.'],
  ['regeneration', 'طلب رد جديد بالنموذج المختار مع احتساب استهلاك المحاولة.'],
  ['branching', 'بدء مسار مستقل من رسالة سابقة دون المساس بالأصل.'],
  ['formattedAnswers', 'عرض العناوين والقوائم في الردود مع الاحتفاظ بالنص الأصلي.'],
] as const;
type CapabilityProps = {
  values: WorkspaceGenerationCapabilities; disabled: boolean; onChange: (values: WorkspaceGenerationCapabilities) => void;
};

function ChatFeatures({ values, disabled, onChange }: CapabilityProps) {
  return <fieldset disabled={disabled} className="space-y-2 border-b border-slate-200 pb-4">
    <legend className="text-sm font-bold">المحادثة والعرض</legend>
    <div className="grid gap-x-5 gap-y-2 sm:grid-cols-2">
      {chatFeatures.map(([key, hint]) => <label key={key} className="flex min-h-11 items-start gap-2 text-sm">
        <input className="mt-1" type="checkbox" aria-label={capabilityLabels[key]} checked={values[key] !== false}
          onChange={event => onChange({ ...values, [key]: event.target.checked })} />
        <span><strong className="block">{capabilityLabels[key]}</strong>
          <span className="text-xs leading-5 text-slate-600">{hint}</span></span>
      </label>)}
    </div>
  </fieldset>;
}

export function AiWorkspaceCapabilities({ values, disabled, onChange }: CapabilityProps) {
  return <fieldset disabled={disabled} className="space-y-2 border-b border-slate-200 pb-4">
    <legend className="text-sm font-bold">قدرات النماذج المحلية والخارجية</legend>
    <p className="text-sm leading-6 text-slate-700">حدّد ما يمكن للنموذج استخدامه ضمن صلاحيات الموظف. اختر بين موافقة واحدة للجلسة أو مراجعة الموظف لكل إرسال خارجي.</p>
    <div className="grid gap-x-4 sm:grid-cols-2">
      {contextGroups.map(group => <div key={group.title}>
      <strong className="text-xs text-slate-600">{group.title}</strong>
      {group.keys.map(key => <label key={key} className="flex min-h-11 items-center gap-2 text-sm font-semibold text-slate-900">
        <input type="checkbox" checked={values[key]} onChange={event => onChange({ ...values, [key]: event.target.checked })} />
        {capabilityLabels[key]}
      </label>)}
      </div>)}
    </div>
    <p className="text-xs leading-5 text-slate-600">إيقاف السجل يمنع إرفاق الرسائل السابقة، وتبقى المحادثات المحفوظة متاحة للقراءة.</p>
  </fieldset>;
}

export function AiWorkspaceLocalSettings({ onSaved }: { onSaved?: () => void }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [draft, setDraft] = useState<Draft>(initialDraft);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const [checkModel, setCheckModel] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');
  const [checkResult, setCheckResult] = useState<CheckResult | null>(null);
  const [editorialModels, setEditorialModels] = useState<AiServiceTextRoute[]>();
  const [selectedEditorial, setSelectedEditorial] = useState('');
  const [chatAvailable, setChatAvailable] = useState<boolean>();
  const [searchIssues, setSearchIssues] = useState<string[]>([]);

  const refresh = useCallback(async () => {
    setError(''); setNotice('');
    try {
      const response = await apiFetch<{ data: unknown }>(endpoint);
      const parsed = snapshotSchema.parse(response?.data);
      setSnapshot(parsed); setDraft(makeDraft(parsed.policy)); setReview(false);
      setCheckModel(parsed.policy.defaultModel ?? parsed.policy.allowedModels[0] ?? '');
      setCheckError(''); setCheckResult(null);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'تعذّرت قراءة إعداد التوليد المحلي.');
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh, reload]);
  const hasSavedModel = !!snapshot && (!!snapshot.policy.remote?.routes.length ||
    (snapshot.serviceCloudDisabled && snapshot.policy.enabled && snapshot.policy.allowedModels.length > 0));
  useEffect(() => {
    if (!snapshot) return;
    const controller = new AbortController();
    const { signal } = controller;
    setEditorialModels(undefined);
    setChatAvailable(undefined);
    setSearchIssues([]);
    void apiFetch<Parameters<typeof editorialChoices>[0]>('/api/v1/ai/status', { signal })
      .then(status => { if (!signal.aborted) setEditorialModels(editorialChoices(status)); })
      .catch(() => { if (!signal.aborted) setEditorialModels([]); });
    if (hasSavedModel) {
      void apiFetch<{ data: AiWorkspaceGenerationAvailability }>('/api/v1/ai-workspace/generation', { signal })
        .then(({ data }) => {
          if (signal.aborted) return;
          setChatAvailable(data.enabled);
          setSearchIssues((data.remoteRoutes ?? []).flatMap(route => route.webSearchUnavailable
            ? [route.model + ' · ' + (route.webSearchUnavailable === 'tariff' ? 'راجع تسعير النموذج' : 'راجع حد الإنفاق أو فوترة المزوّد')] : []));
        })
        .catch(() => { /* The admin may not personally have workspace access. */ });
    }
    return () => controller.abort();
  }, [snapshot, hasSavedModel]);

  const values = (): LocalWorkspacePolicyValues => ({
    capabilities: draft.capabilities, remote: draft.remote, enabled: draft.enabled,
    allowedModels: modelsFrom(draft),
    defaultModel: draft.defaultModel || null,
  });
  const dirty = !!snapshot && JSON.stringify(values()) !== JSON.stringify({
    capabilities: snapshot.policy.capabilities ?? defaultWorkspaceCapabilities,
    remote: snapshot.policy.remote, enabled: snapshot.policy.enabled, allowedModels: snapshot.policy.allowedModels,
    defaultModel: snapshot.policy.defaultModel,
  });
  const discard = () => { setDraft(snapshot ? makeDraft(snapshot.policy) : initialDraft()); setReview(false); setError(''); setNotice(''); };
  useSettingsFormGuard(dirty, busy, discard);

  async function save() {
    if (!snapshot || busy) return;
    const parsed = localWorkspacePolicySchema.safeParse(values());
    if (!parsed.success) { setReview(false); setError('استخدم أسماء نماذج محلية دقيقة بلا عنوان أو نطاق بعيد، واختر الافتراضي من القائمة.'); return; }
    setBusy(true); setError('');
    try {
      const response = await apiFetch<{ data: unknown }>(endpoint, {
        method: 'PUT', json: { expectedVersion: snapshot.version, values: parsed.data },
      });
      const next = snapshotSchema.parse(response?.data);
      setSnapshot(next); setDraft(makeDraft(next.policy)); setReview(false);
      setCheckModel(next.policy.defaultModel ?? next.policy.allowedModels[0] ?? ''); setCheckResult(null); setCheckError('');
      setNotice('حُفظت سياسة المحادثة. الحفظ لا يشغّل نموذجًا ولا يبدأ محادثة.');
      onSaved?.();
    } catch (cause) {
      setReview(false);
      setError(cause instanceof ApiError ? cause.message : 'تعذّر تأكيد الحفظ. حدّث الإعدادات قبل إعادة المحاولة.');
    } finally { setBusy(false); }
  }

  async function checkSavedModel() {
    if (!snapshot || !checkModel || dirty || checking || !snapshot.serviceCloudDisabled || !snapshot.policy.allowedModels.includes(checkModel)) return;
    setChecking(true); setCheckError(''); setCheckResult(null);
    try {
      const response = await apiFetch<{ data: unknown }>(endpoint + '/check', {
        method: 'POST', json: { expectedVersion: snapshot.version, model: checkModel },
      });
      const result = checkResultSchema.parse(response?.data);
      setCheckResult(result);
    } catch (cause) {
      setCheckError(cause instanceof ApiError ? cause.message : 'تعذّر فحص النموذج المحلي. حدّث الإعداد ثم أعد الفحص.');
    } finally { setChecking(false); }
  }

  const [suggestions, setSuggestions] = useState<AiServicePreferences>();
  const remote: NonNullable<Draft['remote']> = draft.remote ?? { routes: [], allowContext: false };
  const routes = remote.routes;
  const webModels = remote.webSearchModels ?? [];
  const blocked = remote.webBlockedStations ?? [];
  const stations = webModels.length ? stationsOf(apiService.getSettings()) : [];
  function changeRoutes(next: typeof routes, selected = webModels) {
    const remaining = selected.filter(model => next.some(route => route.provider === 'openai' && route.model.trim() === model));
    const updated = { ...remote, routes: next };
    if (remaining.length) updated.webSearchModels = remaining;
    else delete updated.webSearchModels;
    setDraft(current => ({ ...current, remote: next.length ? updated : undefined }));
  }
  const modelList = modelsFrom(draft);
  const activateDisabled = !snapshot?.serviceCloudDisabled;
  const editorial = editorialModels?.find(item => routeKey(item) === selectedEditorial) ?? editorialModels?.[0];
  const isLocal = editorial?.provider === 'ollama';
  const added = editorial && (isLocal ? modelList.includes(editorial.model) :
    routes.some(route => route.provider === editorial.provider && route.model.trim() === editorial.model));
  const full = isLocal ? modelList.length >= 20 : routes.length >= 32;
  function addEditorialModel() {
    if (!editorial || added || full || busy || review) return;
    if (isLocal) setDraft(current => ({ ...current, modelsText: [...modelsFrom(current), editorial.model].join('\n') }));
    else changeRoutes([...routes, editorial]);
    setNotice('');
    setError('');
  }
  return <section aria-labelledby="ai-workspace-local-settings-title" className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 id="ai-workspace-local-settings-title" className="text-base font-bold text-slate-900">نماذج المحادثة والمشاريع</h2>
      <button type="button" className={button} disabled={busy || dirty || review} onClick={() => setReload(value => value + 1)}>تحديث الإعداد</button>
    </div>
    <p className="text-sm leading-6 text-slate-700">تُضبط الاتصالات والحصص في إعدادات الخدمة. اختر هنا النماذج المتاحة للمحادثة. الحفظ لا يرسل طلب توليد.</p>
    {!snapshot && error ? <p role="alert" className="text-sm font-bold text-red-800">{error}</p> : !snapshot ? <p role="status">جارٍ تحميل الإعداد…</p> : <>
      {!dirty && !hasSavedModel && <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm leading-6 text-amber-900">
        لا يوجد نموذج محادثة مفعّل. تفعيل أدوات التحرير لا يضيف نموذجًا للمحادثة تلقائيًا. اختر نموذجًا ثم راجع التغييرات وأكّد الحفظ.
      </p>}
      {!dirty && hasSavedModel && chatAvailable === false && <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm leading-6 text-amber-900">
        حُفظت النماذج، لكن لا يتاح أي نموذج محادثة لهذا الحساب. راجع السماح بطلبات التوليد واتصال المزوّد وصلاحيات الحساب.
      </p>}
      {editorial && <fieldset disabled={busy || review} className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-[1_1_15rem] text-sm font-semibold">نموذج التحرير المتاح
          <select className={field + ' mt-1'} value={routeKey(editorial)} onChange={event => setSelectedEditorial(event.target.value)}>
            {editorialModels?.map(item => <option key={routeKey(item)} value={routeKey(item)}>{providerName[item.provider]} / {item.model}</option>)}
          </select>
        </label>
        <button type="button" className={button} disabled={added || full} onClick={addEditorialModel}>إضافة نموذج التحرير للمحادثة</button>
        <p role="status" className="basis-full text-xs leading-5 text-slate-700">
          {added ? 'النموذج موجود في القائمة.' : full ? 'بلغت القائمة الحد الأقصى. أزل نموذجًا قبل إضافة آخر.' : 'تنسخ الإضافة اسم المزوّد والنموذج فقط.'}
          {added && dirty && ' راجع التغييرات وأكّد الحفظ لتطبيقها.'}
          {isLocal && !draft.enabled && ' التوليد المحلي متوقف ويتطلب تفعيله من إعدادات Ollama أدناه.'}
        </p>
      </fieldset>}
      <ChatFeatures values={draft.capabilities} disabled={busy || review}
        onChange={capabilities => setDraft(current => ({ ...current, capabilities }))} />
      <AiWorkspaceCapabilities values={draft.capabilities} disabled={busy || review}
        onChange={capabilities => setDraft(current => ({ ...current, capabilities }))} />
      <fieldset disabled={busy || review} className="space-y-3 border-b border-slate-200 pb-4">
        <legend className="text-sm font-bold">المزوّدون الخارجيون ({routes.length})</legend>
        <p className="text-sm text-slate-700">عند السماح بالسجل، تبدأ المحادثات المحفوظة بمتابعة السياق. يمكن للموظف إيقافها لكل محادثة. تبقى الذاكرة الشخصية وملفات المؤسسة اختيارية.</p>
        {!dirty && searchIssues.length > 0 && <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <strong>نماذج تحتاج إلى ضبط البحث</strong>
          <ul>{searchIssues.map(issue => <li key={issue}>{issue}</li>)}</ul>
        </div>}
        {routes.some(route => route.provider === 'openai') && <p className="text-xs leading-5 text-slate-700">
          اختر نموذج OpenAI يدعم البحث. اضبط حدًا ماليًا وتعرفة أو اسمح بالفوترة وفق المزوّد في إعدادات الإنفاق. قد تُضاف رسوم بحث إلى تكلفة الرد.
          يبقى الحجز المالي معلّقًا إذا تعذّرت تسوية تكلفة البحث بدقة.
          يتاح البحث في جميع أوضاع المحادثة والمشاريع. تُراجع الرسالة وحدها قبل البحث دون سجلّ أو مرفقات.
          لطلبات الأخبار الحديثة يطلب مدار البحث صراحةً، ويمكن للموظف تعطيله لكل رسالة.
          إذا لم يظهر البحث، راجع إعداد تسعير النموذج وإعداد حد مالي أو فوترة المزوّد.
        </p>}
        {routes.map((route, index) => <div key={index} className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 text-sm">المزوّد
            <select className={field} value={route.provider} onChange={event => {
              const provider = event.target.value as typeof route.provider;
              changeRoutes(routes.map((row, i) => i === index ? { provider, model: suggestions?.models[provider] ?? '' } : row));
            }}>
              {aiServiceProviders.filter(id => id !== 'ollama').map(id => <option key={id} value={id}>{providerName[id]}</option>)}
            </select>
          </label>
          <label className="min-w-0 flex-[2_1_12rem] text-sm">معرّف النموذج
            <input dir="ltr" className={field} maxLength={120} list={'aiw-models-' + index} value={route.model}
              onChange={event => changeRoutes(routes.map((row, i) => i === index ? { ...row, model: event.target.value } : row))} />
            <datalist id={'aiw-models-' + index}>{suggestions && <option value={suggestions.models[route.provider]} />}</datalist>
          </label>
          <button type="button" className={button} aria-label={'إزالة ' + providerName[route.provider] + ' ' + route.model}
            onClick={() => changeRoutes(routes.filter((_, i) => i !== index))}>إزالة</button>
          {route.provider === 'openai' && <label className="flex min-h-11 basis-full items-center gap-2 text-sm">
            <input type="checkbox" disabled={!route.model.trim()} checked={webModels.includes(route.model.trim())}
              onChange={event => changeRoutes(routes, event.target.checked
                ? [...webModels, route.model.trim()] : webModels.filter(model => model !== route.model.trim()))} />
            بحث الويب تلقائيًا <bdi className="truncate">{route.model.trim()}</bdi>
          </label>}
        </div>)}
        <button type="button" disabled={routes.length >= 32} className={button} onClick={() => {
          changeRoutes([...routes, { provider: 'openai', model: suggestions?.models.openai ?? '' }]);
          if (!suggestions) void apiFetch<{ data: { values: AiServicePreferences } }>('/api/v1/admin/ai/service-settings')
            .then(response => setSuggestions(response.data.values)).catch(() => {});
        }}>إضافة نموذج خارجي</button>
        {!!stations.length && <details className="rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-semibold">إيقاف بحث الويب لمحطات محددة ({blocked.length})</summary>
          <p>يُمنع البحث إذا كانت محطة الموظف أو المشروع محددة. يبقى التحرير والمحادثة دون ويب متاحين وفق الصلاحيات.</p>
          {stations.map(station => <label key={station.id} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={blocked.includes(station.id)} onChange={event => {
              const next = event.target.checked ? [...blocked, station.id] : blocked.filter(id => id !== station.id);
              setDraft({ ...draft, remote: { ...remote, webBlockedStations: next.length ? next : undefined } });
            }} /> إيقاف الويب في {station.name}
          </label>)}
        </details>}
        {!!routes.length && <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={remote.allowContext}
            onChange={event => setDraft({ ...draft, remote: { ...remote, allowContext: event.target.checked, allowHistoryOnly: undefined } })} />
          السماح بسجل المحادثة وإرفاق التعليمات والذاكرة التي يختارها الموظف
        </label>}
        {!!routes.length && !remote.allowContext && <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={!!remote.allowHistoryOnly}
            onChange={event => setDraft({ ...draft, remote: { ...remote, allowHistoryOnly: event.target.checked || undefined } })} />
          السماح بمتابعة سجل المحادثة فقط دون ذاكرة المؤسسة أو ملفاتها
        </label>}
        {!!routes.length && <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={remote.allowSessionApproval !== false}
            onChange={event => setDraft({ ...draft, remote: { ...remote, allowSessionApproval: event.target.checked } })} />
          السماح للجميع بموافقة واحدة للجلسة في المحادثات المحفوظة. عند الإيقاف يراجع الموظف كل إرسال خارجي. تبقى صلاحيات البحث والسجل والذاكرة مستقلة.
        </label>}
      </fieldset>
      <details open className="space-y-3 rounded-xl border border-slate-200 p-4">
        <summary className="cursor-pointer font-bold text-slate-900">التشغيل المحلي عبر Ollama (اختياري للمستقبل)</summary>
        <div className="space-y-4 pt-3">
          <p role="status" className={'rounded-lg border p-3 text-sm ' + (snapshot.serviceCloudDisabled ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : 'border-amber-300 bg-amber-50 text-amber-900')}>
            {snapshot.serviceCloudDisabled ? 'أكد إعداد الخادم تعطيل الاتصالات السحابية لخدمة Ollama.' : 'التفعيل متاح مستقبلًا عند تشغيل خدمة Ollama المحلية وإثبات تعطيل اتصالها السحابي (OLLAMA_NO_CLOUD=true).'}
          </p>
          <AiWorkspaceLocalModelCheck models={snapshot.policy.allowedModels} model={checkModel}
            disabled={!snapshot.serviceCloudDisabled || dirty || !snapshot.policy.allowedModels.length}
            busy={checking} error={checkError} result={checkResult}
            onModelChange={value => { setCheckModel(value); setCheckError(''); setCheckResult(null); }}
            onCheck={() => void checkSavedModel()} />
          {!snapshot.saved && <p className="text-xs text-slate-600">السياسة غير محفوظة وتبدأ معطّلة.</p>}
          <fieldset disabled={busy || review} className="space-y-4">
            <label className="flex min-h-11 items-center gap-2 text-sm font-semibold text-slate-900">
              <input type="checkbox" checked={draft.enabled} disabled={activateDisabled && !draft.enabled}
                onChange={event => setDraft(value => ({ ...value, enabled: event.target.checked }))} />
              إتاحة التوليد المحلي
            </label>
            {activateDisabled && <p className="text-sm text-amber-800">لا يمكن التفعيل قبل إعداد خدمة Ollama المنفصلة بوضع `OLLAMA_NO_CLOUD=true`.</p>}
            <label className="block text-sm font-semibold text-slate-900">النماذج المحلية المسموح بها
              <textarea className={field + ' mt-1 min-h-28'} dir="ltr" value={draft.modelsText} maxLength={2_500}
                placeholder={'qwen3:8b\nllama3.2:3b'} onChange={event => setDraft(value => ({ ...value, modelsText: event.target.value }))} />
              <span className="mt-1 block text-xs font-normal text-slate-600">أدخل اسمًا دقيقًا محليًا في كل سطر، بحد أقصى 20 نموذجًا. لا تُقبل الروابط أو أسماء النطاقات.</span>
            </label>
            <label className="block text-sm font-semibold text-slate-900">النموذج الافتراضي
              <select className={field + ' mt-1'} dir="ltr" value={draft.defaultModel}
                onChange={event => setDraft(value => ({ ...value, defaultModel: event.target.value }))}>
                <option value="">بلا نموذج افتراضي</option>
                {modelList.map((model, index) => <option key={`${model}-${index}`} value={model}>{model}</option>)}
              </select>
            </label>
          </fieldset>
        </div>
      </details>
      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {notice && <p role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}
      {review ? <div className="rounded-lg border border-blue-200 bg-blue-50 p-3">
        <p className="text-sm font-bold">راجع التغيير قبل الحفظ</p>
        <p className="mt-1 text-sm">القدرات المسموح بها · {capabilityKeys.filter(key => draft.capabilities[key] !== false).map(key => capabilityLabels[key]).join('، ') || 'لا توجد'}</p>
        <p className="mt-1 text-sm">{draft.enabled ? 'التوليد المحلي متاح' : 'التوليد المحلي متوقف'} · {modelList.length} نموذج محلي · الافتراضي: <bdi>{draft.defaultModel || 'غير محدد'}</bdi></p>
        <p className="mt-1 text-sm">النماذج الخارجية · {routes.map(r => providerName[r.provider] + ' / ' + r.model).join('، ') || 'معطّلة'}</p>
        {(webModels.length > 0 || !!snapshot.policy.remote?.webSearchModels?.length) &&
          <p className="mt-1 text-sm">بحث الويب التلقائي · <bdi>{webModels.join('، ') || 'معطّل'}</bdi></p>}
        {blocked.length > 0 && <p>محطات بلا بحث ويب · {blocked.map(id => stations.find(s => s.id === id)?.name ?? id).join('، ')}</p>}
        {!!routes.length && <p className="text-sm">{remote.allowContext ? 'السياق اختياري' : remote.allowHistoryOnly ? 'آخر الرسائل دون سياق المؤسسة' : 'الرسالة الحالية فقط'} · {remote.allowSessionApproval === false ? 'مراجعة كل إرسال' : 'موافقة الجلسة متاحة'}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={button} disabled={busy} onClick={() => void save()}>{busy ? 'جارٍ الحفظ…' : 'تأكيد الحفظ'}</button>
          <button type="button" className={button} disabled={busy} onClick={() => setReview(false)}>العودة إلى التحرير</button>
        </div>
      </div> : <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy || !dirty} onClick={() => {
          if (!localWorkspacePolicySchema.safeParse(values()).success) { setError('راجع معرّفات النماذج وتأكد من عدم التكرار ومن صحة النموذج الافتراضي.'); return; }
          setError(''); setReview(true);
        }}>مراجعة الحفظ</button>
        <button type="button" className={button} disabled={busy || !dirty} onClick={discard}>إلغاء التغييرات</button>
      </div>}
    </>}
  </section>;
}

export function AiWorkspaceLocalModelCheck({ models, model, disabled, busy, error, result, onModelChange, onCheck }: {
  models: readonly string[]; model: string; disabled: boolean; busy: boolean; error: string; result: CheckResult | null;
  onModelChange: (model: string) => void; onCheck: () => void;
}) {
  return <section aria-label="فحص نموذج Ollama محلي" className="grid gap-2 border-t border-slate-200 pt-3">
    <div><h3 className="text-sm font-bold text-slate-900">فحص نموذج محلي</h3>
      <p className="mt-1 text-xs leading-5 text-slate-600">يفحص وجود النموذج المحلي فقط؛ لا يرسل نصًا ولا يبدأ توليدًا.</p></div>
    <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-48 flex-1 text-sm font-semibold text-slate-900">النموذج المحفوظ
        <select aria-label="النموذج المحلي للفحص" className={field + ' mt-1'} dir="ltr" value={model}
          disabled={disabled || busy} onChange={event => onModelChange(event.target.value)}>
          {models.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      <button type="button" className={button} disabled={disabled || busy || !model} onClick={onCheck}>
        {busy ? 'جارٍ فحص النموذج…' : 'فحص الآن'}
      </button>
    </div>
    {disabled && models.length > 0 && <p className="text-xs text-slate-600">احفظ تغييرات القائمة أولًا، وتأكد من تعطيل الاتصالات السحابية.</p>}
    {busy && <p role="status" className="text-sm text-blue-800">جارٍ التحقق من النموذج عبر خدمة Ollama المحلية.</p>}
    {error && <p role="alert" className="text-sm font-bold text-red-800">{error}</p>}
    {result && <p role="status" className="text-sm font-bold text-emerald-800">النموذج <bdi>{result.model}</bdi> متاح محليًا · {new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(result.checkedAt))}</p>}
  </section>;
}
