import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { armCanonicalTaskAuditRehearsal } from '../../src/server/taskAutomationCanonicalReceipt';
import type { NewsroomDatabase } from '../../src/server/db';

const web = { 'X-NRCS-Client': 'web' };
const flag = { EXPERIMENTAL_TASK_BLOCKED_LEDGER: 'true' };
const audit = (db: NewsroomDatabase) => db.listCollection('auditLogs')
  .filter(row => row.d.actionType === 'TASK_AUTOMATION_ESCALATION_AUDIT');
const receipts = (db: NewsroomDatabase) => db.listMetadataWithPrefix('task_rule_pilot_receipt:v1:');
const op = (id: string, status: 'TODO' | 'BLOCKED', baseV = 0, stationId = 'gaza') => ({
  c: 'tasks' as const, id, op: 'upsert' as const, baseV, requestId: randomBytes(16).toString('hex'),
  d: { id, status, title: 'عنوان لا يُنسخ إلى التدقيق', priority: 'NORMAL', departmentId: 'newsroom', stationId,
    ...(status === 'BLOCKED' ? { blockedReason: 'سبب خاص لا يُنسخ إلى التدقيق' } : {}) },
});

it('creates an opt-in receipt with the signed canonical transition, rolls back both, and replays exactly once', async () => {
  const server = await createTestServer({ ...flag, DATABASE_ENGINE: 'sqlite' });
  const { db, app } = server;
  try {
    const admin = db.getRow('users', 'usr-1')!;
    db.writeRow('users', admin.id, { ...admin.d, stationId: 'gaza' }, admin.p, null);
    const agent = await loginAgent(app, admin.d.email);
    const send = (operation: ReturnType<typeof op>) => agent.post('/api/v1/data/sync').set(web).send({ ops: [operation] });
    const save = async (operation: ReturnType<typeof op>) => {
      const r = (await send(operation).expect(200)).body.results[0];
      expect(r.ok).toBe(true);
      return r.row.v as number;
    };
    const draftId = randomUUID();
    await agent.post('/api/v1/task-rule-drafts/' + draftId + '/versions').set(web).send({
      requestId: randomUUID(), expectedRevision: 0,
      rule: { event: 'task.blocked', conditions: [], actions: ['department_escalation'] },
    }).expect(200);
    await save(op('a03-before-arming', 'BLOCKED', await save(op('a03-before-arming', 'TODO'))));
    expect(audit(db)).toHaveLength(0);
    expect(receipts(db)).toHaveLength(0);

    const approve = { actorId: admin.id, stationId: 'gaza', draftId, ruleVersion: 1,
      expiresAt: new Date(Date.now() + 60_000).toISOString() };
    const stop = armCanonicalTaskAuditRehearsal(db, approve);
    await save(op('a03-other-station', 'BLOCKED', await save(op('a03-other-station', 'TODO', 0, 'beirut')), 'beirut'));
    expect(receipts(db)).toHaveLength(0);

    const pending = op('a03-receipt-case', 'BLOCKED', await save(op('a03-receipt-case', 'TODO')));
    const before = db.currentRev();
    const notices = db.listCollection('notifications');
    const set = db.setMeta.bind(db);
    const breakReceipt = vi.spyOn(db, 'setMeta').mockImplementation((key, value) => {
      set(key, value);
      if (key.startsWith('task_rule_pilot_receipt:v1:')) throw new Error('controlled audit receipt rollback');
    });
    try { expect((await send(pending).expect(500)).text).not.toContain('controlled audit'); }
    finally { breakReceipt.mockRestore(); }
    expect(db.currentRev()).toBe(before);
    expect(db.getTaskBlockedTransition(before + 1)).toBeNull();
    expect(db.getRow('tasks', pending.id)?.d.status).toBe('TODO');
    expect(audit(db)).toHaveLength(0);
    expect(receipts(db)).toHaveLength(0);

    const version = await save(pending);
    expect(await save(pending)).toBe(version);
    expect(db.getTaskBlockedTransition(before + 1)).toMatchObject({ taskId: pending.id, actorId: admin.id, stationId: 'gaza' });
    expect(audit(db)).toHaveLength(1);
    expect(audit(db)[0].d).toMatchObject({ targetId: pending.id, userId: admin.id, stationId: 'gaza' });
    expect(JSON.stringify(audit(db))).not.toContain('سبب خاص');
    expect(JSON.stringify(audit(db))).not.toContain('عنوان لا');
    expect(receipts(db)).toHaveLength(1);
    expect(db.listCollection('notifications')).toEqual(notices);
    const file = await db.createBackup();
    const sameId = db.dbId;
    const priorGeneration = db.generation;
    await db.restoreBackup(file.fileName);
    expect(db.dbId).toBe(sameId);
    expect(db.generation).not.toBe(priorGeneration);
    expect(receipts(db)).toHaveLength(1); // Persisted receipt survives restore, active approval does not.
    await save(op('a03-after-restore', 'BLOCKED', await save(op('a03-after-restore', 'TODO'))));
    expect(receipts(db)).toHaveLength(1);
    stop();
    await save(op('a03-after-disarm', 'BLOCKED', await save(op('a03-after-disarm', 'TODO'))));
    expect(receipts(db)).toHaveLength(1);
  } finally { server.close(); }
});

