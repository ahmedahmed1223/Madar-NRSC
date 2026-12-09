import { ENTITY_ID_PATTERN } from '../shared/collections';
import { answerEditorialDrafts } from './assistantEditorialDrafts';
import { currentBusinessActor } from './auth';
import type { NewsroomDatabase } from './db';

export type LocalDraftSource = Readonly<{ databaseId: string; id: string; revision: number }>;
const unavailable = { kind: 'unavailable' } as const;

/** Detached no-egress citation gate. The classifier is trusted synchronous
 * server policy for this exact revision; wire only reviewed, local code and
 * never bind to request parameters. This contract does not sandbox callbacks.
 * Re-run before preview/apply. This is not a provider/send/save grant. */
export function authorizeGatewayLocalDraftSource(
  db: NewsroomDatabase,
  session: Readonly<{ userId: string; sessionId: string }>,
  input: LocalDraftSource,
  classify: (pin: LocalDraftSource) => 'local-only' | 'external' | undefined,
) {
  if (db.engine !== 'sqlite' || typeof input.id !== 'string' ||
      !ENTITY_ID_PATTERN.test(input.id) || input.id === '.' || input.id === '..' ||
      !Number.isSafeInteger(input.revision)) return unavailable;
  const pin = Object.freeze({ databaseId: input.databaseId, id: input.id, revision: input.revision });
  try {
    return db.transaction(() => {
      const databaseId = db.getMeta('db_id');
      if (db.maintenance.paused || !databaseId || databaseId !== pin.databaseId) return unavailable;
      const activeSession = db.getSession(session.sessionId);
      const expiresAt = activeSession ? Date.parse(activeSession.expiresAt) : NaN;
      if (activeSession?.userId !== session.userId || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return unavailable;
      const actor = currentBusinessActor(db, session);
      if (!actor || actor.user.isActive !== true || !db.getCredentials(actor.user.id)) return unavailable;
      const row = db.getRow('news', pin.id);
      if (row?.v !== pin.revision || typeof row.d?.stationId !== 'string' ||
          row.d.stationId !== actor.user.stationId ||
          actor.moduleAllowed?.('news', row.d.stationId) !== true) return unavailable;
      const authorized = answerEditorialDrafts(db, actor, 'editorial-draft-summary', pin.id, undefined);
      if (!('sources' in authorized) ||
          !authorized.sources?.some(source => source.id === pin.id && source.revision === pin.revision) ||
          classify(pin) !== 'local-only') return unavailable;
      return { kind: 'authorized-local-only', source: pin } as const;
    });
  } catch {
    return unavailable;
  }
}
