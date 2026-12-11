import { useEffect, useRef, useState } from 'react';
import type { Episode } from '../../types';
import { episodeGuestList, guestKey, segmentGuests } from '../../shared/episodePlan';
import type { EpisodeQuestionImportPreview, EpisodeQuestionImportResult } from '../../shared/episodeQuestionImport';
import { dataStore } from '../../services/dataStore';
import { ApiError, apiFetch } from '../../services/http';
import { notify } from '../../services/notify';
import { FormPage } from '../common/FormPage';

const primary = 'min-h-11 rounded-lg bg-blue-700 px-4 text-sm font-bold text-white hover:bg-blue-800 disabled:opacity-50';
const secondary = 'min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50';
const field = 'mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm';

export function EpisodeQuestionImportReview({ episode, questions, userId, canReview, entryIsCurrent, onClose }: {
  episode: Episode; questions: string[]; userId: string; canReview: boolean; entryIsCurrent: () => boolean; onClose: () => void;
}) {
  const [segmentId, setSegmentId] = useState('');
  const [guestId, setGuestId] = useState('');
  const [review, setReview] = useState<EpisodeQuestionImportPreview | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const segments = (episode.rundown || []).filter(segment => segment.segmentType !== 'BREAK');
  const assigned = segmentGuests(segments.find(segment => segment.id === segmentId));
  const guests = assigned.length ? assigned : episodeGuestList(episode);
  const dbId = dataStore.workspaceDatabase(userId);
  const blocked = !canReview || dataStore.hasPendingWrite('episodes', episode.id);
  const current = () => !!dbId && entryIsCurrent() && dataStore.workspaceDatabase(userId) === dbId;
  const url = '/api/v1/episodes/' + encodeURIComponent(episode.id) + '/question-import/';

  async function submit(kind: 'preview' | 'apply') {
    const confirmation = review?.confirmation;
    const retry = kind === 'apply' && uncertain;
    if (request.current || !current() || (!retry && (blocked || dataStore.hasPendingWrite('episodes', episode.id))) ||
        (kind === 'apply' && !confirmation)) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(kind);
    setMessage('');
    const config = { method: 'POST', cache: 'no-store' as const,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) };
    try {
      if (kind === 'preview') {
        const { data } = await apiFetch<{ data: EpisodeQuestionImportPreview }>(url + kind, {
          ...config, json: { questions, segmentId: segmentId || undefined, guestId: guestId || undefined },
        });
        if (controller.signal.aborted || !current()) return;
        if (data?.episodeId !== episode.id || data.scope?.dbId !== dbId || data.scope?.userId !== userId) {
          setMessage('تغيّر نطاق العمل. افتح الحلقة مجددًا.');
          return;
        }
        setReview(data);
      } else if (confirmation) {
        const { data } = await apiFetch<{ data: EpisodeQuestionImportResult }>(url + kind, { ...config, json: confirmation });
        if (controller.signal.aborted || !current()) return;
        if (data?.episodeId !== episode.id || data.version !== confirmation.baseV + 1 ||
            data.questionIds?.length !== confirmation.questions.length) throw new Error('Unconfirmed question save');
        notify({ type: 'success', message: 'حُفظت الأسئلة المحددة في الحلقة.' });
        onClose();
        void dataStore.pull();
      }
    } catch (error) {
      if (controller.signal.aborted || !current()) return;
      const known = error instanceof ApiError && error.status < 500 && error.status !== 408;
      if (kind === 'apply' && !known) {
        setUncertain(true);
        setMessage('تعذّر تأكيد الحفظ. يمكنك إعادة طلب الإدراج نفسه.');
        void dataStore.pull();
      } else {
        if (kind === 'apply') {
          setReview(null);
          setUncertain(false);
          void dataStore.pull();
        }
        setMessage(known ? error.message : 'تعذّرت قراءة النسخة المحفوظة. أعد المحاولة.');
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted && current()) setBusy(null);
    }
  }

  function close() {
    if (request.current) return false;
    onClose();
  }

  const list = review ? review.confirmation?.questions ?? [] : questions;
  return <FormPage isOpen onClose={close} closeDisabled={!!busy} title="مراجعة إدراج الأسئلة" maxWidth="md">
    <div className="space-y-4 text-start text-sm">
      {review
        ? <p className="text-slate-700">عدد الأسئلة المحفوظة في الحلقة {review.existingCount}. {review.confirmation && 'ستُضاف الأسئلة التالية كأسئلة أساسية.'}</p>
        : <p className="text-slate-700">اختر موضع الأسئلة في الحلقة. راجع ما تفترضه الصياغة من وقائع قبل إدراجها.</p>}
      {message && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-amber-900">{message}</p>}
      {!review && <fieldset className="grid gap-3 sm:grid-cols-2" disabled={!!busy}>
        <legend className="sr-only">موضع الأسئلة</legend>
        <label className="font-semibold text-slate-800">الفقرة
          <select className={field} value={segmentId} onChange={event => { setSegmentId(event.target.value); setGuestId(''); }}>
            <option value="">بدون فقرة</option>
            {segments.map(segment => <option key={segment.id} value={segment.id}>{segment.title}</option>)}
          </select>
        </label>
        <label className="font-semibold text-slate-800">موجّهة إلى
          <select className={field} value={guestId} onChange={event => setGuestId(event.target.value)}>
            <option value="">كل الضيوف</option>
            {guests.map(guest => <option key={guestKey(guest)} value={guestKey(guest)}>{guest.guestName}</option>)}
          </select>
        </label>
      </fieldset>}
      {review && <p className="break-words rounded-lg bg-slate-100 px-3 py-2 font-semibold text-slate-800">
        {review.segmentTitle || 'بدون فقرة'} · {review.guestName || 'كل الضيوف'}
      </p>}
      {list.length > 0 && <ol aria-label={review ? 'الأسئلة التي ستُضاف' : 'الأسئلة المختارة'}
        className="list-decimal space-y-2 ps-6 text-slate-900">
        {list.map((text, index) => <li key={index} dir="auto" className="break-words">{text}</li>)}
      </ol>}
      {!!review?.duplicateQuestions.length && <div className="rounded-lg bg-amber-50 p-3 text-amber-900">
        <p className="font-semibold">{list.length ? 'أسئلة مكررة ستُستبعد من الإدراج' : 'الأسئلة المختارة مكررة'}</p>
        <ul className="mt-1 list-disc ps-5">
          {review.duplicateQuestions.map((text, index) => <li key={index} dir="auto" className="break-words">{text}</li>)}
        </ul>
      </div>}
      {blocked && !uncertain && <p role="status" className="text-slate-700">يتطلب الإدراج قفل تحرير ساريًا ومزامنة التغييرات المحلية.</p>}
      <div className="flex flex-wrap gap-2 border-t border-slate-200 pt-4">
        {!review
          ? <button type="button" className={primary} onClick={() => void submit('preview')} disabled={!!busy || blocked}>
            {busy === 'preview' ? 'جارٍ قراءة النسخة المحفوظة…' : 'راجع النسخة الحالية'}
          </button>
          : review.confirmation && <button type="button" className={primary} onClick={() => void submit('apply')} disabled={!!busy || (blocked && !uncertain)}>
            {busy === 'apply' ? 'جارٍ التحقق من الحفظ…' : uncertain ? 'أعد محاولة الإدراج' : 'أدرج الأسئلة المحددة'}
          </button>}
        {review && !uncertain && <button type="button" className={secondary} disabled={!!busy} onClick={() => {
          setReview(null);
          setMessage('');
        }}>تعديل الموضع</button>}
      </div>
    </div>
  </FormPage>;
}
