import type { AuthContext } from './auth';
import { buildAuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { canRead, stationBindingVisible } from './policy';
import { writeNotification } from './notifications';
import { moduleAllowed } from './moduleAccess';
import { departmentHead, departmentsOf, departmentWorkScope, findDepartmentId } from '../shared/departments';
import { taskAssigneeId, assignedWorkOnly } from '../shared/assignedWork';
import { isRequestClosed } from '../shared/production';
import { storyTiming } from '../shared/bulletins';
import type { SettingsWorkImpact } from '../shared/settingsWorkImpact';
import type { CollectionName } from '../shared/collections';
import type { SystemSettings } from '../types';

/** Count across all pages. Never send work records or assignee identities to the settings UI. */
export function settingsWorkImpact(db: NewsroomDatabase, auth: AuthContext): SettingsWorkImpact {
  const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
  const settings = lookup('settings', 'singleton');
  const departments = departmentsOf(settings);
  const tasks = new Map(departments.map(d => [d.id, { departmentId: d.id, open: 0, decisions: 0, requests: 0 }]));
  const steps = new Map<string, SettingsWorkImpact['steps'][number]>();
  const flags = new Map<string, SettingsWorkImpact['flags'][number]>();
  const users = new Map(db.listCollection('users').map(row => [row.id, row.d]));
  for (const { d } of db.listCollection('tasks')) {
    if (d.deletedAt || ['CANCELLED', 'DONE', 'COMPLETED'].includes(d.status) || !canRead(auth, 'tasks', d, lookup)) continue;
    const user = users.get(taskAssigneeId(d) ?? '');
    if (!moduleAllowed(auth, 'tasks', user?.stationId ?? d.stationId)) continue;
    const dept = tasks.get((user && findDepartmentId(user, departments)) || d.departmentId);
    if (!dept) continue;
    dept.open++;
    if (d.status === 'IN_REVIEW') dept.decisions++;
  }
  for (const { d } of db.listCollection('requests')) {
    const dept = tasks.get(d.departmentId);
    if (dept && !d.deletedAt && !isRequestClosed(d.status) && canRead(auth, 'requests', d, lookup)) dept.requests++;
  }
  for (const { d } of db.listCollection('productionCards')) {
    if (d.deletedAt || d.status !== 'OPEN' || !canRead(auth, 'productionCards', d, lookup)) continue;
    for (const step of d.steps ?? []) {
      if (['DONE', 'SKIPPED'].includes(step.status) || !moduleAllowed(auth, 'assignments', step.stationId)) continue;
      const row = steps.get(step.type) ?? { type: step.type, count: 0, units: 0 };
      row.count++; row.units += step.complexity || 1; steps.set(step.type, row);
    }
  }
  for (const { d } of db.listCollection('bulletinStories')) {
    if (!d.editorialFlagId || d.deletedAt || !canRead(auth, 'bulletinStories', d, lookup)) continue;
    const bulletin = lookup('bulletins', d.bulletinId);
    if (!bulletin || bulletin.deletedAt || !stationBindingVisible(auth, bulletin.stationId, settings) || !canRead(auth, 'bulletins', bulletin, lookup)) continue;
    const row = flags.get(d.editorialFlagId) ?? { id: d.editorialFlagId, count: 0, ready: 0, seconds: 0 };
    row.count++;
    if (d.status === 'READY') row.ready++;
    if (!d.floated && !d.killed) row.seconds += storyTiming(d, bulletin.readingWpm).total;
    flags.set(row.id, row);
  }
  return { tasks: [...tasks.values()], steps: [...steps.values()], flags: [...flags.values()] };
}

/** Notify the incoming leader in-app, checking the newly saved scope before counting any decision. */
export function handoverDepartmentDecisions(db: NewsroomDatabase, before: SystemSettings, after: SystemSettings, senderId: string) {
  if (JSON.stringify(before?.departments) === JSON.stringify(after.departments)) return;
  const old = departmentsOf(before), current = departmentsOf(after);
  const incoming = new Map<string, Set<string>>();
  for (const department of current) {
    const id = departmentHead(department.id, current);
    if (department.archived || !id || id === departmentHead(department.id, old)) continue;
    if (!incoming.has(id)) incoming.set(id, new Set());
    incoming.get(id)!.add(department.id);
  }
  if (!incoming.size) return;
  const reviews = db.listCollection('tasks').filter(({ d }) => !d.deletedAt && d.status === 'IN_REVIEW');
  const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
  for (const [id, ids] of incoming) {
    const user = lookup('users', id);
    if (!user || user.deletedAt || user.isActive === false) continue;
    const auth = buildAuthContext(db, user, '');
    if (assignedWorkOnly(auth.can)) continue;
    const scope = departmentWorkScope(id, current);
    const count = reviews.filter(({ d }) => {
      const assignee = lookup('users', taskAssigneeId(d) ?? '');
      const department = assignee && scope.departmentFor(assignee);
      return department && ids.has(department.id) && moduleAllowed(auth, 'tasks', assignee.stationId) && canRead(auth, 'tasks', d, lookup);
    }).length;
    if (count) writeNotification(db, { userId: id, senderId, category: 'assignment', inAppOnly: true,
      title: 'انتقلت إليك متابعة قرارات القسم', message: count + ' مهام بانتظار المراجعة في أعمال فريقك', linkUrl: '/workload' });
  }
}
