import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ografEditorialFieldsSchema } from '../shared/ografEditorialFields.ts';

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const identity = z.strictObject({
  candidateId: z.uuid(),
  lease: z.uuid(),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  build: z.string().regex(/^[a-f0-9]{40}$/),
  sourceSha256: sha,
});
const resultSchema = identity.extend({
  packageSha256: sha,
  editorialFields: ografEditorialFieldsSchema.nullable().optional(),
  checks: z.strictObject({
    semantics: z.literal('pass'),
    manifest: z.literal('pass'),
    archive: z.literal('pass'),
    module: z.literal('pass'),
    lifecycle: z.literal('pass'),
  }),
});
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const maxProjectBytes = 1024 * 1024;
const maxPackageBytes = 32 * 1024 * 1024;

export function prepareGraphicsCertification(
  candidate: Readonly<{ id: string; revision: number; source: string; sha256: string }>,
  lease: string,
  build: string,
) {
  const key = identity.parse({
    candidateId: candidate.id, lease, build, revision: candidate.revision, sourceSha256: candidate.sha256,
  });
  const size = Buffer.byteLength(candidate.source, 'utf8');
  if (size < 1 || size > maxProjectBytes) throw new Error('Invalid frozen graphics project size');
  const projectBytes = Buffer.from(candidate.source, 'utf8');
  if (digest(projectBytes) !== key.sourceSha256) throw new Error('Frozen graphics project bytes changed');
  return { ...key, projectBytes };
}

// Internal control-plane check only; never call from a browser-facing route.
// The caller must obtain the result and package from the trusted isolated worker,
// validate the archive with the upstream certification pipeline, and enforce
// single-use of the active lease in its transaction before persisting evidence.
export function acceptGraphicsCertificationResult(
  input: ReturnType<typeof prepareGraphicsCertification>, rawResult: unknown, packageBytes: Uint8Array,
) {
  const result = resultSchema.parse(rawResult);
  if (result.candidateId !== input.candidateId || result.lease !== input.lease ||
      result.build !== input.build || result.revision !== input.revision ||
      result.sourceSha256 !== input.sourceSha256) throw new Error('Certification result belongs to a different job');
  if (packageBytes.byteLength === 0 || packageBytes.byteLength > maxPackageBytes ||
      digest(packageBytes) !== result.packageSha256) throw new Error('Certification package differs from worker output');
  // Technical evidence is not editorial approval and has no reuse status.
  return {
    build: result.build, candidateId: result.candidateId, revision: result.revision,
    sourceSha256: result.sourceSha256, packageSha256: result.packageSha256, packageSize: packageBytes.byteLength,
    ...(result.editorialFields === undefined ? {} : { editorialFields: result.editorialFields }),
  };
}

type CertificationJob = ReturnType<typeof prepareGraphicsCertification>;
type IsolatedCertificationRunner = (job: CertificationJob, signal: AbortSignal) => Promise<{
  result: unknown; packageBytes: Uint8Array;
}>;

// Internal orchestration. Only an administrator-controlled runner implementing
// process isolation may be supplied; cancellation must tear down its process.
export async function certifyFrozenGraphicsCandidate(
  candidate: Parameters<typeof prepareGraphicsCertification>[0], lease: string, pinnedBuild: string,
  runIsolated: IsolatedCertificationRunner, timeoutMs = 120_000,
) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new Error('Invalid certification deadline');
  }
  const job = prepareGraphicsCertification(candidate, lease, pinnedBuild);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const error = new Error('Certification worker deadline exceeded');
        reject(error);
        controller.abort(error);
      }, timeoutMs);
    });
    const output = await Promise.race([
      deadline,
      Promise.resolve().then(() => runIsolated({ ...job, projectBytes: Buffer.from(job.projectBytes) }, controller.signal)),
    ]);
    controller.signal.throwIfAborted();
    if (!(output.packageBytes instanceof Uint8Array) || output.packageBytes.byteLength > maxPackageBytes) {
      throw new Error('Invalid certification output size');
    }
    const packageBytes = new Uint8Array(output.packageBytes);
    const evidence = acceptGraphicsCertificationResult(job, output.result, packageBytes);
    return { packageBytes, evidence };
  } finally {
    clearTimeout(timer);
  }
}
