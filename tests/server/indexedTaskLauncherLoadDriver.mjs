import assert from 'node:assert/strict';
import { parentPort, workerData } from 'node:worker_threads';

const { baselineUrl, candidateUrl, scopeId, actors, queries, writer, rounds } = workerData;
for (const endpoint of [baselineUrl, candidateUrl]) {
  const url = new URL(endpoint);
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(url.port);
}
const headers = { 'X-NRCS-Client': 'web', 'Content-Type': 'application/json' };
const searchPath = '/api/v1/data/task-launcher-search';

function distribution(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = p => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(1));
  return { n: sorted.length, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) };
}

async function search(url, actor, query) {
  const start = performance.now();
  const path = url === candidateUrl ? 'indexed' : 'incumbent';
  try {
    const res = await fetch(url + searchPath, {
      method: 'POST', headers: { ...headers, Cookie: actor.cookie },
      body: JSON.stringify({ query, scope: { userId: actor.id, dbId: scopeId } }),
    });
    const body = await res.json();
    return { status: res.status, hits: body.hits, ms: performance.now() - start };
  } catch (cause) {
    throw new Error(`The ${path} HTTP search could not be measured`, { cause });
  }
}

async function save(phase, index, url = candidateUrl) {
  const id = 'search-save-' + phase + '-' + index;
  const start = performance.now();
  const res = await fetch(url + '/api/v1/data/sync', {
    method: 'POST', headers: { ...headers, Cookie: writer },
    body: JSON.stringify({ ops: [{ c: 'tasks', id, op: 'upsert',
      d: { id, title: 'تكليف اختبار الحفظ', stationId: 'gaza', status: 'TODO', priority: 'NORMAL' },
    }] }),
  });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.results[0].ok, true);
  return performance.now() - start;
}

const warmUpStart = performance.now();
const references = await Promise.all(queries.map(async (query, kind) => {
  const results = [];
  for (const actor of actors) {
    const result = await search(baselineUrl, actor, query);
    assert.equal(result.status, 200);
    assert.equal(result.hits.length > 0, kind < 2);
    results.push(result.hits);
  }
  return results;
}));
const prime = await search(candidateUrl, actors[0], queries[1]);
assert.equal(prime.status, 200);
assert.deepEqual(prime.hits, references[1][0]);
await save('prime', 0);
const measuredStart = performance.now();

const saveOnly = [];
const trial = () => ({ reads: [], writes: [], matched: 0, wrong: 0, unavailable: 0 });
const baseline = trial();
const candidate = trial();

async function mixedRound(sample, phase, url, round) {
  const queryIndex = round % queries.length;
  await Promise.all([
    ...actors.map(async (actor, i) => {
      const result = await search(url, actor, queries[queryIndex]);
      sample.reads.push(result.ms);
      if (result.status !== 200) sample.unavailable++;
      else if (JSON.stringify(result.hits) !== JSON.stringify(references[queryIndex][i])) sample.wrong++;
      else sample.matched++;
    }),
    save(phase, round, url).then(ms => { sample.writes.push(ms); }),
  ]);
}

// Interleave controls and alternate load order to account for thermal, CPU and
// background-task drift during the same fixture run.
for (let round = 0; round < rounds; round++) {
  saveOnly.push(await save('save-only', round));
  const compareBaseline = () => mixedRound(baseline, 'incumbent', baselineUrl, round);
  const compareCandidate = () => mixedRound(candidate, 'indexed', candidateUrl, round);
  if (round % 2 === 0) {
    await compareBaseline();
    await compareCandidate();
  } else {
    await compareCandidate();
    await compareBaseline();
  }
}
function summarize({ reads, writes, ...counts }) {
  return { search: distribution(reads), save: distribution(writes), ...counts };
}
parentPort.postMessage({
  baseline: summarize(baseline),
  candidate: summarize(candidate),
  control: distribution(saveOnly),
  warmUpMs: Math.round(measuredStart - warmUpStart),
  measuredMs: Math.round(performance.now() - measuredStart),
  sample: { firstRare: references[1][0][0], thirdCommon: references[0][2] },
});
