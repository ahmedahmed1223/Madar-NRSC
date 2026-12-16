import { createHash } from 'node:crypto';
import { z } from 'zod';
import { simulateTaskAutomation } from '../shared/automationSimulation';
import { ENTITY_ID_PATTERN, type CollectionName, type EntityRow } from '../shared/collections';
import { departmentsOf } from '../shared/departments';
import { taskAutomationExecutionResult, type TaskAutomationExecutionResult, type TaskAutomationPublication } from '../shared/taskAutomationRuntime';
import { workReminderInstant } from '../shared/workReminders';
import type { EditorialTask, User } from '../types';
import { buildAuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { writeNotification } from './notifications';
import { reviewedTaskPlan, reviewedTaskRunsEnabled } from './taskAutomationReviewedRun';
import { canRead } from './policy';
import { isTaskEscalationRecipient, taskEscalationContext } from './taskEscalation';
import {
  readTaskAutomationPolicy, taskAutomationInScope, taskAutomationOwner, taskAutomationPublicationActive,
} from './taskAutomationRuntimePolicy';

const historyPrefix = 'task_automation_runtime_history:v1:';
export const taskAutomationReceiptPrefix = 'task_automation_runtime_receipt:v1:';
const pendingPrefix = 'task_automation_runtime_pending:v1:';
const ownerPendingPrefix = 'task_automation_runtime_owner:v1:';
const oldestVisibleJobs = 128;
const historyLength = 100;
const attemptLimit = 3;
const day = 24 * 60 * 60 * 1000;
const id = z.string().regex(ENTITY_ID_PATTERN);
const event = z.enum(['task.blocked', 'task.deadline_passed']);
const baseJob = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{64}$/), publicationId: z.uuid(),
  draftId: z.uuid(), ruleRevision: z.int().positive(), ownerId: id, taskId: id,
  stationId: id, targetDepartmentId: id.nullable().optional(), occurredAt: z.iso.datetime(), event,
  taskVersion: z.int().positive().optional(), sourceEventId: z.int().positive().optional(), dueDate: z.string().max(70).optional(),
  attempts: z.int().nonnegative().max(attemptLimit), nextAttemptAt: z.iso.datetime(),
  completedSteps: z.int().min(0).max(2).optional(), delivered: z.int().nonnegative().optional(),
});
const history = baseJob.extend({ completedAt: z.iso.datetime(), result: taskAutomationExecutionResult, notifications: z.int().nonnegative() });
const historySchema = z.array(history).max(historyLength);
type Job = z.infer<typeof baseJob>;
type JobSource = Pick<Job, 'event' | 'occurredAt' | 'taskVersion' | 'sourceEventId' | 'dueDate'>;
const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');

// Correlate retries and the eventual outcome without exposing task text, recipients or errors.
function auditAction(job: Job) {
  const key = job.id + ':' + ((job.completedSteps ?? 0) + 1);
  return 'القاعدة ' + job.draftId + ' · الإصدار ' + job.ruleRevision + ' · الطلب ' + job.publicationId +
    ' · المحطة ' + job.stationId + (job.targetDepartmentId ? ' · القسم ' + job.targetDepartmentId : '') +
    ' · المهمة ' + job.taskId + ' · الإجراء ' + key;
}

function pendingKey(job: Job, prefix = pendingPrefix) {
  // A stale read of the previous step cannot claim its successor, even on the same clock tick.
  return prefix + job.nextAttemptAt + ':' + job.id + (job.completedSteps ? ':' + job.completedSteps : '');
}

const pendingForOwner = (ownerId: string) => ownerPendingPrefix + hash(ownerId) + ':';
const historyForOwner = (ownerId: string) => historyPrefix + hash(ownerId);

function readHistory(db: NewsroomDatabase, ownerId: string, hold = false) {
  const key = historyForOwner(ownerId);
  const raw = hold ? db.lockMeta(key, '[]') : db.getMeta(key);
  return historySchema.parse(JSON.parse(raw ?? '[]'));
}

function readPending(db: NewsroomDatabase, limit: number, prefix = pendingPrefix) {
  return db.listMetadataWithPrefix(prefix, limit).map(row => baseJob.parse(JSON.parse(row.value)));
}

function schedule(db: NewsroomDatabase, job: Job) {
  const payload = JSON.stringify(baseJob.parse(job));
  db.setMeta(pendingKey(job), payload);
  db.setMeta(pendingKey(job, pendingForOwner(job.ownerId)), payload);
}

