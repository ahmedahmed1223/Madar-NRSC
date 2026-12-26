// Dedicated Linux worker, outside the web app. Run as the unprivileged
// queue owner against a rootless Docker service, one consumer per directory.
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { readFile, writeFile, rename, unlink, lstat, readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { openBroker } from './isolated-channel.mjs';
import { clearAbandonedQueueFiles } from './queue-cleanup.mjs';
const build = '218385a1d9d8c59ca439fb5941b490b224991cc3';
const image = 'mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199';
const [queue, stage] = process.argv.slice(2);
if (!queue || !stage || !isAbsolute(queue) || !isAbsolute(stage) || stage.includes(',') || queue.startsWith(stage) ||
    (await readFile(join(stage, 'revision'), 'utf8')).trim() !== build) {
  throw Error('Expected a private queue and a separate pinned worker stage');
}
const once = process.argv.includes('--once');
const channel = process.argv.includes('--channel') ? await openBroker('/channel/renderer.sock') : undefined;
const queueInfo = await lstat(queue);
if (!queueInfo.isDirectory() || queueInfo.uid !== process.getuid() || (queueInfo.mode & 0o777) !== 0o700) {
  throw Error('Expected an owner-only 0700 queue directory');
}
function render(source, lease, probe = false) {
  if (channel) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 95000);
    const check = !probe && setInterval(async () => {
      if (!await lstat(join(queue, lease + '.ogs')).catch(() => null)) controller.abort();
    }, 1000);
    return channel.render(source, controller.signal).finally(() => {
      clearTimeout(timer);
      if (check) clearInterval(check);
    });
  }
  return new Promise((resolve, reject) => {
    const name = 'madar-ograf-' + lease;
    const child = spawn('docker', [
      'run', '--name', name, '--pull=never', '--rm', '--init', '-i', '--network', 'none', '--read-only',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '65534:65534', '--memory', '1536m',
      '--cpus', '2', '--pids-limit', '256', '--shm-size', '192m', '--tmpfs', '/tmp:rw,nosuid,nodev,size=256m',
      '--mount', 'type=bind,src=' + stage + ',dst=/stage,readonly', '-w', '/stage',
      '-e', 'HOME=/tmp', '-e', 'MADAR_REQUIRE_LOOPBACK_ONLY=1', image, 'node', 'run.mjs',
    ], { stdio: ['pipe', 'pipe', 'ignore'] });
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      child.kill();
      spawn('docker', ['rm', '-f', name], { stdio: 'ignore' }).on('error', () => {});
    };
    const timer = setTimeout(stop, 95000);
    const check = !probe && setInterval(async () => {
      if (!await lstat(join(queue, lease + '.ogs')).catch(() => null)) stop();
    }, 1000);
    let size = 0;
    const chunks = [];
    child.stdout.on('data', chunk => {
      if ((size += chunk.length) > 45 * 1024 * 1024) stop();
      else chunks.push(chunk);
    });
    child.once('error', reject);
    child.once('close', code => {
      clearTimeout(timer);
      if (check) clearInterval(check);
      if (stopped || code !== 0) return reject(Error('Renderer failed'));
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Error('Invalid receipt')); }
    });
    child.stdin.on('error', stop);
    child.stdin.end(source);
  });
}
async function heartbeat() {
  const tmp = join(queue, '.ograf-' + randomUUID());
  await writeFile(tmp, build, { mode: 0o600, flag: 'wx' });
  await rename(tmp, join(queue, '.ograf-ready'));
}
if (!once) {
  const sample = await readFile(join(stage, 'probe.ogs'));
  const receipt = await render(sample, randomUUID(), true);
  if (receipt.projectSha256 !== createHash('sha256').update(sample).digest('hex') ||
      receipt.checks?.join(',') !== 'project,manifest,package,module,lifecycle' ||
      !receipt.packageBytes || receipt.packageSha256 !== createHash('sha256').update(Buffer.from(receipt.packageBase64, 'base64')).digest('hex')) {
    throw Error('Isolated start-up probe failed');
  }
}
let nextHeartbeat = 0;
let nextCleanup = 0;
do {
  if (Date.now() >= nextCleanup) {
    await clearAbandonedQueueFiles(queue, queueInfo);
    nextCleanup = Date.now() + 30000;
  }
  if (!once && (!channel || channel.ready()) && Date.now() >= nextHeartbeat) {
    await heartbeat();
    nextHeartbeat = Date.now() + 5000;
  }
  for (const file of await readdir(queue)) {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.(ogs|result|new|tmp)$/.test(file)) continue;
    const path = join(queue, file);
    const stat = await lstat(path).catch(() => null);
    if (!stat?.isFile()) continue;
    const age = Date.now() - stat.mtimeMs;
    if (age > 180000) continue;
    if (!file.endsWith('.ogs') || stat.size > 1048576) continue;
    const base = path.slice(0, -4);
    if (await lstat(base + '.result').catch(() => null)) continue;
    if (await lstat(base + '.tmp').catch(() => null)) continue;
    const lease = file.slice(0, -4);
    let output = {};
    if (age < 20000) {
      if (!once) await unlink(join(queue, '.ograf-ready')).catch(() => {});
      try { output = await render(await readFile(path), lease); }
      catch { console.warn('Certification failed for lease', lease); }
      nextHeartbeat = 0;
    }
    if (!await lstat(path).catch(() => null)) continue;
    await writeFile(base + '.tmp', JSON.stringify({ ...output, lease, build }), { mode: 0o600, flag: 'wx' });
    await rename(base + '.tmp', base + '.result');
  }
  if (!once) await wait(300);
} while (!once);
