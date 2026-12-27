import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { dataStore, type ReviewedBulkTask } from '../../services/dataStore';
import { withRequestDeadline } from '../../services/http';
import { TASK_STATUS_OPTIONS } from '../../services/taskBoard';
import type { EditorialTask, TaskStatus } from '../../types';

type Row = { id: string; draft?: ReviewedBulkTask; state: 'ready' | 'unchanged' | 'blocked' | 'saved' | 'unconfirmed'; reason?: string };
type Props = {
  userId: string; ids: readonly string[]; status: TaskStatus;
  readable: ReadonlyMap<string, string>;
  check: (task: EditorialTask) => string | Partial<EditorialTask> | null;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
};
const subscribe = (update: () => void) => dataStore.subscribe(update);
const labels = {
  ready: 'قابلة للمحاولة', unchanged: 'الحالة مطبقة أصلًا', blocked: 'لم ينفّذ',
  saved: 'تأكّد التحديث', unconfirmed: 'لم يؤكد الخادم التحديث',
};
const unavailable = (id: string): Row => ({ id, state: 'blocked', reason: 'المهمة غير متاحة لهذه المعاينة.' });

export function BulkStatusPreview({ userId, ids, status, readable, check, onClose, onBusyChange }: Props) {
  const scope = useSyncExternalStore(subscribe, () => dataStore.bulkTaskReviewScope(userId), () => null);
  const [initialScope] = useState(scope);
  const [expired, setExpired] = useState(false);
  const authority = !!scope && scope === initialScope && !expired;
  const latest = useRef({ readable, check });
  useLayoutEffect(() => { latest.current = { readable, check }; });
  const operation = useRef<AbortController | null>(null);
  const [retryConfirmation, setRetryConfirmation] = useState(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); return () => onBusyChange(false); }, [onBusyChange]);
  useLayoutEffect(() => {
    if (!authority) {
      setExpired(true);
      setBusy(false);
      onBusyChange(false);
    }
    // The first request may already have reached the server. Never schedule another
    // request when this panel unmounts or its actor/database scope changes.
    return () => operation.current?.abort();
  }, [authority, onBusyChange, scope]);
  useLayoutEffect(() => {
    // A separate signal supports StrictMode effect cleanup without reviving an obsolete request.
    if (!authority || ids.length > 20) return;
    const read = new AbortController();
    void withRequestDeadline(15_000, async signal => {
      const reviewed: Row[] = [];
      for (let i = 0; i < ids.length; i += 4) {
        // A transport can return after cancellation. Never start the next batch in that case.
        if (signal.aborted || dataStore.bulkTaskReviewScope(userId) !== scope) return null;
        reviewed.push(...await Promise.all(ids.slice(i, i + 4).map(async (id): Promise<Row> => {
          const draft = await dataStore.readBulkTaskReview(userId, id, signal);
          if (signal.aborted || !draft || latest.current.readable.get(id) !== draft.task.title) return unavailable(id);
          const patch = latest.current.check(draft.task);
          if (typeof patch === 'string') return { id, draft, state: 'blocked', reason: patch };
          return { id, draft, state: patch ? 'ready' : 'unchanged' };
        })));
      }
      return reviewed;
    }, read.signal).then(reviewed => {
      if (reviewed && !read.signal.aborted && dataStore.bulkTaskReviewScope(userId) === scope) setRows(reviewed);
    }, error => {
      if (!read.signal.aborted) setError(error?.name === 'TimeoutError'
        ? 'تعذّر إكمال المعاينة في الوقت المحدد.'
        : 'تعذّر الحصول على معاينة حديثة. حدّث القائمة ثم أعد المحاولة.');
    });
    return () => read.abort();
  }, [authority, ids, scope, userId]);

  // An old result's title is suppressed as soon as the task leaves the current authorized list.
  const visible = authority ? (rows ?? []).map(row => row.draft && readable.get(row.id) === row.draft.task.title ? row : unavailable(row.id)) : [];
  const count = (state: Row['state']) => visible.filter(row => row.state === state).length;
  const execute = async (mode: 'apply' | 'verify' | 'retry') => {
    if (!rows || !authority || running.current || (mode === 'retry' && !retryConfirmation)) return;
    const controller = new AbortController();
    operation.current = controller;
    running.current = true;
    setRetryConfirmation(false);
    setBusy(true);
    onBusyChange(true);
    try {
      const next = [...rows];
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index];
        const { id, draft, state } = row;
        if (!draft || state !== (mode === 'apply' ? 'ready' : 'unconfirmed')) continue;
        if (controller.signal.aborted || dataStore.bulkTaskReviewScope(userId) !== draft.scope) return;
        if (latest.current.readable.get(id) !== draft.task.title) {
          next[index] = unavailable(id);
          continue;
        }
        if (mode === 'verify') {
          try {
            // Reading a matching value cannot establish which request wrote it.
            const fresh = await withRequestDeadline(10_000,
              signal => dataStore.readBulkTaskReview(userId, id, signal), controller.signal);
            if (controller.signal.aborted || dataStore.bulkTaskReviewScope(userId) !== draft.scope) return;
            if (!fresh || latest.current.readable.get(id) !== draft.task.title || fresh.task.title !== draft.task.title) next[index] = unavailable(id);
            else next[index] = { ...row, reason: fresh.task.status === status
              ? 'الحالة الحالية مطابقة دون إقرار لهذه المحاولة.'
              : 'الحالة الحالية غير مطابقة؛ لم يصل إقرار لهذه المحاولة.' };
          } catch (error) {
            if (controller.signal.aborted) return;
            next[index] = { ...row, reason: 'لم تتوفر قراءة حديثة للحالة.' };
            if (error instanceof DOMException && error.name === 'TimeoutError') break;
          }
          continue;
        }
        const patch = latest.current.check(draft.task);
        if (typeof patch === 'string' || (mode === 'apply' && patch?.status !== status)) {
          next[index] = unavailable(id);
          continue;
        }
        const result = await dataStore.sendReviewedTaskStatus(userId, draft, status, controller.signal, mode === 'retry');
        if (controller.signal.aborted) return;
        next[index] = result === 'blocked' ? unavailable(id) : { id, draft, state: result };
      }
      if (!controller.signal.aborted) setRows(next);
    } finally {
      if (operation.current === controller) operation.current = null;
      running.current = false;
      if (!controller.signal.aborted) {
        setBusy(false);
        onBusyChange(false);
      }
    }
  };
  const close = () => { operation.current?.abort(); onClose(); };

  return <section aria-label="معاينة تغيير الحالة" className="space-y-2 border-b border-slate-200 bg-slate-50 p-3 text-sm">
    <h2 tabIndex={-1} ref={title} className="font-semibold text-slate-900">
      تغيير الحالة إلى «{TASK_STATUS_OPTIONS.find(option => option.value === status)?.label}»
    </h2>
    {!authority ? <p role="status">تغيّر نطاق العمل أو انقطع الاتصال. أعد المعاينة.</p> :
      ids.length > 20 ? <p role="status">اختر 20 مهمة أو أقل لكل معاينة.</p> :
      error ? <p role="status">{error}</p> : !rows ? <p role="status">جارٍ التحقق من المهام…</p> : <>
        <p role="status" className="text-slate-700">
          {count('ready')} قابلة للمحاولة · {count('unchanged')} حالتها مطبقة · {count('blocked')} لم تنفّذ · {count('saved')} تأكد تحديثها · {count('unconfirmed')} غير مؤكدة
        </p>
        <ul className="max-h-60 divide-y divide-slate-200 overflow-y-auto">
          {visible.map(row => <li key={row.id} className="flex flex-wrap items-baseline gap-x-2 py-2">
            <span className="min-w-0 break-words font-semibold text-slate-900">{row.draft?.task.title || 'مهمة غير متاحة'}</span>
            <span className={row.state === 'unconfirmed' ? 'text-amber-800' : 'text-slate-700'}>
              {labels[row.state]}{row.reason ? ': ' + row.reason : ''}
            </span>
          </li>)}
        </ul>
      </>}
    <p className="text-xs text-slate-600">لا يُرسل تعديل قبل التأكيد. يتحقق الخادم من صلاحية التعديل ومن النسخة التي راجعتها عند الحفظ.</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={!count('ready') || busy} onClick={() => void execute('apply')}
        className="min-h-11 rounded-lg bg-blue-600 px-3 font-semibold text-white disabled:opacity-50">تأكيد تغيير الحالة</button>
      {count('unconfirmed') > 0 && <>
        <button type="button" disabled={busy} onClick={() => void execute('verify')}
          className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-blue-800 disabled:opacity-50">تحقّق من الحالة الحالية</button>
        <button type="button" disabled={busy} onClick={() => setRetryConfirmation(true)}
          className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-blue-800 disabled:opacity-50">إعادة إرسال غير المؤكد</button>
      </>}
      <button type="button" disabled={busy} onClick={close}
        className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-700 disabled:opacity-50">إغلاق المعاينة</button>
    </div>
    {authority && retryConfirmation && count('unconfirmed') > 0 &&
      <div role="group" aria-label="تأكيد إعادة الإرسال" className="space-y-2 rounded-lg border border-slate-300 bg-white p-3">
        <p>قد يحفظ الخادم تعديلًا لم يصله في المحاولة الأولى. إذا سبق أن حفظه فلن يُكرّر التعديل.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => void execute('retry')}
            className="min-h-11 rounded-lg bg-blue-600 px-3 font-semibold text-white disabled:opacity-50">تأكيد إعادة الإرسال</button>
          <button type="button" onClick={() => setRetryConfirmation(false)}
            className="min-h-11 rounded-lg border border-slate-300 px-3 font-semibold">إلغاء إعادة الإرسال</button>
        </div>
      </div>}
  </section>;
}
