import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { isLockActive } from '../../src/shared/collections';

it('revokes only the reviewed lease and blocks a delayed heartbeat and save', async () => {
  const server = await createTestServer();
  const headers = { 'X-NRCS-Client': 'web' };
  try {
    const manager = await loginAgent(server.app, 'admin@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const { id: entityId, d: news, v: newsVersion } = server.db.listCollection('news')[0];
    const id = 'news:' + entityId;
    const reply = async (agent: typeof editor, op: object) => {
      const response = await agent.post('/api/v1/data/sync').set(headers).send({ ops: [op] });
      expect(response.status).toBe(200);
      return response.body.results[0];
    };
    const reserve = (agent: typeof editor, baseV?: number, explicit = false) =>
      reply(agent, { c: 'editLocks', id, op: 'upsert', baseV, d: { id, collection: 'news', entityId, explicit } });

    const acquired = await reserve(editor);
    expect(acquired).toMatchObject({ ok: true });
    const ordinary = await reserve(manager, acquired.row.v);
    expect(ordinary).toMatchObject({ ok: false });
    const refreshed = await reserve(editor, acquired.row.v);
    expect(refreshed).toMatchObject({ ok: true });
    expect((await editor.get('/api/v1/admin/edit-locks')).status).toBe(403);
    const list = await manager.get('/api/v1/admin/edit-locks');
    expect(list.body.data).toEqual(expect.arrayContaining([expect.objectContaining({ id, version: refreshed.row.v })]));
    const revoke = (version: number) => manager.post('/api/v1/admin/edit-locks/revoke').set(headers).send({ id, version, reason: 'انقطع اتصال المحرر' });
    expect((await revoke(acquired.row.v)).status).toBe(409);
    expect((await revoke(refreshed.row.v)).status).toBe(200);
    const revoked = server.db.getRow('editLocks', id)!;
    expect(isLockActive(revoked.d)).toBe(false);
    expect(await reserve(editor, revoked.v)).toMatchObject({ ok: false });
    expect(await reply(editor, { c: 'news', id: entityId, op: 'upsert', baseV: newsVersion, d: { ...news, title: 'تعديل قديم' } })).toMatchObject({ ok: false, code: 'CONFLICT' });
    const release = await editor.post('/api/v1/data/locks/release').set(headers).send({ id });
    expect(release.body.released).toBe(false);
    expect(server.db.getRow('editLocks', id)?.v).toBe(revoked.v);
    const reopened = await reserve(editor, revoked.v, true);
    expect(reopened).toMatchObject({ ok: true });
    expect(isLockActive(reopened.row.d)).toBe(true);
    expect(reopened.row.d.explicit).toBeUndefined();
    expect(await reserve(manager, reopened.row.v, true)).toMatchObject({ ok: true });
    expect(server.db.listCollection('auditLogs').filter(row => row.d.actionType === 'EDIT_LOCK_TAKEOVER' && row.d.targetId === entityId)).toHaveLength(1);
    expect(server.db.listCollection('auditLogs').some(row => row.d.actionType === 'EDIT_LOCK_REVOKED' && row.d.targetId === entityId)).toBe(true);
  } finally { server.close(); }
});

it('allows advisory saves against the reviewed version only and keeps ownership of the lease', async () => {
  const server = await createTestServer();
  try {
    const manager = await loginAgent(server.app, 'admin@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const { id, d: story, v } = server.db.listCollection('bulletinStories').find(r => r.d.bulletinId === 'bul-demo-main')!;
    const post = async (agent: typeof editor, op: object) => (await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [op] })).body.results[0];
    const lock = { id: 'bulletinStories:' + id, collection: 'bulletinStories', entityId: id };
    const lease = await post(editor, { op: 'upsert', c: 'editLocks', id: lock.id, d: lock });
    expect(lease.ok).toBe(true);
    const save = { op: 'upsert', c: lock.collection, id, d: { ...story, slug: 'عنوان أحدث' } };
    expect(await post(manager, { ...save, baseV: v })).toMatchObject({ ok: false, code: 'CONFLICT' });
    const settings = server.db.listCollection('settings')[0];
    server.db.writeRow('settings', settings.id, { ...settings.d, editorialLockMode: 'warn' }, settings.p, null);
    expect(await post(manager, save)).toMatchObject({ ok: false });
    expect(await post(manager, { ...save, baseV: v })).toMatchObject({ ok: true });
    expect(await post(manager, { ...save, baseV: v, d: { ...story, slug: 'عنوان قديم' } })).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(server.db.getRow('bulletinStories', id)?.d.slug).toBe('عنوان أحدث');
    expect(server.db.getRow('editLocks', lock.id)?.d.userId).toBe(lease.row.d.userId);
  } finally { server.close(); }
});


