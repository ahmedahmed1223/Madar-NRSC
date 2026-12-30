import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { recordCgWork } from '../../src/server/cgWorkLog';
import { notifyWorkLogReviewers } from '../../src/server/workLogNotices';

async function fixture() {
  const server = await createTestServer();
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  const user = (email: string) => db.listCollection('users').find(row => row.d.email === email)!;
  const head = user('journalist@akhbar.tv');
  const employee = user('reporter@akhbar.tv');
  const outsider = user('producer@akhbar.tv');
  const departmentId = 'graphics-local';
  const stationId = 'gaza';
  const departments = [
    { id: departmentId, name: 'الجرافيك', headUserId: head.id, stationIds: [stationId] },
    { id: 'elsewhere', name: 'آخر', headUserId: outsider.id, stationIds: [stationId] },
  ];
  db.writeRow('settings', settings.id, { ...settings.d, departments }, settings.p, null);
  for (const row of [head, employee, outsider]) {
    db.writeRow('users', row.id, { ...row.d, stationId, departmentId: row === outsider ? 'elsewhere' : departmentId }, row.p, null);
  }
  const scope = { departmentId, stationId, employeeId: employee.id, employeeName: employee.d.fullName };
  const notices = () => db.listCollection('notifications').map(row => row.d);
  const graphics = () => recordCgWork(db, db.getRow('users', employee.id)!.d, stationId,
    '/ticker', 'update', {}, {}, new Date('2026-12-29T12:00:00Z'), { mode: 'manual', urgentThreshold: 2, tickerCounts: true });
  return { ...server, head, employee, outsider, scope, notices, graphics };
}

it('opens the graphics approval task once, with fresh task and approval checks after revocation', async () => {
  const { app, db, close, head, outsider, employee, notices, graphics } = await fixture();
  try {
    graphics();
    graphics();
    const task = db.listCollection('tasks').find(row => row.d.cgOrigin)!;
    const notice = notices().filter(row => row.title === 'إنجاز جرافيك بانتظار اعتماد القسم');
    expect(notice).toMatchObject([{ userId: head.id, linkUrl: '/tasks/' + task.id }]);
    expect(notices().some(row => row.userId === outsider.id && row.linkUrl === '/tasks/' + task.id)).toBe(false);
    expect(notices()).toContainEqual(expect.objectContaining({ userId: employee.id, linkUrl: '/work-log' }));
    const client = await loginAgent(app, head.d.email);
    const headers = { 'X-NRCS-Client': 'web' };
    const read = () => client.post('/api/v1/data/references').set(headers).send({ collection: 'tasks', ids: [task.id] });
    expect((await read()).body.rows).toMatchObject([{ id: task.id, d: { status: 'IN_REVIEW' } }]);
    const manager = db.getRow('users', head.id)!;
    db.writeRow('users', head.id, { ...manager.d, customPermissions: ['!workLog.approve'] }, head.p, null);
    await client.post('/api/v1/cg/work-review/' + task.id + '/approve').set(headers).send({ version: task.v }).expect(404);
    expect(db.getRow('tasks', task.id)?.d.status).toBe('IN_REVIEW');
    const worker = db.getRow('users', employee.id)!;
    db.writeRow('users', worker.id, { ...worker.d, departmentId: 'elsewhere' }, worker.p, null);
    expect((await read()).body.rows).toEqual([]);
    const data = (await client.get('/api/v1/data')).body.collections;
    expect(data.notifications.find((row: { id: string }) => row.id === notice[0].id)?.d).toMatchObject({
      title: 'إشعار مهمة', linkUrl: '/tasks/' + task.id,
    });
  } finally { await close(); }
});

it('skips a return-only graphics reviewer and does not notify the employee as a reviewer', async () => {
  const { db, head, employee, graphics, notices, close } = await fixture();
  try {
    const manager = db.getRow('users', head.id)!;
    db.writeRow('users', head.id, { ...manager.d, customPermissions: ['!workLog.approve', 'workLog.return'] }, head.p, null);
    graphics();
    const review = notices().filter(row => row.title === 'إنجاز جرافيك بانتظار اعتماد القسم');
    expect(review.length).toBeGreaterThan(0);
    expect(review.every(row => row.userId !== head.id && row.userId !== employee.id && row.linkUrl.startsWith('/tasks/'))).toBe(true);
  } finally { await close(); }
});

it('links one pending manual entry in scope and keeps the general review link for batches', async () => {
  const { db, head, scope, notices, close } = await fixture();
  try {
    const entryId = 'local-manual';
    db.writeRow('workLogEntries', entryId, { id: entryId, ...scope, status: 'pending' }, 0, null);
    notifyWorkLogReviewers(db, scope, 'single', 'review', { entryId });
    notifyWorkLogReviewers(db, scope, 'batch', 'review');
    notifyWorkLogReviewers(db, { ...scope, employeeId: head.id }, 'wrong employee', 'review', { entryId });
    notifyWorkLogReviewers(db, { ...scope, stationId: 'other' }, 'wrong station', 'review', { entryId });
    const links = notices().filter(n => n.userId === head.id).map(n => n.linkUrl);
    expect(links).toContain('/work-log-reports/' + entryId);
    expect(links).toContain('/work-log-reports');
    expect(notices().filter(n => n.title.startsWith('wrong '))).toHaveLength(0);
  } finally { await close(); }
});

it('does not send a graphics link to a head who can review logs but cannot read this employee’s task', async () => {
  const { db, head, employee, scope, graphics, notices, close } = await fixture();
  try {
    graphics();
    const task = db.listCollection('tasks').find(row => row.d.cgOrigin)!.d;
    const worker = db.getRow('users', employee.id)!;
    db.writeRow('users', worker.id, { ...worker.d, departmentId: 'elsewhere' }, worker.p, null);
    notifyWorkLogReviewers(db, scope, 'moved employee', 'test', { task });
    const links = notices().filter(n => n.title === 'moved employee');
    expect(links.length).toBeGreaterThan(0);
    expect(links.some(n => n.userId === head.id)).toBe(false);
    expect(links.every(n => n.linkUrl === '/tasks/' + task.id)).toBe(true);
  } finally { await close(); }
});
