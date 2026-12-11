import { useEffect, useId, useRef, useState } from 'react';
import { z } from 'zod';
import { Modal } from '../common/Modal';
import { ApiError, apiFetch } from '../../services/http';
import { aiServiceProvider } from '../../shared/aiServicePreferences';

type Provider = z.infer<typeof aiServiceProvider>;
const approval = z.object({
  nonce: z.string().regex(/^[a-f0-9]{32}$/),
  expiresAt: z.int().positive(),
  proof: z.string().regex(/^[a-f0-9]{64}$/),
});
const reviewReply = z.object({ success: z.literal(true), data: z.object({
  provider: aiServiceProvider, capability: z.literal('model-directory'),
  profile: z.object({ id: z.uuid(), revision: z.int().positive() }).nullable(),
  review: approval.nullable(),
}) });
const quotedPrice = z.string().max(80).regex(/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/);
const modelInfo = z.object({
  id: z.string().min(1).max(160), title: z.string().max(200).optional(),
  contextTokens: z.int().positive().optional(), inputTokenLimit: z.int().positive().optional(),
  outputTokenLimit: z.int().positive().optional(), inputModalities: z.array(z.string()).max(40).optional(),
  outputModalities: z.array(z.string()).max(40).optional(), capabilities: z.array(z.string()).max(80).optional(),
  prices: z.object({ currency: z.literal('USD'), unit: z.literal('token'), input: quotedPrice.optional(),
    output: quotedPrice.optional(), cacheRead: quotedPrice.optional(), cacheWrite: quotedPrice.optional() }).optional(),
});
const directoryReply = z.object({ success: z.literal(true), data: z.object({
  provider: aiServiceProvider, state: z.string(), partial: z.boolean(),
  models: z.array(modelInfo).max(500),
}) });
const descriptions: Record<string, string> = {
  disabled: 'فعّل فحص الاتصال لهذا المزوّد واحفظ إعدادات الخدمة أولًا.',
  'not-configured': 'أضف اتصالًا مفعّلًا لفحص هذا المزوّد.',
  'authentication-failed': 'رفض المزوّد مفتاح الاتصال. راجع المفتاح المحفوظ.',
  'rate-limited': 'بلغ المزوّد حد الطلبات. حاول لاحقًا.',
  timeout: 'انتهت مهلة تحميل النماذج. حاول مرة أخرى.',
  unavailable: 'تعذّرت قراءة قائمة النماذج. حاول مرة أخرى.',
};
const button = 'min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60';

