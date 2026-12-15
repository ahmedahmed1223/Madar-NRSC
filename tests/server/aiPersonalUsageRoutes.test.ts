import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { Client } from 'pg';
import request from 'supertest';
import { AI_USAGE_CSV_ENDPOINT, AI_USAGE_EXPORT_PERMISSION, AI_USAGE_PDF_CHECK_ENDPOINT, AI_USAGE_REPORT_ENDPOINT, AI_USAGE_REPORT_PERMISSION } from '../../src/shared/aiAdminUsageReport';
import { departmentsOf } from '../../src/shared/departments';
import { DEFAULT_ROLE_DEFINITIONS } from '../../src/shared/rbac';
import { expect, it, vi } from 'vitest';
import { runAiUsageExportSchedules } from '../../src/server/aiUsageExportSchedule';
import { runScheduledWrites } from '../../src/server/scheduledBusinessWrites';
import { createAiBudget } from '../../src/server/aiBudget';
import { NewsroomDatabase } from '../../src/server/db';
import { recordAiUsageAttempt, type AiAttemptDatabase, type AiAttemptSql } from '../../src/server/aiUsageAttemptRecording';
import type { AiUsageAttempt } from '../../src/server/aiUsageRollup';
import { compilePostgresStatement } from '../../src/server/postgres/statements';
import { createTestServer, loginAgent } from '../helpers';

const endpoint = '/api/v1/ai/usage/me';
const period = '?from=2026-12-08&until=2026-12-10';
const optInPg = process.env.MADAR_AI_USAGE_READ_PG === '1';


