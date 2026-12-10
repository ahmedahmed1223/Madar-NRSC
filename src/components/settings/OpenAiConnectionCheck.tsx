import { useEffect, useId, useRef, useState } from 'react';
import { z } from 'zod';
import { Modal } from '../common/Modal';
import { ApiError, apiFetch } from '../../services/http';

const messages: Readonly<Record<string, string>> = {
  disabled: 'فحص الاتصال معطّل في إعدادات الخادم.',
  'not-configured': 'لم يُضبط اتصال OpenAI على الخادم.',
  'credential-unavailable': 'مرجع OpenAI المحدّد في الخزنة غير متاح للفحص.',
  'review-invalid': 'انتهت المراجعة أو تغيّر المرجع. افتح مراجعة جديدة.',
  verified: 'استجاب OpenAI للنموذج المضبوط. لم تُختبر إمكانية توليد النصوص.',
  'authentication-failed': 'رفض OpenAI بيانات الاتصال. راجع إعدادات الخادم.',
  'rate-limited': 'بلغ الفحص حدّ الطلبات. حاول لاحقًا.',
  timeout: 'انتهت مهلة الفحص. يمكنك إعادة المحاولة.',
  unavailable: 'تعذّر التحقق من الاتصال. يمكنك إعادة المحاولة.',
  forbidden: 'لا تملك صلاحية فحص الاتصال.',
  unsupported: 'الفحص غير متاح على هذا الإصدار من الخادم.',
};

const endpoint = '/api/v1/admin/ai/providers/openai/check';
const reviewData = z.object({
  success: z.literal(true),
  data: z.object({
    provider: z.literal('openai'), capability: z.literal('model-lookup'),
    model: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/),
    profile: z.object({ id: z.uuidv4(), revision: z.int().positive() }),
    review: z.object({
      expiresAt: z.int().positive(),
      nonce: z.string().regex(/^[a-f0-9]{32}$/),
      proof: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  }),
});
type Review = z.infer<typeof reviewData>['data'];
const number = new Intl.NumberFormat('ar', { numberingSystem: 'arab', useGrouping: false });
const button = 'min-h-11 shrink-0 rounded-lg border px-3 text-sm font-bold focus-visible:outline-2 focus-visible:outline-blue-600 aria-disabled:opacity-60';
const secondary = button + ' border-slate-300 text-slate-800 hover:bg-slate-50';

export function OpenAiConnectionCheck({ availability, reviewRequired = false }: { availability: unknown; reviewRequired?: boolean }) {
  const heading = useId();
  const help = useId();
  const request = useRef<AbortController | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [state, setState] = useState('');
  const [review, setReview] = useState<Review>();
  useEffect(() => () => request.current?.abort(), []);
  if (availability !== 'available' && availability !== 'disabled' && availability !== 'not-configured' &&
      availability !== 'credential-unavailable') return null;

  const visibleState = availability === 'available' ? state : availability;
  const offered = !['disabled', 'not-configured', 'credential-unavailable', 'forbidden', 'unsupported'].includes(visibleState);

  async function check(confirmation?: Review['review']) {
    if (!offered || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setState('');
    if (confirmation) setReview(undefined);
    try {
      if (reviewRequired && !confirmation) {
        const response = await apiFetch<unknown>(endpoint + '-review', { method: 'POST', json: {}, signal: controller.signal });
        if (!controller.signal.aborted) setReview(reviewData.parse(response).data);
        return;
      }
      const reply = await apiFetch<{ success?: boolean; check?: { provider?: string; capability?: string; state?: string } }>(
        endpoint, { method: 'POST', json: confirmation ? { review: confirmation } : {}, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const result = reply?.check;
      setState(reply?.success === true && result?.provider === 'openai' && result.capability === 'model-lookup' &&
        typeof result.state === 'string' && Object.hasOwn(messages, result.state) ? result.state : 'unavailable');
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = error instanceof ApiError ? error.status : 0;
      setState(status === 403 ? 'forbidden' : status === 404 ? 'unsupported' : status === 429 ? 'rate-limited' :
        status === 409 && reviewRequired ? 'review-invalid' : 'unavailable');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return <div role="region" aria-labelledby={heading} className="border-t border-slate-200 pt-4">
    <h3 id={heading} className="text-sm font-bold text-slate-900">فحص اتصال OpenAI</h3>
    {offered && <div className="mt-1 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
      <p id={help} className="min-w-0 flex-1 basis-56 text-sm leading-relaxed text-slate-600">
        يستعلم الخادم من OpenAI عن معرّف النموذج المضبوط. لا يُرسل محتوى تحريريًا ولا يولّد نصًا.
      </p>
      <button type="button" aria-describedby={help} aria-disabled={pending || !!review || undefined} onClick={() => { if (!review) void check(); }}
        className={secondary}>
        {reviewRequired ? 'مراجعة الفحص' : 'فحص الاتصال'}
      </button>
    </div>}
    <p role="status" className="empty:hidden mt-2 text-sm leading-relaxed text-slate-700">
      {pending ? 'جارٍ فحص الاتصال…' : messages[visibleState]}
    </p>
    <Modal isOpen={!!review} title="مراجعة فحص OpenAI" maxWidth="md" initialFocusRef={cancelButton} onClose={() => setReview(undefined)}>
      {review && <>
        <p className="text-sm leading-relaxed text-slate-700">يستعلم الفحص عن بيانات النموذج باستخدام مرجع الخزنة المحدّد.</p>
        <dl className="mt-3 divide-y divide-slate-200 border-y border-slate-200 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2 py-2">
            <dt className="text-slate-700">النموذج</dt><dd className="min-w-0 break-all font-semibold"><bdi>{review.model}</bdi></dd>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2 py-2">
            <dt className="text-slate-700">مرجع الخزنة</dt><dd className="min-w-0 break-all font-mono text-xs"><bdi>{review.profile.id}</bdi></dd>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2 py-2">
            <dt className="text-slate-700">إصدار المرجع</dt><dd className="font-semibold">{number.format(review.profile.revision)}</dd>
          </div>
        </dl>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button ref={cancelButton} type="button" className={secondary} onClick={() => setReview(undefined)}>إلغاء</button>
          <button type="button" className={button + ' border-blue-700 bg-blue-700 text-white hover:bg-blue-800'}
            onClick={() => void check(review.review)}>تأكيد الفحص</button>
        </div>
      </>}
    </Modal>
  </div>;
}
