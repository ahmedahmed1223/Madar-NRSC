import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestServer, DEMO_PASSWORD, loginAgent } from '../helpers';
import { stepTypesOf } from '../../src/shared/productionCards';

type Agent = Awaited<ReturnType<typeof loginAgent>>;
const send = async (agent: Agent, c: string, id: string, d: object, baseV?: number) =>
  (await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{ c, id, d, baseV, op: 'upsert' }] })).body.results[0];
let server: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => { server = await createTestServer(); });
afterEach(() => server.close());

async function driver() {
  const example = server.db.getRow('users', 'usr-3')!.d;
  const user = { ...example, id: 'usr-driver-test', role: 'SUPPORT_SERVICES', fullName: 'سائق اختبار', email: 'driver@example.test' };
  server.db.writeRow('users', user.id, user, 34, null);
  const credential = server.db.getCredentials(example.id)!;
  server.db.setPassword(user.id, user.email, credential.passwordHash, false);
  return { user, agent: await loginAgent(server.app, user.email, DEMO_PASSWORD) };
}

it('lets support staff view and progress only their named work, and removes it on reassignment', async () => {
  const { user, agent } = await driver();
  const manager = await loginAgent(server.app, 'admin@akhbar.tv');
  const empty = (await agent.get('/api/v1/data')).body;
  expect(empty.collections.tasks).toEqual([]);
  expect(empty.collections.news).toEqual([]);
  expect((await agent.get('/api/v1/chat/history').query({ channel: 'general' })).status).toBe(403);
  expect(empty.collections.users.map(({ id }: { id: string }) => id)).toEqual([user.id]);
  expect((await send(agent, 'notifications', 'driver-notice', { userId: 'usr-3', title: 'تنبيه' })).ok).toBe(false);
  const task = { id: 'drive-task', title: 'استلام فريق التصوير', status: 'TODO', priority: 'NORMAL', assigneeId: user.id };
  const created = await send(manager, 'tasks', task.id, task);
  expect(created.ok).toBe(true);
  const notice = server.db.listCollection('notifications').find(row => row.d.userId === user.id && row.d.linkUrl === '/tasks/drive-task')!;
  expect((await send(agent, 'notifications', notice.id, { ...notice.d, userId: 'usr-3', isRead: true }, notice.v)).ok).toBe(false);
  expect((await send(agent, 'notifications', notice.id, { ...notice.d, isRead: true }, notice.v)).ok).toBe(true);
  const stepType = stepTypesOf(server.db.getRow('settings', 'singleton')?.d)[0].id;
  const card = { id: 'drive-card', title: 'مهمة نقل', kind: 'PROGRAM', priority: 'NORMAL', status: 'OPEN', ownerId: 'usr-1',
    target: { kind: 'episode', id: 'ep-101', title: 'الحلقة' }, steps: [
      { id: 'transport', assigneeId: user.id, status: 'TODO', type: stepType, complexity: 1 },
      { id: 'colleague', assigneeId: 'usr-3', status: 'TODO', type: stepType, complexity: 1 },
    ] };
  server.db.writeRow('productionCards', card.id, card, 0, null);
  expect((await agent.get('/api/v1/data/changes').query({ since: empty.rev, access: empty.access })).body.reset).toBe(true);
  const workspace = (await agent.get('/api/v1/data')).body;
  expect(workspace.collections.tasks.map(({ id }: { id: string }) => id)).toEqual([task.id]);
  expect(workspace.collections.productionCards.map(({ id }: { id: string }) => id)).toEqual([card.id]);
  expect(workspace.collections.episodes).toEqual([]);
  const assigned = workspace.collections.productionCards[0];
  const unrelated = { ...assigned.d, steps: assigned.d.steps.map((step: { id: string }) => step.id === 'colleague' ? { ...step, status: 'IN_PROGRESS' } : step) };
  expect((await send(agent, 'productionCards', card.id, unrelated, assigned.v)).ok).toBe(false);
  const working = { ...assigned.d, steps: assigned.d.steps.map((step: { id: string }) => step.id === 'transport' ? { ...step, status: 'IN_PROGRESS' } : step) };
  const startedStep = await send(agent, 'productionCards', card.id, working, assigned.v);
  expect(startedStep.ok, startedStep.message).toBe(true);
  const started = await send(agent, 'tasks', task.id, { ...created.row.d, status: 'IN_PROGRESS' }, created.row.v);
  expect(started.ok).toBe(true);
  expect(started.row.d.execution.runningSince).toBeTruthy();
  expect((await send(agent, 'tasks', 'self-created', task)).ok).toBe(false);
  expect((await send(manager, 'tasks', task.id, { ...started.row.d, assigneeId: 'usr-3' }, started.row.v)).ok).toBe(true);
  expect((await agent.get('/api/v1/data/changes').query({ since: workspace.rev, access: workspace.access })).body.reset).toBe(true);
  expect((await agent.get('/api/v1/data')).body.collections.tasks).toEqual([]);
});

