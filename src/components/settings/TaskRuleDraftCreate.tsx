import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { taskAutomationRuleSchema } from '../../shared/automationSimulation';
import { ApiError, apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { confirmRuleDraftScope, requireRuleDraftScope, ruleDraftHeaders } from '../../services/taskRuleDraftScope';
import type { TaskRuleDraftScope } from '../../shared/taskRuleDraftScope';

const endpoint = '/api/v1/task-rule-drafts';
const ruleSchema = taskAutomationRuleSchema;
type Rule = z.infer<typeof ruleSchema>;
type Creation = { draftId: string; body: { requestId: string; expectedRevision: 0; rule: Rule } };
type Action = Rule['actions'][number];
type TaskStatus = 'TODO' | 'IN_PROGRESS' | 'IN_REVIEW' | 'BLOCKED';

const actions: readonly { code: Action; label: string }[] = [
  { code: 'assignee_reminder', label: 'تذكير المكلّف' },
  { code: 'department_escalation', label: 'تصعيد إلى القسم' },
];

const control = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:ring-2 focus-visible:ring-blue-600';
const secondary = 'min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-blue-700 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-60';

const definiteErrors: Record<string, string> = {
  INVALID_DRAFT: 'راجِع شروط المسودة والإجراءات المختارة.',
  DRAFT_CHANGED: 'لا يمكن حفظ هذه المسودة بهذه النسخة. أعد المحاولة.',
  DRAFT_LIMIT: 'وصلت إلى الحد المسموح للمسودات.',
  REQUEST_REUSED: 'تعذّر قبول طلب الحفظ. أعد المحاولة.',
};

function rejectedSave(error: ApiError): string {
  if (error.status === 401 || error.status === 403) return 'لا تتوفر لحسابك صلاحية حفظ المسودة الآن.';
  return definiteErrors[error.code ?? ''] || 'لم يقبل الخادم المسودة. راجِع الخيارات وأعد الحفظ.';
}

/** Creates private version-one drafts only; even an accepted save must explicitly say execution is disabled. */
export function TaskRuleDraftCreate({ onCreated, onScopeChanged, scope }: {
  onCreated: (draftId: string) => void; onScopeChanged: () => void; scope: TaskRuleDraftScope;
}) {
  const uid = useId();
  const disclosure = useRef<HTMLButtonElement>(null);
  const mountEpoch = useRef(0);
  const returnFocus = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const attempt = useRef<Creation | null>(null);
  const [open, setOpen] = useState(false);
  const [event, setEvent] = useState<Rule['event']>('task.deadline_passed');
  const [taskStatus, setTaskStatus] = useState<TaskStatus | ''>('');
  const [minutes, setMinutes] = useState('');
  const [selected, setSelected] = useState<Action[]>([]);
  const [pending, setPending] = useState(false);
  const [retryOnly, setRetryOnly] = useState(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const firstAction = useRef<HTMLInputElement>(null);

  useEffect(() => () => {
    mountEpoch.current++;
    controller.current?.abort();
  }, []);

  useEffect(() => {
    if (!open && returnFocus.current) {
      returnFocus.current = false;
      disclosure.current?.focus();
    }
  }, [open]);

  function resetForm() {
    setEvent('task.deadline_passed');
    setTaskStatus('');
    setMinutes('');
    setSelected([]);
  }

  function closeForm() {
    returnFocus.current = true;
    setOpen(false);
    setError('');
    resetForm();
  }

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (controller.current || dataStore.workspaceDatabase(scope.userId) !== scope.dbId) return;

    if (!attempt.current) {
      if (!selected.length) {
        setError('اختر إجراءً واحدًا على الأقل للمحاكاة.');
        firstAction.current?.focus();
        return;
      }
      const conditions: Rule['conditions'] = [];
      if (taskStatus && event === 'task.deadline_passed') conditions.push({ kind: 'status_is', value: taskStatus });
      if (minutes && event === 'task.deadline_passed') conditions.push({ kind: 'overdue_minutes_at_least', value: Number(minutes) });
      const parsed = ruleSchema.safeParse({ event, conditions, actions: selected });
      if (!parsed.success) {
        setError('أدخل عدد دقائق صحيحًا بين 1 و43,200، أو اتركه فارغًا.');
        return;
      }
      // The application runs on a secure origin. Do not generate predictable fallback identifiers.
      if (!globalThis.crypto?.randomUUID) {
        setError('افتح مدار عبر اتصال آمن لإنشاء المسودة.');
        return;
      }
      attempt.current = { draftId: crypto.randomUUID(), body: { requestId: crypto.randomUUID(), expectedRevision: 0, rule: parsed.data } };
    }
    const payload = attempt.current;
    const running = new AbortController();
    const mount = mountEpoch.current;
    controller.current = running;
    setPending(true);
    setError('');
    setConfirmation('');
    try {
      const response = await apiFetch<{ success?: boolean; executionEnabled?: boolean; draftId?: string; version?: { revision?: number }; scope: unknown }>(
        endpoint + '/' + encodeURIComponent(payload.draftId) + '/versions',
        { method: 'POST', json: payload.body, cache: 'no-store', signal: running.signal, headers: ruleDraftHeaders(scope) },
      );
      if (mountEpoch.current !== mount || dataStore.workspaceDatabase(scope.userId) !== scope.dbId) return;
      requireRuleDraftScope(response?.scope, scope, scope);
      if (response?.success !== true || response.executionEnabled !== false ||
          response.draftId !== payload.draftId || response.version?.revision !== 1) {
        setRetryOnly(true);
        setError('لم يصل تأكيد الحفظ. أعد المحاولة بالطلب نفسه لتجنّب تكرار المسودة.');
        return;
      }
      await confirmRuleDraftScope(scope, running.signal);
      if (mountEpoch.current !== mount || dataStore.workspaceDatabase(scope.userId) !== scope.dbId) return;
    } catch (cause) {
      if (mountEpoch.current !== mount) return;
      if (cause instanceof ApiError && cause.code === 'DRAFT_SCOPE_CHANGED') {
        attempt.current = null;
        onScopeChanged();
        return;
      }
      if (!retryOnly && cause instanceof ApiError && [400, 401, 403, 404, 409, 422].includes(cause.status)) {
        attempt.current = null;
        setError(rejectedSave(cause));
      } else {
        setRetryOnly(true);
        setError('تعذّر تأكيد الحفظ. أعد المحاولة بالطلب نفسه لتجنّب تكرار المسودة.');
      }
      return;
    } finally {
      if (controller.current === running) controller.current = null;
      if (mountEpoch.current === mount) setPending(false);
    }
    attempt.current = null;
    setRetryOnly(false);
    setConfirmation('حُفظت المسودة الخاصة. تبقى غير مفعّلة.');
    closeForm();
    onCreated(payload.draftId);
  }

  return (
    <section className="min-w-0 space-y-3" dir="rtl">
      <button type="button" ref={disclosure} aria-expanded={open} aria-controls={uid + '-form'}
        disabled={pending || retryOnly} className={secondary}
        onClick={() => {
          if (open) closeForm();
          else { setOpen(true); setConfirmation(''); }
        }}>
        إنشاء مسودة قاعدة
      </button>
      {confirmation && <p role="status" className="text-sm text-slate-700">{confirmation}</p>}
      <form id={uid + '-form'} hidden={!open} onSubmit={save} aria-busy={pending}
        className="space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
        <p className="max-w-prose text-sm leading-relaxed text-slate-700">
          تُحفظ المسودة في حسابك للمحاكاة فقط. لا يشغّل الحفظ أي إجراء أو يرسل تنبيهًا.
        </p>
        <fieldset disabled={pending || retryOnly} className="min-w-0 space-y-4 disabled:opacity-70">
          <legend className="sr-only">إعدادات المسودة</legend>
          <div className="grid min-w-0 gap-3 md:grid-cols-2">
            <label className="flex min-w-0 flex-col gap-1 text-sm font-semibold">
              الحدث
              <select className={control} value={event} onChange={e => { setEvent(e.target.value as Rule['event']); setError(''); }}>
                <option value="task.deadline_passed">تجاوز موعد المهمة</option>
                <option value="task.blocked">تعطّل المهمة</option>
              </select>
            </label>
            {event === 'task.deadline_passed' && (
              <>
                <label className="flex min-w-0 flex-col gap-1 text-sm font-semibold">
                  حالة المهمة (اختياري)
                  <select className={control} value={taskStatus} onChange={e => { setTaskStatus(e.target.value as TaskStatus | ''); setError(''); }}>
                    <option value="">أي حالة غير مغلقة</option>
                    <option value="TODO">لم تبدأ</option>
                    <option value="IN_PROGRESS">قيد العمل</option>
                    <option value="IN_REVIEW">قيد المراجعة</option>
                    <option value="BLOCKED">متعطلة</option>
                  </select>
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-sm font-semibold">
                  الحد الأدنى للتأخير بالدقائق (اختياري)
                  <input type="number" inputMode="numeric" value={minutes} className={control}
                    min={1} max={43200} step={1} onChange={e => { setMinutes(e.target.value); setError(''); }} />
                </label>
              </>
            )}
          </div>
          <fieldset className="min-w-0 border-t border-slate-200">
            <legend className="pe-2 text-sm font-semibold">الإجراءات في المحاكاة</legend>
            <div className="flex flex-wrap gap-x-5">
              {actions.map(({ code, label }, index) => (
                <label key={code} className="flex min-h-11 items-center gap-2 break-words text-sm">
                  <input ref={index === 0 ? firstAction : undefined} type="checkbox" checked={selected.includes(code)}
                    className="size-4 shrink-0 accent-blue-600 focus-visible:ring-2 focus-visible:ring-blue-600"
                    onChange={e => {
                      setSelected(current => e.target.checked ? [...current, code] : current.filter(action => action !== code));
                      setError('');
                    }} />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        </fieldset>
        {error && <p role="alert" className="max-w-prose text-sm font-semibold text-rose-800">{error}</p>}
        {pending && <p role="status" className="sr-only">جارٍ حفظ المسودة</p>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={pending}
            className="min-h-11 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-60">
            {pending ? 'جارٍ الحفظ…' : retryOnly ? 'إعادة محاولة الحفظ' : 'حفظ المسودة'}
          </button>
          {!retryOnly && <button type="button" disabled={pending} onClick={closeForm} className={secondary}>إغلاق النموذج</button>}
        </div>
      </form>
    </section>
  );
}
