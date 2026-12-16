import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let local: Awaited<ReturnType<typeof loginAgent>>;
let foreign: Awaited<ReturnType<typeof loginAgent>>;
const origin = 'research-origin';
const other = 'research-other';
const primary = 'research-confirmed-article';
const second = 'research-second-account';
const incomplete = 'research-incomplete';
const denied = 'research-hidden-article';
const unrelated = 'research-unrelated-article';
const originalSource = 'wire-manual-research-source';
const web = { 'X-NRCS-Client': 'web' };
const review = (agent: typeof local, coverageId: string, articleIds: string[]) =>
  agent.post('/api/v1/stories/' + coverageId + '/editorial-review').set(web).send({ articleIds });

beforeAll(async () => {
  server = await createTestServer();
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', { ...settings.d, stations: [
    { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
  ] }, settings.p, null);
  for (const [id, stationId] of [['usr-2', 'gaza'], ['usr-3', 'beirut']]) {
    const user = db.getRow('users', id)!;
    db.writeRow('users', id, { ...user.d, stationId }, user.p, null);
  }
  db.writeRow('stories', origin, { id: origin, title: 'تغطية المنتدى المحلي', description: '', stationId: 'gaza' }, 0, null);
  db.writeRow('stories', other, { id: other, title: 'تغطية المحطة الثانية', stationId: 'beirut' }, 0, null);
  db.writeRow('wires', originalSource, { id: originalSource, title: 'رصد افتتاح المنتدى', sourceName: 'المصدر الميداني',
    summary: 'نص لا يلزم إظهاره في المراجعة', stationId: 'gaza' }, 0, null);
  const put = (id: string, payload: object) => db.writeRow('news', id, {
    id, storyId: origin, stationId: 'gaza', status: 'DRAFT', title: 'افتتاح المنتدى', ...payload,
  }, 0, null);
  put(primary, { wireId: originalSource, eventDate: '2026-11-20' });
  put(second, { eventDate: '2026-11-22T17:35:00+03:00' });
  put(incomplete, { title: 'خبر يحتاج بيانات', eventDate: '2026-02-30' });
  put(denied, { stationId: 'beirut', title: 'عنوان محجوب من محطة ثانية' });
  put(unrelated, { storyId: other, title: 'مادة من تغطية غير مرتبطة' });
  local = await loginAgent(server.app, 'editor@akhbar.tv');
  foreign = await loginAgent(server.app, 'journalist@akhbar.tv');
});
afterAll(() => server.close());
it('M043 checks 25 linked articles in three requests and identifies the final responsible editor', async () => {
  const ids = Array.from({ length: 25 }, (_, i) => 'batch-' + i);
  ids.forEach((id, i) => server.db.writeRow('news', id, { id, storyId: origin, stationId: 'gaza', status: 'DRAFT', title: id,
    wireId: i === 24 ? undefined : originalSource, deskAssignment: { userName: 'مسؤول ' + i } }, i, null));
  const { combineCoverageReviews, COVERAGE_REVIEW_ARTICLE_LIMIT: size } = await import('../../src/shared/coverageResearch');
  const pages = [];
  for (let i = 0; i < ids.length; i += size) pages.push((await review(local, origin, ids.slice(i, i + size)).expect(200)).body.data);
  expect(pages).toHaveLength(3);
  const result = combineCoverageReviews(pages);
  expect(result.articles.map(item => item.id)).toEqual(ids);
  expect(result.gaps.find(g => g.kind === 'missing-source-record')?.articleIds).toEqual(['batch-24']);
  expect(result.articles.at(-1)?.responsible).toBe('مسؤول 24');
});

it('returns authorized existing sources and question-based gaps without adding facts or changing records', async () => {
  const before = server.db.currentRev();
  const res = await review(local, origin, [primary, denied, second, unrelated, incomplete, primary]).expect(200);
  expect(res.headers['cache-control']).toBe('no-store');
  const data = res.body.data;
  expect(data).toMatchObject({
    context: { title: 'تغطية المنتدى المحلي' },
    articles: [
      { id: primary, eventDate: { precision: 'day', value: '2026-11-20' },
        source: { kind: 'wire', id: originalSource, title: 'رصد افتتاح المنتدى', name: 'المصدر الميداني' } },
      { id: second, eventDate: { precision: 'instant', value: '2026-11-22T14:35:00.000Z' } },
      { id: incomplete },
    ],
  });
  expect(data.gaps).toEqual(expect.arrayContaining([
    { kind: 'missing-brief', articleIds: [] },
    { kind: 'missing-location', articleIds: [] },
    { kind: 'missing-event-date', articleIds: [incomplete] },
    { kind: 'missing-source-record', articleIds: [second, incomplete] },
    { kind: 'different-dates', articleIds: [primary, second] },
  ]));
  expect(data.angles).toEqual(['context', 'human']);
  expect(JSON.stringify(data)).not.toMatch(/عنوان محجوب|مادة من تغطية غير مرتبطة|نص لا يلزم إظهاره/);
  expect(server.db.currentRev()).toBe(before);
});

it('denies the other station, limits input, and leaves unverifiable sources and exact dates absent', async () => {
  await review(foreign, origin, [primary]).expect(404);
  const noMaterial = await review(foreign, other, [primary, denied, unrelated]).expect(200);
  expect(noMaterial.body.data.articles).toEqual([]);
  expect(noMaterial.body.data.gaps).toContainEqual({ kind: 'no-articles', articleIds: [] });
  await review(local, origin, Array.from({ length: 13 }, () => primary)).expect(400);
  const wire = server.db.getRow('wires', originalSource)!;
  server.db.writeRow('wires', originalSource, { ...wire.d, stationId: 'beirut' }, wire.p, null);
  const lostSource = await review(local, origin, [primary]).expect(200);
  expect(lostSource.body.data.articles[0]).not.toHaveProperty('source');
  expect(lostSource.body.data.gaps).toContainEqual({ kind: 'missing-source-record', articleIds: [primary] });
});
