import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { workspaceScopeKey } from '../../src/server/aiWorkspace/threads';
import { workspaceTurnJournal } from '../../src/server/aiWorkspace/turnJournal';

const base = '/api/v1/ai-workspace/threads';
const headers = { 'X-NRCS-Client': 'web' };
let server: Awaited<ReturnType<typeof createTestServer>>;
let owner: request.Agent;
let other: request.Agent;

const mode = (state: 'everyone' | 'disabled') => {
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', 'singleton', {
    ...settings.d, moduleAccess: { ...settings.d.moduleAccess, aiWorkspace: { mode: state } },
  }, settings.p, null);
};

beforeAll(async () => {
  server = await createTestServer();
  owner = await loginAgent(server.app, 'editor@akhbar.tv');
  other = await loginAgent(server.app, 'producer@akhbar.tv');
});
afterAll(() => server?.close());

it('offers the workspace to signed-in users by default, respecting explicit restrictions immediately', async () => {
  expect((await request(server.app).get(base)).status).toBe(401);
  expect((await owner.get(base)).status).toBe(200);
  mode('disabled');
  expect((await owner.get(base)).status).toBe(403);
  mode('everyone');
  const response = await owner.get(base);
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.body.data).toEqual([]);
});

it('replays a lost creation response, supports Arabic title search and enforces account ownership', async () => {
  mode('everyone');
  const input = { requestId: randomUUID(), title: 'ملاحظات أحمد' };
  const create = () => owner.post(base).set(headers).send(input);
  const [first, replay] = await Promise.all([create(), create()]);
  expect([first.status, replay.status].sort()).toEqual([200, 201]);
  const item = first.body.data;
  expect(item).toMatchObject({ title: input.title, version: 1, state: 'active' });
  expect(replay.body.data.id).toBe(item.id);
  expect((await owner.post(base).set(headers).send({ ...input, title: 'طلب مختلف' })).status).toBe(409);
  expect((await owner.get(base).query({ q: 'احمد' })).body.data.map((row: { id: string }) => row.id)).toEqual([item.id]);

  const address = base + '/' + item.id;
  expect((await other.get(address)).status).toBe(404);
  expect((await other.patch(address).set(headers).send({ version: 1, state: 'archived' })).status).toBe(404);
  const otherDevice = await loginAgent(server.app, 'editor@akhbar.tv');
  expect((await otherDevice.get(address)).body.data).toEqual(item);

  const archived = await otherDevice.patch(address).set(headers).send({ version: 1, state: 'archived', title: 'مساحة محفوظة' });
  expect(archived.body.data).toMatchObject({ title: 'مساحة محفوظة', version: 2, state: 'archived' });
  expect((await owner.patch(address).set(headers).send({ version: 1, title: 'نسخة قديمة' })).status).toBe(409);
  expect((await owner.get(base)).body.data).toEqual([]);
  expect((await owner.get(base).query({ state: 'archived' })).body.data).toHaveLength(1);
});

it('revalidates the station and department of the existing session before resolving any private item', async () => {
  mode('everyone');
  const input = { requestId: randomUUID(), title: 'محادثة تتبع نطاق المحطة' };
  const response = await owner.post(base).set(headers).send(input);
  expect(response.status).toBe(201);
  const { data: item } = response.body;
  const { user } = (await owner.get('/api/v1/auth/me')).body;
  const row = server.db.getRow('users', user.id)!;
  try {
    server.db.writeRow('users', row.id, { ...row.d, stationId: 'ai-workspace-other-station' }, row.p, null);
    expect((await owner.get(base + '/' + item.id)).status).toBe(404);
    expect((await owner.get(base)).body.data).toEqual([]);
  } finally {
    server.db.writeRow('users', row.id, row.d, row.p, null);
  }
  expect((await owner.get(base + '/' + item.id)).body.data).toEqual(item);
  expect((await other.get('/api/v1/data')).text).not.toContain(input.title);
});

it('keeps the unsubmitted draft across devices without overwriting another device or forwarding the text', async () => {
  mode('everyone');
  const created = await owner.post(base).set(headers).send({ requestId: randomUUID(), title: 'استعادة المسودة' });
  expect(created.status).toBe(201);
  const address = base + '/' + created.body.data.id + '/draft';
  const otherDevice = await loginAgent(server.app, 'editor@akhbar.tv');
  const write = { version: 0, text: 'سطر أول\n  صياغة تحفظ مسافاتها' };
  expect((await otherDevice.get(address)).body.data).toEqual({ version: 0, text: '' });
  const saved = await owner.put(address).set(headers).send(write);
  expect(saved.body.data).toEqual({ version: 1, text: write.text });
  expect((await otherDevice.get(address)).body.data).toEqual(saved.body.data);
  const replay = await owner.put(address).set(headers).send(write);
  expect(replay.body.data).toEqual(saved.body.data);
  expect((await otherDevice.put(address).set(headers).send({ version: 0, text: 'تعديل على نسخة قديمة' })).status).toBe(409);
  expect((await other.get(address)).status).toBe(404);
  expect((await other.put(address).set(headers).send(write)).status).toBe(404);
  expect((await otherDevice.put(address).set(headers).send({ version: 1, text: '', provider: 'openai' })).status).toBe(400);
  expect((await otherDevice.put(address).set(headers).send({ version: 1, text: '' })).body.data).toEqual({ version: 2, text: '' });
});

