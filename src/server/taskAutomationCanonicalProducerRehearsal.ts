import { z } from 'zod';
import { ENTITY_ID_PATTERN, type EntityRow } from '../shared/collections';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { taskRuleDraftRevision } from './taskAutomationDrafts';
import { createTaskAutomationInternalWorker } from './taskAutomationInternalWorker';

const targetSchema = z.strictObject({
  event: z.literal('task.blocked'),
  taskId: z.string().regex(ENTITY_ID_PATTERN).refine(id => id !== '.' && id !== '..'),
  actorId: z.string().regex(ENTITY_ID_PATTERN),
  stationId: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  draftId: z.uuid(),
  ruleVersion: taskRuleDraftRevision,
});
type Options = NonNullable<Parameters<typeof createTaskAutomationInternalWorker>[1]>;
type Mount = {
  target: z.infer<typeof targetSchema>;
  worker: ReturnType<typeof createTaskAutomationInternalWorker>;
  generation: number;
  dbId: string;
};
const mounts = new WeakMap<NewsroomDatabase, Mount>();

/** Private, one exact task and trigger, explicitly armed on one disposable test writer. */
export function armCanonicalTaskOutboxRehearsal(db: NewsroomDatabase, input: unknown, options: Options) {
  if (process.env.NODE_ENV !== 'test' || mounts.has(db)) throw Error('Private A06 rehearsal unavailable');
  const mount = {
    target: targetSchema.parse(input),
    worker: createTaskAutomationInternalWorker(db, options),
    generation: db.generation,
    dbId: db.dbId,
  };
  mounts.set(db, mount);
  return () => { if (mounts.get(db) === mount) mounts.delete(db); };
}

/** Called only after the authenticated canonical ledger insert and in its source transaction. */
export function rehearseCanonicalTaskOutbox(
  db: NewsroomDatabase, auth: AuthContext, row: EntityRow, stationId: string,
): boolean {
  if (process.env.NODE_ENV !== 'test') return false;
  const mount = mounts.get(db);
  if (!mount || db.generation !== mount.generation || db.dbId !== mount.dbId) return false;
  const { target } = mount;
  if (row.id !== target.taskId || auth.user.id !== target.actorId ||
    stationId !== target.stationId || auth.user.stationId !== stationId) return false;

  // Never accept an event ID from the request; bind the head to the exact canonical transition.
  const eventId = db.currentRev();
  const event = db.getTaskBlockedTransition(eventId);
  if (!event || event.taskId !== row.id || event.taskVersion !== row.v ||
    event.actorId !== auth.user.id || event.stationId !== stationId) throw Error('A06 source unavailable');
  const result = mount.worker.stage({ userId: auth.user.id, sessionId: auth.sessionId }, {
    eventId, draftId: target.draftId, ruleVersion: target.ruleVersion,
  });
  // A failed admission must not leave an orphan source event in this opt-in rehearsal.
  if (!('state' in result) || result.state !== 'pending') throw Error('A06 source unavailable');
  return true;
}
