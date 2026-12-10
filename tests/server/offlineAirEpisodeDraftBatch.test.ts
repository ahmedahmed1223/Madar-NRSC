import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let fixture: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => { fixture = await createTestServer(); });
afterEach(() => fixture.close());

async function prepare(actorId = 'usr-1') {
  const actor = fixture.db.getRow('users', actorId)!;
  const admin = await loginAgent(fixture.app, actor.d.email);
  const { db } = fixture;
  const setting = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', { ...setting.d, allowOfflineScriptEdits: true }, 0, actor.id);
  const episode = db.getRow('episodes', 'ep-101')!;
  const packetResponse = await admin.get(`/api/v1/air-offline/packet/${episode.id}`);
  expect(packetResponse.status).toBe(200);
  const packet = packetResponse.body.packet;
  const [a, b] = packet.show.segments;
  expect(packet.baseRows.filter((row: { segmentId?: string }) => [a.id, b.id].includes(row.segmentId)))
    .toEqual([a, b].map(segment => expect.objectContaining({ id: episode.id, segmentId: segment.id, v: episode.v })));
  const body = {
    collection: 'episodes', id: episode.id, baseV: episode.v, userId: actor.id, dbId: packet.dbId,
    segments: [{ segmentId: a.id, script: 'المقدمة المحررة محليًا' }, { segmentId: b.id, script: 'التقرير المحرر محليًا' }],
  };
  let lockV = 1;
  const post = (value: object = body) => admin.post('/api/v1/air-offline/apply-draft').set('X-NRCS-Client', 'web').send('segments' in value ? { lockV, ...value } : value);
  const lockId = `episodes:${episode.id}`;
  const acquire = async () => {
    const response = await admin.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
      ops: [{ c: 'editLocks', id: lockId, op: 'upsert', baseV: db.getRow('editLocks', lockId)?.v ?? 0,
        d: { id: lockId, collection: 'episodes', entityId: episode.id, heartbeat: Date.now() } }],
    });
    expect(response.body.results[0].ok).toBe(true);
    lockV = response.body.results[0].row.v;
    return lockV;
  };
  return { admin, db, episode, body, post, acquire };
}

it('reproduces the shared-version conflict with individual legacy requests', async () => {
  const { db, episode, body, post, acquire } = await prepare();
  const { segments, ...parent } = body;
  await acquire();
  expect((await post({ ...parent, ...segments[0] })).status).toBe(200);
  expect((await post({ ...parent, ...segments[1] })).status).toBe(409);
  const current = db.getRow('episodes', episode.id)!;
  expect(current.v).toBe(episode.v + 1);
  expect(current.d.rundown[0].scriptText).toBe(segments[0].script);
  expect(current.d.rundown[1].scriptText).toBe(episode.d.rundown[1].scriptText);
});

it('applies two local scripts from one episode version together without airing or approving', async () => {
  const { db, episode, body, post, acquire } = await prepare();
  const onAir = db.getRow('onAir', episode.id);
  await acquire();
  expect((await post()).status).toBe(200);
  const saved = db.getRow('episodes', episode.id)!;
  expect(saved.v).toBe(episode.v + 1);
  expect(saved.d.status).toBe(episode.d.status);
  expect(saved.d.rundown).toEqual(episode.d.rundown.map((segment: { id: string }) => {
    const draft = body.segments.find(edit => edit.segmentId === segment.id);
    return draft ? { ...segment, scriptText: draft.script } : segment;
  }));
  expect(db.getRow('onAir', episode.id)).toEqual(onAir);
  // Stale retry never writes a second time. Lost-response recovery is a separate gate.
  expect((await post()).status).toBe(409);
  expect(db.getRow('episodes', episode.id)).toEqual(saved);
});

it('does not partially apply a batch with stale revision, missing lock, or invalid segments', async () => {
  const { db, episode, body, post, acquire } = await prepare();
  expect((await post()).status).toBe(409);
  await acquire();
  expect((await post({ ...body, userId: 'not-the-current-user' })).status).toBe(403);
  expect((await post({ ...body, segments: [body.segments[0], { segmentId: 'unknown-segment', script: 'لا يُحفظ' }] })).status).toBe(400);
  expect((await post({ ...body, segments: [body.segments[0], body.segments[0]] })).status).toBe(400);
  expect(db.getRow('episodes', episode.id)).toEqual(episode);
});

