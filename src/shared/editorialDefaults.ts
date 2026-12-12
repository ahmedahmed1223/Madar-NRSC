import type { StationEditorialDefaults, SystemSettings } from '../types';
import { DEFAULT_BREAKING_HOURS } from './newsWorkflow';
import { stationsOf } from './stations';

export function editorialDefaults(settings: Partial<SystemSettings> = {}, stationId?: string): Required<StationEditorialDefaults> {
  const local = stationId && settings.editorialByStation && Object.hasOwn(settings.editorialByStation, stationId)
    ? settings.editorialByStation[stationId] : undefined;
  return {
    defaultSegmentDurationSeconds: local?.defaultSegmentDurationSeconds ?? settings.defaultSegmentDurationSeconds ?? 180,
    defaultNewsPriority: local?.defaultNewsPriority ?? settings.defaultNewsPriority ?? 'NORMAL',
    breakingDurationHours: local?.breakingDurationHours ?? settings.breakingDurationHours ?? DEFAULT_BREAKING_HOURS,
    editorAssistantEnabled: local?.editorAssistantEnabled ?? settings.editorAssistantEnabled ?? true,
  };
}

function invalidDefaults(settings: StationEditorialDefaults) {
  if (settings.defaultSegmentDurationSeconds !== undefined && (!Number.isInteger(settings.defaultSegmentDurationSeconds) || settings.defaultSegmentDurationSeconds < 10 || settings.defaultSegmentDurationSeconds > 3600)) return 'مدة الفقرة بين 10 و3600 ثانية';
  if (settings.breakingDurationHours !== undefined && (!Number.isFinite(settings.breakingDurationHours) || settings.breakingDurationHours < 0.25 || settings.breakingDurationHours > 24)) return 'مدة العاجل بين ربع ساعة و24 ساعة';
  if (settings.defaultNewsPriority !== undefined && !['LOW', 'NORMAL', 'MEDIUM', 'HIGH', 'URGENT', 'CRITICAL'].includes(settings.defaultNewsPriority)) return 'أولوية الخبر غير معروفة';
  if (settings.editorAssistantEnabled !== undefined && typeof settings.editorAssistantEnabled !== 'boolean') return 'خيار مساعد المحرر غير صالح';
  return null;
}

const keys = new Set(Object.keys(editorialDefaults()));
export function editorialDefaultsError(settings: Partial<SystemSettings>): string | null {
  const error = invalidDefaults(settings);
  const overrides = settings.editorialByStation;
  if (error || overrides === undefined) return error;
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return 'إعدادات التحرير للمحطات غير صالحة';
  const active = new Map(stationsOf(settings).map(station => [station.id, station.name]));
  for (const [id, values] of Object.entries(overrides)) {
    if (!active.has(id)) return 'اختر محطة موجودة لتخصيص إعدادات التحرير';
    if (!values || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).some(key => !keys.has(key))) {
      return 'تحتوي إعدادات المحطة على خيار غير معروف';
    }
    const invalid = invalidDefaults(values);
    if (invalid) return active.get(id) + ' · ' + invalid;
  }
  return null;
}
