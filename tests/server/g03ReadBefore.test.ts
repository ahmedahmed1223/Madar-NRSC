import { expect, it } from 'vitest';
import { PostgresCommandTimeout } from '../../src/server/postgres/deadline';
import { PostgresReadPool } from '../../src/server/postgres/readPool';
import { assertOwnedCluster, fixtureOptIn } from './g03DomainGuard';

const keys = ['MADAR_G03_DOMAIN_URL', 'MADAR_G03_OWNER_NONCE', 'MADAR_G03_CLUSTER_DIR', 'MADAR_G03_DISK_ROOT'];
function gate() {
  let open!: () => void;
  const promise = new Promise<void>(resolve => { open = resolve; });
  return { open, promise };
}

it.skipIf(keys.every(key => process.env[key] === undefined))('uses one absolute owned PG19 read budget across checkout, command, and actual drain', async () => {
  const {url, nonce} = fixtureOptIn(process.env)!;
  await assertOwnedCluster(url, nonce);
  const reader = new PostgresReadPool(url, 'public', 1);
  const occupying = gate(), entered = gate();
  const commandEntered = gate(), commandMayStart = gate();
  let callbackStarts = 0;
  try {
    const oldRead = reader.read(async session => {
      await session.all('SELECT 1');
      entered.open();
      await occupying.promise;
    });
    await entered.promise;
    try {
      const missed = reader.readBefore(async () => { callbackStarts++; }, performance.now()+80);
      let drained = false;
      void missed.drained.then(() => { drained = true; });
      await expect(missed.result).rejects.toBeInstanceOf(PostgresCommandTimeout);
      expect(drained).toBe(false);
      const busy = reader.readBefore(async () => { callbackStarts++; }, performance.now()+1000);
      await expect(busy.result).rejects.toThrow('Absolute-budget read already pending');
      await busy.drained;
      occupying.open();
      await oldRead;
      await missed.drained;
      expect(callbackStarts).toBe(0);
      expect(drained).toBe(true);
    } finally { occupying.open(); }

    let commandError: unknown;
    let originalBackend: number | undefined;
    const started = performance.now();
    const deadline = started+300;
    const slow = reader.readBefore(async session => {
      originalBackend = (await session.all<{ pid: number }>('SELECT pg_backend_pid() AS pid'))[0].pid;
      commandEntered.open();
      await commandMayStart.promise;
      try { await session.all('SELECT pg_sleep(1)'); }
      catch (error) { commandError = error; throw error; }
    }, deadline);
    const commandResult = expect(slow.result).rejects.toBeInstanceOf(PostgresCommandTimeout);
    try {
      await commandEntered.promise;
      // Consume part of the same budget before starting a command; it cannot
      // get a fresh timeout window even though the connection already exists.
      await new Promise(resolve => setTimeout(resolve, Math.max(0, deadline-performance.now()-65)));
      commandMayStart.open();
      await commandResult;
      await slow.drained;
      expect(commandError).toBeInstanceOf(PostgresCommandTimeout);
      const next = reader.readBefore(session => session.all<{ pid: number }>('SELECT pg_backend_pid() AS pid'), performance.now()+1000);
      expect((await next.result)[0].pid).not.toBe(originalBackend);
      await next.drained;
    } finally { commandMayStart.open(); await slow.drained; }
  } finally { occupying.open(); commandMayStart.open(); await reader.close(); }
}, 10000);
