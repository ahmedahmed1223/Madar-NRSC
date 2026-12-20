import type { NewsPriority, StationEditorialDefaults } from '../../types';
import { readinessProfiles } from '../../shared/editorialReadiness';
import { newsApprovalLabels } from '../../shared/newsApproval';
import { stationPlacementLabel, type Station } from '../../shared/stations';

export type Overrides = Record<string, StationEditorialDefaults>;
export type EditorialKey = keyof StationEditorialDefaults;
export const editorialLabels: Record<EditorialKey, string> = {
  newsReadiness: 'وزن الجاهزية · خبر',
  urgentReadiness: 'وزن الجاهزية · خبر عاجل',
  reportReadiness: 'وزن الجاهزية · تقرير مصوّر',
  studioReadiness: 'وزن الجاهزية · قراءة الاستوديو',
  editorialLockMode: 'قفل تحرير الأخبار وقصص النشرات',
  newsApprovalPolicy: 'مسار اعتماد الأخبار',
  urgentApprovalException: 'السماح باستثناء العاجل من التدقيق',
  defaultSegmentDurationSeconds: 'الزمن الافتراضي للفقرة (ثانية)',
  defaultNewsPriority: 'أولوية الخبر الافتراضية',
  breakingDurationHours: 'مدة العاجل الافتراضية (ساعة)',
  fieldBreakingLineLimit: 'حد أحرف سطر العاجل الميداني',
  wireSourceMinimum: 'الحد الأدنى لمصادر القصة المتصاعدة',
  wireWindowMinutes: 'فترة رصد القصة المتصاعدة (دقيقة)',
  deskDutyPolicy: 'تنبيه الديسك عند وصول عاجل ميداني',
  deskBackupId: 'المحرر البديل',
  deskBackupMinutes: 'مهلة تنبيه البديل (دقيقة)',
  deskChiefId: 'رئيس التحرير',
  deskChiefMinutes: 'مهلة التصعيد لرئيس التحرير (دقيقة)',
  bulletinReminderMinutes: 'تذكير محرر النشرة قبل البث (دقيقة)',
  editorAssistantEnabled: 'إظهار المساعد في محرري الأخبار والنشرات',
};
export const editorialKeys = Object.keys(editorialLabels) as EditorialKey[];
export const priorityLabels: Record<NewsPriority, string> = {
  LOW: 'منخفضة', NORMAL: 'عادية', MEDIUM: 'متوسطة', HIGH: 'عالية', URGENT: 'عاجلة', CRITICAL: 'حرجة',
};

export const deskDutyLabels = { auto: 'المناوبون عند وجود جدول', all: 'جميع المخوّلين', required: 'المناوبون فقط' };
export function displayEditorialValue(key: EditorialKey, value: unknown, accountName?: (id: string) => string | undefined) {
  if (key.endsWith('Readiness')) return readinessProfiles[value as keyof typeof readinessProfiles];
  if (key === 'editorialLockMode') return value === 'warn' ? 'التنبيه فقط' : 'القفل الصارم';
  if (key === 'newsApprovalPolicy') return newsApprovalLabels[value as keyof typeof newsApprovalLabels];
  if (key === 'urgentApprovalException') return value ? 'مسموح بسبب موثّق' : 'غير مسموح';
  if (key === 'deskDutyPolicy') return deskDutyLabels[value as keyof typeof deskDutyLabels];
  if (key === 'deskBackupId' || key === 'deskChiefId') return value ? accountName?.(String(value)) ?? 'حساب غير متاح' : 'بلا تصعيد';
  if (key === 'fieldBreakingLineLimit' && value === 0) return 'بلا حد';
  if (key === 'wireSourceMinimum' && value === 0) return 'معطّل';
  if (key === 'bulletinReminderMinutes') return value ? String(value) + ' د' : 'معطّل';
  if (key === 'editorAssistantEnabled') return value ? 'مفعّل' : 'معطّل';
  if (key === 'defaultNewsPriority') return priorityLabels[value as NewsPriority];
  return String(value);
}

// Keep the representation stable after a sequence of set, undo and reset-to-inherit actions.
export function canonicalOverrides(input: Overrides, stations: readonly Station[]): Overrides {
  const pairsByStation: [string, StationEditorialDefaults][] = [];
  for (const { id } of stations) {
    if (!input || !Object.hasOwn(input, id)) continue;
    const values = input[id];
    if (!values || typeof values !== 'object') continue;
    const pairs = editorialKeys.filter(key => Object.hasOwn(values, key) && values[key] !== undefined)
      .map(key => [key, values[key]]);
    if (pairs.length) pairsByStation.push([id, Object.fromEntries(pairs)]);
  }
  return Object.fromEntries(pairsByStation);
}

export function updateOverride<K extends EditorialKey>(
  input: Overrides, stations: readonly Station[], id: string, key: K, value: StationEditorialDefaults[K],
) {
  return canonicalOverrides({ ...input, [id]: { ...input[id], [key]: value } }, stations);
}

export function stationChanges(
  original: Overrides, edited: Overrides, stations: readonly Station[],
) {
  return stations.flatMap(({ id }) => editorialKeys.flatMap(key => {
    const before = original[id]?.[key];
    const after = edited[id]?.[key];
    return before === after ? [] : [{ id, key, before, after, name: stationPlacementLabel(id, stations) }];
  }));
}

// Only overwrite the specific fields the administrator has edited. The server also checks revision.
export function mergeStationChanges(
  changes: ReturnType<typeof stationChanges>, current: Overrides, stations: readonly Station[],
) {
  let next = current;
  for (const { id, key, before, after } of changes) {
    if (!stations.some(station => station.id === id)) throw new Error('أزيلت المحطة. أعد فتح الإعدادات قبل الحفظ.');
    if (current[id]?.[key] !== before && current[id]?.[key] !== after) {
      throw new Error('عدّل زميل إعداد المحطة نفسه. أعد فتح الإعدادات لمراجعة القيمة الحالية.');
    }
    next = updateOverride(next, stations, id, key, after);
  }
  return next;
}

export function scopeReview(
  baseline: Required<StationEditorialDefaults>, values: Required<StationEditorialDefaults>,
  changes: ReturnType<typeof stationChanges>, undo: (id: string, key: EditorialKey) => void,
  accountName?: (id: string) => string | undefined,
) {
  return changes.map(({ id, key, name, before, after }) => ({
    key: id + '.' + key, label: name + ' · ' + editorialLabels[key],
    before: before === undefined ? 'موروث · ' + displayEditorialValue(key, baseline[key], accountName) : displayEditorialValue(key, before, accountName),
    after: after === undefined ? 'موروث · ' + displayEditorialValue(key, values[key], accountName) : displayEditorialValue(key, after, accountName),
    revert: () => undo(id, key),
  }));
}
