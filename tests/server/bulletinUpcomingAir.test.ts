import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
type Agent = Awaited<ReturnType<typeof loginAgent>>;
let director: Agent, editor: Agent;
const bulletinId = 'upcoming-air';
const first = 'upcoming-first', second = 'upcoming-second', third = 'upcoming-third';
const state = () => server.db.getRow('onAir', bulletinId);
const story = (id: string) => server.db.getRow('bulletinStories', id)!;
const submit = async (agent: Agent, op: object) => {
  const response = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [op] }).expect(200);
  return response.body.results[0];
};
const take = async (currentSegmentId: string, status: 'LIVE' | 'ENDED' = 'LIVE') => {
  expect(await submit(director, { c: 'onAir', op: 'upsert', id: bulletinId, baseV: state()?.v,
    d: { id: bulletinId, episodeId: bulletinId, status, currentSegmentId } })).toMatchObject({ ok: true });
  return state()!.d.startedAt as string;
};
const edit = (id: string, upcomingAirStartedAt: string) => {
  const { d, v } = story(id);
  return { c: 'bulletinStories', op: 'upsert', id, baseV: v, upcomingAirStartedAt,
    d: { ...d, script: d.script + ' بعد المراجعة' } };
};
const conflict = async (op: ReturnType<typeof edit>) => {
  const before = server.db.getRow('bulletinStories', op.id, true);
  expect(await submit(editor, op)).toMatchObject({ ok: false, code: 'CONFLICT' });
  expect(server.db.getRow('bulletinStories', op.id, true)).toEqual(before);
};

beforeEach(async () => {
  server = await createTestServer();
  const { db } = server;
  const bulletin = db.listCollection('bulletins')[0].d;
  db.writeRow('bulletins', bulletinId, { ...bulletin, id: bulletinId, editorId: 'usr-2', approvalSteps: [], status: 'PLANNING' }, 0, null);
  [first, second, third].forEach((id, index) => db.writeRow('bulletinStories', id, {
    id, bulletinId, rank: (index + 1) * 1000, slug: id, type: 'READER', script: `نص الخبر ${index + 1}`,
    writerId: 'usr-3', status: 'APPROVED', approvedById: 'usr-2',
  }, index, 'usr-3'));
  director = await loginAgent(server.app, 'admin@akhbar.tv');
  editor = await loginAgent(server.app, 'editor@akhbar.tv');
});
afterEach(() => server.close());

it('acknowledges a lost reply after the take without writing again or reusing the receipt for another run', async () => {
  const startedAt = await take(first);
  const op = { ...edit(second, startedAt), requestId: randomBytes(16).toString('hex') };
  const saved = await submit(editor, op);
  expect(saved).toMatchObject({ ok: true, row: { v: op.baseV + 1, d: { script: op.d.script, status: 'APPROVED' } } });
  expect(saved.row.d).not.toHaveProperty('upcomingAirStartedAt');
  expect(story(second).d).not.toHaveProperty('upcomingAirStartedAt');

  await take(second);
  const committed = story(second);
  const history = server.db.listHistory('bulletinStories', second);
  expect(await submit(editor, op)).toEqual(saved);
  expect(await submit(editor, { ...op, upcomingAirStartedAt: '2000-01-01T00:00:00.000Z' }))
    .toMatchObject({ ok: false, code: 'CONFLICT' });
  await conflict(edit(second, startedAt));
  expect(story(second)).toEqual(committed);
  expect(server.db.listHistory('bulletinStories', second)).toEqual(history);
});

it('applies normal authorization and sends an approved future script edited by its writer back to review', async () => {
  const startedAt = await take(first);
  const presenter = await loginAgent(server.app, 'presenter@akhbar.tv');
  const writer = await loginAgent(server.app, 'journalist@akhbar.tv');
  const op = edit(third, startedAt);
  expect(await submit(presenter, op)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(await submit(writer, op)).toMatchObject({ ok: true, row: { d: { status: 'READY', approvals: [], script: op.d.script } } });
  expect(story(third).d.approvedById).toBeUndefined();
  expect(story(third).d).not.toHaveProperty('upcomingAirStartedAt');
});

it('does not accept an unversioned edit, a deletion or a change of bulletin through the upcoming-story action', async () => {
  const startedAt = await take(first);
  const before = story(second);
  const op = edit(second, startedAt);
  for (const patch of [{ baseV: undefined }, { op: 'delete' }, { upcomingAirStartedAt: null },
    { d: { ...op.d, bulletinId: 'different-bulletin' } }]) {
    expect(await submit(editor, { ...op, ...patch })).toMatchObject({ ok: false, code: 'INVALID' });
  }
  expect(story(second)).toEqual(before);
});

it('checks both the current position and the air log, including skips and a return to an earlier story', async () => {
  const startedAt = await take(first);
  const skipped = edit(second, startedAt);
  const taken = edit(third, startedAt);
  await take(third);
  expect(state()!.d.log.map((entry: { segmentId: string }) => entry.segmentId)).toEqual([first, third]);
  await conflict(skipped);
  await conflict(taken);
  await take(first);
  await conflict(taken);
  expect(await submit(editor, skipped)).toMatchObject({ ok: true });

  // An ordinary authorized correction to the current copy remains available.
  const current = story(first);
  expect(await submit(editor, { c: 'bulletinStories', op: 'upsert', id: first, baseV: current.v,
    d: { ...current.d, script: 'تصحيح النص الحالي' } })).toMatchObject({ ok: true });
});

it('requires a live session for the same run and an ON_AIR bulletin', async () => {
  await conflict(edit(second, '2000-01-01T00:00:00.000Z'));
  const startedAt = await take(first);
  const pending = edit(second, startedAt);
  await take(first, 'ENDED');
  await conflict(pending);
  const restartedAt = await take(first);
  expect(restartedAt).not.toBe(startedAt);
  await conflict(pending);
  const bulletin = server.db.getRow('bulletins', bulletinId)!;
  server.db.writeRow('bulletins', bulletinId, { ...bulletin.d, status: 'PLANNING' }, bulletin.p, null);
  await conflict(edit(second, restartedAt));
});

it('blocks edits when the current story disappears or the air state belongs to a different bulletin', async () => {
  const startedAt = await take(first);
  const pending = edit(third, startedAt);
  const live = state()!;
  const other = { ...server.db.getRow('bulletins', bulletinId)!.d, id: 'different-bulletin' };
  server.db.writeRow('bulletins', other.id, other, 1, null);
  server.db.writeRow('onAir', bulletinId, { ...live.d, episodeId: other.id }, live.p, null);
  await conflict(pending);
  server.db.writeRow('onAir', bulletinId, live.d, live.p, null);
  server.db.deleteRow('bulletinStories', first, null);
  await conflict(pending);
});

it('rejects excluded or removed targets without recreating them', async () => {
  const startedAt = await take(first);
  const original = story(second);
  for (const exclusion of [{ floated: true }, { killed: true }, { deletedAt: startedAt }]) {
    server.db.writeRow('bulletinStories', second, { ...original.d, ...exclusion }, original.p, null);
    await conflict(edit(second, startedAt));
  }
  server.db.writeRow('bulletinStories', second, original.d, original.p, null);
  const removed = edit(second, startedAt);
  server.db.deleteRow('bulletinStories', second, null);
  await conflict(removed);
});
