import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app';
import { createTestServer, loginAgent } from '../helpers';
import { taskRuleOverlaps, type RulePreview } from '../../src/shared/taskRuleOverlaps';

const base = '/api/v1/task-rule-drafts';
const web = { 'X-NRCS-Client': 'web' };
const rule = { event: 'task.deadline_passed', conditions: [], actions: ['assignee_reminder'] };
const otherRule = { ...rule, actions: ['department_escalation'] };
let server: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => {
  server = await createTestServer();
  server.db.writeRow('tasks', 'draft-overdue', {
    id: 'draft-overdue', title: 'مهمة للتجربة', status: 'IN_PROGRESS', priority: 'NORMAL',
    assigneeId: 'usr-3', departmentId: 'newsroom', dueDate: '2000-01-01T08:00:00Z', stationId: 'beirut',
  }, 0, null);
});
afterEach(() => server.close());

it('explains twenty overlapping reminders against one task revision without dispatching anything', async () => {
  const agent = await loginAgent(server.app, 'admin@akhbar.tv');
  const before = server.db.listCollection('notifications');
  const rows: RulePreview[] = [];
  for (let i = 0; i < 20; i++) {
    const id = randomUUID();
    const target = base + '/' + id;
    await agent.post(target + '/versions').set(web).send({ requestId: randomUUID(), expectedRevision: 0, rule }).expect(200);
    const { body } = await agent.post(target + '/preview').set(web).send({ taskId: 'draft-overdue', revision: 1 }).expect(200);
    expect(body.executionEnabled).toBe(false);
    rows.push({ draftId: id, event: 'task.deadline_passed', taskVersion: body.taskVersion, result: body.result });
  }
  const collisions = taskRuleOverlaps(rows);
  expect(collisions).toHaveLength(20);
  expect(collisions.every(row => row.others.length === 19 && row.kind === 'assignee_reminder' && row.target === 'usr-3')).toBe(true);
  expect(server.db.listCollection('notifications')).toEqual(before);
  expect(() => taskRuleOverlaps([...rows, { ...rows[0], taskVersion: rows[0].taskVersion + 1 }])).toThrow('تغيّرت المهمة');
});

it('records immutable revisions; binds preview to the exact saved version and restores only into a new draft revision', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const id = randomUUID();
  const path = `${base}/${id}`;
  const save = (expectedRevision: number, input = rule) => admin.post(path + '/versions').set(web)
    .send({ requestId: randomUUID(), expectedRevision, rule: input });
  const preview = (revision: number) => admin.post(path + '/preview').set(web)
    .send({ revision, taskId: 'draft-overdue' });
  const before = server.db.currentRev();
  const notifications = server.db.listCollection('notifications');
  expect((await save(0)).body.version).toMatchObject({
    revision: 1, operation: 'save', actorId: 'usr-1', createdAt: expect.any(String), rule,
  });
  expect((await save(1, otherRule)).body.version).toMatchObject({ revision: 2, rule: otherRule });
  expect((await preview(1)).body).toMatchObject({
    mode: 'preview', executionEnabled: false, draftId: id, revision: 1, taskId: 'draft-overdue',
    taskVersion: server.db.getRow('tasks', 'draft-overdue')!.v,
    result: { status: 'matched', effects: [{ kind: 'assignee_reminder', assigneeId: 'usr-3' }] },
  });
  expect((await preview(2)).body.result.effects).toEqual([{ kind: 'department_escalation', departmentId: 'newsroom' }]);
  expect((await preview(3)).status).toBe(404);
  const restore = { requestId: randomUUID(), expectedRevision: 2, fromRevision: 1 };
  const firstRestore = await admin.post(path + '/restore').set(web).send(restore);
  expect(firstRestore.body).toMatchObject({
    executionEnabled: false, version: { revision: 3, operation: 'restore', fromRevision: 1, actorId: 'usr-1', rule },
  });
  const retry = await admin.post(path + '/restore').set(web).send(restore);
  expect(retry.body).toEqual(firstRestore.body);
  const history = (await admin.get(path)).body;
  expect(history.versions.map((item: { revision: number }) => item.revision)).toEqual([1, 2, 3]);
  expect(history.versions[1].rule).toEqual(otherRule);
  expect((await admin.get(base)).body.items).toMatchObject([{ draftId: id, revision: 3 }]);
  expect(server.db.currentRev()).toBe(before);
  expect(server.db.listCollection('notifications')).toEqual(notifications);
});

