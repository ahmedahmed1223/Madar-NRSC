import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let fixture: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => { fixture = await createTestServer(); });
afterEach(() => fixture.close());

async function prepare() {
  const { db, app } = fixture;
  const producer = db.getRow('users', 'usr-4')!;
  const editor = db.getRow('users', 'usr-2')!;
  db.writeRow('users', editor.id, {
    ...editor.d, customPermissions: ['episodes.view', '!episodes.edit', '!rundown.edit', '!rundown.reorder'],
  }, editor.p, null);
  const operator = await loginAgent(app, producer.d.email);
  const reviewer = await loginAgent(app, editor.d.email);
  const original = db.getRow('episodes', 'ep-101')!;
  const [sample] = original.d.rundown;
  const row = db.writeRow('episodes', original.id, {
    ...original.d, status: 'PLANNING', durationMinutes: 45,
    rundown: [
      { ...sample, id: 'fixed', segmentType: 'INTRO', durationSeconds: 2650, scriptText: 'هذه مقدمة محفوظة' },
      { ...sample, id: 'read', segmentType: 'NEWS_ITEM', durationSeconds: 0, scriptText: 'كلمة '.repeat(26), report: undefined },
      { ...sample, id: 'report', segmentType: 'REPORT', durationSeconds: 0, scriptText: '', report: { source: 'IN_HOUSE', targetSeconds: 73 } },
      { ...sample, id: 'talk', segmentType: 'DISCUSSION', durationSeconds: 0, scriptText: 'أسئلة للمناقشة', report: undefined },
    ],
  }, original.p, null);
  const url = '/api/v1/episodes/' + row.id + '/rundown-timing';
  const lockId = 'episodes:' + row.id;
  const acquire = async () => {
    const lock = await operator.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
      ops: [{ c: 'editLocks', id: lockId, op: 'upsert', baseV: db.getRow('editLocks', lockId)?.v ?? 0,
        d: { id: lockId, collection: 'episodes', entityId: row.id, heartbeat: Date.now() } }],
    });
    expect(lock.body.results[0].ok).toBe(true);
    return lock.body.results[0].row.v;
  };
  const apply = (review: { baseV: number; lockV: number; scope: object }, selectedIds: string[]) =>
    operator.post(url).set('X-NRCS-Client', 'web').send({ baseV: review.baseV, lockV: review.lockV, ...review.scope, selectedIds });
  return { db, row, operator, reviewer, producer, url, acquire, apply };
}

it('reviews only supported missing durations and applies just the selected estimate to the programme draft', async () => {
  const { db, row, url, operator, reviewer, acquire, apply } = await prepare();
  const lockV = await acquire();
  const air = db.getRow('onAir', row.id);
  await reviewer.get(url).expect(403);
  const preview = await operator.get(url).expect(200);
  const review = preview.body.data;
  expect(review).toMatchObject({ baseV: row.v, lockV, slotMinutes: 45, rows: [
    { segmentId: 'fixed', durationSeconds: 2650 },
    { segmentId: 'read', durationSeconds: null, proposal: { seconds: 12, source: 'SCRIPT_READING' } },
    { segmentId: 'report', durationSeconds: null, proposal: { seconds: 73, source: 'REPORT_TARGET' } },
    { segmentId: 'talk', durationSeconds: null },
  ] });
  expect(review.rows[0].proposal).toBeUndefined();
  expect(review.rows[3].proposal).toBeUndefined();
  expect(db.getRow('episodes', row.id)).toEqual(row);
  await reviewer.post(url).set('X-NRCS-Client', 'web')
    .send({ baseV: review.baseV, lockV: review.lockV, ...review.scope, selectedIds: ['read'] }).expect(403);
  await apply(review, ['read', 'talk']).expect(409);
  expect(db.getRow('episodes', row.id)).toEqual(row);
  await apply(review, ['read']).expect(200);
  const saved = db.getRow('episodes', row.id)!;
  expect(saved.v).toBe(row.v + 1);
  expect(saved.d).toMatchObject({ status: 'PLANNING', durationMinutes: 45, rundown: [
    { id: 'fixed', durationSeconds: 2650 }, { id: 'read', durationSeconds: 12 },
    { id: 'report', durationSeconds: 0 }, { id: 'talk', durationSeconds: 0 },
  ] });
  expect(saved.d.rundown.map((segment: { scriptText: string }) => segment.scriptText))
    .toEqual(row.d.rundown.map((segment: { scriptText: string }) => segment.scriptText));
  expect(db.getRow('onAir', row.id)).toEqual(air);
  await apply(review, ['report']).expect(409);
});

it('requires a fresh review after lease renewal or a concurrent edit and rejects an active programme', async () => {
  const { db, row, url, operator, acquire, apply } = await prepare();
  await acquire();
  const review = (await operator.get(url).expect(200)).body.data;
  await acquire();
  await apply(review, ['read']).expect(409);
  expect(db.getRow('episodes', row.id)).toEqual(row);
  const renewed = (await operator.get(url).expect(200)).body.data;
  const colleagueRevision = db.writeRow('episodes', row.id, { ...row.d, title: 'تحرير الزميل في نسخة أحدث' }, row.p, null);
  await apply(renewed, ['read']).expect(409);
  expect(db.getRow('episodes', row.id)).toEqual(colleagueRevision);
  const latest = (await operator.get(url).expect(200)).body.data;
  db.writeRow('onAir', row.id, { id: row.id, episodeId: row.id, status: 'LIVE' }, 0, null);
  await apply(latest, ['read']).expect(409);
  await operator.get(url).expect(409);
  expect(db.getRow('episodes', row.id)).toEqual(colleagueRevision);
  expect(db.getRow('onAir', row.id)!.d.status).toBe('LIVE');
});

it('rejects invalid legacy segment identities before issuing a review', async () => {
  const { db, row, url, operator, acquire } = await prepare();
  await acquire();
  const malformed = db.writeRow('episodes', row.id, {
    ...row.d, rundown: row.d.rundown.map((segment: { id: string }) =>
      segment.id === 'read' ? { ...segment, id: undefined } : segment),
  }, row.p, null);
  await operator.get(url).expect(409);
  expect(db.getRow('episodes', row.id)).toEqual(malformed);
});
