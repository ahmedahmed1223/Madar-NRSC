import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { apiFetch } from '../../services/http';
import { arabicDate } from '../../shared/dates';
import { workLogClock } from '../../shared/workLogListFilters';
import { Modal } from '../common/Modal';
import { SearchableSelect } from '../common/SearchableSelect';
import { SkeletonRows } from '../common/SkeletonRows';
import type { RecordEntry } from './WorkLogPanel';

type Candidate = Pick<RecordEntry, 'id' | 'workDate' | 'createdAt' | 'status'> & { version: number; title: string };

export function WorkLogDuplicateDialog({ entry, title, zone, statuses, offline, onClose, onResolved }: {
  entry: RecordEntry; title: string; zone: string; statuses: Record<RecordEntry['status'], { label: string }>;
  offline: boolean; onClose: () => void; onResolved: (message: string) => void;
}) {
  const reopen = entry.status === 'approved';
  const action = reopen ? 'إرجاع قبل الحذف' : 'حذف التكرار';
  const path = '/api/v1/work-log/entries/' + encodeURIComponent(entry.id);
  const selectId = useId();
  const [items, setItems] = useState<Candidate[]>();
  const [originalId, setOriginalId] = useState('');
  const [reason, setReason] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState('');
  const original = items?.find(item => item.id === originalId);
  const valid = !busy && !offline && reason.trim().length >= 3 && (reopen || !!original);

  useEffect(() => {
    if (reopen || offline || items) return;
    const controller = new AbortController();
    setError('');
    void apiFetch<{ items: Candidate[] }>(path + '/duplicate-candidates', { cache: 'no-store', signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setItems(result.items); })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'تعذّر تحميل الإنجازات.'); });
    return () => controller.abort();
  }, [path, reopen, offline, items, attempt]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    const json = reopen
      ? { version: entry.version, status: 'returned', reopenDuplicate: true, note: reason.trim() }
      : { version: entry.version, originalId, originalVersion: original?.version, reason: reason.trim() };
    try {
      await apiFetch(path + (reopen ? '/review' : '/delete-duplicate'), { method: 'POST', json });
      onResolved(reopen ? 'أُعيد الإنجاز للموظف للتعديل دون حذفه.' : 'حُذف التكرار وبقي الإنجاز الأصلي في السجل.');
    } catch (err) {
      submitting.current = false;
      setError(err instanceof Error ? err.message : 'تعذّر تأكيد العملية.');
      setBusy(false);
    }
  }

  const describe = (row: Candidate | RecordEntry) =>
    [arabicDate(row.workDate), workLogClock(row.createdAt, zone), statuses[row.status].label, row.id].filter(Boolean).join(' · ');

  return <Modal isOpen size="lg" title={reopen ? action : 'حذف الإنجاز المكرّر'} subtitle={entry.employeeName}
    onClose={() => { if (!submitting.current) onClose(); }}>
    <form className="grid min-w-0 gap-4 text-sm" onSubmit={event => void submit(event)}>
      <div className="grid gap-1 [overflow-wrap:anywhere]">
        <strong>{reopen ? 'الإنجاز المعتمد' : 'سيُحذف'} · <bdi>{title}</bdi></strong>
        <span className="text-xs text-slate-600">{describe(entry)}</span>
      </div>
      {reopen ? <p>سيعود الإنجاز إلى الموظف للتعديل دون حذفه. حذف التكرار خطوة مستقلة بعد الإرجاع.</p>
        : items ? items.length ? <div className="grid min-w-0 gap-1">
          <label htmlFor={selectId} className="font-semibold">الإنجاز الأصلي</label>
          <SearchableSelect id={selectId} label="الإنجاز الأصلي" required disabled={busy} value={originalId} onChange={setOriginalId}
            className="w-full rounded-lg border border-slate-300 bg-white px-2 text-sm"
            options={[{ value: '', label: 'اختر الإنجاز الذي سيبقى', fixed: true },
              ...items.map(item => ({ value: item.id, label: item.title + ' · ' + describe(item) }))]} />
          {original && <p className="text-slate-700 [overflow-wrap:anywhere]">سيبقى · <bdi>{original.title}</bdi>
            <span className="block text-xs">{describe(original)}</span></p>}
        </div> : <p role="status">لا يوجد إنجاز أصلي متاح لهذا الموظف. لا يمكن حذف التكرار.</p>
          : !error && !offline && <SkeletonRows rows={1} showLabel label="جارٍ تحميل الإنجازات…" />}
      {(reopen || !!items?.length) && <div className="grid gap-1">
        <label className="grid gap-1 font-semibold">{reopen ? 'سبب الإرجاع' : 'سبب الحذف'}
          <textarea className="min-h-20 min-w-0 resize-y rounded-lg border border-slate-300 bg-white p-3" dir="auto"
            required rows={2} minLength={3} maxLength={500} value={reason} disabled={busy} onChange={e => setReason(e.target.value)} />
        </label>
        <p className="text-xs text-slate-600">يُحفظ السبب في سجل التدقيق. اكتب من 3 إلى 500 حرف.</p>
      </div>}
      {offline && <p role="status">تحتاج إلى اتصال بالخادم لإتمام العملية.</p>}
      {error && <div className="flex flex-wrap items-center gap-2">
        <p role="alert" className="text-rose-700">{error}</p>
        {!reopen && !items && !offline && <button type="button" className="min-h-11 px-2 font-semibold text-blue-700"
          onClick={() => setAttempt(value => value + 1)}>إعادة المحاولة</button>}
      </div>}
      <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 pt-3">
        <button type="button" disabled={busy} onClick={onClose}
          className="min-h-11 rounded-lg border border-slate-300 px-4 font-semibold text-slate-700">إلغاء</button>
        <button type="submit" disabled={!valid}
          className="min-h-11 rounded-lg bg-rose-700 px-4 font-bold text-white hover:bg-rose-800 disabled:opacity-50">
          {busy ? 'جارٍ التأكيد…' : action}
        </button>
      </div>
    </form>
  </Modal>;
}
