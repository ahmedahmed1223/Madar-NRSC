import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { PostgresReadPool } from '../../src/server/postgres/readPool';
import * as statements from '../../src/server/postgres/statements';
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

it('reuses compiled search SQL without retaining the previous principal or skipping bind checks', async () => {
  const pool = new PostgresReadPool('postgresql://unused', 'public', 1, 1, {reuseSql: true});
  const client = {query: vi.fn().mockResolvedValue({rows: []}), release: vi.fn()};
  connect.mockResolvedValueOnce(client).mockResolvedValueOnce(client).mockResolvedValueOnce(client);
  const sql = 'SELECT id FROM users WHERE id=?';
  const compiler = vi.spyOn(statements,'compilePostgresStatement');
  try {
    await pool.read(session => session.all(sql,'one'));
    await pool.read(session => session.all(sql,'two'));
    await expect(pool.read(session => session.all(sql))).rejects.toThrow('Expected 1 PostgreSQL parameters');
    const reads = client.query.mock.calls.filter(([text]) => text.startsWith('SELECT id FROM users'));
    expect(reads).toEqual([['SELECT id FROM users WHERE id=$1',['one']],['SELECT id FROM users WHERE id=$1',['two']]]);
    expect(client.release).toHaveBeenCalledTimes(3);
    expect(compiler).toHaveBeenCalledTimes(1);
  } finally {
    compiler.mockRestore();
    await pool.close();
  }
});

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
