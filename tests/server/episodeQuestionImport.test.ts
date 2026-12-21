import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let fixture: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => { fixture = await createTestServer(); });
afterEach(() => fixture.close());

const path = '/api/v1/episodes/ep-101/question-import';
const questionText = 'كيف أثّرت القرارات الجديدة على التنقّل؟';
const unused = 'ما الأسئلة التي بقيت بلا إجابة؟';
const duplicate = 'كَيْفَ نَصِفُ الوضع الحالي؟';
const payload = { segmentId: 'discussion', guestId: 'guest-1', questions: [questionText, duplicate] };

async function setup() {
  const { db, app } = fixture;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', settings.id, { ...settings.d, stations: [
    { id: 'local', name: 'غزة', linkedIds: [] }, { id: 'remote', name: 'بيروت', linkedIds: [] },
  ] }, settings.p, null);
  for (const [id, stationId] of [['usr-4', 'local'], ['usr-5', 'remote'], ['usr-2', 'local']]) {
    const row = db.getRow('users', id)!;
    db.writeRow('users', id, { ...row.d, stationId, customPermissions: [
      'episodes.view', 'episodes.edit', 'programs.view',
    ] }, row.p, null);
  }
  const original = db.getRow('episodes', 'ep-101')!;
  db.writeRow('programs', 'ais16-program', { id: 'ais16-program', name: 'لقاء محلي', stationId: 'local' }, 0, null);
  const row = db.writeRow('episodes', original.id, { ...original.d, programId: 'ais16-program', status: 'PLANNING',
    rundown: [{ ...original.d.rundown[0], id: 'discussion', title: 'النقل', segmentType: 'DISCUSSION',
      guests: [{ guestId: 'guest-1', guestName: 'ضيف الفقرة', role: 'MAIN' }] }], guests: [],
    questions: [{ id: 'old-question', episodeId: original.id, questionText: 'كيف نصف الوضع الحالي؟', orderIndex: 2, isAsked: false }],
  }, original.p, null);
  const producer = await loginAgent(app, 'producer@akhbar.tv');
  const remote = await loginAgent(app, 'presenter@akhbar.tv');
  const sameStation = await loginAgent(app, 'editor@akhbar.tv');
  const lockId = 'episodes:' + original.id;
  const lock = await producer.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
    ops: [{ c: 'editLocks', id: lockId, op: 'upsert', baseV: db.getRow('editLocks', lockId)?.v ?? 0,
      d: { id: lockId, collection: 'episodes', entityId: row.id, heartbeat: Date.now() } }],
  });
  expect(lock.body.results[0].ok).toBe(true);
  const post = (endpoint: 'preview' | 'apply', body: unknown, agent = producer) =>
    agent.post(path + '/' + endpoint).set('X-NRCS-Client', 'web').send(body as object);
  return { db, row, producer, remote, sameStation, post };
}

it('previews only the submitted selection, skips Arabic duplicates and saves exactly one copy after losing the reply', async () => {
  const { db, row, post } = await setup();
  const outbound = vi.spyOn(globalThis, 'fetch');
  try {
    const rev = db.currentRev();
    await post('preview', { ...payload, questions: [] }).expect(400);
    await post('apply', payload).expect(400);
    await post('preview', { ...payload, questions: ['<script>بيانات</script>'] }).expect(400);
    const preview = (await post('preview', payload).expect(200)).body.data;
    expect(preview).toMatchObject({ episodeId: row.id, scope: { userId: 'usr-4', dbId: db.dbId },
      existingCount: 1, duplicateQuestions: [duplicate], segmentTitle: 'النقل', guestName: 'ضيف الفقرة',
      confirmation: { questions: [questionText], baseV: row.v } });
    expect(db.getRow('episodes', row.id)).toEqual(row);
    expect(db.currentRev()).toBe(rev);
    const allDuplicates = (await post('preview', { questions: [duplicate] }).expect(200)).body.data;
    expect(allDuplicates).not.toHaveProperty('confirmation');
    expect(allDuplicates.duplicateQuestions).toEqual([duplicate]);
    await post('apply', { ...preview.confirmation, questions: [unused] }).expect(409);
    const first = (await post('apply', preview.confirmation).expect(200)).body.data;
    const saved = db.getRow('episodes', row.id)!;
    expect(saved.v).toBe(row.v + 1);
    expect(saved.d.questions).toEqual([row.d.questions[0], expect.objectContaining({
      id: first.questionIds[0], questionText, aiAssisted: true, segmentId: 'discussion', guestId: 'guest-1',
      topicName: 'النقل', assignedToName: 'ضيف الفقرة', orderIndex: 3, isAsked: false,
    })]);
    expect(saved.d.rundown).toEqual(row.d.rundown);
    expect(saved.d.status).toBe(row.d.status);
    expect((await post('apply', preview.confirmation).expect(200)).body.data).toEqual(first);
    expect(db.getRow('episodes', row.id)).toEqual(saved);
    expect(outbound).not.toHaveBeenCalled();
  } finally { outbound.mockRestore(); }
});

it('rejects the other station and a borrowed review, and requires a new review after an episode change', async () => {
  const { db, row, post, remote, sameStation } = await setup();
  await post('preview', payload, remote).expect(404);
  const preview = (await post('preview', payload).expect(200)).body.data;
  await post('apply', preview.confirmation, remote).expect(404);
  await post('apply', preview.confirmation, sameStation).expect(409);
  const changed = db.writeRow('episodes', row.id, { ...row.d, title: 'نسخة محفوظة من زميل' }, row.p, null);
  await post('apply', preview.confirmation).expect(409);
  expect(db.getRow('episodes', row.id)).toEqual(changed);
  const latest = (await post('preview', payload).expect(200)).body.data;
  db.writeRow('onAir', row.id, { id: row.id, episodeId: row.id, status: 'LIVE' }, 0, null);
  await post('apply', latest.confirmation).expect(409);
  expect(db.getRow('episodes', row.id)).toEqual(changed);
});



it('checks the episode editing authority and active lock again before writing', async () => {
  const { db, row, post } = await setup();
  const preview = (await post('preview', payload).expect(200)).body.data;
  const u = db.getRow('users', 'usr-4')!;
  db.writeRow('users', u.id, { ...u.d, customPermissions: ['episodes.view', '!episodes.edit'] }, u.p, null);
  await post('apply', preview.confirmation).expect(404);
  db.writeRow('users', u.id, u.d, u.p, null);
  const lock = db.getRow('editLocks', 'episodes:' + row.id)!;
  db.writeRow('editLocks', lock.id, { ...lock.d, expiresAt: '2020-01-01T00:00:00Z' }, lock.p, null);
  await post('apply', preview.confirmation).expect(409);
  expect(db.getRow('episodes', row.id)).toEqual(row);
});
