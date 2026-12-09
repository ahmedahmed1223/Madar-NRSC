import { expect, it } from 'vitest';
import { PostgresCommandTimeout } from '../../src/server/postgres/deadline';
import { acquireTaskLauncherConnection } from '../../src/server/postgres/taskLauncherAcquisition';

function gate<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function harness() {
  let now = 0;
  let wake: (() => void) | undefined;
  const clock = { now: () => now, schedule: (fn: () => void) => {
    wake = fn;
    return () => { if (wake === fn) wake = undefined; };
  } };
  return { clock, setTime: (value: number) => { now = value; }, fire: () => wake?.(), armed: () => !!wake };
}

it('does not ask for a connection if the monotonic deadline has already elapsed', async () => {
  const {clock} = harness();
  let calls = 0;
  const attempt = acquireTaskLauncherConnection(async () => { calls++; return { release() {} }; }, 0, clock);
  await expect(attempt.result).rejects.toBeInstanceOf(PostgresCommandTimeout);
  await expect(attempt.drained).resolves.toBe('not-acquired');
  expect(calls).toBe(0);
});

it('hands timely ownership to the caller without an early timer or helper release', async () => {
  const {clock, setTime, fire, armed} = harness();
  let released = 0;
  const client = { release() { released++; } };
  const pending = gate<typeof client>();
  const attempt = acquireTaskLauncherConnection(() => pending.promise, 10, clock);
  setTime(9);
  fire();
  expect(armed()).toBe(true);
  pending.resolve(client);
  await expect(attempt.result).resolves.toBe(client);
  await expect(attempt.drained).resolves.toBe('handed-off');
  expect(armed()).toBe(false);
  expect(released).toBe(0);
});

it('times out without retries and reports a late release failure only after it settles', async () => {
  const {clock, setTime, fire} = harness();
  const closed = gate<void>();
  const released = gate<void>();
  let calls = 0, releases = 0, queries = 0, drained = false;
  const client = { release() { releases++; released.resolve(); return closed.promise; }, query() { queries++; } };
  const pending = gate<typeof client>();
  const attempt = acquireTaskLauncherConnection(() => { calls++; return pending.promise; }, 10, clock);
  void attempt.drained.then(() => { drained = true; });
  const result = expect(attempt.result).rejects.toBeInstanceOf(PostgresCommandTimeout);
  await Promise.resolve();
  setTime(10);
  fire();
  await result;
  expect(drained).toBe(false);
  pending.resolve(client);
  await released.promise;
  expect(releases).toBe(1);
  expect(drained).toBe(false);
  closed.reject(new Error('late close failed'));
  await expect(attempt.drained).resolves.toBe('release-failed');
  expect({calls, releases, queries}).toEqual({calls:1, releases:1, queries:0});
});

it('releases an acquired connection after monotonic expiry even before the timer runs', async () => {
  const {clock, setTime, armed} = harness();
  const pending = gate<{ release(): void }>();
  let releases = 0;
  const attempt = acquireTaskLauncherConnection(() => pending.promise, 10, clock);
  const result = expect(attempt.result).rejects.toBeInstanceOf(PostgresCommandTimeout);
  await Promise.resolve();
  setTime(10);
  pending.resolve({ release() { releases++; } });
  await result;
  await expect(attempt.drained).resolves.toBe('released-late');
  expect({releases, armed:armed()}).toEqual({releases:1, armed:false});
});

it('propagates early failure but observes a late rejection without leaking', async () => {
  const {clock, setTime, fire} = harness();
  const failure = new Error('acquisition refused');
  const first = acquireTaskLauncherConnection(() => { throw failure; }, 10, clock);
  await expect(first.result).rejects.toBe(failure);
  await expect(first.drained).resolves.toBe('not-acquired');
  const pending = gate<{ release(): void }>();
  const late = acquireTaskLauncherConnection(() => pending.promise, 10, clock);
  const result = expect(late.result).rejects.toBeInstanceOf(PostgresCommandTimeout);
  await Promise.resolve();
  setTime(10);
  fire();
  await result;
  pending.reject(failure);
  await expect(late.drained).resolves.toBe('not-acquired');
  await new Promise<void>(resolve => setImmediate(resolve));
});
