import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let producer: Awaited<ReturnType<typeof loginAgent>>;
let colleague: Awaited<ReturnType<typeof loginAgent>>;
const episodeId = 'studio-draft-episode';
const programId = 'studio-draft-program';
const path = `/api/v1/programme-studio/${episodeId}/drafts`;
const proposals = [{ key: `${episodeId}:report:segment_1`, title: 'إعداد تقرير', detail: 'تحديد المشاهد المطلوبة', department: 'التقارير', source: 'rundown' }];

beforeAll(async () => {
  server = await createTestServer();
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', { ...settings.d, stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }] }, settings.p, null);
  const user = db.getRow('users', 'usr-4')!;
  db.writeRow('users', user.id, { ...user.d, stationId: 'gaza', departmentId: 'production', customPermissions: ['episodes.view', 'episodes.edit'] }, user.p, null);
  const role = db.listCollection('roles').find(row => row.d.roleCode === user.d.role)!;
  db.writeRow('roles', role.id, { ...role.d, screens: ['episodes'] }, role.p, null);
  db.writeRow('programs', programId, { id: programId, name: 'برنامج تجريبي', stationId: 'gaza' }, 0, null);
  db.writeRow('episodes', episodeId, { id: episodeId, programId, stationId: 'gaza', title: 'حلقة اختبار', status: 'PLANNING' }, 0, null);
  producer = await loginAgent(server.app, 'producer@akhbar.tv');
  colleague = await loginAgent(server.app, 'presenter@akhbar.tv');
});

afterAll(() => server.close());

it('saves only scoped review drafts, merges retries idempotently, and never creates operational tasks', async () => {
  const { db } = server;
  const tasksBefore = db.listCollection('tasks').length;
  const start = await producer.get(path).expect(200);
  expect(start.body.data.drafts).toEqual([]);
  const payload = { episodeVersion: start.body.data.episodeVersion, proposals };
  const first = await producer.post(path).set('X-NRCS-Client', 'web').send(payload).expect(200);
  const repeated = await producer.post(path).set('X-NRCS-Client', 'web').send(payload).expect(200);
  expect(first.body.data.drafts).toHaveLength(1);
  expect(repeated.body.data.drafts).toHaveLength(1);
  expect(repeated.body.data.drafts[0].id).toBe(first.body.data.drafts[0].id);
  expect(repeated.body.data.drafts[0]).toMatchObject({ ownerId: 'usr-4', episodeId, status: 'DRAFT' });
  expect(repeated.body.data.drafts[0]).not.toHaveProperty('assigneeId');
  expect(repeated.body.data.drafts[0]).not.toHaveProperty('dueDate');
  expect(db.listCollection('tasks')).toHaveLength(tasksBefore);
  const privateView = await colleague.get(path).expect(200);
  expect(privateView.body.data.drafts).toEqual([]);
});

it('rejects stale episode versions and proposals from users without edit permission', async () => {
  const { db } = server;
  const episode = db.getRow('episodes', episodeId)!;
  await producer.post(path).set('X-NRCS-Client', 'web').send({ episodeVersion: episode.v + 1, proposals }).expect(409);

  const user = db.getRow('users', 'usr-5')!;
  const role = db.listCollection('roles').find(row => row.d.roleCode === user.d.role)!;
  const original = role.d;
  const before = user.d;
  try {
    db.writeRow('users', user.id, { ...before, stationId: 'gaza', customPermissions: ['episodes.view'] }, user.p, null);
    db.writeRow('roles', role.id, { ...original, screens: ['episodes'] }, role.p, null);
    const noEdit = await loginAgent(server.app, 'presenter@akhbar.tv');
    const current = await noEdit.get(path).expect(200);
    await noEdit.post(path).set('X-NRCS-Client', 'web').send({ episodeVersion: current.body.data.episodeVersion, proposals }).expect(403);
  } finally {
    db.writeRow('users', user.id, before, user.p, null);
    db.writeRow('roles', role.id, original, role.p, null);
  }
});

it('serializes concurrent selections without losing either proposal and rejects empty or duplicate selections', async () => {
  const current = await producer.get(path).expect(200);
  const episodeVersion = current.body.data.episodeVersion;
  const first = { key: `${episodeId}:graphics:lower-third`, title: 'تجهيز الشريط التعريفي', detail: '', department: 'الجرافيك', source: 'episode' };
  const second = { key: `${episodeId}:edit:promo`, title: 'مراجعة مقطع ترويجي', detail: '', department: 'المونتاج', source: 'episode' };
  const [left, right] = await Promise.all([
    producer.post(path).set('X-NRCS-Client', 'web').send({ episodeVersion, proposals: [first] }),
    producer.post(path).set('X-NRCS-Client', 'web').send({ episodeVersion, proposals: [second] }),
  ]);
  expect(left.status).toBe(200);
  expect(right.status).toBe(200);
  const saved = await producer.get(path).expect(200);
  expect(saved.body.data.drafts.map((draft: { key: string }) => draft.key)).toEqual(expect.arrayContaining([first.key, second.key]));
  await producer.post(path).set('X-NRCS-Client', 'web').send({ episodeVersion, proposals: [] }).expect(400);
  await producer.post(path).set('X-NRCS-Client', 'web').send({ episodeVersion, proposals: [first, first] }).expect(400);
});
