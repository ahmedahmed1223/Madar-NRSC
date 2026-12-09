import type request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let admin: request.Agent;
let producer: request.Agent;
let editor: request.Agent;
const resourceId = 'f03-local-camera';
const start = '2030-10-27T02:15:00+02:00';
const end = '2030-10-27T02:45:00+02:00';

beforeAll(async () => {
  server = await createTestServer();
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', settings.id, { ...settings.d, defaultTimezone: 'Europe/Berlin', stations: [
    { id: 'station-test-central', name: 'المركز', isMain: true, linkedIds: [] },
    { id: 'station-test-a', name: 'أ', linkedIds: [] },
    { id: 'station-test-b', name: 'ب', linkedIds: [] },
  ] }, settings.p, 'system');
  for (const [email, stationId] of [['producer@akhbar.tv', 'station-test-a'], ['editor@akhbar.tv', 'station-test-b']]) {
    const user = server.db.listCollection('users').find(row => row.d.email === email)!;
    server.db.writeRow('users', user.id, { ...user.d, stationId }, user.p, 'system');
  }
  server.db.writeRow('resources', resourceId, { id: resourceId, name: 'استوديو الاختبار', kind: 'STUDIO', isActive: true, stationId: 'station-test-a' }, 0, 'system');
  admin = await loginAgent(server.app, 'admin@akhbar.tv');
  producer = await loginAgent(server.app, 'producer@akhbar.tv');
  editor = await loginAgent(server.app, 'editor@akhbar.tv');
});
afterAll(() => server?.close());

async function write(agent: request.Agent, id: string, from: string, to: string, status = 'CONFIRMED') {
  return (await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
    ops: [{ c: 'bookings', id, op: 'upsert', d: { id, resourceId, title: 'وصف الحجز التجريبي', start: from, end: to, status } }],
  }).expect(200)).body.results[0];
}
const suggest = (agent: request.Agent, id = resourceId, from = start, to = end) =>
  agent.get('/api/v1/planning/booking-suggestion').query({ resourceId: id, start: from, end: to });

it('proposes the earliest same-duration window across a repeated hour without a hold or private metadata, then canonical booking arbitrates the race', async () => {
  expect(await write(admin, 'f03-blocker', '2030-10-27T02:00:00+02:00', '2030-10-27T02:15:00+01:00')).toMatchObject({ ok: true });
  expect(await write(admin, 'f03-cancelled', '2030-10-27T02:10:00+01:00', '2030-10-27T03:30:00+01:00', 'CANCELLED')).toMatchObject({ ok: true });
  const rev = server.db.currentRev();
  const caller = await suggest(producer).expect(200).expect('Cache-Control', 'private, no-store');
  const manager = await suggest(admin).expect(200);
  expect(caller.body).toEqual({ data: {
    kind: 'suggested', stationId: 'station-test-a', resourceId, timeZone: 'Europe/Berlin',
    start: '2030-10-27T01:15:00.000Z', end: '2030-10-27T01:45:00.000Z',
  } });
  expect(manager.body).toEqual(caller.body);
  expect(server.db.currentRev()).toBe(rev);
  expect(server.db.listBookingsForResource(resourceId)).toHaveLength(2);
  const results = await Promise.all([
    write(producer, 'f03-producer-booked', caller.body.data.start, caller.body.data.end),
    write(admin, 'f03-admin-booked', '2030-10-27T02:15:00+01:00', '2030-10-27T02:45:00+01:00'),
  ]);
  expect(results.filter(result => result.ok)).toHaveLength(1);
  expect(results.find(result => !result.ok)).toMatchObject({ code: 'INVALID', message: 'المورد محجوز في هذا الوقت' });
});

it('preserves station authorization and never treats unverified occupancy as free', async () => {
  const denied = await suggest(editor).expect(404);
  const missing = await suggest(editor, 'f03-missing').expect(404);
  expect(denied.body).toEqual(missing.body);
  await suggest(producer, resourceId, '2030-10-27T02:15:00', end).expect(400);
  const noConflict = await suggest(producer, resourceId, '2030-10-27T05:00:00Z', '2030-10-27T06:00:00Z').expect(200);
  expect(noConflict.body).toEqual({ data: { kind: 'noConflict' } });
  server.db.writeRow('bookings', 'f03-legacy', { id: 'f03-legacy', resourceId, status: 'TENTATIVE', start: '2030-10-27T02:00:00', end: '2030-10-27T02:20:00' }, 0, 'system');
  const unknown = await suggest(producer).expect(200);
  expect(unknown.body).toEqual({ data: { kind: 'unknown' } });
});
