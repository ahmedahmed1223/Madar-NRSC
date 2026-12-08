import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, apiFetch } from '../../services/http';

const messages: Readonly<Record<string, string>> = {
  disabled: 'فحص الاتصال معطّل في إعدادات الخادم.',
  'not-configured': 'لم يُضبط اتصال OpenAI على الخادم.',
  verified: 'استجاب OpenAI للنموذج المضبوط. لم تُختبر إمكانية توليد النصوص.',
  'authentication-failed': 'رفض OpenAI بيانات الاتصال. راجع إعدادات الخادم.',
  'rate-limited': 'بلغ الفحص حدّ الطلبات. حاول لاحقًا.',
  timeout: 'انتهت مهلة الفحص. يمكنك إعادة المحاولة.',
  unavailable: 'تعذّر التحقق من الاتصال. يمكنك إعادة المحاولة.',
  forbidden: 'لا تملك صلاحية فحص الاتصال.',
  unsupported: 'الفحص غير متاح على هذا الإصدار من الخادم.',
};

export function OpenAiConnectionCheck({ availability }: { availability: unknown }) {
  const heading = useId();
  const help = useId();
  const request = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [state, setState] = useState('');
  useEffect(() => () => request.current?.abort(), []);
  if (availability !== 'available' && availability !== 'disabled' && availability !== 'not-configured') return null;

  const visibleState = availability === 'available' ? state : availability;
  const offered = !['disabled', 'not-configured', 'forbidden', 'unsupported'].includes(visibleState);

  async function check() {
    if (!offered || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setState('');
    try {
      const reply = await apiFetch<{ success?: boolean; check?: { provider?: string; capability?: string; state?: string } }>(
        '/api/v1/admin/ai/providers/openai/check', { method: 'POST', json: {}, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const result = reply?.check;
      setState(reply?.success === true && result?.provider === 'openai' && result.capability === 'model-lookup' &&
        typeof result.state === 'string' && Object.hasOwn(messages, result.state) ? result.state : 'unavailable');
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = error instanceof ApiError ? error.status : 0;
      setState(status === 403 ? 'forbidden' : status === 404 ? 'unsupported' : status === 429 ? 'rate-limited' : 'unavailable');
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
      <button type="button" aria-describedby={help} disabled={pending} onClick={() => void check()}
        className="min-h-11 shrink-0 rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60">
        فحص الاتصال
      </button>
    </div>}
    <p role="status" className="empty:hidden mt-2 text-sm leading-relaxed text-slate-700">
      {pending ? 'جارٍ فحص الاتصال…' : messages[visibleState]}
    </p>
  </div>;
}
