import { expect, it, vi } from 'vitest';
import { reserveGatewayAttempt, type GatewayAttemptPin } from '../../src/server/aiGatewayAttemptQuota';
import { NewsroomDatabase } from '../../src/server/db';
import { createTestServer } from '../helpers';

it('holds one durable same-day request receipt without replay and fails closed at the quota boundary', async () => {
  const server = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  const { db } = server;
  const now = Date.parse('2026-12-09T10:00:00Z');
  const pin = {
    databaseId: db.dbId, actorId: 'usr-2', stationId: 'gaza', departmentId: 'newsroom',
    feature: 'newsroom', requestId: 'request-1', attemptId: 'attempt-1', utcDay: '2026-12-09',
  } as const;
  const verify = vi.fn((): typeof pin | undefined => pin);
  const fetchOnlyIfBug = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No egress expected'));
  try {
    const call = (attempt: GatewayAttemptPin = pin, clock = now, limit = 1) =>
      reserveGatewayAttempt(db, attempt, () => {
        const grant = verify();
        return grant ? { pin: attempt, dailyLimit: limit } : undefined;
      }, clock);
    expect(call(pin, now, 0)).toEqual({ kind: 'budget-exhausted' });
    expect(call()).toEqual({ kind: 'recorded' });
    expect(call()).toEqual({ kind: 'duplicate' });
    const secondHandle = new NewsroomDatabase(server.dir);
    try {
      expect(reserveGatewayAttempt(secondHandle, pin, () => ({ pin, dailyLimit: 1 }), now)).toEqual({ kind: 'duplicate' });
    } finally { secondHandle.close(); }
    expect(call({ ...pin, attemptId: 'another-attempt' })).toEqual({ kind: 'conflict' });
    expect(call({ ...pin, attemptId: 'attempt-2', requestId: 'request-2' })).toEqual({ kind: 'budget-exhausted' });
    expect(call(pin, now + 86_400_000)).toEqual({ kind: 'unavailable' });
    expect(call({ ...pin, databaseId: 'different-installation' })).toEqual({ kind: 'unavailable' });
    expect(call({ ...pin, actorId: 'another-actor' })).toEqual({ kind: 'unavailable' });
    verify.mockReturnValueOnce(undefined);
    expect(call()).toEqual({ kind: 'unavailable' });
    expect(fetchOnlyIfBug).not.toHaveBeenCalled();
  } finally {
    fetchOnlyIfBug.mockRestore();
    server.close();
  }
});