it('deduplicates request retries, prevents stale edits and rejects reusing a request ID with different content', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const path = `${base}/${randomUUID()}`;
  const save = (data: object) => admin.post(path + '/versions').set(web).send(data);
  const first = { expectedRevision: 0, rule, requestId: randomUUID() };
  const responses = await Promise.all([save(first), save(first)]);
  expect(responses.map(reply => reply.status)).toEqual([200, 200]);
  expect(responses[0].body).toEqual(responses[1].body);
  expect((await save({ ...first, rule: otherRule })).body.code).toBe('REQUEST_REUSED');
  expect((await save({ ...first, requestId: randomUUID() })).body.code).toBe('DRAFT_CHANGED');
  expect((await admin.get(path)).body.versions).toHaveLength(1);
  expect((await save({ ...first, executionEnabled: true })).status).toBe(400);
});

it('keeps drafts private and rechecks task and actor access, including historical previews and retries', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const colleague = await loginAgent(server.app, 'producer@akhbar.tv');
  const reporter = await loginAgent(server.app, 'reporter@akhbar.tv');
  const path = `${base}/${randomUUID()}`;
  const body = { requestId: randomUUID(), expectedRevision: 0, rule };
  expect((await admin.post(path + '/versions').set(web).send(body)).status).toBe(200);
  expect((await colleague.get(path)).status).toBe(404);
  expect((await reporter.get(path)).status).toBe(403);
  const settings = server.db.getRow('settings', 'singleton')!;
  const update = (moduleAccess: object) => {
    const row = server.db.getRow('settings', settings.id)!;
    server.db.writeRow('settings', row.id, { ...row.d, moduleAccess }, row.p, null);
  };
  update({ tasks: { mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'disabled' }] } });
  expect((await admin.post(path + '/preview').set(web).send({ revision: 1, taskId: 'draft-overdue' })).status).toBe(404);
  expect((await admin.get(path)).status).toBe(200);
  update({ tasks: { mode: 'disabled' } });
  expect((await admin.post(path + '/versions').set(web).send(body)).status).toBe(403);
  expect((await admin.get(path)).status).toBe(403);
});

it('does not carry private drafts into a different station or allow an old head to overwrite a new one', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const path = `${base}/${randomUUID()}`;
  const save = (input = rule) => admin.post(path + '/versions').set(web)
    .send({ requestId: randomUUID(), expectedRevision: 0, rule: input });
  const responses = await Promise.all([save(), save(otherRule)]);
  expect(responses.map(reply => reply.status).sort()).toEqual([200, 409]);
  expect((await admin.get(path)).body.versions).toHaveLength(1);
  const adminRow = server.db.getRow('users', 'usr-1')!;
  const moveTo = (stationId?: string) => {
    const current = server.db.getRow('users', adminRow.id)!;
    server.db.writeRow('users', current.id, { ...current.d, stationId }, current.p, null);
  };
  moveTo('other-station');
  expect((await admin.get(path)).status).toBe(404);
  expect((await admin.get(base)).body.items).toEqual([]);
  moveTo(adminRow.d.stationId);
  expect((await admin.get(path)).body.versions).toHaveLength(1);
});

