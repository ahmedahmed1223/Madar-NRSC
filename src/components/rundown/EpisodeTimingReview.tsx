import { useEffect, useRef, useState } from 'react';
import { Clock } from 'lucide-react';
import { minutesLabel, segmentClock } from '../../shared/durations';
import type { EpisodeTimingReview as TimingReview } from '../../shared/episodeTimingReview';
import { plannedRundownTiming, rundownTimingSummary } from '../../shared/rundown';
import { dataStore } from '../../services/dataStore';
import { ApiError, apiFetch } from '../../services/http';
import { notify } from '../../services/notify';
import { Modal } from '../common/Modal';

type Panel = { state: 'closed' | 'loading' } | { state: 'review'; review: TimingReview } | { state: 'error'; message: string };
const sourceLabels = { SCRIPT_READING: 'تقدير قراءة النص', REPORT_TARGET: 'المدة المستهدفة للتقرير', MEDIA_DURATION: 'المدة المسجّلة للمادة' };

export function EpisodeTimingReview({ episodeId, userId, canReview, entryIsCurrent }: {
  episodeId: string; userId: string; canReview: boolean; entryIsCurrent: () => boolean;
}) {
  const [panel, setPanel] = useState<Panel>({ state: 'closed' });
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController | null>(null);
  const applying = useRef(false);
  useEffect(() => () => request.current?.abort(), []);

  const url = '/api/v1/episodes/' + encodeURIComponent(episodeId) + '/rundown-timing';
  const dbId = dataStore.workspaceDatabase(userId);
  const current = () => !!dbId && entryIsCurrent() && dataStore.workspaceDatabase(userId) === dbId;
  const pendingWrite = dataStore.hasPendingWrite('episodes', episodeId);
  const blocked = !canReview || pendingWrite;

  async function open() {
    if (blocked || !current() || applying.current) return;
    request.current?.abort();
    const operation = new AbortController();
    request.current = operation;
    setSelected(new Set());
    setPanel({ state: 'loading' });
    try {
      const result = await apiFetch<{ data: TimingReview }>(url, {
        signal: AbortSignal.any([operation.signal, AbortSignal.timeout(10_000)]), cache: 'no-store',
      });
      if (operation.signal.aborted || !current()) return;
      const review = result.data;
      if (review?.episodeId !== episodeId || review.scope.dbId !== dbId || review.scope.userId !== userId) {
        setPanel({ state: 'error', message: 'تغيّر نطاق العمل. افتح الحلقة مجددًا.' });
        return;
      }
      setPanel({ state: 'review', review });
    } catch (error) {
      if (!operation.signal.aborted && current()) {
        setPanel({ state: 'error', message: error instanceof ApiError ? error.message : 'تعذّر تحميل المدد المقترحة.' });
      }
    }
  }

  function close() {
    if (applying.current) return;
    request.current?.abort();
    setPanel({ state: 'closed' });
  }

  async function apply() {
    if (blocked || !current() || applying.current || panel.state !== 'review' || !selected.size ||
        dataStore.hasPendingWrite('episodes', episodeId)) return;
    const { baseV, lockV, scope, rows } = panel.review;
    const reviewedMedia = rows.flatMap(({ segmentId, proposal }) => selected.has(segmentId) && proposal?.source === 'MEDIA_DURATION'
      ? [{ segmentId, assetId: proposal.assetId, assetV: proposal.assetV }] : []);
    applying.current = true;
    setSaving(true);
    const operation = new AbortController();
    request.current = operation;
    try {
      const response = await apiFetch<{ data: { episodeId: string; version: number } }>(url, {
        method: 'POST', cache: 'no-store', signal: AbortSignal.any([operation.signal, AbortSignal.timeout(10_000)]),
        json: { baseV, lockV, ...scope, selectedIds: [...selected], reviewedMedia },
      });
      if (operation.signal.aborted || !current()) return;
      if (response.data?.episodeId !== episodeId || response.data.version !== baseV + 1) throw new Error('Unconfirmed timing save');
      setPanel({ state: 'closed' });
      notify({ type: 'success', message: 'حُفظت المدد المحددة في الرانداون.' });
      void dataStore.pull();
    } catch (error) {
      if (!operation.signal.aborted && current()) {
        setPanel({ state: 'error', message: error instanceof ApiError && error.status < 500 ? error.message
          : 'تعذّر تأكيد الحفظ. افتح المعاينة للتحقق من آخر المدد المحفوظة.' });
        void dataStore.pull();
      }
    } finally {
      applying.current = false;
      if (!operation.signal.aborted) setSaving(false);
    }
  }

  function toggle(id: string) {
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const review = panel.state === 'review' ? panel.review : undefined;
  const before = review && plannedRundownTiming(review.rows.map(row => ({ durationSeconds: row.durationSeconds ?? undefined })), review.slotMinutes);
  const after = review && plannedRundownTiming(review.rows.map(row => ({
    durationSeconds: (selected.has(row.segmentId) ? row.proposal?.seconds : row.durationSeconds) ?? undefined,
  })), review.slotMinutes);
  const hasProposals = review?.rows.some(row => row.proposal);
  return <>
    <button type="button" onClick={() => void open()} disabled={blocked}
      title={pendingWrite ? 'انتظر مزامنة التغييرات المحفوظة' : !canReview ? 'يلزم قفل تحرير الحلقة' : undefined}
      className="min-h-11 flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50">
      <Clock size={16} aria-hidden="true" /> مراجعة المدد المقترحة
    </button>
    <Modal isOpen={panel.state !== 'closed'} onClose={close} title="مراجعة المدد المقترحة" maxWidth="2xl">
      {panel.state === 'loading' && <p role="status" className="text-sm text-slate-700">جارٍ قراءة الرانداون المحفوظ…</p>}
      {panel.state === 'error' && <div className="space-y-3">
        <p role="alert" className="text-sm font-medium text-red-800">{panel.message}</p>
        <button type="button" onClick={() => void open()} disabled={blocked}
          className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50">
          إعادة قراءة المعاينة
        </button>
      </div>}
      {review && before && after && <>
        <p className="mb-3 text-sm text-slate-700">اختر المدد التي تريد حفظها في رانداون الحلقة.</p>
        <div className="grid gap-2 rounded-lg bg-slate-100 p-3 text-sm text-slate-800 sm:grid-cols-2">
          <p className="sm:col-span-2">المدة المقررة للحلقة {before.slotSeconds ? minutesLabel(before.slotSeconds) : 'غير محددة'}</p>
          <div role="group" aria-label="الخطة المحفوظة">
            <p className="font-semibold">الخطة المحفوظة</p>
            <p>{rundownTimingSummary(before)}</p>
          </div>
          <div role="group" aria-label="بعد الاختيار" aria-live="polite">
            <p className="font-semibold">بعد الاختيار</p>
            <p>{rundownTimingSummary(after)}</p>
          </div>
        </div>
        {!hasProposals && <p className="mt-3 text-sm text-slate-700">لا تتوفر مدد مقترحة للفقرات الحالية.</p>}
        <ul aria-label="مدد الفقرات" className="mt-2 divide-y divide-slate-200">
          {review.rows.map(row => (
            <li key={row.segmentId} className="flex flex-wrap items-center justify-between gap-x-3 py-2 text-sm">
              <div className="min-w-0">
                <p className="break-words font-semibold text-slate-900">{row.title}</p>
                <p className="text-xs text-slate-700">المخططة {row.durationSeconds === null ? 'غير محددة' : segmentClock(row.durationSeconds)}</p>
              </div>
              {row.proposal && <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-blue-800">
                <input type="checkbox" className="size-5 accent-blue-700" aria-label={'اختيار مدة ' + row.title}
                  checked={selected.has(row.segmentId)} disabled={saving || blocked} onChange={() => toggle(row.segmentId)} />
                <span className="min-w-0">
                  {sourceLabels[row.proposal.source]} · {segmentClock(row.proposal.seconds)}
                  {row.proposal.source === 'MEDIA_DURATION' && <span className="block break-words text-xs text-blue-800">{row.proposal.assetTitle}</span>}
                </span>
              </label>}
            </li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap justify-end gap-2 border-t border-slate-200 pt-3">
          <button type="button" onClick={close} disabled={saving}
            className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-800 hover:bg-slate-100">إلغاء</button>
          <button type="button" onClick={() => void apply()} disabled={!selected.size || blocked || saving}
            className="min-h-11 rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800 disabled:bg-slate-200 disabled:text-blue-900">
            {saving ? 'جارٍ حفظ المدد…' : 'حفظ المدد المحددة'}
          </button>
        </div>
      </>}
    </Modal>
  </>;
}
