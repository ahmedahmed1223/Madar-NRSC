import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { createApp } from '../../src/server/app';
import { NewsroomDatabase } from '../../src/server/db';
import { drainTaskAutomation, taskAutomationReceiptPrefix } from '../../src/server/taskAutomationRuntimeWorker';
import { runTaskScheduling } from '../../src/server/taskScheduling';

const web = { 'X-NRCS-Client': 'web' };
const root = '/api/v1/task-automation';
const drafts = '/api/v1/task-rule-drafts';
const sync = '/api/v1/data/sync';

it('pins an approved rule, recovers an interrupted delivery, and suppresses disabled or out-of-scope jobs', async () => {
  const fixture = await createTestServer();
  let { db, app } = fixture;
  let reopened: NewsroomDatabase | undefined;
  try {
    const owner = db.getRow('users', 'usr-1')!;
    db.writeRow('users', owner.id, { ...owner.d, stationId: 'gaza', departmentId: 'newsroom' }, owner.p, null);
    let agent = await loginAgent(app, owner.d.email);
    const outsider = db.listCollection('users').find(row => row.d.role === 'REPORTER')!;
    const reporter = await loginAgent(app, outsider.d.email);
    await reporter.get(root).set(web).expect(403);
    const rule = { event: 'task.blocked', conditions: [], actions: ['assignee_reminder'] };
    const draftId = randomUUID();
    await agent.post(drafts + '/' + draftId + '/versions').set(web)
      .send({ requestId: randomUUID(), expectedRevision: 0, rule }).expect(200);
    const first = (await agent.get(root).set(web).expect(200)).body.data;
    expect(first.publications).toEqual([]);
    const approval = { action: 'publish', scope: first.scope, expectedVersion: first.version,
      requestId: randomUUID(), draftId, revision: 1, activeHours: 4, confirmed: true };
    await agent.put(root).set(web).send({ ...approval, scope: 'a'.repeat(64) }).expect(409);
    await agent.put(root).set(web).send({ ...approval, confirmed: false }).expect(400);
    const saved = (await agent.put(root).set(web).send(approval).expect(200)).body.data;
    expect(saved.publication).toMatchObject({ id: approval.requestId, revision: 1, stationId: 'gaza', departmentId: 'newsroom' });
    expect((await agent.put(root).set(web).send(approval).expect(200)).body.data).toEqual(saved);
    await agent.put(root).set(web).send({ ...approval, activeHours: 24 }).expect(409);
    await agent.post(drafts + '/' + draftId + '/versions').set(web).send({
      requestId: randomUUID(), expectedRevision: 1,
      rule: { ...rule, actions: ['department_escalation'] },
    }).expect(200);

    const blockTask = async (id: string, stationId = 'gaza') => {
      const body = { id, title: 'مهمة تدريبية', priority: 'NORMAL', stationId,
        departmentId: 'newsroom', assigneeId: owner.id };
      const save = async (data: object, baseV: number) => {
        const result = (await agent.post(sync).set(web).send({
          ops: [{ c: 'tasks', id, op: 'upsert', baseV, d: data }],
        }).expect(200)).body.results[0];
        expect(result).toMatchObject({ ok: true });
        return result.row.v as number;
      };
      const version = await save({ ...body, status: 'TODO' }, 0);
      await save({ ...body, status: 'BLOCKED', blockedReason: 'انقطاع معروف في الاختبار' }, version);
    };
    const notices = () => db.listCollection('notifications').filter(row => row.id.startsWith('task-rule-'));
    const runs = async () => (await agent.get(root).set(web).expect(200)).body.data;
    await blockTask('automatic-synthetic-block');
    expect((await runs()).pending).toMatchObject([{ taskId: 'automatic-synthetic-block', ruleRevision: 1 }]);
    const now = new Date(Date.now() + 1000);
    const setMeta = db.setMeta.bind(db);
    const failReceipt = vi.spyOn(db, 'setMeta').mockImplementation((key, value) => {
      if (key.startsWith(taskAutomationReceiptPrefix) && JSON.parse(value).result === 'completed') {
        throw new Error('synthetic acknowledgement failure');
      }
      setMeta(key, value);
    });
    try { expect(drainTaskAutomation(db, now)).toBe(0); }
    finally { failReceipt.mockRestore(); }
    expect(notices()).toEqual([]);
    expect((await runs()).pending).toMatchObject([{ attempts: 1 }]);
    const postgres = db.engine === 'postgresql';
    const { postgresSchema, postgresUrl, storedSecrets } = fixture.config.database;
    db.close();
    reopened = new NewsroomDatabase(fixture.dir,
      postgres ? { engine: 'postgresql', schema: postgresSchema } : undefined,
      postgresUrl, undefined, storedSecrets);
    db = reopened;
    app = createApp(db, fixture.config).app;
    agent = await loginAgent(app, owner.d.email);
    expect((await runs()).pending).toMatchObject([{ attempts: 1 }]);
    const retryAt = new Date(now.getTime() + 61_000);
    expect(drainTaskAutomation(db, retryAt)).toBe(1);
    expect(drainTaskAutomation(db, retryAt)).toBe(0);
    expect(notices()).toHaveLength(1);
    expect((await runs()).recent[0]).toMatchObject({ result: 'completed', notifications: 1, attempts: 2 });

    // Acknowledgement failures roll back the tentative notices each time. A terminal receipt survives the retry limit.
    await blockTask('automatic-failed-at-limit');
    const beforeFailure = await runs();
    const failedId = beforeFailure.pending[0].id;
    const write = db.setMeta.bind(db);
    const interrupted = vi.spyOn(db, 'setMeta').mockImplementation((key, value) => {
      if (key === taskAutomationReceiptPrefix + failedId && JSON.parse(value).result === 'completed') throw Error('lost receipt');
      write(key, value);
    });
    try {
      for (const minutes of [0, 1, 3, 9]) expect(drainTaskAutomation(db, new Date(retryAt.getTime() + minutes * 60_000))).toBe(0);
    } finally { interrupted.mockRestore(); }
    const terminal = await runs();
    expect(terminal.pending).toEqual([]);
    expect(terminal.recent.filter((entry: { id: string }) => entry.id === failedId)).toMatchObject([
      { attempts: 3, result: 'retry-limit', notifications: 0 },
    ]);
    expect(notices()).toHaveLength(1);

    await blockTask('automatic-disabled-pending');
    await agent.put(root).set(web).send({ action: 'disable', publicationId: approval.requestId,
      scope: (await runs()).scope, expectedVersion: saved.version, confirmed: true }).expect(200);
    expect(drainTaskAutomation(db, retryAt)).toBe(0);
    expect((await runs()).recent[0]).toMatchObject({ result: 'disabled', taskId: 'automatic-disabled-pending' });
    expect(notices()).toHaveLength(1);

    const deadlineId = randomUUID();
    await agent.post(drafts + '/' + deadlineId + '/versions').set(web).send({
      requestId: randomUUID(), expectedRevision: 0,
      rule: { ...rule, event: 'task.deadline_passed', conditions: [{ kind: 'overdue_minutes_at_least', value: 1 }] },
    }).expect(200);
    const state = await runs();
    await agent.put(root).set(web).send({ ...approval, scope: state.scope, requestId: randomUUID(),
      expectedVersion: state.version, draftId: deadlineId }).expect(200);
    // A second independently approved rule for the same event and recipient yields one notification.
    const equivalent = randomUUID();
    await agent.post(drafts + '/' + equivalent + '/versions').set(web).send({
      requestId: randomUUID(), expectedRevision: 0,
      rule: { ...rule, event: 'task.deadline_passed', conditions: [{ kind: 'overdue_minutes_at_least', value: 1 }] },
    }).expect(200);
    const updated = await runs();
    await agent.put(root).set(web).send({ ...approval, scope: updated.scope, requestId: randomUUID(),
      expectedVersion: updated.version, draftId: equivalent }).expect(200);
    const due = new Date(Date.now() + 5 * 60_000);
    const task = { id: 'automatic-due', title: 'اختبار موعد انتهاء المهمة', stationId: 'gaza',
      departmentId: 'newsroom', assigneeId: owner.id, status: 'TODO', priority: 'NORMAL', dueDate: due.toISOString() };
    db.writeRow('tasks', task.id, task, 0, owner.id);
    runTaskScheduling(db, db.dataDir, due);
    expect(notices()).toHaveLength(1);
    const later = new Date(due.getTime() + 61_000);
    runTaskScheduling(db, db.dataDir, later);
    runTaskScheduling(db, db.dataDir, later);
    expect(notices()).toHaveLength(2);
    const outcomes = (await runs()).recent.filter((job: { taskId: string }) => job.taskId === task.id);
    expect(outcomes).toMatchObject([
      { result: 'already-delivered', attempts: 1, notifications: 0 },
      { result: 'completed', attempts: 1, notifications: 1 },
    ]);

    const oldScope = (await runs()).scope;
    const moved = db.getRow('users', owner.id)!;
    db.writeRow('users', owner.id, { ...moved.d, departmentId: 'production' }, moved.p, null);
    await agent.put(root).set(web).send({ ...approval, scope: oldScope }).expect(409);
  } finally { reopened?.close(); fixture.close(); }
});

