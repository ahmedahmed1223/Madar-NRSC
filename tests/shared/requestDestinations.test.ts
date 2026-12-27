import { describe, expect, it } from 'vitest';
import { DEFAULT_DEPARTMENTS, departmentsError, type Department } from '../../src/shared/departments';
import { REQUEST_TYPES, requestChangeError, requestTypeOf, type DeptRequest } from '../../src/shared/production';
import { requestDepartments, requestDeskId, resolveRequestDesk } from '../../src/shared/requestDestinations';
import { supportTrack } from '../../src/shared/trackSupport';

const stations = [{ id: 'gaza', name: 'غزة' }, { id: 'beirut', name: 'بيروت' }];
const montage = requestTypeOf('MONTAGE')!;
const desks: Department[] = [
  ...DEFAULT_DEPARTMENTS,
  { id: 'north', name: 'فرع', stationIds: ['beirut'] },
  { id: 'dep-1', name: 'فريق أ', parentId: 'north', workLogType: 'montage' },
  { id: 'dep-2', name: 'فريق أ', stationIds: ['gaza'], requestDeskId: 'montage' },
  { id: 'dep-3', name: 'المونتاج', stationIds: ['beirut'], archived: true },
  { id: 'other', name: 'المونتاج', stationIds: ['beirut'], requestDeskId: 'audio' },
];

describe('execution desks', () => {
  it('resolves every specialist type by configured local identity and inherited scope', () => {
    for (const type of REQUEST_TYPES.filter(item => !supportTrack(item.id) && item.id !== 'GENERAL')) {
      const local = { id: 'team', name: 'فريق متخصص', requestDeskId: type.departmentId, parentId: 'north' };
      const departments = [...DEFAULT_DEPARTMENTS, desks[DEFAULT_DEPARTMENTS.length], local];
      expect(resolveRequestDesk(type, 'beirut', departments, stations)).toBe(local.id);
      expect(resolveRequestDesk(type, 'gaza', departments, stations)).toBe(type.departmentId);
    }
  });

  it('does not fall back to the shared queue, an archived team, or a neighbouring station', () => {
    expect(resolveRequestDesk(montage, 'beirut', desks, stations)).toBe('dep-1');
    expect(resolveRequestDesk(montage, 'gaza', desks, stations)).toBe('dep-2');
    expect(resolveRequestDesk(montage, 'gaza', desks, stations, 'dep-1')).toBeUndefined();
    expect(resolveRequestDesk(montage, 'beirut', desks, stations, 'dep-3')).toBeUndefined();
    expect(resolveRequestDesk(requestTypeOf('AUDIO')!, 'beirut', desks, stations)).toBe('other');
    expect(departmentsError([{ id: 'a', name: 'A', requestDeskId: 'unknown' }])).toBeTruthy();
  });

  it('recognizes legacy names only within a matching effective station and avoids fuzzy matches', () => {
    const stationIds = ['beirut'];
    const departments = [
      ...DEFAULT_DEPARTMENTS,
      { id: 'local', name: 'قسم المونتاج - بيروت', stationIds },
      { id: 'similar', name: 'إدارة المونتاج القديمة', stationIds },
      { id: 'unscoped', name: 'مونتاج' },
      { id: 'different', name: 'مونتاج غزة', stationIds },
    ];
    expect(requestDepartments(montage, 'beirut', departments, stations).map(d => d.id)).toEqual(['local']);
    expect(resolveRequestDesk(montage, 'gaza', departments, stations)).toBe('montage');
    expect(requestDeskId({ id: 'unscoped', name: 'المونتاج' }, departments, stations)).toBeUndefined();
  });

  it('requires explicit selection when two eligible teams exist and preserves the old desk after reconfiguration', () => {
    const options = [...desks, { id: 'b', name: 'فريق ب', parentId: 'north', workLogType: 'montage' as const }];
    expect(resolveRequestDesk(montage, 'beirut', options, stations)).toBeUndefined();
    expect(resolveRequestDesk(montage, 'beirut', options, stations, 'b')).toBe('b');
    const existing = { type: 'MONTAGE', departmentId: 'dep-1', title: 'تحرير', status: 'OPEN', requesterId: 'owner' } as DeptRequest;
    const actor = { id: 'owner', departmentId: 'production', canManage: false };
    expect(requestChangeError(existing, { ...existing, title: 'تعديل' }, actor)).toBeNull();
    expect(requestChangeError(existing, { ...existing, departmentId: 'b' }, actor)).toBeTruthy();
    expect(requestChangeError(null, existing, actor)).toBeTruthy();
  });
});
