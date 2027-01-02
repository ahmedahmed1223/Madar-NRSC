import { currentBusinessActor, type AuthContext } from '../auth';
import type { NewsroomDatabase } from '../db';

/** Revalidate under the settings transaction. A delegated settings permission alone is insufficient. */
export function currentAiSettingsAdmin(db: NewsroomDatabase, initial: AuthContext) {
  const session = db.getSession(initial.sessionId, true);
  if (session?.userId !== initial.user.id || !(Date.parse(session.expiresAt) > Date.now())) return;
  const actor = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId }, true);
  if (!actor?.can('system.settings') || !['ADMIN', 'SUPER_ADMIN'].includes(actor.user.role) ||
    actor.user.stationId !== initial.user.stationId || actor.user.departmentId !== initial.user.departmentId ||
    actor.user.role !== initial.user.role) return;
  return actor;
}