it('preserves an actual colleague edit made after the packet was prepared', async () => {
  const { db, episode, body, post, acquire } = await prepare();
  const producer = await loginAgent(fixture.app, db.getRow('users', 'usr-4')!.d.email);
  const revised = episode.d.rundown.map((segment: { id: string }) =>
    segment.id === body.segments[1].segmentId ? { ...segment, scriptText: 'آخر تعديل من زميل' } : segment);
  const colleagueSave = await producer.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
    ops: [{ c: 'episodes', id: episode.id, op: 'upsert', baseV: episode.v, d: { ...episode.d, rundown: revised } }],
  });
  expect(colleagueSave.body.results[0]).toMatchObject({ ok: true });
  const colleagueEdit = db.getRow('episodes', episode.id)!;
  expect(colleagueEdit.d.rundown).toEqual(revised);
  expect(colleagueEdit.v).toBe(episode.v + 1);
  await acquire();
  expect((await post()).status).toBe(409);
  expect(db.getRow('episodes', episode.id)).toEqual(colleagueEdit);
});

it('denies an actor who can still read but lost editing access before confirmation', async () => {
  const { db, episode, body, post, acquire } = await prepare('usr-4');
  await acquire();
  const actor = db.getRow('users', body.userId)!;
  db.writeRow('users', actor.id, {
    ...actor.d,
    customPermissions: ['episodes.view', '!episodes.edit', '!rundown.edit', '!rundown.reorder'],
  }, actor.p, null);
  expect((await post()).status).toBe(403);
  expect(db.getRow('episodes', episode.id)).toEqual(episode);
});

it('cannot use a previous lease version after the same account renews it', async () => {
  const { db, episode, body, post, acquire } = await prepare();
  const originalLease = await acquire();
  const renewedLease = await acquire();
  expect(renewedLease).toBeGreaterThan(originalLease);
  expect((await post({ ...body, lockV: originalLease })).status).toBe(409);
  expect(db.getRow('episodes', episode.id)).toEqual(episode);
  expect((await post()).status).toBe(200);
});


it('reviews even one episode script against the exact version of its own lease', async () => {
  const { db, episode, body, post, acquire } = await prepare();
  const amendment = { ...body, segments: [body.segments[0]] };
  const earlier = await acquire();
  await acquire();
  expect((await post({ ...amendment, lockV: earlier })).status).toBe(409);
  expect(db.getRow('episodes', episode.id)).toEqual(episode);
  expect((await post(amendment)).status).toBe(200);
  const saved = db.getRow('episodes', episode.id)!;
  expect(saved.v).toBe(episode.v + 1);
  expect(saved.d).toEqual({
    ...episode.d,
    rundown: episode.d.rundown.map((segment: { id: string }) => segment.id === amendment.segments[0].segmentId
      ? { ...segment, scriptText: amendment.segments[0].script } : segment),
  });
});


it('does not disclose the current scripts to a reconciliation from a previous account or database', async () => {
  const { admin, episode, body } = await prepare();
  const target = (userId: string, dbId: string) =>
    admin.get('/api/v1/air-offline/draft-target/episodes/' + episode.id).query({ userId, dbId });
  const wrong = await target(body.userId, 'another-workspace').expect(409);
  expect(wrong.body.row).toBeUndefined();
  await target('previous-actor', body.dbId).expect(409);
  const current = await target(body.userId, body.dbId).expect(200);
  expect(current.body).toMatchObject({ row: { id: episode.id, v: episode.v }, userId: body.userId, dbId: body.dbId });
});


it('downloads an editable preparation brief and applies only the selected brief fields', async () => {
  const { admin, db, episode, body, post, acquire } = await prepare();
  const packet = await admin.get('/api/v1/air-offline/packet/' + episode.id).expect(200);
  expect(packet.body.packet.episodeBrief).toEqual(episode.d.brief);
  const { segments: _segments, ...target } = body;
  const reviewed = { ...target, brief: { idea: 'فكرة محرّرة دون اتصال', sources: 'المصادر التي راجعها المنتج' } };
  const oldLease = await acquire();
  const validLease = await acquire();
  expect((await post({ ...reviewed, lockV: oldLease })).status).toBe(409);
  expect((await post({ ...reviewed, lockV: validLease, status: 'ON_AIR' })).status).toBe(400);
  const beforeAir = db.getRow('onAir', episode.id);
  await post({ ...reviewed, lockV: validLease }).expect(200);
  const changed = db.getRow('episodes', episode.id)!;
  expect(changed.d).toEqual({ ...episode.d, brief: { ...episode.d.brief, ...reviewed.brief } });
  expect(changed.v).toBe(episode.v + 1);
  expect(db.getRow('onAir', episode.id)).toEqual(beforeAir);
  await post({ ...reviewed, lockV: validLease }).expect(409);
});

