import type { Agent } from 'supertest';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let editor: Agent, montage: Agent;
const bulletinId = 'bul-demo-main', storyId = 'bst-demo-1';
const text = 'عنوان الفقرة\n\n  السطر الثاني\n';
const revised = 'النص الجديد\nفلسطين';
const draft = (id = 'copy-1') => ({
  id, title: 'مونتاج القصة', details: text, type: 'MONTAGE', stationId: 'gaza', departmentId: 'montage',
  status: 'OPEN', priority: 'NORMAL', storyCopy: { bulletinId, storyId, revision: 1 },
});
const current = (id = 'copy-1') => server.db.getRow('requests', id)!;
function patch(collection: 'users' | 'bulletins' | 'bulletinStories' | 'settings', id: string, changes: object) {
  const row = server.db.getRow(collection, id)!;
  server.db.writeRow(collection, id, { ...row.d, ...changes }, row.p, null);
}
async function send(agent: Agent, input: Record<string, unknown> & { id: string }, baseV?: number) {
  const response = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
    .send({ ops: [{ c: 'requests', op: 'upsert', id: input.id, d: input, baseV }] }).expect(200);
  return response.body.results[0];
}
function change(agent: Agent, changes: object) {
  const row = current();
  return send(agent, { ...row.d, ...changes }, row.v);
}
function notices() {
  return server.db.listCollection('notifications').filter(row => row.d.linkUrl === '/requests/copy-1').map(row => row.d);
}

beforeEach(async () => {
  server = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  patch('users', 'usr-2', { stationId: 'gaza' });
  patch('users', 'usr-7', { stationId: 'gaza', departmentId: 'montage' });
  patch('users', 'usr-6', { stationId: 'gaza', departmentId: 'graphics', role: 'MEDIA' });
  patch('bulletins', bulletinId, { stationId: 'gaza' });
  patch('bulletinStories', storyId, { montageGraphicText: text, script: 'نص خاص بالمذيع', directorNotes: 'ملاحظة للمخرج' });
  editor = await loginAgent(server.app, 'editor@akhbar.tv');
  montage = await loginAgent(server.app, 'media@akhbar.tv');
});
afterEach(() => server.close());

it('sends only the saved multiline copy, and keeps a single active request per specialty under concurrent sends', async () => {
  const source = server.db.getRow('bulletinStories', storyId);
  const submissions = await Promise.all(['first', 'second'].map(id => send(editor, { ...draft(id), addressedToId: 'usr-7' })));
  expect(submissions.filter(result => result.ok)).toHaveLength(1);
  const received = server.db.listCollection('requests').filter(row => row.d.storyCopy?.storyId === storyId);
  expect(received).toHaveLength(1);
  expect(received[0].d).toMatchObject({ status: 'OPEN', requesterId: 'usr-2', details: text, storyCopy: draft().storyCopy });
  expect(JSON.stringify(received)).not.toMatch(/نص خاص بالمذيع|ملاحظة للمخرج/);
  const graphics = await send(editor, { ...draft('graphics-copy'), type: 'GRAPHICS', departmentId: 'graphics', addressedToId: 'usr-6' });
  expect(graphics.ok).toBe(true);
  expect(server.db.getRow('bulletinStories', storyId)).toEqual(source);
});

it('requires the assigned colleague to acknowledge each sent revision before delivery and keeps the review workflow', async () => {
  expect((await send(editor, { ...draft(), addressedToId: 'usr-7' })).ok).toBe(true);
  expect((await change(montage, { status: 'DONE' })).ok).toBe(false);
  expect((await change(montage, { status: 'ACCEPTED' })).ok).toBe(true);
  const original = current();
  expect(original.d.storyCopy.acknowledgedRevision).toBe(1);
  patch('bulletinStories', storyId, { montageGraphicText: revised });
  expect(current()).toEqual(original);
  const copy = { ...draft().storyCopy, revision: 2 };
  expect((await change(editor, { details: revised, storyCopy: copy })).ok).toBe(true);
  expect(current().d).toMatchObject({ status: 'ACCEPTED', assigneeId: 'usr-7', details: revised });
  expect(current().d.storyCopy).toEqual(copy);
  expect(notices().some(n => n.userId === 'usr-7' && n.title.includes('2'))).toBe(true);
  expect((await send(montage, { ...original.d, status: 'DONE' }, original.v)).code).toBe('CONFLICT');
  expect((await change(montage, { ...original.d, status: 'DONE' })).ok).toBe(false);
  expect((await change(montage, { status: 'DONE' })).ok).toBe(false);
  const acknowledgment = { storyCopy: { ...copy, acknowledgedRevision: 2 } };
  expect((await change(editor, acknowledgment)).ok).toBe(false);
  expect((await change(montage, { ...acknowledgment, status: 'DONE' })).ok).toBe(false);
  expect((await change(montage, { resultMediaId: 'unreviewed' })).ok).toBe(false);
  expect((await change(montage, acknowledgment)).ok).toBe(true);
  expect(current().d.history.at(-1)).toMatchObject({ byId: 'usr-7', note: expect.stringContaining('2') });
  expect(notices().some(n => n.userId === 'usr-2' && n.title.includes('2'))).toBe(true);
  expect((await change(montage, { status: 'DONE', resolution: 'أُنجز' })).ok).toBe(true);
  expect((await change(editor, { status: 'ACCEPTED', reviewNote: 'اضبط التوقيت' })).ok).toBe(true);
  expect((await change(montage, { status: 'DONE' })).ok).toBe(true);
  expect((await change(editor, { reviewAccepted: true })).ok).toBe(true);
  expect(current().d.reviewedById).toBe('usr-2');
  expect((await send(editor, { ...draft('copy-2'), details: revised })).ok).toBe(true);
  expect((await change(editor, { status: 'ACCEPTED', reviewAccepted: false })).ok).toBe(false);
  expect((await change(editor, { reviewAccepted: false })).ok).toBe(false);
});

