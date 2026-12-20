import { useEffect, useRef, useState } from 'react';
import { confirmDialog } from '../../services/dialogs';
import {
  approveGraphicsReview, approvedGraphicsPackageUrl, getGraphicsReview, graphicsReviewPackageUrl,
  listApprovedGraphics, listGraphicsReviewQueue, stageGraphicsCandidate,
  type GraphicsDraftSummary, type GraphicsLibraryItem, type GraphicsReviewItem,
} from '../../services/graphicsStudioDraftsApi';

type Review = Awaited<ReturnType<typeof getGraphicsReview>> & { ownerId: string };

export function GraphicsStudioWorkflow({ canReview, draft, action = 'inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-900 hover:bg-slate-50 disabled:opacity-50' }: {
  canReview: boolean; draft?: GraphicsDraftSummary; action?: string;
}) {
  const [items, setItems] = useState<GraphicsLibraryItem[] | null>(null);
  const [queue, setQueue] = useState<GraphicsReviewItem[] | null>(null);
  const [selected, setSelected] = useState<Review | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);

  async function refresh(signal: AbortSignal) {
    const [library, pending] = await Promise.all([
      listApprovedGraphics(signal),
      canReview ? listGraphicsReviewQueue(signal) : Promise.resolve({ items: [] }),
    ]);
    if (!signal.aborted) { setItems(library.items); setQueue(pending.items); }
  }

  async function perform(work: (signal: AbortSignal) => Promise<void>, failure: string) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError('');
    setStatus('');
    try { await work(controller.signal); }
    catch { if (!controller.signal.aborted) setError(failure); }
    finally {
      if (operation.current === controller) {
        operation.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal).catch(() => {
      if (!controller.signal.aborted) setError('تعذر تحميل القوالب. جرّب تحديث القائمة.');
    });
    return () => { controller.abort(); operation.current?.abort(); operation.current = null; };
  }, [canReview]);

  const submit = () => draft && void perform(async signal => {
    const request = await stageGraphicsCandidate(draft.id, draft.revision, signal);
    if (!signal.aborted) setStatus(request.state === 'pending_certification'
      ? 'أُرسلت المراجعة ' + request.revision + ' للتصديق. لم تُعتمد بعد.'
      : 'هذه المراجعة مسجّلة في مسار التصديق أو الاعتماد. حدّث القائمة لمراجعة المعتمد.');
  }, 'لم يؤكّد الخادم الإرسال. أعد فتح أحدث مراجعة ثم حاول مجددًا.');

  const openReview = (item: GraphicsReviewItem) => void perform(async signal => {
    setSelected(null);
    const reviewed = await getGraphicsReview(item.ownerId, item.id, signal);
    if (!signal.aborted) setSelected({ ...reviewed, ownerId: item.ownerId });
  }, 'لم تعد هذه المراجعة متاحة. حدّث قائمة المراجعة.');

  const approve = (reviewed: Review) => void perform(async signal => {
    if (!await confirmDialog({ title: 'اعتماد القالب', message:
      'هل فحصت حزمة «' + reviewed.name + '» للمراجعة ' + reviewed.revision + ' وتريد إتاحتها في مكتبة قسمك؟',
      confirmLabel: 'اعتماد القالب', cancelLabel: 'إلغاء' }) || signal.aborted) return;
    await approveGraphicsReview(reviewed.ownerId, reviewed.id, reviewed.revision, reviewed.packageSha256, signal);
    if (signal.aborted) return;
    setSelected(null);
    setStatus('اعتمدت المراجعة وأصبحت متاحة في المكتبة.');
    try { await refresh(signal); }
    catch { if (!signal.aborted) setError('تمّت الموافقة، لكن القائمة لم تتحدّث بعد. حدّثها يدويًا.'); }
  }, 'لم يؤكّد الخادم الاعتماد. حدّث القائمة قبل إعادة المحاولة.');

  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">
      {draft && <button type="button" className={action} disabled={busy} onClick={submit}>إرسال المراجعة المحفوظة للتصديق</button>}
      <button type="button" className={action} disabled={busy} onClick={() => {
        setSelected(null);
        void perform(refresh, 'تعذر تحديث القائمة. حاول مجددًا.');
      }}>تحديث قائمة الجرافيك</button>
    </div>
    {status && <p role="status" className="text-sm">{status}</p>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {canReview && <section aria-labelledby="graphics-review-heading" className="space-y-2">
      <h3 id="graphics-review-heading" className="text-base font-bold">بانتظار المراجعة</h3>
      {queue === null ? <p className="text-sm">قائمة المراجعة غير محمّلة.</p>
        : queue.length === 0 ? <p className="text-sm">لا توجد مراجعات تنتظر قرارك.</p>
          : <ul className="flex flex-wrap gap-2">{queue.map(item => <li key={item.id}><button type="button" className={action}
            disabled={busy} onClick={() => openReview(item)}>{item.name} · مراجعة {item.revision}</button></li>)}</ul>}
      {selected && <div className="space-y-2">
        <p className="text-sm">{selected.name} · مراجعة {selected.revision}</p>
        <div className="flex flex-wrap gap-2">
          <a className={action} href={graphicsReviewPackageUrl(selected.ownerId, selected.id)}>تنزيل الحزمة للفحص</a>
          <button type="button" className={action} disabled={busy} onClick={() => approve(selected)}>اعتماد القالب بعد الفحص</button>
        </div>
      </div>}
    </section>}
    <section aria-labelledby="graphics-library-heading" className="space-y-2">
      <h3 id="graphics-library-heading" className="text-base font-bold">القوالب المعتمدة</h3>
      {items === null ? <p className="text-sm">قائمة المعتمد غير محمّلة.</p>
        : items.length === 0 ? <p className="text-sm">لا توجد قوالب معتمدة في نطاقك.</p>
          : <ul className="space-y-2">{items.map(item => <li key={item.id} className="flex flex-wrap items-center gap-2">
            <span className="text-sm">{item.name} · مراجعة {item.revision} · اعتماد {item.reviewedByName}</span>
            <a className={action} href={approvedGraphicsPackageUrl(item.id)} aria-label={'تنزيل حزمة ' + item.name}>تنزيل الحزمة</a>
          </li>)}</ul>}
    </section>
  </div>;
}
