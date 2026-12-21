import { useEffect, useRef, useState } from 'react';
import { confirmDialog, promptDialog } from '../../services/dialogs';
import { ApiError } from '../../services/http';
import { matchesQuery } from '../../shared/search';
import { type OgrafTemplateDocument } from '../../shared/ografTemplateDocument';
import type { User } from '../../types';
import { GraphicsPreview } from './GraphicsCanvas';
import {
  approveGraphicsReview, returnGraphicsReview, approvedGraphicsPackageUrl, getGraphicsReview, graphicsReviewPackageUrl,
  listApprovedGraphics, listGraphicsReviewQueue, stageGraphicsCandidate, listGraphicsCandidates, getApprovedGraphicsFields,
  type GraphicsDraftSummary, type GraphicsLibraryItem, type GraphicsReviewItem, type GraphicsCandidateSummary,
} from '../../services/graphicsStudioDraftsApi';

type Review = Awaited<ReturnType<typeof getGraphicsReview>> & { ownerId: string };
export type GraphicsReviewer = Pick<User, 'id' | 'role'>;

const states: Record<GraphicsCandidateSummary['state'], string> = {
  pending_certification: 'بانتظار التصديق',
  certifying: 'التصديق جارٍ',
  verified_evidence: 'نجح التصديق. بانتظار اعتماد مراجع آخر في القسم.',
  certification_failed: 'فشل التصديق ولم يُعتمد القالب. راجع الحقول وأعد المحاولة.',
  approved: 'اعتُمد القالب وأضيف إلى مكتبة القسم.',
  changes_requested: 'أعاد المراجع القالب للتعديل. احفظ التغييرات ثم أرسل النسخة الجديدة للفحص.',
};

