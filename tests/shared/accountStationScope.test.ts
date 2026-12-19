import { expect, it } from 'vitest';
import { stationScope } from '../../src/shared/stations';
import { managerScope } from '../../src/shared/managerToday';

const stations = [
  { id: 'gaza', name: 'Gaza', isMain: true, linkedIds: [] },
  { id: 'central-point', name: 'Central Point', linkedIds: [] },
  { id: 'aqsa', name: 'Aqsa Net', parentStationId: 'gaza', linkedIds: ['central-point'] },
  { id: 'aqsa-news', name: 'Aqsa News', parentStationId: 'aqsa' },
  { id: 'aqsa-plus', name: 'Aqsa Plus', parentStationId: 'aqsa' },
  { id: 'other-desk', name: 'Other Desk', linkedIds: [] },
];
const legacy = { stationId: 'aqsa', role: 'STATION_MANAGER' };
const allowed = ['aqsa', 'aqsa-news', 'aqsa-plus'];
const scoped = { ...legacy, stationScopeIds: [...allowed, 'missing', 'other-desk'] };

it('explicit scope is a ceiling; no inherited/main/link or unavailable extra station can come through', () => {
  expect([...stationScope(stations, scoped)].sort()).toEqual([...allowed].sort());
  expect([...managerScope(scoped, stations, true)].sort()).toEqual([...allowed].sort());
});

it('null matches the unchanged legacy mode, whereas an empty restriction fails closed', () => {
  const inherited = [...allowed, 'central-point', 'gaza'].sort();
  expect([...stationScope(stations, legacy)].sort()).toEqual(inherited);
  expect([...stationScope(stations, { ...legacy, stationScopeIds: null })].sort()).toEqual(inherited);
  expect([...stationScope(stations, { ...legacy, stationScopeIds: [] })]).toEqual([]);
});