it('validates the task workflow on the server, and rejects client-written timing or completion by the assignee', async () => {
  const { user, agent } = await driver();
  const manager = await loginAgent(server.app, 'admin@akhbar.tv');
  const settings = server.db.getRow('settings', 'singleton')!;
  expect((await send(manager, 'settings', settings.id, { ...settings.d,
    taskWorkflow: { requireReview: true, requireBlockedReason: true, reopenManagersOnly: true },
  }, settings.v)).ok).toBe(true);
  const task = { id: 'review-task', title: 'تسليم الكاميرا', status: 'TODO', priority: 'NORMAL', assigneeId: user.id };
  const initial = (await send(manager, 'tasks', task.id, task)).row;
  const started = await send(agent, 'tasks', task.id, { ...initial.d, status: 'IN_PROGRESS', execution: { activeSeconds: 12000 }, statusHistory: [] }, initial.v);
  expect(started.ok).toBe(true);
  expect(started.row.d.execution.activeSeconds).toBe(0);
  expect(started.row.d.statusHistory.map((event: { status: string }) => event.status)).toEqual(['TODO', 'IN_PROGRESS']);
  expect((await send(agent, 'tasks', task.id, { ...started.row.d, status: 'BLOCKED' }, started.row.v)).ok).toBe(false);
  const blocked = (await send(agent, 'tasks', task.id, { ...started.row.d, status: 'BLOCKED', blockedReason: 'لم يصل الطاقم' }, started.row.v)).row;
  expect(blocked.d.execution.runningSince).toBeUndefined();
  expect(blocked.d.statusHistory.at(-1).reason).toBe('لم يصل الطاقم');
  expect((await send(manager, 'tasks', task.id, { ...blocked.d, status: 'COMPLETED' }, blocked.v)).ok).toBe(false);
  const review = (await send(agent, 'tasks', task.id, { ...blocked.d, status: 'IN_REVIEW' }, blocked.v)).row;
  expect((await send(agent, 'tasks', task.id, { ...review.d, status: 'COMPLETED' }, review.v)).ok).toBe(false);
  const completed = (await send(manager, 'tasks', task.id, { ...review.d, status: 'COMPLETED' }, review.v)).row;
  await send(manager, 'tasks', task.id, { ...review.d, status: 'COMPLETED' }, review.v);
  const decisions = server.db.listCollection('notifications').map(r => r.d).filter(n => n.actionKind === 'task-completed');
  expect(decisions).toMatchObject([{ userId: user.id, linkUrl: '/tasks/review-task', isRead: false }]);
  expect(decisions[0].urgent).toBeFalsy();
  expect(completed.d.execution.endedAt).toBeTruthy();
  expect((await send(agent, 'tasks', task.id, { ...completed.d, status: 'IN_PROGRESS' }, completed.v)).ok).toBe(false);
  expect((await send(manager, 'tasks', task.id, { ...completed.d, status: 'IN_PROGRESS' }, completed.v)).ok).toBe(true);
});