export function AiProviderModelDirectory({ provider, label, selected, onChoose }: {
  provider: Provider; label: string; selected: string; onChoose: (model: string) => void;
}) {
  const path = '/api/v1/admin/ai/providers/' + provider + '/models';
  const control = useRef<AbortController | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const choiceId = useId();
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<z.infer<typeof reviewReply>['data']>();
  const [result, setResult] = useState<z.infer<typeof directoryReply>['data']>();
  const [message, setMessage] = useState('');
  useEffect(() => () => control.current?.abort(), []);

  async function request(confirmed?: NonNullable<typeof review>) {
    if (control.current) return;
    const active = new AbortController();
    control.current = active;
    setBusy(true);
    setMessage('');
    try {
      if (!confirmed) {
        const response = await apiFetch<unknown>(path + '-review', { method: 'POST', json: {}, signal: active.signal });
        if (active.signal.aborted) return;
        const plan = reviewReply.parse(response).data;
        if (plan.provider !== provider || Boolean(plan.profile) !== Boolean(plan.review)) throw new Error('Unexpected model review');
        setReview(plan);
        return;
      }
      setReview(undefined);
      const response = await apiFetch<unknown>(path, {
        method: 'POST', json: confirmed.review ? { review: confirmed.review } : {}, signal: active.signal,
      });
      if (active.signal.aborted) return;
      const next = directoryReply.parse(response).data;
      if (next.provider !== provider) throw new Error('Unexpected model provider');
      setResult(next.state === 'available' ? next : undefined);
      setMessage(next.state === 'available'
        ? next.models.length ? next.partial ? 'القائمة جزئية. يمكنك إدخال معرّف نموذج آخر يدويًا.' : '' : 'لم يُرجع المزوّد نماذج نصية.'
        : descriptions[next.state] || descriptions.unavailable);
    } catch (error) {
      if (active.signal.aborted) return;
      setResult(undefined);
      setMessage(error instanceof ApiError && error.status === 409 ? 'تغيّر الاتصال أو انتهت المراجعة. افتح مراجعة جديدة.'
        : error instanceof ApiError && error.status === 403 ? 'لا تملك صلاحية قراءة نماذج هذا المزوّد.'
        : error instanceof ApiError && error.status === 503 && !confirmed ? 'أضف اتصالًا للفحص وفعّل فحص الاتصال لهذا المزوّد.'
        : descriptions.unavailable);
    } finally {
      control.current = null;
      if (!active.signal.aborted) setBusy(false);
    }
  }

  const model = result?.models.find(item => item.id === selected);
  return <div className="space-y-2">
    <button type="button" className={button} aria-label={'استعراض نماذج ' + label} disabled={busy}
      onClick={() => void request()}>{busy ? 'جارٍ التحميل…' : 'استعراض النماذج'}</button>
    {message && <p role="status" className="text-xs leading-relaxed text-slate-700">{message}</p>}
    {!!result?.models.length && <div className="grid gap-1">
      <label htmlFor={choiceId} className="text-xs font-semibold text-slate-700">اختر من نماذج {label}</label>
      <select id={choiceId} dir="ltr" className="min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm"
        value={model?.id ?? ''} onChange={event => { if (event.target.value) onChoose(event.target.value); }}>
        <option value="">اختر نموذجًا</option>
        {result.models.map(entry => <option key={entry.id} value={entry.id}>{entry.title ? entry.title + ' · ' + entry.id : entry.id}</option>)}
      </select>
    </div>}
    {model && <div className="space-y-1 text-xs text-slate-700">
      {[['السياق', model.contextTokens], ['حد الإدخال', model.inputTokenLimit], ['حد الإخراج', model.outputTokenLimit]]
        .filter(([, value]) => value !== undefined).map(([name, value]) =>
          <p key={String(name)}>{name} <bdi>{Number(value).toLocaleString('ar')}</bdi> وحدة نصية</p>)}
      {!!model.inputModalities?.length && <p>مدخلات <bdi>{model.inputModalities.join(' · ')}</bdi></p>}
      {!!model.outputModalities?.length && <p>مخرجات <bdi>{model.outputModalities.join(' · ')}</bdi></p>}
      {!!model.capabilities?.length && <p>قدرات معلنة <bdi>{model.capabilities.join(' · ')}</bdi></p>}
      {model.prices && <div className="space-y-1">
        <p>أسعار استرشادية بالدولار لكل وحدة نصية</p>
        {([['input', 'الإدخال'], ['output', 'الإخراج'], ['cacheRead', 'قراءة من التخزين المؤقت'], ['cacheWrite', 'كتابة إلى التخزين المؤقت']] as const)
          .filter(([key]) => model.prices?.[key] !== undefined).map(([key, label]) =>
            <p key={key}>{label} <bdi>{model.prices?.[key]}</bdi></p>)}
      </div>}
    </div>}
    <Modal isOpen={!!review} onClose={() => setReview(undefined)} initialFocusRef={cancelButton}
      maxWidth="md" title={'مراجعة استعراض نماذج ' + label}>
      <p className="text-sm leading-relaxed text-slate-700">يطلب مدار قائمة النماذج من اتصال المزوّد المحدّد. لا يرسل نصًا للتوليد.</p>
      {review?.profile && <p className="mt-2 text-xs text-slate-700">نسخة الاتصال {review.profile.revision.toLocaleString('ar')}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" ref={cancelButton} className={button} onClick={() => setReview(undefined)}>إلغاء</button>
        <button type="button" className="min-h-11 rounded-lg bg-blue-700 px-3 text-sm font-bold text-white focus-visible:outline-2 focus-visible:outline-blue-600"
          onClick={() => { if (review) void request(review); }}>تحميل النماذج</button>
      </div>
    </Modal>
  </div>;
}
