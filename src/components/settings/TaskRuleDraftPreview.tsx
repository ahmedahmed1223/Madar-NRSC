import { useEffect, useState } from 'react';
import type { z } from 'zod';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { ApiError, apiFetch } from '../../services/http';
import type { TaskAutomationPreview, taskAutomationRuleSchema } from '../../shared/automationSimulation';
import { TaskRuleDraftCreate } from './TaskRuleDraftCreate';

type Rule = z.infer<typeof taskAutomationRuleSchema>;
type DraftSummary = { draftId: string; event: Rule['event']; revision: number; updatedAt: string };
type SavedVersion = { revision: number; createdAt: string; rule: Rule; operation: 'save' | 'restore'; fromRevision?: number };
const endpoint = '/api/v1/task-rule-drafts';
const title = 'معاينة مسودات قواعد المهام';
const input = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900';
const actionLabel: Record<Rule['actions'][number], string> = {
  assignee_reminder: 'تذكير المكلّف',
  department_escalation: 'رفع تنبيه إلى القسم',
};
const eventLabel: Record<Rule['event'], string> = {
  'task.deadline_passed': 'تجاوز موعد المهمة',
  'task.blocked': 'تعطّل المهمة',
};
const statusLabel = { TODO: 'جديدة', IN_PROGRESS: 'قيد التنفيذ', IN_REVIEW: 'قيد المراجعة', BLOCKED: 'متعثّرة' };
const blockedText: Record<Extract<TaskAutomationPreview, { status: 'blocked' }>['reason'], string> = {
  forbidden: 'هذه المهمة غير متاحة للمعاينة.',
  invalid_rule: 'تعذّر قراءة هذه النسخة من القاعدة.',
  invalid_event: 'تعذّر التحقق من وقت المعاينة.',
  event_mismatch: 'الحدث لا يطابق القاعدة.',
  task_closed: 'المهمة مغلقة.',
  task_not_blocked: 'المهمة ليست متعثّرة.',
  deadline_unavailable: 'لا يوجد موعد تسليم صالح لهذه المهمة.',
  deadline_not_reached: 'لم يحِن موعد تسليم المهمة بعد.',
  assignee_missing: 'المهمة غير مسندة إلى مكلّف.',
  department_missing: 'لم يُحدّد قسم للمهمة.',
  condition_not_met: 'أحد شروط القاعدة غير متحقق.',
};
const timestamp = new Intl.DateTimeFormat('ar', { dateStyle: 'short', timeStyle: 'short' });

export function TaskRuleDraftPreview() {
  const [open, setOpen] = useState(false);
  return <details className="rounded-lg border border-slate-200" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="min-h-11 cursor-pointer px-3 py-2 text-sm font-bold text-slate-900">{title}</summary>
    {open && <PrivateDrafts />}
  </details>;
}