it('suggests resuming once after the last dependency and records the reason and the assignee decision', async () => {
  const manager = await loginAgent(server.app, 'admin@akhbar.tv');
  const journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
  const create = async (id: string, extra = {}) => (await send(manager, 'tasks', id, {
    id, title: 'المتابعة ' + id, status: 'TODO', priority: 'NORMAL', assigneeId: 'usr-3', ...extra,
  })).row;
  const first = await create('req-first'), last = await create('req-last');
  const target = await create('resume-target', { dependsOnTaskIds: [first.id, last.id] });
  const blocked = (await send(journalist, 'tasks', target.id, { ...target.d, status: 'BLOCKED', blockedReason: 'ننتظر المادة' }, target.v)).row;
  const notices = () => server.db.listCollection('notifications').filter(n => n.d.title === 'اقتراح استئناف العمل');
  for (const row of [first, last]) {
    expect(notices()).toHaveLength(0);
    const review = (await send(manager, 'tasks', row.id, { ...row.d, status: 'IN_REVIEW' }, row.v)).row;
    const complete = () => send(manager, 'tasks', row.id, { ...review.d, status: 'COMPLETED' }, review.v);
    expect((await complete()).ok).toBe(true);
    await complete();
  }
  expect(notices().map(n => n.d)).toMatchObject([{ userId: 'usr-3', linkUrl: '/tasks/resume-target', inAppOnly: true }]);
  expect(server.db.getRow('tasks', target.id)?.d.status).toBe('BLOCKED');
  const decision = await send(journalist, 'tasks', target.id, { ...blocked.d, status: 'IN_PROGRESS' }, blocked.v);
  expect(decision.row.d.statusHistory.slice(-2)).toMatchObject([
    { status: 'BLOCKED', reason: 'ننتظر المادة' }, { status: 'IN_PROGRESS', byId: 'usr-3' },
  ]);
});

it('canonicalizes DONE to COMPLETED and strips legacy assignedToId/assignedToName on server write', async () => {
  const { user } = await driver();
  const manager = await loginAgent(server.app, 'admin@akhbar.tv');
  const created = await send(manager, 'tasks', 'legacy-write-task', {
    id: 'legacy-write-task',
    title: 'مهمة قديمة',
    status: 'DONE',
    priority: 'NORMAL',
    assignedToId: user.id,
    assignedToName: 'اسم قديم',
  });
  expect(created.ok).toBe(true);
  expect(created.row.d.status).toBe('COMPLETED');
  expect(created.row.d.assigneeId).toBe(user.id);
  expect(created.row.d.assigneeName).toBe(user.fullName);
  expect(created.row.d.assignedToId).toBeUndefined();
  expect(created.row.d.assignedToName).toBeUndefined();
  const stored = server.db.getRow('tasks', 'legacy-write-task')!.d;
  expect(stored.status).toBe('COMPLETED');
  expect(stored.assignedToId).toBeUndefined();
  expect(stored.assignedToName).toBeUndefined();
});

it('lets a non-manager assignee progress a pre-existing legacy task row with assignedToId/assignedToName and strips legacy fields', async () => {
  const { user, agent } = await driver();
  server.db.writeRow('tasks', 'legacy-assigned-task', {
    id: 'legacy-assigned-task',
    title: 'تغطية قديمة',
    status: 'TODO',
    priority: 'NORMAL',
    assignedToId: user.id,
    assignedToName: 'اسم قديم',
  }, 1, null);
  const existing = server.db.getRow('tasks', 'legacy-assigned-task')!;
  const progressed = await send(agent, 'tasks', existing.id, { ...existing.d, status: 'IN_PROGRESS' }, existing.v);
  expect(progressed.ok, progressed.message).toBe(true);
  expect(progressed.row.d.status).toBe('IN_PROGRESS');
  expect(progressed.row.d.assigneeId).toBe(user.id);
  expect(progressed.row.d.assigneeName).toBe(user.fullName);
  expect(progressed.row.d.assignedToId).toBeUndefined();
  expect(progressed.row.d.assignedToName).toBeUndefined();
});

async function regularStaff(id: string, email: string, departmentId: string) {
  const example = server.db.getRow('users', 'usr-3')!.d;
  const user = { ...example, id, role: 'JOURNALIST', departmentId, fullName: `موظف ${id}`, email };
  server.db.writeRow('users', user.id, user, 40, null);
  const credential = server.db.getCredentials(example.id)!;
  server.db.setPassword(user.id, user.email, credential.passwordHash, false);
  return { user, agent: await loginAgent(server.app, user.email, DEMO_PASSWORD) };
}

