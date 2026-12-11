import { afterAll, beforeAll, expect, it } from 'vitest';
import type request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let admin: request.Agent;
let producer: request.Agent;
let editor: request.Agent;

beforeAll(async () => {
  server = await createTestServer();
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', 'singleton', {
    ...settings.d,
    stations: [
      { id: 'gaza', name: 'المحطة الرئيسية', isMain: true, linkedIds: [] },
      { id: 'beirut', name: 'بيروت', linkedIds: ['field-beirut'] },
      { id: 'field-beirut', name: 'نقطة بيروت الميدانية', linkedIds: ['beirut'] },
      { id: 'istanbul', name: 'إسطنبول', linkedIds: [] },
    ],
    stationsArchive: [{ id: 'old-point', name: 'النقطة السابقة' }],
  }, settings.p, 'system');
  for (const [email, stationId] of [['producer@akhbar.tv', 'beirut'], ['editor@akhbar.tv', 'istanbul']]) {
    const user = server.db.listCollection('users').find(row => row.d.email === email)!;
    server.db.writeRow('users', user.id, { ...user.d, stationId }, user.p, 'system');
  }
  admin = await loginAgent(server.app, 'admin@akhbar.tv');
  producer = await loginAgent(server.app, 'producer@akhbar.tv');
  editor = await loginAgent(server.app, 'editor@akhbar.tv');
});
afterAll(() => server?.close());

async function write<T extends { id: string }>(agent: request.Agent, c: string, d: T, baseV?: number) {
  const result = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
    .send({ ops: [{ c, id: d.id, op: 'upsert', d, baseV }] }).expect(200);
  return result.body.results[0];
}

const story = (id: string, stationId?: string) => ({
  id, title: id, slug: id, description: '', categoryId: '', priority: 'NORMAL', status: 'ACTIVE', keywords: [],
  startedAt: '2030-01-10T08:00:00Z', stationId,
});
const resource = (id: string, stationId?: string) => ({ id, name: id, kind: 'STUDIO', isActive: true, stationId });
const booking = (id: string, resourceId: string) => ({
  id, title: id, resourceId, status: 'CONFIRMED', start: '2030-01-10T09:00:00Z', end: '2030-01-10T11:00:00Z',
});
async function rows(agent: request.Agent, collection: string) {
  const { body } = await agent.get('/api/v1/data').expect(200);
  return body.collections[collection].map((row: { id: string }) => row.id);
}

it('field coverage keeps its station and is hidden from an unrelated desk while shared coverage remains visible', async () => {
  const local = story('field-coverage', 'field-beirut');
  const saved = await write(admin, 'stories', local);
  expect(saved).toMatchObject({ ok: true, row: { d: { stationId: 'field-beirut' } } });
  expect(await write(admin, 'stories', story('shared-coverage'))).toMatchObject({ ok: true });
  expect(await rows(producer, 'stories')).toContain(local.id);
  expect(await rows(editor, 'stories')).not.toContain(local.id);
  expect(await rows(editor, 'stories')).toContain('shared-coverage');
  const denied = await write(editor, 'stories', { ...local, stationId: 'istanbul' }, saved.row.v);
  expect(denied).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(denied.current).toBeUndefined();
  expect(await write(editor, 'stories', story('forged-coverage', 'field-beirut'))).toMatchObject({ ok: false });
  expect(await write(admin, 'stories', story('unknown-coverage', 'missing-point'))).toMatchObject({ ok: false });
  const shared = await write(admin, 'stories', story(local.id), saved.row.v);
  expect(shared).toMatchObject({ ok: true });
  expect(await rows(editor, 'stories')).toContain(local.id);
  const snapshot = (await editor.get('/api/v1/data').expect(200)).body;
  expect(await write(admin, 'stories', local, shared.row.v)).toMatchObject({ ok: true });
  const changes = await editor.get('/api/v1/data/changes').query({ since: snapshot.rev, access: snapshot.access }).expect(200);
  expect(changes.body.reset).toBe(true);
  expect(await rows(editor, 'stories')).not.toContain(local.id);
});

