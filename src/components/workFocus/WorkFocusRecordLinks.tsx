import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Link2, Unlink } from 'lucide-react';
import { confirmDialog } from '../../services/dialogs';
import { apiFetch } from '../../services/http';
import { linkConfirmedWorkFocus, unlinkWorkFocus, workFocusRecordPath } from '../../services/workFocus';
import type { WorkFocusRecordKind, WorkFocusRecordLinks as LinkData } from '../../shared/workFocus';
import { RelatedProductionPanel } from '../common/RelatedProductionPanel';

const button = 'inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50';

export function WorkFocusRecordLinks({ kind, recordId }: { kind: WorkFocusRecordKind; recordId?: string }) {
  return recordId ? <div className="min-w-0 space-y-2"><RecordLinks key={kind + ':' + recordId} kind={kind} recordId={recordId} />
    <RelatedProductionPanel source={{ kind, id: recordId }} /></div> : null;
}

function RecordLinks({ kind, recordId }: { kind: WorkFocusRecordKind; recordId: string }) {
  const region = useId();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<LinkData>();
  const [selection, setSelection] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const performing = useRef(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setData(undefined);
    setError('');
    void apiFetch<LinkData>(workFocusRecordPath(kind, recordId), { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'تعذّر قراءة المحددات.');
      });
    return () => controller.abort();
  }, [kind, recordId, open, reload]);

  const change = async (work: () => Promise<LinkData>, message: string) => {
    if (performing.current) return;
    performing.current = true;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      setData(await work());
      setSelection('');
      setSuccess(message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذّر تحديث الربط.');
    } finally {
      performing.current = false;
      setBusy(false);
    }
  };

  return <section className="min-w-0 rounded-xl border border-slate-200 bg-white" aria-label="المحددات المرتبطة بهذا السجل">
    <button type="button" className={button + ' w-full text-start '+(open?'bg-blue-50':'')} aria-expanded={open} aria-controls={region}
      disabled={busy} onClick={() => setOpen(current => !current)}>
      <Link2 size={16} aria-hidden="true" />المحددات المرتبطة
      <ChevronDown size={16} className={'ms-auto ' + (open ? 'rotate-180' : '')} aria-hidden="true" />
    </button>
    <div hidden={!open} id={region} className="space-y-2 border-t border-slate-200 p-3" aria-busy={!data && !error || busy}>
      {open && <>
        {!data && !error && <p role="status" className="text-sm text-slate-600">جارٍ تحميل المحددات…</p>}
        {data && (data.linked.length ? <ul className="space-y-1">
          {data.linked.map(focus => <li key={focus.id} className="flex items-start justify-between gap-2 rounded-lg bg-slate-50">
            <a className={button + ' min-w-0 text-start [overflow-wrap:anywhere]'}
              href={'/work-focus/' + encodeURIComponent(focus.id)} target="_blank" rel="noopener"
              aria-label={focus.title + ' (يفتح في تبويب جديد)'}>{focus.title}
              {focus.category && <small className="rounded-md bg-slate-100 px-1.5 py-0.5 text-slate-800">{focus.category.name}</small>}
            </a>
            {focus.canUnlink && <button type="button" aria-label={'إزالة ربط ' + focus.title} title="إزالة الربط" disabled={busy}
              className="grid min-h-11 min-w-11 shrink-0 place-items-center rounded-lg text-rose-700 hover:bg-rose-50 disabled:opacity-50"
              onClick={async () => {
                if (await confirmDialog({ title: 'إزالة الربط', message: 'إزالة ارتباط هذا السجل بالمحدد؟', confirmLabel: 'إزالة الربط' })) {
                  await change(() => unlinkWorkFocus(focus.id, kind, recordId), 'أُزيل الربط.');
                }
              }}><Unlink size={16} aria-hidden="true" /></button>}
          </li>)}
        </ul> : <p className="text-sm text-slate-600">لا توجد محددات مرتبطة.</p>)}
        {kind !== 'workLogEntries' && (data?.available.length ? <div className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <label className="grid min-w-0 gap-1 text-sm font-semibold">اختر محددًا
            <select aria-label="اختر محددًا" className="min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-2" disabled={busy}
              value={selection} onChange={event => setSelection(event.target.value)}>
              <option value="">المحددات الجارية المتاحة</option>
              {data.available.map(focus => <option key={focus.id} value={focus.id}>{focus.title}{focus.category ? ' · ' + focus.category.name : ''}</option>)}
            </select>
          </label>
          <button type="button" className={button + ' border border-slate-300'} disabled={!selection || busy}
            onClick={() => void change(() => linkConfirmedWorkFocus(selection, kind, recordId), 'رُبط السجل بالمحدد.')}>ربط المحدد</button>
        </div> : data?.canChange && <p className="text-sm text-slate-600">لا توجد محددات جارية مطابقة لنطاق هذا السجل.</p>)}
        {error && <div className="flex flex-wrap items-center gap-2"><p role="alert" className="text-sm text-rose-800">{error}</p>
          {!data && <button type="button" className={button} onClick={() => setReload(value => value + 1)}>إعادة المحاولة</button>}</div>}
        {success && <p role="status" className="text-sm text-emerald-800">{success}</p>}
      </>}
    </div>
  </section>;
}
