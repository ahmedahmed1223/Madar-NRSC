import { describe, expect, it } from 'vitest';
import { onDutyAt, rosterAvailability, rosterEntryId, rosterEntryWindow, type RosterEntry } from '../../src/shared/roster';
import { projectRoster, rosterPlanRecordError, rosterPlanRunsOn, rosterProjectionRangeError, scheduledPlanUserIds,
  type RosterPlan, type RosterPlanMember, type RosterPlanSlot } from '../../src/shared/rosterPlans';

const shift = (days: number[], changes: Partial<RosterPlanSlot> = {}): RosterPlanSlot => ({
  shiftId: 'morning', label: 'مناوبة النهار', start: '07:30', end: '12:15', weekdays: days, ...changes,
});
const plan = (patch: Partial<RosterPlan> = {}): RosterPlan => ({
  kind: 'plan', id: 'default', departmentId: 'newsroom', stationId: 'gaza', startsOn: '2026-11-28', intervalWeeks: 1,
  slots: [shift([0, 1, 2, 3, 4, 5, 6])], ...patch,
});
const member = (id: string, patch: Partial<RosterPlanMember> = {}): RosterPlanMember => ({
  id, fullName: id, isActive: true, department: 'غرفة الأخبار', departmentId: 'newsroom', stationId: 'gaza', ...patch,
});
const staff = [member('a'), member('b')];

describe('recurring roster projection', () => {
  it('applies department rules to their eligible station staff and evaluates only the requested days even years later', () => {
    const roster = projectRoster([], [plan({ startsOn: '2026-11-28', endsOn: '2041-12-31' })],
      [...staff, member('other-station', { stationId: 'beirut' }), member('archived', { isActive: false })],
      '2041-12-30', '2041-12-31');
    expect(roster).toHaveLength(4);
    expect(roster.map(entry => entry.date)).toEqual(['2041-12-30', '2041-12-31', '2041-12-30', '2041-12-31']);
    expect(roster[0]).toMatchObject({ shift: 'MORNING', startTime: '07:30', endTime: '12:15',
      shiftLabel: 'مناوبة النهار', shiftTypeId: 'morning', generatedFrom: 'default' });
    expect(rosterProjectionRangeError('2026-01-01', '2041-12-31')).toBeTruthy();
    expect(projectRoster([], [plan()], staff, '2026-01-01', '2041-12-31')).toEqual([]);
    expect(projectRoster([], [plan()], staff, '9999-12-31', '9999-12-31')).toHaveLength(2);
  });

  it('uses the latest effective revision and falls back from expired individual plans without reviving an old revision', () => {
    const rules = [
      plan({ id: 'dept-old' }),
      plan({ id: 'dept-new', startsOn: '2026-12-05', endsOn: '2026-12-12' }),
      plan({ id: 'personal-old', employeeId: 'a', startsOn: '2026-11-30' }),
      plan({ id: 'personal-new', employeeId: 'a', startsOn: '2026-12-04', endsOn: '2026-12-06', slots: [] }),
    ];
    const rows = projectRoster([], rules, staff, '2026-12-03', '2026-12-13');
    expect(rows.find(row => row.userId === 'a' && row.date === '2026-12-03')?.generatedFrom).toBe('personal-old');
    expect(rows.some(row => row.userId === 'a' && row.date === '2026-12-05')).toBe(false);
    expect(rows.find(row => row.userId === 'a' && row.date === '2026-12-07')?.generatedFrom).toBe('dept-new');
    expect(rows.some(row => row.date === '2026-12-13')).toBe(false);
    expect(scheduledPlanUserIds(rules, staff, '2026-12-05')).toEqual(new Set(['a', 'b']));
  });

  it('keeps one accepted manual day above projected working times and supports alternating Saturday weeks', () => {
    const rule = plan({ startsOn: '2026-12-02', intervalWeeks: 2, slots: [shift([1, 3])] });
    const manual = { departmentId: 'newsroom', userId: 'a', userName: 'a', date: '2026-12-02', shift: 'NIGHT' as const };
    const existing: RosterEntry = { ...manual, id: rosterEntryId(manual) };
    const range = projectRoster([existing], [rule], staff, '2026-11-29', '2026-12-13');
    expect(range.filter(row => row.userId === 'a' && row.date === '2026-12-02')).toEqual([existing]);
    expect(range.filter(row => row.userId === 'b').map(row => row.date)).toEqual(['2026-12-02']);
    expect(rosterPlanRunsOn(rule, '2026-12-09')).toBe(false);
    expect(rosterPlanRunsOn(rule, '2026-12-16')).toBe(true);
    expect(rosterAvailability([], 'Asia/Hebron', Date.parse('2026-12-09T08:00:00Z'),
      scheduledPlanUserIds([rule], staff, '2026-12-09'))('a')).toBe('خارج الدوام');
  });

  it('uses explicit department definitions for custom department membership', () => {
    const departments = [{ id: 'local-news', name: 'أخبار الساحل' }];
    expect(projectRoster([], [plan({ departmentId: 'local-news' })],
      [member('a', { departmentId: 'local-news' })], '2026-12-01', '2026-12-01', departments)).toHaveLength(1);
  });
});

