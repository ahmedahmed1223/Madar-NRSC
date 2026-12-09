import { expect, it, vi } from 'vitest';
import { rosterCachePreparationMonths } from '../../src/shared/personalRosterCache';
import { readSavedMyRoster, refreshSavedMyRoster } from '../../src/services/personalRosterCache';
import type { OfflineWorkLogVault } from '../../src/services/offlineWorkLog';
import { stationWall } from '../../src/shared/stationTime';

const fixture = vi.hoisted(() => ({ read: vi.fn(), cache: new Map<string, unknown>() }));
vi.mock('../../src/services/http', () => ({
  apiFetch: fixture.read,
  ApiError: class extends Error { constructor(public status: number, message: string) { super(message); } },
}));
vi.mock('../../src/services/offlineWorkLog', () => ({
  loadOfflineWorkspaceData: async (_vault: unknown, key: string) => fixture.cache.get(key),
  changeOfflineWorkspaceData: async (_vault: unknown, key: string, change: (before: unknown) => unknown) => {
    const next = change(fixture.cache.get(key));
    fixture.cache.set(key, next);
    return next;
  },
}));

for (const mismatch of ['userId', 'dbId'] as const) {
  it('preserves other local data and hides stale roster on reconnect with mismatched ' + mismatch, async () => {
    const date = stationWall(Date.now(), 'UTC').date;
    const [range] = rosterCachePreparationMonths(date);
    const scope = { userId: 'worker', dbId: 'current-db', timeZone: 'UTC' };
    const vault = { profile: scope } as OfflineWorkLogVault;
    const abort = new AbortController().signal;
    const personal = { retained: true }; // another encrypted vault namespace, untouched by roster refresh
    fixture.cache.clear();
    fixture.cache.set('personal', personal);
    fixture.read.mockReset();
    const reload = async (override = {}) => {
      fixture.read.mockImplementation(async (url: string) => {
        const query = new URLSearchParams(url.split('?')[1]);
        const from = query.get('from');
        const to = query.get('to');
        const allowed = { id: 'mine', userId: scope.userId, date, label: "صباح", start: "06:00", end: "14:00", departmentId: "newsroom" };
        return { ...scope, from, to, fetchedAt: new Date().toISOString(), shifts: from === range.from ? [allowed] : [], ...override };
      });
      return refreshSavedMyRoster(vault, abort);
    };
    await reload();
    const first = await readSavedMyRoster(vault, range);
    expect(first.shifts).toMatchObject([{ id: 'mine' }]);
    const changed = { id: 'not-my-roster', userId: 'elsewhere', date, shift: 'NIGHT' };
    await expect(reload({ [mismatch]: 'elsewhere', shifts: [changed] })).rejects.toThrow('تغيّر الحساب أو قاعدة البيانات');
    const revoked = await readSavedMyRoster(vault, range);
    expect(revoked.shifts).toEqual([]);
    expect(revoked).not.toEqual(first);
    expect(fixture.cache.get('personal')).toBe(personal);
    expect(fixture.read.mock.calls.every(([url]) => url.startsWith('/api/v1/my-roster?'))).toBe(true);
  });
}
