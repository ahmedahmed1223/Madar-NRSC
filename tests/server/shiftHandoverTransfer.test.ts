import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import * as webpush from 'web-push';
vi.mock('web-push', async original => ({ ...await original<typeof import('web-push')>() }));
import { deliverPending } from '../../src/server/delivery';
import { sendDueWorkReminders, updateWorkReminders } from '../../src/server/workReminders';
import { createApp } from '../../src/server/app';
import { NewsroomDatabase } from '../../src/server/db';
import { createTestServer, loginAgent } from '../helpers';

const path = '/api/v1/shift-handovers/t08-publication/transfer-offers';
const client = { 'X-NRCS-Client': 'web' };

async function fixture() {
  const server = await createTestServer();
  const { db, app } = server;
  for (const [id, stationId] of [['usr-1', 'gaza'], ['usr-3', 'gaza'], ['usr-6', 'gaza'], ['usr-2', 'beirut']]) {
    const user = db.getRow('users', id)!;
    db.writeRow('users', id, { ...user.d, stationId, departmentId: 'newsroom',
      ...(id === 'usr-6' ? { role: 'JOURNALIST', customPermissions: ['handover.view', '!tasks.create_assign'] } : {}) }, user.p, null);
  }
  for (const id of ['t08-selected', 't08-unselected']) {
    db.writeRow('tasks', id, { id, title: id, assigneeId: 'usr-3', assigneeName: 'Gaza worker', creatorId: 'usr-1',
      stationId: 'gaza', departmentId: 'newsroom', status: 'TODO', priority: 'MEDIUM' }, 0, null);
  }
  const now = new Date();
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', settings.id, { ...settings.d, defaultTimezone: 'UTC' }, settings.p, null);
  const start = new Date(now.getTime() - 10 * 60_000).toISOString();
  const end = new Date(now.getTime() + 120 * 60_000).toISOString();
  const date = start.slice(0, 10);
  const roster = (id: string, userId: string) => db.writeRow('roster', id, { id, departmentId: 'newsroom', userId, date, shift: 'EVENING',
    startTime: start.slice(11, 16), endTime: end.slice(11, 16) }, 0, null);
  roster('t08-recipient-roster', 'usr-6');
  roster('t08-other-station-roster', 'usr-2');
  const source = await loginAgent(app, 'journalist@akhbar.tv');
  const issuer = await loginAgent(app, 'admin@akhbar.tv');
  const recipient = await loginAgent(app, 'reporter@akhbar.tv');
  const foreign = await loginAgent(app, 'editor@akhbar.tv');
  const root = '/api/v1/shift-handovers';
  const draft = (await source.post(root).set(client).send({ id: 't08-publication', schemaVersion: 1, departmentId: 'newsroom',
    sourceDate: date, sourceShift: 'MORNING', recipientDate: date, recipientShift: 'EVENING', title: 'Synthetic handover', note: '',
    references: ['t08-selected', 't08-unselected'].map(id => ({ id, collection: 'tasks', note: '' })),
  }).expect(200)).body.row;
  await source.post(root + '/t08-publication/publish').set(client).send({ baseV: draft.v }).expect(200);
  const request = (overrides = {}) => ({ taskId: 't08-selected', expectedTaskVersion: 1, recipientId: 'usr-6',
    requestId: 'fixture-consent-0001', expiresAt: new Date(now.getTime() + 20 * 60_000).toISOString(), ...overrides });
  const offer = (data = request()) => issuer.post(path).set(client).send(data);
  const accept = (id: string, who = recipient) => who.post(path + '/' + id + '/accept').set(client).send({});
  return { ...server, source, issuer, recipient, foreign, offer, request, accept };
}

