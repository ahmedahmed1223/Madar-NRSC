import { createHash } from 'node:crypto';
import { buildAuthContext, SESSION_TOUCH_INTERVAL_MS, type AuthContext } from '../auth';
import { canRead } from '../policy';
import { assignedWorkOnly } from '../../shared/assignedWork';
import { ENTITY_ID_PATTERN } from '../../shared/collections';
import { matchesQuery } from '../../shared/search';
import { MAX_STATIONS, stationScope, stationsError, stationGroupsError, type Station } from '../../shared/stations';
import type { SystemSettings, User } from '../../types';
import type { RoleDefinition } from '../../shared/rbac';
import { TASK_LAUNCHER_LIMIT,TASK_LAUNCHER_QUERY_LENGTH, taskLauncherHit,type TaskLauncherHit } from '../../shared/taskLauncherSearch';
import type { AsyncReadSession,PostgresReadPool } from './readPool';
import { PostgresCommandTimeout } from './deadline';
import type { LauncherSnapshot, LauncherStamp } from '../taskLauncherReadFence';
import { activeTaskSql as live, assignedTaskOwnerSql as owner } from './taskAssignmentSql';

export const indexedTaskLauncherConcurrency = 3;
export const assignedTaskSearchIndexName='idx_g03_assigned_task_seek';
export const assignedTaskSearchReplacementIndexName='idx_g03_assigned_task_seek_replacement';
type IndexName = typeof assignedTaskSearchIndexName | typeof assignedTaskSearchReplacementIndexName;
// Reviewed PostgreSQL 19 deparse. An unfamiliar definition is not an indexed
// answer: fail closed rather than falling back to a broad scan under this name.
export const postgres19IndexDefinitionSha256='6575d7110d5ae906f150bf02adafa59f7696733ff60de24961089a18d5bbe6d0';
export function assignedTaskSearchIndexFingerprint(definition: string, qualifiedRelation: string,
  name: IndexName = assignedTaskSearchIndexName,
): string {
  // Normalize the two approved index names and exact relation qualification only.
  const prefix = [qualifiedRelation, 'entities'].map(relation => `CREATE INDEX ${name} ON ${relation} USING `)
    .find(value => definition.startsWith(value));
  const normalized = prefix
    ? `CREATE INDEX ${assignedTaskSearchIndexName} ON entities USING ` + definition.slice(prefix.length)
    : definition;
  return createHash('sha256').update(normalized).digest('hex');
}
/** The caller must own an isolated schema/search_path. Never called at startup.
 * CONCURRENTLY belongs outside a transaction; attest the replacement before retiring the old index.
 */
export function assignedTaskSearchCandidateDDL(concurrently: boolean, name: IndexName = assignedTaskSearchIndexName): string {
  return `CREATE INDEX ${concurrently ? 'CONCURRENTLY ' : ''}${name} ON entities ((${owner}),position,id) WHERE ${live}`;
}
// Decode only the bounded index page. OFFSET 0 keeps the lateral cast from being
// inlined once per projected field while preserving the first and cursor index scans.
const buildAssignedTaskSearchPageSQL = (seek: boolean) => `SELECT id,position,
 json_build_array(fields->'id',fields->'title',fields->'status',
  fields->'assigneeId',fields->'assignedToId',fields->'assigneeName',fields->'assignedToName',
  fields->'stationId',fields->'ownerStationId',fields->'deletedAt')::text AS task
 FROM (
   SELECT id,position,data FROM entities WHERE ${live} AND ${owner}=? ${seek ? 'AND (position,id)>(?,?)' : ''}
   ORDER BY position,id LIMIT ?
 ) AS page
 CROSS JOIN LATERAL (SELECT page.data::jsonb AS fields OFFSET 0) AS decoded
 ORDER BY position,id`;
