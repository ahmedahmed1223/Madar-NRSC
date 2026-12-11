import { createHash } from 'node:crypto';
import { assignedWorkOnly } from '../../shared/assignedWork';
import { ENTITY_ID_PATTERN, type CollectionName } from '../../shared/collections';
import { departmentWorkScope, departmentsOf } from '../../shared/departments';
import { matchesQuery } from '../../shared/search';
import { TASK_LAUNCHER_LIMIT, TASK_LAUNCHER_QUERY_LENGTH, taskLauncherHit, type TaskLauncherHit } from '../../shared/taskLauncherSearch';
import type { User } from '../../types';
import { buildAuthContext } from '../auth';
import { canRead } from '../policy';
import type { LauncherSnapshot } from '../taskLauncherReadFence';
import {
  assignedTaskSearchIndexFingerprint, assignedTaskSearchIndexName, assignedTaskSearchReplacementIndexName,
  postgres19IndexDefinitionSha256, readTaskLauncherIdentity, stampTaskLauncherIdentity, type TaskLauncherSnapshotBinding,
} from './assignedTaskSearchCandidate';
import type { AsyncReadSession, PostgresReadPool } from './readPool';
import { readSupervisorTaskCohort, supervisorTaskPoolIndexName } from './supervisorTaskQueryPlan';

const unavailable = { kind: 'unavailable' } as const;
const MAX_DIRECTORY_ROWS = 256;
const MAX_DIRECTORY_BYTES = 128 * 1024;
// PG19 deparse of the reviewed pool index on the application's native entities table.
const postgres19PoolFingerprint = '4c272c887cf7501899bedf157b3f2d436d61f5d2463b6438035a1ef89b85eb1c';

async function departmentAuthority(session: AsyncReadSession, bound: TaskLauncherSnapshotBinding) {
  if (!bound.isCurrentGeneration()) return;
  const identity = await readTaskLauncherIdentity(session, bound);
  if (!identity) return;
  const { user, settings, roles, row } = identity;
  if (!settings?.stations?.some(station => station.id === user.stationId)) return;
  const stamp = stampTaskLauncherIdentity(row, user, bound);
  if (!stamp) return;
  // Include inactive users for station inference. Canonical membership itself
  // checks activity, inherited station scope and legacy department names.
  const directory = await session.all<{ id: string; member: string | null }>(`
    SELECT id, CASE WHEN octet_length(data::text) <= 4096 THEN jsonb_build_object(
      'departmentId',data::jsonb->'departmentId','department',data::jsonb->'department',
      'stationId',data::jsonb->'stationId','isActive',data::jsonb->'isActive','deletedAt',data::jsonb->'deletedAt'
    )::text END AS member
    FROM entities WHERE collection='users' AND deleted=0 ORDER BY id LIMIT ?`, MAX_DIRECTORY_ROWS + 1);
  if (directory.length > MAX_DIRECTORY_ROWS) return;
  const users = new Map<string, User>();
  let bytes = 0;
  for (const entry of directory) {
    if (!ENTITY_ID_PATTERN.test(entry.id) || typeof entry.member !== 'string') return;
    bytes += Buffer.byteLength(entry.id) + Buffer.byteLength(entry.member);
    if (bytes > MAX_DIRECTORY_BYTES) return;
    users.set(entry.id, JSON.parse(entry.member));
  }
  const lookup = (collection: CollectionName, id: string) => collection === 'settings' && id === 'singleton' ? settings
    : collection === 'users' ? users.get(id) : undefined;
  const auth = buildAuthContext({
    getRow: (collection: CollectionName, id: string) => ({ d: lookup(collection, id) }),
    listCollection: (collection: CollectionName) => collection === 'roles' ? roles : collection === 'users'
      ? Array.from(users, ([id, d]) => ({ id, d })) : [],
  } as never, user, bound.sessionId);
  if (assignedWorkOnly(auth.can) || auth.moduleAllowed?.('tasks') !== true) return;
  const team = auth.departmentTaskMembers?.();
  if (!team) return;
  const ownerIds = [...new Set([user.id, ...team])];
  const unassignedDepartmentIds = departmentWorkScope(user.id, departmentsOf(settings)).led.map(department => department.id);
  return { stamp, auth, lookup, scope: { ownerIds, unassignedDepartmentIds } };
}

async function hasReviewedDepartmentIndexes(session: AsyncReadSession) {
  const indexes = await session.all<{ name: string; definition: string; relation: string }>(`
    SELECT i_name.relname AS name, pg_get_indexdef(i.indexrelid) AS definition,
      format('%I.%I', ns.nspname, t.relname) AS relation
    FROM pg_index i JOIN pg_class i_name ON i_name.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid
    JOIN pg_namespace ns ON ns.oid=t.relnamespace
    WHERE i.indrelid='entities'::regclass AND i_name.relname IN (?, ?, ?)
      AND i.indisready AND i.indisvalid AND i.indislive
      AND current_setting('server_version_num')::integer / 10000 = 19`,
    assignedTaskSearchIndexName, assignedTaskSearchReplacementIndexName, supervisorTaskPoolIndexName);
  const ownerReady = indexes.some(row =>
    (row.name === assignedTaskSearchIndexName || row.name === assignedTaskSearchReplacementIndexName) &&
    assignedTaskSearchIndexFingerprint(row.definition, row.relation, row.name) === postgres19IndexDefinitionSha256);
  const poolReady = indexes.some(row => row.name === supervisorTaskPoolIndexName &&
    createHash('sha256').update(row.definition.replace(' ON ' + row.relation + ' USING ', ' ON entities USING ')).digest('hex')
      === postgres19PoolFingerprint);
  return ownerReady && poolReady;
}

export async function readDepartmentTaskLauncherSnapshot(
  session: AsyncReadSession, bound: TaskLauncherSnapshotBinding, query: string,
): Promise<LauncherSnapshot> {
  if (query.length < 2 || query.length > TASK_LAUNCHER_QUERY_LENGTH || query !== query.trim()) return unavailable;
  try {
    const current = await departmentAuthority(session, bound);
    if (!current || !await hasReviewedDepartmentIndexes(session)) return unavailable;
    const cohort = await readSupervisorTaskCohort(session, current.scope);
    if (cohort.kind !== 'complete' || !bound.isCurrentGeneration()) return unavailable;
    const hits: TaskLauncherHit[] = [];
    for (const row of cohort.rows) {
      const data = JSON.parse(row.task);
      if (!data || data.id !== row.id || data.deletedAt) return unavailable;
      if (!canRead(current.auth, 'tasks', data, current.lookup)) continue;
      const hit = taskLauncherHit(data);
      if (hit && matchesQuery(query, hit.title, hit.assignee)) hits.push(hit);
      if (hits.length >= TASK_LAUNCHER_LIMIT) break;
    }
    return { kind: 'complete', stamp: current.stamp, hits };
  } catch {
    return unavailable;
  }
}

export function readFreshDepartmentTaskLauncherAuthority(
  pool: Pick<PostgresReadPool, 'readBefore'>, bound: TaskLauncherSnapshotBinding, deadlineAt: number,
) {
  return pool.readBefore(async session => (await departmentAuthority(session, bound))?.stamp, deadlineAt);
}
