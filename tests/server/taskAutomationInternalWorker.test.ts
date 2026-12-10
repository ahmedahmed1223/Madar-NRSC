import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { currentBusinessActor } from '../../src/server/auth';
import { NewsroomDatabase } from '../../src/server/db';
import { SyncService } from '../../src/server/sync';
import { armCanonicalTaskAuditRehearsal } from '../../src/server/taskAutomationCanonicalReceipt';
import { armCanonicalTaskOutboxRehearsal } from '../../src/server/taskAutomationCanonicalProducerRehearsal';
import { createTaskAutomationInternalWorker } from '../../src/server/taskAutomationInternalWorker';
import { createTestServer, loginAgent } from '../helpers';

const web = { 'X-NRCS-Client': 'web' };
const scope = 'gaza';
const effect = 'TASK_AUTOMATION_ESCALATION_AUDIT';
const pointerPrefix = 'task_rule_internal_drain:v1:';
const receipts = (db: NewsroomDatabase) => db.listCollection('auditLogs').filter(row => row.d.actionType === effect);

async function verify(db: NewsroomDatabase, app: Awaited<ReturnType<typeof createTestServer>>['app'], open: () => NewsroomDatabase) {
  const operator = db.getRow('users', 'usr-1')!;
  db.writeRow('users', operator.id, { ...operator.d, stationId: scope }, operator.p, null);
  const session = await loginAgent(app, operator.d.email);
  const draftId = randomUUID();
  await session.post('/api/v1/task-rule-drafts/' + draftId + '/versions').set(web).send({
    requestId: randomUUID(), expectedRevision: 0,
    rule: { event: 'task.blocked', conditions: [], actions: ['department_escalation'] },
  }).expect(200);
  const appSession = db.listSessions(new Date().toISOString()).find(s => s.userId === operator.id)!;
  const actor = { userId: operator.id, sessionId: appSession.id };
  await loginAgent(app, operator.d.email);
  const alternateSession = db.listSessions(new Date().toISOString())
    .find(s => s.userId === operator.id && s.id !== appSession.id)!;
  const alternateActor = { ...actor, sessionId: alternateSession.id };
  const approved = {
    approvalId: randomUUID(), dbId: db.dbId, actorId: actor.userId, stationId: scope, draftId,
    ruleVersion: 1, expiresAt: new Date(Date.now() + 60_000).toISOString(), mode: 'internal-audit',
  };
  let workspacePresent = true;
  const config = {
    independentEpoch: randomUUID(), proofKey: randomBytes(32).toString('hex'),
    expectedGeneration: db.generation, expectedDirectory: db.dataDir, isCurrentWorkspace: () => workspacePresent,
    readApproval: () => approved,
  };
  const writer = createTaskAutomationInternalWorker(db, config);
  expect(createTaskAutomationInternalWorker(db).drainOne(actor)).toEqual({ code: 'DISABLED' });
  const source = new SyncService(db, db.dataDir, 0, undefined, true);
  const auth = () => currentBusinessActor(db, actor, true)!;
  const transition = (status: 'TODO' | 'BLOCKED', baseV: number) => source.applyBusinessOperation(auth(), {
    c: 'tasks', id: 'a06-source-task', op: 'upsert', baseV, requestId: randomBytes(16).toString('hex'),
    d: { id: 'a06-source-task', title: 'لا يُنسخ النص', stationId: scope, status, priority: 'NORMAL', departmentId: 'newsroom',
      ...(status === 'BLOCKED' ? { blockedReason: 'سبب خاص' } : {}) },
  });
  const created = db.transaction(() => transition('TODO', 0));
  if (!created.ok) throw Error('Fixture task unavailable');
  const revision = db.currentRev();
  const stage = () => {
    const task = transition('BLOCKED', created.row.v);
    if (!task.ok) throw Error('Fixture transition unavailable');
    const eventId = revision + 1;
    expect(db.getTaskBlockedTransition(eventId)).toMatchObject({ taskId: task.row.id, taskVersion: task.row.v });
    return writer.stage(actor, { eventId, draftId, ruleVersion: 1 });
  };
  expect(() => db.transaction(() => {
    expect(stage()).toMatchObject({ state: 'pending' });
    throw Error('synthetic source rollback');
  })).toThrow('synthetic source rollback');
  expect(db.getTaskBlockedTransition(revision + 1)).toBeNull();
  expect(db.listMetadataWithPrefix(pointerPrefix)).toEqual([]);
  expect(receipts(db)).toEqual([]);
  expect(db.transaction(stage)).toMatchObject({ state: 'pending' });
  expect(receipts(db)).toEqual([]);
  const notifications = db.listCollection('notifications');
  db.close();
  let restarted = open();
  try {
    const drained = createTaskAutomationInternalWorker(restarted, config);
    expect(createTaskAutomationInternalWorker(restarted, { ...config, expectedGeneration: restarted.generation + 1 }).drainOne(actor)).toEqual({ code: 'DISABLED' });
    expect(createTaskAutomationInternalWorker(restarted, { ...config, expectedDirectory: restarted.dataDir + '-clone' }).drainOne(actor)).toEqual({ code: 'DISABLED' });
    const wrongEpoch = createTaskAutomationInternalWorker(restarted, { ...config, independentEpoch: randomUUID() });
    expect(wrongEpoch.drainOne(actor)).not.toHaveProperty('receiptId');
    expect(drained.drainOne({ ...actor, userId: 'usr-2' })).toEqual({ code: 'UNAVAILABLE' });
    workspacePresent = false;
    expect(drained.drainOne(actor)).toEqual({ code: 'DISABLED' });
    workspacePresent = true;
    const settings = restarted.getRow('settings', 'singleton')!;
    restarted.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { tasks: { mode: 'disabled' } } }, settings.p, null);
    expect(drained.drainOne(actor)).toEqual({ code: 'UNAVAILABLE' });
    expect(receipts(restarted)).toEqual([]);
    restarted.writeRow('settings', settings.id, settings.d, settings.p, null);
    const [manifest] = restarted.listMetadataWithPrefix(pointerPrefix);
    restarted.setMeta(manifest.key, JSON.stringify({ body: '[]', mac: '0'.repeat(64) }));
    expect(drained.drainOne(actor)).toEqual({ code: 'UNAVAILABLE' });
    expect(receipts(restarted)).toEqual([]);
    restarted.setMeta(manifest.key, manifest.value);
    const set = restarted.setMeta.bind(restarted);
    const lostAck = vi.spyOn(restarted, 'setMeta').mockImplementation((key, value) => {
      set(key, value);
      if (key.startsWith(pointerPrefix)) throw Error('synthetic queue ack loss');
    });
    try { expect(drained.drainOne(actor)).toEqual({ code: 'UNAVAILABLE' }); }
    finally { lostAck.mockRestore(); }
    const committedAudits = receipts(restarted);
    expect(committedAudits).toHaveLength(1);
    const committedJournal = restarted.listMetadataWithPrefix('task_rule_source_dispatch:v1:');
    expect(committedJournal).toHaveLength(2);
    expect(restarted.listMetadataWithPrefix(pointerPrefix)).toEqual([manifest]);
    restarted.deleteSession(actor.sessionId);

    // Reopen again after the effect commits but before its queue pointer can be acknowledged.
    // A new worker must use durable evidence and the current session, not in-memory state.
    restarted.close();
    restarted = open();
    const recovered = createTaskAutomationInternalWorker(restarted, config);
    const assertUnchanged = () => {
      expect(restarted.listMetadataWithPrefix(pointerPrefix)).toEqual([manifest]);
      expect(restarted.listMetadataWithPrefix('task_rule_source_dispatch:v1:')).toEqual(committedJournal);
      expect(receipts(restarted)).toEqual(committedAudits);
      expect(restarted.listCollection('notifications')).toEqual(notifications);
    };
    assertUnchanged();
    expect(restarted.getSession(actor.sessionId)).toBeNull();
    expect(recovered.drainOne(actor)).toEqual({ code: 'UNAVAILABLE' });
    assertUnchanged();

    expect(recovered.drainOne(alternateActor)).toMatchObject({ state: 'recorded', receiptId: committedAudits[0].id });
    expect(recovered.drainOne(alternateActor)).toEqual({ state: 'idle' });
    expect(restarted.listMetadataWithPrefix('task_rule_source_dispatch:v1:')).toEqual(committedJournal);
    expect(receipts(restarted)).toEqual(committedAudits);
    expect(restarted.listCollection('notifications')).toEqual(notifications);
    expect(JSON.stringify(committedAudits)).not.toContain('سبب خاص');

    // Two canonical transitions in their own committed transactions, each with its
    // durable pointer. Pause the first worker
    // immediately after reading the shared manifest, before it acquires any write lock.
    const restartedSource = new SyncService(restarted, restarted.dataDir, 0, undefined, true);
    const staged = ['a06-overlap-first', 'a06-overlap-next'].map(id => {
      const update = (status: 'TODO' | 'BLOCKED', baseV: number) =>
        restartedSource.applyBusinessOperation(currentBusinessActor(restarted, alternateActor, true)!, {
          c: 'tasks', id, op: 'upsert', baseV, requestId: randomUUID(),
          d: { id, title: id, stationId: scope, status, priority: 'NORMAL', departmentId: 'newsroom',
            ...(status === 'BLOCKED' ? { blockedReason: 'synthetic overlap' } : {}) },
        });
      const task = restarted.transaction(() => update('TODO', 0));
      if (!task.ok) throw Error('Overlap task unavailable');
      return restarted.transaction(() => {
        const eventId = restarted.currentRev() + 1;
        const blocked = update('BLOCKED', task.row.v);
        if (!blocked.ok) throw Error('Overlap transition unavailable');
        expect(restarted.getTaskBlockedTransition(eventId)).toMatchObject({ taskId: id, taskVersion: blocked.row.v });
        const result = recovered.stage(alternateActor, { eventId, draftId, ruleVersion: 1 });
        if (!('state' in result) || result.state !== 'pending') throw Error('Overlap pointer unavailable');
        return { id, correlationId: result.correlationId };
      });
    });
    // SQLite permits independent writer handles. Native PostgreSQL permits only
    // one Madar writer for the schema; exercise two drains sharing that writer.
    if (restarted.engine === 'postgresql')
      expect(open).toThrow('Another MADAR server already owns the PostgreSQL writer lock for this schema');
    const competingDb = restarted.engine === 'postgresql' ? restarted : open();
    try {
      const competing = createTaskAutomationInternalWorker(competingDb, config);
      let competingResult: ReturnType<typeof competing.drainOne> | undefined;
      const get = restarted.getMeta.bind(restarted);
      const overlap = vi.spyOn(restarted, 'getMeta').mockImplementation(key => {
        const result = get(key);
        if (key.startsWith(pointerPrefix) && competingResult === undefined) {
          overlap.mockRestore();
          competingResult = competing.drainOne(alternateActor);
        }
        return result;
      });
      let raced: ReturnType<typeof recovered.drainOne>;
      try { raced = recovered.drainOne(alternateActor); }
      finally { overlap.mockRestore(); }
      expect(competingResult).toMatchObject({ state: 'recorded', correlationId: staged[0].correlationId });
      expect(receipts(restarted).map(row => row.d.targetId)).toEqual(expect.arrayContaining([staged[0].id]));
      expect(receipts(restarted)).toHaveLength(2); // original receipt and exactly one of the two new effects
      expect(raced).toEqual({ state: 'contended' });
      expect(recovered.drainOne(alternateActor)).toMatchObject({ state: 'recorded', correlationId: staged[1].correlationId });
      expect(competing.drainOne(alternateActor)).toEqual({ state: 'idle' });
      expect(receipts(competingDb).map(row => row.d.targetId).sort()).toEqual(['a06-overlap-first', 'a06-overlap-next', 'a06-source-task']);
      expect(competingDb.listCollection('notifications')).toEqual(notifications);
    } finally { if (competingDb !== restarted) competingDb.close(); }
    // SQLite exercises the signed HTTP route. The native route's business writer
    // runs in a separate worker isolate; test its canonical SyncService boundary on
    // the real owned writer without transferring the private test mount across isolates.
    const { createApp } = await import('../../src/server/app');
    const { loadConfig } = await import('../../src/server/config');
    const rehearsalConfig = loadConfig({ NODE_ENV: 'test', DATA_DIR: restarted.dataDir,
      EXPERIMENTAL_TASK_BLOCKED_LEDGER: 'true', BACKUP_INTERVAL_HOURS: '0', COOKIE_SECURE: 'false' });
    const api = await loginAgent(createApp(restarted, rehearsalConfig).app, operator.d.email);
    const httpActorSession = restarted.listSessions(new Date().toISOString())
      .find(s => s.userId === operator.id && s.id !== alternateActor.sessionId)!;
    const httpActor = { ...alternateActor, sessionId: httpActorSession.id };
    const taskId = 'a06-http-canonical';
    const request = (id: string, status: 'TODO' | 'BLOCKED', baseV = 0) => ({
      c: 'tasks' as const, id, op: 'upsert' as const, baseV, requestId: randomBytes(16).toString('hex'),
      d: { id, title: id, status, stationId: scope, priority: 'NORMAL', departmentId: 'newsroom',
        ...(status === 'BLOCKED' ? { blockedReason: 'fixture-only canonical reason' } : {}) },
    });
    const send = (operation: ReturnType<typeof request>) =>
      api.post('/api/v1/data/sync').set(web).send({ ops: [operation] });
    const applyNative = (operation: ReturnType<typeof request>) => restarted.transaction(() => {
      const current = currentBusinessActor(restarted, httpActor, true);
      if (!current) throw Error('Signed A06 producer fixture actor missing');
      return restartedSource.applyBusinessOperation(current, operation);
    });
    const save = async (operation: ReturnType<typeof request>) => {
      const result = restarted.engine === 'postgresql'
        ? applyNative(operation) : (await send(operation).expect(200)).body.results[0];
      expect(result.ok, JSON.stringify(result)).toBe(true);
      return result.row.v as number;
    };
    const scopeCommand = { event: 'task.blocked', taskId, actorId: actor.userId, stationId: scope, draftId, ruleVersion: 1 };
    expect(() => armCanonicalTaskOutboxRehearsal(restarted, { ...scopeCommand, event: 'task.updated' }, config)).toThrow();
    expect(() => armCanonicalTaskOutboxRehearsal(restarted, { ...scopeCommand, eventId: 1 }, config)).toThrow();
    const stop = armCanonicalTaskOutboxRehearsal(restarted, scopeCommand, config);
    let stopInline: (() => void) | undefined;
    try {
      const unrelated = 'a06-http-unrelated';
      await save(request(unrelated, 'BLOCKED', await save(request(unrelated, 'TODO'))));
      expect(recovered.drainOne(httpActor)).toEqual({ state: 'idle' });
      const pending = request(taskId, 'BLOCKED', await save(request(taskId, 'TODO')));
      const { actorId, stationId, draftId, ruleVersion } = scopeCommand;
      stopInline = armCanonicalTaskAuditRehearsal(restarted, { actorId, stationId, draftId, ruleVersion, expiresAt: approved.expiresAt });
      const before = restarted.currentRev();
      const queueBefore = restarted.listMetadataWithPrefix(pointerPrefix);
      const auditBefore = receipts(restarted);
      const noticesBefore = restarted.listCollection('notifications');
      const set = restarted.setMeta.bind(restarted);
      const rollback = vi.spyOn(restarted, 'setMeta').mockImplementation((key, value) => {
        set(key, value);
        if (key.startsWith(pointerPrefix)) throw Error('synthetic producer storage failure');
      });
      try {
        if (restarted.engine === 'postgresql') expect(() => applyNative(pending)).toThrow('synthetic producer storage failure');
        else expect((await send(pending).expect(500)).text).not.toContain('synthetic producer');
      }
      finally { rollback.mockRestore(); }
      expect(restarted.currentRev()).toBe(before);
      expect(restarted.getTaskBlockedTransition(before + 1)).toBeNull();
      expect(restarted.getRow('tasks', taskId)?.d.status).toBe('TODO');
      expect(restarted.listMetadataWithPrefix(pointerPrefix)).toEqual(queueBefore);
      expect(receipts(restarted)).toEqual(auditBefore);
      const version = await save(pending);
      expect(await save(pending)).toBe(version);
      expect(restarted.getTaskBlockedTransition(before + 1)).toMatchObject({ taskId, taskVersion: version });
      expect(restarted.listMetadataWithPrefix(pointerPrefix)).not.toEqual(queueBefore);
      expect(receipts(restarted)).toEqual(auditBefore);
      expect(recovered.drainOne(httpActor)).toMatchObject({ state: 'recorded' });
      expect(recovered.drainOne(httpActor)).toEqual({ state: 'idle' });
      expect(receipts(restarted).filter(row => row.d.targetId === taskId)).toHaveLength(1);
      expect(restarted.listCollection('notifications')).toEqual(noticesBefore);
    } finally { stopInline?.(); stop(); }
    const reopenedTaskVersion = await save(request(taskId, 'TODO', restarted.getRow('tasks', taskId)!.v));
    await save(request(taskId, 'BLOCKED', reopenedTaskVersion));
    expect(recovered.drainOne(httpActor)).toEqual({ state: 'idle' });
    expect(receipts(restarted).filter(row => row.d.targetId === taskId)).toHaveLength(1);
  } finally { restarted.close(); }
}