const firstPageSql = buildAssignedTaskSearchPageSQL(false);
const cursorPageSql = buildAssignedTaskSearchPageSQL(true);
export const assignedTaskSearchPageSQL = (seek: boolean) => seek ? cursorPageSql : firstPageSql;

type Row={id:string;position:number;task:string};
type Result={kind:'complete';hits:TaskLauncherHit[]}|{kind:'unsupported'|'unavailable'};
export type TaskLauncherBinding={userId:string;sessionId:string;databaseId:string;isCurrentGeneration:()=>boolean};
export type TaskLauncherSnapshotBinding = TaskLauncherBinding & Pick<LauncherStamp, 'schema' | 'generation' | 'stationId'>;
type PrincipalRow = {
  data: string; schema: string; revision: string | null; db_id: string;
  user_id: string; session_id: string; expires_at: string; last_seen_at: string; now_ms: number;
  credential_present: boolean; must_change_password: number; settings_data: string | null; roles_data: string;
  index_relation?: string | null; primary_definition?: string | null; replacement_definition?: string | null;
};
const ROW_BUDGET = 256;
export const assignedTaskSearchEligibilitySQL = `SELECT 1 AS excess FROM entities
  WHERE ${live} AND ${owner}=? ORDER BY position,id OFFSET ${ROW_BUDGET} LIMIT 1`;
// Read the bounded candidate set in one seek for most owners. An owner with
// exactly ROW_BUDGET rows still needs a one-row cursor probe for completeness.
export const assignedTaskSearchPageSize = ROW_BUDGET;
const TIME_BUDGET_MS = 1200;
const unavailable={kind:'unavailable'} as const;
const unsupported={kind:'unsupported'} as const;
export function topologySupportsAssignedSearch(settings:SystemSettings|null,user:User):boolean {
  if (user.stationScopeIds != null) return false; // The native slice does not model the account fence.
  const stations=settings?.stations;
  if (!Array.isArray(stations)||stations.length===0||stations.length>MAX_STATIONS) return false;
  if (stations.length===1) {
    const [sole]=stations;
    return !!sole&&typeof sole.id==='string'&&!!sole.id&&!sole.parentStationId&&
      (sole.linkedIds==null||Array.isArray(sole.linkedIds)&&sole.linkedIds.length===0);
  }
  // Multiple sites are supported only if they are explicitly independent
  // roots. Omitted links imply legacy cooperation; no hierarchy, main site,
  // assigned groups or managed stations are inferred by this proof slice.
  const empty=(items:unknown)=>items===undefined||Array.isArray(items)&&items.length===0;
  if (!empty(settings?.stationGroups)||!empty(user.managedStationIds)||!empty(user.managedGroupIds)||
      !user.stationId||stations.some((site:Station)=>!site||typeof site.id!=='string'||!(/^[a-zA-Z0-9_-]{1,40}$/).test(site.id)||
        site.parentStationId!=null||site.kind!=null||(site.isMain!==undefined&&site.isMain!==false)||
        !Array.isArray(site.linkedIds)||site.linkedIds.length!==0)||
      new Set(stations.map(site=>site.id)).size!==stations.length) return false;
  const scope=stationScope(stations,user,[]);
  return scope.size===1&&scope.has(user.stationId);
}

/** Production owns a strictly narrower permission domain than station-wide
 * search: canonical canRead checks assignedWorkOnly + tasks.view + the owner
 * after moduleAllowsRecord. With no task module station scopes, no lookup of
 * another station or user can change that result. Valid station hierarchies
 * therefore do not widen this owner-only domain. Explicit account/manager
 * scope and malformed settings still stay canonical. The separate shadow and
 * experimental proof domains intentionally retain their conservative guard. */
