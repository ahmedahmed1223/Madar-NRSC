import { useEffect, useRef, useState } from 'react';
import { aiWorkspaceGenerationEvent, type AiWorkspaceGenerationAvailability, type WorkspaceDisclosureReview } from '../../shared/aiWorkspaceGeneration';
import type { AiServiceTextRoute } from '../../shared/aiServicePreferences';
import type { AiWorkspaceProject } from '../../shared/aiWorkspaceProjects';
import { AiWorkspaceAgentRunTimeline } from './AiWorkspaceAgentRunTimeline';
import { WorkspaceDisclosure, providerName, routeKey } from './WorkspaceDisclosure';
import { readEvents } from './useAiWorkspaceGeneration';
import { apiFetch, ApiError, streamApiResponse } from '../../services/http';
import { AGENT_CHAIN_TEMPLATES, MAX_AGENT_STAGES, agentHandoverDigest, approvedStageText, STAGE_LEASE_MS, stagePrompt, stageSuggestion, type AgentPlan, type AgentRunView, type AgentRunCommand } from '../../shared/aiWorkspaceAgentRuns';
import type { AiWorkspaceAgentId, AiWorkspaceAgentProfile } from '../../shared/aiWorkspaceAgents';

const base = '/api/v1/ai-workspace/agent-runs';
const control = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const primary = 'min-h-11 rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white hover:bg-blue-800 disabled:opacity-50';
const field = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white p-2 text-sm text-slate-900';
const phaseLabels = { plan: 'بانتظار اعتماد الخطة', active: 'قيد التحضير', review: 'بانتظار مراجعة المخرج', done: 'اكتملت مراجعة المخرجات', cancelled: 'ملغاة' };
const stateLabel = (run: AgentRunView) => run.paused ? 'متوقفة مؤقتًا' : phaseLabels[run.phase];
const readJob = (id: string, signal: AbortSignal) =>
  apiFetch<{ data: AgentRunView; observedAt: number }>(base + '/' + encodeURIComponent(id), { signal });

interface Props {
  profiles: readonly AiWorkspaceAgentProfile[];
  disabled: boolean;
  onUseOutput?: (text: string) => void;
  onPrompt?: (profile: AiWorkspaceAgentProfile, prompt: string) => void;
}

