// Optional preflight from #144. No test selection or installation happens here.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chromium, webkit } from '@playwright/test';
import { Client } from 'pg';

const require = createRequire(import.meta.url);
const pinned = '1.65.1';

export async function verifyBrowserFixture(connectionString) {
  assert.equal(require('../package-lock.json').packages['node_modules/@playwright/test'].version, pinned);
  assert.equal(require('@playwright/test/package.json').version, pinned);
  assert.ok(connectionString, 'Set POSTGRES_URL for the disposable madar_browser database');
  const url = new URL(connectionString);
  assert.ok(['postgresql:', 'postgres:'].includes(url.protocol) &&
    ['127.0.0.1', 'postgres', 'localhost'].includes(url.hostname) &&
    url.pathname === '/madar_browser' && !url.search && !url.hash, 'Expected a local madar_browser fixture');
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch({ timeout: 15000 });
    try { console.log(engine.name(), browser.version()); }
    finally { await browser.close(); }
  }
  const db = new Client({ connectionString, connectionTimeoutMillis: 5000, query_timeout: 5000 });
  try {
    await db.connect();
    const { rows: [row] } = await db.query("SELECT current_database() AS db, current_setting('server_version_num')::int / 10000 AS major");
    assert.deepEqual(row, { db: 'madar_browser', major: 19 });
    console.log('Disposable PostgreSQL 19 fixture reachable');
  } finally { await db.end(); }
}

if (import.meta.main) {
  assert.equal(process.versions.node, '26.13.1');
  await verifyBrowserFixture(process.env.POSTGRES_URL);
}