export function topologySupportsProductionOwnedTaskSearch(settings: SystemSettings | null, user: User): boolean {
  const empty = (items: unknown) => items === undefined || (Array.isArray(items) && items.length === 0);
  if (user.stationScopeIds != null || !empty(user.managedStationIds) || !empty(user.managedGroupIds) ||
      typeof user.stationId !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(user.stationId)) return false;
  if (topologySupportsAssignedSearch(settings, user)) return true;
  const stations = settings?.stations;
  const groups = settings?.stationGroups ?? [];
  if (!Array.isArray(stations) || !stations.length || stationsError(stations) || stationGroupsError(groups, stations)) return false;
  return stations.some(site => site.id === user.stationId);
}

// Fetch catalog evidence with the actor, before the first task seek. The
// aggregate emits one row even if both indexes are absent or in rollover.
// Neither the actor nor the catalog evidence is reused across snapshots.
const indexEvidenceSql = `CROSS JOIN (
  SELECT max(format('%I.%I',ns.nspname,t.relname)) AS index_relation,
    max(pg_get_indexdef(i.indexrelid)) FILTER (WHERE n.relname='${assignedTaskSearchIndexName}') AS primary_definition,
    max(pg_get_indexdef(i.indexrelid)) FILTER (WHERE n.relname='${assignedTaskSearchReplacementIndexName}') AS replacement_definition
  FROM pg_index i JOIN pg_class n ON n.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid
  JOIN pg_namespace ns ON ns.oid=t.relnamespace
  WHERE i.indrelid='entities'::regclass AND n.relname IN ('${assignedTaskSearchIndexName}', '${assignedTaskSearchReplacementIndexName}')
    AND i.indisready AND i.indisvalid AND i.indislive
    AND NOT pg_is_in_recovery()
    AND current_setting('server_version_num')::integer / 10000 = 19
) AS evidence`;

function attestedIndex(row: PrincipalRow, primaryOnly = false) {
  if (!row.index_relation) return false;
  return (row.primary_definition && assignedTaskSearchIndexFingerprint(row.primary_definition, row.index_relation)
    === postgres19IndexDefinitionSha256) ||
    (!primaryOnly && row.replacement_definition && assignedTaskSearchIndexFingerprint(row.replacement_definition, row.index_relation,
      assignedTaskSearchReplacementIndexName) === postgres19IndexDefinitionSha256);
}

function identitySql(withIndex: boolean) {
  return `SELECT e.data::text,current_schema() AS schema,
    (SELECT value FROM meta WHERE key='rev') AS revision,m.value AS db_id,ses.user_id,ses.id AS session_id,
    ses.expires_at,ses.last_seen_at,c.password_hash IS NOT NULL AS credential_present,c.must_change_password,
    (extract(epoch FROM clock_timestamp())*1000)::double precision AS now_ms,
    (SELECT data::text FROM entities WHERE collection='settings' AND id='singleton' AND deleted=0) AS settings_data,
    (SELECT COALESCE(jsonb_agg(d.data::jsonb ORDER BY d.position, d.id), '[]'::jsonb)::text
      FROM (SELECT data, position, id FROM entities WHERE collection='roles' AND deleted=0 ORDER BY position,id LIMIT 129) d
    ) AS roles_data ${withIndex ? ', evidence.*' : ''}
    FROM sessions ses JOIN entities e
    ON e.collection='users' AND e.id=ses.user_id AND e.deleted=0 JOIN user_credentials c ON c.user_id=ses.user_id
    JOIN meta m ON m.key='db_id' AND m.value=? ${withIndex ? indexEvidenceSql : ''}
    WHERE ses.id=? AND ses.user_id=?
    AND c.must_change_password=0 AND ses.expires_at>?`;
}

// Only actor lookups have a stable cardinality across users. Page seeks must
// still be planned with their specific owner, cursor and row budget.
export const taskLauncherIdentityStatements = [identitySql(false), identitySql(true)] as const;