it('accepts only an explicitly offered task once; reading and acknowledgement transfer nothing', async () => {
  vi.stubEnv('MADAR_HANDOVER_TASK_TRANSFER', '1');
  const f = await fixture();
  try {
    const originalNotes = f.db.listCollection('notifications').length;
    const task = () => f.db.getRow('tasks', 't08-selected')!;
    const old = task();
    const dueDate = new Date(Date.now() - 30 * 60_000).toISOString();
    f.db.transaction(() => {
      const saved = f.db.writeRow('tasks', old.id, { ...old.d, dueDate, reminderOptions: { overdue: true, leadMinutes: 0 } }, old.p, null);
      updateWorkReminders(f.db, 'tasks', old.id, saved.d);
    });
    const prior = task();
    expect(f.db.dueWorkReminders(new Date().toISOString()).filter(job => job.entityId === prior.id).map(job => job.userId))
      .toEqual(['usr-3', 'usr-3']);
    await deliverPending(f.db, f.config);
    const outbound = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, headers: {}, body: '' });
    for (const id of ['usr-3', 'usr-6']) {
      f.db.savePushSubscription(id, { endpoint: 'https://fcm.googleapis.com/push/synthetic-' + id, auth: 'fake', p256dh: 'fake' }, 'fixture');
    }
    await f.recipient.get('/api/v1/shift-handovers/t08-publication').expect(200);
    await f.recipient.post('/api/v1/shift-handovers/t08-publication/acknowledge').set(client).send({}).expect(200);
    expect(task()).toEqual(prior);
    const attempted = await f.recipient.post('/api/v1/data/sync').set(client).send({ ops: [{
      c: 'tasks', id: prior.id, op: 'upsert', baseV: prior.v, d: { ...prior.d, assigneeId: 'usr-6' },
    }] }).expect(200);
    expect(attempted.body.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    const issue = f.request({ expectedTaskVersion: prior.v });
    const offer = (await f.offer(issue).expect(201)).body.data;
    expect((await f.offer(issue).expect(200)).body.data).toEqual(offer);
    expect(task()).toEqual(prior);
    expect((await f.foreign.get(path + '/' + offer.id)).status).toBe(404);
    expect((await f.accept(offer.id, f.foreign)).status).toBe(404);
    const [one, two] = await Promise.all([f.accept(offer.id).expect(200), f.accept(offer.id).expect(200)]);
    expect(one.body.data).toEqual(two.body.data);
    expect(one.body.data).toMatchObject({ acceptedByUserId: 'usr-6', taskId: 't08-selected', taskVersion: prior.v + 1, priorReminderSettingsCleared: true });
    expect(task()).toMatchObject({ v: prior.v + 1, d: { assigneeId: 'usr-6', stationId: 'gaza', departmentId: 'newsroom', status: 'TODO' } });
    expect(f.db.getRow('tasks', 't08-unselected')?.d.assigneeId).toBe('usr-3');
    expect(f.db.listCollection('auditLogs').filter(row => row.d.actionType === 'HANDOVER_TASK_TRANSFER_ACCEPTED')).toHaveLength(1);
    expect(f.db.listCollection('auditLogs').filter(row => row.d.actionType === 'TASK_UPDATE' && row.d.targetId === prior.id)).toHaveLength(1);
    expect(task().d.reminderOptions).toBeUndefined();
    expect(task().d.dueDate).toBe(dueDate);
    expect(sendDueWorkReminders(f.db, new Date(Date.now() + 86_400_000))).toBe(0);
    expect(f.db.dueWorkReminders(new Date(Date.now() + 86_400_000).toISOString()).filter(job => job.entityId === prior.id)).toEqual([]);
    expect(await deliverPending(f.db, f.config)).toMatchObject({ push: 0, email: 0 });
    expect(outbound).not.toHaveBeenCalled();
    expect(f.db.listCollection('notifications')).toHaveLength(originalNotes);
  } finally { vi.restoreAllMocks(); vi.unstubAllEnvs(); f.close(); }
});

