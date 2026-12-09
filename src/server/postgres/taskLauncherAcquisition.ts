import { PostgresCommandTimeout } from './deadline';

type Releasable = { release(): void | Promise<void> };
type AcquisitionClock = { now(): number; schedule(run: () => void, delayMs: number): () => void };
type Drain = 'not-acquired' | 'handed-off' | 'released-late' | 'release-failed';
const monotonicClock: AcquisitionClock = {
  now: () => performance.now(),
  schedule(run, delayMs) {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
  },
};

/** Unmounted acquisition guard. On timeout, hold admission through drainage; on
 * handoff, hold it until the read and release finish. Release failure is not
 * proof the pool can be reused. Never runs a query, cancellation, or retry. */
export function acquireTaskLauncherConnection<C extends Releasable>(
  acquire: () => Promise<C>,
  deadlineAtMs: number,
  clock: AcquisitionClock = monotonicClock,
): { result: Promise<C>; drained: Promise<Drain> } {
  const withinDeadline = () => clock.now() < deadlineAtMs;
  if (!Number.isFinite(deadlineAtMs) || !withinDeadline()) {
    return { result: Promise.reject(new PostgresCommandTimeout()), drained: Promise.resolve('not-acquired') };
  }

  let markDrained!: (state: Drain) => void;
  const drained = new Promise<Drain>(resolve => { markDrained = resolve; });
  const result = new Promise<C>((resolve, reject) => {
    let finished = false;
    let stopTimer: (() => void) | undefined;
    const fail = (error: unknown) => {
      if (finished) return;
      finished = true;
      stopTimer?.();
      reject(error);
    };
    const onTimer = () => {
      const remaining = deadlineAtMs - clock.now();
      if (!(remaining > 0)) fail(new PostgresCommandTimeout());
      else stopTimer = clock.schedule(onTimer, Math.min(2_147_483_647, Math.ceil(remaining)));
    };
    onTimer();

    void Promise.resolve().then(() => {
      if (finished || !withinDeadline()) throw new PostgresCommandTimeout();
      return acquire();
    }).then(async client => {
      if (finished || !withinDeadline()) {
        fail(new PostgresCommandTimeout());
        try {
          await client.release();
          markDrained('released-late');
        } catch {
          markDrained('release-failed');
        }
        return;
      }
      finished = true;
      stopTimer?.();
      resolve(client);
      markDrained('handed-off');
    }, error => {
      fail(withinDeadline() ? error : new PostgresCommandTimeout());
      markDrained('not-acquired');
    });
  });
  return { result, drained };
}
