import { projectRoster, scheduledPlanUserIds, type RosterPlanRecord } from '../shared/rosterPlans';
import type { RosterEntry } from '../shared/roster';
import { departmentsOf } from '../shared/departments';
import type { User } from '../types';
import type { NewsroomDatabase } from './db';

export function projectDatabaseRoster(
  db: NewsroomDatabase,
  from: string,
  to: string,
  members?: readonly User[],
): RosterEntry[] {
  return databaseRosterWindow(db, from, to, members).entries;
}

/** Keep the distinction between days off under an active plan and no rota at all. */
export function databaseRosterWindow(db: NewsroomDatabase, from: string, to: string, members?: readonly User[]) {
  const entries = db.listCollection('roster').map(row => row.d as RosterEntry);
  const records = db.listCollection('rosterPlans').map(row => row.d as RosterPlanRecord);
  const departments = departmentsOf(db.getRow('settings', 'singleton')?.d);
  const people = members ?? (records.length ? db.listCollection('users').map(row => row.d as User) : []);
  return {
    entries: projectRoster(entries, records, people, from, to, departments),
    scheduledOnEndDate: () => scheduledPlanUserIds(records, people, to, departments),
  };
}
