import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const directory = path.resolve('dist/assets');
const limits = { chunkBytes: 650_000, chunkGzipBytes: 190_000, totalGzipBytes: 2_500_000 };
const chunks = await Promise.all((await readdir(directory)).filter(name => name.endsWith('.js')).map(async name => {
  const source = await readFile(path.join(directory, name));
  return { name, bytes: source.length, gzipBytes: gzipSync(source).length };
}));
if (!chunks.length) throw new Error('Build client assets before checking budgets');
const totalGzipBytes = chunks.reduce((total, item) => total + item.gzipBytes, 0);
const failures = chunks.filter(item => item.bytes > limits.chunkBytes || item.gzipBytes > limits.chunkGzipBytes).map(item => item.name);
if (totalGzipBytes > limits.totalGzipBytes) failures.push('total gzip budget');
await mkdir('test-results/performance', { recursive: true });
await writeFile('test-results/performance/bundle-budget.json', JSON.stringify({ limits, totalGzipBytes, chunks, failures }, null, 2));
console.log(`${chunks.length} chunks; total gzip ${(totalGzipBytes / 1024).toFixed(1)} KiB; largest chunk ${(Math.max(...chunks.map(item => item.gzipBytes)) / 1024).toFixed(1)} KiB gzip`);
if (failures.length) throw new Error(`Bundle budget exceeded: ${failures.join(', ')}`);
