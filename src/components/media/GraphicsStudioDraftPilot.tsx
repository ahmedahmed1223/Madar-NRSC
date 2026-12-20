import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { listGraphicsDrafts, openGraphicsDraft, saveGraphicsDraft, type GraphicsDraftSummary } from '../../services/graphicsStudioDraftsApi';
import { GraphicsStudioWorkflow } from './GraphicsStudioWorkflow';
import { readOgrafStudioArchive } from '../../shared/ografStudioArchiveBridge';

type Session = { id: string; nonce: string; revision: number; source?: string };
const action = 'inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-900 hover:bg-slate-50 disabled:opacity-50';

export function GraphicsStudioDraftPilot({ studioUrl, canReview = false }: { studioUrl: string; canReview?: boolean }) {
  const origin = new URL(studioUrl).origin;
  const [items, setItems] = useState<GraphicsDraftSummary[]>([]);
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const active = useRef<Session | null>(null);
  const operation = useRef<AbortController | null>(null);
  const switching = useRef(false);
  const handshaken = useRef(false);

  useEffect(() => {
    const request = new AbortController();
    void listGraphicsDrafts(request.signal).then(result => {
      if (!request.signal.aborted) { setItems(result.items); setReady(true); }
    }).catch(() => { if (!request.signal.aborted) setError('تعذر تحميل مسودات الجرافيك.'); });
    return () => {
      request.abort();
      operation.current?.abort();
      active.current = null;
    };
  }, []);

  function connect() {
    const current = active.current;
    const target = frame.current?.contentWindow;
    if (!current || !target || switching.current) return;
    const bytes = current.source === undefined ? undefined : new TextEncoder().encode(current.source).buffer;
    target.postMessage({
      type: 'madar.ograf.session.v1', nonce: current.nonce, revision: current.revision,
      ...(bytes ? { projectBytes: bytes } : {}),
    }, origin, bytes ? [bytes] : []);
    handshaken.current = true;
  }

  useEffect(() => {
    function receive(event: MessageEvent) {
      const current = active.current;
      const target = frame.current?.contentWindow;
      if (!current || !target || !handshaken.current || switching.current || operation.current) return;
      const archive = readOgrafStudioArchive(event, { origin, frame: target, nonce: current.nonce, revision: current.revision });
      if (!archive || archive.kind !== 'project') return;
      // This pilot stores an editable document, not an exported ZIP or an approval.
      const reply = (ok: boolean, revision: number) => target.postMessage({
        type: 'madar.ograf.ack.v1', nonce: current.nonce, baseRevision: current.revision, revision, ok,
      }, origin);
      let source: string;
      try {
        if (archive.bytes.byteLength > 1024 * 1024) throw new Error('Oversize');
        source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(archive.bytes);
      } catch {
        reply(false, current.revision);
        setError('تعذر قراءة المسودة. استخدم ملفًا نصيًا لا يتجاوز 1 ميغابايت.');
        return;
      }
      const request = new AbortController();
      operation.current = request;
      setBusy(true);
      setStatus('جارٍ حفظ المسودة…');
      setError('');
      void saveGraphicsDraft(current.id, current.revision, source, request.signal).then(saved => {
        if (request.signal.aborted || active.current !== current || frame.current?.contentWindow !== target) return;
        active.current = { ...current, revision: saved.revision, source };
        setItems(previous => [saved, ...previous.filter(item => item.id !== saved.id)]);
        reply(true, saved.revision);
        setStatus('حُفظت المسودة في مدار.');
      }).catch((failure: unknown) => {
        if (request.signal.aborted || active.current !== current) return;
        reply(false, current.revision);
        setStatus('');
        setError(failure instanceof ApiError && failure.status === 409 ? failure.message : 'لم يؤكد الخادم حفظ المسودة.');
      }).finally(() => {
        if (operation.current !== request) return;
        operation.current = null;
        if (!request.signal.aborted) setBusy(false);
      });
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [origin]);

  async function select(id?: string) {
    if (operation.current || switching.current) return;
    switching.current = true;
    try {
      if (active.current && !await confirmDialog({ title: 'تبديل المسودة', message: 'احفظ عملك في الاستوديو قبل تبديل المسودة. هل تريد المتابعة؟', confirmLabel: 'تبديل المسودة', cancelLabel: 'البقاء هنا' })) return;
      const request = new AbortController();
      operation.current = request;
      setBusy(true);
      setStatus('');
      setError('');
      try {
        const saved = id ? await openGraphicsDraft(id, request.signal) : null;
        if (request.signal.aborted) return;
        handshaken.current = false;
        const next = { id: saved?.id ?? ('graphics-' + crypto.randomUUID()), nonce: crypto.randomUUID(), revision: saved?.revision ?? 0, source: saved?.source };
        active.current = next;
        setSession(next);
      } catch {
        if (!request.signal.aborted) setError('لم أتمكن من فتح المسودة. بقي عملك الحالي مفتوحًا.');
      } finally {
        if (operation.current === request) {
          operation.current = null;
          if (!request.signal.aborted) setBusy(false);
        }
      }
    } finally { switching.current = false; }
  }

  return <section aria-labelledby="madar-graphics-pilot-title" className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 id="madar-graphics-pilot-title" className="text-lg font-bold">استوديو الجرافيك التجريبي</h2>
        <p className="text-sm text-slate-700">مسودات خاصة. الحفظ لا يعتمد القالب ولا يرسله للبث.</p>
      </div>
      <button type="button" className={action} disabled={busy || !ready} onClick={() => void select()}>مسودة جرافيك جديدة</button>
    </header>
    {items.length > 0 && <ul aria-label="مسوداتي في الجرافيك" className="flex flex-wrap gap-2">
      {items.map(item => <li key={item.id}><button type="button" className={action} disabled={busy}
        onClick={() => void select(item.id)}>{item.name} · مراجعة {item.revision}</button></li>)}
    </ul>}
    {status && <p role="status" className="text-sm">{status}</p>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    <GraphicsStudioWorkflow action={action} canReview={canReview} draft={busy ? undefined : items.find(item => item.id === session?.id)} />
    {session && <iframe key={session.nonce} ref={frame} src={studioUrl} title="محرر OGraf Studio"
      sandbox="allow-same-origin allow-scripts" referrerPolicy="no-referrer" allow="camera 'none'; microphone 'none'; geolocation 'none'"
      className="h-[70dvh] min-h-96 w-full rounded-lg border border-slate-200" onLoad={connect} />}
  </section>;
}