export function AiWorkspaceAgentRuns({ profiles, disabled, onPrompt, onUseOutput }: Props) {
  const [runs, setRuns] = useState<AgentRunView[]>([]);
  const [cardPreview, setCardPreview] = useState('');
  const [digest, setDigest] = useState<ReturnType<typeof agentHandoverDigest>>();
  const [next, setNext] = useState<string | null>(null);
  const [selected, setSelected] = useState('');
  const [draftOutput, setDraftOutput] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [routes, setRoutes] = useState<readonly AiServiceTextRoute[]>([]);
  const [selectedRoute, setSelectedRoute] = useState('');
  const [pendingReview, setPendingReview] = useState<{
    route: AiServiceTextRoute;
    review: WorkspaceDisclosureReview;
    resolve: (accept: boolean) => void;
  } | null>(null);
  const [projects, setProjects] = useState<AiWorkspaceProject[]>([]);
  const [projectId, setProjectId] = useState('');
  const [sharedProjectFilter, setSharedProjectFilter] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [uncertain, setUncertain] = useState(false);
  const refreshJob = useRef('');
  const editsToRecheck = useRef<string[]>([]);
  const [task, setTask] = useState('');
  const [agents, setAgents] = useState<AiWorkspaceAgentId[]>([]);
  const [attemptLimit, setLimit] = useState(2);
  const [suggestions, setSuggestions] = useState(false);
  // Unsaved edits stay in memory for this server-verified revision only.
  const [discarding, setDiscarding] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [observedAt, setObservedAt] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const request = useRef<AbortController | null>(null);
  const planId = useRef<string | null>(null);
  const executing = useRef(false);
  const run = runs.find(item => item.id === selected);
  const profile = run && profiles.find(p => p.id === run.agents[run.index]);
  const suggestion = run && stageSuggestion(run);
  const hasCloudRoutes = routes.some(item => item.provider !== 'ollama');
  const routeValue = (route: AiServiceTextRoute) => (hasCloudRoutes ? routeKey(route) : route.model);
  const activeRoute = routes.find(item => routeValue(item) === selectedRoute);
  const draftKey = run?.draftScope;
  const savedText = run?.draft?.text ?? '';
  const text = draftKey ? drafts[draftKey] ?? savedText : '';
  const dirty = text !== savedText;
  const setText = (value: string) => {
    if (!draftKey) return;
    setDiscarding(false);
    setDrafts(previous => {
      const next = { ...previous };
      if (value !== savedText) next[draftKey] = value;
      else delete next[draftKey];
      return next;
    });
  };
  const last = run?.generations?.at(-1);
  const pending = last?.state === 'running' ? last : undefined;
  const attempts = run?.attempts.filter(item => item.agent === profile?.id).length ?? 0;

  const localCount = run?.generations?.filter(item => item.agent === profile?.id).length ?? 0;
  const unsaved = Object.keys(drafts).length;
  function rememberOpenEdits() {
    if (runs.length) editsToRecheck.current = runs.filter(item => drafts[item.draftScope] !== undefined).map(item => item.id);
  }
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    setDigest(undefined);
    setCardPreview('');
    setBusy(true);
    void apiFetch<{data: AiWorkspaceGenerationAvailability}>('/api/v1/ai-workspace/generation', { signal: controller.signal })
      .then(({data}) => {
        if (controller.signal.aborted) return;
        const localRoutes: AiServiceTextRoute[] = data.allowedModels.map(model => ({ provider: 'ollama', model }));
        const cloudRoutes = data.remoteContext ? (data.remoteRoutes ?? []) : [];
        const nextRoutes = [...cloudRoutes, ...localRoutes];
        const hasNextCloud = cloudRoutes.length > 0;
        const valueFor = (route: AiServiceTextRoute) => (hasNextCloud ? routeKey(route) : route.model);
        setRoutes(nextRoutes);
        setSelectedRoute(current => {
          if (nextRoutes.some(item => valueFor(item) === current)) return current;
          const defaultRoute = data.defaultModel ? localRoutes.find(item => item.model === data.defaultModel) : undefined;
          if (defaultRoute) return valueFor(defaultRoute);
          return nextRoutes[0] ? valueFor(nextRoutes[0]) : '';
        });
      })
      .catch(() => { if (!controller.signal.aborted) setRoutes([]); });
    void apiFetch<{ data: AiWorkspaceProject[] }>('/api/v1/ai-workspace/projects', { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setProjects(data); })
      .catch(() => { if (!controller.signal.aborted) setProjects([]); });
    const runsEndpoint = sharedProjectFilter ? base + '/project/' + encodeURIComponent(sharedProjectFilter) : base;
    void apiFetch<{ data: AgentRunView[]; next?: string | null; observedAt: number }>(runsEndpoint, { signal: controller.signal }).then(async ({ data, next = null, observedAt }) => {
      if (controller.signal.aborted) return;
      const id = refreshJob.current;
      // A refresh may start from page one while an older job still has an in-memory edit.
      if (!sharedProjectFilter) {
        for (const target of new Set([id, ...editsToRecheck.current])) {
          if (!target || data.some(item => item.id === target)) continue;
          const older = await readJob(target, controller.signal);
          if (controller.signal.aborted) return;
          data = [...data, older.data];
          observedAt = older.observedAt;
        }
      }
      refreshJob.current = '';
      editsToRecheck.current = [];
      setUncertain(false);
      setObservedAt(observedAt);
      setRuns(data);
      setDrafts(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => data.some(item => item.draftScope === key))));
      setNext(next);
      setSelected(data.find(item => item.id === id)?.id ?? data[0]?.id ?? '');
      setError('');
    }).catch(failure => {
      if (!controller.signal.aborted) {
        if (failure instanceof ApiError && [401, 403, 404].includes(failure.status)) {
          refreshJob.current = '';
          editsToRecheck.current = [];
          setDrafts({});
        }
        setRuns([]);
        setNext(null);
        setError(failure.message);
      }
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => request.current?.abort();
  }, [refresh, sharedProjectFilter]);

  async function loadOlder() {
    if (!next || busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const page = await apiFetch<{ data: AgentRunView[]; next: string | null; observedAt: number }>(base + '?before=' + encodeURIComponent(next), { signal: controller.signal });
      if (controller.signal.aborted) return;
      setRuns(previous => [...previous.filter(item => !page.data.some(fresh => fresh.id === item.id)), ...page.data]);
      setObservedAt(page.observedAt);
      setNext(page.next);
      setError('');
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && [401, 403, 404].includes(failure.status)) setDrafts({});
      setRuns([]);
      setNext(null);
      setError(failure instanceof Error ? failure.message : 'تعذّر تحميل المهام السابقة.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function select(id: string) {
    setCardPreview('');
    setDigest(undefined);
    setSelected(id);
    setDiscarding(false);
    setStatus('');
    setCancelling(false);
  }

  async function projectAction(response?: 'ready' | 'revise' | 'claim' | 'release') {
    if (!sharedProjectFilter || busy || uncertain || disabled || executing.current || unsaved) return;
    const path = base + '/project/' + encodeURIComponent(sharedProjectFilter);
    executing.current = true;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setDigest(undefined);
    setError('');
    try {
      if (response && (response === 'release' ? run?.peerReview?.canRelease : run?.peerReview?.canRespond) && run) {
        await apiFetch(path + '/review', { method: 'POST', signal: controller.signal,
          json: { id: run.id, revision: run.revision, response } });
      }
      const fresh = await apiFetch<{ data: AgentRunView[]; observedAt: number }>(path, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setRuns(fresh.data);
      setObservedAt(fresh.observedAt);
      if (!response) setDigest(agentHandoverDigest(fresh.data));
    } catch {
      if (controller.signal.aborted) return;
      setRuns([]);
      select('');
      setUncertain(true);
      setError('تعذّر التحقق من عضوية المشروع أو نسخة المرحلة. حدّث السجل.');
    } finally {
      executing.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function previewOutput(selectedAgents: AiWorkspaceAgentId[], card = false) {
    if (!run || (!onUseOutput && !card) || disabled || busy || uncertain || executing.current || unsaved) return;
    setCardPreview('');
    executing.current = true;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const fresh = await readJob(run.id, controller.signal);
      if (controller.signal.aborted) return;
      const output = approvedStageText(run, fresh.data, selectedAgents);
      if (output === null || (card && !fresh.data.canPreviewCard)) {
        setUncertain(true);
        setError('تغيّرت المهمة أو صلاحياتها. حدّث السجل ثم أعد الاختيار.');
        return;
      }
      if (card) setCardPreview(output);
      else onUseOutput?.(output);
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && [401, 403, 404].includes(failure.status)) {
        setRuns([]);
        setDrafts({});
        setNext(null);
        select('');
      }
      setUncertain(true);
      setError('تعذّر التحقق من المخرجات وصلاحية الوصول. حدّث السجل قبل معاينة المسودة.');
    } finally {
      executing.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function save(body: AgentPlan | AgentRunCommand) {
    if (busy || disabled || uncertain || executing.current) return;
    executing.current = true;
    const creating = 'task' in body;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const { data } = await apiFetch<{ data: AgentRunView }>(creating ? base : base + '/' + selected,
        { method: 'POST', json: body, signal: controller.signal });
      if (controller.signal.aborted) return;
      setRuns(previous => [data, ...previous.filter(item => item.id !== data.id)]);
      setDigest(undefined);
      setCardPreview('');
      setSelected(data.id);
      if (creating) {
        setTask('');
        setAgents([]);
        setProjectId('');
        planId.current = null;
      }
      setStatus('');
      setDiscarding(false);
      if (!creating && draftKey) {
        setDrafts(previous => {
          const next = { ...previous };
          delete next[draftKey];
          // Carry a local edit through our own pause only, never through a new review.
          if ((body.action === 'pause' || body.action === 'resume') && previous[draftKey] !== undefined) {
            next[data.draftScope] = previous[draftKey];
          }
          return next;
        });
        if (body.action === 'draft' && !body.text) setStatus('حُذفت مسودة المرحلة الخاصة.');
      }
      if (!creating && body.action === 'recover') setStatus('أُغلقت المحاولة المنقطعة. يمكنك إدخال النتيجة يدويًا.');
      setCancelling(false);
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && [401, 403, 404, 409].includes(failure.status)) {
        if (failure.status !== 409) setDrafts({});
        else if (!creating) {
          refreshJob.current = selected;
          rememberOpenEdits();
        }
        if (creating && failure.status === 409) planId.current = null;
        setRuns([]);
        setNext(null);
        select('');
      }
      if (!(failure instanceof ApiError) || failure.status >= 500 || failure.status === 408) {
        setUncertain(true);
        setError('لم يتأكد الحفظ. حدّث السجل للتحقق من النتيجة قبل أي محاولة أخرى.');
      } else setError(failure.message);
    } finally {
      executing.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function generateStage() {
    if (executing.current || !run || !profile || text || run.draft || busy || disabled || !activeRoute || draftOutput !== null || request.current?.signal.aborted) return;
    executing.current = true;
    const controller = new AbortController();
    request.current = controller;
    setStatus('');
    setBusy(true);
    let complete = false;
    let cancelledByUser = false;
    try {
      const requestKey = Date.now() + '.' + crypto.randomUUID();
      const promptText = stagePrompt(run);
      let confirmation: string | undefined;
      if (activeRoute.provider !== 'ollama') {
        const { data: review } = await apiFetch<{ data: WorkspaceDisclosureReview }>(base + '/' + run.id + '/review', {
          method: 'POST', cache: 'no-store', signal: controller.signal,
          json: {
            model: activeRoute.model, provider: activeRoute.provider, requestKey,
            agent: profile.id, text: promptText, revision: run.revision,
            disclosure: { includeHistory: false, includeInstructions: true },
          },
        });
        if (controller.signal.aborted) return;
        const accepted = await new Promise<boolean>(resolve => {
          const onAbort = () => {
            setPendingReview(null);
            resolve(false);
          };
          controller.signal.addEventListener('abort', onAbort, { once: true });
          setPendingReview({
            route: activeRoute,
            review,
            resolve: decision => {
              controller.signal.removeEventListener('abort', onAbort);
              setPendingReview(null);
              resolve(decision);
            },
          });
        });
        if (!accepted || controller.signal.aborted) {
          cancelledByUser = true;
          setStatus('أُلغي الإرسال إلى المزوّد السحابي.');
          return;
        }
        confirmation = review.confirmation;
      }
      setDraftOutput('');
      const response = await streamApiResponse(base + '/' + run.id + '/generate', {
        method: 'POST', cache: 'no-store', signal: controller.signal,
        json: {
          model: activeRoute.model, requestKey, agent: profile.id, text: promptText, revision: run.revision,
          ...(activeRoute.provider !== 'ollama' && confirmation
            ? { provider: activeRoute.provider, disclosure: { includeHistory: false, includeInstructions: true, confirmation } }
            : {}),
        },
      });
      await readEvents(response, value => {
        const event = aiWorkspaceGenerationEvent.parse(value);
        if (event.type === 'delta') setDraftOutput(old => (old ?? '') + event.text);
        if (event.type === 'interrupted') throw new Error(event.message);
        if (event.type === 'complete') complete = true;
      });
      if (!complete) throw new Error('انقطع الاتصال قبل تأكيد المخرج. راجع سجل المرحلة.');
    } catch (failure) {
      setStatus(controller.signal.aborted ? 'أُوقف الطلب. تحقّق من السجل قبل المحاولة مجددًا.'
        : failure instanceof Error ? failure.message : 'تعذّر تنفيذ المرحلة.');
    } finally {
      executing.current = false;
      setPendingReview(null);
      if (cancelledByUser) {
        setDraftOutput(null);
        if (!controller.signal.aborted) setBusy(false);
      } else if (controller === request.current) {
        rememberOpenEdits();
        refreshJob.current = run.id;
        setDraftOutput(null);
        setRefresh(n => n + 1);
      }
    }
  }

  function change(action: AgentRunCommand['action'], value = text) {
    if (!run || !draftKey) return;
    const target = { revision: run.revision, draftScope: draftKey };
    void save(action === 'submit' || action === 'draft' ? { ...target, action, text: value } : { ...target, action });
  }

  const readOnlyProjectRun = !!run && !draftKey && !!run.projectId && sharedProjectFilter === run.projectId;
  const allowedAgentIds = new Set(profiles.map(item => item.id));
  const availableTemplates = AGENT_CHAIN_TEMPLATES.filter(template => template.agents.every(agentId => allowedAgentIds.has(agentId)));

  return <section aria-label="مركز أعمال الوكلاء" className="grid min-w-0 gap-3 border-b border-slate-200 pb-4">
    {pendingReview && <WorkspaceDisclosure route={pendingReview.route} data={pendingReview.review} decide={accept => pendingReview.resolve(accept)} />}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-bold text-slate-900">مركز أعمال الوكلاء</h3>
      <button type="button" className={control} disabled={busy} onClick={() => { rememberOpenEdits(); if (selected) refreshJob.current = selected; select(selected); setRefresh(n => n + 1); }}>تحديث السجل</button>
    </div>
    <p className="text-xs leading-5 text-slate-600">خطة عمل ذكية متعددة المراحل. تكلفة التنسيق ٠ ولا تُرسل أي بيانات تلقائيًا. عند اختيار مزوّد سحابي تُراجع النص قبل إرساله. يتوقف العمل عند كل مرحلة لاعتمادك.</p>
    {run && !draftKey && (readOnlyProjectRun
      ? <p role="status" className="text-xs text-slate-600">مهمة مشتركة ضمن المشروع. التنفيذ والاعتماد لصاحب المهمة.</p>
      : <p role="alert" className="text-sm text-red-700">تعذّر التحقق من نسخة المهمة. حدّث السجل قبل تحريرها.</p>)}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {status && <p role="alert" className="text-sm">{status}</p>}
    {draftOutput !== null && <div>
      <p className="max-h-40 overflow-auto whitespace-pre-wrap break-words">{draftOutput || 'يجري إعداد الاقتراح…'}</p>
      <button type="button" className={control} onClick={() => request.current?.abort()}>إيقاف التوليد</button>
    </div>}
    {busy && draftOutput === null && <p role="status"  className="text-sm">جارٍ تحديث سجل الأعمال…</p>}
    <fieldset disabled={disabled || busy || uncertain} className="grid min-w-0 gap-3">
      {projects.length > 0 && <label className="grid min-w-0 gap-1 text-sm">عرض المهام
        <select className={field} value={sharedProjectFilter} disabled={!!unsaved} onChange={event => { setSharedProjectFilter(event.target.value); setRuns([]); select(''); }}>
          <option value="">مهامك الشخصية</option>
          {projects.map(project => <option key={project.id} value={project.id}>مهام مشروع: {project.title}</option>)}
        </select>
      </label>}
      {sharedProjectFilter && <button type="button" className={control} disabled={!!unsaved} onClick={() => void projectAction()}>موجز تسليم المشروع</button>}
      {digest && sharedProjectFilter && <section aria-label="موجز التسليم" className="max-h-64 overflow-auto text-sm">
        {!digest.length && <p>لا توجد مخرجات معتمدة بعد.</p>}
        {digest.map(item => <div key={item.text} className="border-b border-slate-200 py-2 break-words"><strong>{item.task}</strong><p className="whitespace-pre-wrap">{item.text}</p></div>)}
      </section>}
      {runs.length > 0 && <label className="grid min-w-0 gap-1 text-sm">المهام المحفوظة
        <select className={field} value={selected} onChange={event => select(event.target.value)}>
          <option value="">مهمة جديدة</option>
          {runs.map(item => <option key={item.id} value={item.id}>{item.task} · {stateLabel(item)}{item.draftScope && drafts[item.draftScope] !== undefined ? ' · غير محفوظ' : ''}</option>)}
        </select>
      </label>}
      {next && !sharedProjectFilter && <button type="button" className={control} onClick={loadOlder}>إضافة مهام أقدم إلى القائمة</button>}
      {!run && !error && <div className="grid gap-3">
        {availableTemplates.length > 0 && <div className="grid gap-1">
          <span className="text-xs font-bold text-slate-700">قوالب مراحل جاهزة</span>
          <div className="flex flex-wrap gap-2">
            {availableTemplates.map(template => <button key={template.id} type="button" className={control}
              title={template.description}
              onClick={() => {
                setAgents([...template.agents]);
                if (!task.trim()) setTask(template.starterTask);
              }}>{template.label}</button>)}
          </div>
        </div>}
        <label className="grid gap-1 text-sm">المهمة
          <input className={field} maxLength={320} value={task} onChange={event => setTask(event.target.value)} placeholder="مثال، مراجعة ملف الحلقة قبل التسجيل" />
        </label>
        {projects.length > 0 && <label className="grid gap-1 text-sm">مشاركة مع مشروع (اختياري)
          <select className={field} value={projectId} onChange={event => setProjectId(event.target.value)}>
            <option value="">شخصية (لحسابك فقط)</option>
            {projects.map(project => <option key={project.id} value={project.id}>{project.title} · {project.scope === 'SHARED' ? 'مشترك' : 'خاص'}</option>)}
          </select>
        </label>}
        <fieldset className="grid grid-cols-1 gap-1 sm:grid-cols-2">
          <legend className="text-sm font-bold">اختر المراحل بترتيب العمل</legend>
          <p className="text-xs leading-6 text-slate-600 sm:col-span-2">يضمّ المساعد 8 أدوار، منها المنسّق و7 اختصاصات. ينظّم المنسّق العمل. اختر حتى {MAX_AGENT_STAGES} مراحل حسب صلاحياتك. اخترت {agents.length} من {profiles.length} متاحة.</p>
          {profiles.map(item => <label key={item.id} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={agents.includes(item.id)} disabled={agents.length >= MAX_AGENT_STAGES && !agents.includes(item.id)}
              onChange={event => setAgents(event.target.checked ? [...agents, item.id] : agents.filter(id => id !== item.id))} />
            {agents.includes(item.id) && <strong>{agents.indexOf(item.id) + 1}.</strong>}{item.label}
          </label>)}
        </fieldset>
        <label className="flex flex-wrap items-center justify-between gap-2 text-sm">حدّ المحاولات لكل مرحلة
          <select className={control} value={attemptLimit} onChange={event => setLimit(Number(event.target.value))}>
            {[1, 2, 3].map(n => <option value={n} key={n}>{n}</option>)}
          </select>
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={suggestions}
          onChange={event => setSuggestions(event.target.checked)} />اقترح طلبًا إرشاديًا عند بدء كل مرحلة</label>
        <button type="button" className={primary} disabled={!agents.length || !task.trim()} onClick={() => {
          planId.current ??= crypto.randomUUID();
          void save({ id: planId.current, task, agents, attemptLimit, suggestions, ...(projectId ? { projectId } : {}) });
        }}>حفظ الخطة للمراجعة</button>
      </div>}
      {run && <>
        <p className="break-words font-bold">{run.task}</p>
        <p role="status" className="text-sm">{stateLabel(run)} · {run.index} من {run.agents.length} مراحل معتمدة</p>
        <progress aria-label="المراحل المعتمدة" className="w-full accent-blue-700" value={run.index} max={run.agents.length} />
        <p className="text-xs text-slate-600">حدّ المحاولات لكل مرحلة {run.attemptLimit} · الاقتراحات الإرشادية {run.suggestions ? 'مفعّلة' : 'معطّلة'}
          {run.confirmedAt && ' · اعتمدت الخطة ' + new Date(run.confirmedAt).toLocaleString('ar')}</p>
        <AiWorkspaceAgentRunTimeline key={run.id + ':' + run.revision + ':' + refresh} run={run}
          previewCard={run.canPreviewCard && !unsaved && draftKey ? ids => void previewOutput(ids, true) : undefined}
          preview={onUseOutput && !unsaved && draftKey ? previewOutput : undefined} />
        {cardPreview && <section aria-label="مسودة تكليف" className="grid gap-2 text-sm">
          <strong>{run.task}</strong>
          <p className="max-h-52 overflow-auto whitespace-pre-wrap break-words">{cardPreview}</p>
          <p>معاينة فقط. لم يُحفظ تكليف أو يُسند إلى موظف.</p>
          <button type="button" className={control} onClick={() => setCardPreview('')}>إغلاق المعاينة</button>
        </section>}
        {run.peerReview && <section className="grid gap-2 text-sm" aria-label="رأي الفريق">
          <p>رأي الفريق · جاهز {run.peerReview.ready} · يحتاج تعديلًا {run.peerReview.revise}</p>
          {run.peerReview.held && <p>{run.peerReview.held === 'mine' ? 'المراجعة بعهدتك' : 'استلم المراجعة زميل في المشروع'}</p>}
          {run.peerReview.canRelease && <button type="button" className={control} disabled={!!unsaved || busy} onClick={() => void projectAction('release')}>إتاحة المراجعة لبديل</button>}
          {run.peerReview.canRespond && <div className="flex flex-wrap gap-2">
            {!run.peerReview.held && <button type="button" className={control} disabled={!!unsaved || busy} onClick={() => void projectAction('claim')}>استلام المراجعة</button>}
            <button type="button" className={control} aria-pressed={run.peerReview.mine === 'ready'} disabled={!!unsaved} onClick={() => void projectAction('ready')}>أقترح الاعتماد</button>
            <button type="button" className={control} aria-pressed={run.peerReview.mine === 'revise'} disabled={!!unsaved} onClick={() => void projectAction('revise')}>أقترح التعديل</button>
          </div>}
        </section>}
        {unsaved > 0 && !dirty && <p role="status" className="text-sm">لديك تعديلات غير محفوظة. عُد إلى المهمة المعلّمة في القائمة واحفظ مسودتها قبل مغادرة المركز.</p>}
        {profile && run.phase === 'active' && !run.paused && draftKey && <>
          <p className="text-sm">{profile.label} · المحاولة {attempts + 1} من {run.attemptLimit} · مرات بدء التوليد {localCount} من {run.attemptLimit}</p>
          {!pending && last?.agent === profile.id && last.state === 'interrupted' &&
            <p role="status" className="text-sm">انقطعت محاولة التوليد. لم يُسلّم نص جزئي. يمكنك كتابة المخرج يدويًا{localCount < run.attemptLimit ? ' أو بدء محاولة جديدة بنفسك.' : ' بعد استنفاد محاولات التوليد.'}</p>}
          {pending && <div className="grid gap-2 text-sm">
            {observedAt - pending.startedAt >= STAGE_LEASE_MS ? <>
              <p>انتهت مهلة المحاولة دون نتيجة. إغلاقها يحفظ سجلها ولا يعيد التوليد.</p>
              <button type="button" className={control} onClick={() => change('recover')}>إغلاق المحاولة المنقطعة</button>
            </> : <p>التوليد قيد التحقق. حدّث السجل لمعرفة النتيجة قبل المحاولة التالية.</p>}
          </div>}
          {!pending && routes.length > 0 && !text && !run.draft && localCount < run.attemptLimit &&
            <details key={profile.id} className="text-sm leading-6">
              <summary className="cursor-pointer font-bold">{hasCloudRoutes ? 'إعداد اقتراح ذكي للمرحلة' : 'إعداد اقتراح محلي للمرحلة'}</summary>
              <p className="my-2 max-h-44 overflow-y-auto whitespace-pre-wrap break-words" dir="auto">{stagePrompt(run)}</p>
              <label>{hasCloudRoutes ? 'النموذج' : 'النموذج المحلي'}
                <select className={field} value={selectedRoute} onChange={event => setSelectedRoute(event.target.value)}>
                  {routes.map(route => <option key={routeKey(route)} value={routeValue(route)}>{hasCloudRoutes ? `${providerName[route.provider]} — ${route.model}` : route.model}</option>)}
                </select>
              </label>
              <button type="button" className={primary + ' mt-2'} disabled={!activeRoute} onClick={() => void generateStage()}>توليد مخرج للمراجعة</button>
            </details>}
          {suggestion && <p className="text-sm">{suggestion}</p>}
          {onPrompt && <button type="button" disabled={!!pending || !!unsaved} className={control} onClick={() => onPrompt(profile, suggestion ?? profile.starterPrompts[0]!)}>
            نسخ طلب الدور وفتح المحادثة</button>}
          <label className="grid gap-1 text-sm">مخرج المرحلة
            <textarea className={field} rows={4} disabled={!!pending} value={text} maxLength={2400} placeholder="اكتب النتيجة أو ألصق الجزء الذي اخترته من الرد"
              onChange={event => setText(event.target.value)} />
          </label>
          {dirty && <p className="text-xs text-slate-600">تعديلات غير محفوظة. احفظها كمسودة خاصة للعودة إليها بعد إغلاق النافذة.</p>}
          {run.draft && !dirty && <p role="status" className="text-xs text-slate-600">مسودة خاصة محفوظة في حسابك. لم تُسلّم للمراجعة.</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={control} disabled={!dirty || !text.trim() || !!pending}
              onClick={() => change('draft')}>حفظ كمسودة خاصة</button>
            <button type="button" className={primary} disabled={!text.trim() || !!pending} onClick={() => change('submit')}>حفظ المخرج للمراجعة</button>
            {run.draft && !discarding && <button type="button" className={control} onClick={() => { setCancelling(false); setDiscarding(true); }}>حذف المسودة</button>}
          </div>
          {run.draft && discarding && <div className="flex flex-wrap gap-2 text-sm">
            <p className="w-full">سيُحذف النص المحفوظ وأي تعديلات في هذه المرحلة.</p>
            <button type="button" className={control} onClick={() => setDiscarding(false)}>الاحتفاظ بالمسودة</button>
            <button type="button" className={control} onClick={() => change('draft', '')}>تأكيد حذف المسودة</button>
          </div>}
        </>}
        {run.phase !== 'done' && run.phase !== 'cancelled' && draftKey && <div className="flex flex-wrap gap-2">
          {run.phase === 'plan' && <button type="button" className={primary} onClick={() => change('confirm')}>اعتماد الخطة والبدء</button>}
          {!run.paused && run.phase === 'review' && <>
            <p className="w-full text-sm leading-6">يُعتمد المخرج داخل الخطة فقط. اعتماد المادة ونشرها يتطلبان مراجعة منفصلة في المحرر.</p>
            <button type="button" className={primary} onClick={() => change('approve')}>اعتماد مخرج المرحلة</button>
            {attempts < run.attemptLimit
              ? <button type="button" className={control} onClick={() => change('retry')}>إعادة المحاولة</button>
              : <span className="text-xs">استُنفدت محاولات هذه المرحلة</span>}
          </>}
          {run.phase !== 'plan' && !pending && <button type="button" className={control} onClick={() => change(run.paused ? 'resume' : 'pause')}>
            {run.paused ? 'استئناف' : 'إيقاف مؤقت'}</button>}
          {cancelling ? <>
            {run.phase === 'active' && <p className="w-full text-sm">سيؤدي الإلغاء إلى حذف أي مسودة خاصة لهذه المرحلة.</p>}
            <button type="button" className={control} onClick={() => setCancelling(false)}>تراجع</button>
            <button type="button" className={control} onClick={() => change('cancel')}>تأكيد إلغاء المهمة</button>
          </> : <button type="button" className={control} onClick={() => { setDiscarding(false); setCancelling(true); }}>إلغاء المهمة</button>}
        </div>}
        <p className="text-xs leading-5 text-slate-600">الاعتماد يخص هذه الخطة فقط. لا ينشر مادة ولا يغيّر النشرة أو الإسناد.</p>
      </>}
    </fieldset>
  </section>;
}
