import { createHash } from 'node:crypto';
import { parseQuery } from '../shared/arabicSearch';
import type { StudioEvidenceHit, StudioEvidenceWorkspace } from '../shared/studioEvidence';
import { logger } from './logger';

// Offline replay only. This process never generates embeddings, contacts a model or loads an index.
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

/** Reorder only existing published slots in one authorized page. No corpus lookup or new hits. */
export function replayEvidenceRanking(replay: EvidenceReplay, scope: Scope, query: string, items: StudioEvidenceHit[]) {
  const parsed = parseQuery(query);
  if (items.length > 30 || parsed.empty || parsed.phrases.length || parsed.excluded.length) return items;
  const eligible = items.flatMap((hit, index) =>
    hit.kind === 'news' && hit.canAttach && hit.publishedExcerpt ? [{ hit, index }] : []);
  if (eligible.length < 2) return items;
  const started = performance.now();
  const expired = () => performance.now() - started >= budgetMs;
  let outcome: 'fallback' | 'timeout' | 'ranked' = 'fallback';
  try {
    const q = unitVector(replay.get(evidenceReplayKey(scope, query)));
    if (!q) return items;
    const ranked = [];
    for (const candidate of eligible) {
      if (expired()) return items;
      const vector = unitVector(replay.get(evidenceReplayKey(scope, candidate.hit)));
      if (!vector) return items;
      const similarity = q.reduce((total, value, i) => total + value * vector[i]!, 0);
      ranked.push({ ...candidate, similarity, score: 0 });
    }
    // Weighted reciprocal rank fusion. Similarity never decides whether a result exists.
    ranked.sort((a, b) => b.similarity - a.similarity || a.index - b.index);
    ranked.forEach((row, position) => { row.score = 1 / (61 + row.index) + 2 / (61 + position); });
    ranked.sort((a, b) => b.score - a.score || a.index - b.index);
    if (expired()) return items;
    const result = items.slice();
    eligible.forEach(({ index }, i) => { result[index] = ranked[i]!.hit; });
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
