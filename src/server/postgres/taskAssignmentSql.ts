// PostgreSQL numeric is exact, while JS JSON.parse rounds to binary64.
// 2^-1075 is the round-to-even boundary at which a number still becomes ±0.
const halfSubnormal = (5n ** 1075n).toString().padStart(1075,'0');
export const falsyTaskFieldSql = (field: 'assigneeId' | 'assignedToId' | 'deletedAt') => `(CASE jsonb_typeof(data::jsonb->'${field}')
 WHEN 'number' THEN abs((data::jsonb->>'${field}')::numeric)<=0.${halfSubnormal}
 WHEN 'string' THEN data::jsonb->>'${field}'=''
 WHEN 'boolean' THEN data::jsonb->>'${field}'='false'
 WHEN 'null' THEN TRUE ELSE data::jsonb->'${field}' IS NULL END)`;
export const assignedTaskOwnerSql = `(CASE WHEN ${falsyTaskFieldSql('assigneeId')} THEN
 CASE WHEN jsonb_typeof(data::jsonb->'assignedToId')='string' THEN data::jsonb->>'assignedToId' END
 WHEN jsonb_typeof(data::jsonb->'assigneeId')='string' THEN data::jsonb->>'assigneeId' END) COLLATE "C"`;
export const activeTaskSql = `collection='tasks' AND deleted=0 AND ${falsyTaskFieldSql('deletedAt')}`;

const assignedTaskLauncherProjection = 'collection,id,data,position,version,rev,deleted';
const assignedTaskLauncherTail = `
  FROM entities WHERE ${activeTaskSql} AND ${assignedTaskOwnerSql}=$1
  ORDER BY position ASC, id ASC`;
export const assignedTaskLauncherCandidatesSql = `SELECT ${assignedTaskLauncherProjection}${assignedTaskLauncherTail}`;
// The two scalar subqueries share this exact statement's MVCC snapshot. They
// are only requested by an admitted shadow observer; no extra driver call.
export const assignedTaskLauncherWitnessSql = `SELECT ${assignedTaskLauncherProjection},
  (SELECT value FROM meta WHERE key='rev') AS pilot_revision,
  (SELECT value FROM meta WHERE key='db_id') AS pilot_db_id${assignedTaskLauncherTail}`;
