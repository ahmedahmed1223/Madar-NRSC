import { randomUUID } from 'node:crypto';
import type request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildAuthContext } from '../../src/server/auth';
import { emptyEditorialPublishing } from '../../src/shared/editorialStylebook';
import { inspectNewsDraftTitleUndo } from '../../src/server/newsDraftUndo';
import { makeNewsSlug } from '../../src/shared/newsWorkflow';
import { createTestServer, loginAgent } from '../helpers';

const web = { 'X-NRCS-Client': 'web' };
let server: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => {
  vi.stubEnv('MADAR_NEWS_DRAFT_UNDO', '1');
  server = await createTestServer();
});
afterEach(() => { server.close(); vi.unstubAllEnvs(); });

const endpoint = (id: string) => '/api/v1/news/' + id + '/undo-draft-title';
const undo = (agent: request.Agent, id: string, expectedRevision: number, sourceRevision: number, requestId = randomUUID()) =>
  agent.post(endpoint(id)).set(web).send({ expectedRevision, sourceRevision, requestId });
async function save(agent: request.Agent, id: string, data: object, baseV?: number) {
  const response = await agent.post('/api/v1/data/sync').set(web).send({
    ops: [{ c: 'news', op: 'upsert', id, baseV, d: data }],
  });
  expect(response.body.results[0]).toMatchObject({ ok: true });
  return server.db.getRow('news', id)!;
}
async function seed(agent: request.Agent) {
  const id = 'undo-' + randomUUID();
  const previous = await save(agent, id, { id, title: 'عنوان قبل التعديل', shortTitle: 'عنوان مختصر', slug: id, content: '<p>نص ثابت</p>',
    summary: '', mainImageUrl: '', sourceId: '', categoryId: 'cat-1', status: 'DRAFT', priority: 'NORMAL', keywords: [], authorId: 'usr-3' });
  const current = await save(agent, id, { ...previous.d, title: 'عنوان بعد التعديل' }, previous.v);
  return { id, previous, current };
}
const audits = (id: string) => server.db.listCollection('auditLogs').filter(row =>
  row.d.actionType === 'NEWS_DRAFT_TITLE_UNDONE' && row.d.targetId === id);

it('inspects own title eligibility without reserving a receipt, taking a lock or changing data', async () => {
  const agent = await loginAgent(server.app, 'journalist@akhbar.tv');
  const { id, previous, current } = await seed(agent);
  const { db } = server;
  const author = buildAuthContext(db, db.getRow('users', 'usr-3')!.d, 'fixture-read');
  const admin = buildAuthContext(db, db.getRow('users', 'usr-1')!.d, 'fixture-other');
  const candidate = { newsId: id, expectedRevision: current.v, sourceRevision: previous.v };
  const snapshot = () => ({ rev: db.currentRev(), row: db.getRow('news', id), history: db.listHistory('news', id),
    audit: audits(id), receipts: db.listMetadataWithPrefix('news-draft-title-undo.') });
  const before = snapshot();
  const editLock = vi.spyOn(db, 'serializeEditLock');
  const receiptLock = vi.spyOn(db, 'lockMeta');
  try {
    expect(inspectNewsDraftTitleUndo({ db, auth: author }, candidate)).toEqual({ ...candidate,
      previousTitle: previous.d.title, currentTitle: current.d.title, expiresAt: expect.any(String) });
    expect(() => inspectNewsDraftTitleUndo({ db, auth: admin }, candidate)).toThrow('التراجع عن عنوان هذه المسودة غير متاح');
    expect(() => inspectNewsDraftTitleUndo({ db, auth: author }, { ...candidate, expectedRevision: current.v + 1 }))
      .toThrow('لا يمكن التراجع عن هذا التعديل');
    expect(editLock).not.toHaveBeenCalled();
    expect(receiptLock).not.toHaveBeenCalled();
    expect(snapshot()).toEqual(before);
  } finally { editLock.mockRestore(); receiptLock.mockRestore(); }
  expect((await undo(agent, id, current.v, previous.v)).status).toBe(200);
  expect(audits(id)).toHaveLength(1);
});