function removePending(db: NewsroomDatabase, job: Job) {
  db.deleteMeta(pendingKey(job));
  db.deleteMeta(pendingKey(job, pendingForOwner(job.ownerId)));
}

function reschedule(db: NewsroomDatabase, job: Job, next: Job) {
  removePending(db, job);
  schedule(db, next);
  db.setMeta(taskAutomationReceiptPrefix + job.id, JSON.stringify({ pending: pendingKey(next) }));
}

export function readTaskAutomationRuns(db: NewsroomDatabase, ownerId: string) {
  const visible = ({ ownerId: owner, ...job }: Job) => job;
  return {
    pending: readPending(db, oldestVisibleJobs, pendingForOwner(ownerId)).filter(job => job.ownerId === ownerId).map(visible),
    recent: readHistory(db, ownerId).filter(job => job.ownerId === ownerId).map(({ ownerId: owner, ...job }) => job).reverse(),
  };
}

function ruleJobs(db: NewsroomDatabase, task: EditorialTask, publications: readonly TaskAutomationPublication[], source: JobSource) {
  const occurred = Date.parse(source.occurredAt);
  return publications.flatMap(publication => {
    if (publication.reviewed || publication.rule.event !== source.event || !taskAutomationPublicationActive(publication, occurred) ||
        !taskAutomationInScope(publication, task)) return [];
    const match = simulateTaskAutomation(publication.rule, { kind: source.event, occurredAt: source.occurredAt }, task,
      { canSimulateRules: true, canReadTask: true });
    if (match.status !== 'matched') return [];
    const jobId = hash([db.dbId, publication.id, publication.draftId, publication.revision,
      task.id, source.event, source.sourceEventId ?? source.dueDate]);
    return [{
      id: jobId, publicationId: publication.id, draftId: publication.draftId, ruleRevision: publication.revision,
      ownerId: publication.ownerId, taskId: task.id, stationId: publication.stationId, ...source,
      attempts: 0, nextAttemptAt: source.occurredAt,
    }];
  });
}

function enqueue(db: NewsroomDatabase, jobs: Job[]) {
  if (!jobs.length) return;
  // Canonical task writes and this deterministic queue write share the writer transaction.
  for (const job of jobs) {
    const key = taskAutomationReceiptPrefix + job.id;
    if (db.getMeta(key) || db.lockMeta(key, '{"state":"pending"}') !== '{"state":"pending"}') continue;
    // A pending receipt points to its exact queue entry, even after rescheduling.
    const pending = pendingKey(job);
    schedule(db, job);
    db.setMeta(key, JSON.stringify({ pending }));
  }
}

// Called in the explicit approval transaction only. Recurring scans must never enqueue these grants.
export function enqueueReviewedTaskRun(db: NewsroomDatabase, task: EditorialTask, publication: TaskAutomationPublication) {
  const target = publication.reviewed;
  if (target?.stage !== 'approved' || !target.targetStationId || target.targetStationId !== task.stationId ||
      !reviewedTaskRunsEnabled() || !task.dueDate || target.taskId !== task.id) throw Error('Invalid reviewed task');
  enqueue(db, [{
    id: hash([db.dbId, publication.id, target.cursor]), publicationId: publication.id,
    draftId: publication.draftId, ruleRevision: publication.revision, ownerId: publication.ownerId,
    taskId: task.id, stationId: target.targetStationId, targetDepartmentId: target.targetDepartmentId, taskVersion: target.taskVersion,
    completedSteps: 0, delivered: 0,
    event: 'task.deadline_passed', occurredAt: publication.publishedAt, dueDate: task.dueDate,
    attempts: 0, nextAttemptAt: publication.publishedAt,
  }]);
}

export function taskHasPublishedBlockedAutomation(db: NewsroomDatabase, row: EntityRow, now: number) {
  const task = row.d as EditorialTask;
  return readTaskAutomationPolicy(db).publications.some(publication => publication.rule.event === 'task.blocked' &&
    taskAutomationPublicationActive(publication, now) && taskAutomationInScope(publication, task));
}

export function enqueueBlockedTaskAutomation(db: NewsroomDatabase, row: EntityRow, eventId: number, occurredAt: string) {
  enqueue(db, ruleJobs(db, row.d as EditorialTask, readTaskAutomationPolicy(db).publications,
    { event: 'task.blocked', occurredAt, taskVersion: row.v, sourceEventId: eventId }));
}

