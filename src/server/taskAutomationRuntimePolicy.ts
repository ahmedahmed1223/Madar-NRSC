import { z } from 'zod';
import { TASK_AUTOMATION_PERMISSION, taskAutomationPublicationsSchema,
  type TaskAutomationPublication } from '../shared/taskAutomationRuntime';
import type { EditorialTask, User } from '../types';
import { buildAuthContext, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { stationBindingVisible } from './policy';
import { stationGroupsOf, stationsOf } from '../shared/stations';
import { departmentsAtStation, departmentsLedBy, departmentsOf } from '../shared/departments';

export const taskAutomationPolicyKey = 'task_automation_publications:v1';
const persisted = z.strictObject({
  version: z.int().nonnegative(),
  publications: taskAutomationPublicationsSchema,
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

export function taskAutomationActor(db: NewsroomDatabase, userId: string) {
  const row = db.getRow('users', userId);
  const user = row?.d as User | undefined;
  if (!user || user.id !== userId || user.isActive === false || user.deletedAt || db.getCredentials(user.id)?.mustChangePassword) return;
  const actor = buildAuthContext(db, user, 'task-automation-worker');
  if (canPublishTaskAutomation(db, actor) && moduleAllowed(actor, 'tasks', user.stationId)) return actor;
}

export function taskAutomationOwner(db: NewsroomDatabase, publication: TaskAutomationPublication) {
  const actor = taskAutomationActor(db, publication.ownerId);
  if (actor && actor.user.stationId === publication.stationId &&
    (actor.user.departmentId ?? null) === publication.departmentId) return actor;
}

// A cooperation link permits visibility, not delegation of notification delivery.
export function canActAtTaskStation(db: NewsroomDatabase, actor: AuthContext, task: EditorialTask) {
  const station = task.stationId;
  const user = actor.user;
  if (!station ||
      !actor.moduleAllowsNewWork?.('tasks', station) || !moduleAllowed(actor, 'tasks', station)) return false;
  const settings = db.getRow('settings', 'singleton')?.d;
  if (!stationsOf(settings).some(row => row.id === station) || !stationBindingVisible(actor, station, settings)) return false;
  // A station grant alone cannot move an operator into another department.
  const active = departmentsAtStation(station, departmentsOf(settings));
  if (task.departmentId && !active.some(row => row.id === task.departmentId)) return false;
  if (user.departmentId && user.departmentId !== task.departmentId &&
      !departmentsLedBy(user.id, active).some(row => row.id === task.departmentId)) return false;
  return station === user.stationId || user.managedStationIds?.includes(station) === true ||
    stationGroupsOf(settings).some(group => user.managedGroupIds?.includes(group.id) && group.stationIds.includes(station));
}

export function taskAutomationPublicationActive(publication: TaskAutomationPublication, now: number) {
  return publication.disabledAt === null && Date.parse(publication.publishedAt) <= now && Date.parse(publication.expiresAt) > now;
}

export function taskAutomationInScope(publication: TaskAutomationPublication, task: EditorialTask) {
  if (task.stationId !== (publication.reviewed?.targetStationId ?? publication.stationId)) return false;
  if (publication.reviewed?.targetDepartmentId !== undefined) {
    return publication.reviewed.targetDepartmentId === (task.departmentId ?? null);
  }
  return !publication.departmentId || task.departmentId === publication.departmentId;
}
