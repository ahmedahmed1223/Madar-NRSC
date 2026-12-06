import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { ApiError, apiFetch } from '../../services/http';
import { bridgePath } from './cgApi';

export type CgUrgentLive = { itemId: string; layer: number; review: string };
export type UrgentTimerPlan = {
  layer: number;
  templateKey: string;
  choices: number[];
  currentHideAt?: number | null;
  maximumHideAt?: number | null;
  proposedHideAt?: number | null;
  review?: string | null;
};
export type UrgentTimerResult = { plan?: UrgentTimerPlan | null; hideAt?: number | null };

const messages: Record<string, string> = {
  cg_exit_timer_unavailable: 'هذا الجسر لا يوفّر مسار مؤقّت الخروج. اطلب من مسؤول المحطة مراجعة إصدار الجسر ومسار التكامل.',
  live_timer_save_failed: 'لم يؤكد الجسر حفظ مؤقّت الخروج. أعد التحقق من الموعد الحالي قبل المحاولة.',
  bridge_busy: 'الجسر مشغول. حدّث الحالة قبل إعادة مراجعة المؤقّت.',
  content_disabled: 'وحدة العواجل معطّلة في الجسر. راجع إعدادات المحطة.',
  integration_action_invalid: 'الجسر لا يدعم إجراء المؤقّت المرسل. راجع إصدار الجسر.',
  integration_key_scope: 'مفتاح الجسر لا يملك صلاحية إعداد مؤقّت العواجل أو تفعيله.',
  integration_air_disabled: 'أوامر البث معطّلة في الجسر.',
  cg_air_disabled: 'تفعيل مؤقّت الخروج يتطلب صلاحية البث لهذه المحطة.',
  integration_expiry_invalid: 'مهلة الطلب غير صالحة. تحقق من تزامن ساعة مدار مع ساعة الجسر.',
  integration_expired: 'انتهت مهلة طلب البث. حدّث حالة العرض وأعد المعاينة.',
  live_timer_unverified: 'لم يتمكن الجسر من التحقق من هوية مشهد العاجل على الطبقة الحالية.',
  live_timer_stale: 'تغيّر المشهد أو المؤقّت منذ آخر مراجعة. حدّث الحالة وأعد المعاينة.',
  live_timer_exit_capped: 'المدة المختارة تتجاوز الموعد الأقصى الذي يسمح به الجسر. اختر مدة أقصر.',
  live_timer_managed: 'يتحكم الجسر في هذه الطبقة ضمن تشغيل آخر. مؤقّت الخروج الفردي غير متاح الآن.',
  live_timer_invalid: 'طلب المؤقّت غير صالح. اختر عددًا صحيحًا من الثواني وأعد المعاينة.',
  cg_uncertain: 'نتيجة ضبط المؤقّت قيد التحقق. تحقّق من الحالة الحالية قبل المحاولة مجددًا.',
  cg_verify_first: 'تحقّق من الحالة الحالية قبل إصدار معاينة جديدة.',
};

export function timerError(error: unknown): string {
  if (error instanceof ApiError && error.code && Object.hasOwn(messages, error.code)) return messages[error.code];
  if (error instanceof ApiError && error.status === 403) return 'لا يسمح الجسر للمشغّل الحالي بضبط مؤقّت هذه الطبقة. راجع تفعيل العرض المؤقّت وصلاحيات حساب الجسر.';
  return error instanceof Error ? error.message : 'تعذّر التحقق من مؤقّت العاجل.';
}

export function requireTimerPlan(result: UrgentTimerResult, layer: number, templateKey?: string): UrgentTimerPlan {
  const plan = result?.plan;
  if (!plan || plan.layer !== layer || !plan.templateKey || (templateKey && plan.templateKey.toLowerCase() !== templateKey.toLowerCase())) throw staleScene();
  return plan;
}

export function staleScene() {
  return new ApiError(409, messages.live_timer_stale, 'live_timer_stale');
}

/** The manual review is stable for one playout and changes when that item is shown again. */
export async function verifyManualUrgent(stationId: string, target: CgUrgentLive, signal?: AbortSignal) {
  const { live } = await apiFetch<{ live?: CgUrgentLive }>(bridgePath(stationId, '/urgent/manual'), { cache: 'no-store', signal });
  if (!live || live.itemId !== target.itemId || live.layer !== target.layer || live.review !== target.review) throw staleScene();
}

export function timerTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime()) ? value : undefined;
}

export function timerClock(value: number) {
  return new Intl.DateTimeFormat(appLocale(), { ...zoneOptions(), hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(value);
}
