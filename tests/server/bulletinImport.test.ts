import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

it('imports the rundown and assigned completions atomically, and makes retries idempotent', async () => {
  const server = await createTestServer();
  try {
    const users = server.db.listCollection('users');
    const administrator = users.find(row => ['SUPER_ADMIN', 'ADMIN'].includes(row.d.role))!;
    const journalist = users.find(row => row.d.role === 'JOURNALIST')!;
    const admin = await loginAgent(server.app, administrator.d.email);
    const employee = await loginAgent(server.app, journalist.d.email);
    const route = '/api/v1/bulletin-import';
    const headers = { 'X-NRCS-Client': 'web' };
    const payload = {
      key: randomUUID(), title: 'نشرة الاستيراد التجريبية', kind: 'MAIN', date: '2025-10-01',
      time: '12:00', minutes: 30, taskMode: 'COMPLETED',
      rows: [{ row: 5, slug: 'موضوع الفقرة', type: 'VO', script: 'نص افتتاح الفقرة التجريبية.', editorId: journalist.id }],
    };
    await employee.post(route).set(headers).send(payload).expect(403);
    await admin.post(route).set(headers).send({
      ...payload, rows: [...payload.rows, { ...payload.rows[0], row: 6, editorId: 'not-a-member' }],
    }).expect(403);
    expect(server.db.listCollection('bulletins').some(row => row.d.title === payload.title)).toBe(false);
    const first = await admin.post(route).set(headers).send(payload).expect(201);
    expect(first.body).toMatchObject({ stories: 1, tasks: 1 });
    expect((await admin.post(route).set(headers).send(payload).expect(201)).body).toEqual(first.body);
    const story = server.db.listCollection('bulletinStories').find(row => row.d.bulletinId === first.body.id)!;
    expect(story.d.status).toBe('DRAFT');
    const task = server.db.listCollection('tasks').filter(row => row.d.relatedEntityId === story.id);
    expect(task).toHaveLength(1);
    expect(task[0].d).toMatchObject({ status: 'COMPLETED', assigneeId: journalist.id });
    expect(server.db.listCollection('workLogCompletions').some(row => row.d.source.id === task[0].id)).toBe(true);
  } finally {
    server.close();
  }
});
