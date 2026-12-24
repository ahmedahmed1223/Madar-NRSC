import { describe, expect, it } from 'vitest';
import { currentShift, onDutyAt, rosterAvailability, rosterEntryError, rosterEntryId, RosterEntry } from '../../src/shared/roster';
import { departmentIdOf } from '../../src/shared/departments';
import { suggestHandoverShifts, previewRosterCopy } from '../../src/shared/roster';

const entry = (date: string, shift: RosterEntry['shift'], userId = 'u1', departmentId = 'control', isLead = false): RosterEntry => ({
  id: rosterEntryId({ date, departmentId, shift, userId }),
  date,
  departmentId,
  shift,
  userId,
  userName: userId,
  isLead,
});

describe('duty roster', () => {
  it('previews conflicts, gaps and idempotent copies without editing the schedule', () => {
    const source = entry('2026-12-01', 'MORNING');
    const target = entry('2026-12-08', 'MORNING');
    const plan = previewRosterCopy([source], source.date);
    expect(plan.copies).toEqual([target]);
    expect(plan.gaps[0]).toContain('بلا مسؤول');
    expect(previewRosterCopy([source, target], source.date).skipped[0]).toContain('مطابقة');
    expect(previewRosterCopy([source, { ...target, isLead: true }], source.date).skipped[0]).toContain('تعارض');
    expect(source.date).toBe('2026-12-01');
  });
  it('M08 / E08 · uses station day across midnight and follows the active custom shift into the next staffed bucket', () => {
    const now = new Date('2026-12-31T22:45:00Z');
    expect(suggestHandoverShifts(now, 'Asia/Gaza', [], 'control', 'u1')).toEqual({
      sourceDate: '2026-12-31', sourceShift: 'NIGHT', recipientDate: '2027-01-01', recipientShift: 'MORNING',
    });
    expect(suggestHandoverShifts(now, 'America/New_York', [], 'control', 'u1')).toEqual({
      sourceDate: '2026-12-31', sourceShift: 'EVENING', recipientDate: '2026-12-31', recipientShift: 'NIGHT',
    });
    const roster = [
      { ...entry('2026-12-31', 'EVENING'), startTime: '18:00', endTime: '01:00' },
      { ...entry('2027-01-01', 'NIGHT', 'u2'), startTime: '01:00', endTime: '08:00' },
      entry('2027-01-01', 'MORNING', 'u3'),
    ];
    expect(suggestHandoverShifts(now, 'Asia/Gaza', roster, 'control', 'u1')).toEqual({
      sourceDate: '2026-12-31', sourceShift: 'EVENING', recipientDate: '2027-01-01', recipientShift: 'NIGHT',
    });
  });
  it('finds who is on duty, including night shifts after midnight', () => {
    const list = [entry('2026-09-26', 'NIGHT', 'night'), entry('2026-09-27', 'MORNING', 'morning'), entry('2026-09-26', 'EVENING', 'eve', 'newsroom')];
    const at = (iso: string) => onDutyAt(list, new Date(iso).getTime()).map((e) => e.userId);
    expect(at('2026-09-27T02:30:00')).toEqual(['night']);
    expect(at('2026-09-27T06:00:00')).toEqual(['morning']);
    expect(at('2026-09-26T15:00:00')).toEqual(['eve']);
    expect(onDutyAt(list, new Date('2026-09-26T15:00:00').getTime(), 'control')).toEqual([]);
  });

  it('puts the shift lead first', () => {
    const list = [entry('2026-09-26', 'MORNING', 'a'), entry('2026-09-26', 'MORNING', 'lead', 'control', true)];
    expect(onDutyAt(list, new Date('2026-09-26T09:00:00').getTime())[0].userId).toBe('lead');
  });

  it('maps the current time to a shift (night belongs to the day it started)', () => {
    expect(currentShift(new Date('2026-09-27T03:00:00'))).toEqual({ date: '2026-09-26', shift: 'NIGHT' });
    expect(currentShift(new Date('2026-09-27T13:59:00'))).toEqual({ date: '2026-09-27', shift: 'MORNING' });
    expect(currentShift(new Date('2026-09-27T22:00:00'))).toEqual({ date: '2026-09-27', shift: 'NIGHT' });
  });

  it('validates entries', () => {
    expect(rosterEntryError(entry('2026-09-26', 'MORNING'))).toBeNull();
    expect(rosterEntryError({...entry('2026-09-26','MORNING'),shiftLabel:'label'})).not.toBeNull();
    expect(rosterEntryError({ ...entry('2026-09-26', 'MORNING'), departmentId: 'marketing' })).toMatch(/القسم/);
    expect(rosterEntryError({ ...entry('2026-09-26', 'MORNING'), id: 'x' })).toMatch(/معرّف/);
  });

  it('understands legacy free-text departments', () => {
    expect(departmentIdOf({ department: 'المذيعين والتقديم' })).toBe('presenters');
    expect(departmentIdOf({ departmentId: 'graphics', department: 'غرفة الأخبار' })).toBe('graphics');
    expect(departmentIdOf({ department: 'قسم غير معروف' })).toBe('newsroom');
  });
});

it('distinguishes duty, off duty and missing schedules by station time across midnight', () => {
  const roster = [entry('2026-09-26', 'NIGHT', 'night'), entry('2026-09-27', 'EVENING', 'later')];
  // 01:30 on 27 September in Riyadh.
  const at = Date.parse('2026-09-26T22:30:00Z');
  const availability = rosterAvailability(roster, 'Asia/Riyadh', at);
  expect(availability('night')).toBe('على الدوام');
  expect(availability('later')).toBe('خارج الدوام');
  expect(availability('unrostered')).toBe('الدوام غير محدد');
  expect(rosterAvailability(roster, 'Asia/Riyadh', Date.parse('2026-09-27T03:00:00Z'))('night')).toBe('خارج الدوام');
});
