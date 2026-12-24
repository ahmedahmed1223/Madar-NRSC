import { describe, expect, it } from 'vitest';
import { leaveActiveAt, leaveOverlaps, leaveOverlapsShift, leavePeriodError } from '../../src/shared/rosterLeaves';

describe('station-calendar leave windows', () => {
  const next = { from: '2027-01-06', to: '2027-01-06' };
  it('includes nights crossing midnight and excludes adjacent partial windows', () => {
    expect(leaveActiveAt({...next,start:'08:00',end:'09:00'},Date.parse('2027-01-06T05:30:00Z'),'Asia/Riyadh')).toBe(true);
    expect(leaveActiveAt({...next,start:'08:00',end:'09:00'},Date.parse('2027-01-06T06:00:00Z'),'Asia/Riyadh')).toBe(false);
    expect(leaveOverlapsShift(next, { date: '2027-01-05', shift: 'NIGHT' })).toBe(true);
    expect(leaveOverlapsShift({ ...next, start: '06:00', end: '07:00' }, { date: '2027-01-05', shift: 'NIGHT' })).toBe(false);
    expect(leaveOverlaps({ ...next, start: '08:00', end: '09:00' }, { ...next, start: '09:00', end: '10:00' })).toBe(false);
    expect(leaveOverlaps(next, { ...next, start: '08:00', end: '09:00' })).toBe(true);
    expect(leavePeriodError({ ...next, start: '12:00', end: '09:00' })).not.toBeNull();
    expect(leavePeriodError({ ...next, start: '09:00', end: '12:00' })).toBeNull();
  });
});