it('fails closed for a different station, expired or stale task, roster rotation, and revoked issuer/recipient access', async () => {
  vi.stubEnv('MADAR_HANDOVER_TASK_TRANSFER', '1');
  const f = await fixture();
  try {
    const target = () => f.db.getRow('tasks', 't08-selected')!;
    const original = target();
    const offers = () => f.db.listCollection('auditLogs').filter(row => row.d.actionType === 'HANDOVER_TASK_TRANSFER_OFFERED');
    const foreign = await f.offer(f.request({ recipientId: 'usr-2' })).expect(404);
    expect(foreign.body).not.toHaveProperty('data');
    expect(offers()).toHaveLength(0);
    const offered = (await f.offer().expect(201)).body.data;
    const expired = (await f.offer(f.request({ requestId: 'fixture-expiring-0002', expiresAt: new Date(Date.now() + 60_000).toISOString() })).expect(201)).body.data;
    // The PostgreSQL business worker has its own wall clock. Exercise its real
    // expiry check using a valid offer aged in the disposable database fixture.
    const offerKey = 'handover-task-transfer.v1.' + expired.id;
    const saved = f.db.getMeta(offerKey);
    expect(saved).toBeTruthy();
    f.db.setMeta(offerKey, JSON.stringify({ ...JSON.parse(saved!), expiresAt: new Date(Date.now() - 1000).toISOString() }));
    await f.accept(expired.id).expect(409);
    const offerUrl = path + '/' + offered.id;
    const ownGet = () => f.recipient.get(offerUrl);
    await ownGet().expect(200);
    const issuer = f.db.getRow('users', 'usr-1')!;
    f.db.writeRow('users', issuer.id, { ...issuer.d, role: 'JOURNALIST', customPermissions: ['!handover.manage', '!tasks.create_assign'] }, issuer.p, null);
    await f.accept(offered.id).expect(404);
    await ownGet().expect(404);
    f.db.writeRow('users', issuer.id, issuer.d, issuer.p, null);
    const recipient = f.db.getRow('users', 'usr-6')!;
    f.db.writeRow('users', recipient.id, { ...recipient.d, customPermissions: ['!tasks.view'] }, recipient.p, null);
    await f.accept(offered.id).expect(404);
    f.db.writeRow('users', recipient.id, recipient.d, recipient.p, null);
    const roster = f.db.getRow('roster', 't08-recipient-roster')!;
    f.db.deleteRow('roster', roster.id, null);
    await f.accept(offered.id).expect(404);
    f.db.writeRow('roster', roster.id, roster.d, roster.p, null);
    // Drop the previously linked task revision without changing its existing owner.
    f.db.writeRow('tasks', original.id, { ...original.d, description: 'Changed after the offer' }, original.p, null);
    await f.accept(offered.id).expect(409);
    expect(target().d.assigneeId).toBe('usr-3');
    expect(f.db.listCollection('auditLogs').some(row => row.d.actionType === 'HANDOVER_TASK_TRANSFER_ACCEPTED')).toBe(false);
  } finally { vi.useRealTimers(); vi.unstubAllEnvs(); f.close(); }
});

it('keeps offers unavailable when the server flag is not explicitly enabled', async () => {
  vi.stubEnv('MADAR_HANDOVER_TASK_TRANSFER', '');
  const f = await fixture();
  try { await f.offer().expect(404); }
  finally { vi.unstubAllEnvs(); f.close(); }
});

it('leaves the default no-reminder behavior and the deadline unchanged', async () => {
  vi.stubEnv('MADAR_HANDOVER_TASK_TRANSFER', '1');
  const f = await fixture();
  try {
    const before = f.db.getRow('tasks', 't08-selected')!;
    expect(before.d.reminderOptions).toBeUndefined();
    const offer = (await f.offer().expect(201)).body.data;
    const result = await f.accept(offer.id).expect(200);
    expect(result.body.data.priorReminderSettingsCleared).toBe(false);
    const after = f.db.getRow('tasks', before.id)!;
    expect(after.d.dueDate).toBe(before.d.dueDate);
    expect(after.d.reminderOptions).toBeUndefined();
    expect(sendDueWorkReminders(f.db, new Date(Date.now() + 86_400_000))).toBe(0);
  } finally { vi.unstubAllEnvs(); f.close(); }
});

