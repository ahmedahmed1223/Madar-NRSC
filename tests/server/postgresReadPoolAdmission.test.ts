import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { PostgresReadPool } from '../../src/server/postgres/readPool';
import { createTaskSearchSaveGate } from '../../src/server/indexedTaskLauncherReader';

const { connect } = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock('pg', () => ({
  Pool: class {
    connect = connect;
    on = vi.fn();
    end = vi.fn();
  },
  types: { getTypeParser: vi.fn() },
}));

function delayedCheckout() {
  const client = { query: vi.fn().mockResolvedValue({ rows: [] }), release: vi.fn() };
  let checkout!: () => void;
  connect.mockImplementationOnce(() => new Promise(resolve => { checkout = () => resolve(client); }));
  return { client, ready: () => checkout() };
}

it('gives a save arriving during connection checkout priority before the first PostgreSQL statement', async () => {
  const pool = new PostgresReadPool('postgresql://unused', 'public', 1);
  const gate = createTaskSearchSaveGate();
  const { client, ready } = delayedCheckout();
  const deadlineAt = performance.now() + 1_000;
  const reading = pool.readBefore(session => session.all('SELECT 42'), deadlineAt, () => gate.waitUntilIdle(deadlineAt));
  await setImmediate();
  const finishSave = gate.startWrite();
  ready();
  try {
    await setImmediate();
    expect(client.query).not.toHaveBeenCalled();
  } finally {
    finishSave();
    await reading.result;
    await reading.drained;
    await pool.close();
  }
  expect(client.query.mock.calls.map(([statement]) => statement)).toContain('SELECT 42');
  expect(client.release).toHaveBeenCalledTimes(1);
});

it('drains a refused checkout without sending BEGIN or removing a healthy connection', async () => {
  const pool = new PostgresReadPool('postgresql://unused', 'public', 1);
  const { client, ready } = delayedCheckout();
  const deadlineAt = performance.now() + 1_000;
  const reading = pool.readBefore(session => session.all('SELECT 42'), deadlineAt, async () => false);
  await setImmediate();
  ready();
  try {
    await expect(reading.result).rejects.toThrow();
    await reading.drained;
    expect(client.query).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledExactlyOnceWith(false);
  } finally {
    await pool.close();
  }
});
