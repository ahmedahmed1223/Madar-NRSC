import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Client } from 'pg';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { runScheduledWrites } from '../../src/server/scheduledBusinessWrites';
import { drainTaskAutomation, readTaskAutomationRuns, taskAutomationReceiptPrefix } from '../../src/server/taskAutomationRuntimeWorker';
import { NewsroomDatabase } from '../../src/server/db';
import { createApp } from '../../src/server/app';
import { DurableJobs } from '../../src/server/durableJobs';

const path = '/api/v1/task-automation';
const headers = { 'X-NRCS-Client': 'web' };
const taskId = 'checkpoint-task';
const owner = 'usr-1';
const assignee = 'usr-3';
let fixture: Awaited<ReturnType<typeof createTestServer>>;
let db: NewsroomDatabase;
const notices = () => db.listCollection('notifications').filter(row => row.id.startsWith('task-rule-'));
const runs = () => readTaskAutomationRuns(db, owner);
const tick = () => runScheduledWrites(db, { job: 'workReminders' });

beforeEach(async () => {
  vi.stubEnv('EXPERIMENTAL_TASK_REVIEWED_RUNS', '1');
  fixture = await createTestServer(process.env.POSTGRES_TEST_URL ? { DATABASE_ENGINE: 'postgresql' } : {});
  db = fixture.db;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', settings.id, { ...settings.d,
    departments: [{ id: 'newsroom', name: 'قسم الاختبار', headUserId: 'usr-2' }],
  }, settings.p, null);
  for (const id of [owner, 'usr-2', assignee]) {
    const user = db.getRow('users', id)!;
    const scope = id === owner ? { stationId: 'gaza', managedStationIds: ['beirut'], departmentId: undefined }
      : { stationId: 'beirut', departmentId: 'newsroom' };
    db.writeRow('users', id, { ...user.d, role: 'SUPER_ADMIN', ...scope }, user.p, null);
  }
  db.writeRow('tasks', taskId, { id: taskId, title: 'مهمة تجريبية', status: 'IN_PROGRESS', priority: 'NORMAL',
    stationId: 'beirut', assigneeId: assignee, departmentId: 'newsroom', dueDate: new Date(Date.now() - 60_000).toISOString() }, 0, owner);
  const agent = await loginAgent(fixture.app, 'admin@akhbar.tv');
  const draftId = randomUUID();
  const draft = '/api/v1/task-rule-drafts/' + draftId;
  const draftHeaders = { ...headers, 'X-NRCS-Rule-Draft-Scope':
    encodeURIComponent(JSON.stringify((await agent.get('/api/v1/task-rule-drafts/scope')).body.scope)) };
  const rule = { event: 'task.deadline_passed', conditions: [{ kind: 'status_is', value: 'TODO' }],
    actions: ['assignee_reminder'], otherwiseActions: ['assignee_reminder', 'department_escalation'] };
  await agent.post(draft + '/versions').set(draftHeaders).send({ requestId: randomUUID(), expectedRevision: 0, rule }).expect(200);
  const target = { taskId, revision: 1 };
  let { progress } = (await agent.post(draft + '/preview').set(draftHeaders).send(target).expect(200)).body;
  for (let step = 0; step < 2; step++) {
    progress = (await agent.post(draft + '/rehearse').set(draftHeaders)
      .send({ ...target, cursor: progress.cursor, decision: 'advance' }).expect(200)).body.progress;
  }
  const state = (await agent.get(path).expect(200)).body.data;
  const publicationId = randomUUID();
  await agent.put(path).set(headers).send({ action: 'run-once', scope: state.scope, expectedVersion: state.version,
    requestId: publicationId, draftId, ...target, branch: 'otherwise', cursor: progress.cursor, confirmed: true }).expect(200);
  for (const [stage, email] of [['review', 'editor@akhbar.tv'], ['final', 'journalist@akhbar.tv']]) {
    const approver = await loginAgent(fixture.app, email);
    const { scope, version } = (await approver.get(path).expect(200)).body.data;
    await approver.put(path).set(headers).send({ action: 'decide', scope, expectedVersion: version,
      publicationId, stage, decision: 'approve', confirmed: true }).expect(200);
  }
  expect(runs().pending).toMatchObject([{ stationId: 'beirut', completedSteps: 0 }]);
}, 30_000);

afterEach(() => {
  if (db !== fixture.db) db.close();
  fixture.close();
  vi.unstubAllEnvs();
});

