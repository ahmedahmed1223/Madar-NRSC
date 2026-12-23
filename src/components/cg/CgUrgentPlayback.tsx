import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { EyeOff, Pause, Pencil, Play, Radio, RefreshCw, SkipForward, Square } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { bridgePath, cgCommand, type CgPanelProps, useCgCommand, useCgQuery } from './cgApi';
import { CgError, CgIconButton, CgReview, cgButton, cgInput, cgPanel, cgPrimary, cgRow } from './CgControls';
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
  refreshSelection: () => Promise<boolean[]>;
  boardError?: string;
  selected: string[];
  selectionActions: HTMLDivElement | null;
  selectionError?: string;
  selectionBusy: boolean;
  boardReady: boolean;
  onStarted: (ids: string[]) => void;
  manual: ReturnType<typeof useCgQuery<{ live?: CgUrgentLive }>>;
  playback: ReturnType<typeof useCgQuery<CgUrgentPlaybackState>>;
  liveTitle?: string; confirmedTitle?: string; markedTitle?: string;
  hiding: boolean;
  onHideLive: (target: CgUrgentLive) => void;
  onEditLive?: () => void;
};

export function CgUrgentPlayback({ linked, onAir, refresh, station, canAir, canEdit, selected, selectionActions, refreshSelection, boardError, selectionError, selectionBusy, boardReady, onStarted, manual, playback, liveTitle, confirmedTitle, markedTitle, onEditLive, hiding, onHideLive }: Props) {
  const command = useCgCommand();
  const [mode, setMode] = useState<Mode>('');
  const [review, setReview] = useState<Review | null>(null);
  const [reviewStale, setReviewStale] = useState(false);
  const [textRefresh, setTextRefresh] = useState(0);
  const [localNow, setNow] = useState(Date.now);
  const clockOffset = onAir.checkedAt && onAir.data?.bridgeNowMs ? onAir.data.bridgeNowMs - onAir.checkedAt : 0;
  const now = Math.max(localNow, onAir.checkedAt ?? 0) + clockOffset;
  const run = playback.data?.run;
  const live = manual.data?.live;
  const tracked = getTrackedUrgent(onAir.data);
  const targetMismatch = !!onAir.data?.tracked && !tracked;
  const monitoring = linked || Number.isFinite(onAir.data?.lastReadAt);
  useEffect(() => {
    if (!monitoring) return;
    const update = () => setNow(Date.now());
    update();
    const interval = window.setInterval(update, 500);
    document.addEventListener('visibilitychange', update);
    return () => { window.clearInterval(interval); document.removeEventListener('visibilitychange', update); };
  }, [monitoring]);
  const airFresh = !onAir.error && airReadingIsFresh(onAir.data, now);
  const manualFallback = !tracked && !onAir.data?.tracked && live && !run && !manual.error ? live : undefined;
  const supportsLayerActions = linked || !!onAir.data?.templateKey;
  const showLegacyControls = !supportsLayerActions && !!manualFallback;
  const manualScene = supportsLayerActions && manualFallback ? {
    layer: manualFallback.layer, key: onAir.data?.templateKey || 'Urgent', name: '', at: 0, hideAt: 0,
    source: 'manual', by: '',
  } : undefined;
  const scene = tracked ?? manualScene;
  const liveLayer = live?.layer;
  const liveItemId = live?.itemId;
  const liveReview = live?.review;
  const verifyLegacyTimer = useCallback((signal?: AbortSignal) => {
    if (liveLayer === undefined || !liveItemId || !liveReview) throw staleScene();
    return verifyManualUrgent(station.id, { layer: liveLayer, itemId: liveItemId, review: liveReview }, signal);
  }, [liveItemId, liveLayer, liveReview, station.id]);
  const runStateKnown = !playback.pending && !playback.error;
  const statusKnown = runStateKnown && !manual.pending && !manual.error;
  const startStatusKnown = statusKnown && !targetMismatch && !onAir.error && !onAir.pending && (!monitoring || airFresh);
  const phaseIdentity = JSON.stringify([liveIdentity(live), tracked ? trackedSceneKey(tracked) : '']);
  const canPreview = canEdit && boardReady && startStatusKnown && !run && !selectionBusy && !command.busy && !hiding;
  const selectionLocked = selectionBusy || command.busy || hiding;
  const canActOnSelection = canEdit && !!selected.length && !selectionError && !selectionLocked && !(statusKnown && run);
  const selectionHelp = !canEdit ? 'تحتاج مراجعة التشغيل إلى صلاحية التحرير في هذه المحطة.'
    : !selected.length ? 'اختر العواجل من عمود التحديد.'
      : selectionError ? selectionError
        : selectionLocked ? 'جارٍ تنفيذ الإجراء الحالي…'
          : statusKnown && run ? 'يتاح تشغيل المحدد بعد انتهاء الدورة الحالية.'
            : boardError ? 'تعذّر تحديث جدول العواجل. اضغط لإعادة المحاولة.'
              : !boardReady ? 'الجدول غير جاهز للمراجعة. اضغط لتحديثه.'
                : manual.error || playback.error || onAir.error ? 'تعذّر التحقق من حالة الجسر. اضغط لإعادة المحاولة.'
                  : !startStatusKnown ? 'اضغط لتحديث حالة العرض أولًا، ثم افتح المراجعة.'
                    : 'راجع ترتيب العرض في المعاينة قبل تأكيد البث.';
  const validReview = review && !run && startStatusKnown && mode === review.mode && phaseIdentity === review.liveIdentity
    && (!review.ids.length || (!selectionBusy && !selectionError && boardReady &&
      JSON.stringify(selected) === JSON.stringify(review.ids)));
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
    setReview({ plan: data.preview, ids, mode, liveIdentity: phaseIdentity });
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
    : !statusKnown ? 'تعذّر التحقق من حالة العرض'
      : live ? 'عرض يدوي مؤكّد · الطبقة ' + live.layer : 'لا يوجد عرض فردي أو دورة قابلة للتحكم من هذا الحساب';
  const checkedAt = timerTimestamp(onAir.data?.lastReadAt);
  const status = runStateKnown && run ? runStatus
    : targetMismatch ? 'لا تتطابق الطبقة أو القالب مع إعداد العاجل. حدّث حالة العرض.'
    : onAir.error && !scene && !live ? 'تعذّرت قراءة طبقة العاجل. حدّث حالة العرض قبل التحكم.'
    : onAir.pending && !live ? 'جارٍ التحقق…'
    : !monitoring ? legacyStatus : onAir.pending ? 'جارٍ التحقق…'
      : manualFallback && statusKnown ? 'عرض يدوي' : !airFresh ? 'القراءة قديمة' : tracked ? 'على الهواء' : live && !linked ? legacyStatus : 'لا يوجد عاجل مرصود';
  const verification = targetMismatch ? undefined : airFresh ? 'قراءة مؤكّدة من الجسر'
    : monitoring && checkedAt ? 'آخر حالة معروفة من الجسر' : undefined;
  const sceneUnavailable = !canAir ? 'يتطلب التحكم صلاحية البث.' : run ? 'أوقف الدورة للتحكم في عرض فردي.' : '';
  const fallbackTitle = !statusKnown || run || targetMismatch ? undefined : live
    ? (!tracked || tracked.layer === live.layer ? confirmedTitle || liveTitle : undefined)
    : tracked && airFresh ? markedTitle : undefined;
  const fallbackLabel = !live ? 'عنوان الصف من جدول الجسر' : confirmedTitle ? 'النص عند تأكيد العرض' : 'عنوان العاجل المحفوظ';
  return <section className={cgPanel} aria-label="تشغيل العواجل">
    <section aria-label="حالة العواجل على الهواء" className="space-y-1.5 rounded-lg bg-slate-50 p-2 sm:p-3">
      <div className={cgRow + ' justify-between'}>
        <h3 className="text-base font-bold text-slate-900">على الهواء الآن</h3>
        <div className={cgRow}>
          <bdi className="max-w-48 break-words text-sm font-semibold text-slate-700">{station.name}</bdi>
          <CgIconButton icon={RefreshCw} label="تحديث حالة العرض"
            disabled={command.busy || playback.pending || manual.pending || onAir.pending}
            onClick={() => { setTextRefresh(value => value + 1); void refresh(); }} />
        </div>
      </div>
      <div role="status" aria-label="تأكيد حالة الهواء" className="space-y-2">
        <p className={'text-sm font-semibold ' + (airFresh && tracked && !run ? 'text-red-800' : 'text-slate-800')}>{status}</p>
        {verification && <p className={'text-xs ' + (airFresh ? 'text-slate-600' : 'text-amber-800')}>{verification}</p>}
        {runStateKnown && run && <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="font-semibold">الخطوة {run.step + 1} من {run.stepCount}</dt>
            <dd dir="auto" className="break-words">{run.current || (airFresh && tracked?.text?.trim()
              ? <>نص الطبقة من الجسر · <bdi>{tracked.text}</bdi></>
              : 'لم يبلغ الجسر عن نص الخطوة الحالية.')}</dd>
          </div>
          <div className="min-w-0">
            <dt className="font-semibold">التالي في الدورة</dt>
            <dd dir="auto" className="break-words">{run.next || 'لا توجد خطوة تالية معلنة.'}</dd>
          </div>
        </dl>}
        {monitoring && checkedAt && <p className="text-xs text-slate-600">آخر قراءة من الجسر <time dateTime={new Date(checkedAt).toISOString()}><bdi>{timerClock(checkedAt)}</bdi></time></p>}
        {!scene && fallbackTitle && <div><p className="text-xs text-slate-600">{fallbackLabel}</p>
          <p dir="auto" className="break-words font-semibold">{fallbackTitle}</p></div>}
      </div>
      {scene && <CgUrgentOnAir key={station.id + trackedSceneKey(scene) + (manualScene ? JSON.stringify([liveItemId, liveReview]) : '')} stationId={station.id} stationName={station.name} scene={scene}
        textRefresh={textRefresh} verifyManual={manualScene ? verifyLegacyTimer : undefined} fallbackTitle={fallbackTitle} fallbackLabel={fallbackLabel}
        fresh={manualScene ? statusKnown : airFresh} now={now} clockOffset={clockOffset} canEdit={canEdit} canAir={canAir} activeRun={Boolean(run)} blocked={hiding || command.busy || !runStateKnown}
        refresh={refresh} />}
      {showLegacyControls && live && canEdit && <CgUrgentExitTimer key={JSON.stringify([station.id, live.layer, live.itemId, live.review])}
        stationId={station.id} stationName={station.name} layer={live.layer} verifyTarget={verifyLegacyTimer} statusKnown={statusKnown} canAir={canAir} blocked={command.busy || hiding} refresh={refresh} />}
      {showLegacyControls && statusKnown && live && onEditLive && <CgIconButton icon={Pencil} label="تعديل العاجل المعروض"
        disabled={command.busy} onClick={onEditLive} />}
      {run && <div className={cgRow}>
        {run.state !== 'stop_unconfirmed' && <>
          <CgIconButton icon={run.state === 'paused' ? Play : Pause} label={run.state === 'paused' ? 'استئناف' : 'إيقاف مؤقت'}
            tone="signal" disabled={!canAir || command.busy || hiding || !runStateKnown}
            onClick={() => void runCommand(run, run.state === 'paused' ? 'resume' : 'pause')} />
          <CgIconButton icon={SkipForward} label="العاجل التالي"
            disabled={!canAir || command.busy || hiding || !runStateKnown || run.step + 1 >= run.stepCount}
            onClick={() => void runCommand(run, 'skip')} />
        </>}
        <CgIconButton icon={Square} label={run.state === 'stop_unconfirmed' ? 'إعادة محاولة الإيقاف' : 'إيقاف الدورة'}
          tone="danger" disabled={!canAir || command.busy || hiding || !runStateKnown} onClick={async () => {
            if (await confirmDialog('إيقاف دورة العواجل الجارية في محطة ' + station.name + '؟')) void runCommand(run, 'stop');
          }} />
      </div>}
      {showLegacyControls && live && <div className={cgRow}>
        <CgIconButton icon={EyeOff} label="إخفاء العاجل" tone="danger" disabled={!canAir || command.busy || hiding || !statusKnown}
          onClick={() => onHideLive(live)} />
      </div>}
      <div className={cgRow}>
        {(!scene || run) && <CgIconButton icon={Pencil} label="تصحيح النص على الهواء" disabled />}
        {(!scene || run) && !showLegacyControls && <CgIconButton icon={EyeOff} label="إخفاء العاجل" disabled />}
        {!run && <CgIconButton icon={Square} label="إيقاف الدورة" disabled />}
      </div>
      {sceneUnavailable && <p className="text-xs text-slate-600">{sceneUnavailable}</p>}
      {run && !runStateKnown && <p className="text-xs text-slate-600">حدّث حالة الدورة قبل إيقافها.</p>}
    </section>
    <CgError error={onAir.error || playback.error || manual.error} />
    {!review && <CgError error={command.error} />}
    {reviewStale && <p role="status" className="text-sm text-amber-800">{invalidReview}</p>}
    {!run && <div className="grid gap-2 border-t border-slate-200 pt-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:items-end">
      <label className="grid max-w-sm gap-1 text-xs font-semibold text-slate-700">نمط الدورة
        <select className={cgInput} value={mode} disabled={!canPreview} onChange={event => setMode(event.target.value as Mode)}>
          {modes.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-2 items-stretch gap-1.5 lg:flex lg:justify-end">
        <button type="button" className={(selected.length ? cgButton : cgPrimary) + ' inline-flex items-center justify-center gap-1.5'}
          disabled={!canPreview} onClick={() => void reviewRun([])}>
          <Play size={16} aria-hidden="true" />مراجعة تشغيل الكل
        </button>
      </div>
    </div>}
    {selectionActions && createPortal(<div className="min-w-0">
      <button type="button" className={selected.length ? cgPrimary : cgButton} aria-describedby="cg-urgent-selection-help"
        disabled={!canActOnSelection} onClick={() => {
          if (!canActOnSelection) return;
          if (canPreview) void reviewRun([...selected]);
          // Refresh is read-only. A second explicit click opens the review
          // after the verified state is available; no command uses stale data.
          else void command.run(async () => { await refreshSelection(); });
        }}>
        مراجعة تشغيل المحدد{selected.length ? ' (' + selected.length + ')' : ''}
      </button>
      <p id="cg-urgent-selection-help" aria-live="polite" className="mt-1 text-xs text-slate-600">{selectionHelp}</p>
    </div>, selectionActions)}
    <CgReview title={review?.ids.length ? 'مراجعة تشغيل المحدد' : 'مراجعة تشغيل الكل'} open={Boolean(validReview)}
      onClose={() => setReview(null)} busy={command.busy} disabled={!canAir || !startStatusKnown || Boolean(run)}
      confirm="تشغيل على الهواء" error={command.error} onConfirm={() => {
        if (!review || !validReview || !canAir) return;
        void send('/urgent/playback', {
          action: review.ids.length ? 'start-selected' : 'start', selectedIds: review.ids, mode: review.mode || null, review: review.plan.review,
        }, review.ids, async () => {
          const [currentPlayback, currentManual, reading] = await Promise.all([
            apiFetch<CgUrgentPlaybackState>(bridgePath(station.id, '/urgent/playback'), { cache: 'no-store' }),
            apiFetch<{ live?: CgUrgentLive }>(bridgePath(station.id, '/urgent/manual'), { cache: 'no-store' }),
            monitoring ? apiFetch<CgUrgentAir>(bridgePath(station.id, '/urgent/on-air'), { cache: 'no-store' }) : undefined,
          ]);
          const scene = getTrackedUrgent(reading);
          if (currentPlayback.run || (reading?.tracked && !scene) || (monitoring && !airReadingIsFresh(reading)) ||
            JSON.stringify([liveIdentity(currentManual.live), scene ? trackedSceneKey(scene) : '']) !== review.liveIdentity) {
            throw new Error(invalidReview);
          }
        });
      }}>
      {review && <>
        <p className="flex flex-wrap items-center gap-2"><Radio size={16} aria-hidden="true" />
          {review.plan.itemCount} عاجل · {review.plan.stepCount} خطوة · {review.plan.totalSeconds} ثانية
        </p>
        <p className="text-slate-700">الوجهة · {station.name} · الطبقة {review.plan.layer}<br />نمط الدورة · {modes.find(option => option.id === review.mode)?.label}</p>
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
