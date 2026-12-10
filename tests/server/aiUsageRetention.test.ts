import { expect, it, vi } from 'vitest';
import { createTestServer } from '../helpers';
import type { AiUsageAttempt } from '../../src/server/aiUsageRollup';
import { AI_COPILOT_REQUEST_PREFIX } from '../../src/server/aiBudget';
import { aiUsageRequestScope } from '../../src/server/aiUsageRollup';
import { loadConfig } from '../../src/server/config';
import { runScheduledWrites } from '../../src/server/scheduledBusinessWrites';
import Database from 'better-sqlite3';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { AI_USAGE_RETENTION_SQLITE_SCHEMA, AI_USAGE_SCHEMA } from '../../src/server/aiUsageSchema';
import { TRANSFER_TABLES } from '../../src/server/databaseTransfer';
import { NewsroomDatabase } from '../../src/server/db';

const DAY = 86_400_000;
const attempt = (id: string, at: number, outcome: 'success' | 'unknown' = 'success'): AiUsageAttempt => ({
  requestId: `request-${id}`, attemptId: `attempt-${id}`, actorId: 'usr-2', stationId: 'station-1',
  departmentId: 'department-1', provider: 'openai', modelId: 'gpt-4.1-mini', feature: 'ideas', at,
  outcome, usage: outcome === 'unknown' ? {} : { input: 20, output: 5, total: 25 },
  cost: outcome === 'unknown' ? { kind: 'unknown' } : { kind: 'actual', currency: 'USD', amount: '0.01' },
  ...(outcome === 'success' ? { classification: 'completed' as const } : {}),
});

async function settle(db: NewsroomDatabase, row: AiUsageAttempt) {
  const reserved = { ...row, outcome: 'unknown' as const, usage: {}, cost: { kind: 'unknown' as const }, classification: undefined };
  const fence = db.transaction(() => db.reserveAiUsageAttempt(reserved));
  expect(await db.settleAiUsageAttempt(fence, reserved, {
    outcome: 'success', usage: row.usage, cost: row.cost, classification: 'completed',
  })).toBe(true);
}

it('prunes only old settled facts in bounded batches and leaves reservations, idempotency receipts, and newsroom revisions intact', async () => {
  const server = await createTestServer({ AI_PERSONAL_USAGE_SUMMARY_ENABLED: 'true' });
  try {
    const now = Date.parse('2026-12-10T12:00:00.000Z');
    const old = attempt('old', now - 100 * DAY);
    const oldTwo = attempt('old-two', now - 100 * DAY);
    const pending = attempt('pending', now - 100 * DAY, 'unknown');
    const fresh = attempt('fresh', now - 10 * DAY);
    server.db.transaction(() => server.db.reserveAiUsageAttempt(pending));
    await settle(server.db, old);
    await settle(server.db, oldTwo);
    await settle(server.db, fresh);

    const receipt = AI_COPILOT_REQUEST_PREFIX + 'retention-fixture';
    const budgetLedger = JSON.stringify({ day: '2026-12-10', counts: { 'usr-2': 3 } });
    server.db.transaction(() => server.db.setMeta(receipt, JSON.stringify({ expiresAt: '2099-01-01T00:00:00.000Z' })));
    server.db.transaction(() => server.db.setMeta('ai_daily_request_budget', budgetLedger));
    const revision = server.db.currentRev();

    const scope = aiUsageRequestScope({ actorId: 'usr-2', stationId: 'station-1', departmentId: 'department-1' });
    const first = await runScheduledWrites(server.db, { job: 'aiUsageRetention', retentionDays: 90, now, batchSize: 1 }) as {
      deleted: number; remainingEligible: boolean; coverageFloor: number; elapsedMs: number;
    };
    expect(first).toMatchObject({ deleted: 1, remainingEligible: true });
    expect(first.coverageFloor).toBeLessThanOrEqual(now - 90 * DAY);
    expect(server.db.readAiUsageFacts(scope, 10).map(row => row.attempt_id).sort())
      .toEqual(['attempt-fresh', 'attempt-old-two', 'attempt-pending']);
    expect(server.db.getMeta(receipt)).not.toBeNull();
    expect(server.db.getMeta('ai_daily_request_budget')).toBe(budgetLedger);
    expect(server.db.currentRev()).toBe(revision);

    const second = await runScheduledWrites(server.db, { job: 'aiUsageRetention', retentionDays: 90, now, batchSize: 10 }) as {
      deleted: number; remainingEligible: boolean; coverageFloor: number; elapsedMs: number;
    };
    expect(second.deleted).toBe(1);
    expect(second.remainingEligible).toBe(false);
    const reservations = server.db.readAiUsageFacts(scope, 10);
    expect(reservations).toHaveLength(2);
    expect(server.db.getAiUsageRetentionFloor()).toBe(first.coverageFloor);
  } finally { vi.restoreAllMocks(); server.close(); }
});

