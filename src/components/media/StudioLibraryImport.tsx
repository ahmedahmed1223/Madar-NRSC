import { useEffect, useRef, useState, type RefObject } from 'react';
import { Images } from 'lucide-react';
import { ApiError, apiFetch, streamApiResponse } from '../../services/http';
import { MediaPicker } from './MediaPicker';
import { graphicsSourceType } from './GraphicsMaterial';

const unavailable = 'تعذّر إدراج المادة. تحقق من صلاحية الملف وحدود الحجم ثم أعد الاختيار.';
type Source = { id: string; size: number; mime: string };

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
  await graphicsSourceType(new File([view], 'source', { type: mime }));
  return { bytes: view.buffer, mime };
}

export function StudioLibraryImport({ frame, origin, nonce, revision, busy }: {
  frame: RefObject<HTMLIFrameElement | null>; origin: string; nonce: string; revision: number; busy: boolean;
}) {
  const [choose, setChoose] = useState(false);
  const [status, setStatus] = useState('');
  const [working, setWorking] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function insert(id: string) {
    const target = frame.current?.contentWindow;
    if (busy || pending.current || !target || !id) return;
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
      setStatus('جارٍ إدراج نسخة في المشروع…');
      await new Promise<void>((resolve, reject) => {
        window.addEventListener('message', event => {
          const message = event.data;
          if (event.source !== target || event.origin !== origin || message?.nonce !== nonce ||
              message.request !== request || message.type !== 'madar.ograf.media-result.v1') return;
          if (message.ok === true) resolve();
          else reject(Error());
        }, { signal });
        signal.addEventListener('abort', () => reject(Error()), { once: true });
        target.postMessage({ type: 'madar.ograf.media.v1', nonce, revision, request, mime, bytes }, origin, [bytes]);
      });
      setStatus(mime.startsWith('image/') ? 'أُضيفت الصورة كطبقة في التصميم.' : 'أُضيف المقطع إلى موارد الفيديو وإشارات التشغيل.');
    } catch (error) {
      setStatus(signal.aborted ? 'توقّف انتظار الإدراج. افحص الطبقات قبل إعادة المحاولة.' :
        error instanceof ApiError ? error.message : unavailable);
    } finally {
      window.clearTimeout(timer);
      operation.abort();
      pending.current = null;
      setWorking(false);
    }
  }
  return <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
    <button type="button" disabled={working || busy} onClick={() => setChoose(true)}
      className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 font-bold disabled:opacity-50">
      <Images size={16} aria-hidden />صورة أو فيديو من المكتبة
    </button>
    {working && <button type="button" className="min-h-11 underline" onClick={() => pending.current?.abort()}>إيقاف الانتظار</button>}
    <span role="status">{status}</span>
    <MediaPicker isOpen={choose} onClose={() => setChoose(false)} canUpload={false} resultMode="design"
      selectedIds={[]} forBroadcast onPick={ids => void insert(ids[0])} />
  </div>;
}
