import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { ApiError, apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { reviewedNoticeRuleSchema, taskAutomationRuleSchema, type taskAutomationDraftRuleSchema } from '../../shared/automationSimulation';
import { taskAutomationExecutionResult, taskAutomationPublicationSchema, taskAutomationPublicationsSchema, type ReviewedTaskTarget, type TaskAutomationPublication } from '../../shared/taskAutomationRuntime';
import { TaskAutomationRuleDisplay, taskAutomationEventLabel } from './TaskAutomationRuleDisplay';

type Rule = z.infer<typeof taskAutomationDraftRuleSchema>;
type Job = {
  id: string; publicationId: string; draftId: string; ruleRevision: number; taskId: string; stationId: string;
  occurredAt: string; event: Rule['event']; taskVersion?: number; sourceEventId?: number; dueDate?: string;
  attempts: number; nextAttemptAt: string; completedAt?: string; result?: z.infer<typeof taskAutomationExecutionResult>; notifications?: number;
};
type Snapshot = { reviewedRunsEnabled?: boolean; scope: string; version: number; publications: TaskAutomationPublication[]; pending: Job[]; recent: Job[] };
type SelectedRule = { draftId: string; revision: number; rule: Rule };
type PublishReview = { action: 'publish'; expectedVersion: number; scope: string; requestId: string; draftId: string; revision: number; activeHours: number; confirmed: true; rule: Rule };
type DisableReview = { action: 'disable'; expectedVersion: number; scope: string; publicationId: string; confirmed: true; publication: TaskAutomationPublication };
type OnceReview = Omit<PublishReview, 'action' | 'activeHours'> & ReviewedTaskTarget & { action: 'run-once'; title: string };
type Review = PublishReview | DisableReview | OnceReview;

const taskAutomationBase = '/api/v1/task-automation';
const input = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900';
const secondary = 'min-h-11 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const primary = 'min-h-11 rounded-lg bg-blue-600 px-3 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50';
const timestamp = new Intl.DateTimeFormat('ar', { dateStyle: 'short', timeStyle: 'short' });
const runResultLabel = {
  completed: 'اكتمل التنفيذ', 'already-delivered': 'الإشعار مسجّل مسبقًا', disabled: 'أُوقفت القاعدة قبل التنفيذ',
  'outdated-task': 'تغيّرت المهمة قبل التنفيذ', 'rule-not-matched': 'لم تعد شروط القاعدة منطبقة',
  'recipient-unavailable': 'تعذّر تحديد مستلم متاح', 'retry-limit': 'انتهت محاولات إعادة الإرسال',
} satisfies Record<z.infer<typeof taskAutomationExecutionResult>, string>;
const jobSchema = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{64}$/), publicationId: z.uuid(), draftId: z.uuid(), ruleRevision: z.int().positive(),
  taskId: z.string().min(1).max(200), stationId: z.string().min(1).max(200), occurredAt: z.iso.datetime(),
  event: z.enum(['task.deadline_passed', 'task.blocked']), taskVersion: z.int().positive().optional(),
  sourceEventId: z.int().positive().optional(), dueDate: z.string().max(70).optional(),
  attempts: z.int().min(0).max(3), nextAttemptAt: z.iso.datetime(),
});
const snapshotSchema = z.strictObject({
  reviewedRunsEnabled: z.boolean().optional(),
  scope: z.string().regex(/^[a-f0-9]{64}$/), version: z.int().nonnegative(),
  publications: taskAutomationPublicationsSchema,
  pending: z.array(jobSchema),
  recent: z.array(jobSchema.extend({ completedAt: z.iso.datetime(), result: taskAutomationExecutionResult, notifications: z.int().nonnegative() })),
});
const resultSchema = z.strictObject({ version: z.int().nonnegative(), publication: taskAutomationPublicationSchema });

