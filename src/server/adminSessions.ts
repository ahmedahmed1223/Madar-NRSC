import { SESSION_RECENT_MINUTES, type AdminActiveSessionUser, type AdminSessions } from '../shared/adminSessions';
import { ENTITY_ID_PATTERN, SINGLETON_ID } from '../shared/collections';
import { departmentsOf } from '../shared/departments';
import { stationGroupsOf, stationScope, stationsOf } from '../shared/stations';
import type { User } from '../types';
import { loadRoles, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { accountSecurityAdminError } from './permissionChanges';
import { canRead } from './policy';

interface SessionFilters {
  userId?: string;
  recent: boolean;
  activeLimit: number;
  activeOffset: number;
  historyLimit: number;
  historyOffset: number;
}

function pageNumber(value: unknown, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : null;
}

export function parseSessionFilters(query: Record<string, unknown>): SessionFilters | null {
  const { userId, recent } = query;
  if (userId !== undefined && (typeof userId !== 'string' || !ENTITY_ID_PATTERN.test(userId))) return null;
  if (recent !== undefined && recent !== '1' && recent !== '0') return null;
  const activeLimit = pageNumber(query.activeLimit, 40, 1, 100);
  const activeOffset = pageNumber(query.activeOffset, 0, 0, 1_000_000);
  const historyLimit = pageNumber(query.historyLimit, 40, 1, 100);
  const historyOffset = pageNumber(query.historyOffset, 0, 0, 1_000_000);
  if (activeLimit === null || activeOffset === null || historyLimit === null || historyOffset === null) return null;
  return { userId: typeof userId === 'string' ? userId : undefined, recent: recent === '1', activeLimit, activeOffset, historyLimit, historyOffset };
}

export function adminSessions(db: NewsroomDatabase, auth: AuthContext, filters: SessionFilters, now = Date.now()): AdminSessions {
  const settings = db.getRow('settings', SINGLETON_ID)?.d;
  const roles = loadRoles(db);
  const departments = departmentsOf(settings);
  const actor = auth.user;
  const bound = !!(actor.stationId || actor.managedStationIds?.length || actor.managedGroupIds?.length);
  const stations = stationScope(stationsOf(settings), actor, stationGroupsOf(settings));

  const visible = (user: User) => {
    if (user.deletedAt || !canRead(auth, 'users', user)) return false;
    if (user.id === actor.id || actor.role === 'SUPER_ADMIN') return true;
    if (user.role === 'SUPER_ADMIN' || user.role === 'ADMIN') return false;
    if (actor.role === 'ADMIN') return true;
    return user.stationId ? stations.has(user.stationId) : !bound;
  };

  const users = new Map<string, User>();
  for (const row of db.listCollection('users')) {
    if (visible(row.d)) users.set(row.id, row.d);
  }
  const generatedAt = new Date(now).toISOString();
  const recentSince = new Date(now - SESSION_RECENT_MINUTES * 60_000).toISOString();
  const signedIn = new Map<string, Omit<AdminActiveSessionUser, 'canRevoke'>>();
  let deviceCount = 0;
  for (const { userId, lastSeenAt } of db.listSessions(generatedAt)) {
    const user = users.get(userId);
    if (!user || user.isActive === false) continue;
    deviceCount += 1;
    const account = signedIn.get(userId);
    if (account) {
      account.devices += 1;
    } else {
      signedIn.set(userId, {
        userId, name: user.fullName, stationId: user.stationId || undefined, devices: 1, lastSeenAt,
        activeNow: lastSeenAt >= recentSince,
      });
    }
  }
  const rows = [...signedIn.values()];
  const active = rows.filter(row => (!filters.userId || row.userId === filters.userId) && (!filters.recent || row.activeNow));
  const historyUserIds = filters.userId ? (users.has(filters.userId) ? [filters.userId] : []) : [...users.keys()];
  const history = db.listSessionAudit(historyUserIds, filters.historyLimit, filters.historyOffset);

  return {
    generatedAt,
    recentWithinMinutes: SESSION_RECENT_MINUTES,
    signedInCount: rows.length,
    activeNowCount: rows.filter(row => row.activeNow).length,
    deviceCount,
    active: {
      total: active.length,
      items: active.slice(filters.activeOffset, filters.activeOffset + filters.activeLimit).map(row => ({
        ...row,
        canRevoke: auth.can('users.suspend_delete') && (row.userId !== actor.id || row.devices > 1) &&
          !accountSecurityAdminError(auth, users.get(row.userId)!, roles, departments),
      })),
    },
    history: {
      total: history.total,
      items: history.items.map(event => {
        const user = users.get(event.userId)!;
        const visibleActor = event.actorId && event.actorId !== user.id && users.has(event.actorId);
        return {
          id: event.id, userId: user.id, name: user.fullName, stationId: user.stationId || undefined,
          action: event.action, at: event.at,
          ...(visibleActor && event.actorName ? { actorName: event.actorName } : {}),
        };
      }),
    },
  };
}
