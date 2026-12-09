import { z } from 'zod';
import { ENTITY_ID_PATTERN, type EntityRow } from '../shared/collections';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { taskRuleDraftRevision } from './taskAutomationDrafts';
import { runTaskEscalationAudit } from './taskAutomationPilotAudit';

const approval = z.strictObject({
  actorId: z.string().regex(ENTITY_ID_PATTERN),
  stationId: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/),
  draftId: z.uuid(),
  ruleVersion: taskRuleDraftRevision,
  expiresAt: z.iso.datetime(),
});
const approvals = new WeakMap<NewsroomDatabase, Readonly<z.infer<typeof approval> & { generation: number; dbId: string }>>();
const maxApprovalMs = 24 * 60 * 60 * 1000;

/** Never called by startup, worker, routes or request payloads; private test opt-in for one live handle. */
export function armCanonicalTaskAuditRehearsal(db: NewsroomDatabase, command: unknown) {
  if (process.env.NODE_ENV !== 'test') throw new Error('Private A03 rehearsal only');
  const parsed = approval.parse(command);
  const remaining = Date.parse(parsed.expiresAt) - Date.now();
  if (!(remaining > 0 && remaining <= maxApprovalMs) || approvals.has(db)) throw new Error('Invalid private A03 approval');
  const bound = Object.freeze({ ...parsed, generation: db.generation, dbId: db.dbId });
  approvals.set(db, bound);
  return () => { if (approvals.get(db) === bound) approvals.delete(db); };
}

/** Run immediately after the exact canonical BLOCKED ledger insert, within the same write transaction. */
export function rehearseCanonicalTaskAuditReceipt(db: NewsroomDatabase, actor: AuthContext, task: EntityRow, stationId: string) {
  const active = approvals.get(db);
  if (!active || process.env.NODE_ENV !== 'test' || active.generation !== db.generation ||
    active.dbId !== db.dbId || active.actorId !== actor.user.id || active.stationId !== stationId ||
    actor.user.stationId !== stationId || Date.parse(active.expiresAt) <= Date.now()) return;
  // The task upsert has just allocated the head revision. Ledger insertion does not allocate another.
  const eventId = db.currentRev();
  const event = db.getTaskBlockedTransition(eventId);
  if (!event || event.taskId !== task.id || event.taskVersion !== task.v ||
    event.actorId !== actor.user.id || event.stationId !== stationId) return;
  // The pilot re-reads the current session, policy, task, exact rule revision and trigger; rejected
  // eligibility is a no-op. A storage exception propagates and rolls back the source together with its audit.
  runTaskEscalationAudit(db, actor, { eventId, draftId: active.draftId, ruleVersion: active.ruleVersion }, 'pilot-audit');
}
