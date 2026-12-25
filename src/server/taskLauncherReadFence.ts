import { ENTITY_ID_PATTERN } from '../shared/collections';
import { TASK_LAUNCHER_LIMIT, sameTaskLauncherHit, type TaskLauncherHit } from '../shared/taskLauncherSearch';

export type TaskLauncherCanonicalWitness = { schema: string; generation: number; revision: string; dbId: string };
export type TaskLauncherWitnessSink = (witness: TaskLauncherCanonicalWitness) => void;

type LauncherBinding = { schema: string; databaseId: string; generation: number; userId: string; sessionId: string; stationId: string };
export type LauncherStamp = LauncherBinding & {
  revision: string;
  expiresAtMs: number;
  active: boolean;
  credentialPresent: boolean;
  mustChangePassword: boolean;
};
export type LauncherSnapshot =
  | { kind: 'complete'; stamp: LauncherStamp; hits: readonly TaskLauncherHit[] }
  | { kind: 'unavailable' | 'unsupported' };
type Release = { kind: 'complete'; hits: TaskLauncherHit[] } | { kind: 'unavailable' };
const unavailable = { kind: 'unavailable' } as const;

function validBinding(binding: LauncherBinding) {
  return Number.isSafeInteger(binding.generation) && binding.generation >= 0 &&
    typeof binding.stationId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(binding.stationId) &&
    [binding.schema, binding.databaseId, binding.userId, binding.sessionId].every(value => typeof value === 'string' && !!value.trim());
}

function isCurrent(stamp: LauncherStamp | undefined, bound: LauncherBinding, nowMs: number): stamp is LauncherStamp {
  return !!stamp && stamp.schema === bound.schema && stamp.databaseId === bound.databaseId &&
    stamp.generation === bound.generation && stamp.userId === bound.userId && stamp.sessionId === bound.sessionId &&
    stamp.stationId === bound.stationId &&
    stamp.active === true && stamp.credentialPresent === true && stamp.mustChangePassword === false &&
    Number.isFinite(stamp.expiresAtMs) && stamp.expiresAtMs > nowMs &&
    typeof stamp.revision === 'string' && !!stamp.revision && !/[^0-9]/.test(stamp.revision) &&
    (stamp.revision === '0' || stamp.revision[0] !== '0');
}

function safeHit(hit: TaskLauncherHit | undefined): hit is TaskLauncherHit {
  return !!hit && ['id', 'title', 'status', 'assignee'].every(key => Object.hasOwn(hit, key)) &&
    typeof hit.id === 'string' && ENTITY_ID_PATTERN.test(hit.id) && typeof hit.title === 'string' && !!hit.title.trim() &&
    typeof hit.assignee === 'string' && typeof hit.status === 'string';
}

function revisionFollows(before: string, after: string) {
  return after.length > before.length || (after.length === before.length && after > before);
}

/** Pure release comparator, not a source of authority. The caller must prove stamp provenance
 * and maintain request, source generation and deadline liveness. */
export function classifyTaskLauncherSearch(
  bound: LauncherBinding,
  first: LauncherSnapshot | undefined,
  second: LauncherSnapshot | undefined,
  final: LauncherStamp | undefined,
  nowMs: number,
  requestCurrent: boolean,
  minimumRevision?: string,
): Release | { kind: 'retry-revision'; revision: string } {
  if (requestCurrent !== true || !Number.isFinite(nowMs) || !validBinding(bound) ||
    first?.kind !== 'complete' || second?.kind !== 'complete' ||
    !isCurrent(first.stamp, bound, nowMs) || !isCurrent(second.stamp, bound, nowMs) || !isCurrent(final, bound, nowMs) ||
    (minimumRevision !== undefined && first.stamp.revision !== minimumRevision) ||
    first.stamp.expiresAtMs !== final.expiresAtMs || second.stamp.expiresAtMs !== final.expiresAtMs ||
    !Array.isArray(first.hits) || !Array.isArray(second.hits) ||
    first.hits.length > TASK_LAUNCHER_LIMIT || second.hits.length > TASK_LAUNCHER_LIMIT) return unavailable;

  if (first.stamp.revision !== second.stamp.revision) {
    // Nothing from either scan can be released. Allow one fresh proof when a
    // concurrent commit advanced the same live source between the scans.
    const movedForward = revisionFollows(first.stamp.revision, second.stamp.revision);
    const finalIsCurrent = final.revision === second.stamp.revision ||
      revisionFollows(second.stamp.revision, final.revision);
    return movedForward && finalIsCurrent ? { kind: 'retry-revision', revision: final.revision } : unavailable;
  }

  if (first.hits.length !== second.hits.length) return unavailable;
  const hits: TaskLauncherHit[] = [];
  for (const [i, hit] of second.hits.entries()) {
    const prior = first.hits[i];
    if (!safeHit(hit) || !safeHit(prior) || !sameTaskLauncherHit(prior, hit)) return unavailable;
    const { id, title, status, assignee } = hit;
    hits.push({ id, title, status, assignee });
  }
  if (final.revision === second.stamp.revision) return { kind: 'complete', hits };
  // A global revision does not identify which row changed. Discard both old snapshots;
  // only a new full authority proof may release results.
  return revisionFollows(second.stamp.revision, final.revision) ?
    { kind: 'retry-revision', revision: final.revision } : unavailable;
}

export function releaseTaskLauncherSearch(
  ...args: Parameters<typeof classifyTaskLauncherSearch>
): Release {
  const result = classifyTaskLauncherSearch(...args);
  return result.kind === 'retry-revision' ? unavailable : result;
}
