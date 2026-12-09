import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { buildAuthContext } from '../../src/server/auth';
import { NewsroomDatabase } from '../../src/server/db';
import { runTaskEscalationAudit } from '../../src/server/taskAutomationPilotAudit';
import { createTestServer, loginAgent } from '../helpers';

const web = { 'X-NRCS-Client': 'web' };
const actorId = 'usr-1';
const probe = (db: NewsroomDatabase) => db.listCollection('auditLogs').filter(row => row.d.actionType === 'TASK_AUTOMATION_ESCALATION_AUDIT');

async function fixture(server: Awaited<ReturnType<typeof createTestServer>>) {
  const { db, app } = server;
  const admin = await loginAgent(app, 'admin@akhbar.tv');
  const draftId = randomUUID();
  const action = { event: 'task.blocked', conditions: [], actions: ['department_escalation'] };
  const save = (expectedRevision: number, rule = action) => admin.post('/api/v1/task-rule-drafts/' + draftId + '/versions').set(web)
    .send({ expectedRevision, requestId: randomUUID(), rule });
  await save(0).expect(200);
  await save(1, { ...action, actions: ['assignee_reminder'] }).expect(200);
  const edited = async (status: string, baseV?: number) => {
    const result = await admin.post('/api/v1/data/sync').set(web).send({
      ops: [{ c: 'tasks', id: 'pilot-blocked', op: 'upsert', baseV,
        d: { id: 'pilot-blocked', title: 'مهمة اختبار لا تسجل في التدقيق', status, priority: 'NORMAL',
          departmentId: 'newsroom', stationId: 'gaza', ...(status === 'BLOCKED' ? { blockedReason: 'توقف اختبار' } : {}) } }],
    }).expect(200);
    expect(result.body.results[0].ok).toBe(true);
    return result.body.results[0].row as { v: number };
  };
  const create = await edited('TODO');
  await edited('BLOCKED', create.v);
  const row = db['db'].prepare('SELECT version FROM task_blocked_ledger WHERE task_id = ?').get('pilot-blocked') as { version: number } | undefined;
  expect(row).toBeDefined();
  const session = db.listSessions(new Date().toISOString()).find(item => item.userId === actorId)!;
  return {
    auth: buildAuthContext(db, db.getRow('users', actorId)!.d, session.id),
    command: { eventId: row!.version, draftId, ruleVersion: 1 },
  };
}

function assertDisposablePostgresUrl(raw: string) {
  const url = new URL(raw);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      !['madar_ci', 'madar_compatibility'].includes(url.username) || url.pathname !== '/' + url.username || url.search || url.hash) {
    throw new Error('Use a disposable loopback Madar test database');
  }
}

it('only allows the two disposable PostgreSQL workflow identities on loopback', () => {
  expect(() => assertDisposablePostgresUrl('postgresql://madar_ci@127.0.0.1:6543/madar_ci')).not.toThrow();
  expect(() => assertDisposablePostgresUrl('postgresql://madar_compatibility@[::1]:6543/madar_compatibility')).not.toThrow();
  for (const invalid of [
    'postgresql://madar_ci@example.invalid:6543/madar_ci',
    'postgresql://madar_ci@127.0.0.1:6543/madar_compatibility',
    'postgresql://madar_compatibility@127.0.0.1:6543/madar_ci',
    'postgresql://prod@127.0.0.1:6543/prod',
    'postgresql://madar_ci@127.0.0.1:6543/madar_ci?host=example.invalid',
    'postgresql://madar_ci@127.0.0.1:6543/madar_ci#fragment',
    'https://madar_ci@127.0.0.1:6543/madar_ci',
  ]) expect(() => assertDisposablePostgresUrl(invalid)).toThrow();
});

for (const engine of ['sqlite', 'postgresql'] as const) {
  it.skipIf(engine === 'postgresql' && !process.env.POSTGRES_TEST_URL)(`rolls back effect before acknowledgement and replays once after loss on ${engine}`, async () => {
    if (engine === 'postgresql') assertDisposablePostgresUrl(process.env.POSTGRES_TEST_URL!);
    // createTestServer generates its own random madar_test_* schema; the URL cannot override it.
    const server = await createTestServer({ DATABASE_ENGINE: engine, EXPERIMENTAL_TASK_BLOCKED_LEDGER: 'true' });
    try {
      const { auth, command } = await fixture(server);
      const { db } = server;
      const originalRev = db.currentRev();
      const task = db.getRow('tasks', 'pilot-blocked');
      const notifications = db.listCollection('notifications');
      expect(runTaskEscalationAudit(db, auth, command)).toEqual({ outcome: 'would-record' });
      expect(probe(db)).toEqual([]);
      expect(db.currentRev()).toBe(originalRev);
      const settings = db.getRow('settings', 'singleton')!;
      db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { tasks: { mode: 'disabled' } } }, settings.p, null);
      expect(runTaskEscalationAudit(db, auth, command, 'pilot-audit')).toEqual({ code: 'FORBIDDEN' });
      expect(probe(db)).toEqual([]);
      db.writeRow('settings', settings.id, settings.d, settings.p, null);
      const beforeEffect = db.currentRev();

      const write = db.writeRow.bind(db);
      const broken = vi.spyOn(db, 'writeRow').mockImplementation((...args) => {
        const row = write(...args);
        if (args[0] === 'auditLogs') throw new Error('synthetic interruption after effect write');
        return row;
      });
      try {
        expect(() => runTaskEscalationAudit(db, auth, command, 'pilot-audit')).toThrow('synthetic interruption');
      } finally { broken.mockRestore(); }
      expect(probe(db)).toEqual([]);
      expect(db.currentRev()).toBe(beforeEffect);

      const first = runTaskEscalationAudit(db, auth, command, 'pilot-audit');
      expect(first).toMatchObject({ outcome: 'recorded', receiptId: expect.any(String), replayed: false });
      const retryDb = engine === 'sqlite' ? new NewsroomDatabase(server.dir) : db;
      try {
        const replay = runTaskEscalationAudit(retryDb, auth, command, 'pilot-audit');
        expect(replay).toEqual({ ...first, replayed: true });
        expect(probe(retryDb)).toHaveLength(1);
        expect(probe(retryDb)[0].d).toMatchObject({ targetEntity: 'TASK', targetId: 'pilot-blocked', stationId: 'gaza' });
        expect(JSON.stringify(probe(retryDb))).not.toContain('مهمة اختبار لا تسجل');
        expect(retryDb.getRow('tasks', 'pilot-blocked')).toEqual(task);
        expect(retryDb.listCollection('notifications')).toEqual(notifications);
        expect(runTaskEscalationAudit(retryDb, auth, { ...command, ruleVersion: 2 }, 'pilot-audit')).toMatchObject({ code: 'RULE_NOT_ELIGIBLE' });
      } finally { if (retryDb !== db) retryDb.close(); }

      db.deleteSession(auth.sessionId);
      expect(runTaskEscalationAudit(db, auth, command, 'pilot-audit')).toMatchObject({ code: 'FORBIDDEN' });
      expect(probe(db)).toHaveLength(1);
    } finally { server.close(); }
  }, 25_000);
}