it('fences retried restore and create across literal database clones, lost replies and switched accounts', async () => {
  const clone = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const cloneAdmin = await loginAgent(clone.app, 'admin@akhbar.tv');
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    clone.db.setMeta('db_id', server.db.dbId);
    const path = `${base}/${randomUUID()}`;
    const save = async (client: typeof admin, expectedRevision: number) =>
      client.post(path + '/versions').set(web).send({ requestId: randomUUID(), expectedRevision, rule: expectedRevision ? otherRule : rule });
    for (const client of [admin, cloneAdmin, producer]) {
      expect((await save(client, 0)).status).toBe(200);
      expect((await save(client, 1)).status).toBe(200);
    }
    const inA = (await admin.get(path)).body.scope;
    const inB = (await cloneAdmin.get(path)).body.scope;
    const scoped = encodeURIComponent(JSON.stringify(inA ?? {
      dbId: server.db.dbId, userId: 'usr-1', stationId: null, workspaceEpoch: 'absent-on-baseline',
    }));
    const restore = { requestId: randomUUID(), expectedRevision: 2, fromRevision: 1 };
    const request = (client: typeof admin) => client.post(path + '/restore').set(web)
      .set('X-NRCS-Rule-Draft-Scope', scoped).send(restore);
    expect((await request(admin)).status).toBe(200); // Do not acknowledge this reply to the retry caller.
    for (const client of [cloneAdmin, producer]) {
      const rejected = await request(client);
      expect(rejected.status).toBe(409);
      expect(rejected.body).toMatchObject({ code: 'DRAFT_SCOPE_CHANGED' });
      expect((await client.get(path)).body.versions).toHaveLength(2);
      const wrongRead = await client.get(path).set('X-NRCS-Rule-Draft-Scope', scoped);
      expect(wrongRead.body.code).toBe('DRAFT_SCOPE_CHANGED');
      expect(wrongRead.body).not.toHaveProperty('versions');
      const wrongCreate = await client.post(base + '/' + randomUUID() + '/versions').set(web)
        .set('X-NRCS-Rule-Draft-Scope', scoped).send({ requestId: randomUUID(), expectedRevision: 0, rule });
      expect(wrongCreate.body).toEqual(rejected.body);
    }
    expect(inA).toMatchObject({ dbId: server.db.dbId, userId: 'usr-1' });
    expect(inB).toMatchObject({ dbId: server.db.dbId, userId: 'usr-1' });
    expect(inA.workspaceEpoch).not.toBe(inB.workspaceEpoch);
    expect((await request(admin)).body.version.revision).toBe(3);
    server.db.setMeta('tombstone_floor', String(server.db.tombstoneFloor() + 1));
    expect((await request(admin)).body.code).toBe('DRAFT_SCOPE_CHANGED');
    expect((await admin.get(path)).body.versions).toHaveLength(3);
  } finally { clone.close(); }
});

it('persists an ordered rehearsal and serializes retries, approval and rejection without delivery', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const colleague = await loginAgent(server.app, 'producer@akhbar.tv');
  const path = base + '/' + randomUUID();
  const target = { revision: 1, taskId: 'draft-overdue' };
  const headers = async (agent: typeof admin) => ({ ...web, 'X-NRCS-Rule-Draft-Scope': encodeURIComponent(JSON.stringify((await agent.get(base + '/scope')).body.scope)) });
  const auth = await headers(admin);
  const preview = async () => (await admin.post(path + '/preview').set(auth).send(target).expect(200)).body;
  const step = (cursor: string, decision: string) => admin.post(path + '/rehearse').set(auth).send({ ...target, cursor, decision });
  const guarded = { ...rule, conditions: [{ kind: 'status_is', value: 'TODO' }],
    otherwiseActions: ['assignee_reminder', 'request_approval', 'department_escalation'] };
  const notifications = server.db.listCollection('notifications');
  const task = server.db.getRow('tasks', target.taskId)!;
  const before = server.db.currentRev();
  await admin.post(path + '/versions').set(auth).send({ expectedRevision: 0, requestId: randomUUID(), rule: guarded }).expect(200);
  const first = await preview();
  expect(first.progress).toMatchObject({ status: 'ready', step: 0 });
  expect(first.result.branch).toBe('otherwise');
  const payload = { ...target, cursor: first.progress.cursor, decision: 'advance' };
  await admin.post(path + '/rehearse').set(web).send(payload).expect(409);
  await colleague.post(path + '/rehearse').set(await headers(colleague)).send(payload).expect(404);
  await step(first.progress.cursor, 'approve').expect(409);
  const pair = await Promise.all([step(first.progress.cursor, 'advance'), step(first.progress.cursor, 'advance')]);
  expect(pair.map(r => r.status)).toEqual([200, 200]);
  const waiting = (await preview()).progress;
  expect(waiting).toMatchObject({ status: 'awaiting_approval', step: 1 });
  expect(pair[0].body.progress).toEqual(waiting);
  expect(pair[1].body.progress).toEqual(waiting);
  await step(waiting.cursor, 'advance').expect(409);
  const next = (await step(waiting.cursor, 'approve').expect(200)).body;
  expect(next).toMatchObject({ executionEnabled: false, progress: { status: 'ready', step: 2 } });
  await step(waiting.cursor, 'reject').expect(409);
  const completed = (await step(next.progress.cursor, 'advance').expect(200)).body.progress;
  expect(completed).toMatchObject({ status: 'completed', step: 3 });
  expect((await preview()).progress).toEqual(completed);
  await step(completed.cursor, 'advance').expect(409);
  expect(server.db.currentRev()).toBe(before);
  expect(server.db.listCollection('notifications')).toEqual(notifications);
  expect(server.db.getRow('tasks', target.taskId)).toEqual(task);
});

