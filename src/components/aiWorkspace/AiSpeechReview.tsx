import { useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError, streamApiResponse } from '../../services/http';
import { aiAttemptPoints } from '../../shared/aiPoints';

type Review = { text: string; model: string; voice: string; requestKey: string; confirmation: string; maximum: string };

export function AiSpeechReview({ threadId, outputId, onAttempt, onUseAudio }: {
  threadId: string; outputId: string; onAttempt?: () => void;
  onUseAudio?: (file: File, text: string) => void;
}) {
  const [review, setReview] = useState<Review>();
  const [audio, setAudio] = useState<{ url: string; blob: Blob; text: string }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => () => { if (audio) URL.revokeObjectURL(audio.url); }, [audio]);
  async function send() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    setReview(undefined);
    const endpoint = '/api/v1/ai-workspace/threads/' + encodeURIComponent(threadId) + '/speech';
    const options = { method: 'POST', signal: controller.signal, cache: 'no-store' as const };
    const turnId = outputId.replace(/-output$/, '');
    try {
      if (!review) {
        const { data } = await apiFetch<{ data: Review }>(endpoint, { ...options, json: { action: 'review', turnId } });
        if (!controller.signal.aborted) setReview(data);
        return;
      }
      const response = await streamApiResponse(endpoint, { ...options, json: {
        action: 'speak', turnId, requestKey: review.requestKey, confirmation: review.confirmation, consent: true,
      } });
      const blob = await response.blob();
      if (blob.type.split(';')[0] !== 'audio/mpeg' || !blob.size || blob.size > 4 * 1024 * 1024) throw new Error();
      if (!controller.signal.aborted) setAudio({ url: URL.createObjectURL(blob), blob, text: review.text });
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof ApiError ? cause.message : 'تعذّر إكمال الطلب. راجع الرصيد قبل إعادة المحاولة.');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) {
        setBusy(false);
        if (review) onAttempt?.();
      }
    }
  }
  return <div className="min-w-0 space-y-2 py-2">
    {review && <>
      <p>سيُرسل النص التالي فقط إلى OpenAI لتوليد صوت اصطناعي. وافق إذا كان النص مسموحًا بمشاركته.</p>
      <p dir="auto" className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border p-2">{review.text}</p>
      <p><bdi>{review.model} · {review.voice}</bdi> · {aiAttemptPoints('VOICE_SPEECH')} نقطة · سقف الحجز <bdi>{review.maximum} USD</bdi></p>
      <p>قد يظل المبلغ محجوزًا إذا لم يوضح المزوّد التكلفة.</p>
    </>}
    {audio ? <>
      <p>صوت مولّد بالذكاء الاصطناعي</p>
      <audio className="w-full" controls src={audio.url} aria-label="الرد بصوت اصطناعي" />
      {onUseAudio && <button type="button" className="ag-primary me-2 min-h-11" onClick={() =>
        onUseAudio(new File([audio.blob], 'madar-narration.mp3', { type: 'audio/mpeg' }), audio.text)}>
        استخدام الصوت والنص في الفيديو
      </button>}
      <button type="button" className="min-h-11 underline" onClick={() => setAudio(undefined)}>إزالة الصوت</button>
    </> : <button type="button" className="min-h-11 font-bold underline" disabled={busy} onClick={() => void send()}>
      {busy ? 'جارٍ المعالجة…' : review ? 'أوافق على الإرسال لهذه القراءة فقط' : 'مراجعة القراءة الصوتية عبر OpenAI'}
    </button>}
    {review && <button type="button" className="min-h-11 px-3" onClick={() => setReview(undefined)}>إلغاء</button>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