it('compensates the caller’s exact title-only edit with one visible revision and immutable audit after a lost response', async () => {
  const actor = await loginAgent(server.app, 'journalist@akhbar.tv');
  const { id, previous, current } = await seed(actor);
  const notifications = server.db.listCollection('notifications');
  const requestId = randomUUID();
  const reply = await undo(actor, id, current.v, previous.v, requestId);
  expect(reply.status).toBe(200);
  const restored = server.db.getRow('news', id)!;
  expect(restored.d).toEqual({ ...current.d, title: previous.d.title, updatedAt: restored.d.updatedAt });
  expect(restored.v).toBe(current.v + 1);
  expect(await undo(actor, id, current.v, previous.v, requestId).then(response => response.body)).toEqual(reply.body);
  expect(server.db.getRow('news', id)!.v).toBe(restored.v);
  expect((await undo(actor, id, restored.v, current.v)).status).toBe(409);
  expect(server.db.listHistory('news', id).map(row => [row.version, row.data.title])).toEqual([
    [current.v, current.d.title], [previous.v, previous.d.title],
  ]);
  expect(audits(id)).toHaveLength(1);
  expect(audits(id)[0].d).toMatchObject({ targetId: id, userId: 'usr-3' });
  expect(audits(id)[0].d.details).toContain('1 → 2 → 3');
  expect(server.db.listCollection('notifications')).toEqual(notifications);
  const alter = await actor.post('/api/v1/data/sync').set(web).send({ ops: [{
    c: 'auditLogs', op: 'delete', id: audits(id)[0].id,
  }] });
  expect(alter.body.results[0]).toMatchObject({ ok: false });
  expect(audits(id)).toHaveLength(1);
});

it.each([true, false])('accepts a slug change only when derived from the edited title (derived: %s)', async (derived) => {
  const actor = await loginAgent(server.app, 'journalist@akhbar.tv');
  const { id, current } = await seed(actor);
  const title = 'عنوان جديد من المحرر';
  const edited = await save(actor, id, { ...current.d, title,
    slug: derived ? makeNewsSlug(title, id) : 'independently-changed-slug' }, current.v);
  expect((await undo(actor, id, edited.v, current.v)).status).toBe(derived ? 200 : 409);
  expect(server.db.getRow('news', id)!.d).toMatchObject(
    derived ? { title: current.d.title, slug: current.d.slug } : { title, slug: edited.d.slug },
  );
  expect(audits(id)).toHaveLength(derived ? 1 : 0);
});

it('refuses linked drafts, active foreign locks and elapsed reversal windows without audit or mutation', async () => {
  const author = await loginAgent(server.app, 'journalist@akhbar.tv');
  const linked = await seed(author);
  server.db.writeRow('bulletinStories', 'linked-undo-fixture', { id: 'linked-undo-fixture', newsId: linked.id, status: 'DRAFT' }, 0, null);
  expect((await undo(author, linked.id, linked.current.v, linked.previous.v)).status).toBe(409);

  const locked = await seed(author);
  const lockId = 'news:' + locked.id;
  server.db.writeRow('editLocks', lockId, { id: lockId, collection: 'news', entityId: locked.id,
    userId: 'usr-1', expiresAt: new Date(Date.now() + 60_000).toISOString() }, 0, null);
  expect((await undo(author, locked.id, locked.current.v, locked.previous.v)).status).toBe(409);

  const expired = await seed(author);
  const history = server.db.listHistory('news', expired.id);
  expect(history).toHaveLength(1);
  const [source] = history;
  expect(source.version).toBe(expired.previous.v);
  const backdated = new Date(Date.now() - 11 * 60_000);
  // Persist only the historical fixture time. The PostgreSQL business worker
  // has its own clock, and the request must run with real time in both engines.
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(backdated);
    server.db.recordHistory('news', expired.id, source.version, source.data, source.changedBy, source.changedByName);
  } finally { vi.useRealTimers(); }
  const agedHistory = [{ ...source, changedAt: backdated.toISOString() }];
  expect(server.db.listHistory('news', expired.id)).toEqual(agedHistory);
  expect(Date.now() - Date.parse(agedHistory[0].changedAt)).toBeGreaterThan(10 * 60_000);
  expect((await undo(author, expired.id, expired.current.v, expired.previous.v)).status).toBe(409);
  expect(server.db.getRow('news', expired.id)).toEqual(expired.current);
  expect(server.db.listHistory('news', expired.id)).toEqual(agedHistory);
  for (const fixture of [linked, locked, expired]) {
    expect(server.db.getRow('news', fixture.id)!.v).toBe(fixture.current.v);
    expect(audits(fixture.id)).toHaveLength(0);
  }
});

