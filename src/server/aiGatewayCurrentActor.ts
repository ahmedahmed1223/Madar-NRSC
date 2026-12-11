import { reserveGatewayAttempt, type GatewayAttemptPin } from './aiGatewayAttemptQuota';
import { currentBusinessActor } from './auth';
import type { NewsroomDatabase } from './db';

/** Detached SQLite acceptance seam. The caller is trusted server code, not an
 * HTTP body: the session, issued request pin, clock and limit are internal.
 * This wrapper refuses PostgreSQL; the underlying quota helper is store-agnostic
 * and does not itself enforce an engine restriction. A recorded receipt is not
 * a provider grant or authorization to read content. */
export function reserveAuthenticatedGatewayAttempt(
  db: NewsroomDatabase,
  session: Readonly<{ userId: string; sessionId: string }>,
  pin: GatewayAttemptPin,
  dailyLimit: number,
  now: number,
) {
  if (db.engine !== 'sqlite') return { kind: 'unavailable' } as const;
  return reserveGatewayAttempt(db, pin, currentPin => {
    const databaseId = db.getMeta('db_id');
    if (db.maintenance.paused || !databaseId || databaseId !== currentPin.databaseId ||
        session.userId !== currentPin.actorId) return;
    const stored = db.getSession(session.sessionId);
    const expiry = stored ? Date.parse(stored.expiresAt) : NaN;
    if (stored?.userId !== session.userId || !Number.isFinite(expiry) || expiry <= Date.now()) return;
    const actor = currentBusinessActor(db, session);
    if (!actor || actor.user.id !== currentPin.actorId || actor.user.id !== stored.userId ||
        actor.user.isActive !== true || !db.getCredentials(actor.user.id) ||
        (actor.user.stationId ?? null) !== currentPin.stationId ||
        (actor.user.departmentId ?? null) !== currentPin.departmentId) return;

    const newsroom = currentPin.feature === 'newsroom';
    if (actor.moduleAllowed?.(newsroom ? 'editorialAi' : 'programmeAi', actor.user.stationId) !== true) return;
    const canEdit = newsroom
      ? actor.can('news.create') || actor.can('news.edit_any') || actor.can('news.edit_own')
      : actor.can('episodes.create') || actor.can('episodes.edit');
    if (canEdit) return { pin: currentPin, dailyLimit };
  }, now);
}
