import { z } from 'zod';
import { TASK_AUTOMATION_PERMISSION, taskAutomationPublicationSchema,
  type TaskAutomationPublication } from '../shared/taskAutomationRuntime';
import type { EditorialTask, User } from '../types';
import { buildAuthContext, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { stationBindingVisible } from './policy';
import { stationsOf } from '../shared/stations';

export const taskAutomationPolicyKey = 'task_automation_publications:v1';
export const taskAutomationPublicationLimit = 40;
const persisted = z.strictObject({
  version: z.int().nonnegative(),
  publications: z.array(taskAutomationPublicationSchema).max(taskAutomationPublicationLimit),
});
export type TaskAutomationPolicy = z.infer<typeof persisted>;
const empty: TaskAutomationPolicy = { version: 0, publications: [] };

export function readTaskAutomationPolicy(db: NewsroomDatabase, hold = false): TaskAutomationPolicy {
  const raw = hold ? db.lockMeta(taskAutomationPolicyKey, '') : db.getMeta(taskAutomationPolicyKey);
  return raw ? persisted.parse(JSON.parse(raw)) : empty;
}

export function writeTaskAutomationPolicy(db: NewsroomDatabase, value: TaskAutomationPolicy) {
  db.setMeta(taskAutomationPolicyKey, JSON.stringify(persisted.parse(value)));
}

export function canPublishTaskAutomation(db: NewsroomDatabase, actor: AuthContext) {
  const settings = db.getRow('settings', 'singleton')?.d;
  const id = actor.user.stationId;
  return Boolean(id && stationsOf(settings).some(station => station.id === id) &&
    actor.can(TASK_AUTOMATION_PERMISSION) && actor.can('tasks.create_assign') &&
    stationBindingVisible(actor, id, settings) && actor.moduleAllowsNewWork?.('tasks', id));
}

export function taskAutomationOwner(db: NewsroomDatabase, publication: TaskAutomationPublication) {
  const row = db.getRow('users', publication.ownerId);
  const user = row?.d as User | undefined;
  if (!user || user.isActive === false || user.deletedAt || user.stationId !== publication.stationId ||
      (user.departmentId ?? null) !== publication.departmentId || db.getCredentials(user.id)?.mustChangePassword) return;
  const actor = buildAuthContext(db, user, 'task-automation-worker');
  if (canPublishTaskAutomation(db, actor) && moduleAllowed(actor, 'tasks', publication.stationId)) return actor;
}

export function taskAutomationPublicationActive(publication: TaskAutomationPublication, now: number) {
  return publication.disabledAt === null && Date.parse(publication.publishedAt) <= now && Date.parse(publication.expiresAt) > now;
}

export function taskAutomationInScope(publication: TaskAutomationPublication, task: EditorialTask) {
  if (task.stationId !== publication.stationId) return false;
  return !publication.departmentId || task.departmentId === publication.departmentId;
}
