import type { SystemSettings } from '../../types';
import { editorialDefaults } from '../../shared/editorialDefaults';
import { resolveColorPalette } from '../../shared/appearancePalette';
import { organizationUiStylePatch, resolveOrganizationUiStyle } from '../../shared/uiStyle';
import { sanitizeDateSettings } from '../../shared/dateFormat';
import { stationsOf, type Station } from '../../shared/stations';
import { canonicalOverrides, mergeStationChanges, stationChanges, updateOverride } from './editorialScope';

// Whitelist what may appear in the local recovery copy and in the pre-save review.
export function generalSettingsValues(settings: Partial<SystemSettings>) {
  return {
    organizationName: settings.organizationName || '',
    organizationNameEn: settings.organizationNameEn || '',
    primaryChannelName: settings.primaryChannelName || '',
    colorPalette: resolveColorPalette(settings.colorPalette),
    uiStyle: resolveOrganizationUiStyle(settings),
    defaultTimezone: settings.defaultTimezone || 'Asia/Riyadh',
    ...editorialDefaults(settings),
    editorialByStation: canonicalOverrides(settings.editorialByStation ?? {}, stationsOf(settings)),
    timeBasis: sanitizeDateSettings(settings.dateTime).timeBasis === 'station',
  };
}

export type GeneralValues = ReturnType<typeof generalSettingsValues>;

export function generalSettingsPatch(
  baseline: GeneralValues, input: GeneralValues, current: Partial<SystemSettings>, stations: Station[],
): Partial<SystemSettings> {
  const latest = generalSettingsValues(current);
  const desired = {
    ...input, organizationName: input.organizationName.trim(), organizationNameEn: input.organizationNameEn.trim(),
    primaryChannelName: input.primaryChannelName.trim(), defaultTimezone: input.defaultTimezone.trim() || 'Asia/Riyadh',
  };
  const patch: Partial<SystemSettings> = {};
  for (const key of Object.keys(latest) as (keyof GeneralValues)[]) {
    if (key === 'editorialByStation' || baseline[key] === desired[key]) continue;
    if (latest[key] !== baseline[key] && latest[key] !== desired[key]) {
      throw new Error('عدّل زميل الإعداد نفسه. راجع القيمة الحالية قبل حفظ التغييرات.');
    }
    if (key === 'timeBasis') {
      patch.dateTime = { ...sanitizeDateSettings(current.dateTime), timeBasis: input.timeBasis ? 'station' : 'device' };
    } else if (key === 'uiStyle') {
      Object.assign(patch, organizationUiStylePatch(desired.uiStyle));
    } else {
      Object.assign(patch, { [key]: desired[key] });
    }
  }
  const changes = stationChanges(baseline.editorialByStation, desired.editorialByStation, stations);
  if (changes.length) patch.editorialByStation = mergeStationChanges(changes, latest.editorialByStation, stationsOf(current));
  return patch;
}

// A recovered edit starts from today's settings. Reapply only values the administrator
// actually changed. Older copies predate the baseline and require explicit review too.
export function recoveredGeneralSettings(
  saved: GeneralValues & { origin?: GeneralValues }, latest: GeneralValues, stations: Station[],
) {
  const restored = { ...latest };
  const origin = saved.origin ?? latest;
  for (const key of Object.keys(latest) as (keyof GeneralValues)[]) {
    if (key === 'editorialByStation' || !Object.hasOwn(saved, key) || saved[key] === origin[key]) continue;
    Object.assign(restored, { [key]: saved[key] });
  }
  if (saved.editorialByStation && typeof saved.editorialByStation === 'object') {
    const changes = stationChanges(canonicalOverrides(origin.editorialByStation ?? {}, stations),
      canonicalOverrides(saved.editorialByStation, stations), stations);
    for (const { id, key, after } of changes) {
      restored.editorialByStation = updateOverride(restored.editorialByStation, stations, id, key, after);
    }
  }
  return restored;
}
