import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { createApp } from '../../src/server/app';
import { loadConfig } from '../../src/server/config';
import { logger } from '../../src/server/logger';
import type { StudioEvidenceHit } from '../../src/shared/studioEvidence';
import { evidenceReplayKey, replayEvidenceRanking, type EvidenceReplayVector } from '../../src/server/studioEvidenceReplay';

const revision = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
const vector = (axis: number): EvidenceReplayVector => ({ revision, values: Array.from({ length: 384 }, (_, i) => Number(i === axis)) });
const fixtures = [
  { q: 'معبر', noise: 'أرشيف معبر للمشاة', relevant: 'فتح معبر حدودي لدخول المساعدات' },
  { q: 'strike', noise: 'Baseball strike in final inning', relevant: 'Transit strike disrupts rail services' },
  { q: 'مياه', noise: 'ألعاب مياه للأطفال', relevant: 'نقص مياه الشرب في المخيم' },
  { q: 'bank', noise: 'Fishing on the river bank', relevant: 'Reserve bank cuts interest rates' },
];
const scope = { userId: 'usr-2', dbId: 'local', workspace: 'newsroom' as const };
function reference(title: string): StudioEvidenceHit {
  return { title, kind: 'news', id: title, version: 1, href: '/news/demo', excerpt: title, canAttach: true,
    publishedExcerpt: { title, text: 'اختبار' } };
}
function vectors(q: string, items: StudioEvidenceHit[]) {
  const map = new Map<string, EvidenceReplayVector>();
  map.set(evidenceReplayKey(scope, q), vector(0));
  items.forEach((item, i) => map.set(evidenceReplayKey(scope, item), vector(i === 1 ? 0 : i + 1)));
  return map;
}
// Semantic fixtures exercise ranking, not scheduler timing. The runtime's real
// 15 ms deadline is covered separately below using explicit clock boundaries.
function semanticClock() {
  let tick = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (tick += 0.5));
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('replays fixed Arabic/English relevance judgments without adding or dropping candidates', () => {
  semanticClock();
  for (const { q, noise, relevant } of fixtures) {
    const items = [reference(noise), reference(relevant)];
    const map = vectors(q, items);
    const ranked = replayEvidenceRanking(map, scope, q, items);
    expect(ranked).toEqual([items[1], items[0]]);
    expect(items[0].title).toBe(noise);
    expect(replayEvidenceRanking(map, scope, 'missing', items)).toBe(items);
    expect(replayEvidenceRanking(map, { ...scope, dbId: 'new' }, q, items)).toBe(items);
    expect(replayEvidenceRanking(map, { ...scope, userId: 'other' }, q, items)).toBe(items);
    expect(replayEvidenceRanking(map, { ...scope, workspace: 'programmes' }, q, items)).toBe(items);
    const revised = [{ ...items[0], version: 2 }, items[1]];
    expect(replayEvidenceRanking(map, scope, q, revised)).toBe(revised);
  }
});

it('keeps quoted phrases, exclusions and non-shareable slots entirely lexical', () => {
  semanticClock();
  const items = [reference('first'), reference('last')];
  const map = vectors('test', items);
  const get = vi.spyOn(map, 'get');
  for (const q of ['"test"', '«معبر»', 'test -word', 'معبر −عنوان', '?!']) {
    expect(replayEvidenceRanking(map, scope, q, items)).toBe(items);
  }
  expect(get).not.toHaveBeenCalled();
  const blocked = { ...reference('hidden'), publishedExcerpt: undefined };
  expect(replayEvidenceRanking(map, scope, 'test', [items[0], blocked, items[1]])).toEqual([items[1], blocked, items[0]]);
  expect(get).toHaveBeenCalledTimes(3);
});

it('ranks the same fixed evidence just within the unchanged replay budget and falls back exactly at the deadline', () => {
  const { q, noise, relevant } = fixtures[2];
  const items = [reference(noise), reference(relevant)];
  const map = vectors(q, items);
  const log = vi.spyOn(logger, 'info').mockImplementation(() => {});
  const clock = vi.spyOn(performance, 'now');
  // Start at 100ms, both eligible vectors fit within budget, then finish
  // respectively at 14.5ms and at the inclusive 15ms cutoff.
  for (const elapsed of [14.5, 15]) {
    clock.mockReset().mockReturnValueOnce(100).mockReturnValueOnce(101).mockReturnValueOnce(102)
      .mockReturnValue(100 + elapsed);
    const ranked = replayEvidenceRanking(map, scope, q, items);
    if (elapsed < 15) {
      expect(ranked).toEqual([items[1], items[0]]);
      expect(log).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ outcome: 'ranked', candidates: 2, costUsd: 0 }));
    } else {
      expect(ranked).toBe(items);
      expect(log).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ outcome: 'timeout', elapsedMs: 15, candidates: 2, costUsd: 0 }));
    }
    expect(items.map(item => item.title)).toEqual([noise, relevant]);
  }
});

