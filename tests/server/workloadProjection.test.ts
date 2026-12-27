import { openEstimateCoverage } from "../../src/shared/workload";
import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

it('projects approved manual achievements only within work-log, department and station access', async () => {
  const server = await createTestServer();
  try {
    const { db } = server;
    const settings = db.getRow('settings', 'singleton')!;
    const head = db.getRow('users', 'usr-3')!;
    const member = db.getRow('users', 'usr-6')!;
    const departments = [
      { id: 'team', name: 'الفريق', headUserId: head.id, stationIds: ['gaza'] },
      { id: 'other', name: 'قسم آخر', headUserId: 'usr-2' },
    ];
    const config = { ...settings.d, departments, defaultTimezone: 'Asia/Riyadh' };
    db.writeRow('settings', 'singleton', config, settings.p, null);
    for (const user of [head, member]) {
      db.writeRow('users', user.id, { ...user.d, departmentId: 'team', stationId: 'gaza',
        ...(user === member && { role: 'SUPPORT_SERVICES', customRoleId: undefined }),
        customPermissions: ['workload.view_department', 'tasks.view'] }, user.p, null);
    }
    const put = (id: string, extra = {}) => db.writeRow('workLogEntries', id, {
      id, employeeId: member.id, departmentId: 'team', stationId: 'gaza', workDate: '2026-12-04',
      status: 'approved', reviewedAt: '2026-12-06T00:00:00Z', templateSnapshot: { title: 'تجهيز المواد' },
      values: { summary: 'private-summary', managerMemo: 'private-memo' }, note: 'private-note',
      referenceLabels: { news: 'private-reference' }, ...extra,
    }, 0, null);
    put('member-approved');
    put('head-approved', { employeeId: head.id });
    put('wrong-station', { stationId: 'beirut' });
    put('wrong-department', { departmentId: 'other' });
    put('pending', { status: 'pending' });
    put('deleted', { deletedAt: '2026-12-08' });
    db.writeRow('workLogCompletions', 'automatic', { id: 'automatic', employeeId: member.id, departmentId: 'team',
      stationId: 'gaza', workDate: '2026-12-04', reviewStatus: 'approved', source: { kind: 'task', id: 'old' } }, 0, null);
    const manager = await loginAgent(server.app, head.d.email);
    const worker = await loginAgent(server.app, member.d.email);
    const logs = async (agent: typeof manager) => (await agent.get('/api/v1/data/workload-summary').expect(200))
      .body.items.filter((item: { source: string }) => item.source === 'WORK_LOG');
    const rows = await logs(manager);
    expect(rows.map((item: { ref: { id: string } }) => item.ref.id).sort()).toEqual(['head-approved', 'member-approved']);
    expect(JSON.stringify(rows)).not.toContain('private-');
    expect(rows[0]).toMatchObject({ workDate: '2026-12-04', doneAt: '2026-12-04T09:00:00.000Z', title: 'تجهيز المواد' });
    const own = await logs(worker);
    expect(own.some((item: { userId: string }) => item.userId !== member.id)).toBe(false);
    expect(own.some((item: { ref: { id: string } }) => item.ref.id === 'member-approved')).toBe(true);
    const canExportLogs = async () => (await manager.get('/api/v1/data/workload-summary').expect(200)).body.canExportWorkLog;
    expect(await canExportLogs()).toBe(true);
    const managerRow = db.getRow('users', head.id)!;
    const setOverrides = (...overrides: string[]) => db.writeRow('users', head.id, {
      ...managerRow.d, customPermissions: [...managerRow.d.customPermissions, ...overrides],
    }, managerRow.p, null);
    setOverrides('!workLog.export');
    expect(await canExportLogs()).toBe(false);
    expect(await logs(manager)).toEqual(rows);
    setOverrides('!workLog.view', 'workLog.export');
    expect(await canExportLogs()).toBe(false);
    expect((await logs(manager)).map((item: { ref: { id: string } }) => item.ref.id)).toEqual(['head-approved']);
    setOverrides();
    expect(await canExportLogs()).toBe(true);
    db.writeRow('settings', 'singleton', { ...config, moduleAccess: { tasks: { mode: 'disabled' } } }, settings.p, null);
    expect(await logs(manager)).toEqual([]);
    expect(await logs(worker)).toEqual([]);
  } finally { server.close(); }
});

