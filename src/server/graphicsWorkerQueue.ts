import { access, lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { projectOgrafEditorialFields } from '../shared/ografEditorialFields';
import type { prepareGraphicsCertification } from './graphicsCertificationTransfer';

export const graphicsWorkerBuild = '218385a1d9d8c59ca439fb5941b490b224991cc3';
const checks = z.tuple([z.literal('project'), z.literal('manifest'), z.literal('package'), z.literal('module'), z.literal('lifecycle')]);
const output = z.object({
  checks, packageBytes: z.number().int().positive().max(32 * 1024 * 1024),
  packageBase64: z.string(), packageSha256: z.string(), projectSha256: z.string(),
  manifestSchema: z.object({ schema: z.unknown() }).optional(),
});
type Job = ReturnType<typeof prepareGraphicsCertification>;

// Only a consumer that passed its isolated start-up probe writes this heartbeat.
// A configured path alone is not evidence that the renderer can accept work.
export async function graphicsWorkerStatus(directory?: string): Promise<'unconfigured' | 'offline' | 'ready'> {
  if (!directory) return 'unconfigured';
  try {
    const dir = await lstat(directory);
    if (!dir.isDirectory() || (process.platform !== 'win32' &&
        (dir.uid !== process.getuid?.() || (dir.mode & 0o777) !== 0o700))) return 'offline';
    await access(directory, constants.R_OK | constants.W_OK | constants.X_OK);
    const path = join(directory, '.ograf-ready');
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size !== graphicsWorkerBuild.length ||
        (process.platform !== 'win32' && (stat.uid !== dir.uid || (stat.mode & 0o077)))) return 'offline';
    const age = Date.now() - stat.mtimeMs;
    return age >= -5000 && age <= 30000 && await readFile(path, 'utf8') === graphicsWorkerBuild
      ? 'ready' : 'offline';
  } catch { return 'offline'; }
}

// A private shared volume is the only transport. The application has no access
// to Docker, and the disposable browser has no access to the volume or network.
export function graphicsWorkerQueue(directory: string) {
  return async (job: Job, signal: AbortSignal) => {
    if (!z.uuid().safeParse(job.lease).success || job.build !== graphicsWorkerBuild) throw Error('Invalid graphics lease');
    const base = join(directory, job.lease);
    const source = base + '.ogs';
    const resultPath = base + '.result';
    signal.throwIfAborted();
    try {
      await writeFile(base + '.new', job.projectBytes, { flag: 'wx', mode: 0o600, signal });
      await rename(base + '.new', source);
      for (;;) {
        await sleep(250, undefined, { signal });
        const stat = await lstat(resultPath).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (!stat) continue;
        if (!stat.isFile() || stat.size > 45 * 1024 * 1024) throw Error('Invalid worker receipt');
        const raw = JSON.parse(await readFile(resultPath, { encoding: 'utf8', signal }));
        if (raw?.lease !== job.lease || raw?.build !== job.build) throw Error('Stale graphics worker');
        const worker = output.parse(raw);
        const packageBytes = Buffer.from(worker.packageBase64, 'base64');
        if (packageBytes.length !== worker.packageBytes || packageBytes.toString('base64') !== worker.packageBase64) {
          throw Error('Invalid worker output');
        }
        return { packageBytes, result: {
          candidateId: job.candidateId, revision: job.revision, lease: job.lease, build: job.build,
          sourceSha256: worker.projectSha256, packageSha256: worker.packageSha256,
          ...(worker.manifestSchema === undefined ? {} : { editorialFields: projectOgrafEditorialFields(worker.manifestSchema.schema) }),
          checks: { semantics: 'pass', manifest: 'pass', archive: 'pass', module: 'pass', lifecycle: 'pass' },
        } };
      }
    } finally {
      await Promise.allSettled([source, resultPath, base + '.new'].map(file => unlink(file)));
    }
  };
}
