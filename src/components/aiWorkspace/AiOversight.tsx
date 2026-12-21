import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../services/http';
import { oversightReasons, type OversightRead, type OversightThread } from '../../shared/aiWorkspace';

export function AiOversight({ close }: { close: () => void }) {
  const [reason, setReason] = useState('');
  const [result, setResult] = useState<OversightRead>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const clear = () => {
      request.current?.abort();
      request.current = null;
      setBusy(false);
      setResult(undefined);
    };
    const hide = () => { if (document.hidden) clear(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('offline', clear);
    return () => {
      request.current?.abort();
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('offline', clear);
    };
  }, []);
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(undefined), 120000);
    return () => clearTimeout(timer);
  }, [result]);
  async function read(selected?: OversightThread, after?: string) {
    if (!reason || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setResult(undefined);
    setError('');
    setBusy(true);
    try {
      const { data } = await apiFetch<{ data: OversightRead }>('/api/v1/ai-workspace/oversight', {
        method: 'POST', signal: controller.signal, cache: 'no-store',
        json: { reason, after, ...(selected && { selection: { id: selected.id, ownerId: selected.ownerId } }) },
      });
      if (!controller.signal.aborted) setResult(data);
    } catch {
      if (!controller.signal.aborted) setError('تعذّر التحقق من صلاحية الاطلاع أو المحادثة.');
    } finally {
      if (!controller.signal.aborted) { setBusy(false); request.current = null; }
    }
  }
  return <section className="min-h-0 space-y-3 overflow-auto p-3 text-sm" aria-label="الكل للقراءة فقط">
    <button className="min-h-11 font-bold underline" type="button" onClick={close}>العودة إلى محادثاتي</button>
    <h2 className="font-bold">الكل (للقراءة فقط)</h2>
    <p>المحادثات التي وافق أصحابها على إشراف مدير النظام ضمن المحطة والقسم. يُسجّل اسمك وسبب الاطلاع عند عرض القائمة وكل محادثة.</p>
    <label className="grid gap-1">سبب الاطلاع
      <select disabled={busy} className="min-h-11 rounded-lg border bg-white px-2 text-slate-900" value={reason}
        onChange={event => { setReason(event.target.value); setResult(undefined); }}>
        <option value="">اختر سببًا</option>
        {Object.entries(oversightReasons).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
    <button className="min-h-11 font-bold underline" disabled={busy || !reason} type="button" onClick={() => void read()}>
      {busy ? 'جارٍ التحقق…' : 'تسجيل السبب وعرض القائمة'}
    </button>
    {error && <p role="alert">{error}</p>}
    {result?.threads?.map(item => <button className="block min-h-11 w-full border-b text-start" key={item.id}
      type="button" onClick={() => void read(item)}>{item.name} · {new Date(item.updatedAt).toLocaleString('ar')}</button>)}
    {result?.next && <button className="min-h-11 underline" type="button" onClick={() => void read(undefined, result.next)}>الصفحة التالية</button>}
    {result?.threads?.length === 0 && <p>لا توجد محادثات متاحة في هذه الصفحة.</p>}
    {result?.turns?.map((turn, i) => <article className="space-y-2 border-b py-3 [overflow-wrap:anywhere]" key={i}>
      <h3 className="font-semibold">رسالة · {new Date(turn.createdAt).toLocaleString('ar')}</h3>
      <p dir="auto" className="whitespace-pre-wrap">{turn.input}</p>
      <h3 className="font-semibold">رد المساعد</h3>
      <p dir="auto" className="whitespace-pre-wrap">{turn.output}</p>
    </article>)}
    {result?.turns?.length === 0 && <p>لا توجد رسائل مكتملة في المحادثة.</p>}
  </section>;
}
