import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import Database from 'better-sqlite3';
import { Client } from 'pg';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { recordAiUsageAttempt, type AiAttemptDatabase, type AiAttemptSql } from '../../src/server/aiUsageAttemptRecording';
import type { AiUsageAttempt } from '../../src/server/aiUsageRollup';
import { compilePostgresStatement } from '../../src/server/postgres/statements';
import { createTestServer, loginAgent } from '../helpers';

const endpoint = '/api/v1/ai/usage/me';
const period = '?from=2026-12-08&until=2026-12-10';
const optInPg = process.env.MADAR_AI_USAGE_READ_PG === '1';
const tables = `
  CREATE TABLE ai_usage_request_scopes (request_id TEXT PRIMARY KEY, scope TEXT NOT NULL);
  CREATE INDEX idx_ai_usage_request_scope ON ai_usage_request_scopes (scope, request_id);
  CREATE TABLE ai_usage_attempt_facts (
    attempt_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL REFERENCES ai_usage_request_scopes(request_id),
    fact TEXT NOT NULL
  );
  CREATE INDEX idx_ai_usage_attempt_request ON ai_usage_attempt_facts (request_id);
`;

async function fixture(enabled = true) {
  if (optInPg) {
    const url = new URL(process.env.POSTGRES_TEST_URL!);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.username, 'madar_compatibility');
    assert.equal(url.pathname, '/madar_compatibility');
    assert.equal(url.port, process.env.MADAR_GATEWAY_OWNED_PG_PORT);
    const owned = resolve(process.env.MADAR_GATEWAY_OWNED_PG_DIR!);
    assert.match(owned, /madar-gateway-pg-[a-f0-9]{32}/i);
    const probe = new Client({ connectionString: url.toString() });
    try {
      await probe.connect();
      const [row] = (await probe.query("SELECT current_setting('data_directory') dir,current_setting('server_version_num') version")).rows;
      assert.equal(resolve(row.dir), owned);
      assert.match(row.version, /^19/);
    } finally { await probe.end(); }
  }
  return createTestServer({
    ...(optInPg ? { DATABASE_ENGINE: 'postgresql' } : { DATABASE_ENGINE: 'sqlite' }),
    AI_PERSONAL_USAGE_SUMMARY_ENABLED: enabled ? 'true' : 'false',
  });
}

async function recordedLedger(server: Awaited<ReturnType<typeof fixture>>) {
  let close: () => Promise<void>;
  let execute: (sql: string) => Promise<void>;
  let query: AiAttemptSql['query'];
  if (server.db.engine === 'postgresql') {
    const pg = new Client({ connectionString: server.config.database.postgresUrl });
    await pg.connect();
    const schema = server.config.database.postgresSchema;
    assert.match(schema, /^madar_test_[a-f0-9]{12}$/);
    await pg.query('SET search_path TO ' + schema);
    close = async () => { await pg.end(); };
    execute = async sql => { await pg.query(sql); };
    query = async (sql, args) => {
      const compiled = compilePostgresStatement(sql);
      return (await pg.query(compiled.text, compiled.bind(args ? [...args] : []))).rows;
    };
  } else {
    const sqlite = new Database(resolve(server.dir, 'newsroom.sqlite'));
    sqlite.pragma('foreign_keys = ON');
    close = async () => { sqlite.close(); };
    execute = async sql => { sqlite.exec(sql); };
    query = async (sql, args = []) => sqlite.prepare(sql).all(...args) as Record<string, unknown>[];
  }

  try { await execute(tables); }
  catch (error) { await close(); throw error; }
  const store: AiAttemptDatabase = { transaction: async work => {
    await execute('BEGIN');
    try {
      const result = await work({ query, pinDatabaseId: async () => server.db.dbId });
      await execute('COMMIT');
      return result;
    } catch (error) { await execute('ROLLBACK'); throw error; }
  } };
  return { store, query, close };
}

it('keeps personal usage off by default and distinguishes absent ledger from an empty recorded period', async () => {
  for (const enabled of [false, true]) {
    const server = await fixture(enabled);
    try {
      const account = await loginAgent(server.app, 'editor@akhbar.tv');
      const response = await account.get(endpoint + period).expect(enabled ? 503 : 404);
      if (enabled) {
        expect(response.body.code).toBe('AI_USAGE_UNAVAILABLE');
        expect(response.body.data).toBeUndefined();
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.text).not.toMatch(/ai_usage_attempt_facts|sqlite|postgres/);
      }
    } finally { server.close(); }
  }
});

