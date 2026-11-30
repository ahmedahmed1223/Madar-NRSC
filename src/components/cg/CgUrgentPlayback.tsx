import { useState } from 'react';
import { Play, Radio } from 'lucide-react';
import { confirmDialog } from '../../services/dialogs';
import { bridgePath, cgCommand, type CgPanelProps, useCgCommand, useCgQuery } from './cgApi';
import { CgError, CgReview, CgTitle, cgAir, cgButton, cgPanel, cgPrimary, cgRow } from './CgControls';
import { CgUrgentExitTimer } from './CgUrgentTiming';

const modes = [
  { id: '', label: 'حسب التوقيت' },
  { id: 'text', label: 'تحديث النص' },
  { id: 'exit', label: 'خروج قبل الخبر' },
  { id: 'auto_hide', label: 'إخفاء بعد الخبر' },
] as const;
type Mode = typeof modes[number]['id'];
interface Playback {
  run?: { id: string; state: string; step: number; stepCount: number; current?: string; next?: string };
  preview?: {
    review: string; totalSeconds: number; itemCount: number; stepCount: number; layer: number;
    replacesGraphic?: boolean; graphicName?: string; headlines?: string[]; notes?: string[];
    steps?: { text: string; startSeconds: number; holdSeconds: number }[];
  };
}
export type CgUrgentLive = { itemId: string; layer: number; review: string };
type Review = { plan: NonNullable<Playback['preview']>; ids: string[]; mode: Mode };
type Props = CgPanelProps & {
  selected: string[];
  boardReady: boolean;
  onStarted: (ids: string[]) => void;
  manual: ReturnType<typeof useCgQuery<{ live?: CgUrgentLive }>>;
  liveTitle?: string;
  onEditLive?: () => void;
};