async function fixture(enabled = true, adminEnabled = false, env: Record<string, string> = {}) {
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
    AI_ADMIN_USAGE_REPORT_ENABLED: adminEnabled ? 'true' : 'false',
    ...env,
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

it('lets a report exporter schedule a closed weekly report and isolates it after a scope change', async () => {
  const server = await createTestServer({ AI_PERSONAL_USAGE_SUMMARY_ENABLED: 'true', AI_ADMIN_USAGE_REPORT_ENABLED: 'true' });
  try {
    const { db, app } = server;
    const adminRow = db.listCollection('users').find(row => row.d.email === 'admin@akhbar.tv')!;
    db.writeRow('users', adminRow.id, { ...adminRow.d, stationId: 'gaza', departmentId: 'newsroom' }, adminRow.p, null);
    const admin = await loginAgent(app, adminRow.d.email);
    const schedule = AI_USAGE_REPORT_ENDPOINT + '/schedule';
    const input = { cadence: 'weekly' };
    await request(app).get(schedule).expect(401);
    const initially = await admin.get(schedule).expect(200);
    expect(initially.body.data).toBeNull();
    await admin.put(schedule).set('X-NRCS-Client', 'web').send(input).expect(200);
    const first = (await admin.get(schedule).expect(200)).body.data;
    const replay = (await admin.put(schedule).set('X-NRCS-Client', 'web').send(input).expect(200)).body.data;
    expect(first).toMatchObject({ cadence: 'weekly', lastReport: null });
    expect(replay).toEqual(first);
    await admin.put(schedule).set('X-NRCS-Client', 'web').send({ ...input, stationId: 'another-station' }).expect(400);

    const now = Date.parse('2026-12-10T08:00:00.000Z');
    expect(await runAiUsageExportSchedules(db, now)).toBe(1);
    expect(await runAiUsageExportSchedules(db, now + 60_000)).toBe(0);
    const dates = { from: '2026-11-30', until: '2026-12-07' };
    const latest = (await admin.get(schedule).expect(200)).body.data.lastReport;
    expect(latest).toEqual({ ...dates, generatedAt: new Date(now).toISOString() });
    const manual = (await admin.get(AI_USAGE_REPORT_ENDPOINT + '?' + new URLSearchParams(dates)).expect(200)).body;
    const requestLatest = (until: string) =>
      admin.post(schedule + '/latest.csv').set('X-NRCS-Client', 'web').send({ until });
    const automated = await requestLatest(dates.until).expect(200);
    const exported = await admin.post(AI_USAGE_CSV_ENDPOINT).set('X-NRCS-Client', 'web')
      .send({ ...dates, fingerprint: manual.exportFingerprint }).expect(200);
    expect(automated.text).toEqual(exported.text);
    expect(automated.headers['cache-control']).toBe('private, no-store, max-age=0');
    await requestLatest('2026-12-06').expect(409);

    const owner = db.getRow('users', adminRow.id)!;
    db.writeRow('users', owner.id, { ...owner.d, stationId: 'another-station' }, owner.p, null);
    await admin.get(schedule).expect(403);
    await requestLatest(dates.until).expect(403);
    expect(await runAiUsageExportSchedules(db, now + 60_000)).toBe(0);
    db.writeRow('users', owner.id, owner.d, owner.p, null);
    expect((await admin.get(schedule).expect(200)).body.data).toBeNull();

    await admin.put(schedule).set('X-NRCS-Client', 'web').send(input).expect(200);
    const read = db.readAiAdminUsageFacts.bind(db);
    const revokeDuringRead = vi.spyOn(db, 'readAiAdminUsageFacts').mockImplementationOnce(async (...args) => {
      const rows = await read(...args);
      db.writeRow('users', owner.id, { ...owner.d, stationId: 'another-station' }, owner.p, null);
      return rows;
    });
    try {
      expect(await runAiUsageExportSchedules(db, now)).toBe(0);
      expect(revokeDuringRead).toHaveBeenCalledOnce();
      await requestLatest(dates.until).expect(403);
    } finally {
      revokeDuringRead.mockRestore();
      db.writeRow('users', owner.id, owner.d, owner.p, null);
    }
    expect((await admin.get(schedule).expect(200)).body.data).toBeNull();
    await requestLatest(dates.until).expect(409);
    await admin.put(schedule).set('X-NRCS-Client', 'web').send(input).expect(200);
    expect(await runAiUsageExportSchedules(db, now)).toBe(1);
    db.close();
    const reopened = new NewsroomDatabase(
      server.dir,
      db.engine === 'postgresql' ? { engine: 'postgresql', schema: server.config.database.postgresSchema } : undefined,
      server.config.database.postgresUrl,
      undefined,
      server.config.database.storedSecrets,
    );
    try {
      expect(await runAiUsageExportSchedules(reopened, now + 60_000)).toBe(0);
      const countFiles = () => reopened.listMetadataWithPrefix('ai_usage.scheduled_report.')
        .filter(({ value }) => value.includes('coverage')).length;
      const prune = (day: string) => runScheduledWrites(reopened, {
        job: 'aiUsageRetention', retentionDays: 32, now: Date.parse(day + 'T00:00:00.000Z'),
      });
      expect(countFiles()).toBe(1);
      await prune('2027-01-01'); // The coverage floor is still 2026-11-30.
      expect(countFiles()).toBe(1);
      await prune('2027-01-02'); // One covered day of the saved week is now outside retention.
      expect(countFiles()).toBe(0);
      expect(reopened.listMetadataWithPrefix('ai_usage.export_schedule.')).toHaveLength(1);
    } finally { reopened.close(); }
  } finally { server.close(); }
});

it('keeps personal usage off by default and distinguishes absent ledger from an empty recorded period', async () => {
  for (const enabled of [false, true]) {
    const server = await fixture(enabled);
    try {
      const account = await loginAgent(server.app, 'editor@akhbar.tv');
      if (!enabled) {
        await account.get(endpoint + period).expect(404);
        continue;
      }
      expect((await account.get(endpoint + period).expect(200)).body.data.totals.attempts).toBe(0);
      vi.spyOn(server.db, 'readAiUsageFacts').mockImplementationOnce(() => { throw new Error('synthetic ledger failure'); });
      const response = await account.get(endpoint + period).expect(503);
      expect(response.body.code).toBe('AI_USAGE_UNAVAILABLE');
      expect(response.body.data).toBeUndefined();
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.text).not.toMatch(/ledger failure|ai_usage_attempt_facts|sqlite|postgres/);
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


const adminEndpoint = AI_USAGE_REPORT_ENDPOINT;
const availabilityEndpoint = adminEndpoint + '/availability';
const unavailableReport = { success: true, data: { available: false } };

it('keeps the administrative aggregate opt-in, separately from personal metering', async () => {
  for (const [enabled, adminEnabled] of [[true, false], [false, true]]) {
    const server = await fixture(enabled, adminEnabled);
    try {
      const admin = await loginAgent(server.app, 'admin@akhbar.tv');
      await request(server.app).get(availabilityEndpoint).expect(401);
      await admin.get(adminEndpoint + period).expect(404);
      await admin.post(AI_USAGE_CSV_ENDPOINT).set('X-NRCS-Client', 'web').send({}).expect(404);
      await admin.post(AI_USAGE_PDF_CHECK_ENDPOINT).set('X-NRCS-Client', 'web').send({}).expect(404);
      const availability = await admin.get(availabilityEndpoint).expect(200, unavailableReport);
      expect(availability.headers['cache-control']).toBe('no-store');
    } finally { server.close(); }
  }
});

it('serves read-only, time-bounded totals to an administrator and a delegated reader in separate station and department scopes', async () => {
  const server = await fixture(true, true);
  const ledger = await recordedLedger(server);
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('Fixture must not call a provider'));
  try {
    const adminRow = server.db.getRow('users', 'usr-1')!;
    const secondRow = server.db.getRow('users', 'usr-4')!;
    server.db.writeRow('users', adminRow.id, { ...adminRow.d, stationId: 'gaza', departmentId: 'newsroom' }, adminRow.p, null);
    server.db.writeRow('roles', 'report-reader', { ...DEFAULT_ROLE_DEFINITIONS[0], id: 'report-reader',
      roleCode: 'REPORT_READER', isSystemRole: false, screens: ['reports'], permissions: [AI_USAGE_REPORT_PERMISSION] }, 300, null);
    server.db.writeRow('users', secondRow.id, { ...secondRow.d, customRoleId: 'report-reader',
      stationId: 'beirut', departmentId: 'newsroom' }, secondRow.p, null);
    const admin = await loginAgent(server.app, adminRow.d.email);
    const second = await loginAgent(server.app, secondRow.d.email);
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');

    const from = Date.parse('2026-12-08T00:00:00.000Z');
    const until = Date.parse('2026-12-10T00:00:00.000Z');
    const seed = {
      requestId: 'report-story-fixture', attemptId: 'report-attempt-fixture',
      actorId: 'usr-2', stationId: 'gaza', departmentId: 'newsroom', at: from,
      provider: 'openai', modelId: 'internal-model-fixture', feature: 'internal-feature-fixture',
      outcome: 'success', usage: { input: 20 },
      cost: { kind: 'actual', amount: '0', currency: 'USD' },
    } satisfies AiUsageAttempt;
    const dbId = server.db.dbId;
    const add = async (row: AiUsageAttempt) => {
      const fact = { ...row, databaseId: dbId, privatePrompt: 'never-return-this-text' };
      expect(await recordAiUsageAttempt(ledger.store, { ...fact, active: true }, fact)).toEqual({ kind: 'recorded' });
    };
    const reserve = (row: AiUsageAttempt) => server.db.transaction(() => server.db.reserveAiUsageAttempt(row));
    await add(seed);
    await add({ ...seed, attemptId: 'report-fallback-fixture', provider: 'gemini', at: until - 1,
      outcome: 'failure', usage: {}, cost: { kind: 'estimated', amount: '0.000000000017', currency: 'EUR',
        pricedAt: from, priceRef: 'internal-price-fixture' } });
    reserve({ ...seed, requestId: 'report-reserved-fixture', attemptId: 'reserved-attempt-fixture',
      at: from + 2, outcome: 'unknown', usage: {}, cost: { kind: 'unknown' } });
    await add({ ...seed, requestId: 'before', attemptId: 'before', at: from - 1 });
    await add({ ...seed, requestId: 'after', attemptId: 'after', at: until });
    await add({ ...seed, requestId: 'other-station', attemptId: 'other-station', stationId: 'beirut', usage: { input: 88 } });
    await add({ ...seed, requestId: 'other-department', attemptId: 'other-department', departmentId: 'production' });
    await add({ ...seed, requestId: 'foreign-corrupt', attemptId: 'foreign-corrupt', stationId: 'istanbul' });
    await ledger.query('UPDATE ai_usage_attempt_facts SET fact = ? WHERE attempt_id = ? RETURNING attempt_id',
      ['private-corruption-fixture', 'foreign-corrupt']);

    await request(server.app).get(adminEndpoint + period).expect(401);
    await editor.get(adminEndpoint + period).expect(403);
    await admin.get(adminEndpoint + period + '&stationId=beirut').expect(403);
    await admin.get(adminEndpoint + period + '&departmentId=production').expect(403);
    await admin.get(adminEndpoint + period + '&actorId=usr-2').expect(400);
    await admin.get(adminEndpoint + '?from=2026-12-01&until=2027-01-02').expect(400);

    const rev = server.db.currentRev();
    const response = await admin.get(adminEndpoint + period + '&stationId=gaza&departmentId=newsroom').expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.data).toMatchObject({
      coverage: 'recorded-attempts-only', reservations: 1,
      scope: { stationName: 'غزة', departmentName: 'غرفة التحرير' },
      totals: { requests: 2, attempts: 3, outcomes: { success: 1, failure: 1, unknown: 1 },
        tokens: { input: { sum: '20', known: 1, unknown: 2 } },
        cost: { unknown: 1, byCurrency: [
          { currency: 'EUR', actual: { amount: null }, estimated: { amount: '0.000000000017' } },
          { currency: 'USD', actual: { amount: '0' }, estimated: { amount: null } },
        ] },
      },
      providers: [{ provider: 'gemini', totals: { attempts: 1 } }, { provider: 'openai', totals: { attempts: 2 } }],
    });
    expect(response.text).not.toMatch(/usr-|fixture|never-return|priceRef|modelId|feature|corruption/);
    expect(server.db.currentRev()).toBe(rev);
    expect((await second.get(adminEndpoint + period).expect(200)).body.data.totals).toMatchObject({
      attempts: 1, tokens: { input: { sum: '88' } },
    });
    expect((await admin.get(adminEndpoint + '?from=2026-12-20&until=2027-01-20').expect(200)).body.data.totals.attempts).toBe(0);
    expect((await admin.get(availabilityEndpoint).expect(200)).body.data.available).toBe(true);
    await second.get('/api/v1/admin/runtime').expect(403);
    await second.get('/api/v1/reports/news').expect(403);

    await ledger.query('UPDATE ai_usage_attempt_facts SET fact = ? WHERE attempt_id = ? RETURNING attempt_id',
      ['private-corruption-fixture', seed.attemptId]);
    const unavailable = await admin.get(adminEndpoint + period).expect(503);
    expect(unavailable.body).toMatchObject({ code: 'AI_USAGE_UNAVAILABLE' });
    expect(unavailable.text).not.toContain('private-corruption-fixture');

    const latest = server.db.getRow('users', secondRow.id)!;
    server.db.writeRow('users', latest.id, { ...latest.d, customRoleId: undefined }, latest.p, null);
    await second.get(adminEndpoint + period).expect(403);
    expect(fetch).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); await ledger.close(); server.close(); }
});


it('rechecks the administrative session after the ledger read before releasing totals', async () => {
  const server = await fixture(true, true);
  try {
    const row = server.db.getRow('users', 'usr-1')!;
    server.db.writeRow('users', row.id, { ...row.d, stationId: 'gaza', departmentId: 'newsroom' }, row.p, null);
    const account = await loginAgent(server.app, row.d.email);
    const session = server.db.listSessions(new Date().toISOString()).find(entry => entry.userId === row.id)!;
    const read = server.db.readAiAdminUsageFacts.bind(server.db);
    const fixtureRead = vi.spyOn(server.db, 'readAiAdminUsageFacts').mockImplementationOnce(async (...args) => {
      const result = await read(...args);
      server.db.deleteSession(session.id);
      return result;
    });
    try {
      const response = await account.get(adminEndpoint + period).expect(403);
      expect(fixtureRead).toHaveBeenCalledOnce();
      expect(response.body.data).toBeUndefined();
    } finally { fixtureRead.mockRestore(); }
  } finally { server.close(); }
});


it('edits the dedicated reader grant in the versioned permission editor and enforces page and module exclusions', async () => {
  const server = await fixture(true, true);
  try {
    const { db, app } = server;
    const roleId = 'usage-delegated-reader';
    const role = { ...DEFAULT_ROLE_DEFINITIONS[0], id: roleId, roleCode: 'USAGE_DELEGATED_READER',
      isSystemRole: false, screens: ['reports'], permissions: [] };
    db.writeRow('roles', roleId, role, 300, null);
    const readerRow = db.getRow('users', 'usr-4')!;
    db.writeRow('users', readerRow.id, { ...readerRow.d, customRoleId: roleId, stationId: 'gaza', departmentId: 'newsroom' }, readerRow.p, null);
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const reader = await loginAgent(app, readerRow.d.email);
    const report = () => reader.get(adminEndpoint + period);
    const available = () => reader.get(availabilityEndpoint);
    const setPermission = async (permissions: string[]) => {
      const snapshot = (await admin.get('/api/v1/admin/permissions').expect(200)).body.data;
      await admin.put('/api/v1/admin/permissions').set('X-NRCS-Client', 'web')
        .send({ version: snapshot.version, kind: 'role', id: roleId, permissions }).expect(200);
    };
    await report().expect(403);
    await available().expect(200, unavailableReport);
    await setPermission([AI_USAGE_REPORT_PERMISSION]);
    expect((await reader.get('/api/v1/auth/me').expect(200)).body.permissions).toEqual([AI_USAGE_REPORT_PERMISSION]);
    expect((await available().expect(200)).headers['cache-control']).toBe('no-store');
    await report().expect(200);
    await reader.get('/api/v1/admin/runtime').expect(403);
    await reader.get('/api/v1/admin/permissions').expect(403);
    await reader.get('/api/v1/reports/news').expect(403);
    await reader.get(adminEndpoint + period + '&stationId=beirut').expect(403);
    await reader.get(adminEndpoint + period + '&departmentId=production').expect(403);

    const current = db.getRow('roles', roleId)!;
    db.writeRow('roles', roleId, { ...current.d, screens: ['news'] }, current.p, null);
    await available().expect(200, unavailableReport);
    await report().expect(403);
    db.writeRow('roles', roleId, current.d, current.p, null);

    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', 'singleton', { ...settings.d, moduleAccess: {
      ...settings.d.moduleAccess, reports: { mode: 'everyone', scopes: [
        { stationId: 'gaza', departmentId: 'newsroom', mode: 'disabled' },
      ] },
    } }, settings.p, null);
    await available().expect(200, unavailableReport);
    await report().expect(403);
    db.writeRow('settings', 'singleton', settings.d, settings.p, null);
    await report().expect(200);
    await setPermission([AI_USAGE_REPORT_PERMISSION, 'news.view']);
    await reader.get('/api/v1/reports/news').expect(403);
    await setPermission([AI_USAGE_REPORT_PERMISSION]);

    // Real permission editing during an in-flight rollup leaves the signed-in account at 403.
    const read = db.readAiAdminUsageFacts.bind(db);
    const pause = vi.spyOn(db, 'readAiAdminUsageFacts').mockImplementationOnce(async (...args) => {
      const rows = await read(...args);
      await setPermission([]);
      return rows;
    });
    try {
      const revoked = await report().expect(403);
      expect(pause).toHaveBeenCalledOnce();
      expect(revoked.body.data).toBeUndefined();
    } finally { pause.mockRestore(); }
    await available().expect(200, unavailableReport);
    await report().expect(403);
  } finally { server.close(); }
});

