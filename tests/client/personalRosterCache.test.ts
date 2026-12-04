import { describe, expect, it } from 'vitest';
import { rosterCacheMonths, rosterCachePreparationMonths, selectSavedRoster, type SavedRosterMonth } from '../../src/shared/personalRosterCache';

const month = (from: string, to: string, fetchedAt: string, dates: string[]): SavedRosterMonth => ({
  from, to, fetchedAt,
  shifts: dates.map(date => ({ id: date, date, label: 'صباحية', departmentId: 'newsroom', start: '09:00', end: '17:00' })),
});

describe('offline personal roster coverage', () => {
  it('requests each month of a week that crosses the end of the year and respects the 31-day route limit', () => {
    expect(rosterCacheMonths({ from: '2026-12-29', to: '2027-01-04' })).toEqual([
      { from: '2026-12-01', to: '2026-12-31' }, { from: '2027-01-01', to: '2027-01-31' },
    ]);
    expect(rosterCachePreparationMonths('2028-02-15')).toEqual([
      { from: '2028-02-01', to: '2028-02-29' }, { from: '2028-03-01', to: '2028-03-31' }, { from: '2028-01-01', to: '2028-01-31' },
    ]);
  });

  it('shows the confirmed shifts and identifies exactly which days are unavailable rather than treating them as empty', () => {
    const day = { from: '2026-12-29', to: '2027-01-04' };
    const december = month('2026-12-01', '2026-12-31', '2026-12-04T17:00:00.000Z', ['2026-12-28', '2026-12-30']);
    const january = month('2027-01-01', '2027-01-31', '2026-12-04T16:00:00.000Z', []);

    const partial = selectSavedRoster(day, [december]);
    expect(partial.shifts.map(shift => shift.id)).toEqual(['2026-12-30']);
    expect(partial.missing).toEqual([{ from: '2027-01-01', to: '2027-01-04' }]);
    expect(selectSavedRoster(day, [december, january])).toMatchObject({ missing: [], fetchedAt: january.fetchedAt });
    expect(selectSavedRoster({ from: '2027-01-01', to: '2027-01-04' }, [january])).toMatchObject({ missing: [], shifts: [] });
  });
});
