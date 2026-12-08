import { stepReceiptDeadline } from '../shared/cardExecution';
import { taskAssigneeId } from '../shared/assignedWork';
import { isStepOpen, stepTypeName, stepTypesOf, type ProductionCard } from '../shared/productionCards';
import { isTaskClosed } from '../shared/taskWorkflow';
import { workReminderEnabled, workReminderInstant } from '../shared/workReminders';
import type { CollectionName } from '../shared/collections';
import type { EditorialTask, User } from '../types';
import { buildAuthContext, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { writeNotification } from './notifications';
import { changeBus } from './sync';
import { canRead } from './policy';

export type WorkReminderCollection = 'tasks' | 'productionCards';
export interface WorkReminder {
  slot: string;
  kind: 'deadline' | 'overdue';
  userId: string;
  fireAt: string;
  enabled: number;
}

const OVERDUE_MINUTES = 15;

function remindersFor(collection: WorkReminderCollection, value: EditorialTask | ProductionCard | null): WorkReminder[] {
  const options = value?.reminderOptions;
  const jobs: WorkReminder[] = [];
  const add = (slot: string, userId: string | undefined, dueAt: string | undefined, enabled: boolean) => {
    const due = workReminderInstant(dueAt);
    if (!userId || !Number.isFinite(due)) return;
    const schedule = (kind: WorkReminder['kind'], delay: number) => jobs.push({ slot, kind, userId, fireAt: new Date(due + delay * 60_000).toISOString(), enabled: Number(enabled) });
    if (options?.leadMinutes != null) schedule('deadline', -options.leadMinutes);
    if (options?.overdue) schedule('overdue', OVERDUE_MINUTES);
  };
  if (value && workReminderEnabled(options)) {
    if (collection === 'tasks') {
      const task = value as EditorialTask;
      add('task', taskAssigneeId(task), task.dueDate, !isTaskClosed(task.status));
    } else {
      const card = value as ProductionCard;
      const open = card.status === 'OPEN';
      add('card', card.ownerId, card.dueAt || card.airAt, open);
      for (const step of card.steps) add(`step:${step.id}`, step.assigneeId, step.dueAt, open && isStepOpen(step));
    }
  }
  if (collection === 'productionCards' && value) {
    const card = value as ProductionCard;
    const supervisor = card.ownerId || card.createdById;
    if (card.status === 'OPEN' && supervisor) {
      for (const step of card.steps) {
        const due = stepReceiptDeadline(step);
        if (Number.isFinite(due)) jobs.push({ slot: `receipt:${step.id}`, kind: 'overdue', userId: supervisor, fireAt: new Date(due).toISOString(), enabled: 1 });
      }
    }
  }
  return jobs;
}

/** Reconcile an opted-in deadline within the same transaction as the task or card write. */
export function updateWorkReminders(db: NewsroomDatabase, collection: WorkReminderCollection, id: string, value: EditorialTask | ProductionCard | null) {
  db.replaceWorkReminders(collection, id, remindersFor(collection, value));
}

export function sendDueWorkReminders(db: NewsroomDatabase, now = new Date()): number {
  const stamp = now.toISOString();
  const sent = db.transaction(() => {
    const jobs = db.dueWorkReminders(stamp);
    if (!jobs.length) return 0;
    const types = stepTypesOf(db.getRow('settings', 'singleton')?.d);
    const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
    const principals = new Map<string, AuthContext | null>();
    const recipient = (id: string) => {
      if (!principals.has(id)) {
        const user = lookup('users', id) as User | undefined;
        // The scheduler evaluates the recipient's current permissions; no interactive session is granted.
        principals.set(id, user && user.isActive !== false && !user.deletedAt ? buildAuthContext(db, user, '') : null);
      }
      return principals.get(id);
    };
    for (const job of jobs) {
      const item = lookup(job.collection, job.entityId);
      const auth = recipient(job.userId);
      // Queued receipts do not authorize disclosure. Recompute the effective slot and
      // check the same record (including station scope) the recipient can open now.
      if (item && !item.deletedAt && auth && canRead(auth, job.collection, item, lookup) &&
          remindersFor(job.collection, item).some(expected => expected.slot === job.slot &&
            expected.kind === job.kind && expected.userId === job.userId && expected.enabled && expected.fireAt <= stamp)) {
        const receipt = job.slot.startsWith('receipt:');
        const stepId = receipt ? job.slot.slice(8) : job.slot.startsWith('step:') ? job.slot.slice(5) : undefined;
        const step = stepId ? (item as ProductionCard).steps.find(candidate => candidate.id === stepId) : undefined;
        const name = step ? `${item.title} — ${step.title || stepTypeName(types, step.type)}` : item.title;
        writeNotification(db, {
          userId: job.userId,
          category: 'assignment-reminder',
          type: 'TASK',
          title: receipt ? 'انتهت مهلة تأكيد استلام التكليف' : job.kind === 'overdue' ? 'تأخر موعد التسليم' : 'تذكير بموعد التسليم',
          urgent: receipt || undefined,
          message: name,
          linkUrl: `/${job.collection === 'tasks' ? 'tasks' : 'cards'}/${encodeURIComponent(job.entityId)}`,
        });
      }
      // Mark sent/suppressed in the same transaction to keep both outcomes idempotent.
      db.markWorkReminderSent(job, stamp);
    }
    return jobs.length;
  });
  if (sent) changeBus.emit('rev', db.currentRev());
  return sent;
}