async function interruptAfterCommit(queue = false) {
  const identity = db.dbId;
  const { postgresSchema, postgresUrl, storedSecrets } = fixture.config.database;
  const postgres = db.engine === 'postgresql';
  const job = runs().pending[0];
  db.close();
  const child = spawn(process.execPath, ['--import', 'tsx', 'tests/server/fixtures/taskAutomationCommitted.ts',
    fixture.dir, postgres ? postgresSchema : 'sqlite', identity, job.id, queue ? 'queue' : 'direct'], {
    env: { ...process.env, NODE_ENV: 'test', EXPERIMENTAL_TASK_REVIEWED_RUNS: '1' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true,
  });
  const exited = once(child, 'exit');
  try {
    const signal = AbortSignal.timeout(30_000);
    const [message] = await Promise.race([once(child, 'message', { signal }), exited]);
    expect(message).toBe('committed');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  }
  expect(child.signalCode).toBe('SIGKILL');
  db = new NewsroomDatabase(fixture.dir, postgres ? { engine: 'postgresql', schema: postgresSchema } : undefined,
    postgresUrl, identity, storedSecrets);
  expect(notices().map(row => row.d.userId)).toEqual([assignee]);
  expect(runs().pending).toMatchObject([{ id: job.id, completedSteps: 1, delivered: 1 }]);
  expect(runs().recent).toEqual([]);
}

const audit = (action: string) => db.listCollection('auditLogs').filter(row => row.d.actionType === action);

async function resumeLostQueueJob() {
  const connectionString = fixture.config.database.postgresUrl!;
  const schema = db.postgresSchema!;
  if (!/^madar_test_[a-f0-9]{12}$/.test(schema)) throw Error('Expected an isolated task automation database');
  const jobs = new DurableJobs(connectionString, schema, () => {});
  const client = new Client({ connectionString });
  await client.connect();
  const status = async () => (await client.query(
    `SELECT id, state, attempts_started FROM "${jobs.schema}".job WHERE name = 'workReminders'`)).rows;
  try {
    const [abandoned] = await status();
    expect(abandoned).toMatchObject({ state: 'active', attempts_started: 1 });
    await jobs.initialize();
    jobs.register('workReminders', tick, 'newsroom');
    await jobs.start();
    await expect.poll(status, { timeout: 105_000, interval: 500 })
      .toEqual([{ ...abandoned, state: 'completed', attempts_started: 2 }]);
  } finally {
    await jobs.close();
    try { await client.query(`DROP SCHEMA IF EXISTS "${jobs.schema}" CASCADE`); } finally { await client.end(); }
  }
}

it('rechecks authority between committed steps and retains the true delivery count on revocation', async () => {
  await interruptAfterCommit();
  const actor = db.getRow('users', owner)!;
  db.writeRow('users', owner, { ...actor.d, role: 'REPORTER', customPermissions: ['!tasks.manage_automation'] }, actor.p, null);
  await tick();
  expect(runs().recent).toMatchObject([{ result: 'disabled', notifications: 1, completedSteps: 1 }]);
  expect(runs().pending).toHaveLength(0);
  db.writeRow('users', owner, actor.d, actor.p, null);
  await tick();
  expect(notices().map(row => row.d.userId)).toEqual([assignee]);
  expect(audit('TASK_AUTOMATION_STEP')).toHaveLength(1);
  expect(audit('TASK_AUTOMATION_STOPPED')).toHaveLength(1);
  expect(audit('TASK_AUTOMATION_EXECUTED')).toHaveLength(0);
}, 60_000);

it('resumes only the next effect after killing the scheduled writer, with separate private history and audit', async () => {
  const queue = db.engine === 'postgresql';
  await interruptAfterCommit(queue);
  const [first] = notices();
  const [record] = audit('TASK_AUTOMATION_STEP');
  if (queue) await resumeLostQueueJob();
  else await tick();
  expect(runs().pending).toEqual([]);
  await tick();
  expect(notices().map(row => row.d.userId).sort()).toEqual(['usr-2', assignee]);
  expect(notices().every(row => row.d.inAppOnly)).toBe(true);
  expect(db.getRow('notifications', first.id)).toEqual(first);
  expect(audit('TASK_AUTOMATION_STEP')).toHaveLength(2);
  expect(db.getRow('auditLogs', record.id)).toEqual(record);
  expect(audit('TASK_AUTOMATION_EXECUTED')).toHaveLength(1);
  expect(runs().pending).toEqual([]);
  const app = createApp(db, fixture.config).app;
  const author = await loginAgent(app, 'admin@akhbar.tv');
  const reviewer = await loginAgent(app, 'editor@akhbar.tv');
  const state = (await author.get(path).expect(200)).body.data;
  expect(state.recent).toMatchObject([{ completedSteps: 2, result: 'completed', notifications: 2, attempts: 1 }]);
  expect(JSON.stringify(state.recent)).not.toContain('usr-2');
  expect((await reviewer.get(path).expect(200)).body.data.recent).toEqual([]);
}, 150_000);

it('links retry and completion to the same action without persisting raw writer errors', async () => {
  await tick();
  const [job] = runs().pending;
  const original = db.setMeta.bind(db);
  const interrupted = vi.spyOn(db, 'setMeta').mockImplementation((key, value) => {
    if (key === taskAutomationReceiptPrefix + job.id && JSON.parse(value).result === 'completed') {
      throw Error('private-writer-error');
    }
    original(key, value);
  });
  try { expect(drainTaskAutomation(db)).toBe(0); } finally { interrupted.mockRestore(); }
  expect(runs().pending).toMatchObject([{ completedSteps: 1, delivered: 1, attempts: 1 }]);
  expect(notices().map(row => row.d.userId)).toEqual([assignee]);
  expect(audit('TASK_AUTOMATION_STEP')).toHaveLength(1);
  const [scheduled] = audit('TASK_AUTOMATION_RETRY');
  expect(scheduled?.d.details).toContain(job.id + ':2');
  expect(drainTaskAutomation(db, new Date(Date.now() + 61_000))).toBe(1);
  expect(runs().recent).toMatchObject([{ id: job.id, ruleRevision: 1, completedSteps: 2, attempts: 2, notifications: 2 }]);
  const [finished] = runs().recent;
  const [entry] = audit('TASK_AUTOMATION_EXECUTED');
  expect(entry.d.targetId).toBe(finished.taskId);
  for (const field of [finished.draftId, finished.publicationId, finished.stationId, finished.result, 'الإصدار ' + finished.ruleRevision]) {
    expect(entry.d.details).toContain(field);
  }
  expect(entry.d.details).not.toContain(db.getRow('tasks', taskId)!.d.title);
  expect(audit('TASK_AUTOMATION_STEP').filter(entry => String(entry.d.details).includes(job.id + ':2'))).toHaveLength(1);
  expect(JSON.stringify([runs(), db.listCollection('auditLogs')])).not.toContain('private-writer-error');
}, 30_000);
