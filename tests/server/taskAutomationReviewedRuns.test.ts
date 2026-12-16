import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { runScheduledWrites } from '../../src/server/scheduledBusinessWrites';
import { createApp } from '../../src/server/app';
import { NewsroomDatabase } from '../../src/server/db';
import { readTaskAutomationPolicy, writeTaskAutomationPolicy } from '../../src/server/taskAutomationRuntimePolicy';
import { drainTaskAutomation, enqueueDueTaskAutomation, taskAutomationReceiptPrefix } from '../../src/server/taskAutomationRuntimeWorker';

const root = '/api/v1/task-automation';
const drafts = '/api/v1/task-rule-drafts';
const web = { 'X-NRCS-Client': 'web' };
const feature = 'EXPERIMENTAL_TASK_REVIEWED_RUNS';
const branch = {
  event: 'task.deadline_passed', conditions: [{ kind: 'status_is', value: 'TODO' }],
  actions: ['assignee_reminder'], otherwiseActions: ['assignee_reminder', 'department_escalation'],
};
let fixture: Awaited<ReturnType<typeof createTestServer>>;
let db: NewsroomDatabase;
let agent: Awaited<ReturnType<typeof loginAgent>>;
const snapshot = async () => (await agent.get(root).expect(200)).body.data;
const notices = () => db.listCollection('notifications').filter(row => row.id.startsWith('task-rule-'));
const put = (body: object) => agent.put(root).set(web).send(body);
const external = vi.fn();

beforeEach(async () => {
  vi.stubEnv(feature, '1');
  fixture = await createTestServer();
  db = fixture.db;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', settings.id, { ...settings.d,
    departments: [{ id: 'newsroom', name: 'قسم الاختبار', headUserId: 'usr-2' }],
  }, settings.p, null);
  for (const id of ['usr-1', 'usr-2', 'usr-3']) {
    const user = db.getRow('users', id)!;
    db.writeRow('users', id, { ...user.d, role: 'SUPER_ADMIN', stationId: 'gaza', departmentId: 'newsroom' }, user.p, null);
  }
  agent = await loginAgent(fixture.app, 'admin@akhbar.tv');
  vi.stubGlobal('fetch', external.mockClear());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (db !== fixture.db) db.close();
  fixture.close();
  expect(external).not.toHaveBeenCalled();
});

type Agent = typeof agent;
async function decision(who: Agent, publicationId: string, stage: 'review' | 'final', choice = 'approve') {
  const { scope, version } = (await who.get(root).expect(200)).body.data;
  return { action: 'decide', scope, expectedVersion: version, publicationId, stage, decision: choice, confirmed: true };
}
async function approve(publicationId: string) {
  for (const [stage, email] of [['review', 'editor@akhbar.tv'], ['final', 'journalist@akhbar.tv']] as const) {
    const who = await loginAgent(fixture.app, email);
    const body = await decision(who, publicationId, stage);
    await who.put(root).set(web).send(body).expect(200);
    await who.put(root).set(web).send(body).expect(200);
  }
}
async function submitAndApprove(command: { requestId: string }) {
  await put(command).expect(200);
  await approve(command.requestId);
}

