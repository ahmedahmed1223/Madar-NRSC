import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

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
