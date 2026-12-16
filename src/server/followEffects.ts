import { ENTITY_ID_PATTERN } from '../shared/collections';
import type { FollowCandidate, FollowInput } from '../shared/followRules';
import { notificationInboxPath } from '../shared/notificationInbox';
import { PERSONAL_TASK_TITLE_LIMIT, type PersonalTaskInput } from '../shared/personalTasks';
import type { EditorialTask } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { writeNotification } from './notifications';
import { canRead } from './policy';
import { SyncService } from './sync';
import { BusinessWriteError } from './postgres/businessCommands';

const rejected = () => new BusinessWriteError(403, 'تعذّر تنفيذ إجراء المتابعة. راجع الصلاحيات وإعدادات المهمة.');
const clip = (title: string, limit: number) => title.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').trimEnd();

/** The caller verifies access to the event and commits its receipt and effect in one transaction. */
export function applyFollowEffect(db: NewsroomDatabase, owner: AuthContext, recipient: AuthContext,
  rule: FollowInput, candidate: FollowCandidate, effectId: string, now: number): void {
  const title = candidate.title.trim();
  const link = notificationInboxPath(candidate.link, () => true);
  if (!ENTITY_ID_PATTERN.test(effectId) || !title || !link || link.length > 4000) throw rejected();
  const target = rule.action === 'task' ? 'tasks' : rule.action === 'personalTask' ? 'personalTasks' : 'notifications';
  // Also respect tombstones: a retry must never recreate a dismissed notification or deleted task.
  if (db.getRow(target, effectId, true)) return;
  if (rule.action === 'notify' || rule.action === 'suggest') {
    writeNotification(db, {
      userId: recipient.user.id, senderId: owner.user.id, category: 'system',
      title: (rule.action === 'suggest' ? 'اقتراح للمراجعة — ' : 'متابعة — ') + rule.name,
      message: title, linkUrl: link, inAppOnly: true, urgent: candidate.urgent,
    }, { id: effectId, createdAt: new Date(now).toISOString() });
    return;
  }

  // Use synchronous sync mutations inside the caller's transaction on both database engines.
  // This runs the normal private-task preparation or team assignment policies and notifications.
  const sync = new SyncService(db, db.dataDir);
  if (rule.action === 'personalTask') {
    const task: PersonalTaskInput = {
      title: clip(title, PERSONAL_TASK_TITLE_LIMIT), notes: link, completed: false, dueAt: null, reminderAt: null,
    };
    const result = sync.apply(owner, [{ c: 'personalTasks', id: effectId, op: 'upsert', d: task }], undefined, false)[0];
    if (!result?.ok) throw rejected();
    return;
  }
  if (rule.action !== 'task') throw rejected();
  const task: EditorialTask = {
    id: effectId, title: clip(title, 240), description: link, status: 'TODO', priority: 'NORMAL',
    assigneeId: recipient.user.id, stationId: rule.stationId || candidate.stationId || undefined,
  };
  if (!canRead(recipient, 'tasks', task, (c, id) => db.getRow(c, id)?.d)) throw rejected();
  const result = sync.apply(owner, [{ c: 'tasks', id: effectId, op: 'upsert', d: task }], undefined, false)[0];
  if (!result?.ok) throw rejected();
}