async function rehearse(status = 'IN_PROGRESS', rule: object = branch, stationId = 'gaza', departmentId = 'newsroom') {
  const taskId = 'once-' + randomUUID();
  db.writeRow('tasks', taskId, { id: taskId, title: 'مهمة معتمدة', status, priority: 'NORMAL', stationId,
    assigneeId: stationId === 'gaza' ? 'usr-1' : 'usr-3', departmentId, dueDate: new Date(Date.now() - 60_000).toISOString() }, 0, 'usr-1');
  const draftId = randomUUID();
  const path = drafts + '/' + draftId;
  const headers = { ...web, 'X-NRCS-Rule-Draft-Scope': encodeURIComponent(JSON.stringify((await agent.get(drafts + '/scope')).body.scope)) };
  await agent.post(path + '/versions').set(headers).send({ requestId: randomUUID(), expectedRevision: 0, rule }).expect(200);
  const target = { taskId, revision: 1 };
  const preview = (await agent.post(path + '/preview').set(headers).send(target).expect(200)).body;
  const step = async (cursor: string, decision: string) => (await agent.post(path + '/rehearse').set(headers)
    .send({ ...target, cursor, decision }).expect(200)).body.progress;
  let progress = preview.progress;
  for (const effect of preview.result.effects) progress = await step(progress.cursor, effect.kind === 'request_approval' ? 'approve' : 'advance');
  expect(progress.status).toBe('completed');
  const state = await snapshot();
  const command = { action: 'run-once', scope: state.scope, expectedVersion: state.version, requestId: randomUUID(), draftId,
    ...target, branch: preview.result.branch, cursor: progress.cursor, confirmed: true };
  return { command, preview, step, taskId };
}

it.each(['review', 'final'] as const)('stops at rejection during %s, including after repeated requests', async stage => {
  const { command } = await rehearse();
  const id = command.requestId;
  await put(command).expect(200);
  expect((await snapshot()).pending).toEqual([]);
  await put(await decision(agent, id, 'review')).expect(403);
  const reviewer = await loginAgent(fixture.app, 'editor@akhbar.tv');
  const approver = await loginAgent(fixture.app, 'journalist@akhbar.tv');
  await approver.put(root).set(web).send(await decision(approver, id, 'final')).expect(409);
  if (stage === 'final') {
    await reviewer.put(root).set(web).send(await decision(reviewer, id, 'review')).expect(200);
    await reviewer.put(root).set(web).send(await decision(reviewer, id, 'final')).expect(409);
    expect((await snapshot()).pending).toEqual([]);
  }
  const who = stage === 'review' ? reviewer : approver;
  const refusal = await decision(who, id, stage, 'reject');
  for (let i = 0; i < 2; i++) await who.put(root).set(web).send(refusal).expect(200);
  await put(command).expect(200);
  await who.put(root).set(web).send(await decision(who, id, stage)).expect(409);
  expect(await snapshot()).toMatchObject({ pending: [], publications: [{ reviewed: { stage: 'rejected' } }] });
  expect(drainTaskAutomation(db)).toBe(0);
  expect(notices()).toEqual([]);
  expect(db.listCollection('auditLogs').filter(r => r.d.actionType === 'TASK_AUTOMATION_RUN_REJECTED')).toHaveLength(1);
});

it('requires explicit authority over the destination at every stage and displays only the approved effects', async () => {
  const update = (id: string, patch: object) => {
    const user = db.getRow('users', id)!;
    db.writeRow('users', id, { ...user.d, ...patch }, user.p, null);
  };
  const { command, taskId } = await rehearse('TODO', branch, 'beirut');
  await put(command).expect(409);
  expect((await snapshot()).publications).toEqual([]);
  update('usr-1', { managedStationIds: ['beirut'] });
  update('usr-3', { stationId: 'beirut' });
  await put(command).expect(200);
  const reviewer = await loginAgent(fixture.app, 'editor@akhbar.tv');
  const id = command.requestId;
  expect((await reviewer.get(root)).body.data.inbox).toEqual([]);
  await reviewer.put(root).set(web).send(await decision(reviewer, id, 'review')).expect(409);
  update('usr-2', { managedStationIds: ['beirut'] });
  const { inbox, publications } = (await reviewer.get(root).expect(200)).body.data;
  expect(publications).toEqual([]);
  expect(inbox).toMatchObject([{ publicationId: id, taskId, branch: 'then', actions: ['assignee_reminder'], targetStationId: 'beirut' }]);
  expect(inbox[0]).not.toHaveProperty('cursor');
  await approve(id);
  expect(drainTaskAutomation(db)).toBe(1);
  await put(command).expect(200);
  expect(drainTaskAutomation(db)).toBe(0);
  const next = await rehearse('TODO', branch, 'beirut');
  await submitAndApprove(next.command);
  update('usr-2', { managedStationIds: [] });
  expect(drainTaskAutomation(db)).toBe(0);
  expect(notices().map(r => r.d.userId)).toEqual(['usr-3']);
});

