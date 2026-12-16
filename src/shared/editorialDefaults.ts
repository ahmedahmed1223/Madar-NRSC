import type { StationEditorialDefaults, SystemSettings } from '../types';
import { DEFAULT_BREAKING_HOURS } from './newsWorkflow';
import { stationsOf } from './stations';

export function editorialDefaults(settings: Partial<SystemSettings> = {}, stationId?: string): Required<StationEditorialDefaults> {
  const local = stationId && settings.editorialByStation && Object.hasOwn(settings.editorialByStation, stationId)
    ? settings.editorialByStation[stationId] : undefined;
  return {
    newsApprovalPolicy: local?.newsApprovalPolicy ?? settings.newsApprovalPolicy ?? 'direct',
    urgentApprovalException: local?.urgentApprovalException ?? settings.urgentApprovalException ?? false,
    defaultSegmentDurationSeconds: local?.defaultSegmentDurationSeconds ?? settings.defaultSegmentDurationSeconds ?? 180,
    defaultNewsPriority: local?.defaultNewsPriority ?? settings.defaultNewsPriority ?? 'NORMAL',
    breakingDurationHours: local?.breakingDurationHours ?? settings.breakingDurationHours ?? DEFAULT_BREAKING_HOURS,
    fieldBreakingLineLimit: local?.fieldBreakingLineLimit ?? settings.fieldBreakingLineLimit ?? 0,
    deskDutyPolicy: local?.deskDutyPolicy ?? settings.deskDutyPolicy ?? 'auto',
    deskBackupId: local?.deskBackupId ?? settings.deskBackupId ?? '',
    deskChiefId: local?.deskChiefId ?? settings.deskChiefId ?? '',
    deskBackupMinutes: local?.deskBackupMinutes ?? settings.deskBackupMinutes ?? 2,
    deskChiefMinutes: local?.deskChiefMinutes ?? settings.deskChiefMinutes ?? 5,
    bulletinReminderMinutes: local?.bulletinReminderMinutes ?? settings.bulletinReminderMinutes ?? 0,
    editorAssistantEnabled: local?.editorAssistantEnabled ?? settings.editorAssistantEnabled ?? true,
  };
}

export function fieldBreakingLineError(line: unknown, limit: number): string | null {
  if (typeof line !== 'string' || !line.trim()) return 'أدخل سطرًا موجزًا عن الحدث.';
  if (limit > 0 && Array.from(line.trim()).length > limit) return `تجاوز النص الحد المسموح وهو ${limit} حرفًا. اختصره قبل الإرسال.`;
  return null;
}

function invalidDefaults(settings: StationEditorialDefaults) {
  const lead = settings.bulletinReminderMinutes;
  if (lead !== undefined && (!Number.isSafeInteger(lead) || lead < 0 || lead > 120)) return 'اختر مهلة تذكير النشرة بين صفر و١٢٠ دقيقة.';
  if (settings.deskDutyPolicy !== undefined && !['all', 'auto', 'required'].includes(settings.deskDutyPolicy)) return 'اختر سياسة صالحة لتنبيهات الديسك.';
  for (const id of [settings.deskBackupId, settings.deskChiefId]) {
    if (id !== undefined && (typeof id !== 'string' || id.length > 200 || id !== id.trim())) return 'اختر حسابًا صالحًا للتصعيد.';
  }
  for (const minutes of [settings.deskBackupMinutes, settings.deskChiefMinutes]) {
    if (minutes !== undefined && (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 120)) return 'مهلة تصعيد العاجل من دقيقة إلى ١٢٠ دقيقة.';
  }
  if (settings.newsApprovalPolicy !== undefined && !['direct', 'quality', 'independent'].includes(settings.newsApprovalPolicy)) return 'سياسة اعتماد الأخبار غير معروفة';
  if (settings.urgentApprovalException !== undefined && typeof settings.urgentApprovalException !== 'boolean') return 'خيار استثناء العاجل غير صالح';
  if (settings.fieldBreakingLineLimit !== undefined && (!Number.isSafeInteger(settings.fieldBreakingLineLimit) || settings.fieldBreakingLineLimit < 0)) return 'أدخل حدًا صحيحًا لسطر العاجل الميداني أو صفرًا لتركه بلا حد.';
  if (settings.defaultSegmentDurationSeconds !== undefined && (!Number.isInteger(settings.defaultSegmentDurationSeconds) || settings.defaultSegmentDurationSeconds < 10 || settings.defaultSegmentDurationSeconds > 3600)) return 'مدة الفقرة بين 10 و3600 ثانية';
  if (settings.breakingDurationHours !== undefined && (!Number.isFinite(settings.breakingDurationHours) || settings.breakingDurationHours < 0.25 || settings.breakingDurationHours > 24)) return 'مدة العاجل بين ربع ساعة و24 ساعة';
  if (settings.defaultNewsPriority !== undefined && !['LOW', 'NORMAL', 'MEDIUM', 'HIGH', 'URGENT', 'CRITICAL'].includes(settings.defaultNewsPriority)) return 'أولوية الخبر غير معروفة';
  if (settings.editorAssistantEnabled !== undefined && typeof settings.editorAssistantEnabled !== 'boolean') return 'خيار مساعد المحرر غير صالح';
  return null;
}

const keys = new Set(Object.keys(editorialDefaults()));
function deskSettingsError(settings: Required<StationEditorialDefaults>) {
  if (settings.deskBackupId && settings.deskChiefId) {
    if (settings.deskBackupId === settings.deskChiefId) return 'اختر حسابين مختلفين للبديل ورئيس التحرير.';
    if (settings.deskBackupMinutes >= settings.deskChiefMinutes) return 'يجب أن تكون مهلة رئيس التحرير أطول من مهلة البديل.';
  }
  return null;
}
export function editorialDefaultsError(settings: Partial<SystemSettings>): string | null {
  const error = invalidDefaults(settings) || deskSettingsError(editorialDefaults(settings));
  const overrides = settings.editorialByStation;
  if (error || overrides === undefined) return error;
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return 'إعدادات التحرير للمحطات غير صالحة';
  const active = new Map(stationsOf(settings).map(station => [station.id, station.name]));
  for (const [id, values] of Object.entries(overrides)) {
    if (!active.has(id)) return 'اختر محطة موجودة لتخصيص إعدادات التحرير';
    if (!values || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).some(key => !keys.has(key))) {
      return 'تحتوي إعدادات المحطة على خيار غير معروف';
    }
    const invalid = invalidDefaults(values) || deskSettingsError(editorialDefaults(settings, id));
    if (invalid) return active.get(id) + ' · ' + invalid;
  }
  return null;
}
