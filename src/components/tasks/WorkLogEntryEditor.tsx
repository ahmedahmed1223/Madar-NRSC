import { SkeletonRows } from '../common/SkeletonRows';
import { useEffect, useState, type FormEvent } from 'react';
import { patchWorkLogValues, type WorkLogFieldValue } from '../../shared/workLogBatch';
import { apiFetch } from '../../services/http';
import { Modal } from '../common/Modal';
import type { RecordEntry } from './WorkLogPanel';
import { WorkLogFormFields } from './WorkLogFormFields';

type CorrectionOptions = {
  departmentId: string;
  departmentName: string;
  stationName?: string;
  suggestedDepartmentId?: string;
  departments: { id: string; label: string }[];
};
type Correction = { departmentId?: string; reason: string };

export function WorkLogEntryEditor({ entry, manage = false, onClose, onSave }: {
  entry: RecordEntry;
  manage?: boolean;
  onClose: () => void;
  onSave: (changes: Record<string, WorkLogFieldValue>, correction?: Correction) => Promise<void>;
}) {
  const [changes, setChanges] = useState<Record<string, WorkLogFieldValue>>({});
  const [options, setOptions] = useState<CorrectionOptions>();
  const [departmentId, setDepartmentId] = useState('');
  const [reason, setReason] = useState('');
  const [loadingError, setLoadingError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!manage) return;
    const controller = new AbortController();
    void apiFetch<CorrectionOptions>('/api/v1/work-log/entries/' + encodeURIComponent(entry.id) + '/correction',
      { signal: controller.signal, cache: 'no-store' })
      .then(value => { if (!controller.signal.aborted) setOptions(value); })
      .catch(err => { if (!controller.signal.aborted) setLoadingError(err instanceof Error ? err.message : 'تعذّر تحميل الأقسام المتاحة.'); });
    return () => controller.abort();
  }, [entry.id, manage, attempt]);

  const departments = options?.departments.filter(department => department.id !== options.departmentId) ?? [];
  const dirty = Object.entries(changes).some(([key, value]) => JSON.stringify(value) !== JSON.stringify(entry.values[key]));
  const canSave = !busy && (manage ? !!options && !!reason.trim() && (!!departmentId || dirty) : dirty);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setBusy(true);
    setError('');
    try { await onSave(changes, manage ? { departmentId: departmentId || undefined, reason } : undefined); }
    catch (err) {
      setError(err instanceof Error ? err.message : 'تعذّر حفظ التعديل.');
      setBusy(false);
    }
  }

  return <Modal isOpen title={manage ? 'تصحيح الإنجاز' : 'تعديل الإنجاز'} subtitle={entry.templateSnapshot.title}
    onClose={() => { if (!busy) onClose(); }}>
    <form className="grid min-w-0 gap-4" onSubmit={event => void submit(event)}>
      {manage && <div className="grid gap-2 border-b border-slate-200 pb-4">
        <p className="break-words text-sm font-semibold">{entry.employeeName} · <bdi>{entry.workDate}</bdi></p>
        {options && <p className="text-sm text-slate-600">
          القسم المسجّل · <strong>{options.departmentName}</strong>{options.stationName && ' · ' + options.stationName}
        </p>}
        {!options && !loadingError && <SkeletonRows showLabel rows={1} label="جارٍ تحميل بيانات التصحيح…" />}
        {loadingError && <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-rose-700">{loadingError}</p>
          <button type="button" className="min-h-11 rounded-lg border border-slate-300 px-3"
            onClick={() => { setLoadingError(''); setAttempt(value => value + 1); }}>إعادة المحاولة</button>
        </div>}
        {departments.length > 0 && <label className="grid gap-1 text-sm font-semibold">نقل الإنجاز إلى قسم
          <select value={departmentId} disabled={busy} onChange={event => setDepartmentId(event.target.value)}
            className="min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-3">
            <option value="">الإبقاء على {options?.departmentName}</option>
            {departments.map(department => <option key={department.id} value={department.id}>
              {department.label}{department.id === options?.suggestedDepartmentId ? ' · قسم الموظف الحالي' : ''}
            </option>)}
          </select>
        </label>}
        {entry.status === 'approved' && <p className="text-sm text-slate-600">يعود الإنجاز للاعتماد بعد حفظ التصحيح.</p>}
      </div>}
      {entry.status === 'returned' && entry.note && <p className="break-words rounded-lg bg-amber-50 p-3 text-sm text-amber-900">سبب الإرجاع · {entry.note}</p>}
      <fieldset disabled={busy || manage && !options} className="grid min-w-0">
        <WorkLogFormFields template={entry.templateSnapshot} employeeId={entry.employeeId} entryId={entry.id} values={{ ...entry.values, ...changes }}
          onChange={(key, value) => setChanges(current => patchWorkLogValues(entry.templateSnapshot, current, key, value))} />
        {manage && <label className="mt-4 grid gap-1 text-sm font-semibold">سبب التصحيح
          <textarea className="min-h-20 min-w-0 resize-y rounded-lg border border-slate-300 bg-white p-3"
            value={reason} onChange={event => setReason(event.target.value)} rows={2} maxLength={500} dir="auto" required />
        </label>}
      </fieldset>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 pt-3">
        <button type="button" disabled={busy} onClick={onClose}
          className="min-h-11 rounded-lg border border-slate-300 px-4 font-semibold text-slate-700">إلغاء</button>
        <button type="submit" disabled={!canSave}
          className="min-h-11 rounded-lg bg-blue-600 px-4 font-bold text-white hover:bg-blue-700 disabled:opacity-50">
          {busy ? 'جارٍ الحفظ…' : manage ? 'حفظ التصحيح' : entry.status === 'returned' ? 'إعادة الإرسال للاعتماد' : 'حفظ التعديل'}
        </button>
      </div>
    </form>
  </Modal>;
}
