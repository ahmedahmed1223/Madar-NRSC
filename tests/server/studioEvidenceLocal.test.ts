import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { createApp } from '../../src/server/app';
import type { EvidenceLocalScorer } from '../../src/server/studioEvidenceReplay';

const cases = [
  { q: 'ضخ مياه الشرب', noise: 'أمسية للموسيقى', noiseText: 'ضخ تمويل لحفل غنائي مع توزيع مياه الشرب على الزوار',
    title: 'محطة تحلية البحر', text: 'ضخ مياه الشرب النقية إلى المنازل وتشغيل شبكة توزيع المياه' },
  { q: 'hospital power', noise: 'Baseball championship', noiseText: 'Athletes demonstrate their power at a charity match for the hospital.',
    title: 'Solar electricity for critical care', text: 'The hospital power supply now relies on rooftop solar panels during blackouts.' },
];

let server: Awaited<ReturnType<typeof createTestServer>>;
function station(stationId: string) {
  const user = server.db.getRow('users', 'usr-2')!;
  server.db.writeRow('users', user.id, { ...user.d, stationId }, user.p, null);
}
beforeEach(async () => {
  server = await createTestServer({ EXPERIMENTAL_EVIDENCE_REPLAY: 'true' });
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', settings.id, { ...settings.d, stations: [{ id: 'a', name: 'أ', linkedIds: [] }, { id: 'b', name: 'ب', linkedIds: [] }] }, settings.p, null);
  station('a');
  for (const [i, c] of cases.entries()) {
    for (const [j, title] of [c.noise, c.title, 'private', 'another station'].entries()) {
      const id = 'local-rank-' + i + '-' + j;
      db.writeRow('news', id, { id, title, status: 'PUBLISHED', stationId: j === 3 ? 'b' : 'a',
        summary: j === 0 ? c.noiseText : c.text, isSensitive: j === 2, internalNotes: 'private' }, 0, null);
    }
  }
});
afterEach(() => server.close());

it('promotes an authorized passage beyond the first page without expanding the response', async () => {
  const score = vi.fn(async () => [0, 1]);
  const { app } = createApp(server.db, server.config, { evidenceLocalScorer: score });
  const agent = await loginAgent(app, 'editor@akhbar.tv');
  const query = { workspace: 'newsroom', q: cases[0].q };
  const baseline = await agent.get('/api/v1/studio/evidence').query(query).expect(200);
  const eligible = baseline.body.data.items.filter((row: { canAttach: boolean }) => row.canAttach);
  expect(eligible).toHaveLength(2);
  const limit = baseline.body.data.items.indexOf(eligible[0]) + 1;
  for (const ranking of ['semantic', 'hybrid']) {
    const result = await agent.get('/api/v1/studio/evidence').query({ ...query, ranking, limit }).expect(200);
    expect(result.body.data.items).toEqual([...baseline.body.data.items.slice(0, limit - 1), eligible[1]]);
    expect(result.body.data.ranking.applied).toBe(ranking);
  }
});

async function reader(evidenceLocalScorer: EvidenceLocalScorer) {
  const { app } = createApp(server.db, server.config, { evidenceLocalScorer });
  const agent = await loginAgent(app, 'editor@akhbar.tv');
  return async (q: string, ranking = 'hybrid') => {
    const { body } = await agent.get('/api/v1/studio/evidence').query({ workspace: 'newsroom', q, ranking }).expect(200);
    return body.data.items.map((item: { title: string }) => item.title);
  };
}

it('rechecks station scope after scoring outside the read transaction', async () => {
  const score = vi.fn(async (_q: string, texts: string[]) => {
    expect(texts).toEqual([cases[0].noise + '. ' + cases[0].noiseText, cases[0].title + '. ' + cases[0].text]);
    station('b');
    return [0.1, 0.9];
  });
  const read = await reader(score);
  expect(await read(cases[0].q)).toEqual(['another station']);
  expect(score).toHaveBeenCalledOnce();
});

it('drops incomplete or failed score batches and never invokes the scorer for literal searches', async () => {
  const score = vi.fn().mockResolvedValueOnce([1]).mockResolvedValueOnce([NaN, 0]).mockRejectedValueOnce(new Error('private'));
  const read = await reader(score);
  const q = cases[1].q;
  const initial = await read(q, 'lexical');
  await read('"' + q + '"');
  expect(score).not.toHaveBeenCalled();
  for (let i = 0; i < 3; i++) expect(await read(q)).toEqual(initial);
  expect(score).toHaveBeenCalledTimes(3);
});

