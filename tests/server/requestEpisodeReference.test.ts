import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

it('allows only a scope-bound episode visible to the current actor, including beyond the first page and revocation', async () => {
  const first = await createTestServer();
  const second = await createTestServer();
  const id = 'old-request-linked-episode';
  const title = 'الحلقة المصرح بها خارج الصفحة الأولى';
  const hidden = 'عنوان حلقة لا يجوز كشفها';
  try {
    for (const [db, name] of [[first.db, hidden], [second.db, title]] as const) {
      const seed = db.listCollection('episodes')[0].d;
      db.writeRow('episodes', id, { ...seed, id, title: name }, 10000, null);
      for (let i = 0; i < 104; i++) {
        const other = 'reference-window-' + i;
        db.writeRow('episodes', other, { ...seed, id: other, title: other }, i, null);
      }
    }
    const viewer = await loginAgent(second.app, 'producer@akhbar.tv');
    const feed = await viewer.get('/api/v1/data').expect(200);
    const who = (await viewer.get('/api/v1/auth/me').expect(200)).body.user.id;
    const scope = { userId: who, dbId: second.db.dbId };
    expect(feed.body.collections.episodes.map((row: { id: string }) => row.id)).not.toContain(id);
    const refs = (expected = scope, ids = [id], collection = 'episodes') =>
      viewer.post('/api/v1/data/references').set('X-NRCS-Client', 'web').send({ collection, ids, scope: expected });
    const success = await refs().expect(200);
    expect(success.body).toMatchObject({ scope, rows: [{ c: 'episodes', id, d: { id, title } }] });
    expect((await refs({ userId: who, dbId: first.db.dbId }).expect(409)).text).not.toContain(title);
    expect((await refs({ userId: 'usr-1', dbId: second.db.dbId }).expect(409)).text).not.toContain(title);
    await refs(scope, [id, 'another']).expect(409);
    await refs(scope, ['..']).expect(409);
    await refs(scope, [id], 'requests').expect(409);

    const requestId = 'request-with-legacy-episode-title';
    const staleTitle = 'stale-private-episode-quote';
    second.db.writeRow('requests', requestId, { id: requestId, title: 'specific-approved-request',
      type: 'MONTAGE', departmentId: 'montage', requesterId: who, status: 'OPEN', priority: 'NORMAL',
      link: { kind: 'episode', episodeId: id, title: staleTitle },
    }, 0, null);
    const settings = second.db.getRow('settings', 'singleton')!;
    second.db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { ...settings.d.moduleAccess, programmes: { mode: 'disabled' } } }, settings.p, null);
    const denied = await refs().expect(403);
    expect(denied.text).not.toContain(title);
    expect(denied.body).not.toHaveProperty('rows');
    const search = (term: string) => viewer.get('/api/v1/data/collections/requests').query({ query: term }).expect(200);
    expect((await search(staleTitle)).body).toMatchObject({ rows: [], hasMore: false });
    expect((await search('specific-approved-request')).body.rows).toMatchObject([{ id: requestId }]);
    expect(second.db.getRow('requests', requestId)?.d.link.title).toBe(staleTitle);
  } finally { first.close(); second.close(); }
});