it('keeps an open request in place, acknowledging the latest revision on acceptance, then clearing on release', async () => {
  expect((await send(editor, draft())).ok).toBe(true);
  patch('bulletinStories', storyId, { montageGraphicText: revised });
  expect((await change(editor, { details: revised, storyCopy: { ...draft().storyCopy, revision: 2 } })).ok).toBe(true);
  expect((await change(montage, { status: 'ACCEPTED' })).ok).toBe(true);
  expect(current().d.storyCopy.acknowledgedRevision).toBe(2);
  expect((await change(montage, { status: 'OPEN' })).ok).toBe(true);
  expect(current().d.storyCopy.acknowledgedRevision).toBeUndefined();
  expect((await change(montage, { status: 'ACCEPTED' })).ok).toBe(true);
  patch('bulletinStories', storyId, { montageGraphicText: 'غير مرسل' });
  expect((await change(montage, { status: 'DONE' })).ok).toBe(true);
});

it('rejects invented sources, injected fields, stale text and destinations outside the bulletin station', async () => {
  const ref = draft().storyCopy;
  for (const changes of [
    { details: 'نص مختلف' }, { storyCopy: { ...ref, storyId: 'missing' } },
    { storyCopy: { ...ref, bulletinId: 'missing' } }, { storyCopy: { ...ref, revision: 2 } },
    { storyCopy: { ...ref, acknowledgedRevision: 1 } }, { storyCopy: { ...ref, script: 'ممنوع' } },
    { type: 'AUDIO', departmentId: 'audio' }, { stationId: 'beirut' }, { addressedToId: 'usr-6' },
    { link: { kind: 'news', newsId: 'other' } }, { lines: ['نص آخر'] }, { script: 'المذيع' },
  ]) expect((await send(editor, { ...draft(), ...changes })).ok, JSON.stringify(changes)).toBe(false);
  patch('users', 'usr-7', { stationId: 'beirut' });
  expect((await send(editor, { ...draft(), addressedToId: 'usr-7' })).ok).toBe(false);
  patch('bulletins', bulletinId, { stationId: 'beirut' });
  expect((await send(editor, draft())).ok).toBe(false);
  patch('bulletins', bulletinId, { stationId: 'gaza' });
  patch('bulletinStories', storyId, { deletedAt: new Date().toISOString() });
  expect((await send(editor, draft())).ok).toBe(false);
  expect(current()).toBeNull();
  expect(notices()).toHaveLength(0);
});

it('does not reroute updates or send them to a recipient who has since left the desk', async () => {
  expect((await send(editor, { ...draft(), addressedToId: 'usr-7' })).ok).toBe(true);
  expect((await change(montage, { status: 'ACCEPTED' })).ok).toBe(true);
  const original = current();
  patch('bulletinStories', storyId, { montageGraphicText: revised });
  const update = { details: revised, storyCopy: { ...draft().storyCopy, revision: 2 } };
  patch('users', 'usr-7', { stationId: 'beirut' });
  expect((await change(editor, update)).ok).toBe(false);
  patch('users', 'usr-7', { stationId: 'gaza', isActive: false });
  expect((await change(editor, update)).ok).toBe(false);
  expect((await change(editor, { ...update, addressedToId: undefined })).ok).toBe(false);
  expect(current()).toEqual(original);
});

it('rechecks editorial and request permission on send, and prevents changing the source or destination', async () => {
  patch('users', 'usr-5', { stationId: 'gaza', customPermissions: ['requests.create'] });
  const presenter = await loginAgent(server.app, 'presenter@akhbar.tv');
  expect((await send(presenter, draft())).ok).toBe(false);
  expect((await send(editor, draft())).ok).toBe(true);
  const original = current();
  const ref = draft().storyCopy;
  const update = { details: revised, storyCopy: { ...ref, revision: 2 } };
  expect((await change(editor, update)).ok).toBe(false);
  patch('bulletinStories', storyId, { montageGraphicText: revised });
  for (const changes of [
    { storyCopy: undefined }, { storyCopy: { ...ref, storyId: 'bst-demo-2' } }, { storyCopy: { ...ref, revision: 2 } },
    { addressedToId: 'usr-7' }, { details: revised }, { ...update, storyCopy: { ...ref, revision: 3 } },
    { ...update, storyCopy: { ...ref, revision: 2, acknowledgedRevision: 2 } },
    { ...update, departmentId: 'graphics' }, { ...update, status: 'CANCELLED' },
  ]) expect((await change(editor, changes)).ok, JSON.stringify(changes)).toBe(false);
  patch('users', 'usr-2', { customPermissions: ['!requests.create'] });
  expect((await change(editor, update)).ok).toBe(false);
  patch('users', 'usr-2', { customPermissions: [] });
  patch('settings', 'singleton', { moduleAccess: { bulletins: { mode: 'disabled' } } });
  expect((await change(editor, update)).ok).toBe(false);
  expect(current()).toEqual(original);
});
