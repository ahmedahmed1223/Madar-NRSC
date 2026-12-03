import { expect, it } from 'vitest';
import { DatabaseMaintenance, DatabaseMaintenanceBusy } from '../../src/server/databaseMaintenance';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

it('drains admitted background work before letting a restore take its safety snapshot', async () => {
  const gate = new DatabaseMaintenance();
  const existing = deferred();
  const events: string[] = [];
  const job = gate.background(async () => {
    await existing.promise;
    gate.checkConnection();
    events.push('last admitted write');
  });
  const restore = gate.exclusive(async () => {
    gate.checkConnection();
    events.push('snapshot');
  });
  expect(gate.paused).toBe(true);
  await expect(gate.background(async () => { events.push('unexpected write'); })).resolves.toBeUndefined();
  expect(events).toEqual([]);
  existing.resolve();
  await Promise.all([job, restore]);
  expect(events).toEqual(['last admitted write', 'snapshot']);
  expect(gate.paused).toBe(false);
});

it('rejects late database access from a disconnected request across the restore boundary', async () => {
  const gate = new DatabaseMaintenance();
  const resume = deferred();
  const lateAccess = deferred();
  gate.request(release => {
    void resume.promise.then(() => gate.checkConnection()).then(lateAccess.resolve, lateAccess.reject);
    release();
  });
  await gate.exclusive(async () => gate.checkConnection());
  resume.resolve();
  await expect(lateAccess.promise).rejects.toBeInstanceOf(DatabaseMaintenanceBusy);
  expect(() => gate.checkConnection()).not.toThrow();
});

it('reopens admission after a drain timeout without entering the restore', async () => {
  const gate = new DatabaseMaintenance();
  const existing = deferred();
  const job = gate.background(() => existing.promise);
  let replaced = false;
  await expect(gate.exclusive(async () => { replaced = true; }, 5)).rejects.toBeInstanceOf(DatabaseMaintenanceBusy);
  expect(replaced).toBe(false);
  expect(gate.paused).toBe(false);
  existing.resolve();
  await job;
});