export async function readTaskLauncherIdentity(s: AsyncReadSession, b: TaskLauncherBinding, withIndex = false) {
  const [row]=await s.all<PrincipalRow>(taskLauncherIdentityStatements[withIndex ? 1 : 0],
    b.databaseId,b.sessionId,b.userId,new Date().toISOString());
  if(!row)return null;
  const user = JSON.parse(row.data) as User;
  if (!user || user.id !== b.userId || user.isActive === false || user.deletedAt) return null;
  const settings = row.settings_data ? JSON.parse(row.settings_data) as SystemSettings : null;
  const roles = (JSON.parse(row.roles_data) as RoleDefinition[]).map(d => ({ d }));
  if (roles.length > 128) return null;
  return { row, user, settings, roles };
}

async function principal(s: AsyncReadSession, b: TaskLauncherBinding, withIndex = false, shadowPilot = false, productionServing = false) {
  const identity = await readTaskLauncherIdentity(s, b, withIndex);
  if (!identity) return null;
  const { row, user, settings, roles } = identity;
  const topology = productionServing && !shadowPilot ? topologySupportsProductionOwnedTaskSearch : topologySupportsAssignedSearch;
  if (!topology(settings, user)) return null;
  // The field pilot is narrower than the experimental reader. Even a single
  // station must not inherit a manager/group/hierarchy permission topology.
  if (shadowPilot && ((settings?.stationGroups?.length ?? 0) !== 0 ||
      (user.managedStationIds?.length ?? 0) !== 0 || (user.managedGroupIds?.length ?? 0) !== 0 ||
      settings?.stations?.some(site => !!site.parentStationId || !!site.linkedIds?.length))) return null;
  const auth = buildAuthContext({ getRow: () => ({ d: settings }), listCollection: () => roles } as never, user, b.sessionId);
  // With no per-station module conditions, canonical assigned-only task reads
  // are determined by ownership, not site assignment. The owner expression
  // must not omit an authorized assigned task merely because its site differs.
  return assignedWorkOnly(auth.can)&&auth.can('tasks.view')&&auth.moduleAllowed?.('tasks')===true&&auth.moduleHasStationLimits?.('tasks')===false?{auth,row,stationConfigured:settings?.stations?.some(site=>site.id===user.stationId)===true}:null;
}
/** Use the same app clock and strict > threshold as ordinary sessionMiddleware.
 * A stale/invalid timestamp is not proof of native authority. */
export function indexedProductionPresenceState(lastSeenAt: string, now = Date.now()): 'current'|'due'|'invalid' {
  const age = now - Date.parse(lastSeenAt);
  return !Number.isFinite(age) ? 'invalid' : age > SESSION_TOUCH_INTERVAL_MS ? 'due' : 'current';
}
type IndexedAuthPrecheck = { auth: AuthContext; databaseId: string; presenceDue?: false } |
  { auth?: never; databaseId: string; presenceDue: true };
/** A positive precheck can use asynchronous request authentication for this narrow route.
 * In production, a due presence update carries NO reusable authority; the
 * HTTP caller must perform ordinary authentication then a new full precheck. */
export async function readIndexedTaskLauncherAuth(
  session: AsyncReadSession, bound: TaskLauncherBinding, productionServing = false,
): Promise<IndexedAuthPrecheck | null> {
  const current = await principal(session, bound, productionServing, false, productionServing);
  const row = current?.row;
  const expiresAt = Date.parse(row?.expires_at ?? '');
  if (!current?.stationConfigured || !row || !Number.isFinite(expiresAt) ||
      current.auth.user.isActive !== true || !row.credential_present ||
      row.must_change_password !== 0 || expiresAt <= row.now_ms) return null;
  if (productionServing) {
    // Before signaling presence, attest the existing exact primary index and
    // source. The retry must obtain its own authorization and catalog proof.
    if (!attestedIndex(row, true) || !bound.isCurrentGeneration()) throw new Error('Indexed search preflight unavailable');
    const presence = indexedProductionPresenceState(row.last_seen_at);
    if (presence === 'invalid') return null;
    if (presence === 'due') return { presenceDue: true, databaseId: row.db_id };
    if (!await probeProductionAssignedEligibility(session, bound.userId, bound.isCurrentGeneration)) return null;
  } else if (!(row.now_ms - Date.parse(row.last_seen_at) < SESSION_TOUCH_INTERVAL_MS)) return null;
  return { auth: current.auth, databaseId: row.db_id };
}

