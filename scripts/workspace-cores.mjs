import assert from 'node:assert/strict';

// lscpu -p=CPU,CORE,SOCKET. Keep the fixture core's SMT siblings out of
// the Chromium/Playwright pool, even for non-contiguous cpusets.
export function planCores(cpu, allowed) {
  const topology = new Map();
  for (const row of cpu.trim().split(/\r?\n/)) {
    if (row.startsWith('#')) continue;
    assert.match(row, /^\d+,\d+,\d+$/, 'Missing CPU topology');
    const [id, core, socket] = row.split(',');
    assert.ok(!topology.has(id), 'Duplicate logical CPU');
    topology.set(id, socket + ':' + core);
  }
  assert.ok(allowed.length >= 4 && new Set(allowed).size === allowed.length,
    'At least four distinct logical CPUs required');
  const ids = [...allowed].sort((a,b) => Number(a) - Number(b));
  for (const id of ids) assert.ok(topology.has(id), 'Unknown logical CPU');
  const serverCpu = ids[0];
  const onServerCore = id => topology.get(id) === topology.get(serverCpu);
  const reservedCpus = ids.filter(onServerCore);
  const browser = ids.filter(id => !onServerCore(id));
  assert.ok(browser.length >= 2, 'Insufficient CPUs outside the server core');
  return { serverCpu, reservedCpus, browserCpus: browser.join(',') };
}

export function verifyCorePlan({ cpu, allowed, serverCpu, reservedCpus, browserCpus }) {
  assert.deepEqual({ serverCpu, reservedCpus, browserCpus }, planCores(cpu, allowed));
}

export function verifyCapacity(host) {
  verifyCorePlan(host);
  assert.equal(host.arch,'arm64');
  assert.equal(host.platform,'linux');
  const allowed = new Set(host.allowed);
  const cores = new Set(host.cpu.split(/\r?\n/).filter(row => allowed.has(row.split(',')[0]))
    .map(row => row.slice(row.indexOf(',') + 1)));
  assert.equal(cores.size,4,'Distributed workspace measurements require four exposed cores');
  assert.equal(allowed.size,cores.size,'Do not benchmark on SMT siblings');
  return cores.size;
}
