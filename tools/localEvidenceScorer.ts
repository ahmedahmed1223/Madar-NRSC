import { execFile } from 'node:child_process';
import path from 'node:path';
import { Client } from 'pg';
import type { EvidenceLocalScorer } from '../src/server/studioEvidenceReplay';

type OfflineOptions = { root: string; python: string; port: number; password: string };

function embed(options: OfflineOptions, texts: string[], signal: AbortSignal) {
  return new Promise<number[][]>((resolve, reject) => {
    const child = execFile(options.python, ['-I', '-B', path.resolve('tools/local-e5.py'), options.root], {
      timeout: 6500, signal, windowsHide: true, encoding: 'utf8',
      env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, HF_HUB_OFFLINE: '1', TOKENIZERS_PARALLELISM: 'false' },
    }, (error, stdout) => {
      if (error) return reject(new Error('Offline encoding unavailable'));
      try {
        const vectors = JSON.parse(stdout);
        if (!Array.isArray(vectors) || vectors.length !== texts.length ||
            vectors.some(v => !Array.isArray(v) || v.length !== 384 || !v.every(Number.isFinite))) throw new Error();
        resolve(vectors);
      } catch { reject(new Error('Invalid local embedding')); }
    });
    child.stdin?.on('error', reject);
    child.stdin?.end(JSON.stringify(texts));
  });
}

/** Explicitly enabled for an isolated operator-managed pilot. Never start a process on startup. */
export function configuredEvidenceScorer(config: { isProduction: boolean; experimentalEvidenceReplay: boolean },
  env: NodeJS.ProcessEnv = process.env): EvidenceLocalScorer | undefined {
  if (config.isProduction || !config.experimentalEvidenceReplay || env.MADAR_E5_ENABLED !== '1' ||
      !['test', 'development', 'staging'].includes(env.NODE_ENV ?? '')) return;
  return createLocalEvidenceScorer({
    python: env.MADAR_E5_PYTHON ?? '', root: env.MADAR_E5_FIXTURE ?? '',
    port: Number(env.MADAR_E5_PG_PORT), password: env.MADAR_E5_PG_PASSWORD ?? '',
  });
}

/** The private reader only compares vectors for the authorized page. */
export function createLocalEvidenceScorer(options: OfflineOptions): EvidenceLocalScorer {
  if (!['test', 'development', 'staging'].includes(process.env.NODE_ENV ?? '') || !path.isAbsolute(options.python) ||
      !path.isAbsolute(options.root) || !Number.isInteger(options.port) || options.port < 1024 || options.port > 65535 ||
      !options.password) throw new Error('Local ranking requires an explicit isolated setup');
  let busy = false;
  return async (query, passages, signal) => {
    if (busy || passages.length < 2 || passages.length > 30 || signal.aborted) throw new Error('Local scorer unavailable');
    busy = true;
    const client = new Client({ host: '127.0.0.1', port: options.port, database: 'madar_e5_rehearsal',
      user: 'madar_e5_reader', password: options.password, ssl: false, connectionTimeoutMillis: 800,
      statement_timeout: 600, query_timeout: 800, options: '-c default_transaction_read_only=on' });
    try {
      await client.connect();
      const { rows } = await client.query(
        "SELECT 1 FROM pg_catalog.pg_extension WHERE extname='vector' AND extversion='1.0.0' " +
        "AND current_setting('server_version_num')::int / 10000 = 19 AND current_setting('transaction_read_only')='on'");
      if (!rows.length || signal.aborted) throw new Error('Isolated vector database unavailable');
      const vectors = await embed(options, [query, ...passages], signal);
      signal.throwIfAborted();
      // Only anonymous vectors, already scoped by the route, enter this exact-distance query.
      const result = await client.query<{ similarity: number }>(
        'SELECT 1 - (candidate::public.vector(384) OPERATOR(public.<=>) $1::public.vector(384)) AS similarity ' +
        'FROM unnest($2::text[]) WITH ORDINALITY AS page(candidate, position) ORDER BY position',
        [JSON.stringify(vectors[0]), vectors.slice(1).map(v => JSON.stringify(v))]);
      return result.rows.map(row => row.similarity);
    } finally {
      await client.end().catch(() => {});
      busy = false;
    }
  };
}
