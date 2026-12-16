import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { ApiError, apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { confirmRuleDraftScope, requireRuleDraftScope, ruleDraftHeaders, taskRuleDraftEndpoint as endpoint } from '../../services/taskRuleDraftScope';
import type { TaskRuleDraftScope } from '../../shared/taskRuleDraftScope';
import type { RehearsalDecision, RehearsalProgress, TaskAutomationPreview, taskAutomationDraftRuleSchema } from '../../shared/automationSimulation';

import { TaskRuleDraftCreate } from './TaskRuleDraftCreate';
import { TaskAutomationPublicationPanel } from './TaskAutomationPublicationPanel';
import { stationsOf } from '../../shared/stations';
import { TaskAutomationRuleDisplay, taskAutomationEventLabel } from './TaskAutomationRuleDisplay';
import { taskRuleOverlaps, type RulePreview } from '../../shared/taskRuleOverlaps';

type Rule = z.infer<typeof taskAutomationDraftRuleSchema>;
type DraftSummary = { draftId: string; event: Rule['event']; revision: number; updatedAt: string };
type SavedVersion = { revision: number; createdAt: string; rule: Rule; operation: 'save' | 'restore'; fromRevision?: number };
type Restoration = { expectedRevision: number; fromRevision: number; requestId: string };
const title = 'معاينة مسودات قواعد المهام';
const input = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900';
const blockedText: Record<Extract<TaskAutomationPreview, { status: 'blocked' }>['reason'], string> = {
  forbidden: 'هذه المهمة غير متاحة للمعاينة.',
  invalid_rule: 'تعذّر قراءة هذه النسخة من القاعدة.',
  invalid_event: 'تعذّر التحقق من وقت المعاينة.',
  event_mismatch: 'الحدث لا يطابق القاعدة.',
  task_closed: 'المهمة مغلقة.',
  task_not_in_review: 'المهمة ليست قيد المراجعة.',
  task_not_blocked: 'المهمة ليست متعثّرة.',
  deadline_unavailable: 'لا يوجد موعد تسليم صالح لهذه المهمة.',
  deadline_not_reached: 'لم يحِن موعد تسليم المهمة بعد.',
  assignee_missing: 'المهمة غير مسندة إلى مكلّف.',
  department_missing: 'لم يُحدّد قسم للمهمة.',
  condition_not_met: 'أحد شروط القاعدة غير متحقق.',
};
const timestamp = new Intl.DateTimeFormat('ar', { dateStyle: 'short', timeStyle: 'short' });
const secondary = 'min-h-11 rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const primary = 'min-h-11 rounded-lg bg-blue-600 px-3 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50';

const subscribeWorkspace = (notify: () => void) => dataStore.subscribe(event => {
  if (event.type === 'sync-status' || event.type === 'storage-warning' || event.type === 'server-revision') notify();
});
type Workspace = Pick<TaskRuleDraftScope, 'dbId' | 'userId' | 'stationId'> & { departmentId: string | null };

export function TaskRuleDraftPreview({ actorId, stationId, departmentId, canManageAutomation }: {
  actorId: string; stationId: string | null; departmentId: string | null; canManageAutomation: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const dbId = useSyncExternalStore(subscribeWorkspace, () => dataStore.workspaceDatabase(actorId), () => null);
  return <details className="rounded-lg border border-slate-200" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="min-h-11 cursor-pointer px-3 py-2 text-sm font-bold text-slate-900">{title}</summary>
    {open && (dbId ? <PrivateDrafts key={dbId + ':' + actorId + ':' + (stationId ?? '') + ':' + (departmentId ?? '') + ':' + epoch}
      dbId={dbId} userId={actorId} stationId={stationId} departmentId={departmentId} canManageAutomation={canManageAutomation}
      onReloadScope={() => setEpoch(value => value + 1)} /> :
      <p role="status" className="border-t border-slate-200 px-3 py-3 text-sm text-slate-700">جارٍ التحقق من مساحة العمل قبل عرض المسودات…</p>)}
  </details>;
}

function PrivateDrafts({ dbId, userId, stationId, departmentId, canManageAutomation, onReloadScope }: Workspace & {
  canManageAutomation: boolean; onReloadScope: () => void;
}) {
  useLiveData(['tasks']);
  const tasks = apiService.getTasks();
  const stations = stationsOf(apiService.getSettings());
  const [items, setItems] = useState<DraftSummary[]>();
  const [listReload, setListReload] = useState(0);
  const [draftId, setDraftId] = useState('');
  const [versions, setVersions] = useState<SavedVersion[]>();
  const [historyReload, setHistoryReload] = useState(0);
  const [revision, setRevision] = useState(0);
  const [taskId, setTaskId] = useState('');
  const [preview, setPreview] = useState<TaskAutomationPreview>();
  const [overlaps, setOverlaps] = useState<string[]>([]);
  useEffect(() => setOverlaps([]), [taskId, items, listReload]);
  const [progress, setProgress] = useState<RehearsalProgress>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const [scope, setScope] = useState<TaskRuleDraftScope>();
  const scopeRef = useRef<TaskRuleDraftScope | undefined>(undefined);
  const [scopeInvalid, setScopeInvalid] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [restoration, setRestoration] = useState<Restoration>();
  const [restoring, setRestoring] = useState(false);
  const [notice, setNotice] = useState('');
  const restoreController = useRef<AbortController | null>(null);
  const previewController = useRef<AbortController | null>(null);
  const compareHeading = useId();
  const restoreButton = useRef<HTMLButtonElement>(null);
  const latest = versions?.[0];
  const selected = versions?.find(version => version.revision === revision);
  const taskAvailable = tasks.some(task => task.id === taskId);
  const [editing, setEditing] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const locked = pending || compareOpen || editing;
  useEffect(() => () => {
    restoreController.current?.abort();
    previewController.current?.abort();
  }, []);
  useEffect(() => {
    if (!scope || scopeInvalid) return;
    let control: AbortController | undefined;
    const verify = () => {
      control?.abort();
      const current = new AbortController();
      control = current;
      void confirmRuleDraftScope(scope, current.signal).catch(failure => {
        if (!current.signal.aborted && failure instanceof ApiError) handleError(failure);
      });
    };
    window.addEventListener('focus', verify);
    return () => { window.removeEventListener('focus', verify); control?.abort(); };
  }, [scope, scopeInvalid]);

  function handleError(failure: unknown) {
    if (failure instanceof ApiError && failure.code === 'DRAFT_SCOPE_CHANGED') {
      restoreController.current?.abort();
      previewController.current?.abort();
      setScopeInvalid(true);
      setItems(undefined);
      setVersions(undefined);
      setPreview(undefined);
      setRestoration(undefined);
      return;
    }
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
    const prior = scopeRef.current;
    void apiFetch<{ items: DraftSummary[]; scope: unknown }>(endpoint, { signal: control.signal, cache: 'no-store',
      headers: prior && ruleDraftHeaders(prior) })
      .then(value => {
        if (control.signal.aborted) return;
        const checked = requireRuleDraftScope(value.scope, { dbId, userId, stationId }, prior);
        if (!prior) { scopeRef.current = checked; setScope(checked); }
        setItems(value.items);
      })
      .catch(failure => { if (!control.signal.aborted) handleError(failure); });
    return () => control.abort();
  }, [listReload, dbId, userId, stationId]);

  useEffect(() => {
    if (!draftId || !scope) return;
    const control = new AbortController();
    void apiFetch<{ draftId: string; versions: SavedVersion[]; scope: unknown }>(endpoint + '/' + encodeURIComponent(draftId), {
      signal: control.signal, cache: 'no-store', headers: ruleDraftHeaders(scope),
    })
      .then(value => {
        if (control.signal.aborted || value.draftId !== draftId) return;
        requireRuleDraftScope(value.scope, scope, scope);
        const newestFirst = [...value.versions].sort((a, b) => b.revision - a.revision);
        setVersions(newestFirst);
        setRevision(newestFirst[0]?.revision ?? 0);
      }).catch(failure => { if (!control.signal.aborted) handleError(failure); });
    return () => control.abort();
  }, [draftId, historyReload, scope]);

  function reloadHistory() {
    setVersions(undefined);
    setRevision(0);
    setListReload(count => count + 1);
    setHistoryReload(count => count + 1);
  }

  async function restore() {
    if (!scope || !compareOpen || !selected || !latest || selected.revision === latest.revision ||
      restoreController.current || dataStore.workspaceDatabase(userId) !== scope.dbId) return;
    if (!restoration && !globalThis.crypto?.randomUUID) {
      setError('افتح مدار عبر اتصال آمن لاستعادة المسودة.');
      return;
    }
    const body = restoration ?? {
      requestId: crypto.randomUUID(), expectedRevision: latest.revision, fromRevision: selected.revision,
    };
    const control = new AbortController();
    restoreController.current = control;
    setRestoration(body);
    setRestoring(true);
    setNotice('');
    setError('');
    try {
      const reply = await apiFetch<{ success: boolean; executionEnabled: boolean; draftId: string; version: SavedVersion; scope: unknown }>(
        endpoint + '/' + encodeURIComponent(draftId) + '/restore',
        { method: 'POST', json: body, cache: 'no-store', signal: control.signal, headers: ruleDraftHeaders(scope) },
      );
      if (control.signal.aborted || dataStore.workspaceDatabase(userId) !== scope.dbId) return;
      requireRuleDraftScope(reply.scope, scope, scope);
      if (reply.success !== true || reply.executionEnabled !== false || reply.draftId !== draftId ||
        reply.version?.operation !== 'restore' || reply.version.fromRevision !== body.fromRevision ||
        reply.version.revision !== body.expectedRevision + 1) {
        throw new Error('unconfirmed restoration');
      }
      await confirmRuleDraftScope(scope, control.signal);
      if (control.signal.aborted || dataStore.workspaceDatabase(userId) !== scope.dbId) return;
      setNotice('تمت الاستعادة في الإصدار ' + reply.version.revision + ' كمسودة غير مفعّلة.');
      setRestoration(undefined);
      setCompareOpen(false);
      reloadHistory();
    } catch (failure) {
      if (control.signal.aborted) return;
      if (failure instanceof ApiError && failure.status >= 400 && failure.status < 500) {
        setRestoration(undefined);
        setCompareOpen(false);
        if (failure.code === 'DRAFT_CHANGED') {
          setError('تغيّرت المسودة منذ فتح المقارنة. اختر النسخة مجددًا وراجعها قبل التأكيد.');
          reloadHistory();
        } else if (failure.status === 404) {
          setDraftId('');
          reloadHistory();
          setError('لم تعد هذه المسودة أو النسخة متاحة.');
        } else handleError(failure);
      } else {
        setError('لم يؤكَّد حفظ الاستعادة. أعد محاولة الطلب نفسه، أو أعد تحميل الإصدارات للتحقق.');
      }
    } finally {
      if (restoreController.current === control) restoreController.current = null;
      if (!control.signal.aborted) setRestoring(false);
    }
  }

  const compareDrafts = async () => {
    if (!scope || !items?.length || !taskAvailable || previewController.current || dataStore.workspaceDatabase(userId) !== scope.dbId) return;
    const control = new AbortController();
    previewController.current = control;
    setPending(true); setOverlaps([]); setError('');
    const results: RulePreview[] = [];
    try {
      for (const draft of items) {
        const reply = await apiFetch<{ mode: string; executionEnabled: boolean; scope: unknown; draftId: string; revision: number; taskId: string; taskVersion: number; result: TaskAutomationPreview }>(
          endpoint + '/' + encodeURIComponent(draft.draftId) + '/preview',
          { method: 'POST', json: { taskId, revision: draft.revision }, signal: control.signal, headers: ruleDraftHeaders(scope) });
        if (control.signal.aborted || dataStore.workspaceDatabase(userId) !== scope.dbId) return;
        requireRuleDraftScope(reply.scope, scope, scope);
        if (reply.mode !== 'preview' || reply.executionEnabled !== false || reply.taskId !== taskId || reply.revision !== draft.revision || reply.draftId !== draft.draftId)
          throw new Error('تغيّرت بيانات المعاينة. أعد المحاكاة.');
        results.push({ ...draft, result: reply.result, taskVersion: reply.taskVersion });
      }
      const duplicates = taskRuleOverlaps(results).map(row => {
        const reason = row.kind === 'assignee_reminder' ? 'تذكير المكلّف نفسه' : row.kind === 'department_escalation'
          ? 'تصعيد للقسم نفسه' : 'طلب موافقة للمهمة نفسها';
        return 'المسودة ' + row.number + ' (' + row.draftId.slice(0, 8) + ') · ' + taskAutomationEventLabel(row.event) +
          ' · ' + (row.branch === 'otherwise' ? 'الفرع البديل' : 'الفرع الأساسي') + ' · ' + reason + ' مع المسودات ' + row.others.join('، ');
      });
      setOverlaps(duplicates.length ? duplicates : ['لا توجد آثار متكررة للمهمة في المسودات المفحوصة.']);
    } catch (failure) { if (!control.signal.aborted) handleError(failure); }
    finally {
      if (previewController.current === control) previewController.current = null;
      if (!control.signal.aborted) setPending(false);
    }
  };

  const simulate = async (decision?: RehearsalDecision) => {
    if (decision && (!progress || !preview || locked || reviewing)) return;
    if (!scope || !selected || !taskAvailable || previewController.current || dataStore.workspaceDatabase(userId) !== scope.dbId) return;
    const control = new AbortController();
    previewController.current = control;
    setPending(true);
    setPreview(undefined);
    setError('');
    try {
      const reply = await apiFetch<{ mode: 'preview'; executionEnabled: false; draftId: string; revision: number; taskId: string;
        result: TaskAutomationPreview; progress?: RehearsalProgress; scope: unknown }>(
        endpoint + '/' + encodeURIComponent(draftId) + (decision ? '/rehearse' : '/preview'),
        { method: 'POST', json: { taskId, revision, ...(decision && { cursor: progress!.cursor, decision }) },
          signal: control.signal, headers: ruleDraftHeaders(scope) },
      );
      if (control.signal.aborted || dataStore.workspaceDatabase(userId) !== scope.dbId) return;
      requireRuleDraftScope(reply.scope, scope, scope);
      if (reply.mode !== 'preview' || reply.executionEnabled !== false || reply.draftId !== draftId || reply.revision !== revision || reply.taskId !== taskId) {
        throw new Error('لم تطابق نتيجة المعاينة المهمة والإصدار المحددين.');
      }
      setProgress(reply.progress);
      setPreview(reply.result);
    } catch (failure) {
      if (control.signal.aborted) return;
      if (decision && !(failure instanceof ApiError)) setError('تعذّر تأكيد الخطوة. أعد المعاينة للتحقق من تقدّم المحاكاة.');
      else handleError(failure);
    } finally {
      if (previewController.current === control) previewController.current = null;
      if (!control.signal.aborted) setPending(false);
    }
  };

  return <section aria-label={title} className="grid min-w-0 gap-3 border-t border-slate-200 px-3 py-3">
    {scopeInvalid ? <div className="grid justify-items-start gap-2">
      <p role="alert" className="text-sm text-rose-700">تغيّرت مساحة العمل. أُخفيت المسودات السابقة ولم تُعَد محاولة حفظها.</p>
      <button type="button" className={secondary} onClick={onReloadScope}>إعادة فتح المسودات</button>
    </div> : denied ? <p role="alert" className="text-sm text-rose-700">لم تعد مسودات القواعد متاحة لهذا الحساب.</p> : <>
      <p className="text-sm text-slate-700">مسودات خاصة بحسابك ومحطتك الحالية. المعاينة تحاكي ما كان سيحدث بناءً على حالة المهمة الآن؛ لا تفعّل القاعدة، ولا تعدّل مهمة، ولا ترسل إشعارًا.</p>
      {!items && !error && <p role="status" className="text-sm text-slate-700">جارٍ جلب مسوداتك المحفوظة…</p>}
      {items && scope && !pending && !compareOpen && !reviewing && <TaskRuleDraftCreate scope={scope} open={editing} setOpen={setEditing}
          source={latest && selected === latest ? { draftId, revision: latest.revision, rule: latest.rule } : undefined} onScopeChanged={() => handleError(new ApiError(409, '', 'DRAFT_SCOPE_CHANGED'))} onCreated={id => {
        setDraftId(id); setPreview(undefined); setError(''); setNotice('');
        reloadHistory();
      }} />}
      {items?.length === 0 && <p className="text-sm text-slate-700">لا توجد مسودات محفوظة لهذا الحساب والمحطة.</p>}
      {!!items?.length && <label className="grid min-w-0 gap-1 text-sm">المسودة
        <select className={input} value={draftId} disabled={locked} onChange={event => {
          setDraftId(event.target.value); setVersions(undefined); setRevision(0); setPreview(undefined); setError('');
          setNotice('');
        }}>
          <option value="">اختر مسودة</option>
          {items.map((item, index) => <option key={item.draftId} value={item.draftId}>
            {index + 1}. {taskAutomationEventLabel(item.event)} · آخر إصدار {item.revision} · {timestamp.format(new Date(item.updatedAt))}
          </option>)}
        </select>
      </label>}
      {draftId && !versions && !error && <p role="status" className="text-sm text-slate-700">جارٍ جلب الإصدارات المحفوظة…</p>}
      {!!versions?.length && <label className="grid min-w-0 gap-1 text-sm">الإصدار المحفوظ
        <select className={input} value={revision} disabled={locked} onChange={event => {
          setRevision(Number(event.target.value)); setPreview(undefined); setError('');
          setNotice('');
        }}>
          {versions.map(version => <option key={version.revision} value={version.revision}>الإصدار {version.revision} · {timestamp.format(new Date(version.createdAt))}
            {version.operation === 'restore' ? ' · مستعاد من الإصدار ' + version.fromRevision : ''}</option>)}
        </select>
      </label>}
      {selected && <>
        {!compareOpen && <div className="rounded-lg border border-slate-200 bg-slate-50 p-3"><TaskAutomationRuleDisplay rule={selected.rule} /></div>}
        {latest && latest.revision !== selected.revision && <div>
          <button ref={restoreButton} type="button" className={secondary} disabled={locked || reviewing}
            aria-expanded={compareOpen} onClick={() => {
              setError(''); setNotice(''); setPreview(undefined); setCompareOpen(true);
            }}>استعادة هذه النسخة كمسودة جديدة</button>
        </div>}
        {compareOpen && latest && <section aria-labelledby={compareHeading} className="grid min-w-0 gap-3 border-y border-slate-200 py-3 text-slate-900">
          <h3 id={compareHeading} className="text-sm font-bold">مقارنة النسختين قبل الاستعادة</h3>
          <p className="text-sm text-slate-700">تُنسخ إعدادات الإصدار المختار إلى إصدار جديد من المسودة، مع الاحتفاظ بالنسختين في السجل. لا تُفعَّل القاعدة ولا تُعدّل أي مهمة أو ترسل إشعارًا.</p>
          <div className="grid min-w-0 gap-3 md:grid-cols-2">
            <div className="min-w-0 border-s-2 border-slate-300 ps-3">
              <h4 className="mb-1 text-sm font-bold">الإصدار الحالي {latest.revision}</h4>
              <TaskAutomationRuleDisplay rule={latest.rule} />
            </div>
            <div className="min-w-0 border-s-2 border-blue-600 ps-3">
              <h4 className="mb-1 text-sm font-bold">الإصدار المختار {selected.revision}</h4>
              <TaskAutomationRuleDisplay rule={selected.rule} />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primary} disabled={restoring} onClick={() => void restore()}>
              {restoring ? 'جارٍ حفظ الاستعادة…' : restoration ? 'إعادة محاولة الاستعادة' : 'تأكيد الاستعادة'}
            </button>
            <button type="button" className={secondary} disabled={restoring} onClick={() => {
              setCompareOpen(false);
              setRestoration(undefined);
              setError('');
              if (restoration) reloadHistory();
              else requestAnimationFrame(() => restoreButton.current?.focus());
            }}>{restoration ? 'إعادة تحميل الإصدارات' : 'إلغاء'}</button>
          </div>
        </section>}
        {!compareOpen && (tasks.length ? <label className="grid min-w-0 gap-1 text-sm">مهمة للمحاكاة
          <select className={input} value={taskAvailable ? taskId : ''} disabled={locked} onChange={event => {
            setTaskId(event.target.value); setPreview(undefined); setError('');
          }}>
            <option value="">اختر من المهام المتاحة لك</option>
            {tasks.map(task => <option key={task.id} value={task.id}>{task.title}
              {task.stationId && task.stationId !== stationId && ' · ' + (stations.find(value => value.id === task.stationId)?.name ?? task.stationId)}
            </option>)}
          </select>
        </label> : <p className="text-sm text-slate-700">لا توجد مهمة متاحة لك للاختبار الآن.</p>)}
        {!compareOpen && <div>
          <button type="button" onClick={() => void simulate()} disabled={locked || reviewing || !taskAvailable}
            className="min-h-11 rounded-lg border border-blue-600 px-3 text-sm font-bold text-blue-800 hover:bg-blue-50 disabled:opacity-50">
            {pending ? 'جارٍ تشغيل المعاينة…' : 'معاينة هذا الإصدار'}
          </button>
        </div>}
      </>}
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {notice && <p role="status" className="text-sm text-slate-700">{notice}</p>}
      {canManageAutomation && stationId && <TaskAutomationPublicationPanel dbId={dbId} userId={userId} stationId={stationId}
        departmentId={departmentId} selected={selected ? { draftId, revision: selected.revision, rule: selected.rule } : undefined}
        completed={taskAvailable && preview?.status === 'matched' && preview.branch && progress?.status === 'completed'
          ? { taskId, branch: preview.branch, cursor: progress.cursor } : undefined}
        disabled={locked} onReviewChange={setReviewing} />}
      {!editing && taskAvailable && (items?.length || 0) > 1 && <button type="button" className={secondary} disabled={locked || pending}
        onClick={() => void compareDrafts()}>فحص تداخل آثار المسودات على المهمة ({items?.length})</button>}
      {!editing && taskAvailable && !!overlaps.length && <ul className="break-words text-sm" aria-label="نتائج مقارنة القواعد">
        {overlaps.map(text => <li key={text}>{text}</li>)}
      </ul>}
      {preview && !editing && taskAvailable && <div role="status" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-900">
        <p className="font-bold">نتيجة معاينة الإصدار {revision}</p>
        {preview.status === 'blocked' ? <p>لم تنطبق القاعدة: {blockedText[preview.reason]}
          {preview.reason === 'condition_not_met' && ' (الشرط ' + (preview.conditionIndex + 1) + ')'}</p>
          : <>
            {preview.branch === 'then' && <p>تحققت جميع الشروط. اختير المسار الأساسي.</p>}
            {preview.branch === 'otherwise' && preview.failedConditionIndex !== undefined &&
              <p>اختير المسار البديل لعدم تحقق الشرط {preview.failedConditionIndex + 1}.</p>}
            <ol className="list-decimal ps-5">{preview.effects.map((effect, index) => <li key={effect.kind}
              aria-current={progress && progress.step === index && progress.status !== 'rejected' ? 'step' : undefined}
              className="aria-[current=step]:font-bold">
              {effect.kind === 'request_approval' ? 'كان سيُطلب اعتماد بشري.'
                : effect.kind === 'assignee_reminder' ? 'كان التذكير سيُوجّه إلى المكلّف.' : 'كان التنبيه سيُرفع إلى القسم.'}
            </li>)}</ol>
            {progress && <div className="mt-3 grid gap-2 border-t border-slate-200 pt-3">
              <p>تُحفظ آخر 12 تجربة في مسودتك الخاصة. الموافقة هنا تجريبية فقط.</p>
              {(progress.status === 'completed' || progress.status === 'rejected') &&
                <button type="button" className={secondary} disabled={locked || reviewing}
                  onClick={() => void simulate('restart')}>إعادة المحاكاة من البداية</button>}
              {progress.status === 'completed' ? <p className="font-bold">اكتملت المحاكاة.</p>
                : progress.status === 'rejected' ? <p className="font-bold">توقفت المحاكاة بعد الرفض.</p>
                : <>
                  <p className="font-bold">الخطوة {progress.step + 1} من {preview.effects.length}</p>
                  <div className="flex flex-wrap gap-2">
                    {progress.status === 'awaiting_approval' ? <>
                      <button type="button" className={primary} disabled={locked || reviewing}
                        onClick={() => void simulate('approve')}>محاكاة الموافقة</button>
                      <button type="button" className={secondary} disabled={locked || reviewing}
                        onClick={() => void simulate('reject')}>محاكاة الرفض</button>
                    </> : <button type="button" className={primary} disabled={locked || reviewing}
                      onClick={() => void simulate('advance')}>محاكاة الخطوة التالية</button>}
                  </div>
                </>}
            </div>}
          </>}
        <p className="mt-1 text-slate-700">{progress?.status === 'completed'
          ? 'المحاكاة لا ترسل تنبيهات. راجع سجل الأتمتة عند اعتماد تنفيذ منفصل.' : 'لم يُنفّذ أي إجراء.'}</p>
      </div>}
    </>}
  </section>;
}