it('discovers exact participant offers and authorized issuer candidates without exposing expired or revoked offers', async () => {
  vi.stubEnv('MADAR_HANDOVER_TASK_TRANSFER', '1');
  const f = await fixture();
  try {
    const discovery = (who: typeof f.recipient, query = '') => who.get(path + query);
    const offer = (await f.offer().expect(201)).body.data;
    await discovery(f.recipient).set({ 'X-Madar-Actor': 'usr-6', 'X-Madar-Workspace': 'invalid-db' }).expect(404);
    const projected = (await discovery(f.recipient).set({
      'X-Madar-Actor': 'usr-6', 'X-Madar-Workspace': f.db.dbId,
    }).expect(200)).body.data;
    expect(projected.scope).toEqual({ userId: 'usr-6', dbId: f.db.dbId });
    await f.recipient.post(path + '/' + offer.id + '/accept').set({
      ...client, 'X-Madar-Actor': 'usr-2', 'X-Madar-Workspace': f.db.dbId,
    }).send({}).expect(404);
    expect(f.db.getRow('tasks', 't08-selected')?.d.assigneeId).toEqual('usr-3');
    expect(projected).toMatchObject({ offers: [{ id: offer.id, taskId: 't08-selected', role: 'recipient' }], issuerTasks: [] });
    expect(projected.offers[0]).not.toHaveProperty('fromId');
    const issuer = (await discovery(f.issuer).expect(200)).body.data;
    expect(issuer).toMatchObject({ offers: [{ id: offer.id, role: 'issuer' }] });
    expect(issuer.issuerTasks.map((task: { id: string }) => task.id)).toContain('t08-selected');
    const choices = (await discovery(f.issuer, '?taskId=t08-selected').expect(200)).body.data.recipients;
    expect(choices).toEqual([expect.objectContaining({ id: 'usr-6', expiresAt: expect.any(String) })]);
    expect((await discovery(f.recipient, '?taskId=t08-selected').expect(200)).body.data.recipients).toEqual([]);
    const source = (await discovery(f.source).expect(200)).body.data;
    expect(source.offers).toEqual([]);
    // A sibling can see this department handover through existing policy, but receives no transfer metadata.
    expect((await discovery(f.foreign).expect(200)).body.data).toMatchObject({ offers: [], issuerTasks: [], recipients: [] });
    const assignee = f.db.getRow('users', 'usr-6')!;
    f.db.writeRow('users', assignee.id, { ...assignee.d, customPermissions: ['!tasks.view'] }, assignee.p, null);
    expect((await discovery(f.issuer).expect(200)).body.data.offers).toEqual([]);
    f.db.writeRow('users', assignee.id, assignee.d, assignee.p, null);
    const roster = f.db.getRow('roster', 't08-recipient-roster')!;
    f.db.deleteRow('roster', roster.id, null);
    expect((await discovery(f.issuer).expect(200)).body.data.offers).toEqual([]);
    f.db.writeRow('roster', roster.id, roster.d, roster.p, null);
    const canonicalOfferKey = 'handover-task-transfer.v1.' + offer.id;
    f.db.setMeta(canonicalOfferKey, JSON.stringify({ ...offer, expiresAt: new Date(Date.now() - 60_000).toISOString() }));
    expect((await discovery(f.recipient).expect(200)).body.data.offers).toEqual([]);
  } finally { vi.useRealTimers(); vi.unstubAllEnvs(); f.close(); }
});


it('caps active discovery entries per participant, then prunes expired entries on issue', async () => {
  vi.stubEnv('MADAR_HANDOVER_TASK_TRANSFER', '1');
  const f = await fixture();
  try {
    const indexKey = 'handover-task-transfer-index.v1.' + createHash('sha256').update(JSON.stringify(['t08-publication', 'usr-6'])).digest('hex');
    const put = (expiry: string) => f.db.setMeta(indexKey, JSON.stringify(Array.from({ length: 60 }, (_, n) => ({
      id: n.toString(16).padStart(64, '0'), expiresAt: expiry,
    }))));
    put(new Date(Date.now() + 60_000).toISOString());
    await f.offer().expect(409);
    expect(f.db.listCollection('auditLogs').filter(row => row.d.actionType === 'HANDOVER_TASK_TRANSFER_OFFERED')).toHaveLength(0);
    expect((await f.issuer.get(path).expect(200)).body.data.offers).toEqual([]);
    put(new Date(Date.now() - 60_000).toISOString());
    const offer = (await f.offer().expect(201)).body.data;
    expect(JSON.parse(f.db.getMeta(indexKey)!)).toEqual([{ id: offer.id, expiresAt: offer.expiresAt }]);
    expect((await f.recipient.get(path).expect(200)).body.data.offers).toHaveLength(1);
  } finally { vi.unstubAllEnvs(); f.close(); }
});

