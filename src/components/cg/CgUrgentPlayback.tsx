import { useCallback, useEffect, useState } from 'react';
import { EyeOff, Pause, Play, Radio, RefreshCw, SkipForward, Square } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { bridgePath, cgCommand, type CgPanelProps, useCgCommand, useCgQuery } from './cgApi';
import { CgError, CgReview, CgTitle, cgAir, cgButton, cgInput, cgPanel, cgPrimary, cgRow } from './CgControls';
import { CgBroadcastCaptureLink } from './CgScreenCapture';
import { CgUrgentExitTimer } from './CgUrgentExitTimer';
import { type CgUrgentLive, staleScene, timerClock, timerTimestamp, verifyManualUrgent } from './cgUrgentTimer';
import { CgUrgentOnAir, type CgUrgentAir, airReadingIsFresh, getTrackedUrgent, trackedSceneKey } from './CgUrgentOnAir';

export type { CgUrgentLive } from './cgUrgentTimer';

const modes = [
  { id: '', label: 'حسب التوقيت' },
  { id: 'text', label: 'تحديث النص' },
  { id: 'exit', label: 'خروج قبل الخبر' },
  { id: 'auto_hide', label: 'إخفاء بعد الخبر' },
] as const;
type Mode = typeof modes[number]['id'];
export interface CgUrgentPlaybackState {
  run?: { id: string; state: string; step: number; stepCount: number; current?: string; next?: string };
  preview?: {
    review: string; totalSeconds: number; itemCount: number; stepCount: number; layer: number;
    replacesGraphic?: boolean; graphicName?: string; headlines?: string[]; notes?: string[];
    steps?: { text: string; startSeconds: number; holdSeconds: number }[];
  };
}
type Run = NonNullable<CgUrgentPlaybackState['run']>;
type RunAction = 'pause' | 'resume' | 'skip' | 'stop';
type Review = { plan: NonNullable<CgUrgentPlaybackState['preview']>; ids: string[]; mode: Mode; liveIdentity: string };

const liveIdentity = (live?: CgUrgentLive) => live ? JSON.stringify([live.itemId, live.layer, live.review]) : '';
const invalidReview = 'تغيّر التحديد أو نمط الدورة أو العرض الجاري. افتح مراجعة جديدة قبل التشغيل.';

type Props = CgPanelProps & {
  linked: boolean;
  onAir: ReturnType<typeof useCgQuery<CgUrgentAir>>;
  refresh: () => Promise<unknown>;
  selected: string[];
  boardReady: boolean;
  onStarted: (ids: string[]) => void;
  manual: ReturnType<typeof useCgQuery<{ live?: CgUrgentLive }>>;
  playback: ReturnType<typeof useCgQuery<CgUrgentPlaybackState>>;
  liveTitle?: string;
  hiding: boolean;
  onHideLive: (target: CgUrgentLive) => void;
  onEditLive?: () => void;
};