it('drains only authenticated, scoped durable work across SQLite writer reopens, lost acknowledgement, revocation, and overlapping workers', async () => {
  const server = await createTestServer({ DATABASE_ENGINE: 'sqlite', EXPERIMENTAL_TASK_BLOCKED_LEDGER: 'true' });
  try { await verify(server.db, server.app, () => new NewsroomDatabase(server.dir)); }
  finally { server.close(); }
});

it.skipIf(!process.env.MADAR_A06_OWNED_ROOT)('recovers an attested receipt across owned PostgreSQL 19 writer reopens, revocation, and overlapping workers', async () => {
  const { readFile, realpath, stat } = await import('node:fs/promises');
  const { basename, join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { PostgresDatabase } = await import('../../src/server/postgres/driver');
  const { initializePostgresSchema } = await import('../../src/server/postgres/schema');
  const { NewsroomDatabase } = await import('../../src/server/db');
  const { loadConfig } = await import('../../src/server/config');
  const { seedDatabase } = await import('../../src/server/seed');
  const { createApp } = await import('../../src/server/app');
  const root = process.env.MADAR_A06_OWNED_ROOT!;
  const secretFile = join(root, 'secret');
  if (!/^a06pg\.[a-zA-Z0-9]{6}$/.test(basename(root)) || await realpath(root) !== root ||
    await realpath(tmpdir()) !== root || ((await stat(root)).mode & 0o077) ||
    await realpath(secretFile) !== secretFile || ((await stat(secretFile)).mode & 0o077) ||
    Object.keys(process.env).some(key => key.startsWith('PG') || key === 'POSTGRES_TEST_URL' || key === 'POSTGRES_URL'))
    throw new Error('Owned A06 fixture not attested');
  const password = (await readFile(secretFile, 'utf8')).trim();
  if (!/^[a-f0-9]{64}$/.test(password)) throw new Error('Expected ephemeral fixture credential');
  const url = 'postgresql://a06_witness:' + password + '@127.0.0.1:56604/postgres?sslmode=disable';
  const schema = 'madar_test_' + randomBytes(6).toString('hex');
  const identity = randomUUID();
  const proof = new PostgresDatabase(url, { schema });
  try {
    const witness = proof.query<{db: string; actor: string; ip: string; port: number; dir: string; version: number}>(`
      SELECT current_database() AS db, current_user AS actor, inet_server_addr()::text AS ip,
        inet_server_port() AS port, current_setting('data_directory') AS dir,
        current_setting('server_version_num')::int AS version`).rows[0];
    if (!witness || witness.db !== 'postgres' || witness.actor !== 'a06_witness' || witness.ip !== '127.0.0.1/32' ||
      witness.port !== 56604 || witness.dir !== join(root, 'db') || witness.version < 190000 || witness.version >= 200000)
      throw new Error('Wrong physical A06 database');
    // DDL uses the exact already witnessed driver connection. The next connection's
    // inspected startupIdentity branch checks this nonce before its own schema initialization.
    initializePostgresSchema(proof);
    proof.query("INSERT INTO meta (key,value) VALUES ('db_id',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [identity]);
  } finally { proof.close(); }
  const dir = join(root, 'madar-native');
  const config = loadConfig({ NODE_ENV: 'test', DATA_DIR: dir, DATABASE_ENGINE: 'postgresql',
    POSTGRES_URL: url, POSTGRES_SCHEMA: schema, SEED_DEMO_DATA: 'true', DEMO_USER_PASSWORD: 'Madar@Demo2026',
    EXPERIMENTAL_TASK_BLOCKED_LEDGER: 'true', BACKUP_INTERVAL_HOURS: '0', COOKIE_SECURE: 'false' });
  const db = new NewsroomDatabase(dir, { engine: 'postgresql', schema }, url, identity, config.database.storedSecrets);
  try {
      await seedDatabase(db, config);
      const { app } = createApp(db, config);
      await verify(db, app, () =>
        new NewsroomDatabase(dir, { engine: 'postgresql', schema }, url, identity, config.database.storedSecrets));
  } finally { db.close(); }
});

it.each(['before acknowledgement', 'after pointer lock', 'after pointer write', 'receipt unavailable', 'invalid session expiry'] as const)(
  'preserves a committed audit and pending pointer when acknowledgement cannot finish: %s', async phase => {
  const server = await createTestServer({ DATABASE_ENGINE: 'sqlite', EXPERIMENTAL_TASK_BLOCKED_LEDGER: 'true' });
  try {
    const { app, db } = server;
    const operator = db.getRow('users', 'usr-1')!;
    db.writeRow('users', operator.id, { ...operator.d, stationId: scope }, operator.p, null);
    const api = await loginAgent(app, operator.d.email);
    const session = db.listSessions(new Date().toISOString()).find(row => row.userId === operator.id)!;
    const actor = { userId: operator.id, sessionId: session.id };
    const draftId = randomUUID();
    await api.post('/api/v1/task-rule-drafts/' + draftId + '/versions').set(web).send({
      requestId: randomUUID(), expectedRevision: 0,
      rule: { event: 'task.blocked', conditions: [], actions: ['department_escalation'] },
    }).expect(200);
    const approval = { approvalId: randomUUID(), dbId: db.dbId, actorId: actor.userId, stationId: scope, draftId,
      ruleVersion: 1, expiresAt: new Date(Date.now() + 60_000).toISOString(), mode: 'internal-audit' };
    let active: typeof approval | undefined = approval;
    const config = {
      independentEpoch: randomUUID(), proofKey: randomBytes(32).toString('hex'),
      expectedGeneration: db.generation, expectedDirectory: db.dataDir, isCurrentWorkspace: () => true,
      readApproval: () => active,
    };
    const worker = createTaskAutomationInternalWorker(db, config);
    const taskId = 'a06-witness-withdrawal';
    const save = async (status: 'TODO' | 'BLOCKED', baseV = 0) => {
      const result = (await api.post('/api/v1/data/sync').set(web).send({ ops: [{
        c: 'tasks', id: taskId, op: 'upsert', baseV, requestId: randomUUID(),
        d: { id: taskId, title: taskId, stationId: scope, departmentId: 'newsroom', status, priority: 'NORMAL',
          ...(status === 'BLOCKED' ? { blockedReason: 'سبب تجريبي' } : {}) },
      }] }).expect(200)).body.results[0];
      expect(result.ok, JSON.stringify(result)).toBe(true);
      return result.row.v as number;
    };
    const initial = await save('TODO');
    const eventId = db.currentRev() + 1;
    const disarm = armCanonicalTaskOutboxRehearsal(db,
      { event: 'task.blocked', taskId, actorId: actor.userId, stationId: scope, draftId, ruleVersion: 1 }, config);
    try {
      const version = await save('BLOCKED', initial);
      expect(db.getTaskBlockedTransition(eventId)).toMatchObject({ taskId, taskVersion: version });
    } finally { disarm(); }
    const staged = db.listMetadataWithPrefix(pointerPrefix);
    const notifications = db.listCollection('notifications');
    const originalTask = db.getRow('tasks', taskId);
    expect(staged).toHaveLength(1);
    expect(receipts(db)).toEqual([]);

    const journalPrefix = 'task_rule_source_dispatch:v1:';
    const persist = db.setMeta.bind(db);
    const lockMeta = db.lockMeta.bind(db);
    const getRow = db.getRow.bind(db);
    const getSession = db.getSession.bind(db);
    let receiptAvailable = true;
    let invalidExpiry = false;
    const onRecord = vi.spyOn(db, 'setMeta').mockImplementation((key, value) => {
      persist(key, value);
      if (phase === 'before acknowledgement' && key.startsWith(journalPrefix) &&
          JSON.parse(value)?.state === 'recorded') {
        // The independent witness is withdrawn after the audit transaction commits.
        db.afterCommit(() => { active = undefined; });
      }
      if (phase === 'after pointer write' && key === staged[0].key) active = undefined;
    });
    const onLock = vi.spyOn(db, 'lockMeta').mockImplementation((key, ...args) => {
      const value = lockMeta(key, ...args);
      if (key === staged[0].key) {
        if (phase === 'after pointer lock') active = undefined;
        if (phase === 'receipt unavailable') receiptAvailable = false;
        if (phase === 'invalid session expiry') invalidExpiry = true;
      }
      return value;
    });
    const onRead = vi.spyOn(db, 'getRow').mockImplementation((collection, key, ...args) =>
      !receiptAvailable && collection === 'auditLogs' ? null : getRow(collection, key, ...args));
    const onSession = vi.spyOn(db, 'getSession').mockImplementation((id, ...args) => {
      const current = getSession(id, ...args);
      // Model an invalid stored session expiry returned at the acknowledgement boundary.
      return current && id === actor.sessionId && invalidExpiry ? { ...current, expiresAt: 'invalid' } : current;
    });
    try { expect(worker.drainOne(actor)).toEqual({ code: 'UNAVAILABLE' }); }
    finally { onSession.mockRestore(); onRead.mockRestore(); onLock.mockRestore(); onRecord.mockRestore(); }

    if (phase !== 'receipt unavailable' && phase !== 'invalid session expiry') expect(active).toBeUndefined();
    active = undefined;
    const audit = receipts(db);
    const journal = db.listMetadataWithPrefix(journalPrefix);
    expect(audit).toMatchObject([{ d: { targetId: taskId } }]);
    expect(journal.some(item => JSON.parse(item.value).receiptId === audit[0].id)).toBe(true);
    expect(db.listMetadataWithPrefix(pointerPrefix)).toEqual(staged);
    if (phase === 'invalid session expiry') db.deleteSession(actor.sessionId);
    db.close();
    const reopened = new NewsroomDatabase(server.dir, undefined, undefined, undefined, server.config.database.storedSecrets);
    try {
      const restarted = createTaskAutomationInternalWorker(reopened, config);
      let recoveryActor = actor;
      if (phase === 'invalid session expiry') {
        expect(reopened.getSession(actor.sessionId)).toBeNull();
        active = approval;
        expect(restarted.drainOne(actor)).toEqual({ code: 'UNAVAILABLE' });
        const valid = reopened.createSession(randomUUID(), actor.userId, 60_000, undefined, undefined);
        recoveryActor = { ...actor, sessionId: valid.id };
        active = undefined;
      } else expect(reopened.getSession(actor.sessionId)).not.toBeNull();
      expect(restarted.drainOne(recoveryActor)).toEqual({ code: 'DISABLED' });
      expect(reopened.listMetadataWithPrefix(pointerPrefix)).toEqual(staged);
      expect(reopened.listMetadataWithPrefix(journalPrefix)).toEqual(journal);
      expect(receipts(reopened)).toEqual(audit);
      // A newly issued witness does not inherit or release the withdrawn approval's pointer.
      active = { ...approval, approvalId: randomUUID() };
      expect(restarted.drainOne(recoveryActor)).toEqual({ state: 'idle' });
      expect(reopened.listMetadataWithPrefix(pointerPrefix)).toEqual(staged);
      expect(reopened.listMetadataWithPrefix(journalPrefix)).toEqual(journal);
      expect(receipts(reopened)).toEqual(audit);
      // Present the same independently held approval only in this synthetic rehearsal.
      active = approval;
      expect(restarted.drainOne(recoveryActor)).toMatchObject({ state: 'recorded', receiptId: audit[0].id });
      expect(restarted.drainOne(recoveryActor)).toEqual({ state: 'idle' });
      expect(reopened.listMetadataWithPrefix(journalPrefix)).toEqual(journal);
      expect(receipts(reopened)).toEqual(audit);
      expect(reopened.listCollection('notifications')).toEqual(notifications);
      expect(reopened.getRow('tasks', taskId)).toEqual(originalTask);
    } finally { reopened.close(); }
  } finally { server.close(); }
});
