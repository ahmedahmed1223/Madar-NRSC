import { readAssignedTaskSnapshot, readFreshAssignedTaskAuthority } from './postgres/assignedTaskSearchCandidate';
import { classifyTaskLauncherSearch } from './taskLauncherReadFence';
import type { NativeTaskLauncherFixture } from './db';
import type { NativeTaskLauncherTestReader } from './dataRead';

export function createIndexedTaskLauncherReader(
  currentSource: () => NativeTaskLauncherFixture | undefined,
): NativeTaskLauncherTestReader {
  return async ({ userId, sessionId, dbId, stationId, query, deadlineAt, signal }) => {
    const source = currentSource();
    if (!source) return;
    const isCurrentGeneration = () => source.isCurrent() && !signal.aborted && performance.now() < deadlineAt;
    const bound = {
      userId, sessionId, databaseId: dbId, stationId, schema: source.schema,
      generation: source.generation, isCurrentGeneration,
    };
    const afterDrain = async <T>(work: { result: Promise<T>; drained: Promise<void> }) => {
      // A result can time out while the connection still needs to be returned.
      try { return await work.result.catch(() => undefined); }
      finally { await work.drained; }
    };
    const scan = () => afterDrain(source.readBefore(session => readAssignedTaskSnapshot(session, bound, query), deadlineAt));
    let minimumRevision: string | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!isCurrentGeneration()) return;
      const first = await scan();
      if (first?.kind !== 'complete' || !isCurrentGeneration()) return;
      const second = await scan();
      if (second?.kind !== 'complete' || !isCurrentGeneration()) return;
      const final = await afterDrain(readFreshAssignedTaskAuthority(source, bound, deadlineAt));
      const proof = classifyTaskLauncherSearch(bound, first, second, final, Date.now(), isCurrentGeneration(), minimumRevision);
      if (proof.kind === 'complete') return proof.hits;
      if (proof.kind !== 'retry-revision') return;
      minimumRevision = proof.revision;
    }
  };
}

/**
 * Queue only a bounded number of proofs on the dedicated absolute-budget reader.
 * Expired requests never acquire a connection. A failed drain closes admission.
 */
export function queueIndexedTaskLauncherReads(read: NativeTaskLauncherTestReader): NativeTaskLauncherTestReader {
  const maxPending = 50;
  let pending = 0;
  let drain: Promise<void> = Promise.resolve();
  return input => {
    if (pending >= maxPending) return Promise.resolve(undefined);
    pending++;
    const result = drain.then(() => {
      if (!input.signal.aborted && performance.now() < input.deadlineAt) return read(input);
    });
    drain = result.finally(() => { pending--; }).then(() => undefined);
    // A rejected drain must remain rejected for callers that arrive later.
    void drain.catch(() => undefined);
    return result;
  };
}