it('enforces checklist completion, deliveryNote/deliverables, and custom field gates on the server', async () => {
  const { user, agent } = await regularStaff('usr-gate-staff', 'gate@example.test', 'newsroom');
  const manager = await loginAgent(server.app, 'admin@akhbar.tv');
  const settings = server.db.getRow('settings', 'singleton')!;
  const updatedSettings = await send(manager, 'settings', settings.id, {
    ...settings.d,
    taskWorkflow: {
      requireChecklistComplete: true,
      requireDeliverableOrNote: true,
    },
    taskCustomFields: [
      { id: 'loc', label: 'الموقع', kind: 'text', requiredOnCreate: true },
      { id: 'clip', label: 'رابط المخرج', kind: 'url', requiredOnComplete: true, categoryIds: ['field'] },
    ],
  }, settings.v);
  expect(updatedSettings.ok, updatedSettings.message).toBe(true);

  // Missing requiredOnCreate custom field -> rejected
  const missingCreateField = await send(manager, 'tasks', 'gate-task', {
    id: 'gate-task',
    title: 'تغطية ميدانية',
    status: 'TODO',
    priority: 'HIGH',
    categoryId: 'field',
    assigneeId: user.id,
    checklist: [{ id: 'c1', text: 'تأكيد التصاريح', done: false }],
  });
  expect(missingCreateField.ok).toBe(false);

  // Valid create
  const created = await send(manager, 'tasks', 'gate-task', {
    id: 'gate-task',
    title: 'تغطية ميدانية',
    status: 'TODO',
    priority: 'HIGH',
    categoryId: 'field',
    assigneeId: user.id,
    checklist: [{ id: 'c1', text: 'تأكيد التصاريح', done: false }],
    customFieldValues: { loc: 'المركز الإعلامي' },
  });
  expect(created.ok, created.message).toBe(true);

  // Assignee cannot modify checklist text/structure
  const tamperedChecklist = await send(agent, 'tasks', 'gate-task', {
    ...created.row.d,
    checklist: [{ id: 'c1', text: 'تم تعديل النص', done: true }],
  }, created.row.v);
  expect(tamperedChecklist.ok).toBe(false);

  // Cannot move to IN_REVIEW while checklist is incomplete
  const blockedByChecklist = await send(agent, 'tasks', 'gate-task', {
    ...created.row.d,
    status: 'IN_REVIEW',
    deliveryNote: 'جاهز',
    customFieldValues: { loc: 'المركز الإعلامي', clip: 'https://example.com/v.mp4' },
  }, created.row.v);
  expect(blockedByChecklist.ok).toBe(false);

  // Cannot move to IN_REVIEW without deliveryNote or deliverables
  const blockedByDelivery = await send(agent, 'tasks', 'gate-task', {
    ...created.row.d,
    status: 'IN_REVIEW',
    checklist: [{ id: 'c1', text: 'تأكيد التصاريح', done: true }],
    customFieldValues: { loc: 'المركز الإعلامي', clip: 'https://example.com/v.mp4' },
  }, created.row.v);
  expect(blockedByDelivery.ok).toBe(false);

  // Cannot move to IN_REVIEW without requiredOnComplete custom field
  const blockedByCustomField = await send(agent, 'tasks', 'gate-task', {
    ...created.row.d,
    status: 'IN_REVIEW',
    checklist: [{ id: 'c1', text: 'تأكيد التصاريح', done: true }],
    deliveryNote: 'تم التسليم',
  }, created.row.v);
  expect(blockedByCustomField.ok).toBe(false);

  // All gates satisfied -> succeeds and stamps checklist doneAt/doneById
  const passed = await send(agent, 'tasks', 'gate-task', {
    ...created.row.d,
    status: 'IN_REVIEW',
    checklist: [{ id: 'c1', text: 'تأكيد التصاريح', done: true }],
    deliveryNote: 'تم التسليم بنجاح',
    customFieldValues: { loc: 'المركز الإعلامي', clip: 'https://example.com/v.mp4' },
  }, created.row.v);
  expect(passed.ok, passed.message).toBe(true);
  expect(passed.row.d.checklist[0].doneById).toBe(user.id);
  expect(passed.row.d.checklist[0].doneAt).toBeTruthy();
});