it('denies disabled, non-owner/revoked, stale and mixed dependent changes', async () => {
  const author = await loginAgent(server.app, 'journalist@akhbar.tv');
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const { id, previous, current } = await seed(author);
  const requestId = randomUUID();
  vi.stubEnv('MADAR_NEWS_DRAFT_UNDO', '0');
  expect((await undo(author, id, current.v, previous.v, requestId)).status).toBe(404);
  vi.stubEnv('MADAR_NEWS_DRAFT_UNDO', '1');
  expect([403, 404]).toContain((await undo(admin, id, current.v, previous.v)).status);
  const next = await save(author, id, { ...current.d, title: 'عنوان ثالث', content: '<p>تعديل آخر</p>' }, current.v);
  expect((await undo(author, id, current.v, previous.v, requestId)).status).toBe(409);
  expect((await undo(author, id, next.v, current.v)).status).toBe(409);
  expect(server.db.getRow('news', id)!.v).toBe(next.v);
  expect(audits(id)).toHaveLength(0);

  const safe = await seed(author);
  expect((await undo(author, safe.id, safe.current.v, safe.previous.v, requestId)).status).toBe(200);
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { news: { mode: 'disabled' } } }, settings.p, null);
  expect([403, 404]).toContain((await undo(author, safe.id, safe.current.v, safe.previous.v, requestId)).status);
  expect(audits(safe.id)).toHaveLength(1);
});


it('uses the saved window for preview and confirmation and requires the configured workspace', async () => {
  vi.stubEnv('MADAR_NEWS_DRAFT_UNDO', '0');
  const author = await loginAgent(server.app, 'journalist@akhbar.tv');
  const manager = await loginAgent(server.app, 'admin@akhbar.tv');
  const { id, previous, current } = await seed(author);
  const { db } = server;
  const setWindow = async (windowMinutes: number, enabled = true, account = manager) => {
    const settings = db.getRow('settings', 'singleton')!;
    return (await account.post('/api/v1/data/sync').set(web).send({ ops: [{
      c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v,
      d: { ...settings.d, editorialPublishing: { ...emptyEditorialPublishing(), draftTitleUndo: { enabled, windowMinutes } } },
    }] }).expect(200)).body.results[0];
  };
  expect(await setWindow(0)).toMatchObject({ ok: false });
  expect(await setWindow(30, true, author)).toMatchObject({ ok: false });
  expect(await setWindow(20)).toMatchObject({ ok: true });

  const scope = { userId: 'usr-3', dbId: db.dbId };
  const preview = (account = author, binding = scope) =>
    account.post('/api/v1/news/' + id + '/preview-draft-title-undo').set(web).send({ scope: binding });
  const backdated = new Date(Date.now() - 11 * 60_000);
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(backdated);
    db.recordHistory('news', id, previous.v, previous.d, 'usr-3', 'اختبار المهلة');
  } finally { vi.useRealTimers(); }
  const before = db.getRow('news', id);
  expect((await preview(manager, { ...scope, userId: 'usr-1' })).status).toBe(404);
  expect((await preview(author, { ...scope, dbId: 'other-workspace' })).status).toBe(404);
  const proposal = (await preview().expect(200)).body.data;
  expect(proposal).toMatchObject({ expectedRevision: current.v, sourceRevision: previous.v,
    expiresAt: new Date(backdated.getTime() + 20 * 60_000).toISOString() });
  expect(db.getRow('news', id)).toEqual(before);
  const payload = { expectedRevision: proposal.expectedRevision, sourceRevision: proposal.sourceRevision, requestId: randomUUID() };
  await author.post(endpoint(id)).set(web).send(payload).expect(400);
  const apply = () => author.post(endpoint(id)).set(web).send({ ...payload, scope });
  expect(await setWindow(5)).toMatchObject({ ok: true });
  await preview().expect(409);
  await apply().expect(409);
  expect(audits(id)).toHaveLength(0);
  expect(await setWindow(20)).toMatchObject({ ok: true });
  const approved = await apply().expect(200);
  await apply().expect(200, approved.body);
  expect(db.getRow('news', id)?.d.title).toBe(previous.d.title);
  expect(audits(id)).toHaveLength(1);
  expect(await setWindow(20, false)).toMatchObject({ ok: true });
  await preview().expect(404);
});