it('bookings inherit the scope of the selected resource even when the booking is untagged', async () => {
  const local = resource('field-resource', 'field-beirut');
  expect(await write(admin, 'resources', local)).toMatchObject({ ok: true, row: { d: { stationId: 'field-beirut' } } });
  const sharedResource = await write(admin, 'resources', resource('shared-resource'));
  expect(sharedResource).toMatchObject({ ok: true });
  expect(await rows(producer, 'resources')).toContain(local.id);
  expect(await rows(editor, 'resources')).not.toContain(local.id);
  expect(await rows(editor, 'resources')).toContain('shared-resource');
  expect(await write(editor, 'bookings', booking('forged-booking', local.id))).toMatchObject({ ok: false });
  const saved = await write(producer, 'bookings', booking('field-booking', local.id));
  expect(saved).toMatchObject({ ok: true });
  expect(await rows(producer, 'bookings')).toContain('field-booking');
  expect(await rows(editor, 'bookings')).not.toContain('field-booking');
  expect(await write(editor, 'bookings', { ...saved.row.d, resourceId: 'shared-resource' }, saved.row.v)).toMatchObject({ ok: false });
  const shared = await write(editor, 'bookings', booking('shared-booking', 'shared-resource'));
  expect(shared).toMatchObject({ ok: true });
  expect(await write(editor, 'bookings', { ...shared.row.d, resourceId: local.id }, shared.row.v)).toMatchObject({ ok: false });
  expect(await rows(producer, 'bookings')).toContain('shared-booking');
  const snapshot = (await editor.get('/api/v1/data').expect(200)).body;
  expect(await write(admin, 'resources', resource('shared-resource', 'field-beirut'), sharedResource.row.v)).toMatchObject({ ok: true });
  const changes = await editor.get('/api/v1/data/changes').query({ since: snapshot.rev, access: snapshot.access }).expect(200);
  expect(changes.body.reset).toBe(true);
  expect(await rows(editor, 'bookings')).not.toContain('shared-booking');
});

it('a central administrator can preserve an archived station binding but cannot create one', async () => {
  const archived = resource('archived-resource', 'old-point');
  const prior = server.db.writeRow('resources', archived.id, archived, 100, 'system');
  expect(await rows(admin, 'resources')).toContain(archived.id);
  expect(await rows(editor, 'resources')).not.toContain(archived.id);
  expect(await write(admin, 'resources', { ...archived, name: 'مورد مؤرشف' }, prior.v)).toMatchObject({ ok: true });
  expect(await write(admin, 'resources', resource('new-to-archive', 'old-point'))).toMatchObject({ ok: false });
  expect(await write(admin, 'bookings', booking('new-booking-to-archive', archived.id))).toMatchObject({ ok: false });
});

it('requires the current episode to own its montage delivery before readiness approval', async () => {
  const seed = server.db.listCollection('episodes').find(row => row.d.rundown?.length)!.d;
  const segmentId = 'paired-readiness-segment';
  const sourceClip = server.db.listCollection('media').find(row => row.d.mediaType === 'VIDEO')!.d;
  const readyClip = { ...sourceClip, id: 'paired-ready-video', videoStatus: 'READY', rights: undefined, stationId: 'beirut' };
  server.db.writeRow('media', readyClip.id, readyClip, 100, 'system');
  const [left, right] = ['beirut', 'istanbul'].map(stationId => ({
    ...seed, id: 'paired-episode-' + stationId, stationId, ownerStationId: stationId,
    status: 'IN_PREPARATION', questions: [], guests: [], topics: [],
    rundown: [{ id: segmentId, title: 'فقرة تقرير', segmentType: 'REPORT', durationSeconds: 90,
      orderIndex: 1, scriptText: 'نص التقرير محفوظ', mediaIds: [] }],
  }));
  const leftRow = server.db.writeRow('episodes', left.id, left, 100, 'system');
  server.db.writeRow('episodes', right.id, right, 100, 'system');
  const at = '2026-12-08T08:00:00.000Z';
  const delivery = (id: string, episodeId: string, stationId: string) => ({
    id, title: 'تسليم المونتاج', type: 'MONTAGE', departmentId: 'montage',
    priority: 'NORMAL', status: 'DONE', requesterId: left.producerId,
    resultMediaId: readyClip.id, stationId, createdAt: at, updatedAt: at,
    link: { kind: 'segment', episodeId, segmentId, title: 'فقرة تقرير' },
  });

  const unrelated = delivery('paired-readiness-other', right.id, 'istanbul');
  server.db.writeRow('requests', unrelated.id, unrelated, 100, 'system');
  expect(await rows(producer, 'episodes')).toContain(left.id);

  const approve = { ...left, status: 'READY_FOR_BROADCAST' };
  const onAir = server.db.listCollection('onAir');
  const rejected = await write(producer, 'episodes', approve, leftRow.v);
  expect(rejected).toMatchObject({ ok: false });
  expect(JSON.stringify(rejected)).toContain('لم يُرفق فيديو');
  expect(server.db.getRow('episodes', left.id)).toMatchObject({ v: leftRow.v, d: { status: 'IN_PREPARATION' } });

  const related = delivery('paired-readiness-current', left.id, 'beirut');
  server.db.writeRow('requests', related.id, related, 100, 'system');
  expect(await write(producer, 'episodes', approve, leftRow.v)).toMatchObject({
    ok: true, row: { d: { status: 'READY_FOR_BROADCAST' } },
  });
  expect(server.db.listCollection('onAir')).toEqual(onAir);
});
