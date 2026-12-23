import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal } from '../common/Modal';
import { cgCommand, useCgCommand } from './cgApi';
import { CgError, cgAir, cgButton, cgInput, cgPrimary, cgRow } from './CgControls';

export type UrgentManualMode = 'direct' | 'timed' | 'replace';
type ManualPreview = {
  review: string; values: Record<string, string>; layer: number; autoHideSeconds: number; replacesGraphic: boolean;
  stopsRun: boolean; stopsBulletin: boolean; graphicName?: string;
};
type ManualOptions = { durations?: number[]; canRehearse?: boolean };
type ManualResult = { live?: { itemId: string; layer: number; review: string }; sceneConfirmed?: boolean; autoHideFailed?: boolean; rehearsalStarted?: boolean };
type Review = { requestedSeconds: number; rehearsal: boolean; plan: ManualPreview };

export function CgUrgentManual({ stationId, stationName, itemId, title, mode, replacementAvailable, canAir, onClose, refresh, onConfirmed }: {
  stationId: string; stationName: string; itemId: string; title?: string; mode: UrgentManualMode; replacementAvailable: boolean; canAir: boolean;
  onConfirmed: (review: string, headline: string) => void;
  onClose: () => void; refresh: () => Promise<void>;
}) {
  const direct = mode === 'direct';
  const replace = mode === 'replace';
  const [duration, setDuration] = useState(0);
  const [options, setOptions] = useState<ManualOptions>();
  const [review, setReview] = useState<Review>();
  const [notice, setNotice] = useState('');
  const { busy, error, run } = useCgCommand();
  const initialized = useRef(false);

  const openReview = useCallback((requestedSeconds: number, rehearsal = false) => run(async () => {
    setNotice('');
    setReview(undefined);
    const data = await cgCommand<{ preview?: ManualPreview }>(stationId, '/urgent/manual', {
      action: rehearsal ? 'rehearse-preview' : 'preview', itemId, autoHideSeconds: rehearsal ? null : requestedSeconds,
    });
    if (!data.preview?.review) throw new Error('الجسر لم يعد معاينة صالحة للعرض.');
    const effectiveSeconds = data.preview.autoHideSeconds;
    if (!Number.isSafeInteger(effectiveSeconds) || effectiveSeconds < 0) {
      throw new Error('لم يرجع الجسر مدة عرض صالحة. أعد المعاينة.');
    }
    if (!rehearsal && requestedSeconds > 0 && effectiveSeconds === 0) {
      throw new Error('لا يسمح إعداد القالب بالإخفاء التلقائي لهذا العاجل. يمكنك مراجعته عبر «عرض الآن».');
    }
    setReview({ requestedSeconds, rehearsal, plan: data.preview });
  }), [stationId, itemId, run]);

  const loadOptions = useCallback(() => run(async () => {
    const data = await cgCommand<ManualOptions>(stationId, '/urgent/manual', { action: 'options', itemId });
    const durations = [...new Set(data.durations?.filter(seconds => Number.isInteger(seconds) && seconds > 0))];
    setOptions({ ...data, durations });
    setDuration(durations[0] ?? 0);
  }), [stationId, itemId, run]);

  useEffect(() => {
    if (initialized.current || !replacementAvailable) return;
    initialized.current = true;
    if (direct) void openReview(0);
    else void loadOptions();
  }, [direct, loadOptions, openReview, replacementAvailable]);

  const confirm = (confirmed: Review) => run(async () => {
    if (!canAir || !replacementAvailable || review !== confirmed) return;
    setReview(undefined);
    try {
      // The review binds both the requested duration and the duration enforced by the bridge.
      const result = await cgCommand<ManualResult>(stationId, '/urgent/manual', {
        action: confirmed.rehearsal ? 'rehearse' : 'show', itemId,
        autoHideSeconds: confirmed.rehearsal ? null : confirmed.requestedSeconds, review: confirmed.plan.review,
      });
      if (!confirmed.rehearsal && result.sceneConfirmed && result.live?.itemId === itemId && result.live.layer === confirmed.plan.layer && result.live.review) {
        const headline = Object.values(confirmed.plan.values).find(value => value.trim());
        if (headline) onConfirmed(result.live.review, headline);
      }
      if (result.rehearsalStarted && confirmed.rehearsal) setNotice('بدأت البروفة.');
      else if (result.sceneConfirmed === true) setNotice(result.autoHideFailed
        ? 'تم العرض. تعذّر ضبط الإخفاء.' : 'تم العرض.');
      else if (result.autoHideFailed) setNotice('لم يتأكد العرض أو الإخفاء.');
      else setNotice('لم يتأكد العرض.');
    } finally {
      await refresh();
    }
  });

  return <Modal isOpen title={replace ? 'مراجعة استبدال الرسم المعروض' : direct ? 'تأكيد عرض العاجل الآن' : 'عرض العاجل بمؤقّت'}
    subtitle={title} onClose={() => { if (!busy) onClose(); }}>
    <div className="space-y-3 text-sm">
      <p className="font-bold">المحطة المستهدفة · <bdi>{stationName}</bdi></p>
      {notice && <p role="status">{notice}</p>}
      {replace && !notice && <p>حُفظ النص في الجدول. أكّد العرض عندما تكون جاهزًا لاستبدال الرسم.</p>}
      {!replacementAvailable && !notice && <p role="status">تغيّر العرض اليدوي أو تعذّر التحقق منه. أغلق النافذة وأعد قراءة حالة العرض.</p>}
      {busy && !review && <p role="status">جارٍ التحقق من العرض لدى الجسر…</p>}
      {!notice && direct && error && <button type="button" className={cgButton} disabled={busy} onClick={() => void openReview(0)}>إعادة المعاينة</button>}
      {!direct && !options && error && <button type="button" className={cgButton} disabled={busy} onClick={() => void loadOptions()}>إعادة تحميل المدد</button>}
      {!direct && options && !notice && <>
        {mode === 'timed' && !options.durations?.length && <p>الجسر لم يرجع مددًا للعرض بمؤقّت.</p>}
        {(replace || !!options.durations?.length) && <label className="grid gap-1 font-semibold">مدة العرض
          <select className={cgInput} value={duration} disabled={busy} onChange={event => { setDuration(Number(event.target.value)); setReview(undefined); }}>
            {replace && <option value={0}>إخفاء يدوي</option>}
            {options.durations?.map(seconds => <option key={seconds} value={seconds}>{seconds} ثانية</option>)}
          </select>
        </label>}
        <div className={cgRow}>
          <button type="button" className={cgPrimary} disabled={busy || !replacementAvailable || (mode === 'timed' && duration <= 0)}
            onClick={() => void openReview(duration)}>مراجعة العرض</button>
          {!replace && options.canRehearse && <button type="button" className={cgButton} disabled={busy} onClick={() => void openReview(0, true)}>مراجعة البروفة</button>}
        </div>
      </>}
      {review && <div className="space-y-2 border-t border-slate-200 pt-3">
        <p>الطبقة {review.plan.layer} · {review.plan.autoHideSeconds ? review.plan.autoHideSeconds + ' ثانية' : 'إخفاء يدوي'}</p>
        {!review.rehearsal && review.plan.autoHideSeconds !== review.requestedSeconds &&
          <p className="text-amber-800">يحدّد الجسر مدة الإخفاء التلقائي حسب سياسة القالب. ستُطبّق المدة المعروضة عند التأكيد.</p>}
        {Object.values(review.plan.values).map((value, index) => <p key={index} dir="auto">{value}</p>)}
        {review.plan.replacesGraphic && <p className="text-amber-800">سيستبدل المشهد {review.plan.graphicName || 'القائم'}.</p>}
        {review.plan.stopsRun && <p className="text-amber-800">سيوقف دورة العواجل الجارية.</p>}
        {review.plan.stopsBulletin && <p className="text-amber-800">سيوقف الموجز الجاري.</p>}
        {!canAir && <p className="text-slate-600">يتطلب العرض على الهواء صلاحية البث وتحديث حالة الجسر.</p>}
        <button type="button" className={cgAir} disabled={!canAir || busy || !replacementAvailable}
          onClick={() => void confirm(review)}>{review.rehearsal ? 'تنفيذ البروفة' : replace ? 'تأكيد استبدال الرسم على الهواء' : 'تأكيد العرض على الهواء'}</button>
      </div>}
      <CgError error={error} />
    </div>
  </Modal>;
}