it('summarizes only immutable facts in the current personal scope and separates known money from unknown', async () => {
  const server = await fixture();
  const ledger = await recordedLedger(server);
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('Fixture must not call a provider'));
  try {
    const editor = server.db.getRow('users', 'usr-2')!;
    server.db.writeRow('users', editor.id, { ...editor.d, stationId: 'fixture-station' }, editor.p, null);
    const account = await loginAgent(server.app, editor.d.email);
    await request(server.app).get(endpoint + period).expect(401);
    await account.get(endpoint + period + '&actorId=usr-4').expect(400);
    await account.get(endpoint + '?from=2026-12-08&until=2027-01-30').expect(400);

    const seed = {
      requestId: 'personal-1', attemptId: 'known-attempt', actorId: editor.id,
      stationId: 'fixture-station', departmentId: editor.d.departmentId,
      at: Date.parse('2026-12-09T08:00:00Z'), provider: 'openai', modelId: 'private-fixture-model',
      outcome: 'success', usage: { input: 0 }, cost: { kind: 'actual', amount: '0', currency: 'USD' },
    } satisfies AiUsageAttempt;
    const add = async (row: AiUsageAttempt) => {
      const fact = { ...row, databaseId: server.db.dbId, fixturePrompt: 'private-fixture-text' };
      expect(await recordAiUsageAttempt(ledger.store, { ...fact, active: true }, fact)).toEqual({ kind: 'recorded' });
    };
    await add(seed);
    await add({ ...seed, attemptId: 'fallback', provider: 'ollama', outcome: 'unknown', usage: {}, cost: { kind: 'unknown' } });
    await add({ ...seed, requestId: 'personal-2', attemptId: 'estimated', cost: {
      kind: 'estimated', amount: '0.000004567893', currency: 'EUR', priceRef: 'hidden-price-reference', pricedAt: seed.at,
    } });
    await add({ ...seed, requestId: 'other-user', attemptId: 'other-user', actorId: 'usr-4' });
    await add({ ...seed, requestId: 'old-station', attemptId: 'old-station', stationId: 'previous-station' });
    await add({ ...seed, requestId: 'prior-period', attemptId: 'prior-period', at: Date.parse('2026-12-06T08:00:00Z') });
    await ledger.query('UPDATE ai_usage_attempt_facts SET fact = ? WHERE attempt_id = ? RETURNING attempt_id', ['foreign-corrupt-canary', 'other-user']);

    const initialRev = server.db.currentRev();
    const initialFacts = await ledger.query('SELECT attempt_id, fact FROM ai_usage_attempt_facts ORDER BY attempt_id');
    const response = await account.get(endpoint + period).expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.data.coverage).toBe('recorded-attempts-only');
    expect(response.body.data.totals).toMatchObject({ requests: 2, attempts: 3,
      tokens: { input: { sum: '0', known: 2, unknown: 1 } },
      cost: { unknown: 1, byCurrency: [
        { currency: 'EUR', actual: { amount: null }, estimated: { amount: '0.000004567893' } },
        { currency: 'USD', actual: { amount: '0' }, estimated: { amount: null } },
      ] },
    });
    expect(response.text).not.toMatch(/private-fixture|hidden-price-reference|personal-1|fixture-station|usr-4/);
    expect(await ledger.query('SELECT attempt_id, fact FROM ai_usage_attempt_facts ORDER BY attempt_id')).toEqual(initialFacts);
    expect(server.db.currentRev()).toBe(initialRev);
    expect((await account.get(endpoint + '?from=2026-12-01&until=2026-12-02').expect(200)).body.data.totals.attempts).toBe(0);
    const ownFact = initialFacts.find(row => row.attempt_id === seed.attemptId)!;
    await ledger.query('UPDATE ai_usage_attempt_facts SET fact = ? WHERE attempt_id = ? RETURNING attempt_id', [
      JSON.stringify({ ...seed, stationId: 'foreign-station' }), seed.attemptId,
    ]);
    const mismatched = await account.get(endpoint + period).expect(503);
    expect(mismatched.body).toMatchObject({ success: false, code: 'AI_USAGE_UNAVAILABLE' });
    expect(mismatched.text).not.toContain('foreign-station');
    await ledger.query('UPDATE ai_usage_attempt_facts SET fact = ? WHERE attempt_id = ? RETURNING attempt_id', [ownFact.fact, seed.attemptId]);

    const moved = server.db.getRow('users', editor.id)!;
    server.db.writeRow('users', editor.id, { ...moved.d, stationId: 'new-station' }, moved.p, null);
    expect((await account.get(endpoint + period).expect(200)).body.data.totals.attempts).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); await ledger.close(); server.close(); }
});

it('checks the current session again before querying immutable facts', async () => {
  const server = await fixture();
  try {
    const account = await loginAgent(server.app, 'editor@akhbar.tv');
    const session = server.db.listSessions(new Date().toISOString()).find(row => row.userId === 'usr-2')!;
    const read = vi.spyOn(server.db, 'readAiUsageFacts');
    const get = server.db.getRow.bind(server.db);
    let revoked = false;
    const authRead = vi.spyOn(server.db, 'getRow').mockImplementation((collection, id, ...rest) => {
      const row = get(collection, id, ...rest);
      if (!revoked && collection === 'settings' && id === 'singleton') {
        revoked = true;
        server.db.deleteSession(session.id);
      }
      return row;
    });
    try {
      await account.get(endpoint + period).expect(403);
      expect(revoked).toBe(true);
      expect(read).not.toHaveBeenCalled();
    } finally { read.mockRestore(); authRead.mockRestore(); }
  } finally { server.close(); }
});