it('requires a Reports screen even for a custom administrator with the grant and write-settings permission', async () => {
  const server = await fixture(true, true);
  try {
    const { db, app } = server;
    const roleId = 'scoped-settings-admin';
    db.writeRow('roles', roleId, { ...DEFAULT_ROLE_DEFINITIONS[0], id: roleId, roleCode: 'SCOPED_SETTINGS_ADMIN',
      isSystemRole: false, screens: ['settings'], permissions: ['system.settings', AI_USAGE_REPORT_PERMISSION] }, 300, null);
    const row = db.getRow('users', 'usr-4')!;
    db.writeRow('users', row.id, { ...row.d, role: 'ADMIN', customRoleId: roleId,
      stationId: 'gaza', departmentId: 'newsroom' }, row.p, null);
    const admin = await loginAgent(app, row.d.email);
    await admin.get('/api/v1/admin/runtime').expect(200);
    await admin.get(availabilityEndpoint).expect(200, unavailableReport);
    await admin.get(adminEndpoint + period).expect(403);
  } finally { server.close(); }
});


it('records latency only after a completed connector response and reports the same scoped rollup on both views', async () => {
  const server = await fixture(true, true, {
    OPENAI_API_KEY: 'latency-only-in-memory-key', OPENROUTER_API_KEY: 'usage-latency-test-fixture-key',
  });
  const expectedOpenAi = JSON.stringify({
    status: 'completed', output: [{ type: 'message', id: 'msg_fixture_latency', role: 'assistant', content: [
      { type: 'output_text', annotations: [], text: '{"suggestions":[{"title":"رد الاختبار الخاص","reason":"تجربة"}]}' },
    ] }],
  });
  const fetch = vi.fn()
    .mockImplementationOnce(async () => new Response(new ReadableStream({
      async start(controller) {
        // Resolve the headers immediately. The provider body completes later.
        await delay(30);
        controller.enqueue(new TextEncoder().encode(expectedOpenAi));
        controller.close();
      },
    }), { headers: { 'Content-Type': 'application/json' } }))
    .mockResolvedValueOnce(Response.json({
      // The documented provider body is readable, but the Copilot rejects the truncated output.
      choices: [{ finish_reason: 'length', message: { content: 'private raw truncated output' } }],
    }))
    .mockRejectedValueOnce(new TypeError('private transport failure'));
  vi.stubGlobal('fetch', fetch);
  try {
    const { db, app } = server;
    for (const id of ['usr-1', 'usr-2']) {
      const row = db.getRow('users', id)!;
      db.writeRow('users', id, { ...row.d, stationId: 'gaza', departmentId: 'newsroom' }, row.p, null);
    }
    const editor = await loginAgent(app, 'editor@akhbar.tv');
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const post = (provider: string, key = Date.now() + '.' + randomUUID()) => editor.post('/api/v1/ai/copilot')
      .set('X-NRCS-Client', 'web').set('Idempotency-Key', key)
      .send({ mode: 'IDEAS', provider, title: 'نص طلب قياس خاص' });
    const key = Date.now() + '.' + randomUUID();
    await post('openai', key).expect(200);
    await post('openai', key).expect(409);
    await post('openrouter').expect(502);
    await post('openai').expect(502);
    expect(fetch).toHaveBeenCalledTimes(3);

    const facts = db.readAiUsageFacts('["usr-2","gaza","newsroom"]', 4).map(row => JSON.parse(row.fact!) as AiUsageAttempt);
    const successful = facts.find(row => row.outcome === 'success')!;
    const failed = facts.find(row => row.outcome === 'failure')!;
    const pending = facts.find(row => row.outcome === 'unknown')!;
    for (const record of [successful, failed]) {
      expect(Number.isSafeInteger(record.latencyMs)).toBe(true);
      expect(record.latencyMs).toBeGreaterThanOrEqual(0);
    }
    expect(successful.latencyMs).toBeGreaterThanOrEqual(20);
    expect(pending).not.toHaveProperty('latencyMs');
    expect(JSON.stringify(facts)).not.toMatch(/latency-only-in-memory-key|نص طلب قياس خاص|رد الاختبار الخاص|private raw|private transport|msg_fixture_latency/);

    const firstDay = new Date(Math.min(...facts.map(row => row.at))).toISOString().slice(0, 10);
    const lastDay = new Date(Math.max(...facts.map(row => row.at))).toISOString().slice(0, 10);
    const dates = '?from=' + firstDay + '&until=' + new Date(Date.parse(lastDay) + 86_400_000).toISOString().slice(0, 10);
    await editor.get(adminEndpoint + dates).expect(403);
    await admin.get(adminEndpoint + dates + '&stationId=beirut').expect(403);
    for (const [account, route] of [[admin, adminEndpoint], [editor, endpoint]] as const) {
      const response = await account.get(route + dates).expect(200);
      expect(response.body.data).toMatchObject({ totals: {
        latency: { measured: 2, unmeasured: 1, p50Ms: Math.min(successful.latencyMs!, failed.latencyMs!),
          p95Ms: Math.max(successful.latencyMs!, failed.latencyMs!) },
        outcomes: { success: 1, failure: 1, unknown: 1 },
      }, providers: [
        { provider: 'openai', totals: { latency: { measured: 1, unmeasured: 1, p95Ms: successful.latencyMs! } } },
        { provider: 'openrouter', totals: { latency: { measured: 1, unmeasured: 0, p95Ms: failed.latencyMs! } } },
      ] });
      expect(response.text).not.toMatch(/attemptId|requestId|modelId|fixture_latency|private|نص طلب قياس خاص/);
    }
  } finally { vi.unstubAllGlobals(); server.close(); }
});


