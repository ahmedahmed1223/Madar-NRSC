import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => { server = await createTestServer(); });
afterAll(() => server.close());

it('keeps a rough-cut project private and refuses stale timeline saves', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const editor = await loginAgent(server.app, 'editor@akhbar.tv');
  const api = '/api/v1/media-projects';
  const id = 'montage-demo-project';
  const payload = { title: 'تقرير ميداني', clips: [] };
  const save = (agent: typeof admin, version: number, changes: object = {}) =>
    agent.put(api + '/' + id).set('X-NRCS-Client', 'web').send({ ...payload, ...changes, version });
  await save(admin, 0).expect(200).expect(res => expect(res.body.version).toBe(1));
  await editor.get(api).expect(200, { items: [] });
  await save(editor, 1).expect(404);
  await save(admin, 1, { title: 'التقرير المعدّل' }).expect(200);
  await save(admin, 1).expect(409);
  await save(admin, 2, { clips: [{ id: 'clip-1', source: 'library', mediaId: 'existing', startMs: 2000, endMs: 1000 }] }).expect(400);
  const { body } = await admin.get(api).expect(200);
  expect(body.items).toMatchObject([{ id, version: 2, title: 'التقرير المعدّل' }]);
  await admin.delete(api + '/' + id + '?version=2').set('X-NRCS-Client', 'web').expect(204);
  await admin.get(api).expect(200, { items: [] });
});
