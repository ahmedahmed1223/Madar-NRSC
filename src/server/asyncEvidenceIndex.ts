import { createHash } from 'node:crypto';
import { cosineSimilarity, embedTexts, resolveCloudEmbeddingTarget } from './aiEmbeddings';
import type { AuthContext } from './auth';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';

const MAX_CACHE_ENTRIES = 512;

export interface CloudEvidenceIndex {
  isAvailable: () => boolean;
  scoreFor: (authorize: () => AuthContext | undefined, query: string, passages: readonly string[], signal: AbortSignal) => Promise<number[]>;
  onRev: (rev: number) => void;
  clear: () => void;
}

export function createCloudEvidenceIndex(db: NewsroomDatabase, config: AppConfig): CloudEvidenceIndex {
  const cache = new Map<string, number[]>();
  let lastGeneration = db.generation;

  const syncGeneration = () => {
    if (db.generation !== lastGeneration) {
      cache.clear();
      lastGeneration = db.generation;
    }
  };

  const cacheKey = (provider: string, model: string, text: string) =>
    `${provider}:${model}:${createHash('sha256').update(text).digest('hex')}`;

  const getCached = (key: string): number[] | undefined => {
    const hit = cache.get(key);
    if (!hit) return undefined;
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  };

  const setCached = (key: string, vector: number[]) => {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, vector);
    if (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  };

  return {
    isAvailable: () => {
      syncGeneration();
      return resolveCloudEmbeddingTarget(db, config) !== null;
    },
    scoreFor: async (authorize, query, passages, signal) => {
      syncGeneration();
      const target = resolveCloudEmbeddingTarget(db, config);
      if (!target) throw new Error('CLOUD_EMBEDDING_UNAVAILABLE');
      const allTexts = [query, ...passages];
      const keys = allTexts.map(text => cacheKey(target.provider, target.model, text));
      const missing: string[] = [];
      const seenMissing = new Set<string>();
      for (let i = 0; i < allTexts.length; i++) {
        const key = keys[i]!;
        const text = allTexts[i]!;
        if (!getCached(key) && !seenMissing.has(text)) {
          seenMissing.add(text);
          missing.push(text);
        }
      }
      if (missing.length > 0) {
        const vectors = await embedTexts(db, config, authorize, missing, signal);
        if (!vectors || vectors.length !== missing.length) {
          throw new Error('CLOUD_EMBEDDING_FAILED');
        }
        for (let i = 0; i < missing.length; i++) {
          setCached(cacheKey(target.provider, target.model, missing[i]!), vectors[i]!);
        }
      }
      const queryVector = getCached(keys[0]!);
      if (!queryVector) throw new Error('CLOUD_EMBEDDING_MISSING_QUERY');
      return passages.map((_passage, idx) => {
        const passageVector = getCached(keys[idx + 1]!);
        return passageVector ? cosineSimilarity(queryVector, passageVector) : 0;
      });
    },
    onRev: (_rev: number) => {
      syncGeneration();
    },
    clear: () => {
      cache.clear();
      lastGeneration = db.generation;
    },
  };
}