it('retains the saved brief when the episode revision changed after download', async () => {
  const { db, episode, body, post, acquire } = await prepare();
  const { segments: _segments, ...target } = body;
  const changed = db.writeRow('episodes', episode.id, { ...episode.d, brief: { message: 'رسالة حفظها زميل' } }, episode.p, null);
  const lockV = await acquire();
  await post({ ...target, brief: { message: 'مسودة قديمة' }, lockV }).expect(409);
  expect(db.getRow('episodes', episode.id)).toEqual(changed);
});


it('denies stale preparation authority even if the author can still edit rundown scripts', async () => {
  const { admin, db, episode, body, post, acquire } = await prepare('usr-4');
  const producer = db.getRow('users', body.userId)!;
  db.writeRow('users', producer.id, { ...producer.d, customPermissions: ['episodes.edit', 'rundown.edit'] }, producer.p, null);
  const packet = () => admin.get('/api/v1/air-offline/packet/' + episode.id).expect(200);
  expect((await packet()).body.packet.episodeBrief).toBeDefined();
  const { segments: _segments, ...target } = body;
  const lockV = await acquire();
  db.writeRow('users', producer.id, {
    ...producer.d, customPermissions: ['episodes.view', 'rundown.edit', '!episodes.edit'],
  }, producer.p, null);
  const downgraded = (await packet()).body.packet;
  expect(downgraded.canEdit).toBe(true);
  expect(downgraded.episodeBrief).toBeUndefined();
  await post({ ...target, brief: { idea: 'مسودة أُنشئت قبل سحب الصلاحية' }, lockV }).expect(403);
  expect(db.getRow('episodes', episode.id)).toEqual(episode);
});

it('refuses a preparation update if the episode is airing at confirmation', async () => {
  const { admin, db, episode, body, post, acquire } = await prepare();
  const { segments: _segments, ...target } = body;
  const lockV = await acquire();
  const live = db.writeRow('onAir', episode.id, { id: episode.id, episodeId: episode.id, status: 'LIVE' }, 0, null);
  const packet = await admin.get('/api/v1/air-offline/packet/' + episode.id).expect(200);
  expect(packet.body.packet.episodeBrief).toBeUndefined();
  await post({ ...target, brief: { idea: 'موجز لا يطبق أثناء البث' }, lockV }).expect(409);
  expect(db.getRow('episodes', episode.id)).toEqual(episode);
  expect(db.getRow('onAir', episode.id)).toEqual(live);
});


it('commits scripts and a preparation brief from the same review as one episode revision', async () => {
  const { db, episode, body, post, acquire } = await prepare();
  const beforeAir = db.getRow('onAir', episode.id);
  const brief = { ...episode.d.brief, idea: 'فكرة ونصوص في مراجعة واحدة' };
  await acquire();
  await post({ ...body, brief: { idea: brief.idea } }).expect(200);
  const result = db.getRow('episodes', episode.id)!;
  expect(result.v).toBe(episode.v + 1);
  expect(result.d).toEqual({
    ...episode.d, brief,
    rundown: episode.d.rundown.map((segment: { id: string }) => {
      const draft = body.segments.find(item => item.segmentId === segment.id);
      return draft ? { ...segment, scriptText: draft.script } : segment;
    }),
  });
  expect(db.getRow('onAir', episode.id)).toEqual(beforeAir);
  await post({ ...body, brief: { idea: brief.idea } }).expect(409);
  expect(db.getRow('episodes', episode.id)).toEqual(result);
});

it('does not save either part of a preparation review with a missing segment', async () => {
  const { db, episode, body, post, acquire } = await prepare();
  await acquire();
  await post({
    ...body,
    brief: { idea: 'يجب ألا تُحفظ هذه الفكرة' },
    segments: [...body.segments, { segmentId: 'segment-no-longer-in-episode', script: 'فقرة غير موجودة' }],
  }).expect(400);
  expect(db.getRow('episodes', episode.id)).toEqual(episode);
});
