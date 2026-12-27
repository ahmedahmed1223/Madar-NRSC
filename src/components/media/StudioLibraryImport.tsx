import { useEffect, useRef, useState, type RefObject } from 'react';
import { Images, Replace } from 'lucide-react';
import { ApiError, apiFetch, streamApiResponse } from '../../services/http';
import { MediaPicker } from './MediaPicker';
import { graphicsSourceType } from './GraphicsMaterial';

const unavailable = 'تعذّر إدراج المادة. تحقق من صلاحية الملف وحدود الحجم ثم أعد الاختيار.';
const stale = 'تغيّر التصميم أو التحديد. حدّد الطبقة المطلوبة وافتح المكتبة من جديد.';
const missing = 'الملف مفقود أو لم يعد متاحًا لحسابك. اختر مادة أخرى من المكتبة.';
const incompatible = 'تعذّرت قراءة المادة. اختر صورة PNG أو JPEG أو WebP حتى ١٠ ميغابايت، أو فيديو MP4 أو WebM حتى ٢٠ ميغابايت.';
type Source = { id: string; size: number; mime: string };
type Target = { target: string; canReplace: boolean; missing: boolean };
type Choice = { replace: boolean; target?: string };

async function loadSource(id: string, signal: AbortSignal) {
  const asset = await apiFetch<Source>('/api/v1/graphics-studio/drafts/design-media/' + encodeURIComponent(id),
    { signal, cache: 'no-store' });
  if (!/^[\w-]+$/.test(asset.id) || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > 20 * 1024 * 1024) throw Error();
  const response = await streamApiResponse('/api/v1/media/files/' + asset.id + '?download=1',
    { signal, cache: 'no-store', redirect: 'error' });
  const reader = response.body?.getReader();
  if (!reader || response.status !== 200) throw Error();
  const view = new Uint8Array(asset.size);
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > view.length) throw Error();
      view.set(value, offset);
      offset += value.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (offset !== view.length) throw Error();
  const mime = asset.mime.split(';')[0].trim().toLowerCase();
  try { await graphicsSourceType(new File([view], 'source', { type: mime })); }
  catch { throw new ApiError(422, incompatible); }
  return { bytes: view.buffer, mime };
}

export function StudioLibraryImport({ frame, origin, nonce, revision, busy }: {
  frame: RefObject<HTMLIFrameElement | null>; origin: string; nonce: string; revision: number; busy: boolean;
}) {
  const [choose, setChoose] = useState<Choice>();
  const [context, setContext] = useState<Target>();
  const [status, setStatus] = useState('');
  const [working, setWorking] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    const editor = frame.current?.contentWindow;
    if (!editor) return;
    function receive(event: MessageEvent) {
      const data = event.data;
      if (event.source !== editor || editor !== frame.current?.contentWindow || event.origin !== origin ||
          data?.type !== 'madar.ograf.media-target.v1' || data.nonce !== nonce || data.revision !== revision ||
          typeof data.target !== 'string' || !/^[a-f0-9-]{36}$/i.test(data.target)) return;
      setContext({ target: data.target, canReplace: data.canReplace === true, missing: data.missing === true });
    }
    window.addEventListener('message', receive);
    editor.postMessage({ type: 'madar.ograf.media-target.v1', nonce, revision }, origin);
    return () => {
      window.removeEventListener('message', receive);
      pending.current?.abort();
    };
  }, [frame, origin, nonce, revision]);
  async function insert(id: string) {
    const target = frame.current?.contentWindow;
    if (!choose || busy || pending.current || !target || !id) return;
    if (choose.target !== context?.target || (choose.replace && !context?.canReplace)) { setStatus(stale); return; }
    const operation = new AbortController();
    pending.current = operation;
    const { signal } = operation;
    const request = crypto.randomUUID();
    const timer = window.setTimeout(() => operation.abort(), 60000);
    setWorking(true);
    setStatus('جارٍ التحقق من المادة وتحميلها…');
    try {
      const { bytes, mime } = await loadSource(id, signal);
      if (signal.aborted || target !== frame.current?.contentWindow) throw Error();
      if (choose.replace && !mime.startsWith('image/')) throw new ApiError(422, 'استبدال الصورة يتطلب اختيار صورة أخرى.');
      setStatus(choose.replace ? 'جارٍ استبدال الصورة…' : 'جارٍ إدراج نسخة في المشروع…');
      await new Promise<void>((resolve, reject) => {
        const cancel = () => {
          target.postMessage({ type: 'madar.ograf.media-cancel.v1', nonce, request }, origin);
          reject(Error());
        };
        window.addEventListener('message', event => {
          const message = event.data;
          if (event.source !== target || target !== frame.current?.contentWindow || event.origin !== origin || message?.nonce !== nonce ||
              message.request !== request || message.type !== 'madar.ograf.media-result.v1') return;
          signal.removeEventListener('abort', cancel);
          if (message.ok === true) resolve();
          else reject(new ApiError(422, message.stale === true ? stale : incompatible));
        }, { signal });
        signal.addEventListener('abort', cancel, { once: true });
        // A legacy editor must never interpret a replacement request as an insertion.
        target.postMessage({ type: choose.replace ? 'madar.ograf.replace-image.v1' : 'madar.ograf.media.v1',
          nonce, revision, request, target: choose.target, mime, bytes }, origin, [bytes]);
      });
      setStatus(choose.replace ? 'استُبدلت الصورة في الطبقة نفسها.' :
        mime.startsWith('image/') ? 'أُضيفت الصورة كطبقة في التصميم.' : 'أُضيف المقطع إلى موارد الفيديو وإشارات التشغيل.');
    } catch (error) {
      setStatus(signal.aborted ? 'توقّف انتظار الإدراج. افحص الطبقات قبل إعادة المحاولة.' :
        error instanceof ApiError ? error.status === 404 ? missing : error.message : unavailable);
    } finally {
      window.clearTimeout(timer);
      operation.abort();
      pending.current = null;
      setWorking(false);
    }
  }
  return <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
    <button type="button" disabled={working || busy} onClick={() => setChoose({ replace: false, target: context?.target })}
      className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 font-bold disabled:opacity-50">
      <Images size={16} aria-hidden />صورة أو فيديو من المكتبة
    </button>
    {context && <>
      <button type="button" disabled={working || busy || !context.canReplace}
        onClick={() => setChoose({ replace: true, target: context.target })}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 font-bold disabled:opacity-50">
        <Replace size={16} aria-hidden />استبدال الصورة المحددة
      </button>
      {!context.canReplace && <small>للاستبدال، حدّد طبقة صورة واحدة غير مقفلة.</small>}
      {context.missing && <span role="alert">في المشهد صورة أو مقطع بلا مورد. استبدل الصورة أو راجع موارد المقطع في المحرّر.</span>}
    </>}
    {working && <button type="button" className="min-h-11 underline" onClick={() => pending.current?.abort()}>إيقاف الانتظار</button>}
    <span role="status">{status}</span>
    <MediaPicker isOpen={!!choose} onClose={() => setChoose(undefined)} canUpload={false}
      resultMode={choose?.replace ? 'design-image' : 'design'}
      selectedIds={[]} forBroadcast onPick={ids => void insert(ids[0])} />
  </div>;
}