it('keeps branching, review triggers and approval requests in simulation even with publication permission', async () => {
  const fixture = await createTestServer();
  try {
    const { db, app } = fixture;
    const owner = db.getRow('users', 'usr-1')!;
    db.writeRow('users', owner.id, { ...owner.d, stationId: 'gaza', departmentId: 'newsroom' }, owner.p, null);
    const agent = await loginAgent(app, owner.d.email);
    const taskId = 'simulation-only';
    db.writeRow('tasks', taskId, { id: taskId, title: 'تجربة', status: 'IN_REVIEW', priority: 'NORMAL', stationId: 'gaza',
      assigneeId: owner.id, departmentId: 'newsroom', dueDate: '2000-01-01T12:00:00Z' }, 0, owner.id);
    const initial = (await agent.get(root).set(web).expect(200)).body.data;
    const previous = db.currentRev();
    const template = { event: 'task.deadline_passed', conditions: [], actions: ['assignee_reminder'] };
    const draftId = randomUUID();
    let revision = 0;
    for (const rule of [
      { ...template, event: 'task.in_review' },
      { ...template, actions: ['request_approval'] },
      { ...template, conditions: [{ kind: 'status_is', value: 'TODO' }], otherwiseActions: ['department_escalation'] },
    ]) {
      await agent.post(drafts + '/' + draftId + '/versions').set(web)
        .send({ requestId: randomUUID(), expectedRevision: revision++, rule }).expect(200);
      const preview = await agent.post(drafts + '/' + draftId + '/preview').set(web).send({ taskId, revision }).expect(200);
      expect(preview.body).toMatchObject({ executionEnabled: false, result: { status: 'matched' } });
      if ('otherwiseActions' in rule) expect(preview.body.result).toMatchObject({ branch: 'otherwise', effects: [{ kind: 'department_escalation' }] });
      await agent.put(root).set(web).send({ action: 'publish', scope: initial.scope, expectedVersion: initial.version,
        requestId: randomUUID(), draftId, revision, activeHours: 2, confirmed: true }).expect(400);
    }
    expect((await agent.get(root).set(web)).body.data).toEqual(initial);
    expect(db.currentRev()).toBe(previous);
  } finally { fixture.close(); }
});
