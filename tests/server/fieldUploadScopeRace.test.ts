import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { sizedMp4Fixture } from '../uploadFixtures';
import { destinationBinding, storeMediaDestinations, type MediaDestination } from '../../src/server/mediaDestinations';
import { issueIntakeTicket } from '../../src/server/externalIntakeTickets';
import { registerManagedDestination } from '../../src/server/managedMediaDestination';

const provider = vi.hoisted(() => ({ writes: vi.fn(async () => { throw new Error('fixture may not write to a provider'); }) }));
vi.mock(import('../../src/server/mediaDestinations'), async original => ({ ...await original(), uploadToDestination: provider.writes }));
const headers = { 'X-NRCS-Client': 'web' };
const uploads = '/api/v1/media/resumable';
const intake = '/api/v1/external-intake';
const first = 'fixture-signal-north';
const second = 'fixture-signal-south';

function prepareStations(db: Awaited<ReturnType<typeof createTestServer>>['db']) {
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', settings.id, { ...settings.d, stationGroups: [], stations: [
    { id: first, name: 'محطة اختبار شمالية', linkedIds: [] },
    { id: second, name: 'محطة اختبار جنوبية', linkedIds: [] },
  ] }, settings.p, null);
  for (const [id, stationId] of [['usr-7', first], ['usr-6', second]]) {
    const row = db.getRow('users', id)!;
    db.writeRow('users', id, { ...row.d, stationId, departmentId: 'montage', managedStationIds: [], managedGroupIds: [],
      customPermissions: ['media.view', 'media.upload', 'tasks.view', '!tasks.create_assign'] }, row.p, null);
  }
}

for (const change of ['member-revoked', 'binding-renamed'] as const) {
  it(`refuses staged status/bytes after ${change} and neither writes externally nor loses the committed chunk`, async () => {
    const { app, db, dir, close } = await createTestServer();
    try {
      provider.writes.mockClear();
      prepareStations(db);
      const dest = (id: string, stationId: string): MediaDestination =>
        ({ id, label: id, stationId, provider: 'dropbox', writable: true, root: 'fixture-incoming', remote: 'no-provider-credentials' });
      const north = dest('fixture-inbox-north', first);
      const south = dest('fixture-inbox-south', second);
      storeMediaDestinations(db, () => [north, south]);
      const owner = await loginAgent(app, 'media@akhbar.tv');
      const other = await loginAgent(app, 'reporter@akhbar.tv');
      const context = { ...headers, 'X-Madar-Upload-Owner': 'usr-7', 'X-Madar-Upload-Database': db.dbId };
      const otherContext = { ...context, 'X-Madar-Upload-Owner': 'usr-6' };
      const bytes = sizedMp4Fixture(2 * 1024 * 1024, 39);
      const remainder = Buffer.from([23, 24]);
      const fileName = 'private-synthetic-field.mp4';
      const plan = { name: fileName, mimeType: 'video/mp4', size: bytes.length + remainder.length,
        clientUploadId: randomUUID(), destination: { id: north.id, folder: 'fixture-shift' } };
      const issued = await owner.post(uploads).set(context).send(plan).expect(201);
      const id = issued.body.data.id;
      const path = uploads + '/' + id;
      const chunk = (offset: number, body: Buffer) => owner.put(path).set(context)
        .set('Content-Type', 'application/octet-stream').set('X-Upload-Offset', String(offset))
        .set('X-Upload-Sha256', createHash('sha256').update(body).digest('hex')).send(body);
      await other.get(path).set(otherContext).expect(404);
      await other.post(uploads).set(otherContext).send(plan).expect(404);
      expect((await chunk(0, bytes).expect(200)).body.data.offset).toBe(bytes.length);
      const priorUser = db.getRow('users', 'usr-7')!;
      if (change === 'member-revoked') {
        db.writeRow('users', priorUser.id, { ...priorUser.d, stationId: second }, priorUser.p, null);
      } else {
        storeMediaDestinations(db, () => [{ ...north, root: 'renamed-private-root' }, south]);
      }
      const status = change === 'member-revoked' ? 404 : 409;
      const get = await owner.get(path).set(context);
      const denied = await chunk(bytes.length, remainder);
      expect([get.status, denied.status]).toEqual([status, status]);
      expect(get.body).not.toHaveProperty('data');
      expect(get.text).not.toContain(fileName);
      expect(denied.body).not.toHaveProperty('data');
      await owner.post(path + '/complete').set(context).expect(status);
      expect(readFileSync(join(dir, 'resumable-media', id + '.part'))).toEqual(bytes);
      expect(db.getUpload(id)).toBeNull();
      expect(provider.writes).not.toHaveBeenCalled();

      db.writeRow('users', priorUser.id, priorUser.d, priorUser.p, null);
      storeMediaDestinations(db, () => [{ ...north, label: 'display label only' }, south]);
      expect((await owner.get(path).set(context).expect(200)).body.data.offset).toBe(bytes.length);
    } finally { close(); }
  });
}

