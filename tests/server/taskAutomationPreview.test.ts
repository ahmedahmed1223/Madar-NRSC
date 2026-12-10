import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const URL = '/api/v1/task-rules/preview';
const headers = { 'X-NRCS-Client': 'web' };
const input = {
  taskId: 'preview-overdue',
  rule: {
    event: 'task.deadline_passed',
    conditions: [{ kind: 'overdue_minutes_at_least', value: 30 }],
    actions: ['assignee_reminder', 'department_escalation'],
  },
};
const task = {
  id: input.taskId, title: 'تفاصيل لا تدخل في المحاكاة', status: 'IN_PROGRESS',
  priority: 'NORMAL', assigneeId: 'usr-3', departmentId: 'newsroom',
  dueDate: '2000-01-01T08:00:00Z', stationId: 'gaza',
};
const post = (agent: Pick<request.Agent, 'post'>, body: object = input) =>
  agent.post(URL).set(headers).send(body);

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => {
  server = await createTestServer();
  server.db.writeRow('tasks', task.id, task, 0, null);
});
afterEach(() => {
  vi.restoreAllMocks();
  server.close();
});

it('rejects anonymous and read-only sessions before a task lookup, even with claimed permissions', async () => {
  const getRow = vi.spyOn(server.db, 'getRow');
  expect((await post(request(server.app))).status).toBe(401);
  const reporter = await loginAgent(server.app, 'reporter@akhbar.tv');
  const denied = await post(reporter, { ...input, canSimulateRules: true, actorId: 'usr-1' });
  expect(denied.status).toBe(403);
  expect(denied.body.code).toBe('FORBIDDEN');
  expect(getRow.mock.calls.filter(([collection]) => collection === 'tasks')).toEqual([]);
});

it('reads only trusted facts, evaluates at server time, and does not write or enqueue', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  server.db.writeRow('tasks', 'preview-future', {
    ...task, id: 'preview-future', dueDate: '2099-01-01T08:00:00Z',
  }, 0, null);
  const revision = server.db.currentRev();
  const taskBefore = server.db.getRow('tasks', task.id);
  const notifications = server.db.listCollection('notifications');
  const writes = vi.spyOn(server.db, 'writeRow');
  const first = await post(admin);
  expect(first.status).toBe(200);
  expect(first.headers['cache-control']).toBe('no-store');
  expect(first.body).toEqual({
    success: true, mode: 'preview',
    result: { status: 'matched', effects: [
      { kind: 'assignee_reminder', assigneeId: 'usr-3' },
      { kind: 'department_escalation', departmentId: 'newsroom' },
    ] },
  });
  expect((await post(admin)).body).toEqual(first.body);
  const future = await post(admin, { ...input, taskId: 'preview-future' });
  expect(future.body.result).toEqual({ status: 'blocked', reason: 'deadline_not_reached', effects: [] });
  const wrongStatus = await post(admin, {
    taskId: task.id, rule: { event: 'task.blocked', conditions: [], actions: ['assignee_reminder'] },
  });
  expect(wrongStatus.body.result).toEqual({ status: 'blocked', reason: 'task_not_blocked', effects: [] });
  expect(writes).not.toHaveBeenCalled();
  expect(server.db.currentRev()).toBe(revision);
  expect(server.db.getRow('tasks', task.id)).toEqual(taskBefore);
  expect(server.db.listCollection('notifications')).toEqual(notifications);
});

it('rejects client timestamps, invented snapshots, and invalid rule shapes before lookup', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const getRow = vi.spyOn(server.db, 'getRow');
  const attempts = [
    { ...input, occurredAt: '2099-01-01T00:00:00Z' },
    { ...input, event: { kind: 'task.deadline_passed', occurredAt: '2099-01-01T00:00:00Z' } },
    { ...input, task: { ...task, assigneeId: 'invented' } },
    { ...input, rule: { ...input.rule, actions: ['assignee_reminder', 'assignee_reminder'] } },
  ];
  for (const attempt of attempts) {
    const result = await post(admin, attempt);
    expect(result.status).toBe(400);
    expect(result.body.code).toBe('INVALID_PREVIEW');
  }
  expect(getRow.mock.calls.filter(([collection]) => collection === 'tasks')).toEqual([]);
});

it('does not distinguish out-of-scope, trashed, and missing task IDs; revocation affects the next request', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const manager = await loginAgent(server.app, 'producer@akhbar.tv');
  const current = server.db.getRow('settings', 'singleton')!;
  const update = (moduleAccess: object) => {
    const settings = server.db.getRow('settings', current.id)!;
    server.db.writeRow('settings', settings.id, { ...settings.d, moduleAccess }, settings.p, null);
  };
  server.db.writeRow('tasks', 'preview-other-station', { ...task, id: 'preview-other-station', stationId: 'beirut' }, 0, null);
  server.db.writeRow('tasks', 'preview-trash', { ...task, id: 'preview-trash', deletedAt: '2026-01-01T00:00:00Z' }, 0, null);
  update({ tasks: { mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'disabled' }] } });
  expect((await post(admin)).status).toBe(200);
  for (const taskId of ['preview-other-station', 'preview-trash', 'preview-missing']) {
    const result = await post(admin, { ...input, taskId });
    expect(result.status).toBe(404);
    expect(result.body).toMatchObject({ success: false, code: 'TASK_UNAVAILABLE' });
  }
  expect((await post(manager)).status).toBe(200);
  update({ tasks: { mode: 'disabled' } });
  const getRow = vi.spyOn(server.db, 'getRow');
  expect((await post(manager)).status).toBe(403);
  expect(getRow.mock.calls.filter(([collection]) => collection === 'tasks')).toEqual([]);
});

it.each(['direct', 'saved'] as const)('refuses %s preview when its login is withdrawn before task facts are read', async kind => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  let url = URL;
  let body: object = input;
  if (kind === 'saved') {
    const draft = '/api/v1/task-rule-drafts/' + randomUUID();
    await admin.post(draft + '/versions').set(headers)
      .send({ requestId: randomUUID(), expectedRevision: 0, rule: input.rule }).expect(200);
    url = draft + '/preview';
    body = { taskId: task.id, revision: 1 };
  }
  const [session] = server.db.listSessions(new Date().toISOString());
  expect(session).toBeDefined();
  const getRow = server.db.getRow.bind(server.db);
  let revoked = false;
  const read = vi.spyOn(server.db, 'getRow').mockImplementation((collection, id, ...rest) => {
    const row = getRow(collection, id, ...rest);
    if (collection === 'settings' && id === 'singleton' && !revoked) {
      revoked = true;
      server.db.deleteSession(session.id);
    }
    return row;
  });

  const response = await admin.post(url).set(headers).send(body);
  expect(revoked).toBe(true);
  expect(response.status).toBe(403);
  expect(response.body.code).toBe('FORBIDDEN');
  expect(response.body.result).toBeUndefined();
  expect(read.mock.calls.filter(([collection]) => collection === 'tasks')).toEqual([]);
});
