import { createHash } from 'node:crypto';
import { DEFAULT_ROSTER_CENTER_POLICY, type RosterCenterPolicy, type RosterCenterScope } from '../shared/rosterCenter';
import type { NewsroomDatabase } from './db';

export const policyKey = (scope: RosterCenterScope) => 'roster:center:policy:v1:' +
  createHash('sha256').update(JSON.stringify([scope.stationId, scope.departmentId])).digest('hex');

export function rosterCenterPolicy(db: NewsroomDatabase, scope: RosterCenterScope, lock = false): RosterCenterPolicy {
  const key = policyKey(scope);
  const value = lock ? db.lockMeta(key, JSON.stringify(DEFAULT_ROSTER_CENTER_POLICY)) : db.getMeta(key);
  return value ? JSON.parse(value) : DEFAULT_ROSTER_CENTER_POLICY;
}
