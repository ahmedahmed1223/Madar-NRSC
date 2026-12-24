import { generalSettingsPatch, generalSettingsValues, recoveredGeneralSettings } from '../../src/components/settings/generalSettingsDraft';
import { expect, it } from 'vitest';
import { canonicalOverrides, mergeStationChanges, scopeReview, stationChanges, updateOverride } from '../../src/components/settings/editorialScope';
import { editorialDefaults } from '../../src/shared/editorialDefaults';

const stations = [{ id: 'one', name: 'غزة' }, { id: 'two', name: 'بيروت' }];

it('resets the final station override without changing its neighbour', () => {
  const previous = { two: { editorAssistantEnabled: false } };
  const edited = updateOverride(previous, stations, 'one', 'defaultNewsPriority', 'URGENT');
  const reverted = updateOverride(edited, stations, 'one', 'defaultNewsPriority', undefined);
  expect(reverted).toEqual(previous);
  expect(previous).toEqual({ two: { editorAssistantEnabled: false } });
  expect(stationChanges(previous, reverted, stations)).toEqual([]);
  expect(canonicalOverrides({ ...edited, removed: { editorAssistantEnabled: true } }, stations)).toEqual(edited);
});

it('preserves simultaneous edits to independent options, rejects the same option and removed stations', () => {
  const edits = stationChanges({}, { one: { defaultNewsPriority: 'HIGH' } }, stations);
  expect(mergeStationChanges(edits, { one: { editorAssistantEnabled: false } }, stations))
    .toEqual({ one: { editorAssistantEnabled: false, defaultNewsPriority: 'HIGH' } });
  expect(() => mergeStationChanges(edits, { one: { defaultNewsPriority: 'URGENT' } }, stations)).toThrow(/زميل/);
  expect(() => mergeStationChanges(edits, {}, stations.slice(1))).toThrow(/أزيلت/);
});

it('reviews inherited values with explicit station names and a targeted undo', () => {
  const defaults = editorialDefaults();
  const edits = stationChanges({}, { one: { editorAssistantEnabled: false } }, stations);
  let reverted = '';
  const [item] = scopeReview(defaults, defaults, edits, (id, key) => { reverted = id + ':' + key; });
  expect(item.label).toContain('محطة غزة');
  expect(item.before).toContain('موروث');
  expect(item.after).toBe('معطّل');
  item.revert();
  expect(reverted).toBe('one:editorAssistantEnabled');
});

it('only submits edited keys and preserves independent date and station changes', () => {
  const before = generalSettingsValues({ organizationName: 'مدار', stations });
  const current = { organizationName: 'اسم آخر', stations, defaultSegmentDurationSeconds: 90,
    editorialByStation: { two: { editorAssistantEnabled: false } } };
  const result = generalSettingsPatch(before, { ...before, primaryChannelName: '  قناة  ', defaultNewsPriority: 'HIGH',
    editorialByStation: { one: { defaultSegmentDurationSeconds: 60 } } }, current, stations);
  expect(result).toEqual({ primaryChannelName: 'قناة', defaultNewsPriority: 'HIGH',
    editorialByStation: { one: { defaultSegmentDurationSeconds: 60 }, two: { editorAssistantEnabled: false } } });
});

it('rejects conflicting edits to organization identity and newsroom defaults', () => {
  const before = generalSettingsValues({ organizationName: 'مدار', stations });
  expect(() => generalSettingsPatch(before, { ...before, organizationName: 'أ' }, { organizationName: 'ب' }, stations))
    .toThrow(/زميل/);
  expect(() => generalSettingsPatch(before, { ...before, defaultNewsPriority: 'HIGH' }, { defaultNewsPriority: 'URGENT' }, stations))
    .toThrow(/زميل/);
});

it('reapplies only changed fields from a recovered draft on top of newer settings', () => {
  const origin = generalSettingsValues({ organizationName: 'مدار', stations });
  const current = generalSettingsValues({ organizationName: 'مدار الجديد', stations, defaultNewsPriority: 'HIGH',
    editorialByStation: { one: { defaultSegmentDurationSeconds: 120 } } });
  const recovered = recoveredGeneralSettings({ ...origin, origin, primaryChannelName: 'قناة',
    editorialByStation: { one: { editorAssistantEnabled: false } } }, current, stations);
  expect(recovered).toMatchObject({ organizationName: 'مدار الجديد', primaryChannelName: 'قناة', defaultNewsPriority: 'HIGH',
    editorialByStation: { one: { defaultSegmentDurationSeconds: 120, editorAssistantEnabled: false } } });
});

// The persisted legacy field must still be understood by a pinned 9.4 service.
it('stores Midone separately, preserves unrelated edits and explicitly clears it for legacy styles', () => {
  const current = { organizationName: 'مدار', uiStyle: 'classic' as const, stations };
  const before = generalSettingsValues(current);
  const patch = generalSettingsPatch(before, { ...before, uiStyle: 'midone' }, current, stations);
  expect(patch).toEqual({ uiStyle: 'modern', uiStyleExtension: 'midone' });
  const selected = { ...current, ...patch };
  const active = generalSettingsValues(selected);
  expect(active.uiStyle).toBe('midone');
  expect(generalSettingsPatch(active, { ...active, primaryChannelName: 'قناة' }, selected, stations)).toEqual({ primaryChannelName: 'قناة' });
  expect(generalSettingsPatch(active, { ...active, uiStyle: 'modern' }, selected, stations)).toEqual({ uiStyle: 'modern', uiStyleExtension: null });
  expect(generalSettingsPatch(active, { ...active, uiStyle: 'classic' }, selected, stations)).toEqual({ uiStyle: 'classic', uiStyleExtension: null });
  expect(generalSettingsValues({ ...selected, uiStyle: 'classic' }).uiStyle).toBe('classic');
});
