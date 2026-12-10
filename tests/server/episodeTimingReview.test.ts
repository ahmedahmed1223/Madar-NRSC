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

async function prepareMedia() {
  const base = await prepare();
  const { db, row, operator, url } = base;
  const rights = { status: 'CLEARED', origin: 'STATION' };
  const video = (id: string, props: object = {}) => db.writeRow('media', id, {
    id, title: id, mediaType: 'VIDEO', durationSeconds: 81.6, tags: [], rights, ...props,
  }, 0, null);
  const cleared = video('test-media-cleared', { title: 'حزمة مدتها مسجلة' });
  const restricted = video('test-media-restricted', { rights: { status: 'RESTRICTED' } });
  const unrecorded = video('test-media-unrecorded', { rights: undefined });
  const unresolved = video('test-media-no-duration', { durationSeconds: undefined });
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const expiredBySlot = video('test-media-expired-by-slot', { rights: { ...rights, expiresAt } });
  const second = video('test-media-second', { mediaType: 'AUDIO', durationSeconds: 46 });
  const otherStation = video('test-media-other-station', { title: 'مادة لا يراها حساب المنتج', stationId: 'studio-secret' });
  const singleUse = video('test-media-once-used', {
    rights: { status: 'CLEARED', origin: 'ONE_TIME' },
    broadcastUse: { showId: 'previous-show', startedAt: '2024-01-01T12:00:00.000Z', segmentId: 'previous-segment', recordedAt: '2024-01-01T12:01:00.000Z' },
  });
  const future = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const setting = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', setting.id, { ...setting.d, defaultTimezone: 'UTC', moduleAccess: {
    ...setting.d.moduleAccess,
    media: { mode: 'everyone', scopes: [
      { stationId: 'studio-secret', mode: 'selected', audiences: [{ userIds: ['usr-1'] }] },
    ] },
  } }, setting.p, null);
  const report = row.d.rundown.find((segment: { id: string }) => segment.id === 'report');
  const rundown = [
    { ...report, id: 'media-selected', mediaIds: [cleared.id, cleared.id] },
    { ...report, id: 'media-restricted', mediaIds: [restricted.id] },
    { ...report, id: 'media-unrecorded', mediaIds: [unrecorded.id] },
    { ...report, id: 'media-no-duration', mediaIds: [unresolved.id] },
    { ...report, id: 'media-expiry', mediaIds: [expiredBySlot.id] },
    { ...report, id: 'media-ambiguous', mediaIds: [cleared.id, second.id] },
    { ...report, id: 'media-station', mediaIds: [otherStation.id] },
    { ...report, id: 'media-once', mediaIds: [singleUse.id] },
    { ...report, id: 'media-audio', mediaIds: [second.id] },
    { ...report, id: 'media-no-fallback', mediaIds: [unresolved.id], report: undefined },
  ];
  const episode = db.writeRow('episodes', row.id, {
    ...row.d, broadcastDate: future.toISOString().slice(0, 10), startTime: '14:30', rundown,
  }, row.p, null);
  await base.acquire();
  const review = async () => (await operator.get(url).expect(200)).body.data;
  const confirm = (reviewData: any, selectedIds: string[], reviewedMedia: object[]) =>
    operator.post(url).set('X-NRCS-Client', 'web').send({
      ...reviewData.scope, baseV: reviewData.baseV, lockV: reviewData.lockV, selectedIds, reviewedMedia,
    });
  return { ...base, episode, cleared, review, confirm };
}

