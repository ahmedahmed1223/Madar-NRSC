import { expect, it } from 'vitest';
import { managerTree, placement, type Directory } from '../../src/components/settings/organizationScope';
import type { User } from '../../src/types';

const now = Date.parse('2026-12-20T10:00Z');
const person = (id: string, stationId?: string, departmentId?: string, extra?: Partial<User>) =>
  ({ id, fullName: id, isActive: true, stationId, departmentId, ...extra } as User);
const head = person('head', 'gaza', 'desk');
const directory: Directory = {
  stations: [{ id: 'gaza', name: 'غزة', linkedIds: ['other'] }, { id: 'center', name: 'الوسطى', parentStationId: 'gaza', kind: 'field' },
    { id: 'other', name: 'القدس' }],
  groups: [{ id: 'region', name: 'المنطقة', stationIds: ['center', 'gaza'] }],
  departments: [
    { id: 'desk', name: 'التحرير', headUserId: head.id, stationIds: ['gaza', 'center'] },
    { id: 'editors', name: 'المحررون', parentId: 'desk' },
    { id: 'own', name: 'المونتاج', parentId: 'desk', headUserId: 'second' },
    { id: 'other', name: 'التحرير', stationIds: ['other'] },
  ],
  users: [head, person('one', 'gaza', 'desk'), person('two', 'center', 'desk'), person('three', 'center', 'editors'),
    person('second', 'gaza', 'own'), person('outside', 'other', 'other'), person('wrong', 'other', 'desk'),
    person('gone', 'gaza', 'desk', { deletedAt: '2026-12-01' }), person('inactive', 'center', 'desk', { isActive: false })],
};

it('separates points for a shared department and never duplicates members or includes archived accounts', () => {
  const immediate = managerTree(directory, head, false, now);
  expect([...immediate.locations.keys()]).toEqual(['one', 'two']);
  expect(immediate.locations.get('one')).not.toBe(immediate.locations.get('two'));
  const expanded = managerTree(directory, head, true, now);
  expect(expanded.units[0].members).toEqual(new Set(['one', 'two', 'three', 'second']));
  expect(expanded.units.find(d => d.id === expanded.locations.get('three'))?.location).toContain('إشراف موروث');
  expect(expanded.units.find(d => d.id === expanded.locations.get('second'))?.manager).toBe('second');
  expect(placement(directory.users[3], directory).label).toContain('التحرير / المحررون');
  expect(placement(person('legacy', undefined, 'other'), directory).site).toBe('other');
  expect(placement(person('missing'), directory).department).toBeUndefined();
});

it('distinguishes assigned stations, groups and descendants from cooperation links and respects account limits', () => {
  const manager = person('manager', 'gaza', undefined, { role: 'STATION_MANAGER' });
  const direct = managerTree(directory, manager, false, now);
  expect([...direct.locations.keys()]).toEqual(['head', 'one', 'second']);
  const all = managerTree(directory, manager, true, now);
  expect(all.locations.has('three')).toBe(true);
  expect(all.locations.has('outside')).toBe(false);
  expect(managerTree(directory, { ...manager, stationScopeIds: ['gaza'] }, true, now).locations).toEqual(direct.locations);
  const general = person('general', undefined, undefined, { role: 'GENERAL_MANAGER', managedGroupIds: ['region'], managedStationIds: ['gaza'] });
  expect(managerTree(directory, general, false, now).locations).toEqual(all.locations);
});

it('transfers direct responsibility only for the active acting-head period', () => {
  const acting = person('acting');
  const test = { ...directory, departments: [{ ...directory.departments[0], actingHead: {
    userId: acting.id, until: new Date(now + 1000).toISOString(),
  } }] };
  expect(managerTree(test, acting, false, now).locations.has('two')).toBe(true);
  expect(managerTree(test, head, false, now).locations.size).toBe(0);
  expect(managerTree(test, head, false, now + 1000).locations.has('two')).toBe(true);
});