it('applies changes to the institutional module policy without signing in again', async () => {
  mode('disabled');
  expect((await owner.get(base)).status).toBe(403);
  expect((await owner.post(base).set(headers).send({ requestId: randomUUID(), title: 'طلب غير متاح' })).status).toBe(403);
  mode('everyone');
  expect((await owner.post(base).set(headers).send({ requestId: randomUUID(), title: ' ', ownerId: 'other' })).status).toBe(400);
});

it('separates private project conversations, ordinary chats, without leaking history', async () => {
  mode('everyone');
  const projectRoute = '/api/v1/ai-workspace/projects';
  const project = await owner.post(projectRoute).set(headers).send({
    requestId: randomUUID(), title: 'بحث تحريري مستقل', scope: 'PERSONAL',
  });
  expect(project.status).toBe(201);
  const projectId = project.body.data.id;
  const body = { requestId: randomUUID(), title: 'ملاحظات المشروع الخاصة' };
  const created = await owner.post(base).query({ project: projectId }).set(headers).send(body);
  expect(created.status).toBe(201);
  const id = created.body.data.id;
  expect((await owner.post(base).set(headers).send(body)).body.data.id).not.toBe(id);
  const listed = await owner.get(base).query({ project: projectId });
  expect(listed.body.data.map((item: { id: string }) => item.id)).toEqual([id]);
  const thread = base + '/' + id;
  expect((await owner.get(thread)).status).toBe(404);
  expect((await owner.get(thread + '/turns').query({ project: projectId })).body.data).toEqual([]);
  expect((await other.get(thread + '/turns').query({ project: projectId })).status).toBe(404);
  expect((await other.get(base).query({ project: projectId })).status).toBe(404);
  expect((await other.put(thread + '/draft').query({ project: projectId }).set(headers).send({ version: 0, text: 'خارج النطاق' })).status).toBe(404);
  expect((await owner.get(base).query({ project: 'not-a-project' })).status).toBe(400);
});

it('accepts only one of two simultaneous changes based on the same draft version', async () => {
  const created = await owner.post(base).set(headers).send({ requestId: randomUUID(), title: 'اختبار الحفظ المتزامن' });
  const path = base + '/' + created.body.data.id + '/draft';
  const responses = await Promise.all([
    owner.put(path).set(headers).send({ version: 0, text: 'التعديل الأول' }),
    owner.put(path).set(headers).send({ version: 0, text: 'التعديل الثاني' }),
  ]);
  expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
  expect((await owner.get(path)).body.data).toEqual(responses.find(response => response.status === 200)!.body.data);
});

it('projects searchable first-message labels for saved default threads only without copying text into metadata', async () => {
  const scope = workspaceScopeKey(server.db.getRow('users', 'usr-2')!.d);
  const send = (id: string, input: string) => {
    const journal = workspaceTurnJournal(server.db, scope, id);
    const { turn } = journal.begin(randomUUID(), { input, model: 'fixture', provider: 'ollama' });
    journal.write(turn.id, 'لا تستخدم الرد عنوانًا', 'complete');
  };
  for (const title of ['محادثة جديدة', 'جلسة جديدة']) {
    const { id } = (await owner.post(base).set(headers).send({ requestId: randomUUID(), title }).expect(201)).body.data;
    const address = base + '/' + id;
    await owner.put(address + '/draft').set(headers).send({ version: 0, text: 'مسودة خاصة' }).expect(200);
    expect((await owner.get(address)).body.data.title).toBe(title);
    const key = 'aiWorkspace:thread:' + scope + ':' + id;
    const before = server.db.getMeta(key);
    send(id, '  خطة   لقاءات الأسبوع\nعنوان بريد editor@example.test ');
    send(id, 'متابعة مختلفة');
    const query = { q: 'لقاءات الاسبوع' };
    const listed = await owner.get(base).query(query).expect(200);
    expect(listed.body.data).toContainEqual(expect.objectContaining({ id, title: 'خطة لقاءات الأسبوع' }));
    expect((await owner.get(address)).body.data.title).toBe('خطة لقاءات الأسبوع');
    expect((await other.get(base).query(query)).body.data).toEqual([]);
    expect(server.db.getMeta(key)).toBe(before);
    await owner.patch(address).set(headers).send({ version: 1, title: 'اختيار المحرر' }).expect(200);
    send(id, 'رسالة لاحقة');
    expect((await owner.get(address)).body.data.title).toBe('اختيار المحرر');
    await owner.patch(address).set(headers).send({ version: 2, title }).expect(200);
    expect((await owner.get(address)).body.data.title).toBe(title);
  }
});

it('bounds generated labels and omits links, contact details and hidden formatting', async () => {
  const { id } = (await owner.post(base).set(headers).send({ requestId: randomUUID() }).expect(201)).body.data;
  const scope = workspaceScopeKey(server.db.getRow('users', 'usr-2')!.d);
  const input = 'رتب\u202E editor@example.test https://example.test/private ' + 'السؤال '.repeat(30);
  workspaceTurnJournal(server.db, scope, id).begin(randomUUID(), { input, model: 'fixture', provider: 'ollama' });
  const { title } = (await owner.get(base + '/' + id)).body.data;
  expect(title).toMatch(/^رتب \[بريد محجوب\] \[رابط\] السؤال.*…$/u);
  expect(Array.from(title)).toHaveLength(56);
  expect(title).not.toContain('example.test');
});
