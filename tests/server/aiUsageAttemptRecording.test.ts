import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import { type AiAttemptAdmission, type AiAttemptDatabase, type AiAttemptSql, recordAiUsageAttempt } from '../../src/server/aiUsageAttemptRecording';
import type { AiUsageAttempt } from '../../src/server/aiUsageRollup';
import { compilePostgresStatement } from '../../src/server/postgres/statements';

const dbId = 'fixture-ai-attempt-installation';
const at = Date.parse('2026-12-08T12:00:00Z');
const seed = {
  requestId: 'request-1', attemptId: 'attempt-1', actorId: 'employee-1', stationId: 'gaza', departmentId: 'news',
  provider: 'openai', modelId: 'Exact-Model', at, outcome: 'success', usage: { input: 0, total: 0 },
  cost: { kind: 'actual', amount: '0.000000000001', currency: 'USD' },
} satisfies AiUsageAttempt;
const payload = { ...seed, databaseId: dbId, prompt: 'PRIVATE-SYNTHETIC-PROMPT', apiKey: 'PRIVATE-SYNTHETIC-KEY', url: 'https://fixture.invalid' };
const admitted = { ...payload, active: true } satisfies AiAttemptAdmission;
const ddl = `
  CREATE TABLE meta (key text NOT NULL PRIMARY KEY, value text NOT NULL);
  INSERT INTO meta VALUES ('db_id', 'fixture-ai-attempt-installation');
  CREATE TABLE ai_usage_request_scopes (request_id text NOT NULL PRIMARY KEY, scope text NOT NULL);
  CREATE TABLE ai_usage_attempt_facts (
    attempt_id text NOT NULL PRIMARY KEY,
    request_id text NOT NULL REFERENCES ai_usage_request_scopes(request_id),
    fact text NOT NULL,
    occurred_at bigint
  );
`;

type Query<T> = (text: string, args?: readonly unknown[]) => Promise<T[]>;
function store(
  query: Query<Record<string, unknown>>,
  command: (sql: string) => Promise<void>,
  dialect: 'sqlite' | 'postgresql',
  failAfterInsert = false,
): AiAttemptDatabase {
  return { transaction: async work => {
    await command(dialect === 'sqlite' ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const tx: AiAttemptSql = {
        pinDatabaseId: async () => {
          const rows = await query("SELECT value FROM meta WHERE key = 'db_id'" + (dialect === 'postgresql' ? ' FOR SHARE' : ''));
          return typeof rows[0]?.value === 'string' ? rows[0].value : null;
        },
        query: async (sql, args) => {
        const result = await query(sql, args);
        if (failAfterInsert && sql.includes('INSERT INTO ai_usage_attempt_facts')) throw new Error('synthetic private error fixture');
        return result;
      } };
      const result = await work(tx);
      await command('COMMIT');
      return result;
    } catch (error) {
      await command('ROLLBACK');
      throw error;
    }
  } };
}

function sqliteStore(db: Database.Database, fail = false) {
  return store(async (sql, args = []) => db.prepare(sql).all(...args) as Record<string, unknown>[], async sql => { db.exec(sql); }, 'sqlite', fail);
}

