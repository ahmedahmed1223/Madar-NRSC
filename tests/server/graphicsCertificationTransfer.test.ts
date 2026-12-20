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

it('returns evidence from the assigned worker and refuses failure, deadline and late responses', async () => {
  const { certifyFrozenGraphicsCandidate } = await import('../../src/server/graphicsCertificationTransfer');
  const result = {
    build, candidateId: snapshot.id, lease, revision: 2, sourceSha256: snapshot.sha256,
    packageSha256: sha256(packageBytes), checks,
  };
  const certified = await certifyFrozenGraphicsCandidate(snapshot, lease, build, async (job, signal) => {
    expect(job.projectBytes.toString('utf8')).toBe(source);
    expect(signal.aborted).toBe(false);
    return { result, packageBytes };
  }, 1000);
  expect(certified.evidence.packageSha256).toBe(sha256(packageBytes));
  expect(certified.packageBytes).toEqual(packageBytes);
  await expect(certifyFrozenGraphicsCandidate(snapshot, lease, build, async () => {
    throw new Error('Renderer stopped');
  }, 1000)).rejects.toThrow('Renderer stopped');
  let didAbort = false;
  await expect(certifyFrozenGraphicsCandidate(snapshot, lease, build, (_job, signal) =>
    new Promise(resolve => signal.addEventListener('abort', () => {
      didAbort = true;
      resolve({ result, packageBytes });
    }, { once: true })), 15)).rejects.toThrow('Certification worker deadline exceeded');
  expect(didAbort).toBe(true);
});

it('binds a bounded text-only form to the successful frozen package and excludes untrusted controls', async () => {
  const { projectOgrafEditorialFields } = await import('../../src/shared/ografEditorialFields');
  const input = prepareGraphicsCertification(snapshot, lease, build);
  const fields = projectOgrafEditorialFields({ type: 'object', properties: {
    guest: { type: 'string', title: 'اسم الضيف', minLength: 1, maxLength: 65, default: 'لا تنشر القيمة الافتراضية' },
    place: { type: 'string', title: 'الموقع' },
  }, required: ['guest'] });
  expect(fields).toEqual([
    { key: 'guest', label: 'اسم الضيف', minLength: 1, maxLength: 65, required: true },
    { key: 'place', label: 'الموقع', minLength: 0, maxLength: 250, required: false },
  ]);
  expect(projectOgrafEditorialFields(undefined)).toEqual([]);
  for (const invalid of [
    { type: 'string' }, { type: 'object', properties: { clip: { type: 'string', format: 'uri', title: 'رابط' } } },
    { type: 'object', required: ['missing'], properties: {} },
    { type: 'object', properties: { guest: { type: 'string', pattern: '[a-z]', title: 'اسم' } } },
    JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string","title":"name"}}}'),
  ]) expect(projectOgrafEditorialFields(invalid)).toBeNull();
  const result = { build, candidateId: snapshot.id, lease, revision: 2, sourceSha256: snapshot.sha256,
    packageSha256: sha256(packageBytes), checks, editorialFields: fields };
  expect(acceptGraphicsCertificationResult(input, result, packageBytes).editorialFields).toEqual(fields);
  expect(() => acceptGraphicsCertificationResult(input, { ...result, editorialFields: [fields![0], fields![0]] }, packageBytes)).toThrow();
  expect(() => acceptGraphicsCertificationResult(input, { ...result, editorialFields: [{ ...fields![0], src: 'https://example.test' }] }, packageBytes)).toThrow();
  expect(() => acceptGraphicsCertificationResult(input, { ...result, revision: 1 }, packageBytes)).toThrow();
});