it('enforces allowSelfClaim and allowAssigneeCreateOwn while keeping work.assigned_only strict', async () => {
  const { user: newsStaff, agent: newsAgent } = await regularStaff('usr-pool-news', 'pool-news@example.test', 'newsroom');
  const { agent: montageAgent } = await regularStaff('usr-pool-montage', 'pool-montage@example.test', 'montage');
  const { user: assignedOnlyUser, agent: assignedOnlyAgent } = await driver();
  const manager = await loginAgent(server.app, 'admin@akhbar.tv');

  const settings = server.db.getRow('settings', 'singleton')!;
  const updated = await send(manager, 'settings', settings.id, {
    ...settings.d,
    taskWorkflow: { allowSelfClaim: true, allowAssigneeCreateOwn: true },
  }, settings.v);
  expect(updated.ok, updated.message).toBe(true);

  // Manager creates an unassigned pool task for newsroom
  const poolTask = await send(manager, 'tasks', 'pool-task-1', {
    id: 'pool-task-1',
    title: 'متابعة بيان رسمي',
    status: 'TODO',
    priority: 'NORMAL',
    departmentId: 'newsroom',
  });
  expect(poolTask.ok, poolTask.message).toBe(true);
  expect(poolTask.row.d.assigneeId).toBeUndefined();

  // work.assigned_only user cannot see or claim the pool task, nor self-create
  const driverData = (await assignedOnlyAgent.get('/api/v1/data')).body;
  expect(driverData.collections.tasks.some((t: any) => t.id === 'pool-task-1')).toBe(false);
  expect((await send(assignedOnlyAgent, 'tasks', 'pool-task-1', { ...poolTask.row.d, assigneeId: assignedOnlyUser.id }, poolTask.row.v)).ok).toBe(false);
  expect((await send(assignedOnlyAgent, 'tasks', 'driver-own-task', {
    id: 'driver-own-task', title: 'مهمة ذاتية', status: 'TODO', priority: 'NORMAL', assigneeId: assignedOnlyUser.id,
  })).ok).toBe(false);

  // Staff in another department cannot claim newsroom pool task
  expect((await send(montageAgent, 'tasks', 'pool-task-1', { ...poolTask.row.d, assigneeId: 'usr-pool-montage' }, poolTask.row.v)).ok).toBe(false);

  // Staff in matching department cannot alter title while claiming
  expect((await send(newsAgent, 'tasks', 'pool-task-1', { ...poolTask.row.d, title: 'عنوان معدل', assigneeId: newsStaff.id }, poolTask.row.v)).ok).toBe(false);

  // Staff in matching department claims the pool task cleanly
  const claimed = await send(newsAgent, 'tasks', 'pool-task-1', { ...poolTask.row.d, assigneeId: newsStaff.id }, poolTask.row.v);
  expect(claimed.ok, claimed.message).toBe(true);
  expect(claimed.row.d.assigneeId).toBe(newsStaff.id);
  expect(claimed.row.d.assigneeName).toBe(newsStaff.fullName);

  // Regular staff can create a task strictly assigned to themselves, not to others
  const ownTask = await send(newsAgent, 'tasks', 'self-task-1', {
    id: 'self-task-1',
    title: 'مراجعة أرشيف التغطية',
    status: 'TODO',
    priority: 'NORMAL',
    assigneeId: newsStaff.id,
  });
  expect(ownTask.ok, ownTask.message).toBe(true);
  const edited = await send(newsAgent, 'tasks', ownTask.row.id, { ...ownTask.row.d, title: 'مراجعة أرشيف المساء',
    description: 'إضافة مواد النشرات', editHistory: [{ at: '2020-01-01', byId: 'fake', fields: ['priority'] }],
  }, ownTask.row.v);
  expect(edited.ok, edited.message).toBe(true);
  expect(edited.row.d.editHistory).toEqual([expect.objectContaining({ byId: newsStaff.id, fields: ['title', 'description'] })]);
  expect((await send(newsAgent, 'tasks', claimed.row.id, { ...claimed.row.d, title: 'تغيير مهمة القسم' }, claimed.row.v)).ok).toBe(false);
  expect((await send(newsAgent, 'tasks', edited.row.id, { ...edited.row.d, priority: 'HIGH' }, edited.row.v)).ok).toBe(false);
  const closed = await send(manager, 'tasks', edited.row.id, { ...edited.row.d, status: 'COMPLETED' }, edited.row.v);
  expect(closed.ok).toBe(true);
  expect((await send(newsAgent, 'tasks', closed.row.id, { ...closed.row.d, title: 'تغيير سجل مكتمل' }, closed.row.v)).ok).toBe(false);
  const correction = await send(manager, 'tasks', closed.row.id, { ...closed.row.d, title: 'تصحيح عنوان مهمة مكتملة' }, closed.row.v);
  expect(correction.ok, correction.message).toBe(true);
  expect(correction.row.d).toMatchObject({ status: 'COMPLETED', completedAt: closed.row.d.completedAt,
    statusHistory: closed.row.d.statusHistory });
  expect(correction.row.d.editHistory.at(-1)).toMatchObject({ fields: ['title'] });
  expect(server.db.listCollection('auditLogs').map(row => row.d)).toContainEqual(expect.objectContaining({
    actionType: 'TASK_UPDATE', targetId: closed.row.id, details: expect.stringContaining('العنوان'),
  }));
  const forOther = await send(newsAgent, 'tasks', 'other-task-1', {
    id: 'other-task-1',
    title: 'مهمة لزميل',
    status: 'TODO',
    priority: 'NORMAL',
    assigneeId: 'usr-pool-montage',
  });
  expect(forOther.ok).toBe(false);
});

