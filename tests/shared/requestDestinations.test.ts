import { describe, expect, it } from 'vitest';
import { DEFAULT_DEPARTMENTS, departmentsError, type Department } from '../../src/shared/departments';
import { REQUEST_TYPES, requestChangeError, requestTypeOf, type DeptRequest } from '../../src/shared/production';
import { requestDepartments, requestDeskId, resolveRequestDesk } from '../../src/shared/requestDestinations';
import { mayHandleDepartmentRequest, mayReadDepartmentRequest } from '../../src/shared/requestScope';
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
  it('separates a shared queue by execution station even when both stations cooperate', () => {
    const queue = { id: 'q', requesterId: 'sender', status: 'OPEN', departmentId: 'montage', stationId: 'beirut' } as DeptRequest;
    const user = { id: 'worker', stationId: 'gaza', departmentId: 'montage', department: 'المونتاج' };
    const both = new Set(['gaza', 'beirut']);
    for (const check of [mayReadDepartmentRequest, mayHandleDepartmentRequest]) {
      expect(check(queue, user, false, both, 'beirut', desks)).toBe(false);
      expect(check(queue, user, false, both)).toBe(false);
      expect(check(queue, { ...user, stationId: 'beirut' }, false, both)).toBe(true);
      expect(check(queue, user, true, both)).toBe(true);
      expect(check(queue, user, true, new Set(['gaza']))).toBe(false);
    }
    const sender = { ...user, id: 'sender' };
    expect(mayReadDepartmentRequest(queue, sender, false, both)).toBe(true);
    expect(mayHandleDepartmentRequest(queue, sender, false, both)).toBe(false);
  });

  it('uses a legacy profile’s single inherited station and keeps older unbound requests accessible', () => {
    const legacy = { id: 'worker', departmentId: 'dep-1', department: 'فريق أ' };
    const scoped = { requesterId: 'sender', status: 'OPEN', departmentId: 'dep-1', stationId: 'beirut' } as DeptRequest;
    const both = new Set(['gaza', 'beirut']);
    for (const check of [mayReadDepartmentRequest, mayHandleDepartmentRequest]) {
      expect(check(scoped, legacy, false, both, 'beirut', desks)).toBe(true);
      expect(check({ ...scoped, stationId: 'gaza' }, legacy, false, both, 'gaza', desks)).toBe(false);
      expect(check({ ...scoped, stationId: undefined }, legacy, false, both, undefined, desks)).toBe(true);
      expect(check({ ...scoped, departmentId: 'montage' }, { ...legacy, departmentId: 'montage' }, false, both, 'beirut', desks)).toBe(false);
      expect(check({ ...scoped, departmentId: 'montage', addressedToId: 'worker' }, { ...legacy, departmentId: 'montage' }, false, both, 'beirut', desks)).toBe(true);
    }
  });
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
