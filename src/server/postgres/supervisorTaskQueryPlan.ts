import { ENTITY_ID_PATTERN } from '../../shared/collections';
import type { AsyncReadSession } from './readPool';

const MAX_KEYS = 32;
const MAX_ROWS = 256;
const MAX_TASK_BYTES = 4096;
const MAX_TOTAL_BYTES = 192 * 1024;
const zeroBoundary = (5n ** 1075n).toString().padStart(1075, '0');
const falsy = (field: 'assigneeId' | 'assignedToId' | 'deletedAt') => `(CASE jsonb_typeof(data::jsonb->'${field}')
  WHEN 'number' THEN abs((data::jsonb->>'${field}')::numeric)<=0.${zeroBoundary}
  WHEN 'string' THEN data::jsonb->>'${field}'=''
  WHEN 'boolean' THEN data::jsonb->>'${field}'='false'
  WHEN 'null' THEN TRUE ELSE data::jsonb->'${field}' IS NULL END)`;
const owner = `(CASE WHEN ${falsy('assigneeId')} THEN
  CASE WHEN jsonb_typeof(data::jsonb->'assignedToId')='string' THEN data::jsonb->>'assignedToId' END
  WHEN jsonb_typeof(data::jsonb->'assigneeId')='string' THEN data::jsonb->>'assigneeId' END) COLLATE "C"`;
const department = `(CASE WHEN jsonb_typeof(data::jsonb->'departmentId')='string' THEN data::jsonb->>'departmentId' END) COLLATE "C"`;
const live = `collection='tasks' AND deleted=0 AND ${falsy('deletedAt')}`;
// Missing effective string owner is NOT enough: a truthy malformed assignee is not unassigned.
const truePool = `${live} AND ${falsy('assigneeId')} AND ${falsy('assignedToId')}`;
const fields = ['id', 'title', 'status', 'assigneeId', 'assignedToId', 'assigneeName', 'assignedToName',
  'departmentId', 'stationId', 'ownerStationId', 'deletedAt'] as const;
const projection = `jsonb_build_object(${fields.map(field => "'"+field+"',data::jsonb->'"+field+"'").join(',')})::text`;
const select = (kind: 'owner' | 'pool') => `SELECT id,position,CASE WHEN octet_length(data)<=${MAX_TASK_BYTES} THEN ${projection} END AS task
  FROM entities WHERE ${kind === 'owner' ? `${live} AND ${owner}` : `${truePool} AND ${department}`}=?
  ORDER BY position,id LIMIT ?`;

type Scope = { ownerIds: readonly string[]; unassignedDepartmentIds: readonly string[] };
type Row = { id: string; position: number; task: string };
type PlanResult = { kind: 'complete'; rows: Row[] } | { kind: 'unavailable' };
const unavailable = {kind: 'unavailable'} as const;
function validKeys(values: readonly string[]): boolean {
  return values.length <= MAX_KEYS && new Set(values).size === values.length &&
    values.every(key => typeof key === 'string' && ENTITY_ID_PATTERN.test(key));
}

/** Unmounted, same-snapshot cohort reader, not an authority check or search result.
 * Caller must establish canonical scope, indexed plans, and reader deadline before invoking.
 * No partial rows, fallback, migration, or end-user publication. */
export async function readSupervisorTaskCohort(session: AsyncReadSession, scope: Scope): Promise<PlanResult> {
  const { ownerIds, unassignedDepartmentIds } = scope;
  if (!Array.isArray(ownerIds) || !Array.isArray(unassignedDepartmentIds) || !ownerIds.length ||
    ownerIds.length + unassignedDepartmentIds.length > MAX_KEYS || !validKeys(ownerIds) ||
    !validKeys(unassignedDepartmentIds)) return unavailable;

  const result: Row[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  try {
    for (const [kind, keys] of [['owner', ownerIds], ['pool', unassignedDepartmentIds]] as const) {
      for (const key of keys) {
        session.checkpoint?.();
        const remaining = MAX_ROWS - result.length;
        const rows = await session.all<Row>(select(kind), key, remaining + 1);
        if (rows.length > remaining) return unavailable;
        for (const row of rows) {
          if (typeof row.id !== 'string' || !ENTITY_ID_PATTERN.test(row.id) || seen.has(row.id) ||
            !Number.isFinite(row.position) || typeof row.task !== 'string') return unavailable;
          const taskBytes = Buffer.byteLength(row.task);
          bytes += taskBytes + Buffer.byteLength(row.id) + 8;
          if (taskBytes > MAX_TASK_BYTES || bytes > MAX_TOTAL_BYTES) return unavailable;
          seen.add(row.id);
          result.push(row);
        }
      }
    }
    session.checkpoint?.();
    result.sort((a,b) => a.position - b.position || Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)));
    return {kind: 'complete', rows: result};
  } catch {
    return unavailable;
  }
}
