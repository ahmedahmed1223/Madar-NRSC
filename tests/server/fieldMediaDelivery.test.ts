import { mp3Fixture, sizedMp4Fixture } from '../uploadFixtures';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => { server = await createTestServer(); });
afterAll(() => server.close());

it('recovers one field upload across retries and notifies the authorized recipient only after library confirmation', async () => {
  const prefix = '/api/v1/media/resumable';
  const owner = await loginAgent(server.app, 'producer@akhbar.tv');
  const other = await loginAgent(server.app, 'admin@akhbar.tv');
  const ownerId = (await owner.get('/api/v1/auth/me')).body.user.id;
  const otherId = (await other.get('/api/v1/auth/me')).body.user.id;
  const headers = { 'X-NRCS-Client': 'web', 'X-Madar-Upload-Owner': ownerId, 'X-Madar-Upload-Database': server.db.dbId };
  const bytes = mp3Fixture;
  const plan = { name: 'field-only.mp3', mimeType: 'audio/mpeg', size: bytes.length, clientUploadId: randomUUID() };

  expect((await other.post(prefix).set(headers).send(plan)).status).toBe(403);
  expect((await owner.post(prefix).set({ ...headers, 'X-Madar-Upload-Database': 'stale-database' }).send(plan)).status).toBe(409);
  const launched = await owner.post(prefix).set(headers).send(plan);
  expect(launched.status).toBe(201);
  const id = launched.body.data.id;
  const target = prefix + '/' + id;
  expect((await owner.post(prefix).set(headers).send(plan)).body.data).toMatchObject({ id, offset: 0 });

  const linked = server.db.listCollection('news').find(row => !row.d.deletedAt)!;
  const linkedId = 'field-upload-related-story';
  server.db.writeRow('news', linkedId, { ...linked.d, id: linkedId, authorId: otherId, editorId: otherId, status: 'APPROVED' }, linked.p, null);
  function publish(url: string, related = linkedId) {
    const mediaId = 'field-' + id;
    return { ops: [{ c: 'media', op: 'upsert', id: mediaId, d: {
      id: mediaId, title: 'ملف ميداني تجريبي', fileName: plan.name, mediaType: 'AUDIO', url, tags: [], relatedEntityType: 'NEWS', relatedEntityId: related,
    } }] };
  }
  const sync = '/api/v1/data/sync';
  const url = '/api/v1/media/files/' + id;
  const deniedBeforeComplete = await owner.post(sync).set(headers).send(publish(url));
  expect(deniedBeforeComplete.body.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  const notices = () => server.db.listCollection('notifications').filter(row => row.d.userId === otherId && row.d.linkUrl === '/media/field-' + id);
  expect(notices()).toHaveLength(0);

  const staged = await owner.put(target).set(headers).set('Content-Type', 'application/octet-stream').set('X-Upload-Offset', '0')
    .set('X-Upload-Sha256', createHash('sha256').update(bytes).digest('hex')).send(bytes);
  expect(staged.status).toBe(200);
  const publishedBytes = await owner.post(target + '/complete').set(headers);
  expect(publishedBytes.status).toBe(200);
  const repeated = await owner.post(prefix).set(headers).send(plan);
  expect(repeated.body.data).toMatchObject({ id, completed: { id, url } });
  expect(notices()).toHaveLength(0);

  expect((await other.post(sync).set(headers).send(publish(url))).status).toBe(403);
  const badLink = await owner.post(sync).set(headers).send(publish(url, 'not-an-accessible-story'));
  expect(badLink.body.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  const linkedMedia = await owner.post(sync).set(headers).send(publish(url));
  expect(linkedMedia.body.results[0]).toMatchObject({ ok: true, row: { d: { relatedEntityId: linkedId, ownerId } } });
  const again = await owner.post(sync).set(headers).send(publish(url));
  expect(again.body.results[0]).toMatchObject({ ok: false, code: 'CONFLICT', current: { d: { ownerId, url } } });
  expect(notices()).toHaveLength(1);
});
it('reopens expired field staging from byte zero while keeping the same operation identity', async () => {
  const prefix = '/api/v1/media/resumable';
  const owner = await loginAgent(server.app, 'producer@akhbar.tv');
  const ownerId = (await owner.get('/api/v1/auth/me')).body.user.id;
  const headers = { 'X-NRCS-Client': 'web', 'X-Madar-Upload-Owner': ownerId, 'X-Madar-Upload-Database': server.db.dbId };
  const bytes = sizedMp4Fixture(2 * 1024 * 1024, 19);
  const last = Buffer.from([29, 31]);
  const plan = { name: 'expired-field.mp4', mimeType: 'video/mp4', size: bytes.length + last.length, clientUploadId: randomUUID() };
  const launched = await owner.post(prefix).set(headers).send(plan);
  expect(launched.status).toBe(201);
  const id = launched.body.data.id;
  const path = prefix + '/' + id;
  const send = (offset: number, chunk: Buffer) => owner.put(path).set(headers).set('Content-Type', 'application/octet-stream')
    .set('X-Upload-Offset', String(offset)).set('X-Upload-Sha256', createHash('sha256').update(chunk).digest('hex')).send(chunk);
  expect((await send(0, bytes)).body.data.offset).toBe(bytes.length);
  const stage = join(server.dir, 'resumable-media', id + '.json');
  const data = JSON.parse(readFileSync(stage, 'utf8')) as Record<string, unknown>;
  writeFileSync(stage, JSON.stringify({ ...data, touchedAt: Date.now() - (2 * 60 * 60_000 + 1000) }));
  const restarted = await owner.post(prefix).set(headers).send(plan);
  expect(restarted.status).toBe(201);
  expect(restarted.body.data).toMatchObject({ id, offset: 0 });
  expect((await send(0, bytes)).body.data.offset).toBe(bytes.length);
  expect((await send(bytes.length, last)).body.data.offset).toBe(plan.size);
  expect((await owner.post(path + '/complete').set(headers)).body.data).toMatchObject({ id, sizeBytes: plan.size });
});
