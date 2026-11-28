import { describe, expect, it } from 'vitest';
import { stationFilterMatcher } from '../../src/shared/managerToday';

const stations = [
  { id: 'hq', name: 'المحطة الرئيسية', isMain: true },
  { id: 'hq-bureau', name: 'مكتب الإنتاج', parentStationId: 'hq' },
  { id: 'hq-field', name: 'نقطة الميدان', parentStationId: 'hq-bureau', kind: 'field' as const },
  { id: 'other', name: 'محطة مستقلة' },
];

describe('station branch reporting filter', () => {
  it('includes only the specified station and its descendants in a branch summary', () => {
    const includes = stationFilterMatcher('subtree:hq', [], stations);
    expect(stations.filter(station => includes(station.id)).map(station => station.id)).toEqual(['hq', 'hq-bureau', 'hq-field']);
    expect(includes(null)).toBe(false);
  });

  it('keeps individual stations exact and ignores an unknown branch filter', () => {
    const single = stationFilterMatcher('hq', [], stations);
    expect(stations.filter(station => single(station.id)).map(station => station.id)).toEqual(['hq']);
    expect(stationFilterMatcher('subtree:missing', [], stations)('hq')).toBe(false);
  });
});
