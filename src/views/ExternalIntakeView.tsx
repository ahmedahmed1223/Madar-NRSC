import { useEffect, useRef, useState } from 'react';
import { measureGuestUpload, testGuestDevices, type GuestCheckResult } from '../services/guestTechProbe';

const endpoint = '/api/v1/external-intake';
const HEADER = { 'X-NRCS-Client': 'web' };
type TicketInfo = { kind: 'upload' | 'guest' | 'work'; expiresAt: string; maxUpload: number };

async function send(path: string, body: object, signal?: AbortSignal) {
  const response = await fetch(endpoint + path, { method: 'POST', headers: { ...HEADER, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'تعذر الاتصال بمدار.');
  return result;
}

const formatMb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} ميغابايت`;

export function ExternalIntakeView() {
  const [token, setToken] = useState(() => window.location.hash.slice(1));
  useEffect(() => {
    const changed = () => setToken(window.location.hash.slice(1));
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);
  return <IntakeTicketPage key={token} token={token} />;
}

function IntakeTicketPage({ token }: { token: string }) {
  const [info, setInfo] = useState<TicketInfo>();
  const [activity, setActivity] = useState<'upload' | 'check' | 'send' | null>(null);
  const busy = activity !== null;
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [file, setFile] = useState<File>();
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [result, setResult] = useState<GuestCheckResult>();
  const [done, setDone] = useState('');
  const videoRef = useRef<HTMLVideoElement>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    send('/info', { token }, controller.signal).then(data => setInfo(data.data)).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof TypeError || reason instanceof SyntaxError ? 'تعذّر الاتصال بمدار للتحقق من الرابط.' : reason.message);
    });
    return () => controller.abort();
  }, [token, attempt]);

  const upload = async () => {
    if (!file || !info || busy) return;
    if (file.size > info.maxUpload) { setError('الملف أكبر من الحد المسموح.'); return; }
    setActivity('upload'); setError(''); setUploadProgress(0);
    try {
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhrRef.current = xhr;
        xhr.open('POST', endpoint + '/upload');
        xhr.setRequestHeader('X-NRCS-Client', 'web');
        xhr.setRequestHeader('X-Madar-Intake', token);
        xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
        xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) setUploadProgress(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
        };
        xhr.onload = () => {
          let data: any = {};
          try { data = JSON.parse(xhr.responseText || '{}'); } catch { /* ignore */ }
          if (xhr.status >= 200 && xhr.status < 300) resolve();
          else reject(new Error(data.error || 'تعذر رفع الملف.'));
        };
        xhr.onerror = () => reject(new Error('تعذر الاتصال بالخادم أثناء رفع الملف.'));
        xhr.onabort = () => reject(new Error('تم إيقاف رفع الملف.'));
        xhr.send(file);
      });
      setDone(info.kind === 'work' ? 'استلم مدار الملف وأرفقه بالعمل المطلوب.' : 'استلم مدار الملف الأصلي وأودعه في مكتبة الوسائط.');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر رفع الملف.'); }
    finally { xhrRef.current = null; setActivity(null); setUploadProgress(null); }
  };
  const cancelUpload = () => {
    xhrRef.current?.abort();
  };
  const check = async () => {
    if (!videoRef.current || busy) return;
    setActivity('check'); setError(''); setResult(undefined);
    try {
      const devices = await testGuestDevices(videoRef.current);
      const uploadMbps = await measureGuestUpload(endpoint + '/speed', token);
      setResult({ ...devices, uploadMbps });
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر الاختبار.'); }
    finally { setActivity(null); }
  };
  const submitResult = async () => {
    if (!result || busy) return;
    setActivity('send'); setError('');
    try {
      const saved = await send('/guest-result', { token, ...result });
      setDone(saved.ready ? 'رُفعت النتيجة إلى فريق البرنامج وأصبحت جاهزًا تقنيًا.' : 'رُفعت النتيجة إلى الفريق لمساعدتك في معالجة الملاحظات.');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر حفظ النتيجة.'); }
    finally { setActivity(null); }
  };
  return (
    <main dir="rtl" className="min-h-dvh bg-slate-100 px-4 py-12 text-slate-900">
      <section className="mx-auto max-w-xl space-y-4 rounded-xl border border-slate-200 bg-white p-5 sm:p-8 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-blue-600" aria-hidden="true" />
            <span className="text-xs font-bold text-slate-600">مدار — غرفة الأخبار</span>
          </div>
          {info?.expiresAt && (
            <span className="text-xs text-slate-500">
              صالح حتى {new Date(info.expiresAt).toLocaleString('ar', { dateStyle: 'short', timeStyle: 'short' })}
            </span>
          )}
        </div>
        <h1 className="text-2xl font-bold">{info?.kind === 'guest' ? 'الفحص التقني قبل البث' : info?.kind === 'work' ? 'تسليم ملف للعمل' : info?.kind === 'upload' ? 'رفع مادة إلى مدار' : 'رابط مدار'}</h1>
        {error && <p role="alert" className="rounded-md bg-rose-50 p-3 text-rose-800">{error}</p>}
        {!info && error && <button type="button" onClick={() => setAttempt(value => value + 1)} className="min-h-11 rounded-lg border border-slate-300 px-4 font-semibold text-blue-700 hover:bg-blue-50">إعادة التحقق من الرابط</button>}
        {done && <p role="status" className="rounded-md bg-emerald-50 p-3 text-emerald-800 font-semibold">{done}</p>}
        {!info && !error && <p role="status">جارٍ التحقق من الرابط…</p>}
        {(info?.kind === 'upload' || info?.kind === 'work') && !done && <>
          <p className="text-sm text-slate-700">{info.kind === 'work' ? 'ارفع ملف التسليم ليصل إلى مرفقات العمل مباشرة. يُستخدم الرابط لملف واحد فقط.' : 'اختر ملف الفيديو أو الصوت الأصلي. يُستخدم الرابط لرفع ملف واحد.'}</p>
          <label className="block font-semibold text-sm">{info.kind === 'work' ? 'ملف التسليم' : 'ملف الفيديو أو الصوت'}
            <input
              type="file"
              accept={info.kind === 'work' ? undefined : 'audio/*,video/*,.mp4,.mov,.webm,.m4v,.mp3,.wav,.m4a,.ogg,.aac'}
              disabled={busy}
              aria-describedby="file-limit"
              onChange={event => {
                const picked = event.target.files?.[0];
                setFile(picked);
                if (picked && picked.size > info.maxUpload) setError(`الملف المختار (${formatMb(picked.size)}) أكبر من الحد المسموح.`);
                else setError('');
              }}
              className="mt-2 block min-h-11 w-full rounded-lg border border-slate-300 p-1 text-sm file:me-2 file:rounded-md file:bg-slate-100 file:px-3 file:py-2"
            />
          </label>
          {file && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-700">
              <span className="truncate font-semibold" dir="auto">{file.name}</span>
              <span className="font-mono shrink-0">{formatMb(file.size)}</span>
            </div>
          )}
          <p id="file-limit" className="text-xs text-slate-600">الحد الأقصى {Math.floor(info.maxUpload / (1024 * 1024))} ميغابايت</p>
          {uploadProgress !== null && (
            <div className="space-y-1">
              <div className="flex justify-between text-xs font-bold text-slate-700">
                <span>جارٍ الرفع…</span>
                <span className="font-mono">{uploadProgress}%</span>
              </div>
              <progress value={uploadProgress} max={100} className="w-full h-2.5 rounded-full overflow-hidden accent-blue-600" />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={!file || busy || (!!file && file.size > info.maxUpload)} onClick={() => void upload()} className="min-h-11 rounded-lg bg-blue-600 hover:bg-blue-700 px-5 font-semibold text-white disabled:opacity-50">
              {busy ? 'جارٍ رفع الملف…' : 'رفع الملف'}
            </button>
            {activity === 'upload' && (
              <button type="button" onClick={cancelUpload} className="min-h-11 rounded-lg border border-rose-300 px-4 font-semibold text-rose-700 hover:bg-rose-50">
                إيقاف الرفع
              </button>
            )}
          </div>
        </>}
        {info?.kind === 'guest' && !done && <>
          <p className="text-sm text-slate-700">ضع الضوء أمام وجهك واستعمل اتصالًا مستقرًا. يبقى صوتك وصورتك على جهازك، وتصل نتيجة الفحص فقط إلى فريق البرنامج.</p>
          <video ref={videoRef} muted playsInline className={activity === 'check' ? 'w-full aspect-video rounded-xl bg-slate-950 object-cover -scale-x-100' : 'sr-only'} aria-hidden={activity !== 'check'} />
          <button type="button" disabled={busy} onClick={() => void check()} className={`min-h-11 rounded-lg px-5 font-semibold disabled:opacity-50 ${result ? 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50' : 'bg-blue-600 hover:bg-blue-700 text-white'}`}>
            {activity === 'check' ? 'جارٍ الفحص…' : result ? 'إعادة الفحص' : 'بدء الفحص'}
          </button>
          {result && <>
            <dl className="grid gap-2 rounded-lg bg-slate-50 border border-slate-200 p-3 sm:grid-cols-2 text-sm">
              <div><dt className="text-xs text-slate-500">الكاميرا</dt><dd className="font-bold">{result.camera ? 'تعمل' : 'تحقق من الإذن'}</dd></div>
              <div><dt className="text-xs text-slate-500">الميكروفون</dt><dd className="font-bold">{result.microphone ? 'متصل' : 'تحقق من الإذن'}</dd></div>
              <div><dt className="text-xs text-slate-500">الإضاءة</dt><dd className="font-bold">{result.light ? 'كافية' : 'زد إضاءة الوجه'}</dd></div>
              <div><dt className="text-xs text-slate-500">سرعة الرفع التقريبية</dt><dd className="font-bold font-mono"><bdi>{result.uploadMbps.toFixed(1)} Mbps</bdi></dd></div>
            </dl>
            <button type="button" disabled={busy} onClick={() => void submitResult()} className="min-h-11 rounded-lg bg-blue-600 hover:bg-blue-700 px-5 font-semibold text-white disabled:opacity-50">{activity === 'send' ? 'جارٍ إرسال النتيجة…' : 'إرسال النتيجة إلى فريق البرنامج'}</button>
          </>}
        </>}
      </section>
    </main>
  );
}
