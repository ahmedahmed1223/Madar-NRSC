import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Modal } from '../common/Modal';
import { dataStore } from '../../services/dataStore';
import { ApiError, apiFetch } from '../../services/http';
import type { IdeaSeed } from '../preparation/StudioIdeaBank';
import type { WireIdeaReceipt, WireIdeaReview } from '../../shared/wireEditorialIdea';

interface Props {
  wireId: string;
  userId: string;
  onClose: () => void;
  onKeepIdea?: (seed: IdeaSeed) => void;
}

const subscribeWorkspace = (notify: () => void) => dataStore.subscribe(notify);
const secondary = 'inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50';

export function WireEditorialIdeaModal(props: Props) {
  const entry = useSyncExternalStore(subscribeWorkspace, () => dataStore.workspaceEntryScope(props.userId), () => null);
  return <Modal isOpen onClose={props.onClose} title="فكرة متابعة" maxWidth="lg">
    {entry ? <WireIdeaReviewContent key={JSON.stringify([entry, props.wireId])} {...props} entry={entry} />
      : <p role="status" className="text-sm text-slate-700">اتصل بمدار لمراجعة الفكرة.</p>}
  </Modal>;
}

function WireIdeaReviewContent({ wireId, userId, entry, onKeepIdea }: Props & { entry: string }) {
  const [review, setReview] = useState<WireIdeaReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(false);
  const [decision, setDecision] = useState<'declined' | 'deferred' | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const url = '/api/v1/wires/' + encodeURIComponent(wireId) + '/editorial-idea';

  const execute = useCallback(async <T,>(
    request: (signal: AbortSignal) => Promise<{ data: T }>, resolve: (data: T) => void, accepting = false,
  ) => {
    if (inFlight.current || dataStore.workspaceEntryScope(userId) !== entry) return;
    const controller = new AbortController();
    inFlight.current = controller;
    const current = () => inFlight.current === controller && !controller.signal.aborted &&
      dataStore.workspaceEntryScope(userId) === entry;
    setBusy(true);
    setError('');
    try {
      const { data } = await request(controller.signal);
      if (current()) resolve(data);
    } catch (failure) {
      if (!current()) return;
      const declined = failure instanceof ApiError && [400, 403, 404, 409].includes(failure.status);
      setRetry(accepting && !declined);
      if (accepting && declined) setReview(null);
      setError(accepting && !declined ? 'تعذّر تأكيد النتيجة. أعد محاولة الاعتماد لاسترجاع الإيصال.'
        : failure instanceof ApiError ? failure.message : 'تعذّر تحميل الفكرة. أعد المراجعة.');
    } finally {
      if (current()) {
        inFlight.current = null;
        setBusy(false);
      }
    }
  }, [entry, userId]);

  const inspect = useCallback(() => {
    setReview(null);
    setRetry(false);
    setDecision(null);
    void execute(signal => apiFetch<{ data: WireIdeaReview }>(url, { signal }), data => {
      if (data.scope.userId === userId && data.scope.dbId === dataStore.workspaceDatabase(userId) && data.source.id === wireId) {
        setReview(data);
      }
    });
  }, [execute, url, userId, wireId]);

  useEffect(() => {
    inspect();
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [inspect]);

  const accept = () => {
    if (!review?.canAccept || review.receipt || decision) return;
    const { scope, sourceVersion } = review;
    if (scope.userId !== userId || scope.dbId !== dataStore.workspaceDatabase(userId)) return;
    void execute(signal => apiFetch<{ data: WireIdeaReceipt }>(url, {
      method: 'POST', signal, json: { scope, sourceVersion },
    }), receipt => {
      if (receipt.wireId !== wireId || receipt.sourceVersion !== sourceVersion) return;
      setReview(current => current ? { ...current, receipt } : current);
      setRetry(false);
    }, true);
  };

  return <div className="space-y-4 text-sm text-slate-700">
    {busy && <p role="status">{review ? 'جارٍ تأكيد الاعتماد…' : 'جارٍ تحميل فكرة المتابعة…'}</p>}
    {error && <p role="alert" className="text-rose-700">{error}</p>}
    {!review && !busy && <button type="button" onClick={inspect} className={secondary}>إعادة المراجعة</button>}
    {review && <>
      <h4 className="text-base font-bold text-slate-900 wrap-anywhere">{review.title}</h4>
      <dl className="space-y-2 rounded-lg bg-slate-50 p-3">
        <div>
          <dt className="text-xs font-bold text-slate-800">المصدر المسجّل</dt>
          <dd className="wrap-anywhere"><a className="font-semibold text-blue-700 hover:underline" href={'/wires/' + encodeURIComponent(review.source.id)}>{review.source.title}</a> · {review.source.name}</dd>
        </div>
        <div><dt className="text-xs font-bold text-slate-800">سبب الاقتراح</dt><dd>{review.reason}</dd></div>
        <div><dt className="text-xs font-bold text-slate-800">سؤال المتابعة</dt><dd>{review.question}</dd></div>
      </dl>
      {review.receipt ? <div className="space-y-2">
        <p role="status" className="font-semibold text-slate-800">حُفظت مسودة الفكرة.</p>
        <a className={primary} href={'/news/' + encodeURIComponent(review.receipt.draftId)}>فتح المسودة</a>
      </div> : decision ? <p role="status">{decision === 'declined' ? 'رُفضت الفكرة في هذه المراجعة.' : 'أُجّلت الفكرة في هذه المراجعة.'}</p>
        : review.canAccept ? <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={accept} className={primary} disabled={busy}>
            {retry ? 'إعادة محاولة الاعتماد' : 'اعتماد وإنشاء مسودة'}
          </button>
          {!retry && <>
            {onKeepIdea && <button type="button" className={secondary} disabled={busy} onClick={() => onKeepIdea({
              title: review.title, angle: review.question, reason: review.reason,
              source: { wireId, version: review.sourceVersion },
            })}>حفظ في بنك الأفكار</button>}
            <button type="button" onClick={() => setDecision('deferred')} className={secondary} disabled={busy}>تأجيل الفكرة</button>
            <button type="button" onClick={() => setDecision('declined')} className={secondary} disabled={busy}>رفض الفكرة</button>
          </>}
        </div> : <p>إنشاء المسودة يتطلب صلاحية كتابة الأخبار في هذه المحطة.</p>}
    </>}
  </div>;
}
