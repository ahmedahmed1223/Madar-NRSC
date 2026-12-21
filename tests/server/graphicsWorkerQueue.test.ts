import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { graphicsWorkerBuild, graphicsWorkerQueue, graphicsWorkerStatus } from '../../src/server/graphicsWorkerQueue';
import { certifyFrozenGraphicsCandidate } from '../../src/server/graphicsCertificationTransfer';

let directory: string;
const sha = (b: string) => createHash('sha256').update(b).digest('hex');
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'madar-ograf-')); });
afterEach(() => rm(directory, { recursive: true, force: true }));
it('requires an active worker with a matching build in a private queue', async () => {
  const file = join(directory, '.ograf-ready');
  expect(await graphicsWorkerStatus()).toBe('unconfigured');
  expect(await graphicsWorkerStatus(directory)).toBe('offline');
  await writeFile(file, '0'.repeat(40), {mode: 0o600});
  expect(await graphicsWorkerStatus(directory)).toBe('offline');
  await writeFile(file, graphicsWorkerBuild);
  expect(await graphicsWorkerStatus(directory)).toBe('ready');
  const old = new Date(Date.now() - 60_000);
  await utimes(file, old, old);
  expect(await graphicsWorkerStatus(directory)).toBe('offline');
  await utimes(file, new Date(), new Date(Date.now() + 60_000));
  expect(await graphicsWorkerStatus(directory)).toBe('offline');
  if (process.platform !== 'win32') {
    await writeFile(file, graphicsWorkerBuild);
    await chmod(directory, 0o755);
    expect(await graphicsWorkerStatus(directory)).toBe('offline');
  }
});
function request(source: string, lease: string) {
  return certifyFrozenGraphicsCandidate({ id: randomUUID(), source, revision: 4, sha256: sha(source) },
    lease, graphicsWorkerBuild, graphicsWorkerQueue(directory));
}

it.each(['pass','stale','incomplete','source','package'])('checks isolated receipt %s and cleans up spool files', async variant => {
  const source = 'مادة اختبار';
  const lease = randomUUID();
  const reply = request(source, lease);
  const path = join(directory, lease);
  await expect.poll(async () => readdir(directory)).toContain(lease + '.ogs');
  expect(await readFile(path + '.ogs', 'utf8')).toBe(source);
  const checks = ['project', 'manifest', 'package', 'module', 'lifecycle'];
  await writeFile(path + '.tmp', JSON.stringify({
    lease: variant === 'stale' ? randomUUID() : lease, build: graphicsWorkerBuild,
    checks: variant === 'incomplete' ? checks.slice(0, 4) : checks,
    packageBytes: 3, packageBase64: Buffer.from('zip').toString('base64'),
    projectSha256: sha(variant === 'source' ? 'other' : source), packageSha256: sha(variant === 'package' ? 'wrong' : 'zip'),
  }));
  await rename(path + '.tmp', path + '.result');
  if (variant === 'pass') expect((await reply).evidence.revision).toBe(4);
  else await expect(reply).rejects.toThrow();
  expect(await readdir(directory)).toEqual([]);
});

it.runIf(process.env.MADAR_SYNTHETIC_OGRAF_STAGE)('certifies a synthetic project through the isolated container queue', async () => {
  const source = await readFile(process.env.MADAR_SYNTHETIC_OGRAF_SOURCE!, 'utf8');
  const lease = randomUUID();
  const reply = request(source, lease);
  await expect.poll(async () => readdir(directory)).toContain(lease + '.ogs');
  const [, result] = await Promise.all([
    promisify(execFile)(process.execPath, ['integrations/ograf-studio/worker.mjs', directory, process.env.MADAR_SYNTHETIC_OGRAF_STAGE!, '--once']),
    reply,
  ]);
  expect(result.evidence.sourceSha256).toBe(sha(source));
  expect(result.evidence.editorialFields?.[0].key).toBe('guest');
  expect(await readdir(directory)).toEqual([]);
}, 125_000);