it('binds the active actor and actual installation, records only immutable metering data, and replays after SQLite reopen', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'madar-aig-attempts-'));
  const location = path.join(dir, 'synthetic.sqlite');
  let db = new Database(location);
  try {
    db.pragma('foreign_keys = ON');
    db.exec(ddl);
    const denied: AiAttemptDatabase = { transaction: async () => { throw new Error('unauthorized input reached storage'); } };
    expect(await recordAiUsageAttempt(denied, { ...admitted, active: false }, payload)).toEqual({ kind: 'unavailable' });
    expect(await recordAiUsageAttempt(denied, admitted, { ...payload, actorId: 'different' })).toEqual({ kind: 'unavailable' });
    expect(await recordAiUsageAttempt(denied, admitted, { ...payload, modelId: 'exact-model' })).toEqual({ kind: 'unavailable' });
    expect(await recordAiUsageAttempt(denied, admitted, { ...payload, attemptId: 'replacement' })).toEqual({ kind: 'unavailable' });
    expect(await recordAiUsageAttempt(sqliteStore(db), { ...admitted, databaseId: 'other-db' }, { ...payload, databaseId: 'other-db' })).toEqual({ kind: 'unavailable' });
    expect(db.prepare('SELECT * FROM ai_usage_request_scopes').all()).toEqual([]);
    expect(await recordAiUsageAttempt(sqliteStore(db, true), admitted, payload)).toEqual({ kind: 'unavailable' });
    expect(db.prepare('SELECT * FROM ai_usage_request_scopes').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM ai_usage_attempt_facts').all()).toEqual([]);

    // A successful commit whose acknowledgement is lost remains indeterminate, not duplicated on restart.
    const acknowledgeLost: AiAttemptDatabase = { transaction: async work => {
      await sqliteStore(db).transaction(work);
      throw new Error('synthetic lost commit acknowledgement');
    } };
    expect(await recordAiUsageAttempt(acknowledgeLost, admitted, payload)).toEqual({ kind: 'unavailable' });
    db.close();
    db = new Database(location);
    db.pragma('foreign_keys = ON');
    expect(await recordAiUsageAttempt(sqliteStore(db), admitted, payload)).toEqual({ kind: 'duplicate' });
    expect(await recordAiUsageAttempt(sqliteStore(db), admitted, { ...payload, cost: { kind: 'actual', amount: '0', currency: 'USD' } }))
      .toEqual({ kind: 'conflict' });
    const wrongActor = { ...payload, attemptId: 'attempt-wrong-actor', actorId: 'employee-2', stationId: null };
    expect(await recordAiUsageAttempt(sqliteStore(db), { ...admitted, ...wrongActor }, wrongActor)).toEqual({ kind: 'unavailable' });
    const wrongRequest = { ...payload, requestId: 'request-unclaimed', actorId: 'employee-2' };
    expect(await recordAiUsageAttempt(sqliteStore(db), { ...admitted, ...wrongRequest }, wrongRequest)).toEqual({ kind: 'unavailable' });
    expect(db.prepare('SELECT request_id FROM ai_usage_request_scopes').all()).toEqual([{ request_id: seed.requestId }]);
    const fallback = {
      ...payload, attemptId: 'fallback-attempt', provider: 'ollama' as const, modelId: 'local-test',
      outcome: 'unknown' as const, usage: {}, cost: { kind: 'unknown' } as const,
    };
    expect(await recordAiUsageAttempt(sqliteStore(db), { ...admitted, ...fallback }, fallback)).toEqual({ kind: 'recorded' });
    const rows = db.prepare('SELECT attempt_id, fact FROM ai_usage_attempt_facts ORDER BY attempt_id').all() as { attempt_id: string; fact: string }[];
    expect(rows.map(r => JSON.parse(r.fact))).toEqual([seed, {
      ...seed, attemptId: fallback.attemptId, provider: fallback.provider, modelId: fallback.modelId,
      usage: {}, outcome: 'unknown', cost: { kind: 'unknown' },
    }]);
    expect(JSON.stringify(rows)).not.toMatch(/PRIVATE|fixture\.invalid|databaseId/);
    const zero = { ...payload, requestId: 'legacy-unbound-request', attemptId: 'legacy-unbound-attempt',
      stationId: null, departmentId: null, cost: { kind: 'actual' as const, currency: 'USD', amount: '0' } };
    expect(await recordAiUsageAttempt(sqliteStore(db), { ...admitted, ...zero }, zero)).toEqual({ kind: 'recorded' });
    expect(JSON.parse((db.prepare('SELECT fact FROM ai_usage_attempt_facts WHERE attempt_id = ?').get(zero.attemptId) as { fact: string }).fact))
      .toMatchObject({ stationId: null, departmentId: null, cost: { kind: 'actual', amount: '0', currency: 'USD' } });
  } finally {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

const pgUrl = process.env.MADAR_AIG_ATTEMPT_TEST_URL;
it.skipIf(!pgUrl)('uses concurrent real PostgreSQL transactions and keeps decimal facts as text', async () => {
  // Separate opt-in fixture: attest an owned temporary cluster before creating even one schema.
  expect(pgUrl).toBe('postgresql://agent@127.0.0.1:56537/postgres');
  const dir = process.env.MADAR_AIG_ATTEMPT_TEST_DIR!;
  expect(realpathSync(dir)).toBe(dir);
  expect(path.basename(dir)).toBe('db');
  expect(path.basename(path.dirname(dir))).toMatch(/^madar-aig-attempt-pg\.[A-Za-z0-9]+$/);
  const root = process.env.MADAR_AIG_ATTEMPT_TEST_ROOT!;
  const nonce = process.env.MADAR_AIG_ATTEMPT_TEST_OWNER!;
  const marker = path.join(path.dirname(dir), '.owner');
  expect(path.dirname(path.dirname(dir))).toBe(realpathSync(root));
  expect(nonce).toMatch(/^[a-f0-9]{32}$/);
  expect(statSync(marker).mode & 0o077).toBe(0);
  expect(readFileSync(marker, 'utf8').trim()).toBe(nonce);
  const a = new Client({ connectionString: pgUrl });
  const b = new Client({ connectionString: pgUrl });
  const schema = 'madar_aig_attempt_' + randomBytes(6).toString('hex');
  let created = false;
  await a.connect();
  try {
    const probe = await a.query("SELECT current_database() AS name,current_setting('data_directory') AS directory,current_setting('server_version_num') AS version");
    expect(probe.rows).toMatchObject([{ name: 'postgres', directory: dir, version: /^19/ }]);
    await a.query('CREATE SCHEMA "' + schema + '"');
    created = true;
    await a.query('SET search_path TO "' + schema + '"');
    await a.query(ddl);
    await b.connect();
    expect((await b.query("SELECT current_setting('data_directory') AS directory")).rows[0].directory).toBe(dir);
    await b.query('SET search_path TO "' + schema + '"');
    const pgStore = (c: Client) => store(async (text, args) => {
      const statement = compilePostgresStatement(text);
      return (await c.query(statement.text, statement.bind(args ? [...args] : []))).rows;
    }, async sql => { await c.query(sql); }, 'postgresql');
    const outputs = await Promise.all([a, b].map(c => recordAiUsageAttempt(pgStore(c), admitted, payload)));
    expect(outputs.map(result => result.kind).sort()).toEqual(['duplicate', 'recorded']);
    const changed = { ...payload, cost: { kind: 'actual' as const, amount: '0.100000000001', currency: 'USD' } };
    expect(await recordAiUsageAttempt(pgStore(b), admitted, changed)).toEqual({ kind: 'conflict' });
    const rows = await a.query('SELECT fact, pg_typeof(fact)::text AS type FROM ai_usage_attempt_facts');
    expect(rows.rows).toEqual([{ fact: expect.any(String), type: 'text' }]);
    expect(JSON.parse(rows.rows[0].fact)).toEqual(seed);
    expect((await a.query('SELECT request_id FROM ai_usage_request_scopes')).rows).toEqual([{ request_id: seed.requestId }]);
  } finally {
    await b.end();
    if (created) await a.query('DROP SCHEMA "' + schema + '" CASCADE');
    await a.end();
  }
});

it('pins the admission identity and fact before a caller mutates its in-flight objects', async () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys = ON');
    db.exec(ddl);
    const paused = (base: AiAttemptDatabase) => {
      let entered!: () => void;
      const atPin = new Promise<void>(resolve => { entered = resolve; });
      let resume!: () => void;
      const wait = new Promise<void>(resolve => { resume = resolve; });
      const waiting: AiAttemptDatabase = { transaction: work => base.transaction(tx => work({
        ...tx,
        pinDatabaseId: async () => { entered(); await wait; return tx.pinDatabaseId(); },
      })) };
      return { atPin, resume, waiting };
    };

    // An initially wrong installation remains wrong even if mutated to the actual ID mid-transaction.
    const wrongCandidate = { ...payload, databaseId: 'initially-wrong-installation' };
    const wrongAdmission = { ...admitted, databaseId: wrongCandidate.databaseId };
    const wrong = paused(sqliteStore(db));
    const denied = recordAiUsageAttempt(wrong.waiting, wrongAdmission, wrongCandidate);
    await wrong.atPin;
    wrongAdmission.databaseId = dbId;
    wrongCandidate.databaseId = dbId;
    wrong.resume();
    expect(await denied).toEqual({ kind: 'unavailable' });
    expect(db.prepare('SELECT count(*) AS n FROM ai_usage_request_scopes').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) AS n FROM ai_usage_attempt_facts').get()).toEqual({ n: 0 });

    const validCandidate = { ...payload, usage: { ...payload.usage }, cost: { ...payload.cost } };
    const validAdmission: AiAttemptAdmission = { ...admitted };
    const valid = paused(sqliteStore(db));
    const recording = recordAiUsageAttempt(valid.waiting, validAdmission, validCandidate);
    await valid.atPin;
    validAdmission.databaseId = 'other-installation';
    validAdmission.actorId = 'changed-employee';
    validAdmission.active = false;
    validCandidate.databaseId = 'other-installation';
    validCandidate.stationId = 'changed-station';
    validCandidate.usage.input = 40;
    validCandidate.cost.amount = '19';
    valid.resume();
    expect(await recording).toEqual({ kind: 'recorded' });
    const [stored] = db.prepare('SELECT fact FROM ai_usage_attempt_facts').all() as { fact: string }[];
    expect(JSON.parse(stored.fact)).toEqual(seed);
  } finally {
    db.close();
  }
});