it('backfills and indexes existing SQLite attempt timestamps while transfer includes both accounting tables', () => {
  const db = new Database(':memory:');
  try {
    const at = Date.parse('2026-01-02T03:04:05.000Z');
    db.exec(AI_USAGE_SCHEMA);
    db.prepare('INSERT INTO ai_usage_request_scopes (request_id, scope) VALUES (?, ?)').run('legacy-request', 'scope');
    db.prepare('INSERT INTO ai_usage_attempt_facts (attempt_id, request_id, fact, state) VALUES (?, ?, ?, ?)')
      .run('legacy-attempt', 'legacy-request', JSON.stringify({ at }), 'settled');
    db.exec(AI_USAGE_RETENTION_SQLITE_SCHEMA);
    expect(db.prepare('SELECT occurred_at FROM ai_usage_attempt_facts WHERE attempt_id = ?').get('legacy-attempt'))
      .toEqual({ occurred_at: at });
    expect(db.prepare('PRAGMA index_list(ai_usage_attempt_facts)').all()).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'idx_ai_usage_attempt_retention' }),
    ]));
    expect(TRANSFER_TABLES).toContain('ai_usage_request_scopes');
    expect(TRANSFER_TABLES).toContain('ai_usage_attempt_facts');
  } finally { db.close(); }
});

it('limits one scheduled pass to 250 indexed rows without publishing newsroom revisions on a large ledger', async () => {
  const server = await createTestServer();
  try {
    const now = Date.parse('2026-12-10T12:00:00.000Z');
    const raw = (server.db as unknown as { connection: Database.Database | { prepare: (sql: string) => { run: (...args: unknown[]) => unknown; get: (...args: unknown[]) => unknown } } }).connection;
    server.db.transaction(() => {
      for (let start = 0; start < 10_000; start += 500) {
        const count = Math.min(500, 10_000 - start);
        const scopes: unknown[] = [];
        const facts: unknown[] = [];
        for (let index = start; index < start + count; index++) {
          const requestId = `load-request-${index}`;
          scopes.push(requestId, '["fixture","station-1","department-1"]');
          facts.push(`load-attempt-${index}`, requestId, JSON.stringify({ at: now - 400 * DAY }), 'settled', now - 400 * DAY);
        }
        raw.prepare(`INSERT INTO ai_usage_request_scopes (request_id, scope) VALUES ${Array.from({ length: count }, () => '(?, ?)').join(',')}`).run(...scopes);
        raw.prepare(`INSERT INTO ai_usage_attempt_facts (attempt_id, request_id, fact, state, occurred_at) VALUES ${Array.from({ length: count }, () => '(?, ?, ?, ?, ?)').join(',')}`).run(...facts);
      }
    });
    const revision = server.db.currentRev();
    const result = await runScheduledWrites(server.db, { job: 'aiUsageRetention', retentionDays: 365, now, batchSize: 250 }) as {
      deleted: number; remainingEligible: boolean; coverageFloor: number; elapsedMs: number;
    };
    expect(result.deleted).toBe(250);
    expect(result.remainingEligible).toBe(true);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(result.elapsedMs).toBeLessThan(1000);
    expect(server.db.currentRev()).toBe(revision);
    expect(raw.prepare('SELECT count(*) AS n FROM ai_usage_attempt_facts').get()).toMatchObject({ n: 9_750 });
    if (process.env.AI_USAGE_RETENTION_TEST_METRICS === '1') {
      console.info('AI usage retention fixture', JSON.stringify({ inputRows: 10_000, deleted: result.deleted,
        elapsedMs: result.elapsedMs, newsroomRevisionDelta: server.db.currentRev() - revision }));
    }
  } finally { server.close(); }
});

