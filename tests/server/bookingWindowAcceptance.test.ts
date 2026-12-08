import type request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

type TestServer = Awaited<ReturnType<typeof createTestServer>>;
let server: TestServer;
let producer: request.Agent;
let journalist: request.Agent;
beforeAll(async () => {
  server = await createTestServer();
  producer = await loginAgent(server.app, 'producer@akhbar.tv');
  journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
});
afterAll(() => server?.close());

function booking(id: string, start: string, end: string) {
  return { id, resourceId: 'res-studio-2', title: 'حجز اختبار الفترة', start, end, status: 'CONFIRMED' };
}
async function write(agent: request.Agent, d: ReturnType<typeof booking>, options?: { baseV?: number; requestId?: string }) {
  const response = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
    ops: [{ c: 'bookings', op: 'upsert', id: d.id, d, ...options }],
  });
  expect(response.status).toBe(200);
  return response.body.results[0];
}

describe('F03 bookings hold one explicit instant window across clients', () => {
  it('refuses timezone-free, date-only, and impossible calendar values at the authenticated write boundary', async () => {
    const badStamps = [
      ['2030-02-10T09:00:00', '2030-02-10T11:00:00'],
      ['2030-02-10', '2030-02-11'],
      ['2030-02-30T12:00:00+02:00', '2030-03-02T13:00:00+02:00'],
    ];
    for (const [index, [start, end]] of badStamps.entries()) {
      const id = 'time-f03-invalid-' + index;
      expect(await write(producer, booking(id, start, end))).toMatchObject({
        ok: false, message: expect.stringContaining('فرق التوقيت'),
      });
      expect(server.db.getRow('bookings', id)).toBeNull();
    }
  });

  it('allows the owner to cancel an older local-time booking without promoting it back to active', async () => {
    const user = server.db.findUserIdByEmail('producer@akhbar.tv')!;
    const data = { ...booking('time-f03-legacy', '2035-08-02T10:00:00', '2035-08-02T11:00:00'), bookedById: user };
    const historical = server.db.writeRow('bookings', data.id, data, 0, user);
    const cancelled = await write(producer, { ...data, status: 'CANCELLED' }, { baseV: historical.v });
    expect(cancelled).toMatchObject({ ok: true, row: { d: { status: 'CANCELLED' } } });
    expect(await write(producer, data, { baseV: cancelled.row.v })).toMatchObject({
      ok: false, message: expect.stringContaining('فرق التوقيت'),
    });
    expect(server.db.getRow('bookings', data.id)?.d.status).toBe('CANCELLED');
  });

  it('blocks concurrent overlaps expressed in different offsets, fences retries, and frees the slot only for a valid cancellation', async () => {
    const planned = [
      { agent: producer, data: booking('time-f03-producer', '2032-02-29T10:00:00+02:00', '2032-02-29T11:00:00+02:00'), requestId: 'a'.repeat(32) },
      { agent: journalist, data: booking('time-f03-journalist', '2032-02-29T08:00:00Z', '2032-02-29T09:00:00Z'), requestId: 'b'.repeat(32) },
    ];
    const results = await Promise.all(planned.map(({ agent, data, requestId }) => write(agent, data, { requestId })));
    expect(results.filter(result => result.ok)).toHaveLength(1);
    const win = results.findIndex(result => result.ok);
    const winner = planned[win];
    const other = planned[1 - win];
    const row = server.db.getRow('bookings', winner.data.id)!;
    expect(Date.parse(row.d.start)).toBe(Date.parse('2032-02-29T08:00:00Z'));
    expect(Date.parse(row.d.end)).toBe(Date.parse('2032-02-29T09:00:00Z'));
    expect(results[1 - win]).toMatchObject({ ok: false, code: 'INVALID' });

    const replays = await Promise.all([
      write(winner.agent, winner.data, { requestId: winner.requestId }),
      write(other.agent, other.data, { requestId: other.requestId }),
    ]);
    if (server.db.engine === 'postgresql') expect(replays[0]).toMatchObject({ ok: true, row: { v: row.v } });
    else expect(replays[0]).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(replays[1]).toMatchObject({ ok: false, code: 'INVALID' });
    expect(server.db.getRow('bookings', winner.data.id)?.v).toBe(row.v);
    expect(server.db.getRow('bookings', other.data.id)).toBeNull();
    const endTouch = booking('time-f03-adjacent', '2032-02-29T12:00:00+03:00', '2032-02-29T13:00:00+03:00');
    expect(await write(other.agent, endTouch)).toMatchObject({ ok: true });

    const cancellation = { ...row.d, status: 'CANCELLED' };
    expect(await write(other.agent, cancellation, { baseV: row.v })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(server.db.getRow('bookings', row.id)?.d.status).toBe('CONFIRMED');
    expect(await write(winner.agent, cancellation, { baseV: row.v })).toMatchObject({ ok: true });
    expect(await write(other.agent, other.data)).toMatchObject({ ok: true });
    expect(server.db.getRow('bookings', row.id)?.d.status).toBe('CANCELLED');
    expect(server.db.getRow('bookings', other.data.id)?.d.status).toBe('CONFIRMED');
    expect(server.db.listBookingConflicts({ ...other.data, id: 'time-f03-query' }).map(item => item.id)).toEqual([other.data.id]);
  });
});
