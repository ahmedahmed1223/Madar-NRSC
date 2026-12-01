import { useState, type FormEvent } from 'react';
import { patchWorkLogValues, type WorkLogFieldValue } from '../../shared/workLogBatch';
import { Modal } from '../common/Modal';
import type { RecordEntry } from './WorkLogPanel';
import { WorkLogFormFields } from './WorkLogFormFields';

export function WorkLogEntryEditor({ entry, onClose, onSave }: {
  entry: RecordEntry;
  onClose: () => void;
  onSave: (changes: Record<string, WorkLogFieldValue>) => Promise<void>;
}) {
  const [changes, setChanges] = useState<Record<string, WorkLogFieldValue>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try { await onSave(changes); }
    catch (err) {
      setError(err instanceof Error ? err.message : 'تعذّر حفظ التعديل.');
      setBusy(false);
    }
  }
  return <Modal isOpen title="تعديل الإنجاز" subtitle={entry.templateSnapshot.title} onClose={() => { if (!busy) onClose(); }}>
    <form className="grid min-w-0 gap-4" onSubmit={event => void submit(event)}>
      {entry.status === 'returned' && entry.note && <p className="break-words rounded-lg bg-amber-50 p-3 text-sm text-amber-900">سبب الإرجاع · {entry.note}</p>}
      <fieldset disabled={busy} className="grid min-w-0">
        <WorkLogFormFields template={entry.templateSnapshot} employeeId={entry.employeeId} entryId={entry.id} values={{ ...entry.values, ...changes }}
          onChange={(key, value) => setChanges(current => patchWorkLogValues(entry.templateSnapshot, current, key, value))} />
      </fieldset>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 pt-3">
        <button type="button" disabled={busy} onClick={onClose}
          className="min-h-11 rounded-lg border border-slate-300 px-4 font-semibold text-slate-700">إلغاء</button>
        <button type="submit" disabled={busy || !Object.keys(changes).length}
          className="min-h-11 rounded-lg bg-blue-600 px-4 font-bold text-white hover:bg-blue-700 disabled:opacity-50">
          {busy ? 'جارٍ الحفظ…' : entry.status === 'returned' ? 'إعادة الإرسال للاعتماد' : 'حفظ التعديل'}
        </button>
      </div>
    </form>
  </Modal>;
}
