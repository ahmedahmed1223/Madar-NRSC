import { useEffect, useRef, useState } from 'react';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { apiFetch } from '../../services/http';
import { bulletinClipSource, bulletinClipUploadId, type BulletinMediaAction, type BulletinMediaReview } from '../../shared/bulletinMediaReview';
import { mmss } from '../../shared/bulletins';

function PreviewCountdown({ until }: { until: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <time dateTime={until} className="tabular-nums" aria-label="الوقت المتبقي للمعاينة" dir="ltr">{mmss(Math.max(0, Math.ceil((Date.parse(until) - now) / 1000)))}</time>;
}

interface Props {
  bulletinId: string;
  storyId: string;
  clipMediaId: string;
  allowed: boolean;
  durationChanged: boolean;
}

export function StoryMediaReview(props: Props) {
  useLiveData(['bulletinStories', 'media'], 0);
  const story = apiService.getBulletinStories(props.bulletinId).find(row => row.id === props.storyId);
  const review = story?.mediaReview;
  const clip = apiService.getMedia().find(row => row.id === props.clipMediaId);
  if (!review || review.mediaId !== props.clipMediaId || story?.clipMediaId !== props.clipMediaId) return null;
  if (clip && bulletinClipUploadId(clip) !== review.uploadId) return <p role="status" className="text-sm text-amber-800">تغيّر ملف المادة. احفظ القصة لبدء مراجعة الملف الجديد.</p>;
  const url = bulletinClipSource(clip);
  return <ReviewControls key={JSON.stringify([review.id, url])} {...props} review={review} url={url} />;
}

function ReviewControls({ bulletinId, storyId, review, allowed, url, durationChanged }: Props & { review: BulletinMediaReview; url?: string }) {
  const [accepted, setAccepted] = useState<BulletinMediaReview>();
  const [preview, setPreview] = useState<'closed' | 'open' | 'played' | 'unsupported' | 'failed'>('closed');
  const showingVideo = preview === 'open' || preview === 'played';
  const failed = preview === 'unsupported' || preview === 'failed';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const video = useRef<HTMLVideoElement>(null);
  const [note, setNote] = useState('');
  const [seconds, setSeconds] = useState(0);
  const current = review.state === 'PREVIEW' || review.state === 'REPLACEMENT' ? accepted ?? review : review;
  const mayDecide = allowed && (current.state === 'PREVIEW' || current.state === 'REPLACEMENT');
  const decide = async (action: BulletinMediaAction) => {
    if (pending.current || (action === 'NOTE' ? !allowed || !note.trim() : !mayDecide) || (action === 'APPROVE' && (preview !== 'played' || durationChanged))) return;
    pending.current = true;
    setBusy(true); setError('');
    try {
      const result = await apiFetch<{ data: BulletinMediaReview }>(`/api/v1/bulletins/${encodeURIComponent(bulletinId)}/stories/${encodeURIComponent(storyId)}/media-review`, {
        method: 'POST', json: { action, reviewId: review.id, ...(action === 'NOTE' && { seconds, text: note }) },
      });
      setAccepted(result.data);
      if (action === 'NOTE') setNote('');
      if (result.data.state === 'REJECTED') setPreview('closed');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'تعذر حفظ قرار المعاينة');
    } finally {
      pending.current = false;
      setBusy(false);
      void dataStore.pull();
    }
  };
  const label = current.state === 'PREVIEW' ? 'المادة الأولى قيد المعاينة'
    : current.state === 'REPLACEMENT' ? 'المادة تحتاج إلى معاينة واعتماد يدوي'
    : current.state === 'REJECTED' ? 'أُوقفت المادة وطُلب بديل'
    : current.decision === 'AUTOMATIC' ? 'اعتُمدت المادة بعد مهلة المعاينة' : 'اعتُمدت المادة يدويًا';
  return <section aria-label="معاينة مادة القصة" className="space-y-2 border-t border-slate-200 pt-2 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <span role="status" className="font-semibold">{label}</span>
      {current.state === 'PREVIEW' && current.deadlineAt && <PreviewCountdown until={current.deadlineAt} />}
    </div>
    {url && <button type="button" aria-expanded={showingVideo} onClick={() => setPreview(showingVideo ? 'closed' : 'open')} className="min-h-11 px-2 font-semibold text-blue-700">
      {failed ? 'إعادة محاولة التشغيل' : showingVideo ? 'إخفاء المعاينة' : 'معاينة الفيديو'}
    </button>}
    {showingVideo && url && <video ref={video} key={url} src={url} controls preload="metadata" playsInline aria-label="فيديو مادة النشرة"
      onPlaying={() => setPreview(state => state === 'open' ? 'played' : state)}
      onError={event => {
        const code = event.currentTarget.error?.code;
        setPreview(code === 3 || code === 4 ? 'unsupported' : 'failed');
      }}
      className="theme-fixed w-full max-h-72 rounded-lg bg-slate-950" />}
    {showingVideo && allowed && <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="min-h-11 text-blue-700" onClick={() => setSeconds(Math.floor(video.current?.currentTime ?? 0))}>استخدام موضع الفيديو</button>
      <label>الثانية <input type="number" className="w-20 rounded border p-2" value={seconds} min={0} onChange={e => setSeconds(Number(e.target.value))} /></label>
      <input type="text" className="min-w-0 flex-1 rounded border p-2" maxLength={500} value={note} onChange={e => setNote(e.target.value)}
        aria-label="ملاحظة جودة الفيديو" placeholder="ملاحظة جودة الفيديو" />
      <button type="button" disabled={busy || !note.trim()} className="min-h-11 font-semibold text-blue-700 disabled:opacity-50" onClick={() => void decide('NOTE')}>حفظ الملاحظة</button>
    </div>}
    {!!current.notes?.length && <ul aria-label="ملاحظات جودة الفيديو" className="space-y-1">
      {current.notes.map((entry, index) => <li key={index} className="break-words">
        {entry.reviewId === review.id ? 'النسخة الحالية' : 'نسخة سابقة'} · <bdi>{entry.uploadId ?? entry.mediaId}</bdi> · <bdi>{mmss(entry.seconds)}</bdi> · {entry.text}
      </li>)}
    </ul>}
    {failed && <p role="alert" className="text-rose-700">
      {preview === 'unsupported'
        ? 'تعذّر تشغيل الفيديو. قد لا يدعم المتصفح صيغة الملف أو ترميزه.'
        : 'تعذّر تشغيل الفيديو. تحقّق من الاتصال وأعد المحاولة.'}
      {current.state === 'PREVIEW' && ' تستمر مهلة الاعتماد التلقائي رغم تعذّر التشغيل.'}
      {mayDecide && ' يمكنك إيقاف المعاينة وطلب بديل.'}
    </p>}
    {mayDecide && !failed && preview !== 'played' && <p className="text-xs text-slate-700">شغّل الفيديو قبل اعتماد المادة يدويًا.</p>}
    {mayDecide && durationChanged && <p role="status" className="text-xs text-amber-800">احفظ مدة اللقطة في القصة قبل اعتماد المادة.</p>}
    {mayDecide && <div className="flex flex-wrap gap-2">
      <button type="button" disabled={busy || preview !== 'played' || durationChanged} onClick={() => void decide('APPROVE')} className="min-h-11 rounded-lg bg-emerald-700 px-3 font-semibold text-white disabled:opacity-50">اعتماد المادة</button>
      <button type="button" disabled={busy} onClick={() => void decide('REQUEST_REPLACEMENT')} className="min-h-11 rounded-lg border border-rose-300 px-3 font-semibold text-rose-700 disabled:opacity-50">إيقاف المعاينة وطلب بديل</button>
    </div>}
    {error && <p role="alert" className="text-rose-700">{error}</p>}
  </section>;
}
