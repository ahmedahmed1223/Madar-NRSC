import { afterEach, expect, it, vi } from 'vitest';
import type { Client } from 'pg';
import { compareIndexWrites } from './indexedTaskLauncherMeasurements';

afterEach(() => vi.unstubAllGlobals());

it.each([
  [503, { error: { code: 'DATABASE_BUSY', message: 'sensitive fixture text' } }, 'DATABASE_BUSY'],
  [200, { results: [{ ok: false, code: 'CONFLICT', current: { title: 'sensitive fixture text' } }] }, 'CONFLICT'],
  [200, { results: [{ ok: false, code: 'sensitive fixture text' }] }, 'UNKNOWN'],
] as const)('stops the control on the first failed operation (HTTP %i), exposing only its status and code', async (status, body, expected) => {
  const sql = { query: vi.fn().mockResolvedValue({ rows: [{ name: 'madar_test_000000000000' }] }) };
  const request = vi.fn().mockResolvedValue({ status, json: async () => body });
  vi.stubGlobal('fetch', request);
  await expect(compareIndexWrites(sql as unknown as Client, 'http://127.0.0.1', 'private-cookie'))
    .rejects.toThrow(new RegExp(`^Index control write failed: index-ab-0-0 index=false HTTP=${status} code=${expected} elapsedMs=[0-9]+$`));
  expect(request).toHaveBeenCalledTimes(1);
  expect(sql.query).toHaveBeenCalledTimes(1);
});
