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
    expect(server.db.listCollection('auditLogs').some(row => row.d.actionType === 'EDIT_LOCK_REVOKED' && row.d.targetId === entityId)).toBe(true);
  } finally { server.close(); }
});
