import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { sendGuestReminders } from '../../src/server/guestReminders';
import { reporterBusy, studioBusy } from '../../src/shared/bookingSchedule';
import { showBookingConflict } from '../../src/server/bookingSchedule';

let server: Awaited<ReturnType<typeof createTestServer>>;
let producer: Awaited<ReturnType<typeof loginAgent>>;
const night = { id: 'night-9', title: 'الحلقة الليلية', broadcastDate: '2030-01-02', startTime: '00:10',
  durationMinutes: 40, producerId: 'usr-1', status: 'READY', studioName: 'استديو الضيوف' };
const studio = { id: 'studio-9', kind: 'STUDIO', name: night.studioName, isActive: true };
const booking = { id: 'booking-9', title: 'اختبار', resourceId: studio.id, status: 'CONFIRMED',
  start: '2030-01-01T21:30:00Z', end: '2030-01-01T22:30:00Z' };

beforeAll(async () => {
  server = await createTestServer();
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', settings.id, { ...settings.d, defaultTimezone: 'Europe/Istanbul' }, settings.p, null);
  for (const resource of [studio, { ...studio, id: 'live-9', kind: 'LIVE_UNIT' }, { ...studio, id: 'edit-9', kind: 'EDIT_SUITE' }]) {
    db.writeRow('resources', resource.id, resource, 0, null);
  }
  producer = await loginAgent(server.app, 'producer@akhbar.tv');
});
afterAll(() => server?.close());

async function submit(d: Record<string, unknown>) {
  const response = await producer.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
    .send({ ops: [{ c: 'bookings', op: 'upsert', id: d.id, d }] });
  expect(response.status).toBe(200);
  return response.body.results[0];
}

it('notifies the person responsible once, at thirty minutes across midnight, without private details', () => {
  const { db } = server;
  const guest = { guestId: 'g1', guestName: 'ضيف', phone: '00000000000', bookingStatus: 'CONFIRMED' };
  const save = (patch: Record<string, unknown>) => db.writeRow('episodes', night.id,
    { ...night, guests: [guest, { ...guest, guestId: 'g2', bookingStatus: 'ARRIVED' },
      { ...guest, guestId: 'g3', bookingStatus: 'DECLINED' }, { ...guest, guestId: 'g4', contactOwnerId: 'missing' }], ...patch }, 1, null);
  const at = Date.parse('2030-01-01T20:40:00Z');
  save({});
  expect(sendGuestReminders(db, at - 1)).toBe(0);
  expect(sendGuestReminders(db, at)).toBe(1);
  expect(sendGuestReminders(db, at + 60_000)).toBe(0);
  save({ title: 'عنوان جديد' });
  expect(sendGuestReminders(db, at + 60_000)).toBe(0);
  save({ startTime: '00:11', status: 'CANCELLED' });
  expect(sendGuestReminders(db, at + 60_000)).toBe(0);
  save({ startTime: '00:11' });
  expect(sendGuestReminders(db, at + 60_000)).toBe(1);
  const notices = db.listCollection('notifications').filter(row => row.d.linkUrl === '/episodes/' + night.id);
  expect(notices).toHaveLength(2);
  expect(notices[0].d).toMatchObject({ userId: 'usr-1', inAppOnly: true });
  expect(JSON.stringify(notices)).not.toContain(guest.phone);
});

it('reserves the broadcast slot both ways, allowing its own linked studio and touching boundaries', async () => {
  const { db } = server;
  db.writeRow('episodes', night.id, night, 1, null);
  expect(await submit(booking)).toMatchObject({ ok: false, code: 'INVALID', message: studioBusy });
  expect(db.getRow('bookings', booking.id)).toBeNull();
  expect(await submit({ ...booking, link: { kind: 'episode', id: 'missing-show', title: 'غير موجودة' } }))
    .toMatchObject({ ok: false, code: 'FORBIDDEN' });
  const hidden = { ...night, id: 'hidden-9', stationId: 'station-not-shared', studioName: 'استديو آخر' };
  db.writeRow('episodes', hidden.id, hidden, 1, null);
  expect(await submit({ ...booking, link: { kind: 'episode', id: hidden.id, title: 'محدودة' } }))
    .toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(await submit({ ...booking, link: { kind: 'episode', id: night.id, title: night.title } })).toMatchObject({ ok: true });
  expect(await submit({ ...booking, id: 'later-9', start: booking.end, end: '2030-01-01T23:00:00Z' })).toMatchObject({ ok: true });
  const another = { ...night, id: 'another-9', startTime: '00:45' };
  expect(showBookingConflict(db, undefined, another, () => [studio as any])).toContain('محجوز');
  expect(showBookingConflict(db, night, { ...night, title: 'تعديل' }, () => [studio as any])).toBeUndefined();
});

it('rejects a second assignment of a reporter on a different resource, without blocking the end boundary', async () => {
  const reporter = server.db.listCollection('users').find(row => row.d.role === 'REPORTER')!;
  const data = { ...booking, assigneeId: reporter.id };
  const first = { ...data, id: 'live-book-9', resourceId: 'live-9' };
  const second = { ...data, id: 'edit-book-9', resourceId: 'edit-9' };
  const results = await Promise.all([submit(first), submit(second)]);
  expect(results.filter(row => row.ok)).toHaveLength(1);
  expect(results.find(row => !row.ok)).toMatchObject({ code: 'INVALID', message: reporterBusy });
  expect(await submit({ ...second, id: 'edit-book-9-after', start: booking.end, end: '2030-01-01T23:00:00Z' })).toMatchObject({ ok: true });
});
