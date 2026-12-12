import { createHash, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { mp3Fixture } from '../uploadFixtures';

it('keeps a local field upload in the originating station and resumes its confirmed bytes after a return', async () => {
  const { app, db, close } = await createTestServer();
  try {
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stations: [
      { id: 'north', name: 'الشمال', linkedIds: [] }, { id: 'south', name: 'الجنوب', linkedIds: [] },
    ] }, settings.p, null);
    const reporter = db.getRow('users', 'usr-6')!;
    const assign = (stationId: string) => db.writeRow('users', reporter.id, { ...reporter.d, stationId }, reporter.p, null);
    assign('north');
    const agent = await loginAgent(app, 'reporter@akhbar.tv');
    const headers = { 'X-NRCS-Client': 'web', 'X-Madar-Upload-Owner': reporter.id, 'X-Madar-Upload-Database': db.dbId };
    const start = { clientUploadId: randomUUID(), name: 'field.mp3', size: mp3Fixture.length, mimeType: 'audio/mpeg' };
    const route = '/api/v1/media/resumable';
    const result = await agent.post(route).set(headers).send(start).expect(201);
    const path = route + '/' + result.body.data.id;
    await agent.put(path).set(headers).set('Content-Type', 'application/octet-stream').set('X-Upload-Offset', '0')
      .set('X-Upload-Sha256', createHash('sha256').update(mp3Fixture).digest('hex')).send(mp3Fixture).expect(200);
    assign('south');
    await agent.get(path).set(headers).expect(404);
    await agent.post(route).set(headers).send(start).expect(404);
    await agent.post(path + '/complete').set(headers).expect(404);
    await agent.post(route).set(headers).set('X-Madar-Upload-Station', 'north').send({ ...start, clientUploadId: randomUUID() }).expect(403);
    await agent.delete(route + '/pending/' + start.clientUploadId).set(headers).expect(404);
    expect(db.getUpload(result.body.data.id)).toBeNull();
    assign('north');
    expect((await agent.get(path).set(headers).expect(200)).body.data.offset).toBe(mp3Fixture.length);
    await agent.post(path + '/complete').set(headers).expect(200);
    assign('south');
    await agent.get(path).set(headers).expect(404);
    await agent.post(route).set(headers).send(start).expect(404);
    assign('north');
    expect((await agent.post(route).set(headers).send(start).expect(200)).body.data.completed.id).toBe(result.body.data.id);
  } finally { close(); }
});
