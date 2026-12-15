import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { buildAuthContext } from '../../src/server/auth';
import { checkEpisodeNewsLinks } from '../../src/server/episodeNewsLinks';

let server: Awaited<ReturnType<typeof createTestServer>>;
const id = 'news-link-episode';
const segment = { id: 'segment-first', title: 'المتابعة', segmentType: 'NEWS_ITEM', newsId: 'article-local', durationSeconds: 90 };
beforeEach(async () => {
  server = await createTestServer();
  const db = server.db;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', { ...settings.d, stations: [
    { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
  ] }, settings.p, null);
  db.writeRow('programs', 'show-link', { id: 'show-link', name: 'بانوراما', stationId: 'gaza' }, 0, null);
  db.writeRow('episodes', id, { ...db.listCollection('episodes')[0].d, id, title: 'المتابعة',
    status: 'PREPARING', programId: 'show-link', stationId: 'gaza', rundown: [] }, 0, null);
  for (const [name, stationId] of [['local', 'gaza'], ['other', 'beirut'], ['draft', 'gaza']]) {
    db.writeRow('news', 'article-' + name, { id: 'article-' + name, stationId, title: 'خبر', status: name === 'draft' ? 'DRAFT' : 'UNDER_REVIEW' }, 0, null);
  }
});
afterEach(() => server.close());

it('keeps only the winning write, rejects a duplicate after refresh and preserves a historical reference', async () => {
  const { db } = server;
  const user = await loginAgent(server.app, 'admin@akhbar.tv');
  const current = () => db.getRow('episodes', id)!;
  const save = async (rundown: unknown[], baseV: number) => {
    const response = await user.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
      ops: [{ c: 'episodes', id, op: 'upsert', baseV, d: { ...current().d, rundown } }],
    }).expect(200);
    return response.body.results[0];
  };
  const initial = current().v;
  const second = { ...segment, id: 'other-segment' };
  const attempts = await Promise.all([save([segment], initial), save([second], initial)]);
  expect(attempts.filter(x => x.ok)).toHaveLength(1);
  expect(attempts.find(x => !x.ok)).toMatchObject({ code: 'CONFLICT' });
  expect((await save([segment, second], current().v)).ok).toBe(false);
  expect((await save([segment, segment], current().v)).ok).toBe(false);
  expect(current().d.rundown).toHaveLength(1);
  const original = current().d.rundown[0];
  db.deleteRow('news', segment.newsId, null);
  expect(await save([{ ...original, title: 'معالجة مستقلة' }], current().v)).toMatchObject({ ok: true });
  expect(await save([{ ...original, id: 'copy' }], current().v)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
});

it('checks source read permission, both station scopes, and eligibility when a reference changes', () => {
  const { db } = server;
  const user = { ...db.getRow('users', 'usr-4')!.d, stationId: 'gaza', managedStationIds: [], managedGroupIds: [] };
  const auth = { ...buildAuthContext(db, user, ''), can: (p: string) => ['news.view', 'episodes.edit'].includes(p) };
  const ep = db.getRow('episodes', id)!.d;
  const link = (actor = auth, newsId = segment.newsId) =>
    checkEpisodeNewsLinks(db, actor, ep, { ...ep, rundown: [{ ...segment, newsId }] });
  expect(() => link()).not.toThrow();
  expect(() => link({ ...auth, can: p => p === 'episodes.edit' })).toThrow(/صلاحياتك/);
  expect(() => link({ ...auth, can: p => p === 'rundown.reorder' })).toThrow(/تعديل/);
  expect(() => link(auth, 'article-draft')).toThrow(/للمراجعة/);
  expect(() => link(auth, 'article-other')).toThrow(/صلاحياتك/);
  expect(() => link({ ...auth, user: { ...user, managedStationIds: ['beirut'] } }, 'article-other')).not.toThrow();
  expect(() => link({ ...auth, moduleAllowed: m => m !== 'news' })).toThrow(/صلاحياتك/);
  db.writeRow('programs', 'show-link', { id: 'show-link', stationId: 'beirut' }, 0, null);
  expect(() => link()).toThrow(/صلاحياتك/);
});

it('rejects a link even if a client attempts to reset live or archived status in the same request', () => {
  const { db } = server;
  const auth = buildAuthContext(db, db.getRow('users', 'usr-8')!.d, '');
  const ep = db.getRow('episodes', id)!.d;
  const link = (before: typeof ep) => checkEpisodeNewsLinks(db, auth, before, { ...ep, rundown: [segment] });
  for (const status of ['READY_FOR_BROADCAST', 'ON_AIR', 'BROADCASTED', 'ARCHIVED', 'CANCELLED']) {
    expect(() => link({ ...ep, status })).toThrow(/الهواء/);
  }
  db.writeRow('onAir', id, { id, status: 'LIVE', episodeId: id }, 0, null);
  expect(() => link(ep)).toThrow(/الهواء/);
});