export function TaskAutomationPublicationPanel({ dbId, userId, stationId, departmentId, selected, completed, disabled = false, onReviewChange }: {
  dbId: string; userId: string; stationId: string | null; departmentId: string | null;
  selected?: SelectedRule; completed?: ReviewedTaskTarget; disabled?: boolean; onReviewChange?: (open: boolean) => void;
}) {
  useLiveData(['tasks']);
  const tasks = apiService.getTasks();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [review, setReview] = useState<Review>();
  const [historyLimit, setHistoryLimit] = useState(20);
  const simulationOnly = !!selected && !taskAutomationRuleSchema.safeParse(selected.rule).success;
  const eligible = snapshot?.reviewedRunsEnabled && reviewedNoticeRuleSchema.safeParse(selected?.rule).success;
  const target = completed && eligible ? tasks.find(item => item.id === completed.taskId) : undefined;
  const approved = completed && snapshot?.publications.some(item => item.reviewed?.cursor === completed.cursor);
  const changedSelection = review && review.action !== 'disable' &&
    (review.draftId !== selected?.draftId || review.revision !== selected.revision ||
      (review.action === 'publish' ? simulationOnly : review.cursor !== completed?.cursor || !target || target.title !== review.title));
  const [activeHours, setActiveHours] = useState(24);
  const loadingRef = useRef(false);
  const currentRef = useRef<Snapshot | undefined>(undefined);
  const requestRef = useRef<Review | undefined>(undefined);
  const controlRef = useRef<AbortController | undefined>(undefined);

  const identityMatches = () => {
    const current = apiService.getCurrentUser();
    return dataStore.workspaceDatabase(userId) === dbId && current.id === userId &&
      (current.stationId ?? null) === stationId && (current.departmentId ?? null) === departmentId;
  };

  async function readSnapshot(signal?: AbortSignal): Promise<Snapshot> {
    const reply = await apiFetch<{ data: unknown }>(taskAutomationBase, { cache: 'no-store', signal });
    const parsed = snapshotSchema.safeParse(reply.data);
    if (!parsed.success) throw new Error('لم تطابق حالة الأتمتة العقد المتوقع؛ أخفينا البيانات حتى إعادة الفحص.');
    if (!identityMatches()) throw new ApiError(409, 'تغيّر الحساب أو المحطة أو القسم؛ أعد فتح إعدادات الأتمتة.', 'AUTOMATION_SCOPE_CHANGED');
    const next = parsed.data;
    if (next.publications.some(item => item.ownerId !== userId || item.stationId !== stationId || item.departmentId !== departmentId)) {
      throw new Error('لم تطابق القواعد نطاق الحساب الحالي؛ أخفينا القائمة.');
    }
    const ids = new Set(next.publications.map(item => item.id));
    if ([...next.pending, ...next.recent].some(item => !ids.has(item.publicationId))) {
      throw new Error('تعذّر ربط بعض عناصر الطابور بقاعدة مرئية في نطاقك.');
    }
    return next;
  }

  async function refresh() {
    if (loadingRef.current || !identityMatches()) return;
    const control = new AbortController();
    controlRef.current = control;
    loadingRef.current = true;
    setLoading(true);
    setError('');
    try {
      const next = await readSnapshot(control.signal);
      if (control.signal.aborted) return;
      const previous = currentRef.current;
      currentRef.current = next;
      setSnapshot(next);
      if (previous && previous.scope !== next.scope) {
        requestRef.current = undefined;
        setReview(undefined);
        onReviewChange?.(false);
        setNotice('تغيّر الحساب أو المحطة أو القسم. أُغلقت المراجعة؛ راجع النطاق الحالي قبل إجراء جديد.');
      }
    } catch (failure) {
      if (!control.signal.aborted) {
        if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) {
          currentRef.current = undefined;
          requestRef.current = undefined;
          setSnapshot(undefined);
          setReview(undefined);
          onReviewChange?.(false);
          setError('لا تتوفر صلاحية إدارة الأتمتة ضمن حسابك أو محطتك الحالية.');
        } else setError(failure instanceof Error ? failure.message : 'تعذّر تحديث حالة الأتمتة.');
      }
    } finally {
      if (controlRef.current === control) controlRef.current = undefined;
      if (!control.signal.aborted) {
        loadingRef.current = false;
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15_000);
    return () => { window.clearInterval(timer); controlRef.current?.abort(); };
  // The panel is mounted only while the draft disclosure is open and is keyed to the identity scope.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbId, userId, stationId, departmentId]);

  async function freshForReview() {
    const previous = currentRef.current;
    if (!previous || loadingRef.current) throw new Error('انتظر اكتمال التحقق من حسابك ونطاق المحطة قبل فتح المراجعة.');
    const next = await readSnapshot();
    currentRef.current = next;
    setSnapshot(next);
    if (next.scope !== previous.scope) {
      requestRef.current = undefined;
      setReview(undefined);
      onReviewChange?.(false);
      setNotice('تغيّر الحساب أو المحطة أو القسم. أُغلقت المراجعة؛ أعد فحص الحالة ثم افتح مراجعة جديدة.');
      throw new Error('تغيّر نطاق الاعتماد. أُغلقت المراجعة القديمة.');
    }
    return next;
  }

  useEffect(() => {
    if (!changedSelection || busy) return;
    requestRef.current = undefined;
    setReview(undefined);
    onReviewChange?.(false);
    setNotice('تغيّرت المسودة أو النسخة المختارة. افتح مراجعة جديدة قبل النشر.');
  }, [changedSelection, busy, onReviewChange]);

  async function beginPublish(once = false) {
    if (!selected || (once ? !target || !completed || approved : simulationOnly) || disabled || !identityMatches()) return;
    setLoading(true);
    setError('');
    try {
      const fresh = await freshForReview();
      if (!globalThis.crypto?.randomUUID) throw new Error('افتح مدار عبر اتصال آمن لبدء مراجعة نشر جديدة.');
      const base = { scope: fresh.scope, expectedVersion: fresh.version, requestId: crypto.randomUUID(),
        draftId: selected.draftId, revision: selected.revision, confirmed: true as const, rule: selected.rule };
      if (once && (!fresh.reviewedRunsEnabled || fresh.publications.some(item => item.reviewed?.cursor === completed?.cursor))) {
        throw new Error('لم تعد هذه المحاكاة متاحة للاعتماد. راجع سجل التنفيذ.');
      }
      const pending: PublishReview | OnceReview = once
        ? { ...base, ...completed!, action: 'run-once', title: target!.title }
        : { ...base, action: 'publish', activeHours };
      requestRef.current = pending;
      setReview(pending);
      onReviewChange?.(true);
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'تعذّر فتح مراجعة النشر.'); }
    finally { setLoading(false); }
  }

  async function beginDisable(publicationId: string) {
    if (disabled || !identityMatches()) return;
    setLoading(true);
    setError('');
    try {
      const fresh = await freshForReview();
      const publication = fresh.publications.find(item => item.id === publicationId);
      if (!publication || publication.disabledAt || Date.parse(publication.expiresAt) <= Date.now()) {
        throw new Error('لم تعد القاعدة نشطة. حدّث حالة النشر قبل إجراء جديد.');
      }
      const pending: DisableReview = { action: 'disable', scope: fresh.scope, expectedVersion: fresh.version,
        publicationId: publication.id, confirmed: true, publication };
      requestRef.current = pending;
      setReview(pending);
      onReviewChange?.(true);
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'تعذّر فتح مراجعة الإيقاف.'); }
    finally { setLoading(false); }
  }

  function cancelReview() {
    requestRef.current = undefined;
    setReview(undefined);
    setError('');
    setNotice('');
    onReviewChange?.(false);
  }

  async function applyReview() {
    const current = requestRef.current;
    if (!current || changedSelection || busy || disabled) return;
    if (!identityMatches() || current.scope !== currentRef.current?.scope) {
      cancelReview();
      setError('تغيّر الحساب أو نطاقه منذ المراجعة. أعد فحص الحالة قبل اعتماد إجراء جديد.');
      return void refresh();
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const base = { action: current.action, scope: current.scope, expectedVersion: current.expectedVersion, confirmed: true };
      const command = current.action === 'disable' ? { ...base, publicationId: current.publicationId }
        : { ...base, requestId: current.requestId, draftId: current.draftId, revision: current.revision,
          ...(current.action === 'publish' ? { activeHours: current.activeHours }
            : { taskId: current.taskId, branch: current.branch, cursor: current.cursor }) };
      const reply = await apiFetch<{ data: unknown }>(taskAutomationBase, { method: 'PUT', json: command, cache: 'no-store' });
      const parsed = resultSchema.safeParse(reply.data);
      if (!parsed.success) throw new Error('أرسل الخادم ردًا لا يمكن التحقق منه.');
      const { version, publication } = parsed.data;
      const matches = (item: TaskAutomationPublication) => current.action === 'disable'
        ? item.id === current.publicationId && item.disabledAt !== null
        : item.id === current.requestId && item.draftId === current.draftId && item.revision === current.revision && item.disabledAt === null &&
          (current.action === 'publish' ? !item.reviewed : item.reviewed?.cursor === current.cursor &&
            item.reviewed.taskId === current.taskId && item.reviewed.branch === current.branch);
      const valid = matches(publication);
      if (!valid || version < current.expectedVersion) throw new Error('لم يطابق رد الخادم الإجراء المطلوب.');
      const fresh = await readSnapshot();
      if (fresh.scope !== current.scope) throw new ApiError(409, 'تغيّر نطاق الحساب بعد الإجراء. أعد فتح الحالة للتحقق.', 'AUTOMATION_SCOPE_CHANGED');
      const confirmed = fresh.publications.find(item => item.id === publication.id);
      if (!confirmed || !matches(confirmed)) throw new Error('أُرسل الأمر لكن تعذّر تأكيد حالته في القراءة الجديدة.');
      currentRef.current = fresh;
      setSnapshot(fresh);
      const result = current.action === 'run-once' ? 'اعتُمد التنفيذ لمرة واحدة. راقب النتيجة في سجل الأتمتة.'
        : current.action === 'publish'
        ? 'نُشر الإصدار ضمن نطاق حسابك حتى ' + timestamp.format(new Date(confirmed.expiresAt)) + '.'
        : 'أُوقف الإصدار المحدد.';
      cancelReview();
      setNotice(result);
    } catch (failure) {
      if (failure instanceof ApiError && (failure.status === 409 || failure.status === 401 || failure.status === 403)) {
        cancelReview();
        if (failure.status === 401 || failure.status === 403) {
          currentRef.current = undefined;
          setSnapshot(undefined);
        }
        setError(failure.status === 409 ? 'تغيّرت الحالة أو النطاق. أُغلقت المراجعة؛ أعد الفحص ثم راجع الإجراء.' : 'لم تعد صلاحية اعتماد الأتمتة متاحة لهذا الحساب أو نطاقه.');
        void refresh();
      } else setNotice('النتيجة قيد التحقق. أعد المحاولة بنفس الطلب أو حدّث الحالة قبل بدء مراجعة جديدة.');
    } finally { setBusy(false); }
  }

  return <section aria-label="نشر قواعد الأتمتة ومراجعة الطابور" className="grid min-w-0 gap-3 border-t border-slate-200 pt-4">
    <header className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 className="text-sm font-bold text-slate-900">نشر القواعد ومراجعة الطابور</h3>
        <p className="mt-1 max-w-3xl text-xs leading-relaxed text-slate-600">
          تعرض هذه اللوحة الإصدارات المملوكة لحسابك ضمن محطتك وقسمك الحاليين. النشر والإيقاف يطلبان مراجعة مستقلة؛ لا تُنشر المسودة تلقائيًا.
        </p>
      </div>
      <button type="button" className={secondary} disabled={loading || busy || disabled} onClick={() => void refresh()}>
        {loading ? 'جارٍ التحقق من النطاق…' : 'تحديث حالة القواعد والطابور'}
      </button>
    </header>
    {loading && !snapshot && <p role="status" className="text-sm text-slate-700">جارٍ التحقق من الحساب والمحطة والقسم…</p>}
    {error && <div className="flex flex-wrap items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900" role="alert">
      <span>{error}</span>
      <button type="button" className={secondary} disabled={loading || busy || disabled} onClick={() => void refresh()}>إعادة الفحص</button>
    </div>}
    {notice && <p role="status" className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">{notice}</p>}
    {snapshot && <>
      {eligible && !approved && <div className="grid justify-items-start gap-2 text-sm">
        {target ? <button type="button" className={primary} disabled={disabled || loading || busy || !!review}
          onClick={() => void beginPublish(true)}>مراجعة التنفيذ لمرة واحدة</button>
          : <p>أكمل محاكاة الفرع لمهمة متأخرة لإتاحة مراجعة التنبيهات الداخلية.</p>}
      </div>}
      {simulationOnly && !eligible && <p className="text-sm font-semibold text-blue-800">هذا الإصدار للمحاكاة فقط. لا يمكن نشر الفروع أو طلبات الموافقة أو حدث المراجعة.</p>}
      {selected && !simulationOnly && <div className="grid min-w-0 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end">
        <div className="min-w-0"><p className="text-sm font-bold text-slate-900">مراجعة نشر المسودة المحددة</p>
          <p className="mt-1 break-words text-xs text-slate-700">{taskAutomationEventLabel(selected.rule.event)} · الإصدار {selected.revision}</p></div>
        <label className="grid min-w-0 gap-1 text-xs font-semibold text-slate-800">مدة التفعيل
          <select className={input} value={activeHours} disabled={disabled || loading || !!review} onChange={event => setActiveHours(Number(event.target.value))}>
            {[1, 6, 24, 72, 168, 720].map(hours => <option key={hours} value={hours}>{hours < 24 ? `${hours} ساعة` : hours < 168 && hours % 24 === 0 ? `${hours / 24} أيام` : hours === 168 ? '7 أيام' : hours === 720 ? '30 يومًا' : `${hours} ساعة`}</option>)}
          </select>
        </label>
        <button type="button" className={primary} disabled={disabled || loading || busy || !!review} onClick={() => void beginPublish()}>مراجعة نشر الإصدار {selected.revision}</button>
      </div>}
      {review && !changedSelection && <section aria-label="مراجعة إجراء أتمتة المهام" className="grid min-w-0 gap-3 rounded-lg border border-blue-200 bg-blue-50/50 p-3">
        <h4 className="text-sm font-bold text-slate-900">{review.action === 'run-once' ? 'مراجعة التنبيهات الداخلية'
          : review.action === 'publish' ? 'مراجعة نشر القاعدة' : 'مراجعة إيقاف القاعدة'}</h4>
        {review.action === 'run-once' ? <>
          <p className="break-words text-sm font-bold">{review.title} · الإصدار {review.revision} · {review.branch === 'then' ? 'المسار الأساسي' : 'المسار البديل'}</p>
          <ol className="list-decimal ps-5 text-sm">{(review.branch === 'then' ? review.rule.actions : review.rule.otherwiseActions!).map(action =>
            <li key={action}>{action === 'assignee_reminder' ? 'تذكير المكلّف' : 'رفع تنبيه إلى القسم'}</li>)}</ol>
          <p className="text-sm">تُعتمد تنبيهات داخلية لهذه المهمة وحدها لمدة عشر دقائق. يتلقى كل مستلم مخوّل تنبيهًا واحدًا دون نشر قاعدة متكررة.</p>
        </> : <>
        <p className="text-sm text-slate-800">{review.action === 'publish'
          ? `سينشر الإصدار ${review.revision} لمدة ${review.activeHours} ساعة ضمن حسابك ومحطتك وقسمك الحاليين.`
          : `سيوقف الإصدار ${review.publication.revision} من ${taskAutomationEventLabel(review.publication.rule.event)} ضمن حسابك ومحطتك وقسمك الحاليين.`}</p>
        <div className="rounded-lg border border-slate-200 bg-white p-3"><TaskAutomationRuleDisplay rule={review.action === 'publish' ? review.rule : review.publication.rule} /></div>
        <p className="text-xs leading-relaxed text-slate-700">{review.action === 'publish'
          ? 'سيصبح الإصدار نشطًا حتى الموعد المعروض بعد التأكيد. وقد يتوقف الإصدار النشط السابق للمسودة نفسها.'
          : 'لن تُجدول محاولات جديدة لهذا الإصدار بعد تأكيد الإيقاف؛ تُعرض المهام الموجودة في الطابور أدناه للتحقق.'}</p>
        </>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primary} disabled={busy || disabled} onClick={() => void applyReview()}>{busy ? 'جارٍ تأكيد الإجراء…'
            : review.action === 'run-once' ? 'تأكيد التنبيهات الداخلية' : review.action === 'publish' ? 'تأكيد نشر الإصدار' : 'تأكيد إيقاف الإصدار'}</button>
          <button type="button" className={secondary} disabled={busy} onClick={cancelReview}>إلغاء المراجعة</button>
        </div>
      </section>}
      <section aria-label="الإصدارات المنشورة" className="grid min-w-0 gap-2">
        <h4 className="text-sm font-bold text-slate-900">الإصدارات المنشورة</h4>
        {!snapshot.publications.length ? <p className="text-sm text-slate-600">لا توجد إصدارات محفوظة ضمن نطاق حسابك الحالي.</p> : <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
          {[...snapshot.publications].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).map(publication => {
            const waiting = snapshot.pending.some(job => job.publicationId === publication.id);
            const active = !publication.disabledAt && Date.parse(publication.expiresAt) > Date.now() && (!publication.reviewed || waiting);
            return <li key={publication.id} data-publication-id={publication.id} className="flex min-w-0 flex-wrap items-start justify-between gap-3 p-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-sm"><strong>{taskAutomationEventLabel(publication.rule.event)} · الإصدار {publication.revision}</strong>
                  <span className={active ? 'rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-800' : 'rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700'}>
                    {publication.reviewed ? active ? 'بانتظار التنفيذ لمرة واحدة' : 'اعتماد لمرة واحدة' :
                      active ? 'نشطة' : publication.disabledAt ? 'موقوفة' : 'انتهى التفعيل'}
                  </span></div>
                <p className="mt-1 text-xs text-slate-600">{publication.reviewed ? 'اعتُمدت ' : 'نُشرت '}{timestamp.format(new Date(publication.publishedAt))} · تنتهي {timestamp.format(new Date(publication.expiresAt))}</p>
                <div className="mt-2"><TaskAutomationRuleDisplay rule={publication.rule} /></div>
              </div>
              {active && <button type="button" className={secondary} disabled={busy || loading || disabled || !!review} onClick={() => void beginDisable(publication.id)}>مراجعة إيقاف هذا الإصدار</button>}
            </li>;
          })}
        </ul>}
      </section>
      <div className="grid min-w-0 gap-3 lg:grid-cols-2">
        <section aria-label="مهام بانتظار قاعدة الأتمتة" className="min-w-0 rounded-lg border border-slate-200 p-3">
          <h4 className="text-sm font-bold text-slate-900">قيد الانتظار ({snapshot.pending.length.toLocaleString('ar')})</h4>
          {!snapshot.pending.length ? <p className="mt-2 text-sm text-slate-600">لا توجد محاولات تنتظر التنفيذ لهذا النطاق.</p> : <ul className="mt-2 divide-y divide-slate-200">
            {snapshot.pending.map(job => {
              const task = tasks.find(item => item.id === job.taskId);
              return <li key={job.id} className="py-2 text-sm"><strong>{task?.title || 'مهمة غير ظاهرة في قائمة حسابك'}</strong>
                <p className="mt-1 text-xs text-slate-600">{taskAutomationEventLabel(job.event)} · الإصدار {job.ruleRevision} · {job.attempts ? `إعادة المحاولة ${job.attempts + 1} من 3` : 'بانتظار المحاولة الأولى'} · الموعد {timestamp.format(new Date(job.nextAttemptAt))}</p>
              </li>;
            })}
          </ul>}
        </section>
        <section aria-label="نتائج تنفيذ قواعد الأتمتة" className="min-w-0 rounded-lg border border-slate-200 p-3">
          <h4 className="text-sm font-bold text-slate-900">النتائج الأخيرة ({snapshot.recent.length.toLocaleString('ar')})</h4>
          {!snapshot.recent.length ? <p className="mt-2 text-sm text-slate-600">لا توجد نتائج تنفيذ حديثة لهذا النطاق.</p> : <ul className="mt-2 divide-y divide-slate-200">
            {snapshot.recent.slice(0, historyLimit).map(job => {
              const reviewed = snapshot.publications.find(item => item.id === job.publicationId)?.reviewed;
              const task = tasks.find(item => item.id === job.taskId);
              return <li key={job.id} className="py-2 text-sm"><strong>{task?.title || 'مهمة غير ظاهرة في قائمة حسابك'}</strong>
                <p className="mt-1 text-xs text-slate-600">{taskAutomationEventLabel(job.event)} · الإصدار {job.ruleRevision} · {reviewed &&
                  (reviewed.branch === 'then' ? 'المسار الأساسي · ' : 'المسار البديل · ')}{job.result ? runResultLabel[job.result] : 'النتيجة غير متاحة'} · {timestamp.format(new Date(job.completedAt || job.occurredAt))} · إشعارات {job.notifications ?? 0}</p>
              </li>;
            })}
          </ul>}
          {snapshot.recent.length > historyLimit && <button type="button" className={secondary}
            onClick={() => setHistoryLimit(size => size + 20)}>عرض نتائج أقدم</button>}
        </section>
      </div>
    </>}
  </section>;
}
