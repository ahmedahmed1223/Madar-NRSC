import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';

// There is one outstanding save per writer. Observe the client transport
// boundary without changing its fetch order, connection pool, or timing.
let sentAt;
channel('undici:client:sendHeaders').subscribe(({request}) => {
  if (request.method === 'POST' && request.path === '/api/v1/data/sync') sentAt = performance.now();
});
import { parentPort, workerData } from 'node:worker_threads';

// The optional second trial uses its own event loop and HTTP connection pool.
// Only the writer identity crosses this boundary. The original trial is unchanged.
if (workerData?.independentSearchWriter && parentPort) {
  const { url, writer } = workerData;
  const endpoint = new URL(url);
  assert.equal(endpoint.hostname, '127.0.0.1');
  assert.equal(endpoint.protocol, 'http:');
  assert.ok(endpoint.port);
  parentPort.on('message', async ({ phase, round }) => {
    const result = await timedSave(url, writer, phase, round);
    parentPort.postMessage(result);
  });
}

export async function timedSave(url, writer, phase, index) {
  const id = 'search-save-' + phase + '-' + index;
  const start = performance.now();
  const res = await fetch(url + '/api/v1/data/sync', {
    method: 'POST', headers: { 'X-NRCS-Client': 'web', 'Content-Type': 'application/json', Cookie: writer },
    body: JSON.stringify({ ops: [{ c: 'tasks', id, op: 'upsert',
      d: { id, title: 'تكليف اختبار الحفظ', stationId: 'gaza', status: 'TODO', priority: 'NORMAL' },
    }] }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, 'Save rejected in ' + phase + ' at round ' + index + ' (HTTP ' + res.status + ', ' + (body.code || 'unknown') + ')');
  assert.equal(body.results[0].ok, true);
  const end = performance.now();
  assert.ok(sentAt >= start && sentAt <= end, 'Expected a matching save dispatch');
  return { phase, round:index, start, sentAt, end };
}