it.runIf(process.env.MADAR_E5_FIXTURE && process.env.MADAR_E5_PG_PORT)('runs pinned CPU E5 and exact pgvector on local Arabic and English examples', async () => {
  const { configuredEvidenceScorer } = await import('../../tools/localEvidenceScorer');
  const score = configuredEvidenceScorer(server.config, { ...process.env, MADAR_E5_ENABLED: '1' });
  if (!score) throw new Error('Local scorer was not configured for the isolated test');
  const completed: number[][] = [];
  const passages: string[][] = [];
  const read = await reader(async (...args) => {
    passages.push(args[1]);
    const scores = await score(...args);
    completed.push(scores);
    return scores;
  });
  for (const c of cases) {
    const original = await read(c.q, 'lexical');
    expect(original.filter((value: string) => value !== 'private')).toEqual([c.noise, c.title]);
    const ranked = await read(c.q);
    expect(await read(c.q, 'semantic')).toEqual(ranked);
    expect(ranked.filter((value: string) => value !== 'private')).toEqual([c.title, c.noise]);
    expect(ranked.indexOf('private')).toBe(original.indexOf('private'));
  }
  expect(passages).toEqual(cases.flatMap(c => Array(2).fill([c.noise + '. ' + c.noiseText, c.title + '. ' + c.text])));
  expect(completed).toHaveLength(2 * cases.length);
  expect(completed.every(scores => scores.length === 2 && scores[1] > scores[0])).toBe(true);
}, 40_000);

it('retrieves a synonym beyond the first 2000 rows locally and rechecks station access', async () => {
  server.db.transaction(() => {
    for (let i = 0; i < 2000; i++) server.db.writeRow('news', 'buffer-' + i,
      { id: 'buffer-' + i, title: 'قيد التحرير', status: 'DRAFT', stationId: 'a' }, -2, null);
    for (const area of ['a', 'b']) server.db.writeRow('news', 'later-' + area,
      { id: 'later-' + area, title: 'المركبات ' + area, summary: 'حركة المرور', status: 'PUBLISHED', stationId: area }, -1, null);
  });
  const score = vi.fn(async (_: string, passages: string[]) => passages.map(p => p.includes('المركبات') ? 0.96 : 0.1));
  const app = createApp(server.db, server.config, { evidenceLocalScorer: score }).app;
  const agent = await loginAgent(app, 'editor@akhbar.tv');
  const read = async () => (await agent.get('/api/v1/studio/evidence')
    .query({ workspace: 'newsroom', q: 'السيارات', ranking: 'semantic', limit: 10 }).expect(200)).body.data;
  expect((await read()).items[0]?.id).toBe('later-a');
  expect(JSON.stringify(score.mock.calls)).not.toContain('المركبات b');
  station('b');
  expect((await read()).items[0]?.id).toBe('later-b');
});

it('offers local reranking only on pilot servers, distinguishes fallback and never scores on first search', async () => {
  const score = vi.fn().mockResolvedValueOnce([0.1, 0.9]).mockRejectedValueOnce(new Error('offline'));
  const app = createApp(server.db, server.config, { evidenceLocalScorer: score }).app;
  const agent = await loginAgent(app, 'editor@akhbar.tv');
  const query = { workspace: 'newsroom', q: cases[0].q };
  const read = async (ranking?: string) => (await agent.get('/api/v1/studio/evidence')
    .query({ ...query, ranking }).expect(200)).body.data;
  const first = await read();
  expect(first.ranking).toEqual({ requested: 'lexical', applied: 'lexical' });
  expect(score).not.toHaveBeenCalled();
  const semantic = await read('semantic');
  expect(semantic.ranking).toEqual({ requested: 'semantic', applied: 'semantic' });
  expect(semantic.items.filter((i: { title: string }) => i.title !== 'private')[0].title).toBe(cases[0].title);
  expect(semantic.total).toBe(first.total);
  const unavailable = await read('hybrid');
  expect(unavailable.items).toEqual(first.items);
  expect(unavailable.ranking).toEqual({ requested: 'hybrid', applied: 'lexical' });
  const off = createApp(server.db, { ...server.config, experimentalEvidenceReplay: false }, { evidenceLocalScorer: score }).app;
  const normal = await loginAgent(off, 'editor@akhbar.tv');
  const result = await normal.get('/api/v1/studio/evidence').query({ ...query, ranking: 'hybrid' }).expect(200);
  expect(result.body.data.ranking).toBeUndefined();
  expect(score).toHaveBeenCalledTimes(2);
});

it('gates the isolated E5 runtime on both options and a nonproduction environment', async () => {
  const { configuredEvidenceScorer } = await import('../../tools/localEvidenceScorer');
  const settings = { experimentalEvidenceReplay: true, isProduction: false };
  const env = { NODE_ENV: 'test', MADAR_E5_ENABLED: '1', MADAR_E5_PYTHON: process.execPath,
    MADAR_E5_FIXTURE: process.cwd(), MADAR_E5_PG_PORT: '54000', MADAR_E5_PG_PASSWORD: 'fixture' };
  expect(configuredEvidenceScorer(settings, env)).toBeTypeOf('function');
  expect(configuredEvidenceScorer(settings, { ...env, NODE_ENV: 'production' })).toBeUndefined();
  expect(configuredEvidenceScorer({ ...settings, isProduction: true }, env)).toBeUndefined();
  expect(configuredEvidenceScorer({ ...settings, experimentalEvidenceReplay: false }, env)).toBeUndefined();
  expect(configuredEvidenceScorer(settings, { ...env, MADAR_E5_ENABLED: '0' })).toBeUndefined();
  expect(() => configuredEvidenceScorer(settings, { ...env, MADAR_E5_PG_PORT: '' })).toThrow('isolated');
});
