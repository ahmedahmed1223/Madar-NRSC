import type { NewsPriority, StationEditorialDefaults } from '../../types';
import { stationPlacementLabel, type Station } from '../../shared/stations';

export type Overrides = Record<string, StationEditorialDefaults>;
export type EditorialKey = keyof StationEditorialDefaults;
export const editorialLabels: Record<EditorialKey, string> = {
  defaultSegmentDurationSeconds: 'الزمن الافتراضي للفقرة (ثانية)',
  defaultNewsPriority: 'أولوية الخبر الافتراضية',
  breakingDurationHours: 'مدة العاجل الافتراضية (ساعة)',
  fieldBreakingLineLimit: 'حد أحرف سطر العاجل الميداني',
  editorAssistantEnabled: 'إظهار المساعد في محرري الأخبار والنشرات',
};
export const editorialKeys = Object.keys(editorialLabels) as EditorialKey[];
export const priorityLabels: Record<NewsPriority, string> = {
  LOW: 'منخفضة', NORMAL: 'عادية', MEDIUM: 'متوسطة', HIGH: 'عالية', URGENT: 'عاجلة', CRITICAL: 'حرجة',
};

export function displayEditorialValue(key: EditorialKey, value: unknown) {
  if (key === 'fieldBreakingLineLimit' && value === 0) return 'بلا حد';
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
) {
  return changes.map(({ id, key, name, before, after }) => ({
    key: id + '.' + key, label: name + ' · ' + editorialLabels[key],
    before: before === undefined ? 'موروث · ' + displayEditorialValue(key, baseline[key]) : displayEditorialValue(key, before),
    after: after === undefined ? 'موروث · ' + displayEditorialValue(key, values[key]) : displayEditorialValue(key, after),
    revert: () => undo(id, key),
  }));
}
