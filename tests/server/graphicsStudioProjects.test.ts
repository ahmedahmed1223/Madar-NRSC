import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => { server = await createTestServer({ MADAR_GRAPHICS_STUDIO_DRAFTS: 'true' }); });
afterEach(() => server.close());
const base = '/api/v1/graphics-studio/drafts';
const id = base + '/project-large';
const web = { 'X-NRCS-Client': 'web' };
const project = (padding = 0, projectId = 'project-1') => Buffer.from(JSON.stringify({
  id: projectId, name: 'تصميم اختباري', mainCompositionId: 'main', compositions: [{ id: 'main', layers: [] }],
  media: 'A'.repeat(padding),
}));
async function group(groupId = 'my-set', corrupt = false, extra = '') {
  const zip = new JSZip();
  const templates = ['t1', 't2'].map(key => {
    const data = project(5, key);
    const source = 'templates/' + key + '.ogs';
    zip.file(source, data);
    return { id: key, name: key, projectId: key, source, sha256: corrupt ? '0'.repeat(64) : createHash('sha256').update(data).digest('hex') };
  });
  zip.file('manifest.json', JSON.stringify({ format: 'ograf-template-set', schemaVersion: 6, outputLayer: 0,
    id: groupId, name: 'مجموعة عربية', activeTemplateId: 't2', templates, controls: [], assetSlots: [], assets: [], resources: [] }));
  if (extra) zip.file(extra, 'invalid');
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
const put = (agent: Awaited<ReturnType<typeof loginAgent>>, revision: number, bytes: Buffer, url = id) =>
  agent.put(url + '/project?revision=' + revision).set(web).type('application/octet-stream').send(bytes);
const get = (agent: Awaited<ReturnType<typeof loginAgent>>, revision: number, url = id) =>
  agent.get(url + '/project?revision=' + revision);

it('moves from a quick draft to exact cloud bytes up to 32 MiB and back while preserving identity, quota and conflicts', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const peer = await loginAgent(server.app, 'editor@akhbar.tv');
  const source = project().toString();
  const quick = (revision: number, data = source) => admin.put(id).set(web).send({ revision, source: data });
  await quick(0).expect(200);
  const bytes = project(32 * 1024 * 1024 - Buffer.byteLength(source));
  await put(admin, 1, project(1100000, 'changed')).expect(409);
  const saved = (await put(admin, 1, bytes).expect(200)).body;
  expect(saved).toMatchObject({ revision: 2, fileType: 'project', byteLength: bytes.length });
  expect((await admin.get(id).expect(200)).body).not.toHaveProperty('source');
  expect((await admin.get(base).expect(200)).body.items[0]).toMatchObject(saved);
  const parts = () => server.db.listMetadataWithPrefix('graphicsStudio.file:');
  expect(parts().every(row => row.value.length <= 1024 * 1024)).toBe(true);
  expect(parts().length).toBeGreaterThan(1);
  await get(peer, 2).expect(404);
  await put(peer, 2, project(1100000)).expect(404);
  await get(admin, 1).expect(409);
  await put(admin, 1, project(1100000)).expect(409);
  await quick(2, project(0, 'changed').toString()).expect(409);
  const reopened = await get(admin, 2).expect(200);
  expect(reopened.headers['cache-control']).toContain('no-store');
  expect(bytes.equals(reopened.body)).toBe(true);
  await admin.post(id + '/certification-candidates').set(web).send({ revision: 2 }).expect(400);
  await quick(2).expect(200);
  expect((await admin.get(id).expect(200)).body.source).toBe(source);
  expect(parts()).toHaveLength(0);
}, 30_000);

it('retains multi-template archives, enforces owner and version, verifies copies, and never certifies them', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const bytes = await group();
  const saved = (await put(admin, 0, bytes).expect(200)).body;
  expect(saved).toMatchObject({ revision: 1, fileType: 'set', name: 'مجموعة عربية' });
  await put(admin, 1, await group('other-set')).expect(409);
  await admin.put(id).set(web).send({ revision: 1, source: project().toString() }).expect(409);
  await put(admin, 1, project(1100000)).expect(409);
  await admin.post(id + '/certification-candidates').set(web).send({ revision: 1 }).expect(400);
  const manage = (action: string) => admin.post(id + '/manage').set(web).send({ revision: 1, action });
  const copy = (await manage('duplicate').expect(201)).body;
  expect(copy.id).not.toBe(saved.id);
  expect(bytes.equals((await get(admin, 1, base + '/' + copy.id).expect(200)).body)).toBe(true);
  await manage('archive').expect(200);
  await put(admin, 1, bytes).expect(409);
  await manage('restore').expect(200);
  const writes = await Promise.all([put(admin, 1, bytes), put(admin, 1, bytes)]);
  expect(writes.map(row => row.status).sort()).toEqual([200, 409]);
  expect(bytes.equals((await get(admin, 2).expect(200)).body)).toBe(true);
  const [segment] = server.db.listMetadataWithPrefix('graphicsStudio.file:');
  server.db.setMeta(segment.key, 'AAAA');
  await get(admin, 2).expect(409);
});

it('rejects malformed archives, changed station, missing design rights and oversize uploads', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const editor = await loginAgent(server.app, 'editor@akhbar.tv');
  const bytes = await group();
  for (const invalid of [Buffer.from('not a design'), Buffer.from('PK\x03\x04'), await group('x', true),
    await group('x', false, '../evil'), await group('x', false, 'graphic.js'), bytes.subarray(0, -1)]) {
    await put(admin, 0, invalid).expect(400);
  }
  await put(admin, 0, Buffer.alloc(32 * 1024 * 1024 + 1)).expect(413);
  await admin.get(id).expect(404);
  await put(editor, 0, bytes).expect(200);
  const actor = server.db.getRow('users', 'usr-2')!;
  server.db.writeRow('users', actor.id, { ...actor.d, stationId: 'beirut' }, actor.p, null);
  await get(editor, 1).expect(404);
  await put(editor, 1, bytes).expect(404);
  server.db.writeRow('users', actor.id, { ...actor.d, customPermissions: ['!media.graphics_design'] }, actor.p, null);
  await get(editor, 1).expect(403);
  await put(editor, 1, bytes).expect(403);
}, 30_000);