it.skipIf(!process.env.MADAR_A03_OWNED_ROOT)('uses the same canonical write transaction on owned PostgreSQL, not a deployed worker', async () => {
  const { readFile, realpath, stat } = await import('node:fs/promises');
  const { basename, join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { PostgresDatabase } = await import('../../src/server/postgres/driver');
  const { initializePostgresSchema } = await import('../../src/server/postgres/schema');
  const { NewsroomDatabase } = await import('../../src/server/db');
  const { loadConfig } = await import('../../src/server/config');
  const { seedDatabase } = await import('../../src/server/seed');
  const { createApp } = await import('../../src/server/app');
  const { currentBusinessActor } = await import('../../src/server/auth');
  const { SyncService } = await import('../../src/server/sync');
  const root = process.env.MADAR_A03_OWNED_ROOT!;
  const secretFile = join(root, 'secret');
  if (!/^a03pg\.[a-zA-Z0-9]{6}$/.test(basename(root)) || await realpath(root) !== root ||
    await realpath(tmpdir()) !== root || ((await stat(root)).mode & 0o077) ||
    await realpath(secretFile) !== secretFile || ((await stat(secretFile)).mode & 0o077) ||
    Object.keys(process.env).some(key => key.startsWith('PG') || key === 'POSTGRES_TEST_URL' || key === 'POSTGRES_URL'))
    throw new Error('Owned A03 fixture not attested');
  const password = (await readFile(secretFile, 'utf8')).trim();
  if (!/^[a-f0-9]{64}$/.test(password)) throw new Error('Expected ephemeral fixture credential');
  const url = 'postgresql://a03_witness:' + password + '@127.0.0.1:56603/postgres?sslmode=disable';
  const schema = 'madar_test_' + randomBytes(6).toString('hex');
  const identity = randomUUID();
  const proof = new PostgresDatabase(url, { schema });
  try {
    const witness = proof.query<{db: string; actor: string; ip: string; port: number; dir: string; version: number}>(`
      SELECT current_database() AS db, current_user AS actor, inet_server_addr()::text AS ip,
        inet_server_port() AS port, current_setting('data_directory') AS dir,
        current_setting('server_version_num')::int AS version`).rows[0];
    if (!witness || witness.db !== 'postgres' || witness.actor !== 'a03_witness' || witness.ip !== '127.0.0.1/32' ||
      witness.port !== 56603 || witness.dir !== join(root, 'db') || witness.version < 190000 || witness.version >= 200000)
      throw new Error('Wrong physical A03 database');
    // DDL uses the exact already witnessed driver connection. The next connection's
    // inspected startupIdentity branch checks this nonce before its own schema initialization.
    initializePostgresSchema(proof);
    proof.query("INSERT INTO meta (key,value) VALUES ('db_id',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [identity]);
  } finally { proof.close(); }
  const dir = join(root, 'madar-native');
  const config = loadConfig({ ...flag, NODE_ENV: 'test', DATA_DIR: dir, DATABASE_ENGINE: 'postgresql',
    POSTGRES_URL: url, POSTGRES_SCHEMA: schema, SEED_DEMO_DATA: 'true', DEMO_USER_PASSWORD: 'Madar@Demo2026',
    BACKUP_INTERVAL_HOURS: '0', COOKIE_SECURE: 'false' });
  const db = new NewsroomDatabase(dir, { engine: 'postgresql', schema }, url, identity, config.database.storedSecrets);
  try {
      await seedDatabase(db, config);
      const { app } = createApp(db, config);
      const admin = db.getRow('users', 'usr-1')!;
      db.writeRow('users', admin.id, { ...admin.d, stationId: 'gaza' }, admin.p, null);
      const agent = await loginAgent(app, admin.d.email);
      const draftId = randomUUID();
      await agent.post('/api/v1/task-rule-drafts/' + draftId + '/versions').set(web).send({
        requestId: randomUUID(), expectedRevision: 0,
        rule: { event: 'task.blocked', conditions: [], actions: ['department_escalation'] },
      }).expect(200);
      const signed = db.listSessions(new Date().toISOString()).find(session => session.userId === admin.id)!;
      const sync = new SyncService(db, dir, 0, undefined, true);
      const apply = (operation: ReturnType<typeof op>) => db.transaction(() => {
        const actor = currentBusinessActor(db, { userId: admin.id, sessionId: signed.id }, true);
        if (!actor) throw new Error('Signed synthetic actor missing');
        return sync.applyBusinessOperation(actor, operation);
      });
      const setup = apply(op('a03-native-task', 'TODO'));
      if (!setup.ok) throw new Error('Synthetic task setup denied');
      const pending = op(setup.row.id, 'BLOCKED', setup.row.v);
      const prior = db.currentRev();
      const release = armCanonicalTaskAuditRehearsal(db, { actorId: admin.id, stationId: 'gaza', draftId, ruleVersion: 1,
        expiresAt: new Date(Date.now() + 60_000).toISOString() });
      try {
        const set = db.setMeta.bind(db);
        const interruption = vi.spyOn(db, 'setMeta').mockImplementation((key, value) => {
          set(key, value);
          if (key.startsWith('task_rule_pilot_receipt:v1:')) throw new Error('controlled native receipt failure');
        });
        try { expect(() => apply(pending)).toThrow('controlled native receipt failure'); }
        finally { interruption.mockRestore(); }
        expect(db.currentRev()).toBe(prior);
        expect(db.getTaskBlockedTransition(prior + 1)).toBeNull();
        expect(db.getRow('tasks', pending.id)?.d.status).toBe('TODO');
        expect(audit(db)).toEqual([]);
        expect(receipts(db)).toEqual([]);
        const notices = db.listCollection('notifications');
        expect(apply(pending)).toMatchObject({ ok: true, row: { id: pending.id, v: setup.row.v + 1 } });
        expect(apply(pending)).toMatchObject({ ok: true, row: { id: pending.id, v: setup.row.v + 1 } });
        expect(db.getTaskBlockedTransition(prior + 1)).toMatchObject({ taskId: pending.id, actorId: admin.id });
        expect(audit(db)).toHaveLength(1);
        expect(receipts(db)).toHaveLength(1);
        expect(db.listCollection('notifications')).toEqual(notices);
      } finally { release(); }
  } finally { db.close(); }
});