it('stops a rejected rehearsal and rejects stale task, revision or branch cursors', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const path = base + '/' + randomUUID();
  const headers = { ...web, 'X-NRCS-Rule-Draft-Scope': encodeURIComponent(JSON.stringify((await admin.get(base + '/scope')).body.scope)) };
  const target = { revision: 1, taskId: 'draft-overdue' };
  const guarded = { ...rule, actions: ['request_approval', 'assignee_reminder'] };
  const save = (expectedRevision: number) => admin.post(path + '/versions').set(headers).send({ expectedRevision, requestId: randomUUID(), rule: guarded }).expect(200);
  const preview = async () => (await admin.post(path + '/preview').set(headers).send(target).expect(200)).body.progress;
  const step = (cursor: string, decision: string) => admin.post(path + '/rehearse').set(headers).send({ ...target, cursor, decision });
  await save(0);
  const first = await preview();
  await step(first.cursor, 'reject').expect(200);
  const rejected = await preview();
  expect(rejected.status).toBe('rejected');
  await step(rejected.cursor, 'advance').expect(409);
  const reset = (await step(rejected.cursor, 'restart').expect(200)).body.progress;
  expect(reset).toMatchObject({ status: 'awaiting_approval', step: 0 });
  expect(reset.cursor).not.toBe(first.cursor);
  expect((await step(rejected.cursor, 'restart').expect(200)).body.progress).toEqual(reset);
  await step(first.cursor, 'approve').expect(409);
  await step(reset.cursor, 'restart').expect(409);
  const task = server.db.getRow('tasks', target.taskId)!;
  server.db.writeRow('tasks', task.id, { ...task.d, title: 'نسخة جديدة' }, task.p, null);
  await step(reset.cursor, 'approve').expect(409);
  const fresh = await preview();
  expect(fresh.status).toBe('awaiting_approval');
  expect(fresh.cursor).not.toBe(first.cursor);
  await save(1);
  await step(fresh.cursor, 'approve').expect(409);
  expect(await preview()).toBeUndefined();
});

it('resumes from persisted receipts with a fresh scope and never crosses a time-based branch change', async () => {
  const { db, config } = server;
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const path = base + '/' + randomUUID();
  const headers = async (agent: typeof admin) => ({ ...web, 'X-NRCS-Rule-Draft-Scope': encodeURIComponent(JSON.stringify((await agent.get(base + '/scope')).body.scope)) });
  const target = { revision: 1, taskId: 'draft-overdue' };
  const row = db.getRow('tasks', target.taskId)!;
  const now = Date.now();
  db.writeRow('tasks', row.id, { ...row.d, dueDate: new Date(now - 60_000).toISOString() }, row.p, null);
  const auth = await headers(admin);
  const guarded = { ...rule, conditions: [{ kind: 'overdue_minutes_at_least', value: 5 }],
    otherwiseActions: ['assignee_reminder', 'request_approval'] };
  await admin.post(path + '/versions').set(auth).send({ expectedRevision: 0, requestId: randomUUID(), rule: guarded }).expect(200);
  const first = (await admin.post(path + '/preview').set(auth).send(target).expect(200)).body;
  const waiting = (await admin.post(path + '/rehearse').set(auth)
    .send({ ...target, cursor: first.progress.cursor, decision: 'advance' }).expect(200)).body.progress;
  const fresh = await loginAgent(createApp(db, config).app, 'admin@akhbar.tv');
  const current = await headers(fresh);
  const approve = { ...target, cursor: waiting.cursor, decision: 'approve' };
  await fresh.post(path + '/rehearse').set(auth).send(approve).expect(409);
  const preview = async () => (await fresh.post(path + '/preview').set(current).send(target).expect(200)).body;
  expect((await preview()).progress).toEqual(waiting);
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(now + 6 * 60_000);
    await fresh.post(path + '/rehearse').set(current).send(approve).expect(409);
    const changed = await preview();
    expect(changed.taskVersion).toBe(first.taskVersion);
    expect(changed.result.branch).toBe('then');
    expect(changed.progress).toMatchObject({ status: 'ready', step: 0 });
  } finally { vi.useRealTimers(); }
});
