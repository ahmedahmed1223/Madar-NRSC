// Run from the project root with an extracted, trusted previous release as the first argument.
// Both database implementations operate exclusively on a new synthetic fixture.
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

if (!process.argv[2]) throw new Error('Pass the extracted previous release directory.');
const previous = path.resolve(process.argv[2]);
const candidate = process.cwd();
const version = async root => JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
const before = await version(previous);
const after = await version(candidate);
assert.notEqual(before, after);
const root = path.join(candidate, '.e2e-fixtures');
await mkdir(root, { recursive: true });
const run = await mkdtemp(path.join(root, 'sqlite-roundtrip-'));
const require = createRequire(import.meta.url);
async function compile(directory, label) {
  const outfile = path.join(run, label + '.cjs');
  await build({ entryPoints: [path.join(directory, 'src/server/db.ts')], bundle: true, platform: 'node', packages: 'external', format: 'cjs', outfile });
  return require(outfile).NewsroomDatabase;
}
const Old = await compile(previous, 'previous');
const Next = await compile(candidate, 'candidate');
const data = path.join(run, 'data');
let current = new Old(data);
try {
  current.writeRow('news', 'before', { id: 'before', title: 'قبل الترقية' }, 0, null);
  const snapshot = await current.createBackup();
  const dbId = current.dbId;
  current.close();
  current = new Next(data);
  assert.equal(current.dbId, dbId);
  assert.equal(current.getRow('news', 'before').d.title, 'قبل الترقية');
  const revision = current.currentRev();
  current.writeRow('news', 'after', { id: 'after', title: 'بعد الترقية' }, 1, null);
  const changes = current.rollbackEditorialRows(revision, current.currentRev());
  assert.deepEqual(changes.map(row => row.id), ['after']);
  current.close();
  current = new Old(data);
  const retained = current.getRow('news', 'after').d;
  assert.equal(retained.title, 'بعد الترقية');
  await current.restoreBackup(snapshot.fileName, 2);
  assert.equal(current.getRow('news', 'before').d.title, 'قبل الترقية');
  assert.ok(!current.getRow('news', 'after'));
  current.writeRow('news', 'after', retained, 1, null);
  assert.deepEqual(current.listCollection('news').map(row => row.id).sort(), ['after', 'before']);
  console.log(JSON.stringify({ previous: before, candidate: after, verified: ['upgrade', 'review', 'rollback', 'restore', 'reconcile'] }));
} finally { current.close(); }
