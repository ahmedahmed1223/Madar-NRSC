// Run only in an explicitly isolated local test environment with preinstalled trusted binaries.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';

const { MADAR_E5_PG_BIN: bin, MADAR_E5_PYTHON: python, MADAR_E5_FIXTURE: root } = process.env;
if (process.env.NODE_ENV !== 'test' || ![bin, python, root].every(p => p && path.isAbsolute(p))) {
  throw new Error('Expected test environment and explicit paths to isolated E5 and PostgreSQL tools');
}
const host = '127.0.0.1';
const socket = createServer();
await new Promise((resolve, reject) => socket.once('error', reject).listen(0, host, resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const temp = mkdtempSync(path.join(tmpdir(), 'madar-vector-lab-'));
const data = path.join(temp, 'cluster');
const pw = path.join(temp, 'init-password');
const admin = randomBytes(32).toString('hex');
const password = randomBytes(32).toString('hex');
const control = (name, args) => execFileSync(path.join(bin, name + (process.platform === 'win32' ? '.exe' : '')), args,
  { windowsHide: true, timeout: 30000, stdio: ['ignore', 'ignore', 'inherit'] });
async function setup(database, statements) {
  const client = new pg.Client({ host, port, database, user: 'madar_lab_admin', password: admin, ssl: false, connectionTimeoutMillis: 3000 });
  await client.connect();
  try { for (const text of statements) await client.query(text); }
  finally { await client.end(); }
}

let running = false;
try {
  writeFileSync(pw, admin, { mode: 0o600 });
  control('initdb', ['-D', data, '-U', 'madar_lab_admin', '--pwfile=' + pw, '--auth=scram-sha-256', '--locale=C', '-E', 'UTF8']);
  control('pg_ctl', ['-D', data, '-l', path.join(temp, 'postgres.log'), '-o', '-h 127.0.0.1 -p ' + port, '-w', 'start']);
  running = true;
  await setup('postgres', ['CREATE DATABASE madar_e5_rehearsal']);
  await setup('madar_e5_rehearsal', [
    "CREATE EXTENSION vector WITH SCHEMA public VERSION '1.0.0'",
    "CREATE ROLE madar_e5_reader LOGIN PASSWORD '" + password + "'",
    'ALTER ROLE madar_e5_reader SET default_transaction_read_only = on',
  ]);
  execFileSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'tests/server/studioEvidenceLocal.test.ts'], {
    windowsHide: true, stdio: 'inherit', timeout: 90000,
    env: { ...process.env, TEST_DATABASE_ENGINE: 'sqlite', MADAR_E5_PG_PORT: String(port), MADAR_E5_PG_PASSWORD: password },
  });
} finally {
  if (running) control('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
  if (path.dirname(temp) === path.resolve(tmpdir()) && path.basename(temp).startsWith('madar-vector-lab-')) {
    rmSync(temp, { recursive: true, force: true, maxRetries: 4 });
  }
}