it('blocks claiming soft-deleted or closed pool tasks and blocks non-managers from restoring soft-deleted tasks', async () => {
  const { user: newsStaff, agent: newsAgent } = await regularStaff('usr-del-news', 'del-news@example.test', 'newsroom');
  const manager = await loginAgent(server.app, 'admin@akhbar.tv');

  const settings = server.db.getRow('settings', 'singleton')!;
  expect((await send(manager, 'settings', settings.id, {
    ...settings.d,
    taskWorkflow: { allowSelfClaim: true },
  }, settings.v)).ok).toBe(true);

  // 1. Soft-deleted unassigned pool task cannot be claimed or restored by regular staff
  const pool = await send(manager, 'tasks', 'pool-deleted', {
    id: 'pool-deleted',
    title: 'مهمة محذوفة',
    status: 'TODO',
    priority: 'NORMAL',
    departmentId: 'newsroom',
  });
  expect(pool.ok).toBe(true);
  const softDeletedPool = (await manager.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
    ops: [{ c: 'tasks', id: 'pool-deleted', baseV: pool.row.v, op: 'delete' }],
  })).body.results[0];
  expect(softDeletedPool.ok, softDeletedPool.message).toBe(true);
  expect((await send(newsAgent, 'tasks', 'pool-deleted', {
    ...softDeletedPool.row.d,
    deletedAt: null,
    assigneeId: newsStaff.id,
  }, softDeletedPool.row.v)).ok).toBe(false);
  const restorePool = (await newsAgent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
    ops: [{ c: 'tasks', id: 'pool-deleted', baseV: softDeletedPool.row.v, op: 'restore' }],
  })).body.results[0];
  expect(restorePool.ok).toBe(false);

  // 2. CANCELLED unassigned pool task cannot be claimed by regular staff
  const cancelledPool = await send(manager, 'tasks', 'pool-cancelled', {
    id: 'pool-cancelled',
    title: 'مهمة ملغاة',
    status: 'CANCELLED',
    priority: 'NORMAL',
    departmentId: 'newsroom',
  });
  expect(cancelledPool.ok).toBe(true);
  expect((await send(newsAgent, 'tasks', 'pool-cancelled', {
    ...cancelledPool.row.d,
    assigneeId: newsStaff.id,
  }, cancelledPool.row.v)).ok).toBe(false);

  // 3. Soft-deleted assigned task cannot be restored by its non-manager assignee
  const assigned = await send(manager, 'tasks', 'assigned-deleted', {
    id: 'assigned-deleted',
    title: 'مهمة مسندة محذوفة',
    status: 'TODO',
    priority: 'NORMAL',
    assigneeId: newsStaff.id,
  });
  expect(assigned.ok).toBe(true);
  const softDeletedAssigned = (await manager.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
    ops: [{ c: 'tasks', id: 'assigned-deleted', baseV: assigned.row.v, op: 'delete' }],
  })).body.results[0];
  expect(softDeletedAssigned.ok, softDeletedAssigned.message).toBe(true);
  expect((await send(newsAgent, 'tasks', 'assigned-deleted', {
    ...softDeletedAssigned.row.d,
    deletedAt: null,
    status: 'IN_PROGRESS',
  }, softDeletedAssigned.row.v)).ok).toBe(false);
  const restoreAssigned = (await newsAgent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
    ops: [{ c: 'tasks', id: 'assigned-deleted', baseV: softDeletedAssigned.row.v, op: 'restore' }],
  })).body.results[0];
  expect(restoreAssigned.ok).toBe(false);
});





