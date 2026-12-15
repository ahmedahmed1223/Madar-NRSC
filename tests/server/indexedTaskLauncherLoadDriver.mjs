import { timedSave } from './indexedTaskLauncherWriter.mjs';
import { once } from 'node:events';
import { Agent, request } from 'node:http';
import assert from 'node:assert/strict';
import { parentPort, workerData, Worker } from 'node:worker_threads';

const { baselineUrl, candidateUrl, scopeId, actors, queries, writer, rounds } = workerData;
for (const endpoint of [baselineUrl, candidateUrl]) {
  const url = new URL(endpoint);
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(url.port);
}
const headers = { 'X-NRCS-Client': 'web', 'Content-Type': 'application/json' };
const searchPath = '/api/v1/data/task-launcher-search';
// Each account owns a persistent HTTP connection, independent of the writer's
// fetch pool. Keep the same driver, invocation order and wall-clock save timer.
const transports = new Map(actors.map(actor => [actor.id, new Agent({keepAlive: true, maxSockets: 1})]));
const ports = new Map([baselineUrl, candidateUrl].map(endpoint => [endpoint, Number(new URL(endpoint).port)]));

function sendSearch(url, actor, query, dispatched) {
  const body = JSON.stringify({ query, scope: { userId: actor.id, dbId: scopeId } });
  const auth = { ...headers, Cookie: actor.cookie };
  if (process.env.MADAR_SEARCH_SHARED_FETCH === '1') {
    const response = fetch(url + searchPath, { method: 'POST', headers: auth, body });
    dispatched?.();
    return response
      .then(async response => ({status: response.status, hits: (await response.json()).hits}));
  }
  return new Promise((resolve, reject) => {
    const outgoing = request({
      hostname: '127.0.0.1', port: ports.get(url), path: searchPath, method: 'POST', agent: transports.get(actor.id),
      headers: { ...auth, 'Content-Length': Buffer.byteLength(body) },
    }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('error', reject);
      response.on('data', chunk => { text += chunk; });
      response.once('end', () => {
        try { resolve({status: response.statusCode, hits: JSON.parse(text).hits}); }
        catch (error) { reject(error); }
      });
    });
    outgoing.on('error', reject);
    if (dispatched) outgoing.once('finish', dispatched);
    outgoing.end(body);
  });
}

function distribution(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = p => sorted[Math.ceil(sorted.length * p) - 1];
  return { n: sorted.length, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) };
}

async function search(url, actor, query, dispatched) {
  const start = performance.now();
  const path = url === candidateUrl ? 'indexed' : 'incumbent';
  try {
    const result = await sendSearch(url, actor, query, dispatched);
    return { ...result, ms: performance.now() - start };
  } catch (cause) {
    throw new Error(`The ${path} HTTP search could not be measured`, { cause });
  }
}

const stamps = [];
async function save(phase, index, url = candidateUrl) {
  const stamp = await timedSave(url, writer, phase, index);
  stamps.push(stamp);
  return stamp.end - stamp.start;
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
// As for the canonical path, establish every account's connection before
// measuring. No connection state supplies a result, role or identity.
await Promise.all(actors.map(async (actor, index) => {
  const prime = await search(candidateUrl, actor, queries[1]);
  assert.equal(prime.status, 200);
  assert.deepEqual(prime.hits, references[1][index]);
}));
await save('prime', 0);
const measuredStart = performance.now();

const saveOnly = [];
const trial = () => ({ reads: [], writes: [], dispatch: [], matched: 0, wrong: 0, unavailable: 0 });
const baseline = trial();
const candidate = trial();

async function mixedRound(sample, phase, url, round) {
  const queryIndex = round % queries.length;
  // Writer-last means *sent*, not waiting in another actor's socket queue.
  // Fire the save synchronously on the last HTTP upload, without waiting for
  // any response. The server independently verifies concurrent HTTP readers.
  const started = performance.now();
  const write = Promise.withResolvers();
  let remaining = actors.length;
  function dispatched() {
    if (--remaining !== 0) return;
    sample.dispatch.push(performance.now() - started);
    save(phase, round, url).then(ms => { sample.writes.push(ms); write.resolve(); }, write.reject);
  }
  await Promise.all([
    ...actors.map(async (actor, i) => {
      const result = await search(url, actor, queries[queryIndex], dispatched);
      sample.reads.push(result.ms);
      if (result.status !== 200) sample.unavailable++;
      else if (JSON.stringify(result.hits) !== JSON.stringify(references[queryIndex][i])) sample.wrong++;
      else sample.matched++;
    }),
    write.promise,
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
function summarize({ reads, writes, dispatch, ...counts }) {
  return { search: distribution(reads), save: distribution(writes), burstDispatch: distribution(dispatch), ...counts };
}
const measuredMs = Math.round(performance.now() - measuredStart);
// Diagnostic only. Keep all 60 original writer-last rounds and their strict
// thresholds. Alternate controls and rotate the independent writer's arrival.
async function separateWriter() {
  const client = new Worker(new URL('./indexedTaskLauncherWriter.mjs', import.meta.url), {
    workerData: { independentSearchWriter: true, url: candidateUrl, writer },
  });
  async function write(phase, round) {
    const pending = once(client, 'message');
    client.postMessage({phase, round});
    const [stamp] = await pending;
    stamps.push(stamp);
    return stamp.end - stamp.start;
  }
  const byPosition = [[], [], []];
  const controls = [];
  const reads = [];
  try {
    await write('separate-prime', 0);
    for (let round = 0; round < rounds; round++) {
      const position = round % 3;
      const kind = Math.floor(round / 3) % queries.length;
      const control = async () => controls.push(await write('separate-control', round));
      if (round % 2 === 0) await control();
      const pending = [];
      for (let i = 0; i <= actors.length; i++) {
        if (i === position * actors.length / 2) {
          pending.push(write('separate-mixed', round).then(ms => byPosition[position].push(ms)));
        }
        if (i < actors.length) pending.push(search(candidateUrl, actors[i], queries[kind]).then(result => {
          assert.equal(result.status, 200);
          assert.deepEqual(result.hits, references[kind][i]);
          reads.push(result.ms);
        }));
      }
      await Promise.all(pending);
      if (round % 2 !== 0) await control();
    }
    return {control: distribution(controls), saves: distribution(byPosition.flat()),
      firstMiddleLast: byPosition.map(distribution), search: distribution(reads)};
  } finally {
    await client.terminate();
  }
}
const independent = await separateWriter();
for (const transport of transports.values()) transport.destroy();
parentPort.postMessage({
  independent,
  stamps,
  baseline: summarize(baseline),
  candidate: summarize(candidate),
  control: distribution(saveOnly),
  warmUpMs: Math.round(measuredStart - warmUpStart),
  measuredMs,
  sample: { firstRare: references[1][0][0], thirdCommon: references[0][2] },
});