it('uses a single explicitly attached permitted media duration and falls back without exposing restricted media', async () => {
  const { db, row, episode, cleared, review, confirm } = await prepareMedia();
  const preview = await review();
  expect(preview.rows.map((entry: { proposal?: { source: string } }) => entry.proposal?.source)).toEqual([
    'MEDIA_DURATION', 'REPORT_TARGET', 'REPORT_TARGET', 'REPORT_TARGET', 'REPORT_TARGET', 'REPORT_TARGET',
    'REPORT_TARGET', 'REPORT_TARGET', 'MEDIA_DURATION', undefined,
  ]);
  expect(preview.rows[0].proposal).toEqual({
    source: 'MEDIA_DURATION', seconds: 82, assetId: cleared.id, assetV: cleared.v, assetTitle: cleared.d.title,
  });
  expect(preview.rows[8].proposal).toMatchObject({ source: 'MEDIA_DURATION', seconds: 46 });
  expect(JSON.stringify(preview)).not.toContain('مادة لا يراها حساب المنتج');
  await confirm(preview, ['media-selected'], []).expect(409);
  expect(db.getRow('episodes', row.id)).toEqual(episode);
  await confirm(preview, ['media-selected'], [
    { segmentId: 'media-selected', assetId: cleared.id, assetV: cleared.v },
  ]).expect(200);
  const saved = db.getRow('episodes', row.id)!;
  expect(saved.d.rundown[0].durationSeconds).toBe(82);
  expect(saved.d.rundown[0].mediaIds).toEqual(episode.d.rundown[0].mediaIds);
  expect(saved.d.rundown.slice(1).every((entry: { durationSeconds: number }) => entry.durationSeconds === 0)).toBe(true);
});

it('rejects the reviewed selection when asset timing, rights, or station access changes', async () => {
  const { db, episode, cleared, row, review, confirm } = await prepareMedia();
  const start = await review();
  const bound = (assetV: number) => [{ segmentId: 'media-selected', assetId: cleared.id, assetV }];
  const revised = db.writeRow('media', cleared.id, { ...cleared.d, durationSeconds: 99 }, cleared.p, null);
  await confirm(start, ['media-selected'], bound(cleared.v)).expect(409);
  const afterTime = await review();
  expect(afterTime.rows[0].proposal).toMatchObject({ source: 'MEDIA_DURATION', seconds: 99, assetV: revised.v });
  db.writeRow('media', cleared.id, { ...revised.d, rights: { status: 'RESTRICTED' } }, cleared.p, null);
  await confirm(afterTime, ['media-selected'], bound(revised.v)).expect(409);
  expect((await review()).rows[0].proposal.source).toBe('REPORT_TARGET');
  const restored = db.writeRow('media', cleared.id, revised.d, cleared.p, null);
  const beforeRevocation = await review();
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: {
    ...settings.d.moduleAccess, media: { mode: 'disabled' },
  } }, settings.p, null);
  await confirm(beforeRevocation, ['media-selected'], bound(restored.v)).expect(409);
  expect(db.getRow('episodes', row.id)).toEqual(episode);
});

it('uses expiring rights only when the scheduled use is known and before expiry', async () => {
  const { db, row, episode, cleared, review } = await prepareMedia();
  const shortRights = { ...cleared.d.rights, expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString() };
  db.writeRow('media', cleared.id, { ...cleared.d, rights: shortRights }, cleared.p, null);
  expect((await review()).rows[0].proposal.source).toBe('REPORT_TARGET');
  const start = new Date(episode.d.broadcastDate + 'T' + episode.d.startTime + 'Z');
  const partialRights = { ...cleared.d.rights, expiresAt: new Date(start.getTime() + 30_000).toISOString() };
  db.writeRow('media', cleared.id, { ...cleared.d, rights: partialRights }, cleared.p, null);
  expect((await review()).rows[0].proposal.source).toBe('REPORT_TARGET');
  const longRights = { ...cleared.d.rights, expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString() };
  db.writeRow('media', cleared.id, { ...cleared.d, rights: longRights }, cleared.p, null);
  expect((await review()).rows[0].proposal.source).toBe('MEDIA_DURATION');
  const current = db.getRow('episodes', row.id)!;
  const [first, second, ...remaining] = episode.d.rundown;
  db.writeRow('episodes', row.id, { ...current.d, rundown: [second, first, ...remaining] }, current.p, null);
  // The prior report has an unset planned length. Its estimate does not establish a confirmed start time.
  expect((await review()).rows[1].proposal.source).toBe('REPORT_TARGET');
});