it('classifies trustworthy connector signals, preserves uncertain reservations, and exposes only scoped counts', async () => {
  const server = await fixture(true, true, {
    OPENAI_API_KEY: 'private-classification-openai-key', OPENROUTER_API_KEY: 'private-classification-router-key',
  });
  const deadline = AbortSignal.timeout.bind(AbortSignal);
  const clock = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => deadline(ms === 30_000 ? 100 : ms));
  const readTimeout = (_url: unknown, options?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    const signal = options?.signal!;
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ private: 'classification raw provider payload' }, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ private: 'classification raw provider payload' }, { status: 503 }))
    .mockImplementationOnce(readTimeout)
    .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"suggestions":[]}' } }] }))
    .mockResolvedValueOnce(new Response('{not JSON: classification raw provider payload', { headers: { 'Content-Type': 'application/json' } }))
    .mockRejectedValueOnce(new TypeError('classification socket was lost'))
    .mockResolvedValueOnce(new Response(new ReadableStream({ start: stream => stream.error(new TypeError('classification body missing')) })))
    .mockResolvedValueOnce(Response.json({}, { status: 504 }))
    .mockRejectedValueOnce(new DOMException('an injected error without owned deadline expiry', 'TimeoutError'));
  vi.stubGlobal('fetch', fetch);
  try {
    const { db, app } = server;
    for (const id of ['usr-1', 'usr-2']) {
      const row = db.getRow('users', id)!;
      db.writeRow('users', id, { ...row.d, stationId: 'gaza', departmentId: 'newsroom' }, row.p, null);
    }
    const editor = await loginAgent(app, 'editor@akhbar.tv');
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const cases = [
      ['openai', 502], ['openrouter', 502], ['openrouter', 502], ['openrouter', 200],
      ['openrouter', 502], ['openai', 502], ['openrouter', 502], ['openrouter', 502], ['openrouter', 502],
    ] as const;
    const post = (provider: string, key: string) => editor.post('/api/v1/ai/copilot')
      .set('X-NRCS-Client', 'web').set('Idempotency-Key', key)
      .send({ mode: 'IDEAS', provider, title: 'private classification prompt' });
    for (const [provider, status] of cases) {
      const key = Date.now() + '.' + randomUUID();
      const response = await post(provider, key).expect(status);
      expect(response.text).not.toMatch(/classification raw provider payload|classification socket|private-classification/);
      await post(provider, key).expect(409);
    }
    expect(fetch).toHaveBeenCalledTimes(cases.length);

    const facts = db.readAiUsageFacts('["usr-2","gaza","newsroom"]', cases.length + 1).map(row => JSON.parse(row.fact!) as AiUsageAttempt);
    expect(facts).toHaveLength(cases.length);
    expect(facts.filter(row => row.outcome === 'unknown')).toHaveLength(5);
    expect(facts.filter(row => row.outcome === 'unknown').every(row => row.cost.kind === 'unknown' && row.latencyMs === undefined)).toBe(true);
    expect(facts.filter(row => row.classification === 'rate-limited')).toHaveLength(1);
    expect(facts.filter(row => row.classification === 'upstream-timeout')).toHaveLength(2);
    expect(JSON.stringify(facts)).not.toMatch(/raw provider payload|socket|missing|classif.*prompt|private-classification|injected error|httpStatus|response/);
    const start = new Date(Math.min(...facts.map(row => row.at))).toISOString().slice(0, 10);
    const last = new Date(Math.max(...facts.map(row => row.at))).toISOString().slice(0, 10);
    const dates = '?from=' + start + '&until=' + new Date(Date.parse(last) + 86_400_000).toISOString().slice(0, 10);
    const classifications = { classified: 8, unclassified: 1, counts: {
      completed: 0, 'valid-empty': 1, 'rate-limited': 1, 'insufficient-credit': 0, 'upstream-timeout': 2,
      'provider-failure': 1, 'provider-invalid': 1, 'delivery-unknown': 2,
    } };
    await editor.get(adminEndpoint + dates).expect(403);
    await admin.get(adminEndpoint + dates + '&departmentId=production').expect(403);
    const aggregated = await admin.get(adminEndpoint + dates).expect(200);
    expect(aggregated.body.data).toMatchObject({
      reservations: 5, totals: {
        attempts: 9, requests: 9, outcomes: { success: 1, failure: 3, unknown: 5 }, classifications,
      }, providers: [
        { provider: 'openai', totals: { classifications: { classified: 2, counts: { 'rate-limited': 1, 'delivery-unknown': 1 } } } },
        { provider: 'openrouter', totals: { classifications: { classified: 6, unclassified: 1, counts: { 'upstream-timeout': 2 } } } },
      ],
    });
    expect((await editor.get(endpoint + dates).expect(200)).body.data.totals.classifications).toEqual(classifications);
    expect(aggregated.text).not.toMatch(/private|modelId|attemptId|raw provider|httpStatus/);
  } finally { clock.mockRestore(); vi.unstubAllGlobals(); server.close(); }
});