// EXPLAIN without ANALYZE adds no extra task execution. A plan that does not
// choose the attested primary index is inconclusive, never a pilot success.
export function planUsesPrimaryAssignedTaskIndex(raw: unknown): boolean {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    let matched = false;
    function inspect(node: unknown): boolean {
      if (!node || typeof node !== 'object') return false;
      const plan = node as Record<string, unknown>;
      if (plan['Relation Name'] === 'entities') {
        if (!['Index Scan', 'Index Only Scan'].includes(String(plan['Node Type'])) || plan['Index Name'] !== assignedTaskSearchIndexName) return false;
        matched = true;
      }
      return !plan.Plans || Array.isArray(plan.Plans) && plan.Plans.every(inspect);
    }
    return Array.isArray(parsed) && parsed.length === 1 && inspect(parsed[0]?.Plan) && matched;
  } catch { return false; }
}
/** The OFFSET lookahead is bounded only when PostgreSQL can walk the exact owner
 * index in order; a bitmap+sort can enumerate every owner tuple before LIMIT. */
export function planUsesOrderedPrimaryAssignedTaskIndex(raw: unknown, userId: string): boolean {
  if (!ENTITY_ID_PATTERN.test(userId)) return false;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed) || parsed.length !== 1) return false;
    const root = parsed[0]?.Plan;
    if (root?.['Node Type'] !== 'Limit' || root['Parallel Aware'] === true || root.Filter !== undefined ||
        !Array.isArray(root.Plans) || root.Plans.length !== 1) return false;
    const scan = root.Plans[0];
    const condition = scan?.['Index Cond'];
    return ['Index Scan', 'Index Only Scan'].includes(scan?.['Node Type']) &&
      scan['Scan Direction'] === 'Forward' && scan['Relation Name'] === 'entities' &&
      scan['Index Name'] === assignedTaskSearchIndexName && scan['Parallel Aware'] !== true &&
      scan.Filter === undefined && scan.Plans === undefined && typeof condition === 'string' &&
      condition.includes("'assigneeId'") && condition.includes("'assignedToId'") &&
      condition.endsWith(` = '${userId}'::text)`);
  } catch { return false; }
}

/** Call exclusively within the dedicated RR READ ONLY authentication transaction.
 * The local setting is restored automatically at COMMIT/ROLLBACK. Never alter
 * the normal reader/writer or force other planner methods. */
export async function probeProductionAssignedEligibility(session: AsyncReadSession, userId: string,
  isCurrent: () => boolean): Promise<boolean> {
  const verify = () => {
    session.checkpoint?.();
    if (!isCurrent()) throw new Error('Indexed search preflight unavailable');
  };
  verify();
  const setting = await session.all<{ bitmap: string }>('SELECT set_config(?, ?, true) AS bitmap', 'enable_bitmapscan', 'off');
  verify();
  if (setting.length !== 1 || setting[0].bitmap !== 'off') throw new Error('Indexed search preflight unavailable');
  const evidence = await session.all<{ 'QUERY PLAN': unknown }>('EXPLAIN (FORMAT JSON) ' + assignedTaskSearchEligibilitySQL, userId);
  verify();
  if (evidence.length !== 1 || !planUsesOrderedPrimaryAssignedTaskIndex(evidence[0]['QUERY PLAN'], userId)) return false;
  const excess = await session.all<{ excess: number }>(assignedTaskSearchEligibilitySQL, userId);
  verify();
  return excess.length === 0;
}

