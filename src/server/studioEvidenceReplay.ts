import { createHash } from 'node:crypto';
import { parseQuery } from '../shared/arabicSearch';
import type { StudioEvidenceHit, StudioEvidenceWorkspace } from '../shared/studioEvidence';
import { logger } from './logger';

// Neither the model nor a database adapter is imported by the production server.
const model = 'Xenova/multilingual-e5-small';
const revision = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
const dimensions = 384;
const budgetMs = 15;
export type EvidenceReplayVector = { revision: string; values: readonly number[] };
export type EvidenceReplay = ReadonlyMap<string, EvidenceReplayVector>;
type Scope = { dbId: string; userId: string; workspace: StudioEvidenceWorkspace };

// Bind precomputed passage vectors to the exact authorized edition, even if an ID is reused.
export function evidenceReplayKey(scope: Scope, source: string | StudioEvidenceHit): string {
  const input = typeof source === 'string' ? ['query', source]
    : ['passage', source.kind, source.id, source.version, source.publishedExcerpt?.title, source.publishedExcerpt?.text];
  return createHash('sha256').update(JSON.stringify([model, revision, scope.dbId, scope.userId, scope.workspace, ...input])).digest('hex');
}

function unitVector(entry: EvidenceReplayVector | undefined) {
  if (entry?.revision !== revision || !Array.isArray(entry.values) || entry.values.length !== dimensions) return;
  let sum = 0;
  for (const value of entry.values) {
    if (!Number.isFinite(value)) return;
    sum += value * value;
  }
  if (!Number.isFinite(sum) || sum <= 0) return;
  const norm = Math.sqrt(sum);
  return entry.values.map(value => value / norm);
}

function candidates(query: string, items: StudioEvidenceHit[]) {
  const parsed = parseQuery(query);
  if (items.length > 30 || parsed.empty || parsed.phrases.length || parsed.excluded.length) return [];
  return items.flatMap((hit, index) =>
    hit.kind === 'news' && hit.canAttach && hit.publishedExcerpt ? [{ hit, index, excerpt: hit.publishedExcerpt }] : []);
}

// Weighted reciprocal rank fusion. Similarity never decides whether a result exists.
function fuse<T>(items: T[], eligible: { hit: T; index: number }[], scores: number[], order: 'semantic' | 'hybrid' = 'hybrid') {
  if (!Array.isArray(scores) || scores.length !== eligible.length ||
      eligible.some((_, i) => !Number.isFinite(scores[i]) || Math.abs(scores[i]!) > 1.000001)) return items;
  const ranked = eligible.map(({ hit, index }, i) => ({ hit, index, similarity: scores[i]!, score: 0 }));
  ranked.sort((a, b) => b.similarity - a.similarity || a.index - b.index);
  ranked.forEach((row, position) => { row.score = 1 / (61 + row.index) + 2 / (61 + position); });
  if (order === 'hybrid') ranked.sort((a, b) => b.score - a.score || a.index - b.index);
  const result = items.slice();
  eligible.forEach(({ index }, i) => { result[index] = ranked[i]!.hit; });
  return result;
}

/** Reorder only existing published slots in one authorized page. No corpus lookup or new hits. */
export function replayEvidenceRanking(replay: EvidenceReplay, scope: Scope, query: string, items: StudioEvidenceHit[]) {
  const eligible = candidates(query, items);
  if (eligible.length < 2) return items;
  const started = performance.now();
  const expired = () => performance.now() - started >= budgetMs;
  let outcome: 'fallback' | 'timeout' | 'ranked' = 'fallback';
  try {
    const q = unitVector(replay.get(evidenceReplayKey(scope, query)));
    if (!q) return items;
    const scores: number[] = [];
    for (const candidate of eligible) {
      if (expired()) return items;
      const vector = unitVector(replay.get(evidenceReplayKey(scope, candidate.hit)));
      if (!vector) return items;
      const similarity = q.reduce((total, value, i) => total + value * vector[i]!, 0);
      scores.push(similarity);
    }
    const result = fuse(items, eligible, scores);
    if (expired()) return items;
    outcome = 'ranked';
    return result;
  } catch {
    return items;
  } finally {
    const elapsedMs = performance.now() - started;
    if (outcome === 'fallback' && elapsedMs >= budgetMs) outcome = 'timeout';
    logger.info('Studio evidence offline replay', { outcome, elapsedMs: Math.round(elapsedMs), candidates: eligible.length, costUsd: 0 });
  }
}

export type EvidenceLocalScorer = (query: string, passages: string[], signal: AbortSignal) => Promise<number[]>;

export async function rankArchivePassages<T extends { title: string; matches: { text: string }[] }>(
  score: EvidenceLocalScorer, query: string, items: T[], closed: AbortSignal, order: 'semantic' | 'hybrid',
) {
  const parsed = parseQuery(query);
  if (closed.aborted || parsed.empty || parsed.phrases.length || parsed.excluded.length || items.length < 2) return items;
  const pool = items.slice(0, 30).map((hit, index) => ({ hit, index }));
  const passages = pool.map(({ hit }) => (hit.title + '. ' + hit.matches.slice(0, 3).map(m => m.text).join(' ')).slice(0, 1000));
  const signal = AbortSignal.any([closed, AbortSignal.timeout(8000)]);
  try {
    const scores = await Promise.race([score(query, passages, signal),
      new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))]);
    return signal.aborted ? items : fuse(items, pool, scores, order);
  } catch { return items; }
}

export function rankLocalEvidence(score: EvidenceLocalScorer, query: string, items: StudioEvidenceHit[], closed: AbortSignal,
  order: 'semantic' | 'hybrid' = 'hybrid') {
  const eligible = candidates(query, items);
  if (eligible.length < 2 || closed.aborted) return;
  return calculateRanking(score, query, items, eligible, closed, order);
}

async function calculateRanking(score: EvidenceLocalScorer, query: string, items: StudioEvidenceHit[],
  eligible: ReturnType<typeof candidates>, closed: AbortSignal, order: 'semantic' | 'hybrid') {
  const started = performance.now();
  const signal = AbortSignal.any([closed, AbortSignal.timeout(8000)]);
  let outcome = 'fallback';
  try {
    const passages = eligible.map(({ excerpt }) => excerpt.title + '. ' + excerpt.text);
    const scores = await Promise.race([
      score(query, passages, signal),
      new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
    ]);
    if (signal.aborted) return items;
    const result = fuse(items, eligible, scores, order);
    if (result !== items) outcome = 'ranked';
    return result;
  } catch {
    return items;
  } finally {
    logger.info('Studio evidence local ranking', { outcome: signal.aborted ? 'cancelled' : outcome,
      elapsedMs: Math.round(performance.now() - started), candidates: eligible.length, costUsd: 0 });
  }
}