it('keeps two production duties independently assigned inside the same bulletin', async () => {
  const server = await createTestServer();
  const headers = { 'X-NRCS-Client': 'web' };
  try {
    const manager = await loginAgent(server.app, 'admin@akhbar.tv');
    const authors = ['editor@akhbar.tv', 'producer@akhbar.tv'].map(mail => server.db.getCredentialsByEmail(mail)!.userId);
    const stories = server.db.listCollection('bulletinStories').filter(row => row.d.bulletinId === 'bul-demo-main');
    expect(stories.length).toBeGreaterThan(1);
    const create = (index: number, productionDuty: string) => {
      const id = 'assigned-production-duty-' + index;
      return manager.post('/api/v1/data/sync').set(headers).send({ ops: [{ c: 'tasks', id, op: 'upsert',
        d: { id, title: 'تكليف إنتاج ' + index, assigneeId: authors[index % 2], status: 'TODO', priority: 'NORMAL',
          relatedEntityType: 'BULLETIN_STORY', relatedEntityId: stories[index % 2].id, productionDuty }
      }] });
    };
    const results = await Promise.all([create(0, 'write'), create(1, 'review')]);
    expect(results.map(reply => reply.body.results[0].ok)).toEqual([true, true]);
    expect(server.db.getRow('tasks', 'assigned-production-duty-0')?.d).toMatchObject({ productionDuty: 'write', relatedEntityId: stories[0].id, assigneeId: authors[0] });
    expect(server.db.getRow('tasks', 'assigned-production-duty-1')?.d).toMatchObject({ productionDuty: 'review', relatedEntityId: stories[1].id, assigneeId: authors[1] });
    expect((await create(2, 'unrecognized')).body.results[0]).toMatchObject({ ok: false });
  } finally { server.close(); }
});


it('refuses to release an episode lease from a different database or account', async () => {
  const server = await createTestServer();
  const headers = { 'X-NRCS-Client': 'web' };
  try {
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const entityId = 'ep-101';
    const id = 'episodes:' + entityId;
    const reserved = await editor.post('/api/v1/data/sync').set(headers).send({
      ops: [{ c: 'editLocks', id, op: 'upsert', d: { id, collection: 'episodes', entityId } }],
    }).expect(200);
    expect(reserved.body.results[0]).toMatchObject({ ok: true });
    const lease = reserved.body.results[0].row;
    const scope = { userId: lease.d.userId, dbId: server.db.dbId };
    const release = (syncScope: typeof scope) =>
      editor.post('/api/v1/data/locks/release').set(headers).send({ id, syncScope });

    expect((await release({ ...scope, dbId: 'replaced-workspace' })).status).toBe(409);
    expect((await release({ ...scope, userId: 'previous-account' })).status).toBe(409);
    expect(server.db.getRow('editLocks', id)).toMatchObject({ v: lease.v, d: { userId: scope.userId } });
    expect((await release(scope).expect(200)).body).toMatchObject({ released: true });
    expect(isLockActive(server.db.getRow('editLocks', id)?.d)).toBe(false);
  } finally { server.close(); }
});