it('pins the destination department and stops between steps if its delegated leadership is revoked', async () => {
  const configure = (headUserId: string, stationIds = ['beirut']) => {
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, departments: [
      { id: 'newsroom', name: 'المركز' },
      { id: 'editing', name: 'التحرير', headUserId, stationIds },
    ] }, settings.p, null);
  };
  configure('usr-2');
  for (const id of ['usr-1', 'usr-2', 'usr-3']) {
    const user = db.getRow('users', id)!;
    const scope = id === 'usr-1' ? { managedStationIds: ['beirut'] } : { stationId: 'beirut', departmentId: 'editing' };
    db.writeRow('users', id, { ...user.d, ...scope }, user.p, null);
  }
  const { command } = await rehearse('IN_PROGRESS', branch, 'beirut', 'editing');
  await put(command).expect(409);
  configure('usr-1', ['gaza']);
  await put({ ...command, scope: (await snapshot()).scope }).expect(409);
  configure('usr-1');
  await put({ ...command, scope: (await snapshot()).scope }).expect(200);
  const reviewer = await loginAgent(fixture.app, 'editor@akhbar.tv');
  expect((await reviewer.get(root)).body.data.inbox).toMatchObject([{ targetStationId: 'beirut', targetDepartmentId: 'editing' }]);
  await approve(command.requestId);
  expect(drainTaskAutomation(db)).toBe(1);
  expect(notices().map(row => row.d.userId)).toEqual(['usr-3']);
  configure('usr-2');
  expect(drainTaskAutomation(db)).toBe(0);
  expect(notices().map(row => row.d.userId)).toEqual(['usr-3']);
  expect((await snapshot()).recent).toMatchObject([{ result: 'rule-not-matched', stationId: 'beirut', targetDepartmentId: 'editing' }]);
});

it('does not let a superseded reviewed revision reach final approval', async () => {
  const { command } = await rehearse();
  await put(command).expect(200);
  const reviewer = await loginAgent(fixture.app, 'editor@akhbar.tv');
  const final = await loginAgent(fixture.app, 'journalist@akhbar.tv');
  await reviewer.put(root).set(web).send(await decision(reviewer, command.requestId, 'review')).expect(200);
  const stale = await decision(final, command.requestId, 'final');
  await agent.post(drafts + '/' + command.draftId + '/versions').set(web).send({
    requestId: randomUUID(), expectedRevision: 1, rule: { ...branch, otherwiseActions: ['department_escalation'] },
  }).expect(200);
  expect((await final.get(root)).body.data.inbox).toEqual([]);
  await final.put(root).set(web).send(stale).expect(409);
  expect((await snapshot()).pending).toEqual([]);
  expect(drainTaskAutomation(db)).toBe(0);
  expect(notices()).toEqual([]);
});

it('requires opt-in, exact rehearsal, permission and explicit approval for a single task only', async () => {
  vi.stubEnv(feature, '');
  const { command, preview, step } = await rehearse();
  expect((await snapshot()).reviewedRunsEnabled).not.toBe(true);
  await put(command).expect(403);
  vi.stubEnv(feature, '1');
  expect((await snapshot()).reviewedRunsEnabled).toBe(true);
  vi.stubEnv('NODE_ENV', 'production');
  expect((await snapshot()).reviewedRunsEnabled).not.toBe(true);
  await put(command).expect(403);
  vi.stubEnv('NODE_ENV', 'test');
  await put({ ...command, confirmed: false }).expect(400);
  await put({ ...command, cursor: preview.progress.cursor }).expect(409);
  await put({ ...command, branch: 'then' }).expect(409);
  await put({ ...command, scope: '0'.repeat(64) }).expect(409);
  const reporter = await loginAgent(fixture.app, 'reporter@akhbar.tv');
  await reporter.put(root).set(web).send(command).expect(403);
  await step(command.cursor, 'restart');
  await put(command).expect(409);
  const unsafe = await rehearse('TODO', { ...branch, otherwiseActions: ['request_approval'] });
  await put(unsafe.command).expect(400);
  expect((await snapshot()).pending).toHaveLength(0);
  expect(notices()).toHaveLength(0);
});

