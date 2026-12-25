import { businessTraceEnabled, recordSearchStage } from './postgres/businessTrace';
import { indexedTaskLauncherConcurrency, readAssignedTaskSnapshot, readFreshAssignedTaskAuthority } from './postgres/assignedTaskSearchCandidate';
import { classifyTaskLauncherSearch } from './taskLauncherReadFence';
import type { NativeTaskLauncherFixture } from './db';
import type { NativeTaskLauncherTestReader } from './dataRead';

// Bound pre-auth work independently of the database proof slots. A search
// waiting for its turn holds no connection and never outlives its request.
export function createSearchPrechecks() {
  let available = indexedTaskLauncherConcurrency;
  type Release = () => void;
  type CloseSource = {
    destroyed: boolean;
    once(event: 'close', listener: () => void): void;
    off(event: 'close', listener: () => void): void;
  };
  const waiting = new Set<() => void>();
  function lease(): Release {
    available--;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      available++;
      while (available && waiting.size) waiting.values().next().value!();
    };
  }
  function acquire(deadline: number, response: CloseSource): Promise<Release | undefined> {
    const valid = () => !response.destroyed && performance.now() < deadline;
    if (!valid()) return Promise.resolve(undefined);
    if (available) return Promise.resolve(lease());
    return new Promise(resolve => {
      const finish = (ready: boolean) => {
        if (!waiting.delete(resume)) return;
        clearTimeout(timeout);
        response.off('close', cancel);
        resolve(ready && valid() ? lease() : undefined);
      };
      const cancel = () => finish(false);
      const resume = () => finish(true);
      const timeout = setTimeout(cancel, Math.max(0, deadline - performance.now()));
      waiting.add(resume);
      response.once('close', cancel);
    });
  }
  return { acquire };
}

export function createTaskSearchSaveGate() {
  let pendingWrites = 0;
  let idle: Promise<void> | undefined;
  let notifyIdle = () => {};
  let priorityTimer: ReturnType<typeof setTimeout> | undefined;
  let admissionWindow: Promise<void> | undefined;
  let burst: Promise<boolean> | undefined;
  function endPriority() {
    clearTimeout(priorityTimer);
    priorityTimer = undefined;
    if (!idle) return;
    idle = undefined;
    notifyIdle();
  }
  function startWrite() {
    if (pendingWrites++ === 0) {
      idle = new Promise(resolve => { notifyIdle = resolve; });
      // Priority is a scheduling hint, never a lock or an authorization proof.
      // Reserve at most 100 ms of the 500 ms search target for one continuous
      // writer wave. A stalled commit must not expire all 50 waiting readers.
      // Reads still require both snapshots and the current authority fence.
      priorityTimer = setTimeout(endPriority, 100);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--pendingWrites === 0) endPriority();
    };
  }
  return {
    startWrite,
    get writerHasPriority() { return idle !== undefined; },
    // Coalesce readers arriving in the same burst before they contend with a foreground save.
    yieldAdmission() {
      admissionWindow ??= new Promise<void>(resolve => {
        setTimeout(() => {
          admissionWindow = undefined;
          resolve();
        }, 16);
      });
      return admissionWindow;
    },
    // A single waiter for the burst, before any of its JSON parsing. Late
    // arrivals after the window closes start a fresh window. No identity,
    // permission check or results are shared between requests.
    yieldBurst(deadline: number) {
      if (!burst) {
        burst = this.yieldAdmission().then(() => {
          burst = undefined;
          return this.waitUntilIdle(deadline);
        });
      }
      return burst;
    },
    duringWriteAdmission(dispatch: () => void) {
      const release = startWrite();
      try { dispatch(); }
      finally { release(); }
    },
    async waitUntilIdle(deadlineAt: number, signal?: AbortSignal) {
      while (idle && !signal?.aborted && performance.now() < deadlineAt) {
        const waiting = idle;
        await new Promise<void>(resolve => {
          const done = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', done);
            resolve();
          };
          const timer = setTimeout(done, Math.max(0, deadlineAt - performance.now()));
          signal?.addEventListener('abort', done, { once: true });
          void waiting.then(done);
        });
      }
      return !idle && !signal?.aborted && performance.now() < deadlineAt;
    },
  };
}

