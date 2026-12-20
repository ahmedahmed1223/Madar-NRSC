import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  prepareGraphicsCertification,
  acceptGraphicsCertificationResult,
} from '../../src/server/graphicsCertificationTransfer';

const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const source = '{"name":"عنوان تجريبي"}\n';
const snapshot = {
  id: '81e75872-d121-4502-b05d-e4d420a67250',
  revision: 2,
  source,
  sha256: sha256(source),
};
const checks = {
  semantics: 'pass',
  manifest: 'pass',
  archive: 'pass',
  module: 'pass',
  lifecycle: 'pass',
};
const packageBytes = new Uint8Array([80, 75, 3, 4, 17]);
const lease = 'c862da75-7d34-4d85-9278-06c670cc4163';
const build = '218385a1d9d8c59ca439fb5941b490b224991cc3';

it('hands the worker only unchanged bytes and a pinned job identity', () => {
  const input = prepareGraphicsCertification(snapshot, lease, build);
  expect(Object.keys(input).sort()).toEqual(['build', 'candidateId', 'lease', 'projectBytes', 'revision', 'sourceSha256']);
  expect(Buffer.from(input.projectBytes).toString('utf8')).toBe(source);
  expect(() => prepareGraphicsCertification({ ...snapshot, source: source.trim() }, lease, build)).toThrow();
});

it('binds technical evidence to one worker lease, tool build and unchanged output', () => {
  const input = prepareGraphicsCertification(snapshot, lease, build);
  const result = {
    build, candidateId: snapshot.id, lease, revision: 2, sourceSha256: snapshot.sha256,
    packageSha256: sha256(packageBytes), checks,
  };
  const evidence = acceptGraphicsCertificationResult(input, result, packageBytes);
  expect(evidence).toEqual({ build, candidateId: snapshot.id, revision: 2, sourceSha256: snapshot.sha256,
    packageSha256: sha256(packageBytes), packageSize: packageBytes.length });
  for (const changed of [
    { ...result, lease: '009ccd88-d9e0-44ff-ad91-ce6d65fa21c6' }, { ...result, revision: 1 },
    { ...result, sourceSha256: sha256('different') }, { ...result, build: 'a'.repeat(40) },
    { ...result, checks: { ...checks, lifecycle: 'fail' } }, { ...result, approved: true },
  ]) expect(() => acceptGraphicsCertificationResult(input, changed, packageBytes)).toThrow();
  expect(() => acceptGraphicsCertificationResult(input, result, new Uint8Array([80, 75, 3, 4, 18]))).toThrow();
});