async function readOnce(s:AsyncReadSession,b:TaskLauncherBinding,query:string,known?:{auth:AuthContext;row:PrincipalRow},shadowPilot=false,primaryOnly=false):Promise<Result> {
  const actor=known ?? await principal(s,b,true);
  if(!actor)return unsupported;
  if(!attestedIndex(actor.row, shadowPilot || primaryOnly))return unavailable;
  const {auth}=actor;
  let seek:Row|undefined;
  const hits:TaskLauncherHit[]=[];
  for(let n=0;n<=ROW_BUDGET;){
    s.checkpoint?.();
    // The extra row distinguishes a full last page from unexamined valid candidates.
    const limit = Math.min(assignedTaskSearchPageSize, ROW_BUDGET + 1 - n);
    const sql = assignedTaskSearchPageSQL(!!seek);
    const args = seek ? [b.userId, seek.position, seek.id, limit] : [b.userId, limit];
    if (shadowPilot) {
      if (!b.isCurrentGeneration()) return unavailable;
      const plan = await s.all<{ 'QUERY PLAN': unknown }>('EXPLAIN (FORMAT JSON) ' + sql, ...args);
      if (!planUsesPrimaryAssignedTaskIndex(plan[0]?.['QUERY PLAN']) || !b.isCurrentGeneration()) return unavailable;
    }
    const page:Row[]=await s.all<Row>(sql,...args);
    for(const r of page){
      if(++n>ROW_BUDGET||!Number.isFinite(r.position))return unavailable;
      // Only the same ten projected JSON values cross the wire. Keep scalar
      // types intact for legacy ownership and the canonical policy check.
      const values = JSON.parse(r.task);
      if (!Array.isArray(values) || values.length !== 10) return unavailable;
      const [id,title,status,assigneeId,assignedToId,assigneeName,assignedToName,stationId,ownerStationId,deletedAt] = values;
      const data = {id,title,status,assigneeId,assignedToId,assigneeName,assignedToName,stationId,ownerStationId,deletedAt};
      if(data.id!==r.id||data.deletedAt||!canRead(auth,'tasks',data))return unavailable;
      const h=taskLauncherHit(data);
      if(h&&matchesQuery(query,h.title,h.assignee))hits.push(h);
      if(hits.length>=TASK_LAUNCHER_LIMIT)return {kind:'complete',hits};
    }
    if(page.length<limit)return {kind:'complete',hits};
    seek=page.at(-1);
  }
  return unavailable;
}

function validSnapshotBinding(bound: TaskLauncherSnapshotBinding): boolean {
  return bound.isCurrentGeneration() && Number.isSafeInteger(bound.generation) && bound.generation >= 0 &&
    typeof bound.stationId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(bound.stationId);
}

export function stampTaskLauncherIdentity(row: PrincipalRow, user: User, bound: TaskLauncherSnapshotBinding): LauncherStamp | undefined {
  if (!validSnapshotBinding(bound)) return undefined;
  const expiresAtMs = Date.parse(row.expires_at);
  const { stationId } = user;
  if (row.schema !== bound.schema || row.db_id !== bound.databaseId ||
      row.user_id !== bound.userId || row.session_id !== bound.sessionId ||
      stationId !== bound.stationId || user.isActive !== true ||
      row.credential_present !== true || row.must_change_password !== 0 ||
      !Number.isFinite(row.now_ms) || !Number.isFinite(expiresAtMs) || expiresAtMs <= row.now_ms ||
      new Date(expiresAtMs).toISOString() !== row.expires_at ||
      typeof row.revision !== 'string' || !row.revision || /[^0-9]/.test(row.revision) ||
      (row.revision !== '0' && row.revision[0] === '0')) return undefined;
  return {
    schema: row.schema, databaseId: row.db_id, generation: bound.generation,
    userId: row.user_id, sessionId: row.session_id, stationId, revision: row.revision,
    expiresAtMs, active: true, credentialPresent: true, mustChangePassword: false,
  };
}

