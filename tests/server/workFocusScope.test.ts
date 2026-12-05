import { expect, it } from 'vitest';
import { focusScope } from '../../src/server/workFocusScope';
import type { AuthContext } from '../../src/server/auth';
import type { SystemSettings } from '../../src/types';

it('keeps like-named departments and cooperative stations distinct in multi-station scopes', () => {
  const settings = { stations: [
    { id: 'north', name: 'الشمال', linkedIds: ['south'] }, { id: 'south', name: 'الجنوب', linkedIds: ['north'] },
    { id: 'desk', name: 'المكتب', parentStationId: 'north' },
  ], departments: [
    { id: 'field-n', name: 'الميدان', headUserId: 'head', stationIds: ['north'] },
    { id: 'field-s', name: 'الميدان', headUserId: 'head', stationIds: ['south'] },
    { id: 'studio-s', name: 'الاستديو', stationIds: ['south'] },
  ] } as SystemSettings;
  const auth = (id: string, role: string, stationId: string, departmentId: string) =>
    ({ user: { id, role, stationId, departmentId }, can: () => false }) as unknown as AuthContext;
  const head = focusScope(auth('head', 'EDITOR', 'north', 'field-n'), settings);
  const branch = focusScope(auth('branch', 'STATION_MANAGER', 'north', 'field-n'), settings);
  const staff = focusScope(auth('staff', 'CREW', 'north', 'field-n'), settings);
  const both = { stationIds: ['north', 'south'], departmentIds: ['field-n', 'field-s'] };
  expect(head.valid(both)).toBe(true);
  expect(head.manages(both)).toBe(true);
  expect(branch.manages(both)).toBe(false);
  expect(branch.manages({ stationIds: ['desk'], departmentIds: [] })).toBe(true);
  expect(branch.visible({ stationIds: ['south'], departmentIds: ['studio-s'] })).toBe(false);
  expect(staff.visible({ stationIds: ['south'], departmentIds: ['field-s'] })).toBe(false);
  expect(staff.visible(both)).toBe(true);
  expect(staff.canManage).toBe(false);
});
