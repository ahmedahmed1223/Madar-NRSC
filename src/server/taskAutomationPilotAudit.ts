import { createHash } from 'node:crypto';
import { z } from 'zod';
import { simulateTaskAutomation } from '../shared/automationSimulation';
import type { User } from '../types';
import { buildAuthContext, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { SyncService } from './sync';
import { readTaskRuleDrafts, taskRuleDraftRevision } from './taskAutomationDrafts';

const commandSchema = z.strictObject({ eventId: z.number().int().positive(), draftId: z.uuid(), ruleVersion: taskRuleDraftRevision });
type PilotCommand = z.infer<typeof commandSchema>;
const action = 'department_escalation_audit';
const receiptSchema = z.strictObject({ receiptId: z.string().regex(/^aud_task_rule_[a-f0-9]{64}$/), recordedAt: z.iso.datetime() });

/**
 * Internal pilot only. Nothing calls this from app bootstrap, an API, a worker or a rule draft.
 * The only opted-in effect is an audit entry for an existing authorized task. No task change,
 * notification, external dispatch or job is created. A draft conveys no execution authority.
 */
export function runTaskEscalationAudit(db: NewsroomDatabase, auth: AuthContext, command: PilotCommand,
  mode: 'dry-run' | 'pilot-audit' = 'dry-run') {
  const input = commandSchema.safeParse(command);
  if (!input.success) return { code: 'INVALID_PILOT_REQUEST' } as const;
  return db.transaction(() => {
    const now = new Date();
    // Native database transactions hold the business writer lock. Hold the exact session
    // too so native PostgreSQL session deletion cannot win after this reauthorization.
    const session = db.getSession(auth.sessionId, mode === 'pilot-audit');
    const user = db.getRow('users', auth.user.id)?.d as User | undefined;
    if (!session || session.userId !== auth.user.id || !(Date.parse(session.expiresAt) > now.getTime()) ||
        !user || user.isActive === false || user.deletedAt || user.stationId !== auth.user.stationId ||
        db.getCredentials(user.id)?.mustChangePassword) return { code: 'FORBIDDEN' } as const;
    const actor = buildAuthContext(db, user, auth.sessionId);
    if (!actor.can('tasks.create_assign') || !moduleAllowed(actor, 'tasks')) return { code: 'FORBIDDEN' } as const;

    const { eventId, draftId, ruleVersion } = input.data;
    // Bind to the stored transition and run as that same authenticated operator.
    const event = db.getTaskBlockedTransition(eventId);
    if (!event || event.actorId !== actor.user.id || !moduleAllowed(actor, 'tasks', event.stationId)) {
      return { code: 'EVENT_UNAVAILABLE' } as const;
    }
    const sync = new SyncService(db, db.dataDir);
    const [task] = sync.collectionReferences(actor, 'tasks', [event.taskId]) ?? [];
    if (!task?.d || task.deleted || task.d.deletedAt || task.v !== event.taskVersion || task.d.stationId !== event.stationId) {
      return { code: 'EVENT_UNAVAILABLE' } as const;
    }

    const rule = readTaskRuleDrafts(db, actor).find(draft => draft.id === draftId)?.versions.find(version => version.revision === ruleVersion);
    if (!rule || rule.createdAt > event.occurredAt || rule.rule.event !== 'task.blocked' ||
        rule.rule.actions.length !== 1 || rule.rule.actions[0] !== 'department_escalation') {
      return { code: 'RULE_NOT_ELIGIBLE' } as const;
    }
    const preview = simulateTaskAutomation(rule.rule, { kind: 'task.blocked', occurredAt: event.occurredAt }, task.d,
      { canSimulateRules: true, canReadTask: true });
    if (preview.status !== 'matched') return { code: 'NO_CURRENT_MATCH' } as const;
    if (mode !== 'pilot-audit') return { outcome: 'would-record' } as const;

    const digest = createHash('sha256').update(JSON.stringify([eventId, draftId, ruleVersion, action])).digest('hex');
    const key = 'task_rule_pilot_receipt:v1:' + digest;
    db.serializeEditLock(key);
    const existing = db.getMeta(key);
    if (existing !== null) {
      const prior = receiptSchema.parse(JSON.parse(existing));
      return { outcome: 'recorded', receiptId: prior.receiptId, replayed: true } as const;
    }

    const receiptId = 'aud_task_rule_' + digest;
    const timestamp = now.toISOString();
    db.writeRow('auditLogs', receiptId, {
      id: receiptId, userId: actor.user.id, userName: actor.user.fullName, userRole: actor.user.role,
      actionType: 'TASK_AUTOMATION_ESCALATION_AUDIT', targetEntity: 'TASK', targetId: task.id,
      stationId: event.stationId, severity: 'INFO', ipAddress: 'unknown', timestamp,
      details: 'رُصد تصعيد داخلي لمهمة متوقفة. لم يُرسل إشعار ولم تتغير المهمة.',
    }, db.positionBounds('auditLogs').min - 1, actor.user.id);
    db.setMeta(key, JSON.stringify({ receiptId, recordedAt: timestamp }));
    return { outcome: 'recorded', receiptId, replayed: false } as const;
  });
}
