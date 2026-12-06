import { afterEach, expect, it, vi } from 'vitest';

const { connect, query, release } = vi.hoisted(() => ({ connect: vi.fn(), query: vi.fn(), release: vi.fn() }));

vi.mock('pg', () => ({ Pool: class { connect = connect; on = vi.fn(); end = vi.fn(); } }));

import { PostgresWritePool } from '../../src/server/postgres/writePool';

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it('evicts a stalled native writer without retrying the ambiguous command', async () => {
  vi.useFakeTimers();
  const writer = new PostgresWritePool('postgresql://fixture');
  connect.mockResolvedValue({ query, release });
  query.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce({ rows: [{ ok: true }] });

  const failed = expect(writer.command('SELECT @value', { value: 'first' })).rejects.toThrow('response deadline');
  await vi.advanceTimersByTimeAsync(10_000);
  await failed;

  expect(query).toHaveBeenCalledExactlyOnceWith('SELECT $1', ['first']);
  expect(release).toHaveBeenCalledWith(true);

  await expect(writer.command('SELECT @value', { value: 'second' })).resolves.toEqual({ ok: true });
  expect(release).toHaveBeenLastCalledWith(false);
});
