import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let local: Awaited<ReturnType<typeof loginAgent>>;
let foreign: Awaited<ReturnType<typeof loginAgent>>;
const localWire = 'wire-idea-local';
const sharedWire = 'wire-idea-shared';
const web = { 'X-NRCS-Client': 'web' };
const route = (id: string) => '/api/v1/wires/' + id + '/editorial-idea';

beforeAll(async () => {
  server = await createTestServer();
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', { ...settings.d, stations: [
    { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
  ] }, settings.p, null);
  for (const [id, stationId] of [['usr-2', 'gaza'], ['usr-3', 'beirut']]) {
    const user = db.getRow('users', id)!;
    db.writeRow('users', id, { ...user.d, stationId }, user.p, null);
  }
  for (const [id, stationId] of [[localWire, 'gaza'], [sharedWire, undefined]]) {
    db.writeRow('wires', id!, { id, stationId, sourceId: 'manual', sourceName: 'مرصد المجلس',
      title: 'رصد اجتماع المجلس', summary: 'ادعاء من مادة الرصد يحتاج التحقق.' }, 0, null);
  }
  local = await loginAgent(server.app, 'editor@akhbar.tv');
  foreign = await loginAgent(server.app, 'journalist@akhbar.tv');
});
afterAll(() => server.close());

it('previews a scoped idea with its existing source and changes no records', async () => {
  const before = server.db.currentRev();
  const res = await local.get(route(localWire)).expect(200);
  expect(res.headers['cache-control']).toBe('no-store');
  expect(res.body.data).toMatchObject({ title: 'متابعة: رصد اجتماع المجلس', kind: 'follow-up',
    scope: { userId: 'usr-2', stationId: 'gaza' },
    source: { id: localWire, title: 'رصد اجتماع المجلس', name: 'مرصد المجلس', path: '/wires/' + localWire } });
  expect(res.body.data.question).toContain('ما الذي');
  expect(res.body.data.receipt).toBeUndefined();
  expect(JSON.stringify(res.body)).not.toContain('ادعاء من مادة الرصد');
  const unavailable = await foreign.get(route(localWire)).expect(404);
  expect(JSON.stringify(unavailable.body)).not.toContain('رصد اجتماع المجلس');
  await foreign.post(route(localWire)).set(web).send({
    scope: res.body.data.scope, sourceVersion: res.body.data.sourceVersion,
  }).expect(409);
  expect(server.db.currentRev()).toBe(before);
});

it('confirms one draft across concurrent and later compatible retries, without publishing or scheduling', async () => {
  const { data } = (await local.get(route(localWire)).expect(200)).body;
  const newsCount = server.db.listCollection('news').length;
  const taskCount = server.db.listCollection('tasks').length;
  const accept = () => local.post(route(localWire)).set(web).send({ scope: data.scope, sourceVersion: data.sourceVersion });
  const [a, b] = await Promise.all([accept().expect(200), accept().expect(200)]);
  expect(a.body.data).toEqual(b.body.data);
  const receipt = a.body.data;
  expect(receipt.path).toBe('/news/' + receipt.draftId);
  const draft = server.db.getRow('news', receipt.draftId)!;
  expect(draft.d).toMatchObject({ stationId: 'gaza', title: data.title, status: 'DRAFT', wireId: localWire,
    authorId: 'usr-2', isBreaking: false, summary: '', content: '', eventDate: '' });
  expect(draft.d.internalNotes).toContain('مادة المصدر: /wires/' + localWire);
  expect(draft.d).not.toHaveProperty('publishDate');
  expect(draft.d).not.toHaveProperty('scheduledDate');
  expect(server.db.listCollection('tasks')).toHaveLength(taskCount);
  expect(server.db.listCollection('news')).toHaveLength(newsCount + 1);
  const wire = server.db.getRow('wires', localWire)!;
  server.db.writeRow('wires', localWire, { ...wire.d, updatedAt: new Date().toISOString() }, wire.p, null);
  const changedRev = server.db.currentRev();
  expect((await accept().expect(200)).body.data).toEqual(receipt);
  expect((await local.get(route(localWire)).expect(200)).body.data.receipt).toEqual(receipt);
  expect(server.db.currentRev()).toBe(changedRev);
  server.db.writeRow('news', draft.id, { ...draft.d, deletedAt: new Date().toISOString() }, draft.p, null);
  const deletedRev = server.db.currentRev();
  await accept().expect(409);
  expect(server.db.currentRev()).toBe(deletedRev);
});

it('rejects stale first acceptance, foreign scope and an account that has lost news creation permission', async () => {
  const { data } = (await foreign.get(route(sharedWire)).expect(200)).body;
  const wire = server.db.getRow('wires', sharedWire)!;
  server.db.writeRow('wires', sharedWire, { ...wire.d, title: 'عنوان أحدث للمادة المرجعية' }, wire.p, null);
  const accept = (version: number, scope = data.scope) =>
    foreign.post(route(sharedWire)).set(web).send({ scope, sourceVersion: version });
  const before = server.db.currentRev();
  await accept(data.sourceVersion).expect(409);
  const refreshed = (await foreign.get(route(sharedWire)).expect(200)).body.data;
  await accept(refreshed.sourceVersion, { ...data.scope, stationId: 'gaza' }).expect(409);
  expect(server.db.currentRev()).toBe(before);
  const role = server.db.listCollection('roles').find(row => row.d.roleCode === 'JOURNALIST')!;
  server.db.writeRow('roles', role.id, { ...role.d, permissions: role.d.permissions.filter((permission: string) => permission !== 'news.create') }, role.p, null);
  const roleChanged = server.db.currentRev();
  await accept(refreshed.sourceVersion).expect(403);
  expect(server.db.currentRev()).toBe(roleChanged);
});
