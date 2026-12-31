import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { aggregateGzipLimit, measureBundleClosure, evaluateBundleComparison } from './bundle-static-closure.mjs';

const directory = path.resolve('dist/assets');
const version = JSON.parse(await readFile('package.json', 'utf8')).version;
const limits = { chunkBytes: 650_000, chunkGzipBytes: 190_000, totalGzipBytes: aggregateGzipLimit(version) };
const chunks = await Promise.all((await readdir(directory)).filter(name => name.endsWith('.js')).map(async name => {
  const source = await readFile(path.join(directory, name));
  return { name, bytes: source.length, gzipBytes: gzipSync(source).length };
}));
if (!chunks.length) throw new Error('Build client assets before checking budgets');
const totalGzipBytes = chunks.reduce((total, item) => total + item.gzipBytes, 0);
const failures = chunks.filter(item => item.bytes > limits.chunkBytes || item.gzipBytes > limits.chunkGzipBytes).map(item => item.name);
if (totalGzipBytes > limits.totalGzipBytes) failures.push('total gzip budget');
// Optional, same-origin PDF tools are not part of the offline app shell.
// Track their full first-import cost including the text extraction worker.
const optionalPdf = await Promise.all((await readdir(directory)).filter(name => /^pdf(\.worker)?\.min-.*\.mjs$/.test(name)).map(async name => {
  const data = await readFile(path.join(directory, name));
  return { name, bytes: data.length, gzipBytes: gzipSync(data).length };
}));
const pdfGzip = optionalPdf.reduce((sum, entry) => sum + entry.gzipBytes, 0);
if (optionalPdf.length !== 2 || pdfGzip > 600_000) failures.push('optional PDF reader and worker');
console.log('Optional PDF reader + worker, first import only:', pdfGzip, 'compressed bytes');
const optionalVideo = await Promise.all((await readdir(directory)).filter(name => /^fixedVideo-.*\.mjs$/.test(name)).map(async name => {
  const data = await readFile(path.join(directory, name));
  return { name, bytes: data.length, gzipBytes: gzipSync(data).length };
}));
const manifest = JSON.parse(await readFile('dist/app-assets.json', 'utf8'));
if (optionalVideo.length !== 1 || optionalVideo[0].gzipBytes > 75_000 ||
    manifest.assets.includes('/assets/' + optionalVideo[0].name)) failures.push('optional local video encoder');
console.log('Optional video encoder, first export only:', optionalVideo[0]?.gzipBytes, 'compressed bytes');
const comparison = version === '10.10.0' ? evaluateBundleComparison(measureBundleClosure('dist')) : undefined;
if (comparison) failures.push(...comparison.failures);
await mkdir('test-results/performance', { recursive: true });
await writeFile('test-results/performance/bundle-budget.json', JSON.stringify({ limits, totalGzipBytes, chunks, optionalPdf, optionalVideo, comparison, failures }, null, 2));
console.log(`${chunks.length} chunks; total gzip ${(totalGzipBytes / 1024).toFixed(1)} KiB; largest chunk ${(Math.max(...chunks.map(item => item.gzipBytes)) / 1024).toFixed(1)} KiB gzip`);
if (failures.length) throw new Error(`Bundle budget exceeded: ${failures.join(', ')}`);
