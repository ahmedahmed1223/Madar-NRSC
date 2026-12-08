import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { writeNotification } from '../../src/server/notifications';

it('deletes only selected personal notices and sends their removals only to the recipient', async () => {
  const server = await createTestServer();
  try {
    const owner = await loginAgent(server.app, 'journalist@akhbar.tv');
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const add = (id: string, userId = 'usr-3', urgent = false) => {
      writeNotification(server.db, { userId, title: id, message: '', category: 'assignment', urgent, linkUrl: '/news/nws-5' },
        { id, createdAt: new Date().toISOString() });
      return server.db.getRow('notifications', id)!;
    };
    const selected = add('delete-selected');
    const selectedToo = add('delete-selected-too');
    const kept = add('keep-unselected');
    const urgent = add('keep-unacknowledged', 'usr-3', true);
    const shared = add('keep-broadcast', 'all');
    const sync = async (agent: typeof owner, ops: unknown[]) => (await agent.post('/api/v1/data/sync')
      .set('X-NRCS-Client', 'web').send({ ops }).expect(200)).body.results;
    const remove = (row: typeof selected) => ({ c: row.c, id: row.id, op: 'delete', baseV: row.v });
    const read = (row: typeof selected) => ({ c: row.c, id: row.id, op: 'upsert', baseV: row.v, d: { ...row.d, isRead: true } });

    expect((await sync(admin, [remove(selected), remove(shared)])).map((result: { code: string }) => result.code))
      .toEqual(['FORBIDDEN', 'FORBIDDEN']);
    const mutate = (row: typeof selected, changes: Record<string, unknown>) => ({ ...read(row), d: { ...row.d, ...changes } });
    expect((await sync(admin, [mutate(selected, { userId: 'usr-1' }), read(urgent)]))
      .map((result: { code: string }) => result.code)).toEqual(['FORBIDDEN', 'FORBIDDEN']);
    expect((await sync(owner, [
      mutate(urgent, { urgent: false }),
      mutate(urgent, { isRead: true, deletedAt: new Date().toISOString() }),
    ])).map((result: { code: string }) => result.code)).toEqual(['FORBIDDEN', 'FORBIDDEN']);
    const revision = server.db.currentRev();
    expect((await sync(owner, [remove(selected), remove(selectedToo), remove(urgent), remove(shared)])).map((result: { ok: boolean }) => result.ok))
      .toEqual([true, true, false, false]);
    expect(server.db.getRow('notifications', kept.id)).toBeTruthy();
    expect(server.db.getRow('news', 'nws-5')).toBeTruthy();

    const deletions = async (agent: typeof owner) => (await agent.get(`/api/v1/data/changes?since=${revision}`).expect(200))
      .body.changes.filter((row: { c: string; deleted: boolean }) => row.c === 'notifications' && row.deleted);
    expect((await deletions(owner)).map((row: { id: string }) => row.id)).toEqual([selected.id, selectedToo.id]);
    expect(await deletions(admin)).toEqual([]);
    expect((await sync(owner, [read(selected)]))[0].ok).toBe(false);
    expect((await sync(owner, [remove(selected)]))[0].ok).toBe(true);
    expect(server.db.getRow('notifications', selected.id)).toBeNull();

    expect((await sync(owner, [read(urgent)]))[0].ok).toBe(false);
    await owner.post('/api/v1/notifications/' + urgent.id + '/acknowledge').set('X-NRCS-Client', 'web').send({}).expect(200);
    expect((await sync(owner, [remove(server.db.getRow('notifications', urgent.id)!)]))[0].ok).toBe(true);
  } finally {
    server.close();
  }
});