it('recovers the approved branch after losing its acknowledgement, without replaying it for another task', async () => {
  const { command, taskId } = await rehearse();
  expect(command.branch).toBe('otherwise');
  const approvals = await Promise.all([put(command).expect(200), put(command).expect(200)]);
  expect(approvals[0].body).toEqual(approvals[1].body);
  expect(approvals[0].body.data.publication.reviewed).toMatchObject({ taskId, branch: 'otherwise' });
  await put({ ...command, taskId: 'other' }).expect(409);
  await approve(command.requestId);
  const current = await snapshot();
  await put({ ...command, requestId: randomUUID(), expectedVersion: current.version }).expect(409);
  const row = db.getRow('tasks', taskId)!;
  const other = { ...row.d, id: 'other-task', dueDate: new Date(Date.now() + 1_000).toISOString() };
  db.writeRow('tasks', other.id, other, 0, 'usr-1');
  db.transaction(() => enqueueDueTaskAutomation(db, other as never, readTaskAutomationPolicy(db).publications, new Date(Date.now() + 5000)));
  expect((await snapshot()).pending).toMatchObject([{ taskId }]);
  const now = new Date();
  const original = db.setMeta.bind(db);
  const interrupted = vi.spyOn(db, 'setMeta').mockImplementation((key, value) => {
    if (key === taskAutomationReceiptPrefix + current.pending[0].id && JSON.parse(value).result === 'completed') throw Error('synthetic acknowledgement failure');
    original(key, value);
  });
  try {
    expect(drainTaskAutomation(db, now)).toBe(1);
    expect(drainTaskAutomation(db, now)).toBe(0);
  } finally { interrupted.mockRestore(); }
  expect(notices().map(row => row.d.userId)).toEqual(['usr-1']);
  expect((await snapshot()).pending[0].attempts).toBe(1);
  const { database } = fixture.config;
  const postgres = db.engine === 'postgresql';
  db.close();
  db = new NewsroomDatabase(fixture.dir, postgres ? { engine: 'postgresql', schema: database.postgresSchema } : undefined,
    database.postgresUrl, undefined, database.storedSecrets);
  agent = await loginAgent(createApp(db, fixture.config).app, 'admin@akhbar.tv');
  const retryAt = new Date(now.getTime() + 61_000);
  expect(drainTaskAutomation(db, retryAt)).toBe(1);
  expect(drainTaskAutomation(db, retryAt)).toBe(0);
  expect(notices().map(row => row.d.userId).sort()).toEqual(['usr-1', 'usr-2']);
  expect(notices().every(row => row.d.inAppOnly === true)).toBe(true);
  expect((await snapshot()).recent).toMatchObject([{ taskId, notifications: 2, result: 'completed', attempts: 2 }]);
  expect(db.getRow('tasks', taskId)).toEqual(row);
  expect(db.listCollection('auditLogs').filter(row => row.d.actionType === 'TASK_AUTOMATION_RUN_APPROVED')).toHaveLength(1);
});

