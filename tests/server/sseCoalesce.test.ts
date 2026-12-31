import { AsyncResource } from 'node:async_hooks';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { changeBus, createRevCoalescer, SSE_REV_COALESCE_MS } from '../../src/server/sync';
import { createTestServer, DEMO_PASSWORD, listen } from '../helpers';

describe('SSE changeBus rev coalescing', () => {
  it('coalesces rapid rev pushes into a single flush with the latest rev and cancels cleanly', () => {
    vi.useFakeTimers();
    try {
      const flushed: number[] = [];
      const coalescer = createRevCoalescer((rev) => flushed.push(rev), SSE_REV_COALESCE_MS);

      for (let i = 1; i <= 50; i++) coalescer.push(100 + i);
      expect(flushed).toEqual([]);

      vi.advanceTimersByTime(SSE_REV_COALESCE_MS - 1);
      expect(flushed).toEqual([]);

      vi.advanceTimersByTime(1);
      expect(flushed).toEqual([150]);

      // Subsequent burst flushes independently with latest value.
      coalescer.push(151);
      coalescer.push(152);
      vi.advanceTimersByTime(SSE_REV_COALESCE_MS);
      expect(flushed).toEqual([150, 152]);

      // Cancelling before timer fires drops pending flush without leaking timers.
      coalescer.push(200);
      coalescer.cancel();
      vi.advanceTimersByTime(SSE_REV_COALESCE_MS * 2);
      expect(flushed).toEqual([150, 152]);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('over live /api/v1/data/stream HTTP connection', () => {
    let srv: Awaited<ReturnType<typeof createTestServer>>;
    let httpSrv: Awaited<ReturnType<typeof listen>>;
    let cookie: string;

    beforeAll(async () => {
      srv = await createTestServer();
      httpSrv = await listen(srv.app);
      const loginRes = await fetch(`${httpSrv.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-NRCS-Client': 'web' },
        body: JSON.stringify({ email: 'editor@akhbar.tv', password: DEMO_PASSWORD }),
      });
      expect(loginRes.status).toBe(200);
      cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
    });

    afterAll(async () => {
      await httpSrv.close();
      srv.close();
    });

    it.each(['active maintenance', 'changed epoch', 'transient read failure'])('closes and cleans up the detached stream on %s, then permits reconnect', async (fault) => {
      const controller = new AbortController();
      const nativeInterval = globalThis.setInterval;
      let runHeartbeat: (() => void) | undefined;
      const interval = vi.spyOn(globalThis, 'setInterval').mockImplementation((callback, ms, ...args) => {
        if (ms === 25_000) runHeartbeat = AsyncResource.bind(() => callback(...args));
        return nativeInterval(callback, ms, ...args);
      });
      const revListeners = changeBus.listenerCount('rev');
      const sessionListeners = changeBus.listenerCount('session-revoked');
      try {
        const res = await fetch(httpSrv.baseUrl + '/api/v1/data/stream', {
          headers: { Cookie: cookie }, signal: controller.signal,
        });
        expect(res.status).toBe(200);
        const reader = res.body!.getReader();
        try {
          const first = await reader.read();
          expect(new TextDecoder().decode(first.value)).toContain('event: rev');
          expect(runHeartbeat).toBeDefined();
          expect(changeBus.listenerCount('rev')).toBe(revListeners + 1);

          // The timer captures the async context of the detached HTTP request.
          // A completed maintenance session advances the database epoch.
          if (fault === 'active maintenance') {
            await srv.db.maintenance.exclusive(async () => {
              expect(() => runHeartbeat!()).not.toThrow();
            });
          } else if (fault === 'changed epoch') {
            await srv.db.maintenance.exclusive(async () => undefined);
            expect(() => runHeartbeat!()).not.toThrow();
          } else {
            const sessionRead = vi.spyOn(srv.db, 'getSession').mockImplementationOnce(() => {
              throw new Error('Synthetic temporary database failure');
            });
            try { expect(() => runHeartbeat!()).not.toThrow(); }
            finally { sessionRead.mockRestore(); }
          }
          expect((await reader.read()).done).toBe(true);
          await vi.waitFor(() => {
            expect(changeBus.listenerCount('rev')).toBe(revListeners);
            expect(changeBus.listenerCount('session-revoked')).toBe(sessionListeners);
          });
          // A fresh request obtains the new scope and can reconnect.
          const reconnect = await fetch(httpSrv.baseUrl + '/api/v1/data/stream', {
            headers: { Cookie: cookie }, signal: controller.signal,
          });
          expect(reconnect.status).toBe(200);
          await reconnect.body!.cancel();
        } finally {
          await reader.cancel().catch(() => undefined);
        }
      } finally {
        controller.abort();
        interval.mockRestore();
        await vi.waitFor(() => expect(changeBus.listenerCount('rev')).toBe(revListeners));
      }
    });

    it('coalesces 50 rapid changeBus rev emissions into a single SSE rev event with the latest rev', async () => {
      const controller = new AbortController();
      const res = await fetch(`${httpSrv.baseUrl}/api/v1/data/stream`, {
        headers: { Cookie: cookie },
        signal: controller.signal,
      });
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();

      let buffer = '';
      const readUntil = async (predicate: (text: string) => boolean, timeoutMs = 2000) => {
        const deadline = Date.now() + timeoutMs;
        while (!predicate(buffer)) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) throw new Error(`Timed out waiting for SSE data. Buffer:\n${buffer}`);
          const chunk = await Promise.race([
            reader.read(),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('SSE read timeout')), remaining)),
          ]);
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
        }
      };

      // Wait for initial handshake rev event.
      await readUntil((text) => text.includes('event: rev\n'));
      const afterHandshake = buffer.length;

      // Emit a burst of 50 rapid revisions.
      const baseRev = 10_000;
      for (let i = 1; i <= 50; i++) {
        changeBus.emit('rev', baseRev + i);
      }

      // Wait for the coalesced event to arrive (within 80ms + margin).
      await readUntil((text) => text.slice(afterHandshake).includes(`data: ${baseRev + 50}\n\n`), 1000);

      // Give a brief window to confirm no extra stray rev events arrive.
      await new Promise((r) => setTimeout(r, SSE_REV_COALESCE_MS + 40));

      const burstPayload = buffer.slice(afterHandshake);
      const revEvents = [...burstPayload.matchAll(/event: rev\ndata: (\d+)\n\n/g)].map((m) => Number(m[1]));
      expect(revEvents).toEqual([baseRev + 50]);

      controller.abort();
      await reader.cancel().catch(() => undefined);
    });
  });
});

it('merges changed collection hints and falls back to unscoped updates when any producer omits them', () => {
  vi.useFakeTimers();
  try {
    const flush = vi.fn();
    const coalescer = createRevCoalescer(flush);
    coalescer.push(1, ['tasks']); coalescer.push(2, ['tasks', 'notifications']);
    vi.advanceTimersByTime(SSE_REV_COALESCE_MS);
    expect(flush).toHaveBeenLastCalledWith(2, ['notifications', 'tasks']);
    coalescer.push(3, ['tasks']); coalescer.push(4);
    vi.advanceTimersByTime(SSE_REV_COALESCE_MS);
    expect(flush).toHaveBeenLastCalledWith(4);
    coalescer.cancel();
  } finally { vi.useRealTimers(); }
});