const postgresUrl = process.env.POSTGRES_TEST_URL;
it.skipIf(!postgresUrl)('settles and prunes on isolated PostgreSQL 19 through the scheduled writer', async () => {
  const probe = new Client({ connectionString: postgresUrl! });
  await probe.connect();
  try {
    const root = await probe.query<{ name: string; version: string }>(
      'SELECT current_database() AS name, current_setting(\'server_version_num\') AS version');
    expect(root.rows[0]).toMatchObject({ name: 'madar_ci', version: expect.stringMatching(/^19/) });
  } finally { await probe.end(); }

  const schema = 'madar_usage_retention_' + randomBytes(6).toString('hex');
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'madar-ai-usage-pg-'));
  const admin = new Client({ connectionString: postgresUrl! });
  await admin.connect();
  await admin.query(`CREATE SCHEMA "${schema}"`);
  let database: NewsroomDatabase | undefined;
  try {
    database = new NewsroomDatabase(dataDir, { engine: 'postgresql', schema }, postgresUrl);
    const db = database;
    const now = Date.now();
    const old = attempt('pg-old', now - 100 * DAY);
    const pending = attempt('pg-pending', now - 100 * DAY, 'unknown');
    await settle(db, old);
    db.transaction(() => db.reserveAiUsageAttempt(pending));
    const revision = db.currentRev();
    const result = await runScheduledWrites(db, { job: 'aiUsageRetention', retentionDays: 90, now }) as {
      deleted: number; remainingEligible: boolean; coverageFloor: number; elapsedMs: number;
    };
    expect(result.deleted).toBe(1);
    expect(result.remainingEligible).toBe(false);
    expect(db.currentRev()).toBe(revision);
    expect(db.readAiUsageFacts(aiUsageRequestScope({ actorId: 'usr-2', stationId: 'station-1', departmentId: 'department-1' }), 10))
      .toHaveLength(1);
  } finally {
    database?.close();
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); }
    finally {
      await admin.end();
      rmSync(dataDir, { recursive: true, force: true });
    }
  }
});

it('marks report periods before the retention floor unavailable instead of returning misleading zero totals', async () => {
  const server = await createTestServer({ AI_PERSONAL_USAGE_SUMMARY_ENABLED: 'true' });
  try {
    const now = Date.parse('2026-12-10T12:00:00.000Z');
    await settle(server.db, attempt('historical', now - 100 * DAY));
    await runScheduledWrites(server.db, { job: 'aiUsageRetention', retentionDays: 90, now, batchSize: 10 });
    const oldFrom = new Date(now - 91 * DAY).toISOString().slice(0, 10);
    const oldUntil = new Date(now - 90 * DAY).toISOString().slice(0, 10);
    const currentFrom = new Date(now - 7 * DAY).toISOString().slice(0, 10);
    const currentUntil = new Date(now + DAY).toISOString().slice(0, 10);
    const { loginAgent } = await import('../helpers');
    const employee = await loginAgent(server.app, 'editor@akhbar.tv');
    await employee.get(`/api/v1/ai/usage/me?from=${oldFrom}&until=${oldUntil}`).expect(503);
    await employee.get(`/api/v1/ai/usage/me?from=${currentFrom}&until=${currentUntil}`).expect(200);
  } finally { server.close(); }
});

it('rejects a personal report if the retained-coverage floor advances during its read', async () => {
  const server = await createTestServer({ AI_PERSONAL_USAGE_SUMMARY_ENABLED: 'true' });
  try {
    const now = Date.parse('2026-12-10T12:00:00.000Z');
    server.db.pruneAiUsageAttempts(90, now, 10);
    const read = server.db.readAiUsageFacts.bind(server.db);
    vi.spyOn(server.db, 'readAiUsageFacts').mockImplementationOnce((scope, limit) => {
      const rows = read(scope, limit);
      server.db.pruneAiUsageAttempts(90, now + DAY, 10);
      return rows;
    });
    const { loginAgent } = await import('../helpers');
    const employee = await loginAgent(server.app, 'editor@akhbar.tv');
    const from = new Date(now - 7 * DAY).toISOString().slice(0, 10);
    const until = new Date(now + DAY).toISOString().slice(0, 10);
    await employee.get(`/api/v1/ai/usage/me?from=${from}&until=${until}`).expect(503);
  } finally { vi.restoreAllMocks(); server.close(); }
});

it('requires explicit retention configuration and rejects a window shorter than the supported report range', () => {
  expect(loadConfig({ NODE_ENV: 'test' }).aiUsageRetentionDays).toBe(0);
  expect(loadConfig({ NODE_ENV: 'test', AI_USAGE_RETENTION_DAYS: '365' }).aiUsageRetentionDays).toBe(365);
  expect(() => loadConfig({ NODE_ENV: 'test', AI_USAGE_RETENTION_DAYS: '31' })).toThrow();
});
