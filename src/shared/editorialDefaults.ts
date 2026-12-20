import type { StationEditorialDefaults, SystemSettings } from '../types';
import { readinessKeys, readinessProfiles } from './editorialReadiness';
import { DEFAULT_BREAKING_HOURS } from './newsWorkflow';
import { stationsOf } from './stations';

export function editorialDefaults(settings: Partial<SystemSettings> = {}, stationId?: string): Required<StationEditorialDefaults> {
  const local = stationId && settings.editorialByStation && Object.hasOwn(settings.editorialByStation, stationId)
    ? settings.editorialByStation[stationId] : undefined;
  return {
    newsReadiness: local?.newsReadiness ?? settings.newsReadiness ?? 'balanced',
    urgentReadiness: local?.urgentReadiness ?? settings.urgentReadiness ?? 'sources',
    reportReadiness: local?.reportReadiness ?? settings.reportReadiness ?? 'production',
    studioReadiness: local?.studioReadiness ?? settings.studioReadiness ?? 'balanced',
    editorialLockMode: settings.editorialLockMode ?? 'strict',
    newsApprovalPolicy: local?.newsApprovalPolicy ?? settings.newsApprovalPolicy ?? 'direct',
    urgentApprovalException: local?.urgentApprovalException ?? settings.urgentApprovalException ?? false,
    defaultSegmentDurationSeconds: local?.defaultSegmentDurationSeconds ?? settings.defaultSegmentDurationSeconds ?? 180,
    defaultNewsPriority: local?.defaultNewsPriority ?? settings.defaultNewsPriority ?? 'NORMAL',
    breakingDurationHours: local?.breakingDurationHours ?? settings.breakingDurationHours ?? DEFAULT_BREAKING_HOURS,
    fieldBreakingLineLimit: local?.fieldBreakingLineLimit ?? settings.fieldBreakingLineLimit ?? 0,
    wireSourceMinimum: local?.wireSourceMinimum ?? settings.wireSourceMinimum ?? 3,
    wireWindowMinutes: local?.wireWindowMinutes ?? settings.wireWindowMinutes ?? 10,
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
  if (settings.wireSourceMinimum !== undefined && (!Number.isInteger(settings.wireSourceMinimum) ||
      (settings.wireSourceMinimum !== 0 && (settings.wireSourceMinimum < 2 || settings.wireSourceMinimum > 10)))) {
    return 'اختر من مصدرين إلى ١٠ مصادر للقصة المتصاعدة، أو صفرًا لإيقاف التنبيه.';
  }
  if (settings.wireWindowMinutes !== undefined && (!Number.isInteger(settings.wireWindowMinutes) ||
      settings.wireWindowMinutes < 1 || settings.wireWindowMinutes > 60)) return 'مدة رصد القصة المتصاعدة من دقيقة إلى ٦٠ دقيقة.';
  const lead = settings.bulletinReminderMinutes;
  if (lead !== undefined && (!Number.isSafeInteger(lead) || lead < 0 || lead > 120)) return 'اختر مهلة تذكير النشرة بين صفر و١٢٠ دقيقة.';
  if (settings.deskDutyPolicy !== undefined && !['all', 'auto', 'required'].includes(settings.deskDutyPolicy)) return 'اختر سياسة صالحة لتنبيهات الديسك.';
  for (const id of [settings.deskBackupId, settings.deskChiefId]) {
    if (id !== undefined && (typeof id !== 'string' || id.length > 200 || id !== id.trim())) return 'اختر حسابًا صالحًا للتصعيد.';
  }
  for (const minutes of [settings.deskBackupMinutes, settings.deskChiefMinutes]) {
    if (minutes !== undefined && (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 120)) return 'مهلة تصعيد العاجل من دقيقة إلى ١٢٠ دقيقة.';
  }
  for (const key of readinessKeys) {
    const profile = settings[key];
    if (profile !== undefined && (typeof profile !== 'string' || !Object.hasOwn(readinessProfiles, profile))) return 'اختر أوزان جاهزية معروفة';
  }
  if (settings.editorialLockMode !== undefined && !['strict', 'warn'].includes(settings.editorialLockMode)) return 'وضع قفل التحرير غير معروف';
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
keys.delete('editorialLockMode'); // All editors of the same bulletin must follow the same lock policy.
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
