import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../services/http';
import { approvedOgrafStudioUrl } from '../../shared/ografStudioUrl';
import { parseOgrafTemplateDocument, type OgrafTemplateDocument } from '../../shared/ografTemplateDocument';
import { GraphicsPreview } from '../media/GraphicsCanvas';
import { ografEditorialUsageSchema, ografEditorialValuesMatch, type OgrafEditorialFields } from '../../shared/ografEditorialFields';

type Session = { studioUrl: string; source: string; fields: OgrafEditorialFields; nonce: string };
type Action = 'prepare' | 'in' | 'update' | 'out';
const labels = { prepare: 'جاهز للدخول', in: 'ظهر البنر في المعاينة', update: 'تحدّث النص في المعاينة', out: 'خرج البنر' };

export function OgrafRehearsalPreview({ draftId, revision, values }: {
  draftId: string; revision: number; values: { key: string; text: string }[];
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const pending = useRef<{ action: Action; request: string } | null>(null);
  const [session, setSession] = useState<Session>();
  const [native, setNative] = useState<{ document: OgrafTemplateDocument; fields: OgrafEditorialFields }>();
  const [last, setLast] = useState<Action>();
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const usage = ografEditorialUsageSchema.safeParse({ mode: 'static', values });
  const valid = session && usage.success && ografEditorialValuesMatch(usage.data, session.fields, true);
  const playing = last === 'in' || last === 'update';
  useEffect(() => {
    const controller = new AbortController();
    setSession(undefined);
    setNative(undefined);
    setFailed(false);
    setBusy(true);
    setLast(undefined);
    pending.current = null;
    const url = '/api/v1/graphics-studio/drafts/rehearsal/items/' + encodeURIComponent(draftId) + '/' + revision;
    void apiFetch<Omit<Session, 'nonce'>>(url, { signal: controller.signal, cache: 'no-store' }).then(result => {
      if (controller.signal.aborted) return;
      if (!result.studioUrl) {
        // Only the strict, non-executable Madar document may use the local timeline.
        const document = parseOgrafTemplateDocument(JSON.parse(result.source));
        if (!document.layers.length || document.layers.some(layer => layer.kind === 'image')) throw Error();
        setNative({ document, fields: result.fields });
        setBusy(false);
        return;
      }
      const studioUrl = approvedOgrafStudioUrl(result.studioUrl, window.location.origin);
      if (!studioUrl) throw Error();
      const nonce = crypto.randomUUID();
      window.addEventListener('message', event => {
        const msg = event.data;
        const expected = pending.current;
        if (!expected || event.origin !== new URL(studioUrl).origin || event.source !== frame.current?.contentWindow ||
            msg?.type !== 'madar.ograf.preview-result.v1' || msg.nonce !== nonce ||
            msg.request !== expected.request || msg.action !== expected.action) return;
        pending.current = null;
        if (msg.ok === true) setLast(expected.action);
        else setFailed(true);
        setBusy(false);
      }, { signal: controller.signal });
      setSession({ ...result, studioUrl, nonce });
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [draftId, revision, attempt]);
  useEffect(() => {
    if (!busy || failed) return;
    const id = window.setTimeout(() => setFailed(true), 30000);
    return () => window.clearTimeout(id);
  }, [busy, failed, attempt]);
  function send(action: Action) {
    const target = frame.current?.contentWindow;
    if (!session || !target || pending.current || (action !== 'prepare' && busy)) return;
    const request = crypto.randomUUID();
    if ((action === 'in' || action === 'update') && !valid) return;
    pending.current = { action, request };
    setBusy(true);
    target.postMessage({ type: 'madar.ograf.preview.v1', nonce: session.nonce, action, request,
      source: action === 'prepare' ? session.source : undefined,
      data: valid && (action === 'in' || action === 'update') ?
        Object.fromEntries(usage.data.values.map(v => [v.key, v.text])) : undefined,
    }, new URL(session.studioUrl).origin);
  }
  const button = 'min-h-10 rounded-lg border px-4 font-bold disabled:opacity-45';
  if (failed) return <div role="alert">تعذّرت المعاينة. تحقّق من النسخة واتصال الاستوديو.{' '}
    <button type="button" className={button} onClick={() => setAttempt(n => n + 1)}>إعادة المحاولة</button></div>;
  if (native) return usage.success && ografEditorialValuesMatch(usage.data, native.fields, true)
    ? <GraphicsPreview document={native.document} values={usage.data.values} />
    : <p role="status">راجع حقول البنر</p>;
  return <div className="space-y-2">
    {session && <iframe key={session.nonce} className="aspect-video w-full rounded-lg" ref={frame}
      title="بروفة البنر الخاصة" src={session.studioUrl} onLoad={() => send('prepare')}
      sandbox="allow-same-origin allow-scripts" referrerPolicy="no-referrer" allow="camera 'none'; microphone 'none'; geolocation 'none'" />}
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={button} disabled={!valid || busy || playing} onClick={() => send('in')}>دخول</button>
      <button type="button" className={button} disabled={!valid || busy || !playing} onClick={() => send('update')}>تحديث النص</button>
      <button type="button" className={button} disabled={busy || !playing} onClick={() => send('out')}>خروج</button>
      <span role="status">{busy || !last ? 'جارٍ تجهيز المعاينة…' : !valid ? 'راجع حقول البنر' : labels[last]}</span>
    </div>
  </div>;
}
