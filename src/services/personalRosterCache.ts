import { stationWall } from '../shared/stationTime';
import {
  rosterCachePreparationMonths, selectSavedRoster,
  type PersonalRosterResponse, type RosterDateRange, type SavedRosterMonth,
} from '../shared/personalRosterCache';
import { ApiError, apiFetch } from './http';
import { changeOfflineWorkspaceData, loadOfflineWorkspaceData, type OfflineWorkLogVault } from './offlineWorkLog';

const cacheKey = 'roster';
type RosterCache = { checkedAt: number; months: SavedRosterMonth[]; blocked?: boolean };

export async function fetchMyRoster(range: RosterDateRange, userId: string, signal: AbortSignal, dbId?: string) {
  const response = await apiFetch<PersonalRosterResponse>('/api/v1/my-roster?' + new URLSearchParams(range), {
    cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (response?.userId !== userId || (dbId && response.dbId !== dbId)) {
    throw new ApiError(403, 'تغيّر الحساب أو قاعدة البيانات. أعد فتح مساحة العمل بحسابك.');
  }
  if (response.from !== range.from || response.to !== range.to || !Array.isArray(response.shifts) || !Number.isFinite(Date.parse(response.fetchedAt))) {
    throw new ApiError(503, 'تعذّر التحقق من فترة جدول الدوام.');
  }
  return response;
}

export async function readSavedMyRoster(vault: OfflineWorkLogVault, range: RosterDateRange) {
  const cache = await loadOfflineWorkspaceData<RosterCache>(vault, cacheKey);
  return selectSavedRoster(range, cache?.months ?? []);
}

/** Prepare just my previous, current and next months using the authenticated, scoped roster route. */
export async function refreshSavedMyRoster(vault: OfflineWorkLogVault, signal: AbortSignal) {
  const checkedAt = Date.now();
  const today = stationWall(checkedAt, vault.profile.timeZone).date;
  const months = rosterCachePreparationMonths(today);
  try {
    for (const month of months) {
      signal.throwIfAborted();
      const response = await fetchMyRoster(month, vault.profile.userId, signal, vault.profile.dbId);
      signal.throwIfAborted();
      const { from, to, fetchedAt, shifts } = response;
      await changeOfflineWorkspaceData<RosterCache>(vault, cacheKey, current => {
        if (current && (current.checkedAt > checkedAt || (current.blocked && current.checkedAt === checkedAt))) return current;
        const retained = current?.months.filter(item => item.from !== from && months.some(candidate => candidate.from === item.from)) ?? [];
        return { checkedAt, months: [...retained, { from, to, fetchedAt, shifts }] };
      });
    }
  } catch (error) {
    if (!signal.aborted && error instanceof ApiError && error.status === 403) {
      await changeOfflineWorkspaceData<RosterCache>(vault, cacheKey, current => current && current.checkedAt > checkedAt
        ? current : { checkedAt, months: [], blocked: true });
    }
    throw error;
  }
}
