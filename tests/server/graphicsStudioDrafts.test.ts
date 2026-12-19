import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => { server = await createTestServer({ MADAR_GRAPHICS_STUDIO_DRAFTS: 'true' }); });
afterAll(() => server.close());

const api = '/api/v1/graphics-studio/drafts';
const draftPath = api + '/studio-test-lower-third';
const fixture = (name = 'عنوان تجريبي') => JSON.stringify({
  id: 'untitled-example',
  name,
  mainCompositionId: 'main',
  compositions: [{ id: 'main', layers: [] }],
}, null, 2) + '\n';

it('reopens exact editable bytes privately and atomically guards stale saves', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const editor = await loginAgent(server.app, 'editor@akhbar.tv');
  await request(server.app).get(api).expect(401);
  const save = (agent: typeof admin, revision: number, source: string) =>
    agent.put(draftPath).set('X-NRCS-Client', 'web').send({ revision, source });
  const source = fixture();
  await save(admin, 0, source).expect(200).expect(res => expect(res.body).toMatchObject({
    revision: 1, state: 'draft', name: 'عنوان تجريبي',
  }));
  const secondSession = await loginAgent(server.app, 'admin@akhbar.tv');
  await secondSession.get(draftPath).expect(200).expect(res => {
    expect(res.body.source).toBe(source);
    expect(res.headers['cache-control']).toContain('no-store');
  });
  await editor.get(api).expect(200, { items: [] });
  await editor.get(draftPath).expect(404);
  await save(editor, 1, fixture('نسخة ليست له')).expect(404);
  const responses = await Promise.all([
    save(admin, 1, fixture('المحاولة الأولى')),
    save(secondSession, 1, fixture('المحاولة الثانية')),
  ]);
  expect(responses.map(x => x.status).sort()).toEqual([200, 409]);
  const winner = responses.find(x => x.status === 200)!;
  await admin.get(api).expect(200).expect(res => {
    expect(res.body.items).toMatchObject([{ id: 'studio-test-lower-third', revision: 2, name: winner.body.name, state: 'draft' }]);
    expect(res.body.items[0]).not.toHaveProperty('source');
  });
});

it('refuses invalid or oversized input and does not accept client approval claims', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const id = api + '/invalid-input';
  const save = (data: object) => admin.put(id).set('X-NRCS-Client', 'web').send(data);
  for (const data of [
    { revision: 0, source: 'not a Studio document' },
    { revision: 0, source: JSON.stringify({ ...JSON.parse(fixture()), mainCompositionId: 'missing' }) },
    { revision: 0, source: 'ض'.repeat(550_000) },
    { revision: 0, source: fixture(), certified: true },
    { revision: 0, source: fixture(), state: 'approved' },
  ]) await save(data).expect(400);
  await admin.get(id).expect(404);
});

it('does not expose unfinished graphics storage by default', async () => {
  const disabled = await createTestServer();
  try {
    const admin = await loginAgent(disabled.app, 'admin@akhbar.tv');
    await admin.get(api).expect(404);
  } finally { disabled.close(); }
});

it('freezes the exact owner revision once for certification without approving it', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const editor = await loginAgent(server.app, 'editor@akhbar.tv');
  const path = api + '/submission-example';
  const submission = path + '/certification-candidates';
  const source = fixture('مراجعة معزولة');
  const stage = (data: object, agent = admin) =>
    agent.post(submission).set('X-NRCS-Client', 'web').send(data);
  await admin.put(path).set('X-NRCS-Client', 'web').send({ revision: 0, source }).expect(200);
  await stage({ revision: 1 }, editor).expect(404);
  await stage({ revision: 1, source: fixture('نص مزيف'), approved: true }).expect(400);
  const first = await stage({ revision: 1 }).expect(201);
  expect(first.body).toMatchObject({ draftId: 'submission-example', revision: 1, state: 'pending_certification' });
  expect(first.body).not.toHaveProperty('source');
  await stage({ revision: 1 }).expect(200, first.body);
  await admin.put(path).set('X-NRCS-Client', 'web').send({ revision: 1, source: fixture('أحدث') }).expect(200);
  await stage({ revision: 1 }).expect(409);
  const second = await stage({ revision: 2 }).expect(201);
  expect(second.body.id).not.toBe(first.body.id);
  await admin.get(submission).expect(200, { items: [second.body, first.body] });
  await editor.get(submission).expect(404);
  const owner = (await admin.get('/api/v1/auth/me').expect(200)).body.user.id;
  const snapshots = JSON.parse(server.db.getMeta('graphicsStudio.candidates.owner:' + owner)!);
  expect(snapshots[1]).toMatchObject({
    id: first.body.id,
    source,
    sha256: createHash('sha256').update(source, 'utf8').digest('hex'),
  });
});