export function CgUrgentPlayback({ linked, onAir, refresh, station, canAir, canEdit, selected, boardReady, onStarted, manual, playback, liveTitle, onEditLive, hiding, onHideLive }: Props) {
  const command = useCgCommand();
  const [mode, setMode] = useState<Mode>('');
  const [review, setReview] = useState<Review | null>(null);
  const [reviewStale, setReviewStale] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!linked) return;
    const update = () => setNow(Date.now());
    update();
    const interval = window.setInterval(update, 500);
    document.addEventListener('visibilitychange', update);
    return () => { window.clearInterval(interval); document.removeEventListener('visibilitychange', update); };
  }, [linked]);
  const run = playback.data?.run;
  const live = manual.data?.live;
  const tracked = getTrackedUrgent(onAir.data);
  const airFresh = !onAir.error && airReadingIsFresh(onAir.data, now);
  const liveLayer = live?.layer;
  const liveItemId = live?.itemId;
  const liveReview = live?.review;
  const verifyLegacyTimer = useCallback((signal?: AbortSignal) => {
    if (liveLayer === undefined || !liveItemId || !liveReview) throw staleScene();
    return verifyManualUrgent(station.id, { layer: liveLayer, itemId: liveItemId, review: liveReview }, signal);
  }, [liveItemId, liveLayer, liveReview, station.id]);
  const runStateKnown = !playback.pending && !playback.error && (!linked || airFresh);
  const statusKnown = runStateKnown && !manual.pending && !manual.error;
  const canPreview = canEdit && boardReady && statusKnown && !run && !command.busy && !hiding;
  const validReview = review && !run && statusKnown && mode === review.mode && liveIdentity(live) === review.liveIdentity
    && (!review.ids.length || JSON.stringify(selected) === JSON.stringify(review.ids));
  useEffect(() => {
    if (review && !validReview) {
      setReview(null);
      setReviewStale(true);
    }
  }, [review, validReview]);

  const reviewRun = (ids: string[]) => command.run(async () => {
    setReviewStale(false);
    const data = await cgCommand<CgUrgentPlaybackState>(station.id, '/urgent/playback', {
      action: ids.length ? 'preview-selected' : 'preview', selectedIds: ids, mode: mode || null,
    });
    if (!data.preview) throw new Error('الجسر لم يعد معاينة صالحة. حدّث حالة التشغيل وحاول مجددًا.');
    setReview({ plan: data.preview, ids, mode, liveIdentity: liveIdentity(live) });
  });
  const send = (path: string, body: object, startedIds?: string[], verify?: () => Promise<void>) => command.run(async () => {
    setReview(null);
    try {
      await verify?.();
      const result = await cgCommand<CgUrgentPlaybackState>(station.id, path, body);
      if (startedIds?.length && result.run) onStarted(startedIds);
    } finally {
      await refresh();
    }
  });

  const runCommand = (target: Run, action: RunAction) => send('/urgent/playback',
    { action, runId: target.id, ...(action === 'skip' && { step: target.step }) }, undefined, async () => {
      const { run: latest } = await apiFetch<CgUrgentPlaybackState>(bridgePath(station.id, '/urgent/playback'), { cache: 'no-store' });
      if (!latest || latest.id !== target.id || (action === 'skip' && latest.step !== target.step)
        || ((action === 'pause' || action === 'resume') && latest.state !== target.state)) {
        throw new Error('تغيّرت دورة العواجل أو خطوتها. أعد الإجراء بعد تحديث الحالة.');
      }
    });

  const runStatus = run && (run.state === 'stop_unconfirmed' ? 'الإيقاف غير مؤكّد' : run.state === 'paused' ? 'متوقف مؤقتًا' : 'قيد العرض');
  const legacyStatus = playback.pending || manual.pending ? 'جارٍ تحميل حالة العرض…'
    : !statusKnown ? 'تعذّر التحقق من حالة العرض' : run ? runStatus
      : live ? 'عرض يدوي مؤكّد · الطبقة ' + live.layer : 'لا يبلغ الجسر عن عرض عواجل قابل للمتابعة';
  const checkedAt = timerTimestamp(onAir.data?.lastReadAt);
  const status = !linked ? legacyStatus : onAir.pending ? 'جارٍ التحقق من حالة العرض…'
    : !airFresh ? 'العرض غير مؤكّد' : run ? runStatus : tracked ? 'على الهواء' : 'لا يوجد تشغيل مرصود للعواجل';
  return <section className={cgPanel} aria-label="تشغيل العواجل">
    <CgTitle title="تشغيل العواجل" />
    <section aria-label="حالة العواجل على الهواء" className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <div className={cgRow + ' justify-between'}>
        <h3 className="text-sm font-bold">على الهواء الآن</h3>
        <div className={cgRow}>
          {!linked && station.bridgeLiveUrl && <CgBroadcastCaptureLink bridgeLiveUrl={station.bridgeLiveUrl} stationName={station.name} />}
          <button type="button" className={cgButton + ' inline-flex items-center gap-2'}
            disabled={command.busy || playback.pending || manual.pending || onAir.pending} onClick={() => void refresh()}>
            <RefreshCw size={16} aria-hidden="true" />تحديث حالة العرض
          </button>
        </div>
      </div>
      <div role="status" className="space-y-2">
        <p className={'text-sm font-semibold ' + (linked && airFresh && tracked && !run ? 'text-red-800' : 'text-slate-800')}>{status}</p>
        {statusKnown && run && <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="font-semibold">الخطوة {run.step + 1} من {run.stepCount}</dt>
            <dd dir="auto" className="break-words">{run.current || 'لم يبلغ الجسر عن نص الخطوة الحالية.'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="font-semibold">التالي في الدورة</dt>
            <dd dir="auto" className="break-words">{run.next || 'لا توجد خطوة تالية معلنة.'}</dd>
          </div>
        </dl>}
        {linked && checkedAt && <p className="text-xs text-slate-600">آخر قراءة من الجسر <time dateTime={new Date(checkedAt).toISOString()}><bdi>{timerClock(checkedAt)}</bdi></time></p>}
        {!linked && statusKnown && live && !run && <p className="text-sm">عنوان العنصر في الجدول · <bdi>{liveTitle || 'غير ظاهر في الصفحة الحالية'}</bdi></p>}
      </div>
      {linked && tracked && <CgUrgentOnAir key={station.id + trackedSceneKey(tracked)} stationId={station.id} scene={tracked}
        fresh={airFresh} now={now} canEdit={canEdit} canAir={canAir} activeRun={Boolean(run)} blocked={hiding || command.busy || !statusKnown}
        refresh={refresh} />}
      {!linked && live && !run && canEdit && <CgUrgentExitTimer key={JSON.stringify([station.id, live.layer, live.itemId, live.review])}
        stationId={station.id} layer={live.layer} verifyTarget={verifyLegacyTimer} statusKnown={statusKnown} canAir={canAir} blocked={command.busy || hiding} refresh={refresh} />}
      {!linked && statusKnown && live && !run && onEditLive && <button type="button" className={cgButton} disabled={command.busy}
        onClick={onEditLive}>تعديل العاجل المعروض</button>}
      {run && <div className={cgRow}>
        {run.state !== 'stop_unconfirmed' && <>
          <button type="button" className={cgButton + ' inline-flex items-center gap-2'} disabled={!canAir || command.busy || hiding || !runStateKnown}
            onClick={() => void runCommand(run, run.state === 'paused' ? 'resume' : 'pause')}>
            {run.state === 'paused' ? <Play size={16} aria-hidden="true" /> : <Pause size={16} aria-hidden="true" />}
            {run.state === 'paused' ? 'استئناف' : 'إيقاف مؤقت'}
          </button>
          <button type="button" className={cgButton + ' inline-flex items-center gap-2'}
            disabled={!canAir || command.busy || hiding || !runStateKnown || run.step + 1 >= run.stepCount}
            onClick={() => void runCommand(run, 'skip')}><SkipForward size={16} aria-hidden="true" />العاجل التالي</button>
        </>}
        <button type="button" className={cgAir + ' inline-flex items-center gap-2'} disabled={!canAir || command.busy || hiding || !runStateKnown} onClick={async () => {
          if (await confirmDialog('إيقاف دورة العواجل الجارية؟')) void runCommand(run, 'stop');
        }}><Square size={16} aria-hidden="true" />{run.state === 'stop_unconfirmed' ? 'إعادة محاولة الإيقاف' : 'إيقاف الدورة'}</button>
      </div>}
      {!linked && live && !run && <div className={cgRow}>
        <button type="button" className={cgAir + ' inline-flex items-center gap-2'} disabled={!canAir || command.busy || hiding || !statusKnown}
          onClick={() => onHideLive(live)}><EyeOff size={16} aria-hidden="true" />إخفاء العاجل</button>
      </div>}
    </section>
    <CgError error={onAir.error || playback.error || manual.error} />
    {!review && <CgError error={command.error} />}
    {reviewStale && <p role="status" className="text-sm text-amber-800">{invalidReview}</p>}
    {!run && <div className="grid gap-2 border-t border-slate-200 pt-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:items-end">
      <label className="grid max-w-sm gap-1 text-xs font-semibold text-slate-700">نمط الدورة
        <select className={cgInput} value={mode} disabled={!canPreview} onChange={event => setMode(event.target.value as Mode)}>
          {modes.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-2 items-stretch gap-2 lg:flex lg:justify-end">
        <button type="button" className={(selected.length ? cgButton : cgPrimary) + ' inline-flex items-center justify-center gap-1.5'}
          disabled={!canPreview} onClick={() => void reviewRun([])}>
          <Play size={16} aria-hidden="true" />مراجعة تشغيل الكل
        </button>
        <button type="button" className={selected.length ? cgPrimary : cgButton} disabled={!canPreview || !selected.length}
          onClick={() => void reviewRun([...selected])}>
          مراجعة تشغيل المحدد{selected.length ? ' (' + selected.length + ')' : ''}
        </button>
      </div>
      <p className="text-xs text-slate-600 lg:col-span-2">راجع ترتيب العرض في المعاينة قبل تأكيد البث.</p>
    </div>}
    <CgReview title={review?.ids.length ? 'مراجعة تشغيل المحدد' : 'مراجعة تشغيل الكل'} open={Boolean(validReview)}
      onClose={() => setReview(null)} busy={command.busy} disabled={!canAir || !statusKnown || Boolean(run)}
      confirm="تشغيل على الهواء" error={command.error} onConfirm={() => {
        if (!review || !validReview || !canAir) return;
        void send('/urgent/playback', {
          action: review.ids.length ? 'start-selected' : 'start', selectedIds: review.ids, mode: review.mode || null, review: review.plan.review,
        }, review.ids, async () => {
          const [currentPlayback, currentManual] = await Promise.all([
            apiFetch<CgUrgentPlaybackState>(bridgePath(station.id, '/urgent/playback'), { cache: 'no-store' }),
            apiFetch<{ live?: CgUrgentLive }>(bridgePath(station.id, '/urgent/manual'), { cache: 'no-store' }),
          ]);
          if (currentPlayback.run || liveIdentity(currentManual.live) !== review.liveIdentity) throw new Error(invalidReview);
        });
      }}>
      {review && <>
        <p className="flex flex-wrap items-center gap-2"><Radio size={16} aria-hidden="true" />
          {review.plan.itemCount} عاجل · {review.plan.stepCount} خطوة · {review.plan.totalSeconds} ثانية · الطبقة {review.plan.layer}
        </p>
        <p className="text-slate-600">نمط الدورة · {modes.find(option => option.id === review.mode)?.label}</p>
        {review.plan.replacesGraphic && <p className="text-amber-800">سيستبدل المشهد القائم {review.plan.graphicName}.</p>}
        {Boolean(review.plan.headlines?.length) && <ol aria-label="ترتيب العواجل في الدور" className="list-inside list-decimal">
          {review.plan.headlines?.map((headline, index) => <li key={index} dir="auto">{headline}</li>)}
        </ol>}
        {Boolean(review.plan.steps?.length) && <details className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <summary className="cursor-pointer font-semibold">توقيت خطوات العرض</summary>
          <ol className="list-inside list-decimal space-y-1 py-2">
            {review.plan.steps?.map((step, index) => <li key={index}><bdi>{step.text}</bdi> · يبدأ عند {step.startSeconds} ث · يعرض {step.holdSeconds} ث</li>)}
          </ol>
        </details>}
        {review.plan.notes?.map((note, index) => <p key={index}>{note}</p>)}
        {!canAir && <p>العرض المباشر غير متاح لصلاحياتك أو لهذه المحطة.</p>}
      </>}
    </CgReview>
  </section>;
}
