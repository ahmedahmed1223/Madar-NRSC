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
  const { createLocalEvidenceScorer } = await import('../../tools/localEvidenceScorer');
  const score = createLocalEvidenceScorer({
    root: process.env.MADAR_E5_FIXTURE!, python: process.env.MADAR_E5_PYTHON!,
    port: Number(process.env.MADAR_E5_PG_PORT), password: process.env.MADAR_E5_PG_PASSWORD!,
  });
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
    expect(ranked.filter((value: string) => value !== 'private')).toEqual([c.title, c.noise]);
    expect(ranked.indexOf('private')).toBe(original.indexOf('private'));
  }
  expect(passages).toEqual(cases.map(c => [c.noise + '. ' + c.noiseText, c.title + '. ' + c.text]));
  expect(completed).toHaveLength(cases.length);
  expect(completed.every(scores => scores.length === 2 && scores[1] > scores[0])).toBe(true);
}, 40_000);
