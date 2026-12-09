import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app';
import { NewsroomDatabase } from '../../src/server/db';
import { uploadsDir } from '../../src/server/uploads';
import { createTestServer, loginAgent } from '../helpers';
import { sizedMp4Fixture } from '../uploadFixtures';

const engine = process.env.TEST_DATABASE_ENGINE === 'postgresql' ? 'postgresql' : 'sqlite';
const collection = '/api/v1/media/resumable';
const client = { 'X-NRCS-Client': 'web' };
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

it(`resumes only committed field-upload bytes after a lost response and an actual ${engine} reopen`, async () => {
  const noExternalFetch = vi.fn(() => { throw new Error('External I/O is disabled in this fixture'); });
  vi.stubGlobal('fetch', noExternalFetch);
  let initial: Awaited<ReturnType<typeof createTestServer>> | undefined;
  let reopened: NewsroomDatabase | undefined;
  let isolated: Awaited<ReturnType<typeof createTestServer>> | undefined;
  try {
    initial = await createTestServer({
      DATABASE_ENGINE: engine,
      WIRE_POLL_MINUTES: '0',
      NOTIFY_DELIVERY_SECONDS: '0',
      STORAGE_SYNC_SECONDS: '0',
    });
    expect(initial.db.engine).toBe(engine);
    const wrapper = express();
    let lostChunkResponse = false;
    wrapper.use((req, res, next) => {
      if (req.method !== 'PUT' || !req.path.startsWith(collection + '/')) { next(); return; }
      const sendJson = res.json.bind(res);
      res.json = (response) => {
        // Throw away one successful acknowledgement at the HTTP boundary. The
        // canonical handler calls json only after flushing bytes and recording the offset.
        if (!lostChunkResponse && res.statusCode === 200 && response?.data?.offset > 0) {
          lostChunkResponse = true;
          res.destroy();
          return res;
        }
        return sendJson(response);
      };
      next();
    });
    wrapper.use(initial.app);

    const submitter = await loginAgent(wrapper, 'producer@akhbar.tv');
    const accountId: string = (await submitter.get('/api/v1/auth/me').expect(200)).body.user.id;
    const dbId = initial.db.dbId;
    const headers = { ...client, 'X-Madar-Upload-Owner': accountId, 'X-Madar-Upload-Database': dbId };
    const bytes = sizedMp4Fixture(5 * 1024 * 1024 + 137, 41);
    const plan = { name: 'مادة-ميدانية-تجريبية.mp4', mimeType: 'video/mp4', size: bytes.length, clientUploadId: randomUUID() };
    const { id, chunkBytes } = (await submitter.post(collection).set(headers).send(plan).expect(201)).body.data;
    const target = collection + '/' + id;
    const submitChunk = (agent: typeof submitter, offset: number, part: Buffer, digest = sha256(part)) =>
      agent.put(target).set(headers).set('Content-Type', 'application/octet-stream')
        .set('X-Upload-Offset', String(offset)).set('X-Upload-Sha256', digest).send(part);

    const first = bytes.subarray(0, chunkBytes);
    await expect(submitChunk(submitter, 0, first)).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(lostChunkResponse).toBe(true);
    expect(initial.db.getUpload(id)).toBeNull();

    const schema = initial.db.postgresSchema;
    initial.db.close();
    reopened = new NewsroomDatabase(
      initial.dir,
      engine === 'postgresql' ? { engine, schema } : undefined,
      initial.config.database.postgresUrl,
      undefined,
      initial.config.database.storedSecrets,
    );
    expect(reopened.engine).toBe(engine);
    expect(reopened.postgresSchema).toBe(schema);
    expect(reopened.dbId).toBe(dbId);
    const { app } = createApp(reopened, initial.config);
    const owner = await loginAgent(app, 'producer@akhbar.tv');
    const other = await loginAgent(app, 'admin@akhbar.tv');
    const otherId: string = (await other.get('/api/v1/auth/me').expect(200)).body.user.id;

    await other.get(target).set(headers).expect(403);
    const denied = await other.get(target).set({ ...headers, 'X-Madar-Upload-Owner': otherId }).expect(404);
    expect(denied.body).not.toHaveProperty('data');
    await owner.get(target).set({ ...headers, 'X-Madar-Upload-Database': 'different-installation' }).expect(409);

    if (engine === 'postgresql') {
      // Same seeded employee, independent PostgreSQL schema, database identity and storage.
      isolated = await createTestServer({
        DATABASE_ENGINE: engine,
        WIRE_POLL_MINUTES: '0',
        NOTIFY_DELIVERY_SECONDS: '0',
        STORAGE_SYNC_SECONDS: '0',
      });
      const isolatedOwner = await loginAgent(isolated.app, 'producer@akhbar.tv');
      expect((await isolatedOwner.get('/api/v1/auth/me').expect(200)).body.user.id).toBe(accountId);
      expect(isolated.db.postgresSchema).not.toBe(schema);
      expect(isolated.db.dbId).not.toBe(dbId);
      const staleScope = await isolatedOwner.get(target).set(headers).expect(409);
      expect(staleScope.body).not.toHaveProperty('data');
      const isolatedScope = { ...headers, 'X-Madar-Upload-Database': isolated.db.dbId };
      const unknownStage = await isolatedOwner.get(target).set(isolatedScope).expect(404);
      expect(unknownStage.body).not.toHaveProperty('data');
      const deniedComplete = await isolatedOwner.post(target + '/complete').set(isolatedScope).expect(404);
      expect(deniedComplete.body).not.toHaveProperty('data');
      expect(isolated.db.getUpload(id)).toBeNull();
    }

    const progress = (await owner.get(target).set(headers).expect(200)).body.data;
    expect(progress).toMatchObject({ id, offset: chunkBytes, chunkBytes });
    expect(progress.completed).toBeUndefined();
    expect((await owner.post(collection).set(headers).send(plan).expect(200)).body.data).toEqual(progress);
    await owner.post(target + '/complete').set(headers).expect(409);
    await submitChunk(owner, 0, first).expect(409);
    const second = bytes.subarray(chunkBytes, 2 * chunkBytes);
    await submitChunk(owner, chunkBytes, second, '0'.repeat(64)).expect(400);
    expect((await owner.get(target).set(headers).expect(200)).body.data.offset).toBe(chunkBytes);
    expect((await submitChunk(owner, chunkBytes, second).expect(200)).body.data.offset).toBe(2 * chunkBytes);
    expect((await submitChunk(owner, 2 * chunkBytes, bytes.subarray(2 * chunkBytes)).expect(200)).body.data.offset)
      .toBe(bytes.length);

    const completed = (await owner.post(target + '/complete').set(headers).expect(200)).body.data;
    expect(completed).toMatchObject({ id, sizeBytes: bytes.length });
    expect((await owner.post(target + '/complete').set(headers).expect(200)).body.data).toEqual(completed);
    expect((await owner.post(collection).set(headers).send(plan).expect(200)).body.data.completed).toEqual(completed);
    const stored = reopened.getUpload(id)!;
    expect(stored).toMatchObject({ id, sizeBytes: bytes.length, uploadedBy: accountId });
    const dir = uploadsDir(initial.dir);
    expect(readdirSync(dir)).toEqual([stored.storedName]);
    expect(sha256(readFileSync(join(dir, stored.storedName)))).toBe(sha256(bytes));
    expect(reopened.listCollection('auditLogs').filter(row => row.d.actionType === 'STORAGE_FILE_UPLOAD' && row.d.targetId === id)).toHaveLength(1);
    expect(noExternalFetch).not.toHaveBeenCalled();
  } finally {
    isolated?.close();
    reopened?.close();
    initial?.close();
    vi.unstubAllGlobals();
  }
});