function PrivateDrafts() {
  useLiveData(['tasks']);
  const tasks = apiService.getTasks();
  const [items, setItems] = useState<DraftSummary[]>();
  const [listReload, setListReload] = useState(0);
  const [draftId, setDraftId] = useState('');
  const [versions, setVersions] = useState<SavedVersion[]>();
  const [revision, setRevision] = useState(0);
  const [taskId, setTaskId] = useState('');
  const [preview, setPreview] = useState<TaskAutomationPreview>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const selected = versions?.find(version => version.revision === revision);
  const taskAvailable = tasks.some(task => task.id === taskId);

  function handleError(failure: unknown) {
    if (failure instanceof ApiError && (failure.status === 403 || failure.status === 401)) {
      setDenied(true);
      setItems(undefined);
      setVersions(undefined);
      setPreview(undefined);
      return;
    }
    setError(failure instanceof Error ? failure.message : 'تعذّر جلب بيانات المعاينة.');
  }

  useEffect(() => {
    const control = new AbortController();
    void apiFetch<{ items: DraftSummary[] }>(endpoint, { signal: control.signal })
      .then(value => { if (!control.signal.aborted) setItems(value.items); })
      .catch(failure => { if (!control.signal.aborted) handleError(failure); });
    return () => control.abort();
  }, [listReload]);

  useEffect(() => {
    if (!draftId) return;
    const control = new AbortController();
    void apiFetch<{ draftId: string; versions: SavedVersion[] }>(endpoint + '/' + encodeURIComponent(draftId), { signal: control.signal })
      .then(value => {
        if (control.signal.aborted || value.draftId !== draftId) return;
        const newestFirst = [...value.versions].sort((a, b) => b.revision - a.revision);
        setVersions(newestFirst);
        setRevision(newestFirst[0]?.revision ?? 0);
      }).catch(failure => { if (!control.signal.aborted) handleError(failure); });
    return () => control.abort();
  }, [draftId]);

  const simulate = async () => {
    if (!selected || !taskAvailable || pending) return;
    setPending(true);
    setPreview(undefined);
    setError('');
    try {
      const reply = await apiFetch<{ mode: 'preview'; executionEnabled: false; draftId: string; revision: number; taskId: string; result: TaskAutomationPreview }>(
        endpoint + '/' + encodeURIComponent(draftId) + '/preview',
        { method: 'POST', json: { taskId, revision } },
      );
      if (reply.mode !== 'preview' || reply.executionEnabled !== false || reply.draftId !== draftId || reply.revision !== revision || reply.taskId !== taskId) {
        throw new Error('لم تطابق نتيجة المعاينة المهمة والإصدار المحددين.');
      }
      setPreview(reply.result);
    } catch (failure) {
      handleError(failure);
    } finally { setPending(false); }
  };

  return <section aria-label={title} className="grid min-w-0 gap-3 border-t border-slate-200 px-3 py-3">
    {denied ? <p role="alert" className="text-sm text-rose-700">لم تعد مسودات القواعد متاحة لهذا الحساب.</p> : <>
      <p className="text-sm text-slate-700">مسودات خاصة بحسابك ومحطتك الحالية. المعاينة تحاكي ما كان سيحدث بناءً على حالة المهمة الآن؛ لا تفعّل القاعدة، ولا تعدّل مهمة، ولا ترسل إشعارًا.</p>
      {!items && !error && <p role="status" className="text-sm text-slate-700">جارٍ جلب مسوداتك المحفوظة…</p>}
      {items && !pending && <TaskRuleDraftCreate onCreated={id => {
        setDraftId(id); setVersions(undefined); setRevision(0); setPreview(undefined); setError('');
        setListReload(count => count + 1);
      }} />}
      {items?.length === 0 && <p className="text-sm text-slate-700">لا توجد مسودات محفوظة لهذا الحساب والمحطة.</p>}
      {!!items?.length && <label className="grid min-w-0 gap-1 text-sm">المسودة
        <select className={input} value={draftId} disabled={pending} onChange={event => {
          setDraftId(event.target.value); setVersions(undefined); setRevision(0); setPreview(undefined); setError('');
        }}>
          <option value="">اختر مسودة</option>
          {items.map((item, index) => <option key={item.draftId} value={item.draftId}>
            {index + 1}. {eventLabel[item.event]} · آخر إصدار {item.revision} · {timestamp.format(new Date(item.updatedAt))}
          </option>)}
        </select>
      </label>}
      {draftId && !versions && !error && <p role="status" className="text-sm text-slate-700">جارٍ جلب الإصدارات المحفوظة…</p>}
      {!!versions?.length && <label className="grid min-w-0 gap-1 text-sm">الإصدار المحفوظ
        <select className={input} value={revision} disabled={pending} onChange={event => {
          setRevision(Number(event.target.value)); setPreview(undefined); setError('');
        }}>
          {versions.map(version => <option key={version.revision} value={version.revision}>الإصدار {version.revision} · {timestamp.format(new Date(version.createdAt))}
            {version.operation === 'restore' ? ' · مستعاد من الإصدار ' + version.fromRevision : ''}</option>)}
        </select>
      </label>}
      {selected && <>
        <dl className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
          <div><dt className="font-bold">الحدث</dt><dd>{eventLabel[selected.rule.event]}</dd></div>
          <div><dt className="font-bold">الشروط</dt><dd>{selected.rule.conditions.length ? <ol className="list-decimal ps-5">
            {selected.rule.conditions.map((condition, index) => <li key={index}>{condition.kind === 'status_is'
              ? 'حالة المهمة: ' + statusLabel[condition.value] : 'تجاوز الموعد بالدقائق (على الأقل): ' + condition.value}</li>)}
          </ol> : 'بلا شروط إضافية'}</dd></div>
          <div><dt className="font-bold">الإجراءات المقترحة</dt><dd>{selected.rule.actions.map(action => actionLabel[action]).join('، ')}</dd></div>
        </dl>
        {tasks.length ? <label className="grid min-w-0 gap-1 text-sm">مهمة للمحاكاة
          <select className={input} value={taskAvailable ? taskId : ''} disabled={pending} onChange={event => {
            setTaskId(event.target.value); setPreview(undefined); setError('');
          }}>
            <option value="">اختر من المهام المتاحة لك</option>
            {tasks.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}
          </select>
        </label> : <p className="text-sm text-slate-700">لا توجد مهمة متاحة لك للاختبار الآن.</p>}
        <div>
          <button type="button" onClick={() => void simulate()} disabled={pending || !taskAvailable}
            className="min-h-11 rounded-lg border border-blue-600 px-3 text-sm font-bold text-blue-800 hover:bg-blue-50 disabled:opacity-50">
            {pending ? 'جارٍ تشغيل المعاينة…' : 'معاينة هذا الإصدار'}
          </button>
        </div>
      </>}
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {preview && taskAvailable && <div role="status" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-900">
        <p className="font-bold">نتيجة معاينة الإصدار {revision}</p>
        {preview.status === 'blocked' ? <p>لم تنطبق القاعدة: {blockedText[preview.reason]}
          {preview.reason === 'condition_not_met' && ' (الشرط ' + (preview.conditionIndex + 1) + ')'}</p>
          : <ul className="list-disc ps-5">{preview.effects.map(effect => <li key={effect.kind}>{effect.kind === 'assignee_reminder'
            ? 'كان التذكير سيُوجّه إلى المكلّف.' : 'كان التنبيه سيُرفع إلى القسم.'}</li>)}</ul>}
        <p className="mt-1 text-slate-700">لم يُنفّذ أي إجراء.</p>
      </div>}
    </>}
  </section>;
}