async function readStampedPrincipal(s: AsyncReadSession, bound: TaskLauncherSnapshotBinding, withIndex = false, shadowPilot = false, productionServing = false) {
  if (!validSnapshotBinding(bound)) return undefined;
  const established = await principal(s, bound, withIndex, shadowPilot, productionServing);
  if (!established?.stationConfigured) return undefined;
  const stamp = stampTaskLauncherIdentity(established.row, established.auth.user, bound);
  return stamp ? { auth: established.auth, row: established.row, stamp } : undefined;
}

/** Unmounted authority read. Start a distinct read-only RR transaction in the
 * caller's existing, already attested pool. No prior stamp, hit query, or row
 * lock is used. Consumers must honor both result and admission drain. */
export function readFreshAssignedTaskAuthority(
  pool: Pick<PostgresReadPool, 'readBefore'>, bound: TaskLauncherSnapshotBinding, deadlineAt: number, shadowPilot = false, primaryOnly = false,
): { result: Promise<LauncherStamp | undefined>; drained: Promise<void> } {
  return pool.readBefore(async session => {
    const requirePrimary = shadowPilot || primaryOnly;
    const established = await readStampedPrincipal(session, bound, requirePrimary, shadowPilot, primaryOnly);
    if (!established || (requirePrimary && !attestedIndex(established.row, true))) return undefined;
    return established.stamp;
  }, deadlineAt, shadowPilot ? async () => bound.isCurrentGeneration() : undefined);
}

/** Capture the matched actor and candidate rows in the caller's same RR transaction.
 * This is in-process evidence only; it does not authorize a response or accept a client stamp. */
export async function readAssignedTaskSnapshot(s: AsyncReadSession, bound: TaskLauncherSnapshotBinding, query: string, shadowPilot = false, primaryOnly = false): Promise<LauncherSnapshot> {
  if (!validSnapshotBinding(bound) ||
      typeof query !== 'string' || query.length < 2 || query.length > TASK_LAUNCHER_QUERY_LENGTH ||
      query !== query.trim()) return unavailable;
  try {
    const established = await readStampedPrincipal(s, bound, true, shadowPilot, primaryOnly);
    if (!established) return unavailable;
    const result = await readOnce(s, bound, query, established, shadowPilot, primaryOnly);
    if (result.kind !== 'complete' || !bound.isCurrentGeneration()) return unavailable;
    return { kind: 'complete', hits: result.hits, stamp: established.stamp };
  } catch {
    return unavailable;
  }
}

/** Unmounted candidate. Never sends a partial result or uses an uncertain indexed answer.
 * A second RR read detects known observable changes between snapshots. A future consumer
 * must still reauthorize on open, fence late responses and apply current app ACL/DB identity.
 */
export async function searchAssignedTasksCandidate(pool:Pick<PostgresReadPool,'read'>,binding:TaskLauncherBinding,query:string):Promise<Result> {
  if(!binding.isCurrentGeneration()||!binding.userId||!binding.sessionId||!binding.databaseId||
     typeof query!=='string'||!query.trim()||query.length>TASK_LAUNCHER_QUERY_LENGTH)return unsupported;
  const until=performance.now()+TIME_BUDGET_MS;
  try{
    const scan=()=>pool.read(s=>readOnce(s,binding,query),Math.max(1,until-performance.now()));
    const first=await scan();
    if(first.kind!=='complete'||!binding.isCurrentGeneration())return first.kind==='complete'?unavailable:first;
    if(performance.now()>=until)return unavailable;
    const current=await scan();
    if(performance.now()>=until||!binding.isCurrentGeneration()||current.kind!=='complete'||JSON.stringify(current.hits)!==JSON.stringify(first.hits))return unavailable;
    return current;
  }catch(err){
    if(err instanceof PostgresCommandTimeout)return unavailable;
    throw err;
  }
}
