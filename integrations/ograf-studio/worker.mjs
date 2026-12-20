// Dedicated Linux worker, outside the web app. Run as the unprivileged
// queue owner against a rootless Docker service, one consumer per directory.
import { spawn } from 'node:child_process';
import { readFile, writeFile, rename, unlink, lstat, readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
const build = '218385a1d9d8c59ca439fb5941b490b224991cc3';
const image = 'mcr.microsoft.com/playwright@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579';
const [queue, stage] = process.argv.slice(2);
if (!queue || !stage || !isAbsolute(queue) || !isAbsolute(stage) || stage.includes(',') || queue.startsWith(stage) ||
    (await readFile(join(stage, 'revision'), 'utf8')).trim() !== build) {
  throw Error('Expected a private queue and a separate pinned worker stage');
}
function render(source, lease) {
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
    const check = setInterval(async () => {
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
      clearInterval(check);
      if (stopped || code !== 0) return reject(Error('Renderer failed'));
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Error('Invalid receipt')); }
    });
    child.stdin.on('error', stop);
    child.stdin.end(source);
  });
}
do {
  for (const file of await readdir(queue)) {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.(ogs|result|new|tmp)$/.test(file)) continue;
    const path = join(queue, file);
    const stat = await lstat(path).catch(() => null);
    if (!stat?.isFile()) continue;
    const age = Date.now() - stat.mtimeMs;
    if (age > 180000) { await unlink(path).catch(() => {}); continue; }
    if (!file.endsWith('.ogs') || stat.size > 1048576) continue;
    const base = path.slice(0, -4);
    if (await lstat(base + '.result').catch(() => null)) continue;
    const lease = file.slice(0, -4);
    let output = {};
    if (age < 20000) {
      try { output = await render(await readFile(path), lease); }
      catch { console.warn('Certification failed for lease', lease); }
    }
    if (!await lstat(path).catch(() => null)) continue;
    await writeFile(base + '.tmp', JSON.stringify({ ...output, lease, build }), { mode: 0o600, flag: 'wx' });
    await rename(base + '.tmp', base + '.result');
  }
  if (!process.argv.includes('--once')) await wait(300);
} while (!process.argv.includes('--once'));
