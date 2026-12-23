import { Clock3 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../services/http';
import { Modal } from '../common/Modal';
import { cgCommand, useCgCommand } from './cgApi';
import { CgError, CgIconButton, cgAir, cgButton, cgInput, cgPrimary, cgRow } from './CgControls';
import { type UrgentTimerPlan, type UrgentTimerResult, requireTimerPlan,
  staleScene, timerClock, timerError, timerTimestamp } from './cgUrgentTimer';

interface Props {
  stationId: string;
  stationName: string;
  layer: number;
  templateKey?: string;
  shownAt?: number;
  fresh?: boolean;
  clockOffset?: number;
  verifyTarget: (signal?: AbortSignal) => Promise<void>;
  onDeadline?: (scheduled?: number) => void;
  statusKnown: boolean;
  canAir: boolean;
  blocked: boolean;
  refresh: () => Promise<unknown>;
}

type Review = { seconds: number; token: string };

function TimerCountdown({ hideAt, onElapsed, clockOffset }: { hideAt: number; onElapsed: () => void; clockOffset: number }) {
  const [now, setNow] = useState(Date.now);
  const readDeadline = useRef<number>(0);
  const remaining = Math.max(0, Math.ceil((hideAt - now - clockOffset) / 1000));
  const elapsed = remaining === 0;
  useEffect(() => {
    if (elapsed) {
      if (readDeadline.current !== hideAt) {
        readDeadline.current = hideAt;
        onElapsed();
      }
      return;
    }
    const update = () => setNow(Date.now());
    const interval = window.setInterval(update, 250);
    document.addEventListener('visibilitychange', update);
    return () => { window.clearInterval(interval); document.removeEventListener('visibilitychange', update); };
  }, [elapsed, hideAt, onElapsed]);

  if (!remaining) return <p role="status" className="text-sm font-semibold text-amber-800">بانتظار التحقق من الخروج</p>;
  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  const countdown = minutes + ':' + String(seconds).padStart(2, '0');
  return <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-slate-800">
    <span className="font-semibold">الخروج المجدول</span>
    <time dateTime={new Date(hideAt).toISOString()}><bdi>{timerClock(hideAt)}</bdi></time>
    <bdi role="timer" aria-label="الوقت المتبقي للخروج" className="rounded bg-blue-50 px-2 font-mono font-bold text-blue-800">{countdown}</bdi>
  </p>;
}

/** Mount once per observed manual scene so a replacement cannot inherit its deadline or review. */
export function CgUrgentExitTimer({ stationId, stationName, layer, templateKey, shownAt, fresh = true, clockOffset = 0, verifyTarget, onDeadline, statusKnown, canAir, blocked, refresh }: Props) {
  const path = '/urgent/layers/' + layer + '/exit-timer';
  const [open, setOpen] = useState(false);
  const [seconds, setSeconds] = useState(15);
  const [inspection, setInspection] = useState<UrgentTimerPlan>();
  const [inspectionError, setInspectionError] = useState('');
  const [inspecting, setInspecting] = useState(true);
  const [revision, retry] = useState(0);
  const [hideAt, setHideAt] = useState<number>();
  const [applying, setApplying] = useState(false);
  const [review, setReview] = useState<Review>();
  const command = useCgCommand();

  useEffect(() => {
    if (!statusKnown) { setReview(undefined); return; }
    const verify = new AbortController();
    setInspecting(true);
    setInspectionError('');
    void (async () => {
      try {
        const result = await cgCommand<UrgentTimerResult>(stationId, path, { action: 'inspectExit' });
        const plan = requireTimerPlan(result, layer, templateKey);
        if (verify.signal.aborted) return;
        setInspection(plan);
        setHideAt(timerTimestamp(plan.currentHideAt));
      } catch (error) {
        if (verify.signal.aborted) return;
        setInspection(undefined);
        setInspectionError(timerError(error));
        if (error instanceof ApiError && error.code === 'live_timer_stale') void refresh();
      } finally {
        if (!verify.signal.aborted) setInspecting(false);
      }
    })();
    return () => verify.abort();
  }, [layer, path, refresh, revision, stationId, statusKnown, templateKey]);

  useEffect(() => { onDeadline?.(hideAt); return () => onDeadline?.(undefined); }, [hideAt, onDeadline]);

  const ready = statusKnown && !inspecting && !inspectionError && !command.busy && !blocked;
  const maximum = timerTimestamp(inspection?.maximumHideAt);
  const validSeconds = Number.isInteger(seconds) && seconds >= 1 && seconds <= 86400;
  const choose = (value: number) => { setSeconds(value); setReview(undefined); command.clearError(); };

  function recover() {
    setReview(undefined);
    setInspection(undefined);
    retry(previous => previous + 1);
  }

  function handleError(error: unknown) {
    if (!(error instanceof ApiError) || (error.code && [
      'live_timer_stale', 'live_timer_unverified', 'live_timer_exit_capped', 'live_timer_save_failed', 'bridge_busy',
      'cg_uncertain', 'cg_verify_first', 'cg_clock_stale', 'integration_expired', 'integration_expiry_invalid',
    ].includes(error.code))) recover();
    throw new Error(timerError(error));
  }

  const requestPreview = () => command.run(async () => {
    if (!inspection || !validSeconds || !ready) return;
    setReview(undefined);
    try {
      await verifyTarget();
      const result = await cgCommand<UrgentTimerResult>(stationId, path, { action: 'previewExit', seconds });
      const plan = requireTimerPlan(result, layer, inspection.templateKey);
      if (!plan.review || !timerTimestamp(plan.proposedHideAt)) throw staleScene();
      await verifyTarget();
      setReview({ seconds, token: plan.review });
    } catch (error) {
      await refresh();
      handleError(error);
    }
  });

  const apply = () => command.run(async () => {
    if (!review || !canAir || !ready || review.seconds !== seconds) return;
    setReview(undefined);
    setApplying(true);
    try {
      await verifyTarget();
      const result = await cgCommand<UrgentTimerResult>(stationId, path, {
        action: 'applyExit', seconds: review.seconds, review: review.token,
      });
      const confirmed = timerTimestamp(result?.hideAt);
      if (!confirmed) {
        throw new ApiError(502, 'تعذّر تأكيد موعد الخروج.', 'cg_uncertain');
      }
      setHideAt(confirmed);
      setOpen(false);
    } catch (error) {
      handleError(error);
    } finally {
      setApplying(false);
      await refresh();
    }
  });

  return <div className={cgRow}>
    {hideAt && (fresh && statusKnown && !applying
      ? <TimerCountdown key={hideAt} hideAt={hideAt} clockOffset={clockOffset} onElapsed={refresh} />
      : <p role="status">بانتظار التحقق من الخروج · آخر موعد معروف <bdi>{timerClock(hideAt)}</bdi></p>)}
    <CgIconButton icon={Clock3} label="مؤقت خروج العاجل" tooltip="ضبط توقيت خروج العاجل المعروض" tone="signal" disabled={!statusKnown || blocked} onClick={() => {
      command.clearError();
      setReview(undefined);
      retry(value => value + 1);
      setOpen(true);
    }} />
    <Modal isOpen={open} title="مؤقت خروج العاجل" subtitle={stationName + ' · الطبقة ' + layer} onClose={() => {
      if (!command.busy) { setOpen(false); setReview(undefined); }
    }}>
      <div className="space-y-3 text-sm">
        {applying && <p role="status">موعد الخروج قيد التحقق من الجسر. لم يتأكد تغيير المؤقّت بعد.</p>}
        {templateKey && <p>القالب <bdi>{templateKey}</bdi>{shownAt && <> · بدأ العرض <time dateTime={new Date(shownAt).toISOString()}>{timerClock(shownAt)}</time></>}</p>}
        {statusKnown && inspecting && <p role="status">جارٍ الفحص…</p>}
        {!statusKnown && <p role="status">جارٍ التحقق من مشهد العاجل. حدّث حالة العرض قبل المتابعة.</p>}
        <CgError error={command.error || inspectionError} />
        {inspectionError && !inspecting && <button type="button" className={cgButton} disabled={!statusKnown || command.busy}
          onClick={() => { command.clearError(); recover(); }}>إعادة الفحص</button>}
        {inspection && !inspecting && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void requestPreview(); }}>
          {hideAt && <p>موعد الخروج المجدول <bdi>{timerClock(hideAt)}</bdi></p>}
          {maximum && <p className="text-slate-700">آخر موعد يسمح به الجسر <bdi>{timerClock(maximum)}</bdi></p>}
          <label className="grid gap-1">المدة بالثواني
            <input className={cgInput} type="number" min={1} max={86400} required value={Number.isFinite(seconds) ? seconds : ''}
              disabled={!ready} onChange={event => choose(event.target.valueAsNumber)} />
          </label>
          <div className={cgRow} aria-label="مدد مقترحة" role="group">
            {inspection.choices?.filter(choice => Number.isInteger(choice) && choice > 0 && choice <= 86400).map(choice =>
              <button key={choice} type="button" disabled={!ready} className={cgButton} aria-pressed={seconds === choice}
                onClick={() => choose(choice)}>{choice} ثانية</button>)}
          </div>
          <button className={cgPrimary} disabled={!ready || !validSeconds}>مراجعة المؤقّت</button>
        </form>}
        {review && <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <p>يبدأ المؤقّت عند التأكيد ويخرج العاجل بعد {review.seconds} ثانية.{hideAt ? ' سيحلّ محل الموعد الحالي.' : ''}</p>
          <button type="button" className={cgAir} disabled={!canAir || !ready || review.seconds !== seconds} onClick={() => void apply()}>
            تأكيد المؤقّت
          </button>
        </div>}
        {!canAir && <p className="text-slate-700">تفعيل المؤقّت يتطلب صلاحية البث لهذه المحطة.</p>}
      </div>
    </Modal>
  </div>;
}