it('keeps expired or renamed work tickets opaque and commits one exact authorized target receipt', async () => {
  const { app, db, close } = await createTestServer();
  try {
    prepareStations(db);
    const north = { id: 'fixture-target-north', stationId: first, title: 'اسم مهمة شمالية خاص', creatorId: 'usr-1', assigneeId: 'usr-7', status: 'TODO', priority: 'NORMAL' };
    const south = { ...north, id: 'fixture-target-south', stationId: second, title: 'اسم مهمة جنوبية خاص', assigneeId: 'usr-6' };
    db.writeRow('tasks', north.id, north, 0, null);
    db.writeRow('tasks', south.id, south, 1, null);
    const issuer = await loginAgent(app, 'media@akhbar.tv');
    const external = request(app);
    const issue = (targetId: string) => issuer.post(intake + '/links').set(headers).send({ kind: 'work', targetCollection: 'tasks', targetId });
    await issue(south.id).expect(403);
    const old = (await issue(north.id).expect(200)).body.data.path.split('#')[1];
    const expired = issueIntakeTicket(db, { kind: 'work', targetCollection: 'tasks', targetId: north.id,
      targetVersion: db.getRow('tasks', north.id)!.v, issuer: 'usr-7', expiresAt: '2001-01-01T00:00:00.000Z',
    }).split('#')[1];
    const send = (token: string) => external.post(intake + '/upload').set({ ...headers, 'X-Madar-Intake': token,
      'X-File-Name': 'fixture-only.txt', 'Content-Type': 'text/plain',
    }).send(Buffer.from('isolated synthetic work evidence'));
    const expiredResponse = await send(expired).expect(410);
    const forged = (old[0] === 'a' ? 'b' : 'a') + old.slice(1);
    expect((await send(forged).expect(410)).body).toEqual(expiredResponse.body);
    db.writeRow('tasks', north.id, { ...north, title: 'اسم آخر بعد إعادة التسمية' }, 0, null);
    const staleResponse = await send(old).expect(410);
    expect(staleResponse.body).toEqual(expiredResponse.body);
    expect(staleResponse.body).not.toHaveProperty('data');
    const valid = (await issue(north.id).expect(200)).body.data.path.split('#')[1];
    const results = await Promise.all([send(valid), send(valid)]);
    expect(results.map(result => result.status).sort()).toEqual([201, 410]);
    expect(db.getRow('tasks', north.id)?.d.deliverables).toHaveLength(1);
    expect(db.getRow('tasks', south.id)?.d.deliverables).toBeUndefined();
    expect(db.listCollection('auditLogs').filter(row => row.d.actionType === 'INTAKE_UPLOAD_RECEIVED').map(row => row.d.targetId)).toEqual([north.id]);
  } finally { close(); }
});


it('hides the resumed completion receipt after the managing station is revoked', async () => {
  const { app, db, close } = await createTestServer();
  try {
    provider.writes.mockClear();
    prepareStations(db);
    const destination: MediaDestination = { id: 'completed-fixture-inbox', label: 'fixture destination',
      stationId: first, provider: 'dropbox', writable: true, root: 'fixture-root', remote: 'no-provider-credentials' };
    storeMediaDestinations(db, () => [destination]);
    const owner = await loginAgent(app, 'media@akhbar.tv');
    const context = { ...headers, 'X-Madar-Upload-Owner': 'usr-7', 'X-Madar-Upload-Database': db.dbId };
    const id = 'upl-completed-fixture-private';
    registerManagedDestination(db, {
      id, storedName: id + '.mp4', originalName: 'fixture-completed-private.mp4', scope: 'media',
      uploadedBy: 'usr-7', sizeBytes: 230, mimeType: 'video/mp4', createdAt: new Date().toISOString(),
    }, { id: destination.id, folder: 'fixture-shift', name: id + '.mp4', binding: destinationBinding(destination) });
    const path = uploads + '/' + id;
    expect((await owner.get(path).set(context).expect(200)).body.data.completed).toMatchObject({
      id, storageLocation: { destination: destination.label },
    });
    const previous = db.getRow('users', 'usr-7')!;
    db.writeRow('users', previous.id, { ...previous.d, stationId: second }, previous.p, null);
    const status = await owner.get(path).set(context).expect(404);
    const replay = await owner.post(path + '/complete').set(context).expect(404);
    expect(status.body).toEqual(replay.body);
    expect(replay.body).not.toHaveProperty('data');
    expect(replay.text).not.toContain('fixture-completed-private');
    expect(db.getUpload(id)?.originalName).toBe('fixture-completed-private.mp4');
    expect(provider.writes).not.toHaveBeenCalled();
  } finally { close(); }
});
