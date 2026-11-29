import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

it('counts every permitted work record beyond bootstrap pagination and protects assigned-only scope', async () => {
  const server = await createTestServer();
  try {
    const now = new Date().toISOString();
    for (let index = 0; index < 121; index++) server.db.writeRow('tasks', `summary-${index}`, {
      id: `summary-${index}`, title: 'Summary task', categoryId: 'summary-fixture', assigneeId: index ? 'usr-1' : 'usr-3', status: 'COMPLETED',
      execution: { startedAt: new Date(Date.now() - 60000).toISOString() }, completedAt: now, dueDate: new Date(Date.now() + 60000).toISOString(), createdAt: now,
    }, index + 1000, null);
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const bootstrap = await admin.get('/api/v1/data');
    expect(bootstrap.body.collections.tasks.length).toBeLessThan(121);
    const result = await admin.get('/api/v1/data/operational-summary?days=&category=task:summary-fixture');
    expect(result.status).toBe(200);
    expect(result.body.data).toMatchObject({ complete: true, summary: { total: 121, completed: 121, onTimeRate: 100 } });
    const user = server.db.getRow('users', 'usr-3')!;
    server.db.writeRow('users', user.id, { ...user.d, customPermissions: ['tasks.view', 'work.assigned_only'] }, user.p, null);
    const reporter = await loginAgent(server.app, 'journalist@akhbar.tv');
    const scoped = await reporter.get('/api/v1/data/operational-summary?days=&category=task:summary-fixture');
    expect(scoped.status).toBe(200);
    expect(scoped.body.data.summary.total).toBe(1);
    expect((await reporter.get('/api/v1/data/operational-summary?days=invalid')).status).toBe(400);
  } finally { server.close(); }
});