// Keep a burst of search sockets off the Express stack until a simultaneous
// save can enter. No body, cookie, or authorization data is read at this layer.
// The original arrival time remains the start of the route's absolute budget.
export function createSearchIngress(gate: ReturnType<typeof createTaskSearchSaveGate>, budgetMs: number) {
  type Arrival = { method?: string; url?: string; aborted: boolean };
  type Entry = { req: Arrival; res: {destroyed: boolean}; deadline: number; dispatch: () => void };
  const arrivals = new WeakMap<Arrival, {deadline: number; busy: boolean}>();
  const waiting: Entry[] = [];
  let ready = 0;
  let collecting = false;
  let scheduled = false;
  function scheduleNext() {
    if (scheduled || !ready) return;
    scheduled = true;
    setImmediate(dispatchNext);
  }
  function admitBurst() {
    collecting = false;
    ready = waiting.length;
    scheduleNext();
  }
  function dispatchNext() {
    const { req, res, deadline, dispatch } = waiting[0];
    // Recheck synchronously on every turn. A new writer can acquire priority
    // between the previous writer resolving its waiters and the next poll.
    if (gate.writerHasPriority && !req.aborted && !res.destroyed && performance.now() < deadline) {
      void gate.waitUntilIdle(deadline).then(() => setImmediate(dispatchNext));
      return;
    }
    waiting.shift();
    ready--;
    scheduled = false;
    // Admit one Express stack per turn so a save arriving during the burst
    // can take priority before the very next JSON parse or precheck.
    scheduleNext();
    if (req.aborted || res.destroyed) return;
    arrivals.set(req, {deadline, busy: performance.now() >= deadline});
    dispatch();
  }
  return {
    schedule(req: Arrival, res: {destroyed: boolean}, dispatch: () => void) {
      if (req.method !== 'POST' || !/^\/api\/v1\/data\/task-launcher-search\/?(?:\?|$)/i.test(req.url ?? '')) {
        dispatch();
        return;
      }
      const deadline = performance.now() + budgetMs;
      if (waiting.length >= 50) {
        arrivals.set(req, {deadline, busy: true});
        dispatch();
        return;
      }
      waiting.push({ req, res, deadline, dispatch });
      // One Promise reaction for the entire arrival window. Avoid waking
      // every waiting request on the foreground writer's response turn.
      if (!collecting) {
        collecting = true;
        void gate.yieldAdmission().then(admitBurst);
      }
    },
    take(req: Arrival) {
      const state = arrivals.get(req);
      arrivals.delete(req);
      return state;
    },
  };
}

export function createIndexedTaskLauncherReader(
  currentSource: () => NativeTaskLauncherFixture | undefined,
  saveGate?: ReturnType<typeof createTaskSearchSaveGate>,
  readers = { snapshot: readAssignedTaskSnapshot, authority: readFreshAssignedTaskAuthority },
): NativeTaskLauncherTestReader {
  return async ({ userId, sessionId, dbId, stationId, query, deadlineAt, signal }) => {
    const source = currentSource();
    if (!source) return;
    const traceRead=businessTraceEnabled(source.schema,process.env.POSTGRES_TEST_URL??'');
    const timed=async <T>(stage:string, work:()=>Promise<T>)=>{
      if(!traceRead)return work();
      const start=performance.now();try{return await work();}finally{recordSearchStage(stage,performance.now()-start);}
    };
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
    const waitUntilIdle = () => saveGate?.waitUntilIdle(deadlineAt, signal) ?? Promise.resolve(true);
    const readBefore: typeof source.readBefore = (read, deadline) =>
      source.readBefore(read, deadline, saveGate ? waitUntilIdle : undefined);
    const scan = async () => await waitUntilIdle()
      ? afterDrain(readBefore(session => readers.snapshot(session, bound, query), deadlineAt))
      : undefined;
    let minimumRevision: string | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!isCurrentGeneration()) return;
      const first = await timed('first-native-snapshot',scan);
      if (first?.kind !== 'complete' || !isCurrentGeneration()) return;
      const second = await timed('second-native-snapshot',scan);
      if (second?.kind !== 'complete' || !isCurrentGeneration()) return;
      if (!await waitUntilIdle()) return;
      const final = await timed('final-native-authority',()=>afterDrain(readers.authority({ readBefore }, bound, deadlineAt)));
      const proof = classifyTaskLauncherSearch(bound, first, second, final, Date.now(), isCurrentGeneration(), minimumRevision);
      if (proof.kind === 'complete') return proof.hits;
      if (proof.kind !== 'retry-revision') return;
      minimumRevision = proof.revision;
    }
  };
}

/**
 * Queue a bounded number of proofs in dedicated reader slots. Expired requests
 * never acquire a connection. An uncertified drain retires that slot.
 */
export function queueIndexedTaskLauncherReads(read: NativeTaskLauncherTestReader): NativeTaskLauncherTestReader {
  const maxPending = 50;
  // Keep one FIFO, not a promise chain per connection. A slow drain should
  // occupy only its own slot, never the next 1/N of unrelated applicants.
  type Result = Awaited<ReturnType<NativeTaskLauncherTestReader>>;
  type Job = { input: Parameters<NativeTaskLauncherTestReader>[0]; resolve: (value: Result) => void; reject: (reason: unknown) => void };
  const waiting: Job[] = [];
  let capacity: number = indexedTaskLauncherConcurrency;
  let active = 0;
  async function drain() {
    active++;
    try {
      while (waiting.length) {
        const { input, resolve, reject } = waiting.shift()!;
        if (input.signal.aborted || performance.now() >= input.deadlineAt) {
          resolve(undefined);
          continue;
        }
        try { resolve(await read(input)); }
        catch (error) {
          capacity--;
          reject(error);
          if (capacity === 0) for (const job of waiting.splice(0)) job.resolve(undefined);
          return;
        }
      }
    } finally { active--; }
  }
  return input => {
    if (!capacity || active + waiting.length >= maxPending) return Promise.resolve(undefined);
    return new Promise<Result>((resolve, reject) => {
      waiting.push({ input, resolve, reject });
      if (active < capacity) void drain();
    });
  };
}
