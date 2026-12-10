import { createHmac, timingSafeEqual } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { z } from 'zod';
import { currentBusinessActor } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { taskRuleDraftRevision } from './taskAutomationDrafts';
import { readTaskEscalationAuditReceipt } from './taskAutomationPilotAudit';
import { createTaskAutomationSourceDispatch } from './taskAutomationSourceDispatch';

const pointerPrefix = 'task_rule_internal_drain:v1:';
const maxPointers = 16;
const maxManifestBytes = 4096;
const maxApprovalMs = 24 * 60 * 60 * 1000;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const commandSchema = z.strictObject({
  eventId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), draftId: z.uuid(), ruleVersion: taskRuleDraftRevision,
});
const approvalSchema = z.strictObject({
  approvalId: z.uuid(), dbId: z.uuid(), actorId: id, stationId: id,
  draftId: z.uuid(), ruleVersion: taskRuleDraftRevision, expiresAt: z.iso.datetime(), mode: z.literal('internal-audit'),
});
const envelope = z.strictObject({ body: z.string().max(maxManifestBytes), mac: z.string().regex(/^[a-f0-9]{64}$/) });
const pointers = z.array(commandSchema).max(maxPointers);
type Command = z.infer<typeof commandSchema>;
type Approval = z.infer<typeof approvalSchema>;
type Actor = Parameters<typeof currentBusinessActor>[1];
type Options = {
  /** Held outside the DB and backups. The operator must rotate the witness on restore/clone. */
  independentEpoch: string;
  proofKey: string;
  expectedGeneration: number;
  expectedDirectory: string;
  isCurrentWorkspace: (db: NewsroomDatabase) => boolean;
  readApproval: () => unknown;
};
const disabled = { code: 'DISABLED' } as const;
const unavailable = { code: 'UNAVAILABLE' } as const;
const sameCommand = (a: Command, b: Command) =>
  a.eventId === b.eventId && a.draftId === b.draftId && a.ruleVersion === b.ruleVersion;

function insideTransaction(db: NewsroomDatabase) {
  let outside = false;
  db.afterCommit(() => { outside = true; });
  return !outside;
}

