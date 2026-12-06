import { Client } from 'pg';
import { describe, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const connectionString = process.env.POSTGRES_TEST_URL;
const postgres = connectionString ? describe : describe.skip;
const headers = { 'X-NRCS-Client': 'web' };

postgres('asynchronous PostgreSQL business writes', () => {
  it('keeps readiness responsive while a business write waits and rejects a revoked session', async () => {
    const fixture = await createTestServer({ DATABASE_ENGINE: 'postgresql' });
    const gate = new Client({ connectionString });
    const monitor = new Client({ connectionString });
    try {
      const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
      const submit = (id: string, requestId?: string) => admin.post('/api/v1/data/sync').set(headers).send({ ops: [{
        op: 'upsert', c: 'news', id, requestId, d: { id, title: 'مسودة اختبار PostgreSQL', content: 'نص مسودة تجريبية', status: 'DRAFT' },
      }] });
      const requestId = 'a'.repeat(32);
      const warm = await submit('worker-warmup', requestId);
      expect(warm.status, JSON.stringify(warm.body)).toBe(200);
      expect(warm.body.results[0]).toMatchObject({ ok: true });
      const revision = fixture.db.currentRev();
      const replay = await submit('worker-warmup', requestId);
      expect(replay.body.results[0]).toMatchObject({ ok: true, row: { v: warm.body.results[0].row.v } });
      expect(fixture.db.currentRev()).toBe(revision);
      const mismatched = await submit('reused-request-id', requestId);
      expect(mismatched.body.results[0]).toMatchObject({ ok: false, code: 'CONFLICT' });
      expect(fixture.db.getRow('news', 'reused-request-id')).toBeNull();

      await Promise.all([gate.connect(), monitor.connect()]);
      await gate.query('BEGIN');
      const schema = fixture.config.database.postgresSchema;
      await gate.query(`SELECT value FROM "${schema}".meta WHERE key = 'rev' FOR UPDATE`);
      const pending = submit('worker-revoked').then(response => response);
      await expect.poll(async () => (await monitor.query(`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE application_name = 'madar-nrcs-business:' || $1 AND wait_event_type = 'Lock'
      `, [schema])).rows[0].n, { timeout: 1200, interval: 20 }).toBe(1);
      const started = performance.now();
      expect((await admin.get('/api/ready')).status).toBe(200);
      expect(performance.now() - started).toBeLessThan(500);

      // Schedule revocation before the writer can take its authorization snapshot.
      await gate.query(`DELETE FROM "${schema}".sessions WHERE user_id = $1`, [fixture.db.findUserIdByEmail('admin@akhbar.tv')]);
      await gate.query('COMMIT');
      expect((await pending).body.results[0]).toMatchObject({ ok: false, code: 'SYNC_SESSION_CHANGED' });
      expect(fixture.db.getRow('news', 'worker-revoked')).toBeNull();
    } finally {
      await Promise.allSettled([gate.end(), monitor.end()]);
      fixture.close();
    }
  }, 20000);

  it('fences an already-queued write when the owning PostgreSQL backend exits', async () => {
    const fixture = await createTestServer({ DATABASE_ENGINE: 'postgresql' });
    const gate = new Client({ connectionString });
    const monitor = new Client({ connectionString });
    try {
      const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
      const submit = (id: string) => admin.post('/api/v1/data/sync').set(headers).send({ ops: [{
        op: 'upsert', c: 'news', id, d: { id, title: 'مسودة اختبار ملكية الكاتب', content: 'مسودة تجريبية', status: 'DRAFT' },
      }] });
      expect((await submit('before-lease-loss')).body.results[0].ok).toBe(true);

      await Promise.all([gate.connect(), monitor.connect()]);
      const schema = fixture.config.database.postgresSchema;
      const lease = await monitor.query<{ pid: number }>(`
        SELECT pid FROM pg_locks
        WHERE locktype = 'advisory' AND granted AND objsubid = 2
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND classid = (hashtext(current_database())::bigint & 4294967295)::oid
          AND objid = (hashtext('madar-writer:' || $1::text)::bigint & 4294967295)::oid
      `, [schema]);
      expect(lease.rows).toHaveLength(1);
      await gate.query('BEGIN');
      await gate.query(`SELECT value FROM "${schema}".meta WHERE key = 'rev' FOR UPDATE`);
      const pending = submit('after-lease-loss').then(response => response);
      await expect.poll(async () => (await monitor.query(`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE application_name = 'madar-nrcs-business:' || $1 AND wait_event_type = 'Lock'
      `, [schema])).rows[0].n, { timeout: 1200, interval: 20 }).toBe(1);
      expect((await monitor.query('SELECT pg_terminate_backend($1, 1000) AS ended', [lease.rows[0].pid])).rows[0].ended).toBe(true);
      await gate.query('COMMIT');
      expect((await pending).body.code).toBe('DATABASE_LEASE_LOST');
      expect((await monitor.query(`SELECT id FROM "${schema}".entities WHERE collection='news' AND id='after-lease-loss'`)).rows).toHaveLength(0);
    } finally {
      await Promise.allSettled([gate.end(), monitor.end()]);
      fixture.close();
    }
  }, 20000);
});