export function GraphicsStudioWorkflow({ reviewer, draft, onDuplicate, action = 'inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-900 hover:bg-slate-50 disabled:opacity-50' }: {
  reviewer?: GraphicsReviewer; draft?: GraphicsDraftSummary; action?: string; onDuplicate?: (doc: OgrafTemplateDocument) => void;
}) {
  const [items, setItems] = useState<GraphicsLibraryItem[] | null>(null);
  const [pending, setPending] = useState<Awaited<ReturnType<typeof listGraphicsReviewQueue>>>();
  const canSelfApprove = pending?.canSelfApprove === true && (reviewer?.role === 'ADMIN' || reviewer?.role === 'SUPER_ADMIN');
  const queue = pending?.items.filter(item => item.ownerId !== reviewer?.id || canSelfApprove);
  const [selected, setSelected] = useState<Review | null>(null);
  const [preview, setPreview] = useState<{ id: string; document: OgrafTemplateDocument }>();
  const [candidate, setCandidate] = useState<GraphicsCandidateSummary>();
  const [refreshNumber, setRefreshNumber] = useState(0);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const refreshId = useRef(0);

  async function refresh(signal: AbortSignal) {
    const id = ++refreshId.current;
    const [library, reviews] = await Promise.all([
      listApprovedGraphics(signal),
      reviewer ? listGraphicsReviewQueue(signal) : undefined,
    ]);
    if (!signal.aborted && id === refreshId.current) { setItems(library.items); setPending(reviews); }
  }

  async function perform(work: (signal: AbortSignal) => Promise<void>, failure: string) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError('');
    setStatus('');
    try { await work(controller.signal); }
    catch (e) {
      if (!controller.signal.aborted) setError(e instanceof ApiError && [400, 403, 409].includes(e.status) && !e.message.startsWith('HTTP ') ? e.message : failure);
    }
    finally {
      if (operation.current === controller) {
        operation.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    setPending(undefined);
    setSelected(null);
    setBusy(false);
    void refresh(controller.signal).catch(() => {
      if (!controller.signal.aborted) setError('تعذر تحميل القوالب. جرّب تحديث القائمة.');
    });
    return () => { controller.abort(); operation.current?.abort(); operation.current = null; };
  }, [reviewer?.id, reviewer?.role]);

  const revision = candidate?.draftId === draft?.id && candidate?.revision === draft?.revision ? candidate : undefined;
  const reading = useRef<AbortController | null>(null);
  useEffect(() => {
    setCandidate(undefined);
    if (!draft) return;
    const controller = new AbortController();
    reading.current = controller;
    void listGraphicsCandidates(draft.id, controller.signal).then(({ items }) => {
      if (!controller.signal.aborted) setCandidate(items.find(item => item.revision === draft.revision));
    }).catch(() => {
      if (!controller.signal.aborted) setError('تعذّر تحميل حالة التصديق. حدّث القائمة للتحقق.');
    });
    return () => controller.abort();
  }, [draft?.id, draft?.revision, refreshNumber]);

  const submit = () => draft && void perform(async signal => {
    // A slow history response cannot replace the result of a later certification.
    reading.current?.abort();
    const request = await stageGraphicsCandidate(draft.id, draft.revision, signal);
    if (signal.aborted) return;
    setCandidate(request);
    if (reviewer && request.state === 'verified_evidence') {
      try { await refresh(signal); }
      catch { if (!signal.aborted) setError('نجح التصديق. حدّث قائمة الجرافيك لقراءة المراجعات المتاحة.'); }
    }
  }, 'لم يؤكّد الخادم الإرسال. أعد فتح أحدث مراجعة ثم حاول مجددًا.');

  const openReview = (item: GraphicsReviewItem) => void perform(async signal => {
    setSelected(null);
    const reviewed = await getGraphicsReview(item.ownerId, item.id, signal);
    if (signal.aborted) return;
    if (reviewed.state !== 'verified_evidence' || reviewed.id !== item.id || reviewed.revision !== item.revision) {
      setError('تغيّرت المراجعة أو لم يكتمل فحصها. حدّث قائمة الجرافيك.');
      return;
    }
    setSelected({ ...reviewed, ownerId: item.ownerId });
  }, 'لم تعد هذه المراجعة متاحة. حدّث قائمة المراجعة.');

  const approve = (reviewed: Review) => void perform(async signal => {
    const own = reviewed.ownerId === reviewer?.id;
    if (own && !canSelfApprove) return;
    if (!await confirmDialog({ title: 'اعتماد القالب', message:
      (own ? 'هذا القالب من تصميمك. سيُسجّل الاعتماد باسمك دون مراجع آخر. ' : '') +
      'هل فحصت حزمة «' + reviewed.name + '» للمراجعة ' + reviewed.revision + ' وتريد إتاحتها في مكتبة قسمك؟',
      confirmLabel: 'اعتماد القالب', cancelLabel: 'إلغاء' }) || signal.aborted) return;
    await approveGraphicsReview(reviewed.ownerId, reviewed.id, reviewed.revision, reviewed.packageSha256, signal);
    if (signal.aborted) return;
    setSelected(null);
    if (own) setRefreshNumber(n => n + 1);
    setStatus('اعتمدت المراجعة وأصبحت متاحة في المكتبة.');
    try { await refresh(signal); }
    catch { if (!signal.aborted) setError('تمّت الموافقة، لكن القائمة لم تتحدّث بعد. حدّثها يدويًا.'); }
  }, 'لم يؤكّد الخادم الاعتماد. حدّث القائمة قبل إعادة المحاولة.');

  const requestChanges = (item: Review) => void perform(async signal => {
    const note = await promptDialog({ title: 'إعادة «' + item.name + '» للتعديل', label: 'ما المطلوب من المصمم؟',
      message: 'تظهر الملاحظة للمصمم على المراجعة ' + item.revision + ' فقط. الحد الأقصى ١٠٠٠ حرف.',
      required: true, multiline: true, confirmLabel: 'إعادة للمصمم' });
    if (!note?.trim() || signal.aborted) return;
    if (note.trim().length > 1000) { setError('اختصر الملاحظة إلى ١٠٠٠ حرف أو أقل.'); return; }
    await returnGraphicsReview(item.ownerId, item.id, item.revision, item.packageSha256, note.trim(), signal);
    if (signal.aborted) return;
    setSelected(null);
    setStatus('أُعيدت المراجعة للمصمم.');
    try { await refresh(signal); }
    catch { if (!signal.aborted) setError('أُعيد القالب. حدّث قائمة المراجعة.'); }
  }, 'تعذّر تأكيد الإعادة. حدّث القائمة قبل المحاولة مجددًا.');

  const shown = items?.filter(item => !query.trim() || matchesQuery(query, item.name, item.reviewedByName));
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">
      {draft && (!revision || revision.state === 'certification_failed') && <button type="button" className={action} disabled={busy} onClick={submit}>
        {revision ? 'إعادة محاولة التصديق' : 'إرسال المراجعة المحفوظة للتصديق'}</button>}
      <button type="button" className={action} disabled={busy} onClick={() => {
        setSelected(null);
        setPreview(undefined);
        setRefreshNumber(n => n + 1);
        void perform(refresh, 'تعذر تحديث القائمة. حاول مجددًا.');
      }}>تحديث قائمة الجرافيك</button>
    </div>
    {revision && <p role={revision.state === 'certification_failed' ? 'alert' : 'status'} className={revision.state === 'certification_failed' ? 'text-sm text-rose-700' : 'text-sm'}>
      {revision.state === 'pending_certification' ? 'أُرسلت المراجعة ' + revision.revision + ' للتصديق. لم تُعتمد بعد.'
        : revision.state === 'verified_evidence' && canSelfApprove
          ? 'نجح التصديق. افتح القالب في قائمة المراجعة لفحص الحزمة واعتمادها في مكتبة القسم.' : states[revision.state]}
      {revision.changeRequest && <span className="block whitespace-pre-wrap break-words font-bold">{revision.changeRequest}</span>}
    </p>}
    {status && <p role="status" className="text-sm">{status}</p>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {reviewer && <section aria-labelledby="graphics-review-heading" className="space-y-2">
      <h3 id="graphics-review-heading" className="text-base font-bold">بانتظار المراجعة</h3>
      {!queue ? <p className="text-sm">قائمة المراجعة غير محمّلة.</p>
        : queue.length === 0 ? <p className="text-sm">لا توجد مراجعات تنتظر قرارك.</p>
          : <ul className="flex flex-wrap gap-2">{queue.map(item => <li key={item.id}><button type="button" className={action}
            disabled={busy} onClick={() => openReview(item)}>{item.name} · مراجعة {item.revision}{item.ownerId === reviewer.id && ' · من تصميمك'}</button></li>)}</ul>}
      {selected && (selected.ownerId !== reviewer.id || canSelfApprove) && <div className="space-y-2">
        <p className="text-sm">{selected.name} · مراجعة {selected.revision}</p>
        {selected.document && <GraphicsPreview document={selected.document} />}
        <div className="flex flex-wrap gap-2">
          <a className={action} href={graphicsReviewPackageUrl(selected.ownerId, selected.id)}>تنزيل الحزمة للفحص</a>
          <button type="button" className={action} disabled={busy} onClick={() => approve(selected)}>
            {selected.ownerId === reviewer.id ? 'اعتماد قالبي بعد الفحص' : 'اعتماد القالب بعد الفحص'}
          </button>
          {selected.ownerId !== reviewer.id && <button type="button" className={action} disabled={busy} onClick={() => requestChanges(selected)}>إعادة للتعديل</button>}
        </div>
      </div>}
    </section>}
    <section aria-labelledby="graphics-library-heading" className="space-y-2">
      <h3 id="graphics-library-heading" className="text-base font-bold">القوالب المعتمدة</h3>
      {items && items.length > 0 && <input className="min-h-10 w-full max-w-lg rounded-lg border border-slate-300 px-3 text-sm"
        type="search" aria-label="البحث في القوالب المعتمدة" placeholder="ابحث باسم القالب أو المعتمد" value={query} onChange={e => setQuery(e.target.value)} />}
      {items && items.length > 0 && !shown?.length && <p>لا توجد نتائج مطابقة.</p>}
      {items === null ? <p className="text-sm">قائمة المعتمد غير محمّلة.</p>
        : items.length === 0 ? <p className="text-sm">لا توجد قوالب معتمدة في نطاقك.</p>
          : <ul className="space-y-2">{shown?.map(item => <li key={item.id} className="flex flex-wrap items-center gap-2">
            <span className="text-sm">{item.name} · مراجعة {item.revision} · {item.selfApproved ? 'اعتماد ذاتي' : 'اعتماد'} {item.reviewedByName}</span>
            <button type="button" className={action} disabled={busy} aria-expanded={preview?.id === item.id}
              onClick={() => {
                if (preview?.id === item.id) { setPreview(undefined); return; }
                void perform(async signal => {
                  const result = await getApprovedGraphicsFields(item.id, signal);
                  if (signal.aborted) return;
                  if (!result.document || result.revision !== item.revision) {
                    setError('لا تتوفر معاينة داخلية لهذه المراجعة. نزّل الحزمة لفحصها.');
                    return;
                  }
                  setPreview({ id: item.id, document: result.document });
                }, 'تعذّرت معاينة القالب. حدّث قائمة الجرافيك.');
              }}>معاينة</button>
            <a className={action} href={approvedGraphicsPackageUrl(item.id)} aria-label={'تنزيل حزمة ' + item.name}>تنزيل الحزمة</a>
            {preview?.id === item.id && <div className="w-full space-y-2">
              <GraphicsPreview document={preview.document} />
              {onDuplicate && <button type="button" className={action} onClick={() => onDuplicate(preview.document)}>نسخ إلى مسوداتي</button>}
            </div>}
          </li>)}</ul>}
    </section>
  </div>;
}