describe('custom roster hours', () => {
  const base: RosterEntry = {
    id: 'night', date: '2026-11-30', departmentId: 'newsroom', shift: 'NIGHT', userId: 'a', userName: 'a',
    startTime: '23:30', endTime: '03:15', generatedFrom: 'plan',
  };

  it('uses the exact custom minutes on each side of station-local midnight', () => {
    const zone = 'Asia/Riyadh';
    expect(onDutyAt([base], Date.parse('2026-11-30T20:29:00Z'), undefined, zone)).toEqual([]);
    expect(onDutyAt([base], Date.parse('2026-11-30T20:30:00Z'), undefined, zone)).toEqual([base]);
    expect(onDutyAt([base], Date.parse('2026-12-01T00:14:00Z'), undefined, zone)).toEqual([base]);
    expect(onDutyAt([base], Date.parse('2026-12-01T00:15:00Z'), undefined, zone)).toEqual([]);
  });

  it('preserves minutes in the spring DST gap and includes both repeated hours in fall', () => {
    const zone = 'America/New_York';
    const spring = { ...base, date: '2026-03-08', startTime: '02:30', endTime: '05:00' };
    expect(rosterEntryWindow(spring, zone)).toEqual({
      start: Date.parse('2026-03-08T07:30:00Z'), end: Date.parse('2026-03-08T09:00:00Z'),
    });
    const fall = { ...base, date: '2026-11-01', startTime: '01:15', endTime: '01:45' };
    expect(rosterEntryWindow(fall, zone)).toEqual({
      start: Date.parse('2026-11-01T05:15:00Z'), end: Date.parse('2026-11-01T06:45:00Z'),
    });
  });

  it('rejects invalid days, duplicate slot days and overlapping custom shift times including week wrap', () => {
    expect(rosterPlanRecordError(plan({ startsOn: '2026-02-30' }))).toBeTruthy();
    expect(rosterPlanRecordError(plan({ slots: [shift([0, 0])] }))).toBeTruthy();
    expect(rosterPlanRecordError(plan({ slots: [
      shift([0], { start: '23:00', end: '05:00' }),
      shift([1], { shiftId: 'early', start: '04:00', end: '06:00' }),
    ] }))).toMatch(/تتداخل/);
    const wrap = [
      shift([5], { start: '23:00', end: '05:00' }),
      shift([6], { shiftId: 'early', start: '04:00', end: '06:00' }),
    ];
    expect(rosterPlanRecordError(plan({ slots: wrap }))).toMatch(/تتداخل/);
    expect(rosterPlanRecordError(plan({ slots: wrap, intervalWeeks: 2 }))).toBeNull();
  });
});

describe('roster shift categories', () => {
  it('accepts existing shift records and named emergency/remote/night categories; refuses arbitrary categories', () => {
    const base={kind:'shift',id:'custom',departmentId:'newsroom',stationId:'gaza',label:'مخصصة',start:'22:00',end:'06:00'};
    expect(rosterPlanRecordError(base)).toBeNull();
    for(const category of ['standard','night','emergency','remote'])expect(rosterPlanRecordError({...base,category})).toBeNull();
    expect(rosterPlanRecordError({...base,category:'arbitrary'})).toBeTruthy();
  });
});
