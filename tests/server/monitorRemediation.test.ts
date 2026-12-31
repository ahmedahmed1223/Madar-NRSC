import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { adminOverview } from '../../src/server/adminOverview';
import { deploymentWarnings } from '../../src/server/deploymentChecks';
import { supportSummary } from '../../src/shared/adminOverview';
import type { NewsroomDatabase } from '../../src/server/db';

it('offers TLS guidance without exposing connection details or changing settings', async () => {
  const server = await createTestServer();
  try {
    const fakePostgres = Object.create(server.db) as NewsroomDatabase;
    Object.defineProperty(fakePostgres, 'engine', { value: 'postgresql' });
    const alerts = (postgresUrl: string) => deploymentWarnings(fakePostgres, {
      ...server.config, isProduction: true, database: { ...server.config.database, postgresUrl },
    }).filter(item => item.text.includes('TLS'));
    const remote = 'postgresql://example:placeholder@db.example.invalid/madar';
    const warnings = alerts(remote + '?sslmode=disable');
    expect(warnings[0].remedy).toContain('verify-full');
    expect(JSON.stringify(warnings)).not.toMatch(/example|placeholder/);
    expect(alerts(remote + '?sslmode=verify-full')).toEqual([]);
    expect(alerts('postgresql://127.0.0.1/madar?sslmode=disable')).toEqual([]);
  } finally { server.close(); }
});

it('reports missing delivery and pending accounts privately then clears resolved alerts', async () => {
  const server = await createTestServer({ BACKUP_INTERVAL_HOURS: '6' });
  try {
    const { db, config } = server;
    const user = db.getCredentials('usr-3')!;
    db.setPassword(user.userId, user.email, user.passwordHash, true);
    const report = adminOverview(db, config);
    expect(report.people.pendingPasswordUsers).toBeUndefined();
    expect(report.alerts.find(a => a.text.includes('تسليم ناجح'))?.remedy).toContain('الاستعادة');
    expect(report.alerts.find(a => a.text.includes('بلا تحقق بخطوتين'))?.remedy).toContain('تفعيل');
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const { body: { data } } = await admin.get('/api/v1/admin/overview').expect(200);
    expect(data.people.pendingPasswordUsers).toContainEqual(expect.objectContaining({ id: user.userId }));
    expect(supportSummary(data)).not.toContain(user.userId);
    expect(db.getCredentials(user.userId)?.mustChangePassword).toBe(true);
    expect(db.getMeta('backup_last_delivery')).toBeNull();
    const now = Date.now();
    db.setMeta('backup_last_delivery', JSON.stringify({ status: 'ok', target: 'local', at: new Date(now).toISOString() }));
    db.setPassword(user.userId, user.email, user.passwordHash, false);
    const fresh = adminOverview(db, config, now, true);
    expect(fresh.people.pendingPasswordUsers?.some(u => u.id === user.userId)).toBe(false);
    expect(fresh.alerts.some(a => a.text.includes('تسليم ناجح'))).toBe(false);
    expect(adminOverview(db, config, now + 7 * 3600000).alerts.some(a => a.text.includes('تسليم ناجح'))).toBe(true);
  } finally { server.close(); }
});
