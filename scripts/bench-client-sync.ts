/** Isolated in-memory remote synchronization microbenchmark; no network or real data. */
import { performance } from 'node:perf_hooks';
import { DataStore, type Transport } from '../src/services/dataStore';
import { COLLECTIONS, type EntityRow } from '../src/shared/collections';

function row(id: number, v = 1): EntityRow {
  const key = `task-bench-${id}`;
  return { c: 'tasks', id: key, p: id, v, d: { id: key, title: `مهمة اختبار ${id}`, status: 'TODO', version: v } };
}
function quantile(values: number[], p: number) {
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
}
async function measure(size: number, updates: number, repeats: number, operation: 'pull' | 'merge') {
  const initial = Array.from({ length: size }, (_, i) => row(i));
  const durations: number[] = [];
  for (let i = 0; i < repeats + 2; i++) {
    const batch = Array.from({ length: updates }, (_, j) => row(Math.floor(j * size / updates), 2));
    const transport: Transport = async <T>(url: string) => {
      if (url === '/api/v1/data') return { rev: 1, dbId: 'isolated-bench', collections: { tasks: initial } } as T;
      if (url.startsWith('/api/v1/data/changes')) return { rev: 2, dbId: 'isolated-bench', reset: false, changes: batch } as T;
      throw new Error(`Unexpected request: ${url}`);
    };
    const store = new DataStore(transport, false);
    await store.start('synthetic-user');
    try {
      const before = store.getSnapshot<any[]>(COLLECTIONS.tasks.storageKey, []);
      const start = performance.now();
      if (operation === 'pull') await store.pull();
      else store.mergeSearchRows(batch);
      const elapsed = performance.now() - start;
      const after = store.getSnapshot<any[]>(COLLECTIONS.tasks.storageKey, []);
      if (after.length !== size || after.filter(x => x.version === 2).length !== updates || before.some(x => x.version !== 1)) throw new Error('Result parity/immutability failed');
      if (i >= 2) durations.push(elapsed);
    } finally { store.stop(); }
  }
  return { operation, size, updates, repeats, p50Ms: quantile(durations, .5), p95Ms: quantile(durations, .95), samplesMs: durations };
}
for (const operation of ['pull', 'merge'] as const) {
  for (const [size, updates] of [[1000, 1], [5000, 100], [10000, 500], [30000, 1000]]) {
    console.log(JSON.stringify(await measure(size, updates, 9, operation)));
  }
}
