import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as heldLocks from '../../src/services/heldLocks';
import { readFileSync } from 'node:fs';

const firstScope = { userId: 'fixture-old-user', dbId: 'fixture-db-a' };
const otherScope = { userId: 'fixture-other-user', dbId: 'fixture-db-b' };
const id = 'news:fixture-story';

beforeEach(() => {
  const values = new Map<string,string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('startup lock release transport', () => {
  it('keeps the entry independent of the monolithic workspace API', () => {
    const source = readFileSync('src/main.tsx', 'utf8');
    expect(source).not.toMatch(/from\s+['"]\.\/services\/api['"]/);
    expect(typeof heldLocks.releaseLockIdOnServer).toBe('function');
  });

  it('releases the exact recorded account and database scope without using a new login', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    heldLocks.rememberHeldLock(id, firstScope);
    heldLocks.rememberHeldLock(id, firstScope);
    heldLocks.rememberHeldLock(id, otherScope);
    const pending = heldLocks.takeOrphanedLocks();
    expect(pending).toEqual([{ id, scope: firstScope }, { id, scope: otherScope }]);
    expect(heldLocks.takeOrphanedLocks()).toEqual([]);
    for (const lease of pending) expect(await heldLocks.releaseLockIdOnServer(lease.id, lease.scope)).toBe(true);
    expect(fetch.mock.calls).toEqual([firstScope, otherScope].map(syncScope => [
      '/api/v1/data/locks/release',
      { method: 'POST', keepalive: true, credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-NRCS-Client': 'web' },
        body: JSON.stringify({ id, syncScope }) },
    ]));
  });

  it('returns false on refusal or unavailable network without retries', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockRejectedValueOnce(new Error('offline'));
    vi.stubGlobal('fetch', fetch);
    expect(await heldLocks.releaseLockIdOnServer(id, firstScope)).toBe(false);
    expect(await heldLocks.releaseLockIdOnServer(id, firstScope)).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('ignores legacy unscoped lock records and retains only exact forgotten scope', () => {
    sessionStorage.setItem('nrcs-held-locks:v2', JSON.stringify([{ id }, { id, scope: firstScope }, { id, scope: otherScope }]));
    heldLocks.forgetHeldLock(id, firstScope);
    expect(heldLocks.takeOrphanedLocks()).toEqual([{ id, scope: otherScope }]);
  });
});