/** Unmounted, test-only first internal worker. No timer, provider, API, or settings switch. */
export function createTaskAutomationInternalWorker(db: NewsroomDatabase, options?: Options) {
  const identity = options ? Object.freeze({ ...options }) : undefined;
  const configurationValid = !!identity && z.uuid().safeParse(identity.independentEpoch).success &&
    /^[a-f0-9]{64}$/.test(identity.proofKey) && Number.isInteger(identity.expectedGeneration);
  function current() {
    if (!identity || !configurationValid || process.env.NODE_ENV !== 'test' || db.generation !== identity.expectedGeneration)
      return false;
    try { return realpathSync(db.dataDir) === identity.expectedDirectory && identity.isCurrentWorkspace(db); }
    catch { return false; }
  }
  function active() {
    if (!current()) return undefined;
    const checked = approvalSchema.safeParse(identity!.readApproval());
    if (!checked.success || checked.data.dbId !== db.getMeta('db_id')) return undefined;
    const remaining = Date.parse(checked.data.expiresAt) - Date.now();
    return remaining > 0 && remaining <= maxApprovalMs ? checked.data : undefined;
  }
  function authorized(actor: Actor, approved: Approval) {
    if (actor.userId !== approved.actorId) return false;
    const principal = currentBusinessActor(db, actor, true);
    return !!principal && principal.user.stationId === approved.stationId &&
      principal.can('tasks.create_assign') && moduleAllowed(principal, 'tasks') && moduleAllowed(principal, 'tasks', approved.stationId);
  }
  function mac(data: string) {
    return createHmac('sha256', Buffer.from(identity!.proofKey, 'hex')).update(data).digest('hex');
  }
  function queueKey(approved: Approval) {
    return pointerPrefix + mac(JSON.stringify(['queue', identity!.independentEpoch, identity!.expectedDirectory, db.engine,
      db.postgresSchema ?? '', approved.approvalId, approved.dbId, approved.actorId, approved.stationId,
      approved.draftId, approved.ruleVersion, approved.expiresAt]));
  }
  function read(key: string, raw: string | null) {
    if (raw === null || raw === 'null') return [];
    if (Buffer.byteLength(raw) > maxManifestBytes) throw Error('Invalid internal pointer manifest');
    const parsed = envelope.parse(JSON.parse(raw));
    const digest = mac(JSON.stringify([key, parsed.body]));
    if (!timingSafeEqual(Buffer.from(digest, 'hex'), Buffer.from(parsed.mac, 'hex')))
      throw Error('Invalid internal pointer manifest authentication');
    const entries = pointers.parse(JSON.parse(parsed.body));
    if (new Set(entries.map(e => e.eventId)).size !== entries.length) throw Error('Invalid internal pointers');
    return entries;
  }
  function write(key: string, entries: Command[]) {
    const body = JSON.stringify(entries);
    db.setMeta(key, JSON.stringify({ body, mac: mac(JSON.stringify([key, body])) }));
  }
  function source(approved: Approval, key: string) {
    return createTaskAutomationSourceDispatch(db, () => {
      const latest = active();
      return latest && queueKey(latest) === key ? approved : undefined;
    });
  }
  return {
    /** The caller must stage only after the real canonical transition in its source write transaction. */
    stage(actor: Actor, value: unknown) {
      const approved = active();
      if (!approved) return disabled;
      if (!insideTransaction(db)) return { code: 'SOURCE_TRANSACTION_REQUIRED' } as const;
      if (!authorized(actor, approved)) return unavailable;
      const parsed = commandSchema.safeParse(value);
      if (!parsed.success) return { code: 'INVALID_COMMAND' } as const;
      const command = parsed.data;
      if (command.draftId !== approved.draftId || command.ruleVersion !== approved.ruleVersion) return unavailable;
      const key = queueKey(approved);
      return db.transaction(() => {
        const latest = active();
        if (!latest || queueKey(latest) !== key || !authorized(actor, approved)) return unavailable;
        const entries = read(key, db.lockMeta(key, 'null'));
        const duplicate = entries.some(existing => sameCommand(existing, command));
        if (!duplicate && entries.length >= maxPointers) return { code: 'CAPACITY' } as const;
        const result = source(approved, key).stage(actor, command);
        if ('state' in result && result.state === 'pending' && !duplicate) write(key, [...entries, command]);
        return result;
      });
    },
    /** The audit commits first. A failed queue acknowledgement leaves the pointer for safe replay. */
    drainOne(actor: Actor) {
      try {
        const approved = active();
        if (!approved) return disabled;
        if (insideTransaction(db) || !authorized(actor, approved)) return unavailable;
        const key = queueKey(approved);
        const [command] = read(key, db.getMeta(key));
        if (!command) return { state: 'idle' } as const;
        const result = source(approved, key).dispatch(actor, command);
        if (!('state' in result) || result.state !== 'recorded') return unavailable;
        return db.transaction(() => {
          const canAcknowledge = () => {
            const latest = active();
            if (!latest || queueKey(latest) !== key || actor.userId !== latest.actorId) return false;
            const session = db.getSession(actor.sessionId, true);
            if (!session || session.userId !== actor.userId) return false;
            const expiresAt = Date.parse(session.expiresAt);
            return Number.isFinite(expiresAt) && expiresAt > Date.now() && authorized(actor, latest);
          };
          if (!canAcknowledge()) return unavailable;
          const pending = read(key, db.lockMeta(key));
          // A waiting pointer lock does not extend the separate approval or actor's authority.
          if (!canAcknowledge()) return unavailable;
          if (!pending.some(item => sameCommand(item, command))) {
            // Another worker acknowledged this pointer. Do not signal an empty
            // queue while other work is still pending, or dispatch twice in one drain.
            return pending.length ? { state: 'contended' } as const : { state: 'idle' } as const;
          }
          const event = db.getTaskBlockedTransition(command.eventId);
          if (!event || event.actorId !== approved.actorId || event.stationId !== approved.stationId ||
            readTaskEscalationAuditReceipt(db, command, event) !== result.receiptId) return unavailable;
          write(key, pending.filter(item => !sameCommand(item, command)));
          // If the independent witness changes while saving the pointer, keep the
          // durable work pending. Returning a denial here would commit the write.
          if (!canAcknowledge()) throw Error('Task rule approval no longer current at acknowledgement');
          return result;
        });
      } catch { return unavailable; }
    },
  };
}
