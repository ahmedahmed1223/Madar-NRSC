import { useEffect, useId, useRef, useState } from 'react';
import { MAX_PARTIAL_RETURN_REASON, type CardPartialReview } from '../../shared/productionCards';

const primary = 'min-h-11 rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50';
const secondary = 'min-h-11 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-800 focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50';
const failureText = 'لم تُسجَّل المراجعة. راجع صلاحيتك وحالة التسليم قبل إعادة المحاولة.';

export function PartialReviewActions({ busy, onDecision }: {
  busy: boolean;
  onDecision: (outcome: CardPartialReview['outcome'], reason: string) => Promise<boolean>;
}) {
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const focusReturn = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!returning) return;
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, [returning]);

  const closeReturn = () => {
    setReturning(false);
    setReason('');
    setError(false);
    requestAnimationFrame(() => focusReturn.current?.focus());
  };

  const submit = async (outcome: CardPartialReview['outcome'], note: string) => {
    setError(false);
    if (!(await onDecision(outcome, note))) setError(true);
    else if (outcome === 'RETURNED') closeReturn();
  };

  return <div className="mt-2 space-y-2 border-t border-slate-200 pt-2">
    <p className="text-sm text-slate-600">المراجعة تخص هذا التسليم فقط، ولا تعتمد المهمة أو تُنهيها.</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={primary} disabled={busy} onClick={() => void submit('REVIEWED', 'تمت مراجعة هذا التسليم الجزئي')}>تسجيل المراجعة</button>
      <button type="button" className={secondary} disabled={busy} ref={focusReturn} onClick={() => { setReturning(true); setError(false); }}>إرجاع التسليم الجزئي</button>
    </div>
    {!returning && error && <p role="alert" className="text-sm text-rose-800">{failureText}</p>}
    {returning && <dialog ref={dialog} dir="rtl" aria-labelledby={titleId}
      className="m-auto max-h-[88dvh] w-[min(calc(100%-2rem),30rem)] max-w-[calc(100%-2rem)] overflow-y-auto rounded-xl bg-white p-4 text-slate-900 shadow-xl backdrop:bg-slate-950/60 sm:p-6"
      onCancel={event => { event.preventDefault(); if (!busy) closeReturn(); }}>
      <form className="grid min-w-0 gap-4" onSubmit={event => {
        event.preventDefault();
        if (!busy && reason.trim()) void submit('RETURNED', reason.trim());
      }}>
        <header>
          <h2 id={titleId} className="text-lg font-bold">إرجاع التسليم الجزئي</h2>
          <p className="mt-1 text-sm leading-6 text-slate-700">يبقى هذا الإصدار في السجل. يمكن لمقدّمه إرسال إصدار جديد دون تغيير حالة المهمة.</p>
        </header>
        <label className="grid min-w-0 gap-1 font-semibold">سبب الإرجاع
          <textarea autoFocus required rows={3} maxLength={MAX_PARTIAL_RETURN_REASON} value={reason} disabled={busy}
            className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-base font-normal focus-visible:ring-2 focus-visible:ring-blue-600"
            onChange={event => { setReason(event.target.value); setError(false); }} />
        </label>
        {error && <p role="alert" className="rounded-lg bg-rose-50 p-2 text-sm text-rose-800">{failureText}</p>}
        <footer className="flex flex-wrap gap-2">
          <button type="submit" disabled={busy || !reason.trim()} className={primary}>{busy ? 'جارٍ تسجيل الإرجاع…' : 'تأكيد إرجاع التسليم'}</button>
          <button type="button" disabled={busy} className={secondary} onClick={closeReturn}>إلغاء</button>
        </footer>
      </form>
    </dialog>}
  </div>;
}
