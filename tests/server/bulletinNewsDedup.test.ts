import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
const now = '2026-12-08T10:00:00.000Z';
const sync = async (agent: request.Agent, c: string, d: { id: string; [key: string]: unknown }, baseV?: number) => {
  const res = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
    ops: [{ c, op: 'upsert', id: d.id, d, baseV }],
  });
  expect(res.status).toBe(200);
  return res.body.results[0];
};
const row = (id: string) => server.db.getRow('bulletinStories', id)!;
const matching = (bulletinId: string) => server.db.listCollection('bulletinStories')
  .filter(r => r.d.bulletinId === bulletinId && r.d.newsId === 'nws-1' && !r.d.deletedAt && !r.d.killed)
  .map(r => ({ id: r.id, status: r.d.status }));
const draft = (id: string, bulletinId: string, extra: Record<string, unknown> = {}) => ({
  id, bulletinId, newsId: 'nws-1', newsUpdatedAt: now, newsSourceSnapshot: 'نص الخبر المعتمد',
  rank: 1000, slug: 'خبر البروفة المعتمد', type: 'READER', script: 'نص الخبر المعتمد',
  status: 'DRAFT', createdAt: now, updatedAt: now, ...extra,
});
const createBulletin = async (agent: request.Agent, id: string) => {
  expect(await sync(agent, 'bulletins', {
    id, title: 'نشرة بروفة معزولة', kind: 'MAIN', date: '2026-12-08', startTime: '10:00',
    plannedSeconds: 1200, anchors: [], status: 'PLANNING', editorId: 'usr-2', createdAt: now, updatedAt: now,
  })).toMatchObject({ ok: true });
};
const approve = async (agent: request.Agent, id: string) => {
  expect(await sync(agent, 'bulletinStories', { ...row(id).d, id, status: 'READY' }, row(id).v)).toMatchObject({ ok: true });
  expect(await sync(agent, 'bulletinStories', { ...row(id).d, id, status: 'APPROVED' }, row(id).v)).toMatchObject({ ok: true });
};

beforeAll(async () => { server = await createTestServer(); });
afterAll(() => server.close());

describe('MDR-QA-04: one ordinary newsroom occurrence per bulletin and source', () => {
  it('rechecks the source, station grants and live state when confirming the draft', async () => {
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const bulletin = 'bul-check-before-insert';
    await createBulletin(producer, bulletin);
    const newsId = 'nws-insert-test';
    const news = { ...server.db.getRow('news', 'nws-1')!.d, id: newsId, stationId: 'gaza' };
    const insert = () => sync(editor, 'bulletinStories', draft('bst-insert-test', bulletin, { newsId }));
    expect(await insert()).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    server.db.writeRow('news', newsId, { ...news, stationId: 'other-station' }, 0, null);
    expect(await insert()).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    server.db.writeRow('news', newsId, { ...news, status: 'DRAFT' }, 0, null);
    expect(await insert()).toMatchObject({ ok: false, code: 'INVALID' });
    server.db.writeRow('news', newsId, news, 0, null);
    server.db.writeRow('onAir', bulletin, { id: bulletin, status: 'LIVE' }, 0, null);
    expect(await insert()).toMatchObject({ ok: false, code: 'INVALID' });
    expect(row('bst-insert-test')).toBeFalsy();
    expect(server.db.getRow('news', newsId)!.d).toMatchObject({ status: news.status, title: news.title });
  });

  it('does not create or approve a second row after the add-and-approve flow is repeated with a fresh ID', async () => {
    expect(server.db.getRow('news', 'nws-1')?.d.status).toMatch(/^(APPROVED|PUBLISHED)$/);
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    const firstEditor = await loginAgent(server.app, 'editor@akhbar.tv');
    const secondSession = await loginAgent(server.app, 'editor@akhbar.tv');
    const bulletin = 'bul-mdr-qa-04';
    await createBulletin(producer, bulletin);
    expect(await sync(firstEditor, 'bulletinStories', draft('bst-mdr-first', bulletin))).toMatchObject({ ok: true });
    await approve(firstEditor, 'bst-mdr-first');

    const repeated = await sync(secondSession, 'bulletinStories', draft('bst-mdr-second', bulletin, { rank: 2000 }));
    if (repeated.ok) await approve(secondSession, 'bst-mdr-second');
    expect({ code: repeated.code, rows: matching(bulletin) }).toEqual({
      code: 'CONFLICT',
      rows: [{ id: 'bst-mdr-first', status: 'APPROVED' }],
    });
  });

  it('serializes concurrent fresh IDs for a source and permits a new add after the winning row is killed', async () => {
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    const editorA = await loginAgent(server.app, 'editor@akhbar.tv');
    const editorB = await loginAgent(server.app, 'editor@akhbar.tv');
    const bulletin = 'bul-mdr-concurrent';
    await createBulletin(producer, bulletin);
    const result = await Promise.all([
      sync(editorA, 'bulletinStories', draft('bst-mdr-race-a', bulletin)),
      sync(editorB, 'bulletinStories', draft('bst-mdr-race-b', bulletin, { rank: 2000 })),
    ]);
    expect(result.filter(r => r.ok)).toHaveLength(1);
    expect(result.filter(r => !r.ok).map(r => r.code)).toEqual(['CONFLICT']);
    const [winner] = matching(bulletin);
    expect(winner).toBeDefined();
    expect(await sync(editorA, 'bulletinStories', { ...row(winner.id).d, id: winner.id, killed: true }, row(winner.id).v)).toMatchObject({ ok: true });
    expect(await sync(editorA, 'bulletinStories', draft('bst-mdr-race-reinsert', bulletin))).toMatchObject({ ok: true });
    expect(matching(bulletin)).toEqual([{ id: 'bst-mdr-race-reinsert', status: 'DRAFT' }]);
    expect(await sync(editorA, 'bulletinStories', { ...row(winner.id).d, id: winner.id, killed: false }, row(winner.id).v)).toMatchObject({ code: 'CONFLICT' });
  });

  it('permits the same source in a different bulletin and preserves an explicit cross-bulletin copy', async () => {
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    await createBulletin(producer, 'bul-mdr-copy-origin');
    await createBulletin(producer, 'bul-mdr-copy-target');
    expect(await sync(editor, 'bulletinStories', draft('bst-mdr-copy-origin', 'bul-mdr-copy-origin'))).toMatchObject({ ok: true });
    expect(await sync(editor, 'bulletinStories', draft('bst-mdr-copy-target', 'bul-mdr-copy-target'))).toMatchObject({ ok: true });
    expect(await sync(editor, 'bulletinStories', draft('bst-mdr-copy-explicit', 'bul-mdr-copy-target', {
      sourceStoryId: 'bst-mdr-copy-origin', rank: 2000,
    }))).toMatchObject({ ok: true });
    expect(await sync(editor, 'bulletinStories', draft('bst-mdr-copy-replay', 'bul-mdr-copy-target', {
      sourceStoryId: 'bst-mdr-copy-origin', rank: 3000,
    }))).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(await sync(editor, 'bulletinStories', draft('bst-mdr-copy-forged', 'bul-mdr-copy-target', {
      sourceStoryId: 'bst-mdr-copy-target', rank: 3000,
    }))).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(matching('bul-mdr-copy-target')).toHaveLength(2);
  });
});
