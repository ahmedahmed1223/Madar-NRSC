import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let editor: Awaited<ReturnType<typeof loginAgent>>;
let other: Awaited<ReturnType<typeof loginAgent>>;
const id = 'relationship-origin';
const matchId = 'relationship-visible';
const hiddenId = 'relationship-hidden';
const route = (storyId = id) => '/api/v1/stories/' + storyId + '/relationships';
const headers = { 'X-NRCS-Client': 'web' };
const words = ['الانتخابات المحلية', 'المشاركة الشبابية'];

beforeAll(async () => {
  server = await createTestServer();
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', { ...settings.d, stations: [
    { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
  ] }, settings.p, null);
  for (const [userId, stationId] of [['usr-2', 'gaza'], ['usr-3', 'beirut']]) {
    const user = db.getRow('users', userId)!;
    db.writeRow('users', userId, { ...user.d, stationId }, user.p, null);
  }
  for (const [storyId, title, stationId, keywords] of [
    [id, 'التغطية الرئيسية', 'gaza', words],
    [matchId, 'تغطية مرئية مشابهة', 'gaza', ['الإنتخابات المحلية', 'المشاركة الشبابية', 'خلفية أخرى']],
    [hiddenId, 'عنوان محطة محجوبة', 'beirut', words],
    ['relationship-weak', 'أدلة غير كافية', 'gaza', words.slice(0, 1)],
  ] as const) {
    db.writeRow('stories', storyId, { id: storyId, title, stationId, keywords, status: 'ACTIVE' }, 0, null);
  }
  editor = await loginAgent(server.app, 'editor@akhbar.tv');
  other = await loginAgent(server.app, 'journalist@akhbar.tv');
});
afterAll(() => server.close());

it('returns only visible coverage suggestions with matching recorded evidence and makes no writes on preview', async () => {
  const before = server.db.currentRev();
  const response = await editor.get(route()).expect(200);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.body.data).toMatchObject({ storyId: id, canConfirm: true, saved: [],
    suggestions: [{ storyId: matchId, title: 'تغطية مرئية مشابهة', kind: 'possible-similarity', keywords: words }] });
  expect(response.body.data.suggestions).toHaveLength(1);
  expect(JSON.stringify(response.body)).not.toContain('عنوان محطة محجوبة');
  await other.get(route()).expect(404);
  const weak = await editor.get(route('relationship-weak')).expect(200);
  expect(weak.body.data.suggestions).toEqual([]);
  expect(server.db.currentRev()).toBe(before);
});

it('refuses a hidden or stale target and only writes one symmetric relation on explicit confirmation', async () => {
  const { data } = (await editor.get(route()).expect(200)).body;
  const post = (patch: Record<string, unknown> = {}) => editor.post(route()).set(headers).send({
    scope: data.scope, sourceVersion: data.sourceVersion,
    targetId: matchId, targetVersion: data.suggestions[0].version, ...patch,
  });
  const before = server.db.currentRev();
  await post({ targetId: hiddenId }).expect(404);
  await post({ scope: { ...data.scope, dbId: 'other-db' } }).expect(409);
  expect(server.db.currentRev()).toBe(before);

  const target = server.db.getRow('stories', matchId)!;
  const changed = server.db.writeRow('stories', matchId, { ...target.d, title: 'عنوان النسخة الحالية' }, target.p, null);
  const afterChange = server.db.currentRev();
  await post().expect(409);
  expect(server.db.currentRev()).toBe(afterChange);
  const confirmed = await post({ targetVersion: changed.v }).expect(200);
  expect(confirmed.body.data).toMatchObject({ storyId: matchId, title: 'عنوان النسخة الحالية', kind: 'possible-similarity', keywords: words });
  const afterConfirm = server.db.currentRev();
  await post({ targetVersion: changed.v }).expect(200);
  expect(server.db.currentRev()).toBe(afterConfirm);
  const forward = await editor.get(route()).expect(200);
  expect(forward.body.data.suggestions).toEqual([]);
  expect(forward.body.data.saved).toHaveLength(1);
  const reverse = await editor.get(route(matchId)).expect(200);
  expect(reverse.body.data.saved).toMatchObject([{ storyId: id }]);
  await other.get(route(matchId)).expect(404);
  expect(server.db.getRow('stories', id)?.v).toBe(data.sourceVersion);
  expect(server.db.getRow('stories', matchId)?.v).toBe(changed.v);
  const bootstrap = await editor.get('/api/v1/data').expect(200);
  expect(bootstrap.body.collections.storyRelations).toEqual([]);
  const genericWrite = await editor.post('/api/v1/data/sync').set(headers).send({ ops: [
    { c: 'storyRelations', op: 'upsert', id: 'forged-relation', d: { storyIds: [id, hiddenId] } },
  ] }).expect(200);
  expect(genericWrite.body.results[0].ok).toBe(false);

  server.db.writeRow('stories', matchId, { ...changed.d, stationId: 'beirut' }, changed.p, null);
  expect((await editor.get(route()).expect(200)).body.data.saved).toEqual([]);
  expect((await other.get(route(matchId)).expect(200)).body.data.saved).toEqual([]);
});
