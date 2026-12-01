import { describe, expect, it } from 'vitest';
import { stationScope, stationsError } from '../../src/shared/stations';

const stations = [
  { id: 'hq', name: 'المحطة الرئيسية', isMain: true },
  { id: 'north', name: 'الشمال', linkedIds: [] },
  { id: 'south', name: 'الجنوب', linkedIds: [] },
  { id: 'north-bureau', name: 'مكتب الشمال', parentStationId: 'north' },
  { id: 'north-field', name: 'نقطة الشمال', parentStationId: 'north-bureau', kind: 'field' as const },
];

describe('station hierarchy', () => {
  it('accepts a bureau and field point below an existing station', () => {
    expect(stationsError(stations)).toBeNull();
  });

  it('rejects a missing parent, self-parenting, cycles and an unattached field point', () => {
    expect(stationsError([...stations, { id: 'missing', name: 'فرع', parentStationId: 'absent' }])).toBeTruthy();
    expect(stationsError([...stations, { id: 'self', name: 'فرع', parentStationId: 'self' }])).toBeTruthy();
    expect(stationsError(stations.map(item => item.id === 'north' ? { ...item, parentStationId: 'north-bureau' } : item))).toContain('الارتباط الدائري');
    expect(stationsError([...stations, { id: 'floating', name: 'نقطة', kind: 'field' }])).toBeTruthy();
  });

  it('includes descendants for their parent and keeps unrelated stations outside that scope', () => {
    expect(stationScope(stations, 'north')).toEqual(new Set(['north', 'hq', 'north-bureau', 'north-field']));
    expect(stationScope(stations, 'south')).toEqual(new Set(['south', 'hq']));
    expect(stationScope(stations, 'north-field')).toEqual(new Set(['north-field', 'hq']));
  });

  it('changes derived scope when an existing bureau moves, retaining its own identifier and descendants', () => {
    const moved = stations.map(item => item.id === 'north-bureau' ? { ...item, parentStationId: 'south' } : item);
    expect(stationScope(moved, 'north')).toEqual(new Set(['north', 'hq']));
    expect(stationScope(moved, 'south')).toEqual(new Set(['south', 'hq', 'north-bureau', 'north-field']));
  });
});
