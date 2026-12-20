import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { projectOgrafEditorialFields } from '../../../src/shared/ografEditorialFields.ts';
import { certifyFrozenGraphicsCandidate } from '../../../src/server/graphicsCertificationTransfer.ts';

const [resultPath, inputPath, build] = process.argv.slice(2);
assert.ok((await stat(resultPath)).size <= 45 * 1024 * 1024, 'oversized worker receipt');
assert.ok((await stat(inputPath)).size <= 1024 * 1024, 'oversized frozen source');
const worker = JSON.parse(await readFile(resultPath, 'utf8'));
const sourceBytes = await readFile(inputPath);
const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(sourceBytes);
const sha256 = createHash('sha256').update(sourceBytes).digest('hex');
const id = '81e75872-d121-4502-b05d-e4d420a67250';
const lease = 'c862da75-7d34-4d85-9278-06c670cc4163';
const { evidence } = await certifyFrozenGraphicsCandidate({ id, revision: 1, source, sha256 }, lease, build, async job => {
  // The controlled CI subprocess has already exited successfully; files are only
  // synthetic worker output. No browser-facing code can author this binding.
  assert.deepEqual(job.projectBytes, sourceBytes);
  assert.deepEqual(worker.checks, ['project', 'manifest', 'package', 'module', 'lifecycle']);
  assert.equal(typeof worker.packageBase64, 'string');
  const packageBytes = Buffer.from(worker.packageBase64, 'base64');
  assert.equal(packageBytes.toString('base64'), worker.packageBase64);
  assert.equal(packageBytes.length, worker.packageBytes);
  return { packageBytes, result: {
    candidateId: job.candidateId, revision: job.revision, lease: job.lease, build: job.build,
    sourceSha256: worker.projectSha256, packageSha256: worker.packageSha256,
    ...(worker.manifestSchema === undefined ? {} : { editorialFields: projectOgrafEditorialFields(worker.manifestSchema.schema) }),
    checks: { semantics: 'pass', manifest: 'pass', archive: 'pass', module: 'pass', lifecycle: 'pass' },
  }};
});
if (worker.manifestSchema !== undefined) {
  assert.deepEqual(evidence.editorialFields, projectOgrafEditorialFields(worker.manifestSchema.schema));
}
if (process.argv.includes('--assert-synthetic-editorial-fields')) {
  assert.deepEqual(evidence.editorialFields, [
    { key: 'guest', label: 'اسم الضيف', minLength: 1, maxLength: 65, required: true },
  ]);
}
console.log(JSON.stringify({ packageBytes: evidence.packageSize, checks: worker.checks }));
