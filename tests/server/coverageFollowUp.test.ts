import { afterAll, beforeAll, expect, it } from 'vitest';
import type { CoverageFollowUp, CoverageFollowUpChange } from '../../src/shared/coverageFollowUp';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let editor: Awaited<ReturnType<typeof loginAgent>>;
let other: Awaited<ReturnType<typeof loginAgent>>;
let approver: Awaited<ReturnType<typeof loginAgent>>;

const source = 'wire-manual-coverage-follow';
const headers = { 'X-NRCS-Client': 'web' };
const path = (story: string) => '/api/v1/stories/' + story + '/follow-up';
const action = (agent: typeof editor, story: string, data: CoverageFollowUp, change: CoverageFollowUpChange) =>
  agent.post(path(story)).set(headers).send({ scope: data.scope, revision: data.revision, ...change });
const state = async (agent: typeof editor, story: string): Promise<CoverageFollowUp> => (await agent.get(path(story)).expect(200)).body.data;
const testBody = 'تتضمن هذه المادة النص الكامل للمراجعة التحريرية في غرفة الأخبار ضمن بيانات الاختبار المحلية.';
const notices = () => server.db.listCollection('notifications')
  .map(row => row.d).filter(row => row.title === 'تحديث على تغطية تتابعها');

function createStory(id: string, stationId = 'gaza') {
  server.db.writeRow('stories', id, { id, title: 'تغطية اختبار المتابعة', stationId, status: 'ACTIVE' }, 0, null);
}

async function subscribe(story: string, agent = editor) {
  return (await action(agent, story, await state(agent, story), { action: 'subscribe', days: 1 }).expect(200)).body.data;
}

async function storedApproval(storyId: string, id: string, wireId: string | undefined = source, stationId = 'gaza') {
  const db = server.db;
  const article = db.writeRow('news', id, { id, title: 'افتتاح المنتدى المحلي', categoryId: 'cat-2',
    stationId, authorId: 'usr-2', storyId, wireId, status: 'UNDER_REVIEW', content: testBody, isBreaking: false,
  }, 0, null);
  const op = { c: 'news', op: 'upsert', id, baseV: article.v, d: { ...article.d, status: 'APPROVED' } };
  const send = () => approver.post('/api/v1/data/sync').set(headers).send({ ops: [op] });
  const approved = await send().expect(200);
  expect(approved.body.results[0], JSON.stringify(approved.body.results[0])).toMatchObject({ ok: true });
  return send;
}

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
  db.writeRow('wires', source, { id: source, stationId: 'gaza', title: 'المادة الأصلية', sourceName: 'مرصد البلدية' }, 0, null);
  editor = await loginAgent(server.app, 'editor@akhbar.tv');
  other = await loginAgent(server.app, 'journalist@akhbar.tv');
  approver = await loginAgent(server.app, 'admin@akhbar.tv');
});
afterAll(() => server.close());

it('delivers one private in-app notice for an approved story update, and rechecks its evidence on read', async () => {
  const story = 'follow-live';
  createStory(story);
  const idle = await state(editor, story);
  expect(idle).toMatchObject({ status: 'idle', station: 'غزة', revision: 0 });
  const start = () => action(editor, story, idle, { action: 'subscribe', days: 1 }).expect(200);
  const [subscribed, retry] = await Promise.all([start(), start()]);
  expect(retry.body).toEqual(subscribed.body);
  const active = subscribed.body.data;
  expect(active.status).toBe('active');
  expect(Date.parse(active.expiresAt) - Date.parse(active.startedAt)).toBe(86_400_000);
  await other.get(path(story)).expect(404);
  await action(other, story, idle, { action: 'subscribe', days: 1 }).expect(404);
  const before = notices().length;
  await storedApproval(story, 'follow-no-evidence', 'wire-missing');
  expect(notices()).toHaveLength(before);
  const replay = await storedApproval(story, 'follow-with-evidence');
  await replay().expect(200);
  await storedApproval(story, 'follow-second-update');
  expect(notices()).toHaveLength(before + 1);
  expect(notices().find(row => row.userId === 'usr-2')).toMatchObject({ inAppOnly: true });
  expect(JSON.stringify(notices())).not.toContain('مرصد البلدية');
  const delivered = await state(editor, story);
  expect(delivered).toMatchObject({ status: 'matched', evidence: {
    articleId: 'follow-with-evidence', wireId: source, source: 'مرصد البلدية', title: 'المادة الأصلية',
  } });
  expect((await start()).body.data).toEqual(delivered);
  const wire = server.db.getRow('wires', source)!;
  try {
    server.db.writeRow('wires', source, { ...wire.d, stationId: 'beirut' }, wire.p, null);
    expect(await state(editor, story)).not.toHaveProperty('evidence');
  } finally {
    server.db.writeRow('wires', source, wire.d, wire.p, null);
  }
});

it('cancellation and revoked station access suppress delivery, and the other station has its own scope', async () => {
  const before = notices().length;
  const story = 'follow-cancelled';
  createStory(story);
  createStory('follow-independent', 'beirut');
  expect(await state(other, 'follow-independent')).toMatchObject({ station: 'بيروت', status: 'idle' });
  const inactive = await state(editor, story);
  const active = await subscribe(story);
  await action(editor, story, active, { action: 'cancel' }).expect(200);
  await action(editor, story, inactive, { action: 'subscribe', days: 1 }).expect(409);
  await storedApproval(story, 'follow-cancelled-update');
  expect(await state(editor, story)).toMatchObject({ status: 'idle' });
  const revoked = 'follow-revoked';
  createStory(revoked);
  await subscribe(revoked);
  const user = server.db.getRow('users', 'usr-2')!;
  try {
    server.db.writeRow('users', user.id, { ...user.d, stationId: 'beirut' }, user.p, null);
    await storedApproval(revoked, 'follow-revoked-update');
    await editor.get(path(revoked)).expect(404);
  } finally {
    server.db.writeRow('users', user.id, user.d, user.p, null);
  }
  expect(notices()).toHaveLength(before);
});


it('keeps late approvals out of the expired window and disallows subscribing under a stale station review', async () => {
  const story = 'follow-expired';
  createStory(story);
  await subscribe(story);
  const before = notices().length;
  const [saved] = server.db.listMetadataWithPrefix('coverage-follow-up:' + story + ':');
  const stored = JSON.parse(saved.value);
  server.db.setMeta(saved.key, JSON.stringify({ ...stored, period: { ...stored.period,
    startedAt: '2000-01-01T00:00:00.000Z', expiresAt: '2000-01-02T00:00:00.000Z',
  } }));
  await storedApproval(story, 'follow-expired-update');
  expect(await state(editor, story)).toMatchObject({ status: 'expired', expiresAt: '2000-01-02T00:00:00.000Z' });
  expect(notices()).toHaveLength(before);

  const crossStationBefore = await state(approver, story);
  const existing = server.db.getRow('stories', story)!;
  server.db.writeRow('stories', story, { ...existing.d, stationId: 'beirut' }, existing.p, null);
  await action(approver, story, crossStationBefore, { action: 'subscribe', days: 3 }).expect(409);
  expect(await state(approver, story)).toMatchObject({ station: 'بيروت', status: 'idle' });
});