it('authorizes CSV and PDF from the same scoped view and rechecks the separate grant after reading', async () => {
  const server = await fixture(true, true);
  const ledger = await recordedLedger(server);
  const noOutbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('CSV fixture forbids outbound requests'));
  try {
    const { db, app } = server;
    const roleId = 'usage-exporter-fixture';
    const exportOnly = 'usage-export-only-fixture';
    const screens = ['reports'];
    const template = { ...DEFAULT_ROLE_DEFINITIONS[0], isSystemRole: false, screens };
    db.writeRow('roles', roleId, { ...template, id: roleId, roleCode: 'USAGE_EXPORTER', permissions: [AI_USAGE_REPORT_PERMISSION] }, 300, null);
    db.writeRow('roles', exportOnly, { ...template, id: exportOnly, roleCode: 'USAGE_EXPORT_WITHOUT_READ', permissions: [AI_USAGE_EXPORT_PERMISSION] }, 301, null);

    const stationName = ' \u202e=1+1';
    const departmentName = '\t＋1+1';
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d,
      stations: [{ id: 'gaza', name: stationName }, { id: 'beirut', name: 'بيروت' }],
      departments: departmentsOf(settings.d).map(d => d.id === 'newsroom' ? { ...d, name: departmentName } : d),
    }, settings.p, null);
    for (const [id, customRoleId] of [['usr-1', undefined], ['usr-2', roleId], ['usr-3', exportOnly]] as const) {
      const row = db.getRow('users', id)!;
      db.writeRow('users', row.id, { ...row.d, customRoleId, stationId: 'gaza', departmentId: 'newsroom' }, row.p, null);
    }
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const reader = await loginAgent(app, 'editor@akhbar.tv');
    const exportWithoutRead = await loginAgent(app, 'journalist@akhbar.tv');
    const setPermission = async (permissions: string[]) => {
      const snapshot = (await admin.get('/api/v1/admin/permissions').expect(200)).body.data;
      await admin.put('/api/v1/admin/permissions').set('X-NRCS-Client', 'web')
        .send({ version: snapshot.version, kind: 'role', id: roleId, permissions }).expect(200);
    };
    const dates = { from: '2026-12-08', until: '2026-12-10' };
    const reportUrl = adminEndpoint + period;
    const add = async (record: AiUsageAttempt) => {
      const fact = { ...record, databaseId: db.dbId, promptText: 'csv-private-source-text' };
      expect(await recordAiUsageAttempt(ledger.store, { ...fact, active: true }, fact)).toEqual({ kind: 'recorded' });
    };
    const base: AiUsageAttempt = {
      requestId: 'export-private-request', attemptId: 'export-private-attempt', actorId: 'usr-2',
      stationId: 'gaza', departmentId: 'newsroom', provider: 'openai', modelId: 'csv-private-model', feature: 'csv-private-feature',
      at: Date.parse('2026-12-09T12:00:00Z'), outcome: 'success', classification: 'completed',
      usage: { input: Number.MAX_SAFE_INTEGER }, latencyMs: 12, cost: { kind: 'actual', amount: '12345.123456789012', currency: 'USD' },
    };
    await add(base);
    await add({ ...base, requestId: 'estimated-request', attemptId: 'estimated-attempt', provider: 'openrouter',
      classification: 'valid-empty', usage: { input: 3, output: 0 }, latencyMs: 45,
      cost: { kind: 'estimated', amount: '0.000000000056', currency: 'EUR', priceRef: 'csv-private-price', pricedAt: base.at } });
    await add({ ...base, requestId: 'unclassified-request', attemptId: 'unclassified-attempt', provider: 'openrouter',
      outcome: 'unknown', classification: undefined, usage: {}, latencyMs: undefined, cost: { kind: 'unknown' } });
    await add({ ...base, requestId: 'out-of-scope-request', attemptId: 'out-of-scope-attempt', stationId: 'beirut',
      cost: { kind: 'actual', amount: '975311331', currency: 'USD' } });

    const requestCsv = (account: typeof admin, fingerprint: string, filters: Record<string, string> = {}) => account
      .post(AI_USAGE_CSV_ENDPOINT).set('X-NRCS-Client', 'web').send({ ...dates, fingerprint, ...filters });
    const requestPdf = (account: typeof admin, fingerprint: string, filters: Record<string, string> = {}) => account
      .post(AI_USAGE_PDF_CHECK_ENDPOINT).set('X-NRCS-Client', 'web').send({ ...dates, fingerprint, ...filters });
    const adminView = (await admin.get(reportUrl).expect(200)).body;
    expect(adminView.exportFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect((await reader.get(reportUrl).expect(200)).body.exportFingerprint).toBeUndefined();
    await requestCsv(reader, adminView.exportFingerprint).expect(403);
    await requestCsv(exportWithoutRead, adminView.exportFingerprint).expect(403);
    await requestPdf(reader, adminView.exportFingerprint).expect(403);
    await requestPdf(exportWithoutRead, adminView.exportFingerprint).expect(403);
    await exportWithoutRead.get(reportUrl).expect(403);
    await setPermission([AI_USAGE_REPORT_PERMISSION, AI_USAGE_EXPORT_PERMISSION]);
    const visible = (await reader.get(reportUrl).expect(200)).body;
    expect(visible.data).toEqual(adminView.data);
    expect(visible.exportFingerprint).not.toBe(adminView.exportFingerprint);
    await requestCsv(reader, adminView.exportFingerprint).expect(409);
    await requestCsv(reader, visible.exportFingerprint, { departmentId: 'production' }).expect(403);
    await requestCsv(reader, visible.exportFingerprint, { stationId: 'beirut' }).expect(403);
    await requestCsv(reader, visible.exportFingerprint, { until: '2027-01-20' }).expect(400);
    await requestPdf(reader, adminView.exportFingerprint).expect(409);
    await requestPdf(reader, visible.exportFingerprint, { departmentId: 'production' }).expect(403);
    await requestPdf(reader, visible.exportFingerprint, { stationId: 'beirut' }).expect(403);
    await requestPdf(reader, visible.exportFingerprint, { until: '2027-01-20' }).expect(400);

    const rev = db.currentRev();
    const response = await requestCsv(reader, visible.exportFingerprint).buffer(true).expect(200);
    const pdfCheck = await requestPdf(reader, visible.exportFingerprint).expect(204);
    expect(pdfCheck.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(pdfCheck.text).toBe('');
    expect(pdfCheck.headers['content-disposition']).toBeUndefined();
    expect(db.currentRev()).toBe(rev);
    expect(response.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(response.headers['content-disposition']).toBe('attachment; filename="madar-ai-usage-2026-12-08-2026-12-10.csv"');
    expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    const csv = response.text;
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const [header, ...rows] = csv.slice(1).split('\r\n').map(line =>
      [...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(match => match[1].replace(/""/g, '"')));
    expect(header).toEqual([
      'coverage', 'from_utc_inclusive', 'until_utc_exclusive', 'station', 'department',
      'scope', 'provider', 'metric', 'currency', 'value', 'known_attempts', 'unknown_attempts',
    ]);
    expect(rows.every(row => row[0] === visible.data.coverage && row[1] === dates.from && row[2] === dates.until &&
      row[3] === "'" + stationName && row[4] === "'" + departmentName)).toBe(true);
    const metric = (name: string, currency = '', provider = '') =>
      rows.find(row => row[7] === name && row[8] === currency && row[6] === provider)?.slice(9);
    expect(metric('attempts')).toEqual(['3', '', '']);
    expect(metric('cost.actual', 'USD')).toEqual(['12345.123456789012', '1', '']);
    expect(metric('cost.actual', 'EUR')).toEqual(['', '0', '']);
    expect(metric('cost.estimated', 'EUR')).toEqual(['0.000000000056', '1', '']);
    expect(metric('cost.unknown_attempts')).toEqual(['1', '', '']);
    expect(metric('tokens.input')).toEqual(['9007199254740994', '2', '1']);
    expect(metric('tokens.output')).toEqual(['0', '1', '2']);
    expect(metric('tokens.total')).toEqual(['', '0', '3']);
    expect(metric('latency.p95_ms')).toEqual(['45', '2', '1']);
    expect(metric('classifications.unclassified')).toEqual(['1', '', '']);
    expect(metric('classifications.valid-empty', '', 'openrouter')).toEqual(['1', '', '']);
    expect(csv).not.toMatch(/csv-private|export-private|out-of-scope|975311331|بيروت|usr-2/);

    await add({ ...base, requestId: 'new-request', attemptId: 'new-attempt' });
    const stale = await requestCsv(reader, visible.exportFingerprint).expect(409);
    expect(stale.body.code).toBe('AI_USAGE_REPORT_CHANGED');
    expect(stale.headers['content-disposition']).toBeUndefined();
    expect((await requestPdf(reader, visible.exportFingerprint).expect(409)).body.code).toBe('AI_USAGE_REPORT_CHANGED');

    const read = db.readAiAdminUsageFacts.bind(db);
    for (const requestExport of [requestCsv, requestPdf]) {
      await setPermission([AI_USAGE_REPORT_PERMISSION, AI_USAGE_EXPORT_PERMISSION]);
      const fresh = (await reader.get(reportUrl).expect(200)).body;
      const revoke = vi.spyOn(db, 'readAiAdminUsageFacts').mockImplementationOnce(async (...args) => {
        expect(args[4]).toBe(5001);
        const result = await read(...args);
        await setPermission([AI_USAGE_REPORT_PERMISSION]);
        return result;
      });
      try {
        const denied = await requestExport(reader, fresh.exportFingerprint).expect(403);
        expect(revoke).toHaveBeenCalledOnce();
        expect(denied.headers['content-disposition']).toBeUndefined();
        expect(denied.text).not.toMatch(/12345|9007199|csv-private/);
      } finally { revoke.mockRestore(); }
      expect((await reader.get(reportUrl).expect(200)).body.exportFingerprint).toBeUndefined();
    }
    expect(noOutbound).not.toHaveBeenCalled();
  } finally { noOutbound.mockRestore(); await ledger.close(); server.close(); }
});


it('shows one station warning per reached UTC period through the current authenticated Copilot scope', async () => {
  const server = await fixture(true, false, {
    OPENROUTER_API_KEY: 'fake-station-cap-key', AI_DAILY_REQUESTS: '10',
    AI_REQUEST_LIMITS: '{"station":{"daily":1,"monthly":1},"organization":{"monthly":5}}',
  });
  const provider = vi.fn(async () => Response.json({
    choices: [{ finish_reason: 'stop', message: { content: '{"suggestions":[]}' } }],
  }));
  vi.stubGlobal('fetch', provider);
  try {
    const { db, app } = server;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d,
      stations: [
        { id: 'site-one', name: 'private station one label', linkedIds: [] },
        { id: 'site-two', name: 'private station two label', linkedIds: [] },
      ],
    }, settings.p, null);
    for (const [id, stationId, role] of [
      ['usr-2', 'site-one', undefined], ['usr-4', 'site-one', undefined],
      ['usr-3', 'site-two', undefined], ['usr-5', 'site-one', 'VIEWER'],
    ] as const) {
      const row = db.getRow('users', id)!;
      db.writeRow('users', row.id, { ...row.d, stationId, ...(role ? { role, customRoleId: undefined, customPermissions: [] } : {}) }, row.p, null);
    }
    const [editor, producer, foreign, volunteer] = await Promise.all(['usr-2', 'usr-4', 'usr-3', 'usr-5']
      .map(id => loginAgent(app, db.getRow('users', id)!.d.email)));
    const route = '/api/v1/ai/status';
    const take = (account: typeof editor, key: string) => account.post('/api/v1/ai/copilot')
      .set('X-NRCS-Client', 'web').set('Idempotency-Key', key)
      .send({ provider: 'openrouter', mode: 'IDEAS', title: 'private cap input' });
    const keys = [Date.now() + '.' + randomUUID(), Date.now() + '.' + randomUUID()];
    expect((await editor.get(route).expect(200)).body.budget.stationNotices).toBeUndefined();
    const responses = await Promise.all([take(editor, keys[0]), take(producer, keys[1])]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 429]);
    const accepted = responses.findIndex(response => response.status === 200);
    const notices = responses[accepted].body.budget.stationNotices;
    expect(notices).toEqual([
      { period: 'daily', resetsAt: expect.stringMatching(/T00:00:00\.000Z$/) },
      { period: 'monthly', resetsAt: expect.stringMatching(/-01T00:00:00\.000Z$/) },
    ]);
    expect(responses[1 - accepted].body.code).toBe('AI_SCOPED_BUDGET');
    expect(provider).toHaveBeenCalledTimes(1);
    const admitted = [editor, producer][accepted];
    const state = db.getMeta('ai_daily_request_budget');
    expect((await take(admitted, keys[accepted]).expect(409)).body.code).toBe('AI_REQUEST_ALREADY_RESERVED');
    for (const caller of [editor, producer, editor]) {
      const status = await caller.get(route).expect(200);
      expect(status.headers['cache-control']).toBe('no-store');
      expect(status.body.budget.stationNotices).toEqual(notices);
      expect(JSON.stringify(notices)).not.toMatch(/site-one|site-two|private|usr-|limit|count|apiKey/);
    }
    for (const caller of [foreign, volunteer]) {
      expect((await caller.get(route + '?stationId=site-one').expect(200)).body.budget.stationNotices).toBeUndefined();
    }
    const admittedProfile = db.getRow('users', accepted === 0 ? 'usr-2' : 'usr-4')!;
    db.writeRow('users', admittedProfile.id, { ...admittedProfile.d, stationId: 'site-two' }, admittedProfile.p, null);
    expect((await admitted.get(route + '?stationId=site-one').expect(200)).body.budget.stationNotices).toBeUndefined();
    expect(db.getMeta('ai_daily_request_budget')).toBe(state);
    expect(provider).toHaveBeenCalledTimes(1);
  } finally { vi.unstubAllGlobals(); server.close(); }
});

