import { CSRF_HEADER, parseCookies, SESSION_COOKIE } from './auth';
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


// Protect the acknowledged write while its response flushes, without
// keeping a lease on a slow or prematurely closed client.
export function bindTaskSearchWriteResponse(res: {
  writableFinished: boolean;
  once(event: 'finish' | 'close', listener: () => void): unknown;
  off(event: 'finish' | 'close', listener: () => void): unknown;
}, finish: () => void) {
  let released = false;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(fallback);
    res.off('finish', onFinish);
    res.off('close', onClose);
    finish();
  };
  const onFinish = () => {
    clearTimeout(fallback);
    fallback = setTimeout(release, 2);
    fallback.unref?.();
  };
  // Node emits close after a normal finish too. Only an early disconnect
  // releases the lease immediately; normal closure uses the existing 2ms grace.
  const onClose = () => {
    if (!res.writableFinished) release();
  };
  fallback = setTimeout(release, 6);
  fallback.unref?.();
  res.once('finish', onFinish);
  res.once('close', onClose);
}

export function createTaskSearchSaveGate() {
  let pendingWrites = 0;
  let idle: Promise<void> | undefined;
  let notifyIdle = () => {};
  let priorityTimer: ReturnType<typeof setTimeout> | undefined;
  let admissionWindow: Promise<void> | undefined;
  let idleAdmissionWindow: Promise<void> | undefined;
  let idleAdmissionTimer: ReturnType<typeof setTimeout> | undefined;
  let idleAdmissionDeadline = 0;
  let writesSinceIdleWindow = 0;
  let resolveIdleAdmission: (() => void) | undefined;
  let burst: Promise<boolean> | undefined;
  function releaseIdleAdmissionWindow() {
    clearTimeout(idleAdmissionTimer);
    idleAdmissionTimer = undefined;
    idleAdmissionDeadline = 0;
    writesSinceIdleWindow = 0;
    idleAdmissionWindow = undefined;
    const resolve = resolveIdleAdmission;
    resolveIdleAdmission = undefined;
    resolve?.();
  }
  function endPriority() {
    clearTimeout(priorityTimer);
    priorityTimer = undefined;
    if (!idle) return;
    idle = undefined;
    notifyIdle();
    if (idleAdmissionWindow) {
      const remaining = writesSinceIdleWindow === 0 ? idleAdmissionDeadline - performance.now() : 0;
      if (remaining > 1) {
        clearTimeout(idleAdmissionTimer);
        idleAdmissionTimer = setTimeout(releaseIdleAdmissionWindow, remaining);
      } else {
        releaseIdleAdmissionWindow();
      }
    }
  }
  function startWrite() {
    if (idleAdmissionWindow) writesSinceIdleWindow++;
    if (pendingWrites++ === 0) {
      idle = new Promise(resolve => { notifyIdle = resolve; });
      if (idleAdmissionTimer) {
        clearTimeout(idleAdmissionTimer);
        idleAdmissionTimer = undefined;
      }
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
    // Coalesce ingress bursts while suppressing the 24ms wakeup during active writes.
    yieldAdmissionWhenIdle() {
      if (!idleAdmissionWindow) {
        idleAdmissionDeadline = performance.now() + 24;
        writesSinceIdleWindow = 0;
        idleAdmissionWindow = new Promise<void>(resolve => {
          resolveIdleAdmission = resolve;
        });
        if (!idle) {
          idleAdmissionTimer = setTimeout(releaseIdleAdmissionWindow, 24);
        }
      }
      return idleAdmissionWindow;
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
// save can enter. No body or authorization decision is performed at this layer;
// sync arrivals inspect cookie/header syntax only for a non-renewable, bounded provisional priority hint.
// The original arrival time remains the start of the route's absolute budget.
export function createSearchIngress(
  gate: ReturnType<typeof createTaskSearchSaveGate>,
  budgetMs: number,
  isEnabled: () => boolean = () => true,
) {
  type Arrival = { method?: string; url?: string; aborted: boolean; headers?: { cookie?: string; [CSRF_HEADER]?: string | string[] } };
  type ResponseHandle = {
    destroyed: boolean;
    once?: (event: 'finish' | 'close', listener: () => void) => void;
    off?: (event: 'finish' | 'close', listener: () => void) => void;
  };
  type Entry = { req: Arrival; res: ResponseHandle; deadline: number; dispatch: () => void };
  const arrivals = new WeakMap<Arrival, {deadline: number; busy: boolean}>();
  const syncLeases = new WeakMap<Arrival, () => void>();
  const waiting: Entry[] = [];
  let ready = 0;
  let collecting = false;
  let scheduled = false;
  let dispatchGeneration = 0;
  // A raw cookie is not authentication. A single provisional lease may be
  // used once for an outstanding reader wave; only authorized admission can
  // acquire additional priority. Never let a stopped feature renew this hint.
  let provisional: (() => void) | undefined;
  let provisionalSpent = false;
  function drainDisabled() {
    dispatchGeneration++;
    collecting = false;
    ready = 0;
    scheduled = false;
    const drained = waiting.splice(0);
    provisional?.();
    provisionalSpent = false;
    for (const entry of drained) {
      if (!entry.req.aborted && !entry.res.destroyed) entry.dispatch();
    }
  }
  function scheduleNext() {
    if (scheduled || !ready || !waiting.length) return;
    const generation = dispatchGeneration;
    scheduled = true;
    setImmediate(() => dispatchNext(generation));
  }
  function admitBurst(generation: number) {
    if (generation !== dispatchGeneration) return;
    collecting = false;
    if (!isEnabled()) {
      drainDisabled();
      return;
    }
    ready = waiting.length;
    scheduleNext();
  }
  function dispatchNext(generation: number) {
    if (generation !== dispatchGeneration) return;
    if (!ready || !waiting.length) {
      scheduled = false;
      ready = 0;
      return;
    }
    const { req, res, deadline, dispatch } = waiting[0];
    // Recheck synchronously on every turn. A new writer can acquire priority
    // between the previous writer resolving its waiters and the next poll.
    if (gate.writerHasPriority && !req.aborted && !res.destroyed && performance.now() < deadline) {
      void gate.waitUntilIdle(deadline).then(() => setImmediate(() => dispatchNext(generation)));
      return;
    }
    waiting.shift();
    if (!waiting.length) provisionalSpent = false;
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
    schedule(req: Arrival, res: ResponseHandle, dispatch: () => void) {
      if (req.method === 'POST' && /^\/api\/v1\/data\/sync\/?(?:\?|$)/i.test(req.url ?? '')) {
        const token = parseCookies(req.headers?.cookie)[SESSION_COOKIE];
        if (token && /^[A-Za-z0-9_-]{43}$/.test(token) && req.headers?.[CSRF_HEADER] === 'web') {
          if (!isEnabled()) {
            drainDisabled();
            dispatch();
            return;
          }
          if (provisional || provisionalSpent) {
            dispatch();
            return;
          }
          if (waiting.length) provisionalSpent = true;
          const release = gate.startWrite();
          let released = false;
          let cap: ReturnType<typeof setTimeout> | undefined;
          const cleanup = () => {
            if (released) return;
            released = true;
            clearTimeout(cap);
            syncLeases.delete(req);
            if (provisional === cleanup) provisional = undefined;
            res.off?.('finish', cleanup);
            res.off?.('close', cleanup);
            release();
          };
          provisional = cleanup;
          cap = setTimeout(cleanup, 25);
          cap.unref?.();
          syncLeases.set(req, cleanup);
          res.once?.('finish', cleanup);
          res.once?.('close', cleanup);
        }
        dispatch();
        return;
      }
      if (req.method !== 'POST' || !/^\/api\/v1\/data\/task-launcher-search\/?(?:\?|$)/i.test(req.url ?? '')) {
        dispatch();
        return;
      }
      if (!collecting && !isEnabled()) {
        if (waiting.length) drainDisabled();
        dispatch();
        return;
      }
      const deadline = performance.now() + budgetMs;
      if (waiting.length >= 50) {
        if (!isEnabled()) {
          drainDisabled();
          dispatch();
          return;
        }
        arrivals.set(req, {deadline, busy: true});
        dispatch();
        return;
      }
      if (!waiting.length && provisional) provisionalSpent = true;
      waiting.push({ req, res, deadline, dispatch });
      // One Promise reaction for the entire arrival window. Avoid waking
      // every waiting request on the foreground writer's response turn.
      if (!collecting) {
        collecting = true;
        const generation = dispatchGeneration;
        void gate.yieldAdmissionWhenIdle().then(() => admitBurst(generation));
      }
    },
    handoffSync(req: Arrival) {
      const cleanup = syncLeases.get(req);
      syncLeases.delete(req);
      return cleanup;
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
      const first = await scan();
      if (first?.kind !== 'complete' || !isCurrentGeneration()) return;
      const second = await scan();
      if (second?.kind !== 'complete' || !isCurrentGeneration()) return;
      if (!await waitUntilIdle()) return;
      const final = await afterDrain(readers.authority({ readBefore }, bound, deadlineAt));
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
