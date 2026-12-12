import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';

assert.equal(typeof process.send, 'function', 'The local diagnostic parent must provide IPC');
const [input] = await once(process, 'message');
assert.equal(input.rounds, 60);
assert.equal(input.actors.length, 50);

// The original load worker and its timing code run inside the separate
// process. The IPC wrapper does no HTTP or PostgreSQL work.
const cpuStart = process.cpuUsage();
const driver = new Worker(new URL('./indexedTaskLauncherLoadDriver.mjs', import.meta.url), { workerData: input });
try {
  const result = await new Promise((resolve, reject) => {
    driver.once('message', resolve);
    driver.once('error', reject);
    driver.once('exit', code => reject(new Error('Load worker exited without a diagnostic result: ' + code)));
  });
  const cpu = process.cpuUsage(cpuStart);
  const generatorProcessCpuMs = Math.round((cpu.user + cpu.system) / 1000);
  await new Promise((resolve, reject) => process.send(
    { ...result, generatorPid: process.pid, generatorProcessCpuMs },
    error => { if (error) reject(error); else resolve(); },
  ));
} finally {
  await driver.terminate();
  if (process.connected) process.disconnect();
}
