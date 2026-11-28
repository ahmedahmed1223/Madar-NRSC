import { expect, it } from 'vitest';
import { runRetention } from '../../src/server/retention';
import { createTestServer, loginAgent } from '../helpers';

async function fixture() {
  const server = await createTestServer();
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', settings.id, {
    ...settings.d,
    stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] },
      { id: 'beirut', name: 'بيروت', linkedIds: [] },
      { id: 'istanbul', name: 'إسطنبول', linkedIds: [] },
    ],
  }, settings.p, null);
  const editor = db.getRow('users', db.getCredentialsByEmail('editor@akhbar.tv')!.userId)!;
  db.writeRow('users', editor.id, { ...editor.d, role: 'STATION_MANAGER', customRoleId: undefined, stationId: 'beirut' }, editor.p, null);
  const timestamp = new Date().toISOString();
  db.writeRow('resources', 'scoped-resource-test', {
    id: 'scoped-resource-test', kind: 'CAMERA', name: 'مورد ميداني', stationId: 'gaza', isActive: true,
    createdAt: timestamp, updatedAt: timestamp,
  }, 0, null);
  db.writeRow('bookings', 'scoped-booking-test', {
    id: 'scoped-booking-test', resourceId: 'scoped-resource-test', title: 'حجز ميداني',
    start: timestamp, end: new Date(Date.now() + 3_600_000).toISOString(),
    status: 'CONFIRMED', createdAt: timestamp, updatedAt: timestamp,
  }, 0, null);
  db.writeRow('stories', 'scoped-coverage-test', {
    id: 'scoped-coverage-test', title: 'تغطية ميدانية', status: 'ACTIVE', stationId: 'gaza',
  }, 0, null);
  return server;
}

it('keeps a trashed station resource that scoped bookings still reference and hides orphaned bookings', async () => {
  const server = await fixture();
  try {
    const row = server.db.getRow('resources', 'scoped-resource-test')!;
    server.db.writeRow('resources', row.id, { ...row.d, deletedAt: new Date(Date.now() - 45 * 86_400_000).toISOString() }, row.p, null);
    runRetention(server.db, server.dir, { trashDays: 30, notificationDays: 0, logDays: 0, auditLogDays: 0 });
    expect(server.db.getRow('resources', row.id)?.d).toMatchObject({ stationId: 'gaza', deletedAt: expect.any(String) });

    server.db.writeRow('bookings', 'orphan-booking-test', { id: 'orphan-booking-test', resourceId: 'missing-resource', title: 'حجز من دون مورد' }, 0, null);
    const outside = await loginAgent(server.app, 'editor@akhbar.tv');
    const data = await outside.get('/api/v1/data');
    expect(data.status).toBe(200);
    expect(data.body.collections.bookings.map((item: { id: string }) => item.id)).not.toContain('scoped-booking-test');
    expect(data.body.collections.bookings.map((item: { id: string }) => item.id)).not.toContain('orphan-booking-test');
    const removal = await outside.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
      ops: [{ c: 'bookings', id: 'orphan-booking-test', op: 'delete' }],
    });
    expect(removal.body.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });

    const booking = server.db.getRow('bookings', 'scoped-booking-test')!;
    server.db.writeRow('bookings', booking.id, {
      ...booking.d, deletedAt: new Date(Date.now() - 45 * 86_400_000).toISOString(),
    }, booking.p, null);
    runRetention(server.db, server.dir, { trashDays: 30, notificationDays: 0, logDays: 0, auditLogDays: 0 });
    runRetention(server.db, server.dir, { trashDays: 30, notificationDays: 0, logDays: 0, auditLogDays: 0 });
    expect(server.db.getRow('resources', row.id)).toBeNull();
  } finally {
    server.close();
  }
});

it('sends deletion IDs for station-bound coverage, resources and bookings only to authorized readers', async () => {
  const server = await fixture();
  try {
    const inside = await loginAgent(server.app, 'admin@akhbar.tv');
    const outside = await loginAgent(server.app, 'editor@akhbar.tv');
    const insideData = (await inside.get('/api/v1/data')).body;
    const outsideData = (await outside.get('/api/v1/data')).body;
    server.db.deleteRow('bookings', 'scoped-booking-test', null);
    server.db.deleteRow('resources', 'scoped-resource-test', null);
    server.db.deleteRow('stories', 'scoped-coverage-test', null);
    const targets = ['scoped-booking-test', 'scoped-resource-test', 'scoped-coverage-test'];
    const insideChanges = await inside.get('/api/v1/data/changes').query({ since: insideData.rev, access: insideData.access });
    expect(insideChanges.body.changes.filter((row: { id: string }) => targets.includes(row.id))).toEqual(
      targets.map(id => expect.objectContaining({ id, deleted: true })),
    );
    expect(insideChanges.body.changes.filter((row: { id: string }) => targets.includes(row.id)).every((row: { d?: unknown }) => row.d === undefined)).toBe(true);
    const outsideChanges = await outside.get('/api/v1/data/changes').query({ since: outsideData.rev, access: outsideData.access });
    expect(outsideChanges.body.changes.filter((row: { id: string }) => targets.includes(row.id))).toEqual([]);
  } finally {
    server.close();
  }
});
