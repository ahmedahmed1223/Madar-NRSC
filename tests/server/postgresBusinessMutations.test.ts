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
      const submit = (id: string) => admin.post('/api/v1/data/sync').set(headers).send({ ops: [{
        op: 'upsert', c: 'news', id, d: { id, title: 'مسودة اختبار PostgreSQL', content: 'نص مسودة تجريبية', status: 'DRAFT' },
      }] });
      const warm = await submit('worker-warmup');
      expect(warm.status, JSON.stringify(warm.body)).toBe(200);
      expect(warm.body.results[0]).toMatchObject({ ok: true });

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
});