it('checks the exact rehearsal generation and branch again before sending, even when the task has not changed', async () => {
  const restarted = await rehearse();
  await submitAndApprove(restarted.command);
  await restarted.step(restarted.command.cursor, 'restart');
  expect(drainTaskAutomation(db)).toBe(0);
  const timed = await rehearse('IN_PROGRESS', { ...branch, conditions: [{ kind: 'overdue_minutes_at_least', value: 5 }] });
  expect(timed.command.branch).toBe('otherwise');
  await submitAndApprove(timed.command);
  expect(drainTaskAutomation(db, new Date(Date.now() + 6 * 60_000))).toBe(0);
  expect((await snapshot()).recent.map((item: { result: string }) => item.result)).toEqual(['rule-not-matched', 'rule-not-matched']);
  const revoked = await rehearse();
  await submitAndApprove(revoked.command);
  const owner = db.getRow('users', 'usr-1')!;
  db.writeRow('users', owner.id, { ...owner.d, departmentId: 'changed-department' }, owner.p, null);
  expect(drainTaskAutomation(db)).toBe(0);
  expect(notices()).toHaveLength(0);
});

it('serializes competing approvals and recovers a process lost inside the notification transaction', async () => {
  const { command, taskId } = await rehearse();
  const other = await loginAgent(fixture.app, 'admin@akhbar.tv');
  const competitor = { ...command, requestId: randomUUID() };
  const replies = await Promise.all([put(command), other.put(root).set(web).send(competitor)]);
  expect(replies.map(reply => reply.status).sort()).toEqual([200, 409]);
  const winner = replies[0].status === 200 ? command : competitor;
  await approve(winner.requestId);
  const before = await snapshot();
  expect(before.publications).toMatchObject([{ id: winner.requestId }]);
  expect(before.pending).toMatchObject([{ taskId, publicationId: winner.requestId, attempts: 0 }]);
  expect(notices()).toHaveLength(0);
  const receipt = taskAutomationReceiptPrefix + before.pending[0].id;
  const pending = db.getMeta(receipt);
  const identity = db.dbId;
  const { postgresSchema, postgresUrl, storedSecrets } = fixture.config.database;
  const postgres = db.engine === 'postgresql';
  db.close();
  // The process owning the writer lease exits without closing or rolling back the transaction.
  const crashed = spawnSync(process.execPath, ['--import', 'tsx', 'tests/server/fixtures/taskAutomationInterrupted.ts',
    fixture.dir, postgres ? postgresSchema : 'sqlite', identity, before.pending[0].id], {
    env: { ...process.env, NODE_ENV: 'test', [feature]: '1' }, timeout: 20_000, encoding: 'utf8', windowsHide: true,
  });
  expect(crashed.status, crashed.stderr).toBe(86);
  db = new NewsroomDatabase(fixture.dir, postgres ? { engine: 'postgresql', schema: postgresSchema } : undefined,
    postgresUrl, identity, storedSecrets);
  agent = await loginAgent(createApp(db, fixture.config).app, 'admin@akhbar.tv');
  expect(db.dbId).toBe(identity);
  expect(db.getMeta(receipt)).toEqual(pending);
  expect((await snapshot()).pending).toEqual(before.pending);
  expect((await snapshot()).recent).toEqual([]);
  expect(notices()).toHaveLength(0);
  await put(winner).expect(409); // The server epoch changed.
  await put({ ...winner, scope: (await snapshot()).scope }).expect(200);
  await Promise.all([runScheduledWrites(db, { job: 'workReminders' }), runScheduledWrites(db, { job: 'workReminders' })]);
  const after = await snapshot();
  expect(after.pending).toEqual([]);
  expect(after.recent).toMatchObject([{ taskId, result: 'completed', notifications: 2, attempts: 1 }]);
  expect(notices().map(row => row.d.userId).sort()).toEqual(['usr-1', 'usr-2']);
  expect(notices().every(row => row.d.inAppOnly === true)).toBe(true);
  expect(JSON.parse(db.getMeta(receipt)!)).toMatchObject({ result: 'completed' });
  const audit = db.listCollection('auditLogs');
  expect(audit.filter(row => row.d.actionType === 'TASK_AUTOMATION_RUN_APPROVED')).toHaveLength(1);
  expect(audit.filter(row => row.d.actionType === 'TASK_AUTOMATION_EXECUTED')).toHaveLength(1);
}, 45_000);