export function enqueueDueTaskAutomation(db: NewsroomDatabase, task: EditorialTask,
  publications: readonly TaskAutomationPublication[], now: Date) {
  if (!task.dueDate || !Number.isFinite(workReminderInstant(task.dueDate)) || workReminderInstant(task.dueDate) > now.getTime()) return;
  const eligible = publications.filter(publication => workReminderInstant(task.dueDate!) >= Date.parse(publication.publishedAt));
  enqueue(db, ruleJobs(db, task, eligible, { event: 'task.deadline_passed', occurredAt: now.toISOString(), dueDate: task.dueDate }));
}

function dispatchOutcome(db: NewsroomDatabase, job: Job, publications: readonly TaskAutomationPublication[], now: Date) {
  const result = (kind: TaskAutomationExecutionResult, notifications = 0, step?: { completed: number; more: boolean }) =>
    ({ result: kind, notifications, step });
  const publication = publications.find(item => item.id === job.publicationId && item.draftId === job.draftId &&
    item.revision === job.ruleRevision && item.ownerId === job.ownerId);
  if (!publication || !taskAutomationPublicationActive(publication, now.getTime())) return result('disabled');
  if (publication.reviewed && (!reviewedTaskRunsEnabled() || publication.reviewed.stage !== 'approved' ||
      publication.reviewed.targetStationId !== job.stationId ||
      publication.reviewed.targetDepartmentId !== job.targetDepartmentId)) return result('disabled');
  const actor = taskAutomationOwner(db, publication);
  if (!actor) return result('disabled');
  const row = db.getRow('tasks', job.taskId);
  const task = row?.d as (EditorialTask & { deletedAt?: string }) | undefined;
  const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
  if (!row || !task || row.deleted || task.deletedAt || task.stationId !== job.stationId || !taskAutomationInScope(publication, task) ||
      !canRead(actor, 'tasks', task, lookup)) return result('outdated-task');
  if (job.event === 'task.blocked') {
    // Jobs are written within the source transaction. The bounded ledger can trim its copy before delivery.
    const canonical = job.sourceEventId ? db.getTaskBlockedTransition(job.sourceEventId) : undefined;
    if (job.taskVersion !== row.v || (canonical && (canonical.taskId !== task.id || canonical.stationId !== job.stationId ||
        canonical.taskVersion !== row.v || canonical.occurredAt !== job.occurredAt))) {
      return result('outdated-task');
    }
  } else if (task.dueDate !== job.dueDate) {
    return result('outdated-task');
  }
  const target = publication.reviewed;
  if (target && (target.taskVersion !== row.v || job.taskVersion !== row.v || target.taskId !== task.id ||
    job.event !== 'task.deadline_passed' || job.id !== hash([db.dbId, publication.id, target.cursor]))) return result('outdated-task');
  const match = target
    ? reviewedTaskPlan(db, actor, publication.draftId, publication.revision, target, now, false, publication)?.match
    : simulateTaskAutomation(publication.rule, { kind: job.event, occurredAt: job.occurredAt }, task,
      { canSimulateRules: true, canReadTask: true });
  if (match?.status !== 'matched') return result('rule-not-matched');

  const users = db.listCollection('users').map(row => row.d as User)
    .filter(user => user.stationId === job.stationId && user.isActive !== false && !user.deletedAt);
  const selected = new Set<string>();
  const departments = departmentsOf(db.getRow('settings', 'singleton')?.d);
  const index = job.completedSteps ?? 0;
  const effects = target ? match.effects.slice(index, index + 1) : match.effects;
  if (!effects.length) return result('rule-not-matched');
  for (const effect of effects) {
    if (effect.kind === 'request_approval') return result('rule-not-matched');
    if (effect.kind === 'assignee_reminder') selected.add(effect.assigneeId);
    else {
      const escalation = taskEscalationContext(task, departments, userId => users.find(user => user.id === userId));
      for (const user of users) if (isTaskEscalationRecipient(user, escalation)) selected.add(user.id);
    }
  }
  let notifications = 0;
  let priorNotifications = 0;
  for (const recipient of users) {
    if (!selected.has(recipient.id)) continue;
    const reader = buildAuthContext(db, recipient, 'task-automation-recipient');
    if (!moduleAllowed(reader, 'tasks', job.stationId) || !canRead(reader, 'tasks', task, lookup)) continue;
    const id = 'task-rule-' + hash([db.dbId, task.id, job.sourceEventId ?? job.dueDate, job.event, recipient.id]).slice(0, 48);
    // The notice is shared by equivalent rules on the same authoritative event.
    if (db.getRow('notifications', id, true)) { priorNotifications++; continue; }
    writeNotification(db, {
      userId: recipient.id, category: 'assignment-reminder', type: 'TASK', inAppOnly: true,
      title: job.event === 'task.blocked' ? 'متابعة مهمة متعثّرة' : 'متابعة موعد مهمة',
      message: task.title, linkUrl: '/tasks/' + encodeURIComponent(task.id),
    }, { id, createdAt: now.toISOString() });
    notifications++;
  }
  if (!notifications && !priorNotifications) return result('recipient-unavailable');
  const total = (job.delivered ?? 0) + notifications;
  const step = target ? { completed: index + 1, more: index + 1 < match.effects.length } : undefined;
  if (step) {
    recordAuditEntry(db, actor.user, 'TASK_AUTOMATION_STEP', 'TASK_AUTOMATION', publication.id, 'INFO',
      auditAction(job) + ' · الخطوة ' + step.completed +
      ' · ' + effects[0].kind + ' · إشعارات جديدة ' + notifications);
  }
  if (total && !step?.more) {
    recordAuditEntry(db, actor.user, 'TASK_AUTOMATION_EXECUTED', 'TASK', task.id, 'INFO',
      auditAction(job) + ' · completed · عدد التنبيهات ' + total);
  }
  return result(total ? 'completed' : 'already-delivered', notifications, step);
}