export function CgUrgentPlayback({ station, canAir, canEdit, selected, boardReady, onStarted, manual, liveTitle, onEditLive }: Props) {
  const playback = useCgQuery<Playback>(bridgePath(station.id, '/urgent/playback'), 4000);
  const command = useCgCommand();
  const [mode, setMode] = useState<Mode>('');
  const [timerOpen, setTimerOpen] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const run = playback.data?.run;
  const live = manual.data?.live;
  const runStateKnown = !playback.pending && !playback.error;
  const statusKnown = runStateKnown && !manual.pending && !manual.error;
  const canPreview = canEdit && boardReady && statusKnown && !run && !command.busy;
  const refresh = () => Promise.all([playback.refresh(), manual.refresh()]);

  const reviewRun = (ids: string[]) => command.run(async () => {
    const data = await cgCommand<Playback>(station.id, '/urgent/playback', {
      action: ids.length ? 'preview-selected' : 'preview', selectedIds: ids, mode: mode || null,
    });
    if (!data.preview) throw new Error('الجسر لم يعد معاينة صالحة. حدّث حالة التشغيل وحاول مجددًا.');
    setReview({ plan: data.preview, ids, mode });
  });
  const send = (path: string, body: object, startedIds?: string[]) => command.run(async () => {
    setReview(null);
    try {
      const result = await cgCommand<Playback>(station.id, path, body);
      if (startedIds?.length && result.run) onStarted(startedIds);
    } finally {
      await refresh();
    }
  });

  const runStatus = run && (run.state === 'stop_unconfirmed' ? 'الإيقاف غير مؤكّد' : run.state === 'paused' ? 'متوقف مؤقتًا' : 'قيد العرض');
  const status = playback.pending || manual.pending ? 'جارٍ تحميل حالة العرض…'
    : !statusKnown ? 'تعذّر التحقق من حالة العرض' : run ? runStatus
      : live ? 'عرض يدوي مؤكّد · الطبقة ' + live.layer : 'لا يبلغ الجسر عن عرض عواجل قابل للمتابعة';
  return <section className={cgPanel} aria-label="تشغيل العواجل">
    <CgTitle title="تشغيل العواجل" />
    <section aria-label="حالة العواجل على الهواء" className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <div className={cgRow + ' justify-between'}>
        <h3 className="text-sm font-bold">على الهواء الآن</h3>
        <button type="button" className={cgButton} disabled={command.busy || playback.pending || manual.pending} onClick={() => void refresh()}>تحديث حالة العرض</button>
      </div>
      <div role="status" className="space-y-2">
        <p className="text-sm">{status}</p>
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
        {statusKnown && live && !run && <p className="text-sm">عنوان العنصر في الجدول · <bdi>{liveTitle || 'غير ظاهر في الصفحة الحالية'}</bdi></p>}
      </div>
      {statusKnown && live && !run && onEditLive && <button type="button" className={cgButton} disabled={command.busy}
        onClick={onEditLive}>تعديل العاجل المعروض</button>}
    </section>
    <CgError error={playback.error || manual.error} />
    {!review && <CgError error={command.error} />}
    {!run && <>
      <div className="space-y-1">
        <p id="cg-playback-mode-label" className="text-sm font-semibold text-slate-700">نمط الدورة</p>
        <div role="group" aria-labelledby="cg-playback-mode-label" className={cgRow}>
          {modes.map(option => <button key={option.id} type="button" className={cgButton + (mode === option.id ? ' border-blue-600 bg-blue-50 text-blue-800' : '')}
            aria-pressed={mode === option.id} disabled={!canPreview} onClick={() => setMode(option.id)}>{option.label}</button>)}
        </div>
      </div>
      <div className={cgRow}>
        <button type="button" className={cgPrimary + ' inline-flex items-center gap-2'} disabled={!canPreview} onClick={() => void reviewRun([])}>
          <Play size={17} aria-hidden="true" />مراجعة تشغيل الكل
        </button>
        <button type="button" className={cgButton} disabled={!canPreview || !selected.length} onClick={() => void reviewRun([...selected])}>
          مراجعة تشغيل المحدد{selected.length ? ' (' + selected.length + ')' : ''}
        </button>
      </div>
      <p className="text-xs text-slate-600">تُعرض العناصر بالتتابع حسب ترتيب الجدول. راجع المعاينة قبل تأكيد البث.</p>
    </>}
    {run && <div className={cgRow}>
      {run.state !== 'stop_unconfirmed' && <>
        <button type="button" className={cgButton} disabled={!canAir || command.busy || !runStateKnown}
          onClick={() => void send('/urgent/playback', { action: run.state === 'paused' ? 'resume' : 'pause', runId: run.id })}>{run.state === 'paused' ? 'استئناف' : 'إيقاف مؤقت'}</button>
        <button type="button" className={cgButton} disabled={!canAir || command.busy || !runStateKnown || run.step + 1 >= run.stepCount}
          onClick={() => void send('/urgent/playback', { action: 'skip', runId: run.id, step: run.step })}>العاجل التالي</button>
      </>}
      <button type="button" className={cgAir} disabled={!canAir || command.busy || !runStateKnown} onClick={async () => {
        if (await confirmDialog('إيقاف دورة العواجل الجارية؟')) void send('/urgent/playback', { action: 'stop', runId: run.id });
      }}>{run.state === 'stop_unconfirmed' ? 'إعادة محاولة الإيقاف' : 'إيقاف الدورة'}</button>
    </div>}
    {live && <div className={cgRow}>
      <button type="button" className={cgAir} disabled={!canAir || command.busy || !statusKnown} onClick={async () => {
        if (await confirmDialog({ title: 'إخفاء العاجل المعروض؟', message: 'سيُزال العاجل من الطبقة ' + live.layer + '.', confirmLabel: 'تأكيد الإخفاء', danger: true })) void send('/urgent/manual', { action: 'hide', review: live.review });
      }}>إخفاء العاجل</button>
      {canEdit && statusKnown && <button type="button" className={cgButton} onClick={() => setTimerOpen(true)}>مؤقت خروج العاجل</button>}
    </div>}
    {timerOpen && live && statusKnown && <CgUrgentExitTimer key={live.itemId} stationId={station.id} layer={live.layer} canAir={canAir} onClose={() => setTimerOpen(false)} refresh={manual.refresh} />}
    <CgReview title={review?.ids.length ? 'مراجعة تشغيل المحدد' : 'مراجعة تشغيل الكل'} open={Boolean(review)}
      onClose={() => setReview(null)} busy={command.busy} disabled={!canAir || !statusKnown || Boolean(run)}
      confirm="تشغيل على الهواء" error={command.error} onConfirm={() => {
        if (!review || !canAir || !statusKnown || run) return;
        void send('/urgent/playback', {
          action: review.ids.length ? 'start-selected' : 'start', selectedIds: review.ids, mode: review.mode || null, review: review.plan.review,
        }, review.ids);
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