it('persists explicit consent across a real reopen without copying old reminders or accepting revoked eligibility', async () => {
  vi.stubEnv('MADAR_HANDOVER_TASK_TRANSFER', '1');
  const f = await fixture();
  let reopened: NewsroomDatabase | undefined;
  try {
    const old = f.db.getRow('tasks', 't08-selected')!;
    const dueDate = new Date(Date.now() - 45 * 60_000).toISOString();
    const prior = f.db.transaction(() => {
      const saved = f.db.writeRow('tasks', old.id, { ...old.d, dueDate, reminderOptions: { overdue: true, leadMinutes: 0 } }, old.p, null);
      updateWorkReminders(f.db, 'tasks', old.id, saved.d);
      return saved;
    });
    const reminders = (db: NewsroomDatabase) => db.dueWorkReminders(new Date(Date.now() + 86_400_000).toISOString()).filter(job => job.entityId === old.id);
    const jobs = reminders(f.db);
    expect(jobs.length).toBeGreaterThan(0);
    expect(new Set(jobs.map(job => job.userId))).toEqual(new Set(['usr-3']));
    const offer = (await f.offer(f.request({ expectedTaskVersion: prior.v })).expect(201)).body.data;
    await f.recipient.get(path + '/' + offer.id).expect(200);
    const key = 'handover-task-transfer.v1.' + offer.id;
    const currentRecipient = f.db.getRow('users', 'usr-6')!;
    f.db.writeRow('users', currentRecipient.id, { ...currentRecipient.d, customPermissions: ['!tasks.view'] }, currentRecipient.p, null);
    const denied = await f.accept(offer.id).expect(404);
    expect(denied.body).not.toHaveProperty('data');
    expect(f.db.getRow('tasks', old.id)).toEqual(prior);
    expect(reminders(f.db)).toEqual(jobs);
    expect(JSON.parse(f.db.getMeta(key)!)).not.toHaveProperty('receipt');
    f.db.writeRow('users', currentRecipient.id, currentRecipient.d, currentRecipient.p, null);

    const accepted = (await f.accept(offer.id).expect(200)).body.data;
    expect(accepted).toMatchObject({ acceptedByUserId: 'usr-6', taskId: old.id, taskVersion: prior.v + 1, priorReminderSettingsCleared: true });
    expect(reminders(f.db)).toEqual([]);
    const sameInstallation = f.db.dbId, schema = f.db.postgresSchema, engine = f.db.engine;
    f.db.close();
    reopened = new NewsroomDatabase(f.dir, engine === 'postgresql' ? { engine, schema } : undefined,
      f.config.database.postgresUrl, undefined, f.config.database.storedSecrets);
    expect(reopened.engine).toBe(engine);
    expect(reopened.postgresSchema).toBe(schema);
    expect(reopened.dbId).toBe(sameInstallation);
    expect(JSON.parse(reopened.getMeta(key)!)).toMatchObject({ receipt: accepted });
    const { app } = createApp(reopened, f.config);
    const recipient = await loginAgent(app, 'reporter@akhbar.tv');
    const formerOwner = await loginAgent(app, 'journalist@akhbar.tv');
    const post = (actor: typeof recipient) => actor.post(path + '/' + offer.id + '/accept').set(client).send({});
    await post(formerOwner).expect(404);
    const both = await Promise.all([post(recipient).expect(200), post(recipient).expect(200)]);
    expect(both.map(response => response.body.data)).toEqual([accepted, accepted]);
    expect(reopened.getRow('tasks', old.id)).toMatchObject({ v: prior.v + 1, d: { assigneeId: 'usr-6', dueDate } });
    expect(reopened.getRow('tasks', old.id)?.d.reminderOptions).toBeUndefined();
    expect(reminders(reopened)).toEqual([]);
    expect(sendDueWorkReminders(reopened, new Date(Date.now() + 86_400_000))).toBe(0);
    for (const actionType of ['HANDOVER_TASK_TRANSFER_ACCEPTED', 'TASK_UPDATE']) {
      expect(reopened.listCollection('auditLogs').filter(row => row.d.actionType === actionType && row.d.targetId === old.id)).toHaveLength(1);
    }
  } finally {
    reopened?.close();
    vi.unstubAllEnvs();
    f.close();
  }
});