it('cancels a pending approval if the draft is superseded or the owner loses permission in the same department', async () => {
  const changed = await rehearse();
  await submitAndApprove(changed.command);
  await agent.post(drafts + '/' + changed.command.draftId + '/versions').set(web).send({
    requestId: randomUUID(), expectedRevision: 1, rule: { ...branch, otherwiseActions: ['assignee_reminder'] },
  }).expect(200);
  await runScheduledWrites(db, { job: 'workReminders' });
  expect((await snapshot()).recent).toMatchObject([{ taskId: changed.taskId, result: 'rule-not-matched', notifications: 0 }]);
  const revoked = await rehearse();
  await submitAndApprove(revoked.command);
  const owner = db.getRow('users', 'usr-1')!;
  db.writeRow('users', owner.id, { ...owner.d, role: 'REPORTER', customPermissions: ['tasks.create_assign', '!tasks.manage_automation'] }, owner.p, null);
  await put(revoked.command).expect(403);
  await runScheduledWrites(db, { job: 'workReminders' });
  db.writeRow('users', owner.id, owner.d, owner.p, null);
  expect((await snapshot()).recent[0]).toMatchObject({ taskId: revoked.taskId, result: 'disabled', notifications: 0 });
  expect(notices()).toHaveLength(0);
}, 30_000);

it('keeps the recurring publications budget separate from the reviewed approvals', async () => {
  const { command } = await rehearse();
  const now = Date.now();
  writeTaskAutomationPolicy(db, { version: command.expectedVersion, publications: Array.from({ length: 40 }, () => ({
    id: randomUUID(), draftId: randomUUID(), ownerId: 'usr-1', stationId: 'gaza', departmentId: 'newsroom', revision: 1,
    publishedAt: new Date(now).toISOString(), expiresAt: new Date(now + 3_600_000).toISOString(), disabledAt: null,
    rule: { event: 'task.deadline_passed' as const, actions: ['assignee_reminder' as const], conditions: [] },
  })) });
  await submitAndApprove(command);
  const state = await snapshot();
  expect(state.publications).toHaveLength(41);
  expect(state.pending).toHaveLength(1);
});

it('executes only the chosen primary branch and cancels stale, disabled or expired approvals', async () => {
  const first = await rehearse('TODO');
  await submitAndApprove(first.command);
  expect(drainTaskAutomation(db)).toBe(1);
  expect(notices().map(row => row.d.userId)).toEqual(['usr-1']);
  const stale = await rehearse();
  await submitAndApprove(stale.command);
  const row = db.getRow('tasks', stale.taskId)!;
  db.writeRow('tasks', row.id, { ...row.d, status: 'TODO' }, row.p, null);
  expect(drainTaskAutomation(db)).toBe(0);
  expect((await snapshot()).recent[0].result).toBe('outdated-task');
  const halt = await rehearse();
  await submitAndApprove(halt.command);
  const state = await snapshot();
  await put({ action: 'disable', confirmed: true, publicationId: halt.command.requestId, scope: state.scope, expectedVersion: state.version }).expect(200);
  expect(drainTaskAutomation(db)).toBe(0);
  const late = await rehearse();
  await submitAndApprove(late.command);
  expect(drainTaskAutomation(db, new Date(Date.now() + 11 * 60_000))).toBe(0);
  const off = await rehearse();
  await submitAndApprove(off.command);
  vi.stubEnv(feature, '');
  expect(drainTaskAutomation(db)).toBe(0);
  expect((await snapshot()).recent[0].result).toBe('disabled');
  expect(notices()).toHaveLength(1);
});
