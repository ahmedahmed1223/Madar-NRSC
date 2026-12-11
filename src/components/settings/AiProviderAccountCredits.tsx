import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { Modal } from '../common/Modal';
import { ApiError, apiFetch } from '../../services/http';

const url = '/api/v1/admin/ai/providers/openrouter/credits';
const proof = z.object({ nonce: z.string(), expiresAt: z.int(), proof: z.string() });
const reviewReply = z.object({ success: z.literal(true), data: z.object({
  provider: z.literal('openrouter'), capability: z.literal('account-credits'), review: proof,
}) });
const amount = z.string().regex(/^\d+(?:\.\d+)?$/);
const creditReply = z.object({ success: z.literal(true), data: z.discriminatedUnion('state', [
  z.object({ state: z.literal('available'), provider: z.literal('openrouter'), currency: z.literal('USD'),
    purchased: amount, used: amount, remaining: z.string().regex(/^-?\d+(?:\.\d+)?$/) }),
  z.object({ state: z.enum(['authentication-failed', 'rate-limited', 'timeout', 'unavailable']), provider: z.literal('openrouter') }),
]) });
const button = 'min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60';
const errors = {
  'authentication-failed': 'يتطلب عرض الرصيد مفتاح إدارة OpenRouter بإذن قراءة الفوترة.',
  'rate-limited': 'بلغ طلب الرصيد الحد المتاح. حاول لاحقًا.',
  timeout: 'انتهت مهلة قراءة الرصيد.',
  unavailable: 'تعذّرت قراءة رصيد OpenRouter.',
};

export function AiProviderAccountCredits() {
  const active = useRef<AbortController | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [review, setReview] = useState<z.infer<typeof proof>>();
  const [data, setData] = useState<Extract<z.infer<typeof creditReply>['data'], { state: 'available' }>>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => () => active.current?.abort(), []);

  async function load(confirmed?: z.infer<typeof proof>) {
    if (active.current) return;
    const current = new AbortController();
    active.current = current;
    setMessage('');
    setBusy(true);
    try {
      if (!confirmed) {
        const response = await apiFetch<unknown>(url + '-review', { signal: current.signal, method: 'POST', json: {} });
        if (!current.signal.aborted) setReview(reviewReply.parse(response).data.review);
        return;
      }
      setReview(undefined);
      setData(undefined);
      const response = await apiFetch<unknown>(url, {
        signal: current.signal, method: 'POST', json: { review: confirmed },
      });
      if (current.signal.aborted) return;
      const result = creditReply.parse(response).data;
      if (result.state === 'available') setData(result);
      else setMessage(errors[result.state]);
    } catch (error) {
      if (current.signal.aborted) return;
      setMessage(error instanceof ApiError && error.status === 503 && !confirmed
        ? 'اختر مرجع فحص OpenRouter بمفتاح إدارة يتيح قراءة الفوترة.'
        : error instanceof ApiError && error.status === 409 ? 'تغيّر الاتصال أو انتهت مهلة المراجعة.'
        : errors.unavailable);
    } finally {
      active.current = null;
      if (!current.signal.aborted) setBusy(false);
    }
  }

  return <section aria-label="رصيد OpenRouter" className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
    <h3 className="text-sm font-bold">رصيد OpenRouter</h3>
    <p className="text-xs leading-relaxed text-slate-700">يعرض رصيد حساب المزوّد عبر اتصال فحص مخوّل لقراءة الفوترة. ميزانية مدار تظهر في إعدادات الخدمة.</p>
    <button type="button" className={button} disabled={busy} onClick={() => void load()}>{busy ? 'جارٍ التحقق…' : 'فحص رصيد OpenRouter'}</button>
    {message && <p role="status" className="text-xs text-slate-700">{message}</p>}
    {data && <dl className="grid gap-2 text-sm sm:grid-cols-3">
      {([['المتاح', data.remaining], ['المستخدم', data.used], ['المشترى', data.purchased]] as const).map(([label, value]) =>
        <div key={label}><dt className="text-xs text-slate-700">{label}</dt><dd className="font-semibold"><bdi>{value} {data.currency}</bdi></dd></div>)}
    </dl>}
    <Modal isOpen={!!review} onClose={() => setReview(undefined)} maxWidth="md" initialFocusRef={cancel} title="مراجعة فحص رصيد OpenRouter">
      <p className="text-sm text-slate-700">يقرأ مدار رصيد الحساب من OpenRouter باستخدام مرجع الفحص المحدّد.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button ref={cancel} type="button" className={button} onClick={() => setReview(undefined)}>إلغاء</button>
        <button type="button" className="min-h-11 rounded-lg bg-blue-700 px-3 text-sm font-bold text-white"
          onClick={() => { if (review) void load(review); }}>قراءة الرصيد</button>
      </div>
    </Modal>
  </section>;
}