it('projects every readable work item, including archived news outside bootstrap', async () => {
  const server = await createTestServer({ NEWS_ACTIVE_DAYS: '1' });
  try {
    const bounds = server.db.positionBounds('news');
    server.db.transaction(() => {
      for (let index = 0; index < 125; index += 1) {
        const id = `workload-archive-${String(index).padStart(3, '0')}`;
        server.db.writeRow('news', id, {
          id, title: `خبر قديم ${index}`, status: 'PUBLISHED', authorId: 'usr-2',
          publishDate: '2024-01-01T10:00:00.000Z', updatedAt: '2024-01-01T10:00:00.000Z', workflowLogs: [],
        }, bounds.min - index - 1, null);
      }
    });
    // `updatedAt` lives in the payload; archive retention is based on the entity index column.
    (server.db as any).db.prepare("UPDATE entities SET updated_at = ? WHERE collection = 'news' AND id LIKE 'workload-archive-%'")
      .run('2024-01-01T10:00:00.000Z');
    const agent = await loginAgent(server.app, 'admin@akhbar.tv');
    const bootstrap = await agent.get('/api/v1/data');
    expect(bootstrap.body.collections.news.some((row: any) => row.id === 'workload-archive-124')).toBe(false);
    const projection = await agent.get('/api/v1/data/workload-summary');
    expect(projection.status).toBe(200);
    expect(projection.body.complete).toBe(true);
    expect(projection.body.items.filter((row: any) => row.key.startsWith('news:workload-archive-'))).toHaveLength(125);
    expect(projection.body.items.some((row: any) => row.key === 'news:workload-archive-124')).toBe(true);
  } finally { server.close(); }
});

it('keeps the workload projection within assigned-only visibility and rejects disabled reports', async () => {
  const server = await createTestServer();
  try {
    const worker = server.db.getRow('users', 'usr-6')!;
    server.db.writeRow('users', worker.id, { ...worker.d, role: 'SUPPORT_SERVICES', customRoleId: undefined, customPermissions: ['workload.view'] }, worker.p, null);
    server.db.writeRow('tasks', 'projection-task-own', { id: 'projection-task-own', title: 'مهمتي', status: 'TODO', assigneeId: worker.id }, -10, null);
    server.db.writeRow('tasks', 'projection-task-other', { id: 'projection-task-other', title: 'مهمة زميل', status: 'TODO', assigneeId: 'usr-2' }, -9, null);
    server.db.writeRow('productionCards', 'projection-card-own', { id: 'projection-card-own', title: 'تكليفي', kind: 'REPORT', status: 'OPEN', ownerId: worker.id, steps: [{ id: 'my-step', type: 'field', title: 'تنفيذ', status: 'TODO', assigneeId: worker.id, complexity: 1, estimateMinutes: 0 }] }, -10, null);
    server.db.writeRow('productionCards', 'projection-card-other', { id: 'projection-card-other', title: 'تكليف زميل', kind: 'REPORT', status: 'OPEN', ownerId: 'usr-2', steps: [{ id: 'their-step', type: 'field', title: 'تنفيذ', status: 'TODO', assigneeId: 'usr-2', complexity: 1, estimateMinutes: 100 }] }, -9, null);
    const workerAgent = await loginAgent(server.app, 'reporter@akhbar.tv');
    const projection = await workerAgent.get('/api/v1/data/workload-summary');
    expect(projection.status).toBe(200);
    expect(projection.body.items.map((row: any) => row.key)).toContain('task:projection-task-own');
    expect(projection.body.items.map((row: any) => row.key)).toContain('card:projection-card-own:my-step');
    expect(projection.body.items.map((row: any) => row.key)).not.toContain('task:projection-task-other');
    expect(projection.body.items.map((row: any) => row.key)).not.toContain('card:projection-card-other:their-step');
    const ownTestRows = projection.body.items.filter((row: { key: string }) => row.key.includes(':projection-'));
    expect(openEstimateCoverage(ownTestRows)).toEqual({ total: 2, estimated: 1, unestimated: 1, minutes: 0 });

    const settings = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', 'singleton', { ...settings.d, moduleAccess: { ...(settings.d.moduleAccess || {}), reports: { mode: 'disabled' } } }, settings.p, null);
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    expect((await admin.get('/api/v1/data/workload-summary')).status).toBe(403);
  } finally { server.close(); }
});
