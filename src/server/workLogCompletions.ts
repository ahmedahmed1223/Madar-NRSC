import { createHash } from 'node:crypto';
import { completedCardStepWorkLog, completedTaskWorkLog, type CompletedWorkLogItem } from '../shared/workLogCompletedWork';
import { departmentsOf, findDepartmentId } from '../shared/departments';
import type { NewsroomDatabase } from './db';

export function workLogCompletionKey(item: CompletedWorkLogItem): string {
  return createHash('sha256').update(JSON.stringify([item.id, item.completedAt])).digest('hex');
}

/** Called in the same transaction as the source status change. */
export function recordWorkLogCompletion(db: NewsroomDatabase, collection: 'tasks' | 'productionCards', data: any) {
  if (data.deletedAt) return;
  const items = collection === 'tasks'
    ? [completedTaskWorkLog(data)]
    : (data.steps ?? []).map((step: Parameters<typeof completedCardStepWorkLog>[1]) => completedCardStepWorkLog(data, step));
  for (const item of items) {
    if (!item) continue;
    const key = workLogCompletionKey(item);
    if (db.getRow('workLogCompletions', key, true)) continue;
    const employee = db.getRow('users', item.employeeId)?.d;
    const departments = departmentsOf(db.getRow('settings', 'singleton')?.d);
    db.writeRow('workLogCompletions', key, {
      ...item, id: key,
      departmentId: item.departmentId || (employee && findDepartmentId(employee, departments)),
      stationId: item.stationId || employee?.stationId,
    }, 0, item.employeeId);
  }
}
