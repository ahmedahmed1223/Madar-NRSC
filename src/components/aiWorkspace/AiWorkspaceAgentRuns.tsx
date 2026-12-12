import { useEffect, useRef, useState } from 'react';
import { aiWorkspaceGenerationEvent, type AiWorkspaceGenerationAvailability } from '../../shared/aiWorkspaceGeneration';
import { AiWorkspaceAgentRunTimeline } from './AiWorkspaceAgentRunTimeline';
import { readEvents } from './useAiWorkspaceGeneration';
import { apiFetch, ApiError, streamApiResponse } from '../../services/http';
import { MAX_AGENT_STAGES, approvedStageText, STAGE_LEASE_MS, stagePrompt, stageSuggestion, type AgentPlan, type AgentRunView, type AgentRunCommand } from '../../shared/aiWorkspaceAgentRuns';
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
  const [next, setNext] = useState<string | null>(null);
  const [selected, setSelected] = useState('');
  const [draftOutput, setDraftOutput] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [localModels, setModels] = useState<readonly string[]>([]);
  const [model, setModel] = useState('');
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
    setBusy(true);
    void apiFetch<{data: AiWorkspaceGenerationAvailability}>('/api/v1/ai-workspace/generation', { signal: controller.signal })
      .then(({data}) => {
        if (controller.signal.aborted) return;
        setModels(data.allowedModels);
        setModel(current => data.allowedModels.includes(current) ? current : data.defaultModel ?? '');
      })
      .catch(() => { if (!controller.signal.aborted) setModels([]); });
    void apiFetch<{ data: AgentRunView[]; next: string | null; observedAt: number }>(base, { signal: controller.signal }).then(async ({ data, next, observedAt }) => {
      if (controller.signal.aborted) return;
      const id = refreshJob.current;
      // A refresh may start from page one while an older job still has an in-memory edit.
      for (const target of new Set([id, ...editsToRecheck.current])) {
        if (!target || data.some(item => item.id === target)) continue;
        const older = await readJob(target, controller.signal);
        if (controller.signal.aborted) return;
        data = [...data, older.data];
        observedAt = older.observedAt;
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
  }, [refresh]);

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
    setSelected(id);
    setDiscarding(false);
    setStatus('');
    setCancelling(false);
  }

  async function previewOutput(selectedAgents: AiWorkspaceAgentId[]) {
    if (!run || !onUseOutput || disabled || busy || uncertain || executing.current || unsaved) return;
    executing.current = true;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const fresh = await readJob(run.id, controller.signal);
      if (controller.signal.aborted) return;
      const output = approvedStageText(run, fresh.data, selectedAgents);
      if (output === null) {
        setUncertain(true);
        setError('تغيّرت المهمة أو صلاحياتها. حدّث السجل ثم أعد الاختيار.');
        return;
      }
      onUseOutput(output);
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
      setSelected(data.id);
      if (creating) {
        setTask('');
        setAgents([]);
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
    if (executing.current || !run || !profile || text || run.draft || busy || disabled || !model || draftOutput !== null || request.current?.signal.aborted) return;
    executing.current = true;
    const controller = new AbortController();
    request.current = controller;
    setDraftOutput('');
    setStatus('');
    setBusy(true);
    let complete = false;
    try {
      const response = await streamApiResponse(base + '/' + run.id + '/generate', {
        method: 'POST', cache: 'no-store', signal: controller.signal,
        json: { model, requestKey: Date.now() + '.' + crypto.randomUUID(), agent: profile.id, text: stagePrompt(run), revision: run.revision },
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
      if (controller === request.current) {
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

  return <section aria-label="مركز أعمال الوكلاء" className="grid min-w-0 gap-3 border-b border-slate-200 pb-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-bold text-slate-900">مركز أعمال الوكلاء</h3>
      <button type="button" className={control} disabled={busy} onClick={() => { rememberOpenEdits(); if (selected) refreshJob.current = selected; select(selected); setRefresh(n => n + 1); }}>تحديث السجل</button>
    </div>
    <p className="text-xs leading-5 text-slate-600">خطة خاصة بحسابك. تكلفة التنسيق ٠ ولا تُرسل أي بيانات تلقائيًا. الاقتراح المحلي اختياري ويُحتسب ضمن حصتك. يتوقف العمل عند كل مرحلة لاعتمادك.</p>
    {run && !draftKey && <p role="alert" className="text-sm text-red-700">تعذّر التحقق من نسخة المهمة. حدّث السجل قبل تحريرها.</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {status && <p role="alert" className="text-sm">{status}</p>}
    {draftOutput !== null && <div>
      <p className="max-h-40 overflow-auto whitespace-pre-wrap break-words">{draftOutput || 'يجري إعداد الاقتراح…'}</p>
      <button type="button" className={control} onClick={() => request.current?.abort()}>إيقاف التوليد</button>
    </div>}
    {busy && draftOutput === null && <p role="status"  className="text-sm">جارٍ تحديث سجل الأعمال…</p>}
    <fieldset disabled={disabled || busy || uncertain || (!!run && !draftKey)} className="grid min-w-0 gap-3">
      {runs.length > 0 && <label className="grid min-w-0 gap-1 text-sm">المهام المحفوظة
        <select className={field} value={selected} onChange={event => select(event.target.value)}>
          <option value="">مهمة جديدة</option>
          {runs.map(item => <option key={item.id} value={item.id}>{item.task} · {stateLabel(item)}{drafts[item.draftScope] !== undefined && ' · غير محفوظ'}</option>)}
        </select>
      </label>}
      {next && <button type="button" className={control} onClick={loadOlder}>إضافة مهام أقدم إلى القائمة</button>}
      {!run && !error && <div className="grid gap-3">
        <label className="grid gap-1 text-sm">المهمة
          <input className={field} maxLength={320} value={task} onChange={event => setTask(event.target.value)} placeholder="مثال، مراجعة ملف الحلقة قبل التسجيل" />
        </label>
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
          onChange={event => setSuggestions(event.target.checked)} />اقترح طلبًا محليًا عند بدء كل مرحلة</label>
        <button type="button" className={primary} disabled={!agents.length || !task.trim()} onClick={() => {
          planId.current ??= crypto.randomUUID();
          void save({ id: planId.current, task, agents, attemptLimit, suggestions });
        }}>حفظ الخطة للمراجعة</button>
      </div>}
      {run && <>
        <p className="break-words font-bold">{run.task}</p>
        <p role="status" className="text-sm">{stateLabel(run)} · {run.index} من {run.agents.length} مراحل معتمدة</p>
        <progress aria-label="المراحل المعتمدة" className="w-full accent-blue-700" value={run.index} max={run.agents.length} />
        <p className="text-xs text-slate-600">حدّ المحاولات لكل مرحلة {run.attemptLimit} · الاقتراحات المحلية {run.suggestions ? 'مفعّلة' : 'معطّلة'}
          {run.confirmedAt && ' · اعتمدت الخطة ' + new Date(run.confirmedAt).toLocaleString('ar')}</p>
        <AiWorkspaceAgentRunTimeline key={run.draftScope + ':' + refresh} run={run}
          preview={onUseOutput && !unsaved ? previewOutput : undefined} />
        {unsaved > 0 && !dirty && <p role="status" className="text-sm">لديك تعديلات غير محفوظة. عُد إلى المهمة المعلّمة في القائمة واحفظ مسودتها قبل مغادرة المركز.</p>}
        {profile && run.phase === 'active' && !run.paused && <>
          <p className="text-sm">{profile.label} · المحاولة {attempts + 1} من {run.attemptLimit} · مرات بدء التوليد {localCount} من {run.attemptLimit}</p>
          {!pending && last?.agent === profile.id && last.state === 'interrupted' &&
            <p role="status" className="text-sm">انقطعت محاولة التوليد. لم يُسلّم نص جزئي. يمكنك كتابة المخرج يدويًا{localCount < run.attemptLimit ? ' أو بدء محاولة جديدة بنفسك.' : ' بعد استنفاد محاولات التوليد.'}</p>}
          {pending && <div className="grid gap-2 text-sm">
            {observedAt - pending.startedAt >= STAGE_LEASE_MS ? <>
              <p>انتهت مهلة المحاولة دون نتيجة. إغلاقها يحفظ سجلها ولا يعيد التوليد.</p>
              <button type="button" className={control} onClick={() => change('recover')}>إغلاق المحاولة المنقطعة</button>
            </> : <p>التوليد قيد التحقق. حدّث السجل لمعرفة النتيجة قبل المحاولة التالية.</p>}
          </div>}
          {!pending && localModels.length > 0 && !text && !run.draft && localCount < run.attemptLimit &&
            <details key={profile.id} className="text-sm leading-6">
              <summary className="cursor-pointer font-bold">إعداد اقتراح محلي للمرحلة</summary>
              <p className="my-2 max-h-44 overflow-y-auto whitespace-pre-wrap break-words" dir="auto">{stagePrompt(run)}</p>
              <label>النموذج المحلي
                <select className={field} value={model} onChange={event => setModel(event.target.value)}>
                  {localModels.map(value => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
              <button type="button" className={primary + ' mt-2'} disabled={!model} onClick={() => void generateStage()}>توليد مخرج للمراجعة</button>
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
        {run.phase !== 'done' && run.phase !== 'cancelled' && <div className="flex flex-wrap gap-2">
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