it('keeps the station warning projections stable across budget instances and expires each UTC window independently', async () => {
  const server = await fixture(false, false, {
    AI_DAILY_REQUESTS: '10', AI_REQUEST_LIMITS: '{"station":{"daily":1,"monthly":1}}',
  });
  try {
    const at = Date.parse('2026-12-30T23:59:58Z');
    const scope = { stationId: 'scope-a', departmentId: 'dept-a', feature: 'IDEAS' };
    const options = { now: at, scope, noticeStation: scope.stationId };
    const first = createAiBudget(server.db, server.config.aiUsage);
    expect(first.take('first-fixture-account', 'EDITOR', options).budget.stationNotices).toEqual([
      { period: 'daily', resetsAt: '2026-12-31T00:00:00.000Z' },
      { period: 'monthly', resetsAt: '2027-01-01T00:00:00.000Z' },
    ]);
    const reloaded = createAiBudget(server.db, server.config.aiUsage);
    expect(reloaded.status('second-fixture-account', 'EDITOR', at + 500, 'scope-a').stationNotices).toEqual(
      first.status('first-fixture-account', 'EDITOR', at, 'scope-a').stationNotices,
    );
    expect(reloaded.status('second-fixture-account', 'EDITOR', at + 3_000, 'scope-a').stationNotices).toEqual([
      { period: 'monthly', resetsAt: '2027-01-01T00:00:00.000Z' },
    ]);
    expect(reloaded.status('second-fixture-account', 'EDITOR', at + 3_000, 'scope-b').stationNotices).toBeUndefined();
    expect(reloaded.status('second-fixture-account', 'EDITOR', Date.parse('2027-01-01T00:00:00.000Z'), 'scope-a').stationNotices).toBeUndefined();
    expect(reloaded.take('second-fixture-account', 'EDITOR', {
      ...options, noticeStation: 'scope-a', scope: { ...scope, stationId: 'scope-b' },
    }).budget.stationNotices).toBeUndefined();
  } finally { server.close(); }
});
