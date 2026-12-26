import { useEffect, useRef, useState } from 'react';
import { ApiError, apiFetch } from '../../services/http';
import { approvedOgrafStudioUrl } from '../../shared/ografStudioUrl';
import { parseOgrafTemplateDocument, type OgrafTemplateDocument } from '../../shared/ografTemplateDocument';
import { GraphicsCanvas, GraphicsPreview } from '../media/GraphicsCanvas';
import { ografEditorialFieldsSchema, ografEditorialUsageSchema, ografEditorialValuesMatch, type OgrafEditorialFields } from '../../shared/ografEditorialFields';

type Session = { studioUrl: string; source: string; fields: OgrafEditorialFields; nonce: string };
type Action = 'prepare' | 'in' | 'update' | 'out';
const labels = { prepare: 'جاهز للدخول', in: 'ظهر البنر في المعاينة', update: 'تحدّث النص في المعاينة', out: 'خرج البنر' };

type Values = { key: string; text: string }[];
type Props = ({ draftId: string; candidateId?: never } | { candidateId: string; draftId?: never }) &
  { revision: number; values: Values };

// Sleep between animations, retain the last frame until Out. Text changes do not restart playback.
function NativePlayback({ document, values }: { document: OgrafTemplateDocument; values: Values }) {
  const [time, setTime] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const end = Math.max(...document.layers.map(layer => layer.endMs));
    const boundaries = [...new Set(document.layers.flatMap(layer => [layer.startMs, layer.endMs,
      layer.endMs - (layer.exitMs ?? 0)]))].sort((a,b) => a-b);
    let frame = 0, timer = 0;
    const tick = () => {
      const t = Math.floor(performance.now() - start);
      setTime(Math.min(t, end - 1));
      if (t >= end) return;
      if (document.layers.some(l => l.startMs <= t && t < l.endMs && (l.frames?.length ||
          (l.kind === 'logo' && l.clipMs) ||
          (l.kind === 'text' && (l.textMode === 'ticker' || (l.textMode === 'words' && t < l.startMs + (l.textMs ?? 1500)))) ||
          (l.entrance && t < l.startMs + (l.entranceMs ?? 320)) || (l.exit && t >= l.endMs - (l.exitMs ?? 0))))) {
        frame = requestAnimationFrame(tick);
      } else {
        const next = boundaries.find(ms => ms > t && ms < end);
        if (next) timer = window.setTimeout(tick, next - t);
      }
    };
    tick();
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [document]);
  return <GraphicsCanvas document={document} values={values} timeMs={time} animate={!window.matchMedia('(prefers-reduced-motion: reduce)').matches} />;
}

export function OgrafRehearsalPreview({ draftId, candidateId, revision, values }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const pending = useRef<{ action: Action; request: string } | null>(null);
  const [session, setSession] = useState<Session>();
  const [native, setNative] = useState<{ document: OgrafTemplateDocument; fields: OgrafEditorialFields }>();
  const [shown, setShown] = useState<Values>([]);
  const [last, setLast] = useState<Action>();
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState('');
  const [attempt, setAttempt] = useState(0);
  const usage = ografEditorialUsageSchema.safeParse({ mode: 'static', values });
  const fields = native?.fields ?? session?.fields;
  const valid = fields && usage.success && ografEditorialValuesMatch(usage.data, fields, true);
  const playing = last === 'in' || last === 'update';
  useEffect(() => {
    const controller = new AbortController();
    setSession(undefined);
    setNative(undefined);
    setFailed('');
    setShown([]);
    setBusy(true);
    setLast(undefined);
    pending.current = null;
    const url = candidateId !== undefined
      ? '/api/v1/graphics-studio/drafts/library/' + encodeURIComponent(candidateId) + '/rehearsal/' + revision
      : '/api/v1/graphics-studio/drafts/rehearsal/items/' + encodeURIComponent(draftId) + '/' + revision;
    void apiFetch<Omit<Session, 'nonce'>>(url, { signal: controller.signal, cache: 'no-store' }).then(result => {
      if (controller.signal.aborted) return;
      const fields = ografEditorialFieldsSchema.parse(result.fields);
      if (result.studioUrl === '') {
        // Only the strict, non-executable Madar document may use the local timeline.
        const document = parseOgrafTemplateDocument(JSON.parse(result.source));
        if (!document.layers.length || document.layers.some(layer => layer.kind === 'image')) throw Error();
        setNative({ document, fields });
        setLast('prepare');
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
        else setFailed('تعذّر تنفيذ الإجراء في المعاينة.');
        setBusy(false);
      }, { signal: controller.signal });
      setSession({ source: result.source, fields, studioUrl, nonce });
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (candidateId && error instanceof ApiError && error.code === 'OGRAF_REHEARSAL_POSTER_ONLY') {
        setFailed(error.message);
      } else setFailed('تعذّرت المعاينة. تحقّق من النسخة واتصال الاستوديو.');
    });
    return () => controller.abort();
  }, [candidateId, draftId, revision, attempt]);
  useEffect(() => {
    if (!busy || failed) return;
    const id = window.setTimeout(() => setFailed('انتهت مهلة المعاينة. تحقّق من اتصال الاستوديو.'), 30000);
    return () => window.clearTimeout(id);
  }, [busy, failed, attempt]);
  function send(action: Action) {
    if (pending.current || (action !== 'prepare' && busy)) return;
    if ((action === 'in' || action === 'update') && !valid) return;
    if (native) {
      setShown(action === 'out' || !usage.success ? [] : usage.data.values);
      setLast(action);
      return;
    }
    const target = frame.current?.contentWindow;
    if (!session || !target) return;
    const request = crypto.randomUUID();
    pending.current = { action, request };
    setBusy(true);
    target.postMessage({ type: 'madar.ograf.preview.v1', nonce: session.nonce, action, request,
      source: action === 'prepare' ? session.source : undefined,
      data: valid && (action === 'in' || action === 'update') ?
        Object.fromEntries(usage.data.values.map(v => [v.key, v.text])) : undefined,
    }, new URL(session.studioUrl).origin);
  }
  const button = 'min-h-10 rounded-lg border px-4 font-bold disabled:opacity-45';
  if (failed) return <div role="alert">{failed}{' '}
    <button type="button" className={button} onClick={() => setAttempt(n => n + 1)}>إعادة المحاولة</button></div>;
  if (native && !candidateId) return valid
    ? <GraphicsPreview document={native.document} values={usage.data.values} />
    : <p role="status">راجع حقول البنر</p>;
  return <div className="space-y-2">
    {native && (playing ? <NativePlayback document={native.document} values={shown} />
      : <GraphicsCanvas document={native.document} timeMs={-1} />)}
    {session && <iframe key={session.nonce} className="aspect-video w-full rounded-lg" ref={frame}
      title={candidateId ? 'بروفة القالب المعتمد' : 'بروفة البنر الخاصة'} src={session.studioUrl} onLoad={() => send('prepare')}
      sandbox="allow-same-origin allow-scripts" referrerPolicy="no-referrer" allow="camera 'none'; microphone 'none'; geolocation 'none'" />}
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={button} disabled={!valid || busy || playing} onClick={() => send('in')}>دخول</button>
      <button type="button" className={button} disabled={!valid || busy || !playing} onClick={() => send('update')}>تحديث النص</button>
      <button type="button" className={button} disabled={busy || !playing} onClick={() => send('out')}>خروج</button>
      <span role="status">{busy || !last ? 'جارٍ تجهيز المعاينة…' : !valid ? 'راجع حقول البنر' : labels[last]}</span>
    </div>
  </div>;
}
