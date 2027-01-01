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