function finish(db: NewsroomDatabase, job: Job, result: TaskAutomationExecutionResult, notifications: number, now: Date, next = job) {
  removePending(db, job);
  if (job.completedSteps !== undefined && result !== 'completed') {
    recordAuditEntry(db, null, 'TASK_AUTOMATION_STOPPED', 'TASK_AUTOMATION', job.publicationId,
      result === 'already-delivered' ? 'INFO' : 'WARNING',
      auditAction(job) + ' · خطوات مكتملة ' + next.completedSteps +
      ' · الإشعارات ' + notifications + ' · ' + result);
  }
  // Pending counts prior failed attempts. History includes the terminal attempt itself.
  const completed = { ...next, attempts: job.attempts + 1, result, notifications, completedAt: now.toISOString() };
  const recent = [...readHistory(db, job.ownerId, true), completed].slice(-historyLength);
  db.setMeta(historyForOwner(job.ownerId), JSON.stringify(historySchema.parse(recent)));
  db.setMeta(taskAutomationReceiptPrefix + job.id, JSON.stringify({
    expiresAt: new Date(now.getTime() + 32 * day).toISOString(), result,
  }));
}

/** Resume durable pending jobs in bounded batches. An effect and its acknowledgement commit together. */
export function drainTaskAutomation(db: NewsroomDatabase, now = new Date(), maxJobs = 8) {
  const eligible = readPending(db, maxJobs).filter(job => Date.parse(job.nextAttemptAt) <= now.getTime());
  let sent = 0;
  for (const item of eligible) {
    try {
      sent += db.transaction(() => {
        const receipt = db.lockMeta(taskAutomationReceiptPrefix + item.id);
        if (receipt !== JSON.stringify({ pending: pendingKey(item) })) return 0;
        const outcome = dispatchOutcome(db, item, readTaskAutomationPolicy(db, true).publications, now);
        // Commit one reviewed effect and its cursor together. A later tick revalidates every grant.
        const delivered = (item.delivered ?? 0) + outcome.notifications;
        const next = outcome.step ? { ...item, completedSteps: outcome.step.completed, delivered } : item;
        if (outcome.step?.more) reschedule(db, item, { ...next, nextAttemptAt: now.toISOString() });
        else finish(db, item, outcome.result, delivered, now, next);
        return outcome.notifications;
      });
    } catch {
      db.transaction(() => {
        const key = taskAutomationReceiptPrefix + item.id;
        if (db.lockMeta(key) !== JSON.stringify({ pending: pendingKey(item) })) return;
        if (item.attempts + 1 >= attemptLimit) finish(db, item, 'retry-limit', item.delivered ?? 0, now);
        else {
          const next = { ...item, attempts: item.attempts + 1,
            nextAttemptAt: new Date(now.getTime() + (item.attempts + 1) * 60_000).toISOString() };
          reschedule(db, item, next);
          if (item.completedSteps !== undefined) {
            recordAuditEntry(db, null, 'TASK_AUTOMATION_RETRY', 'TASK_AUTOMATION', item.publicationId, 'WARNING',
              auditAction(item) + ' · تعذّر حفظ المحاولة ' + next.attempts + ' · إعادة الفحص ' + next.nextAttemptAt);
          }
        }
      });
    }
  }
  return sent;
}