it('falls back on stale, invalid, interrupted and late vectors without logging content', () => {
  const q = 'sensitive phrase';
  const items = [reference('privateA'), reference('privateB')];
  const log = vi.spyOn(logger, 'info').mockImplementation(() => {});
  const map = vectors(q, items);
  for (const value of [{ ...vector(0), revision: 'wrong' }, { revision, values: [1, 0] }, vector(-1),
    { revision, values: Array(384).fill(NaN) }]) {
    map.set(evidenceReplayKey(scope, q), value);
    expect(replayEvidenceRanking(map, scope, q, items)).toBe(items);
  }
  map.set(evidenceReplayKey(scope, q), vector(0));
  vi.spyOn(map, 'get').mockImplementationOnce(() => { throw new Error('private failure'); });
  expect(replayEvidenceRanking(map, scope, q, items)).toBe(items);
  vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(5000);
  expect(replayEvidenceRanking(map, scope, q, items)).toBe(items);
  expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ costUsd: 0, outcome: 'timeout' }));
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/sensitive|private|usr-2/);
});

it('requires an explicit isolated environment and server opt-in', () => {
  expect(loadConfig({ NODE_ENV: 'test' }).experimentalEvidenceReplay).toBe(false);
  for (const NODE_ENV of ['test', 'development', 'staging', 'production', 'unknown', undefined]) {
    expect(loadConfig({ NODE_ENV, EXPERIMENTAL_EVIDENCE_REPLAY: 'true' }).experimentalEvidenceReplay)
      .toBe(['test', 'development', 'staging'].includes(NODE_ENV ?? ''));
  }
});

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => { server = await createTestServer({ EXPERIMENTAL_EVIDENCE_REPLAY: 'true' }); });
afterAll(() => server.close());

it('reranks only current authorized published results through the studio endpoint, including after a station switch', async () => {
  semanticClock();
  const { db, config } = server;
  const row = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', row.id, { ...row.d, stations: [{ id: 'a', name: 'أ', linkedIds: [] }, { id: 'b', name: 'ب', linkedIds: [] }] }, row.p, null);
  function station(stationId: string) {
    const user = db.getRow('users', 'usr-2')!;
    db.writeRow('users', user.id, { ...user.d, stationId }, user.p, null);
  }
  station('a');
  const map = new Map<string, EvidenceReplayVector>();
  const lookup = vi.spyOn(map, 'get');
  const { app } = createApp(db, config, { evidenceReplay: map });
  const agent = await loginAgent(app, 'editor@akhbar.tv');
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const search = async (q: string, ranking = 'hybrid') => (await agent.get('/api/v1/studio/evidence')
    .query({ workspace: 'newsroom', q, ranking }).expect(200)).body.data;
  for (const [i, { q, noise, relevant }] of fixtures.entries()) {
    for (const [j, title] of [noise, relevant, noise + ' other', noise + ' restricted'].entries()) {
      const id = 'replay-' + i + '-' + j;
      db.writeRow('news', id, { id, title, status: 'PUBLISHED', stationId: j === 2 ? 'b' : 'a',
        summary: 'اختبار تجريبي', isSensitive: j === 3 }, 0, null);
    }
    const initial = await search(q, 'lexical');
    expect(lookup).not.toHaveBeenCalled();
    const visible = (initial.items as StudioEvidenceHit[]).filter(hit => hit.publishedExcerpt);
    expect(visible.map(item => item.title)).toEqual([noise, relevant]);
    const context = { ...scope, dbId: db.dbId };
    map.set(evidenceReplayKey(context, q), vector(0));
    map.set(evidenceReplayKey(context, visible[0]), vector(1));
    map.set(evidenceReplayKey(context, visible[1]), vector(0));
    if (i === 0) {
      // A request alone cannot turn on ranking, even with a server fixture present.
      const disabled = createApp(db, { ...config, experimentalEvidenceReplay: false }, { evidenceReplay: map });
      for (const target of [disabled.app, server.app]) {
        const reader = await loginAgent(target, 'editor@akhbar.tv');
        const unchanged = await reader.get('/api/v1/studio/evidence').query({ workspace: 'newsroom', q, ranking: 'hybrid' }).expect(200);
        expect(unchanged.body.data).toEqual(initial);
      }
      expect(lookup).not.toHaveBeenCalled();
    }
    const ranked = await search(q);
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(ranked.total).toBe(initial.total);
    expect(ranked.items.filter((hit: StudioEvidenceHit) => hit.publishedExcerpt).map((item: StudioEvidenceHit) => item.title)).toEqual([relevant, noise]);
    expect(JSON.stringify(ranked)).not.toContain(' other');
    lookup.mockClear();
  }
  station('b');
  expect((await search('strike')).items.map((hit: StudioEvidenceHit) => hit.title)).toEqual([fixtures[1].noise + ' other']);
  expect(lookup).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
