import { describe, expect, it } from 'vitest';
import { departmentOptionLabel, type Department } from '../../src/shared/departments';
import type { Station } from '../../src/shared/stations';

const stations: Station[] = [
  { id: 'gaza', name: 'غزة' },
  { id: 'field', name: 'ميدان التغطية', kind: 'field', parentStationId: 'gaza' },
];
const stationDesk: Department = { id: 'desk-gaza', name: 'المونتاج', stationIds: ['gaza'] };
const fieldDesk: Department = { id: 'desk-field', name: 'المونتاج', stationIds: ['field'] };
const inherited: Department = { id: 'review', name: 'المراجعة', parentId: 'desk-field' };
const general: Department = { id: 'archive', name: 'الأرشيف' };
const users = [{ id: 'head', fullName: 'مسؤول المونتاج' }];

describe('department labels', () => {
  it('distinguishes a station department, a field-point department and an inherited location', () => {
    const departments = [stationDesk, fieldDesk, inherited, general];
    expect(departmentOptionLabel(stationDesk, departments, stations, users)).toBe('المونتاج — محطة غزة');
    expect(departmentOptionLabel(fieldDesk, departments, stations, users)).toBe('المونتاج — نقطة ميدانية ميدان التغطية · محطة غزة');
    expect(departmentOptionLabel(inherited, departments, stations, users)).toBe('المراجعة — نقطة ميدانية ميدان التغطية · محطة غزة');
    expect(departmentOptionLabel(general, departments, stations, users)).toBe('الأرشيف');
  });

  it('keeps the supervisor visible where matching names share a location', () => {
    const second = { ...stationDesk, id: 'other-desk', headUserId: 'head' };
    const departments = [stationDesk, second];
    expect(departmentOptionLabel(stationDesk, departments, stations, users)).toBe('المونتاج — محطة غزة — بلا رئيس محدد');
    expect(departmentOptionLabel(second, departments, stations, users)).toBe('المونتاج — محطة غزة — مسؤول المونتاج');
  });
});
