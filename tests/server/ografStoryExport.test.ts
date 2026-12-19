import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
const header = { 'X-NRCS-Client': 'web' };
const bulletinId = 'ograf-story-bulletin';
const storyId = 'ograf-story-approved';
const mediaId = 'ograf-media';
const cue = { templateId: 'madar.person.v1', title: 'بلدية المدينة', subtitle: 'غزة', inMs: 1000, outMs: 3000 };
const route = '/api/v1/bulletins/' + bulletinId + '/stories/' + storyId + '/ograf-export';
const current = () => server.db.getRow('bulletinStories', storyId)!;

beforeEach(async () => {
  server = await createTestServer();
  const bulletin = server.db.listCollection('bulletins')[0].d;
  server.db.writeRow('bulletins', bulletinId, { ...bulletin, id: bulletinId, editorId: 'usr-2', approvalSteps: [] }, 0, null);
});
afterEach(() => server.close());

it.each(['webm', 'mp4'])('exports an approved %s library upload, rejects a stale receipt, and reopens a corrected cue', async ext => {
  const mimeType = 'video/' + ext;
  const editor = await loginAgent(server.app, 'editor@akhbar.tv');
  const writer = await loginAgent(server.app, 'journalist@akhbar.tv');
  const observer = await loginAgent(server.app, 'trainee@akhbar.tv');
  const file = await readFile('scripts/graphics-lab/fixture/video.' + ext);
  const uploaded = await editor.post('/api/v1/media/upload').set(header).set('Content-Type', mimeType)
    .set('X-File-Name', 'graf-lab.' + ext).send(file).expect(201);
  const path = uploaded.body.data.url;
  server.db.writeRow('media', mediaId, { id: mediaId, title: 'لقطة تجريبية', mediaType: 'VIDEO', durationSeconds: 5, url: path }, 0, 'usr-2');
  server.db.writeRow('bulletinStories', storyId, {
    id: storyId, bulletinId, type: 'VO', slug: 'لقطة تجريبية', script: 'تم إعداد التقرير', rank: 1000, status: 'READY',
    clipMediaId: mediaId, clipSeconds: 5, ografCue: cue, writerId: 'usr-3',
    mediaReview: { id: 'reviewed-upload', mediaId, uploadId: path.split('/').at(-1), state: 'APPROVED', startedAt: new Date().toISOString() },
  }, 0, 'usr-3');
  const was = current();
  await editor.get(route).query({ version: was.v }).expect(409);
  const save = async (agent: typeof editor, patch: Record<string, unknown>) => {
    const base = current();
    const response = await agent.post('/api/v1/data/sync').set(header).send({
      ops: [{ c: 'bulletinStories', id: storyId, op: 'upsert', baseV: base.v, d: { ...base.d, ...patch } }],
    });
    expect(response.body.results[0]).toMatchObject({ ok: true });
  };
  await save(editor, { status: 'APPROVED' });
  const signed = current();
  expect(signed.d.status).toBe('APPROVED');
  await editor.get(route).query({ version: was.v }).expect(409);
  await observer.get(route).query({ version: signed.v }).expect(403);
  const { body } = await editor.get(route).query({ version: signed.v }).expect(200);
  expect(body.data).toMatchObject({ revision: signed.v, cue, mediaPath: path, sizeBytes: file.byteLength, mimeType });
  await editor.get(body.data.mediaPath + '?download=1').expect(200);
  await save(editor, { ografCue: { ...cue, outMs: 3400 } });
  expect(current().d.status).toBe('READY');
  expect(current().d.approvals).toEqual([]);
  await editor.get(route).query({ version: signed.v }).expect(409);
  await writer.get(route).query({ version: current().v }).expect(response => {
    expect([403, 409]).toContain(response.status);
  });
});
