import { spawnSync } from 'node:child_process';
import { buildSync } from 'esbuild';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import { saveDatabaseEngineState } from '../../src/server/databaseEngineState';
import {
  assignedTaskSearchIndexName as primary,
  assignedTaskSearchReplacementIndexName as replacement,
} from '../../src/server/postgres/assignedTaskSearchCandidate';
import { createTestServer } from '../helpers';

// Run the same standalone CommonJS command as the container without needing a prior application build.
let bundle: string;
function command(env: NodeJS.ProcessEnv, ...args: string[]) {
  bundle ??= buildSync({
    entryPoints: ['scripts/task-search-index.ts'], bundle: true, platform: 'node',
    format: 'cjs', packages: 'external', write: false,
  }).outputFiles[0].text;
  const child = spawnSync(process.execPath, ['--input-type=commonjs', '-', ...args], {
    env: { ...process.env, DATABASE_ENGINE: 'postgresql', POSTGRES_SCHEMA: 'madar', POSTGRES_URL: '', ...env },
    input: bundle, encoding: 'utf8', timeout: 10_000, windowsHide: true,
  });
  if (child.error) throw child.error;
  return { code: child.status, output: child.stdout.trim(), error: child.stderr.trim() };
}

it('rejects unrecognized commands and unsafe connection overrides before connecting, without printing inputs', () => {
  const secret = 'never-print-this';
  const url = 'postgresql://user:' + secret + '@127.0.0.1:1/fixture';
  for (const args of [[], ['remove'], ['install', secret]]) {
    expect(command({ POSTGRES_URL: url }, ...args)).toEqual({ code: 1, output: '', error: 'usage: task-search-index.cjs status|install' });
  }
  for (const env of [
    { POSTGRES_URL: '' },
    { POSTGRES_URL: 'https://invalid/' + secret },
    { POSTGRES_URL: url + '?host=other' },
    { POSTGRES_URL: url + '?options=-csearch_path%3Dother' },
    { POSTGRES_URL: url, POSTGRES_SCHEMA: 'invalid; ' + secret },
  ]) {
    expect(command(env, 'install')).toEqual({ code: 1, output: '', error: 'invalid-postgres-config' });
  }
});

it.skipIf(!process.env.POSTGRES_TEST_URL)('installs only on the active Madar database, validates both names and never replaces existing objects', async () => {
  const fixture = await createTestServer({ DATABASE_ENGINE: 'postgresql' });
  const sql = new Client({ connectionString: process.env.POSTGRES_TEST_URL });
  const schema = fixture.db.postgresSchema!;
  const env = { POSTGRES_URL: process.env.POSTGRES_TEST_URL, DATA_DIR: fixture.dir };
  const run = (action: string) => command(env, action);
  const failure = (error: string) => ({ code: 1, output: '', error });
  try {
    await sql.connect();
    expect(schema).toMatch(/^madar_test_[a-f0-9]{12}$/);
    await sql.query(`SET search_path TO "${schema}"`);
    const active = { engine: 'postgresql' as const, schema };
    const activeId = fixture.db.dbId;
    expect(run('install')).toEqual(failure('inactive-database'));
    saveDatabaseEngineState(fixture.dir, { active, activeId, pending: { engine: 'sqlite', requestedAt: 'now' } });
    expect(run('install')).toEqual(failure('inactive-database'));
    saveDatabaseEngineState(fixture.dir, { active, activeId: 'other-logical-database' });
    const version = (await sql.query("SELECT current_setting('server_version_num')::int / 10000 AS major")).rows[0].major;
    if (version !== 19) {
      expect(run('install')).toEqual(failure('requires-postgresql-19'));
      return;
    }
    expect(run('install')).toEqual(failure('database-mismatch'));
    saveDatabaseEngineState(fixture.dir, { active: { ...active, schema: schema + '_absent' }, activeId });
    expect(run('install')).toEqual(failure('database-mismatch'));
    saveDatabaseEngineState(fixture.dir, { active, activeId });
    expect(run('status')).toMatchObject({ code: 0, output: 'missing' });
    const oid = async () => (await sql.query('SELECT to_regclass($1)::oid AS id', [primary])).rows[0].id;
    expect(await oid()).toBeNull();
    await sql.query("SELECT pg_advisory_lock(hashtext(current_database()), hashtext('madar-task-index:' || $1::text))", [schema]);
    try {
      expect(run('install')).toEqual(failure('index-busy'));
      expect(await oid()).toBeNull();
    } finally { await sql.query('SELECT pg_advisory_unlock_all()'); }
    expect(run('install')).toMatchObject({ code: 0, output: 'installed' });
    const initial = await oid();
    expect(initial).toBeTruthy();
    expect(run('status')).toMatchObject({ code: 0, output: 'ready' });
    expect(run('install')).toMatchObject({ code: 0, output: 'ready' });
    expect(await oid()).toBe(initial);
    await sql.query(`ALTER INDEX ${primary} RENAME TO ${replacement}`);
    expect(run('install')).toMatchObject({ code: 0, output: 'ready' });
    expect(await oid()).toBeNull();
    await sql.query(`CREATE INDEX ${primary} ON entities(id)`);
    const divergent = await oid();
    for (const action of ['status', 'install']) expect(run(action)).toEqual(failure('index-conflict'));
    expect(await oid()).toBe(divergent);
    await sql.query(`DROP INDEX ${primary}`);
    await sql.query(`DROP INDEX ${replacement}`);
    await sql.query(`CREATE TABLE ${primary}(id int)`);
    expect(run('install')).toEqual(failure('index-conflict'));
    await sql.query(`DROP TABLE ${primary}`);
    await expect(sql.query(`CREATE UNIQUE INDEX CONCURRENTLY ${primary} ON entities(collection)`)).rejects.toMatchObject({ code: '23505' });
    const invalid = await oid();
    expect(invalid).toBeTruthy();
    expect(run('install')).toEqual(failure('index-conflict'));
    expect(await oid()).toBe(invalid);
  } finally {
    fixture.close();
    try {
      if (/^madar_test_[a-f0-9]{12}$/.test(schema)) await sql.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally { await sql.end(); }
  }
}, 60_000);