it('records a task lifecycle using the authenticated actor, server clock and current deliverable references', async () => {
  const manager = await loginAgent(server.app, 'admin@akhbar.tv');
  const { user, agent } = await driver();
  const actor = server.db.getRow('users', 'usr-1')!.d;
  const outsiderUser = { ...user, id: 'usr-driver-outsider', email: 'timeline-outsider@example.test', stationId: 'station-2' };
  server.db.writeRow('users', outsiderUser.id, outsiderUser, 34, null);
  server.db.setPassword(outsiderUser.id, outsiderUser.email, server.db.getCredentials(user.id)!.passwordHash, false);
  const outsider = await loginAgent(server.app, outsiderUser.email);
  const id = 'timeline-scope-task';
  const oldClock = '2001-01-01T00:00:00Z';
  const initial = await send(manager, 'tasks', id, { id, title: 'متابعة التسليم للاختبار', status: 'TODO', priority: 'NORMAL',
    assigneeId: user.id, assigneeName: 'اسم مزيف', createdAt: oldClock,
    statusHistory: [{ at: oldClock, byId: 'forged', event: 'created' }],
  });
  expect(initial.ok).toBe(true);
  let current = initial.row;
  const move = async (who: Agent, patch: object) => {
    const result = await send(who, 'tasks', id, { ...current.d, ...patch }, current.v);
    expect(result.ok, result.message).toBe(true);
    current = result.row;
  };
  await move(agent, { status: 'IN_PROGRESS' });
  await move(agent, { status: 'BLOCKED', blockedReason: 'لم يصل المصدر' });
  await move(agent, { status: 'IN_REVIEW', deliveryNote: 'سُلِّم المخرج', deliverables: [{
    id: 'output-one', kind: 'link', name: 'التقرير المصور', url: 'https://example.test/report', addedAt: oldClock,
  }] });
  const firstDelivery = current.d.deliverables[0];
  await move(manager, { status: 'IN_PROGRESS', historyReason: 'أضف تصريحًا' });
  await move(agent, { status: 'IN_REVIEW' });
  await move(manager, { status: 'COMPLETED' });
  await move(manager, { title: 'متابعة التسليم بعد التصحيح', historyReason: 'تصحيح العنوان' });
  expect(current.d.statusHistory).toMatchObject([
    { event: 'created', byId: actor.id, byName: actor.fullName, assignedToName: user.fullName },
    { event: 'started', byId: user.id, byName: user.fullName },
    { event: 'blocked', reason: 'لم يصل المصدر' },
    { event: 'submitted', outputs: [{ id: 'output-one', addedAt: firstDelivery.addedAt }] },
    { event: 'returned', byId: actor.id, reason: 'أضف تصريحًا' },
    { event: 'submitted' },
    { event: 'approved', byId: actor.id },
  ]);
  expect(current.d.statusHistory.every(({ at }: { at: string }) => Date.parse(at) > Date.parse(oldClock))).toBe(true);
  expect(current.d.editHistory.at(-1)).toMatchObject({ event: 'corrected', byId: actor.id, reason: 'تصحيح العنوان' });
  expect(current.d.historyReason).toBeUndefined();
  expect((await outsider.get('/api/v1/data')).body.collections.tasks.some((row: { id: string }) => row.id === id)).toBe(false);
  await move(manager, { assigneeId: 'usr-3', editHistory: [{ at: oldClock, byId: 'forged', event: 'reassigned' }] });
  expect(current.d.editHistory.at(-1)).toMatchObject({ event: 'reassigned', assignedToName: server.db.getRow('users', 'usr-3')!.d.fullName });
  expect((await agent.get('/api/v1/data')).body.collections.tasks.some((row: { id: string }) => row.id === id)).toBe(false);
});