it('records precisely priced usage and preserves unknown and actual zero as distinct immutable facts', async () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys = ON');
    db.exec(ddl);
    const pricing = {
      basis: 'flat-input-output-tokens', provider: 'openai', modelId: seed.modelId,
      currency: 'EUR', priceRef: 'synthetic-tariff-1', pricedAt: at - 1000, validUntil: at + 1000,
      inputPerMillion: '0.123456', outputPerMillion: '1.234567',
    } as const;
    const tokenFact: AiUsageAttempt & { databaseId: string } = { ...payload, usage: { input: 7, output: 3 }, cost: { kind: 'unknown' as const } };
    const call = (fact: typeof tokenFact, tariff: NonNullable<AiAttemptAdmission['pricing']> = pricing) => recordAiUsageAttempt(
      sqliteStore(db), { ...admitted, ...fact, pricing: tariff }, fact,
    );
    expect(await call(tokenFact)).toEqual({ kind: 'recorded' });
    expect(await call(tokenFact)).toEqual({ kind: 'duplicate' });
    expect(await call(tokenFact, { ...pricing, inputPerMillion: '0.923456' })).toEqual({ kind: 'conflict' });

    const missing = { ...tokenFact, attemptId: 'missing-output', usage: { input: 7 } };
    expect(await call(missing)).toEqual({ kind: 'recorded' });
    const wrong = { ...tokenFact, attemptId: 'wrong-time', at: pricing.validUntil };
    expect(await call(wrong)).toEqual({ kind: 'recorded' });
    const tiny = { ...tokenFact, attemptId: 'subprecision', usage: { input: 1, output: 0 } };
    expect(await call(tiny, { ...pricing, inputPerMillion: '0.000000000001' })).toEqual({ kind: 'recorded' });
    const zero = { ...tokenFact, attemptId: 'actual-zero', cost: { kind: 'actual' as const, amount: '0', currency: 'USD' } };
    expect(await recordAiUsageAttempt(sqliteStore(db), { ...admitted, ...zero, pricing }, zero)).toEqual({ kind: 'recorded' });

    const facts = new Map((db.prepare('SELECT attempt_id, fact FROM ai_usage_attempt_facts').all() as {
      attempt_id: string; fact: string;
    }[]).map(row => [row.attempt_id, JSON.parse(row.fact)]));
    expect(facts.get(seed.attemptId)?.cost).toEqual({
      kind: 'estimated', amount: '0.000004567893', currency: 'EUR', priceRef: pricing.priceRef, pricedAt: pricing.pricedAt,
    });
    for (const id of ['missing-output', 'wrong-time', 'subprecision']) expect(facts.get(id)?.cost).toEqual({ kind: 'unknown' });
    expect(facts.get('actual-zero')?.cost).toEqual({ kind: 'actual', amount: '0', currency: 'USD' });
    expect(JSON.stringify([...facts.values()])).not.toMatch(/PRIVATE|fixture\.invalid|flat-input-output-tokens|inputPerMillion/);
  } finally { db.close(); }
});
