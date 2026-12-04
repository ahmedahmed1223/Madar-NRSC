import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../../src/services/http';
import type { OfflineWorkLogVault } from '../../src/services/offlineWorkLog';
import { readSavedMyRoster, refreshSavedMyRoster } from '../../src/services/personalRosterCache';
import { stationWall } from '../../src/shared/stationTime';

const records = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../src/services/http', async importActual => ({
  ...await importActual<typeof import('../../src/services/http')>(), apiFetch: vi.fn(),
}));
vi.mock('../../src/services/offlineWorkLog', () => ({
  loadOfflineWorkspaceData: (vault: OfflineWorkLogVault, key: string) => records.get(`${vault.profile.userId}:${key}`),
  changeOfflineWorkspaceData: (vault: OfflineWorkLogVault, key: string, update: (value: unknown) => unknown) => {
    const id = `${vault.profile.userId}:${key}`;
    records.set(id, update(records.get(id)));
  },
}));

const vault = (userId: string) => ({ profile: { userId, dbId: 'newsroom-1', timeZone: 'Asia/Hebron' } }) as OfflineWorkLogVault;
const signal = () => new AbortController().signal;
const today = () => stationWall(Date.now(), vault('owner').profile.timeZone).date;
const dayRange = () => ({ from: today(), to: today() });
const serveRoster = (account: string, dbId = 'newsroom-1') => {
  vi.mocked(apiFetch).mockImplementation(async path => {
    const { from, to } = Object.fromEntries(new URL(String(path), 'https://madar.test').searchParams);
    return { from, to, userId: account, dbId, fetchedAt: '2026-12-01T14:00:00.000Z', shifts: [{ id: 'own-shift', date: today() }] };
  });
};

describe('personal roster transfer', () => {
  beforeEach(() => { records.clear(); vi.resetAllMocks(); });

  it('prepares three scoped month windows and retrieves a day without an HTTP request', async () => {
    serveRoster('owner');
    await refreshSavedMyRoster(vault('owner'), signal());
    expect(apiFetch).toHaveBeenCalledTimes(3);
    expect(await readSavedMyRoster(vault('owner'), dayRange())).toMatchObject({
      shifts: [{ id: 'own-shift' }], missing: [], fetchedAt: '2026-12-01T14:00:00.000Z',
    });
    expect(await readSavedMyRoster(vault('another-user'), dayRange())).toMatchObject({ shifts: [], missing: [dayRange()] });
    expect(apiFetch).toHaveBeenCalledTimes(3);
  });

  it('clears a snapshot if the reconnect response belongs to another account or database', async () => {
    serveRoster('owner');
    await refreshSavedMyRoster(vault('owner'), signal());
    serveRoster('other');
    await expect(refreshSavedMyRoster(vault('owner'), signal())).rejects.toMatchObject({ status: 403 });
    expect(await readSavedMyRoster(vault('owner'), dayRange())).toMatchObject({ shifts: [], missing: [dayRange()] });
    serveRoster('owner', 'another-db');
    await expect(refreshSavedMyRoster(vault('owner'), signal())).rejects.toMatchObject({ status: 403 });
    expect(await readSavedMyRoster(vault('owner'), dayRange())).toMatchObject({ shifts: [], missing: [dayRange()] });
  });
});
