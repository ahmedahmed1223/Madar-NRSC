import { useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError } from '../../services/http';
import { observeWorkspaceAssistantInvalidation } from '../../services/workspaceAssistant';
import { dataStore } from '../../services/dataStore';
import type { CopilotWorkspace } from '../../shared/aiReview';
import { aiAttemptPoints } from '../../shared/aiPoints';

const button = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 disabled:opacity-50';
type Excerpt = { lines: { number: number; text: string }[]; truncated: boolean };
type Limits = { maxBytes: number; binary: boolean };

export function AiFieldDocument({ workspace }: { workspace: CopilotWorkspace }) {
  const [open, setOpen] = useState(false);
  return <details className="min-w-0 rounded-xl border border-slate-200 p-3 text-sm text-slate-900"
    onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer py-2 font-semibold">استخراج نص وأرقام من مرفق · +{aiAttemptPoints('ATTACHMENT')} نقطة</summary>
    {open && <DocumentReader key={workspace} workspace={workspace} />}
  </details>;
}

function DocumentReader({ workspace }: { workspace: CopilotWorkspace }) {
  const endpoint = '/api/v1/ai/document?workspace=' + workspace;
  const [limits, setLimits] = useState<Limits>();
  const [file, setFile] = useState<File>();
  const [excerpt, setExcerpt] = useState<Excerpt>();
  const [numbers, setNumbers] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const ticket = useRef<string | undefined>(undefined);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    function abort() { controller.abort(); active.current?.abort(); }
    const stop = observeWorkspaceAssistantInvalidation(listener => dataStore.subscribe(listener), () => {
      abort();
      setLimits(undefined);
      setFile(undefined);
      setExcerpt(undefined);
      setFeedback('تغيّر نطاق الحساب. أعد فتح المرفقات.');
    });
    void apiFetch<{ data: Limits }>(endpoint, { cache: 'no-store', signal: controller.signal }).then(reply => {
      if (!controller.signal.aborted) setLimits(reply.data);
    }).catch(error => {
      if (!controller.signal.aborted) setFeedback(error instanceof ApiError ? error.message : 'تعذّر قراءة سياسة المرفقات. أعد فتح المرفقات.');
    });
    return () => { stop(); abort(); };
  }, [endpoint]);

  function reset() {
    setFile(undefined);
    setExcerpt(undefined);
    setNumbers(false);
    ticket.current = undefined;
    setFeedback('');
    if (picker.current) picker.current.value = '';
  }
  async function read() {
    if (!file || !limits || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setFeedback('');
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    try {
      ticket.current ??= (await apiFetch<{ data: { key: string } }>('/api/v1/ai/request-key', { signal, cache: 'no-store' })).data.key;
      const extension = file.name.split('.').pop()!.toLowerCase();
      const response = await apiFetch<{ data: Excerpt }>(endpoint + '&extension=' + encodeURIComponent(extension), {
        method: 'POST', body: file, signal, cache: 'no-store',
        headers: { 'Content-Type': 'application/octet-stream', 'Idempotency-Key': ticket.current },
      });
      if (!signal.aborted) setExcerpt(response.data);
    } catch (error) {
      if (!controller.signal.aborted) setFeedback(error instanceof ApiError ? error.message : 'انقطع الاتصال أو انتهت المهلة. أعد المحاولة بالملف نفسه لتفادي الخصم المكرر.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      active.current = null;
    }
  }
  const lines = excerpt?.lines.filter(line => !numbers || /\p{N}/u.test(line.text)) ?? [];
  return <div className="min-w-0 space-y-2">
    <p>يستخرج خادم مدار النص محليًا ولا يحفظ الملف أو يرسله إلى مزوّد خارجي. القراءة مستقلة عن أوامر / والمحادثة.</p>
    {limits && <>
      <p>TXT وMD وCSV بترميز UTF-8 · حتى {limits.maxBytes / 1048576} ميغابايت. {limits.binary
        ? 'يدعم أيضًا PDF النصي وJPEG وPNG. راجع دقة قراءة الصور.' : 'استخراج PDF والصور المعزول غير مفعّل.'}</p>
      <input type="file" ref={picker} aria-label="اختر مستندًا ميدانيًا" className="block w-full py-2" disabled={busy}
        accept={limits.binary ? '.txt,.md,.csv,.pdf,.jpg,.jpeg,.png' : '.txt,.md,.csv'} onChange={event => {
          const selected = event.target.files?.[0];
          reset();
          if (!selected) return;
          if (!selected.size || selected.size > limits.maxBytes) setFeedback('الملف فارغ أو أكبر من الحد المسموح.');
          else setFile(selected);
        }} />
      {file && <div className="flex flex-wrap items-center gap-2">
        <bdi className="break-all">{file.name}</bdi>
        {!excerpt && <button type="button" className={button} disabled={busy} onClick={() => void read()}>
          {busy ? 'جارٍ الاستخراج…' : 'استخراج محلي · +' + aiAttemptPoints('ATTACHMENT') + ' نقطة لكل محاولة مقبولة'}
        </button>}
        <button type="button" disabled={busy} className={button} onClick={reset}>إزالة المرفق</button>
      </div>}
    </>}
    {excerpt && <>
      <p>راجع الأسطر في الملف الأصلي قبل استخدامها. {excerpt.truncated && 'المعاينة محدودة بأول 300 سطر أو 12 ألف حرف.'}</p>
      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={numbers}
        onChange={event => setNumbers(event.target.checked)} />الأسطر التي تتضمن أرقامًا فقط</label>
      <div className="max-h-64 overflow-auto rounded-lg bg-slate-50 p-2">
        {lines.map(line => <p key={line.number} className="whitespace-pre-wrap break-words"><bdi>[{line.number}]</bdi> <bdi>{line.text}</bdi></p>)}
        {!lines.length && <p>لا تظهر أرقام في المقتطف.</p>}
      </div>
      <button type="button" className={button} disabled={!lines.length} onClick={async () => {
        try {
          await navigator.clipboard.writeText(lines.map(line => '[' + file?.name + ' · ' + line.number + '] ' + line.text).join('\n'));
          setFeedback('نُسخت الأسطر الظاهرة مع اسم الملف وأرقام الأسطر.');
        } catch { setFeedback('تعذّر النسخ. حدّد الأسطر وانسخها يدويًا.'); }
      }}>نسخ المقتطف مع مراجع الأسطر</button>
    </>}
    {feedback && <p role="status" className="text-amber-800">{feedback}</p>}
  </div>;
}
