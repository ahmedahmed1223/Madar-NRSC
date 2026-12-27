import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { PostgresDatabase } from '../../src/server/postgres/driver';
import { createApp } from '../../src/server/app';
import { changeBus } from '../../src/server/sync';
import { createTestServer, loginAgent } from '../helpers';

const pgTest = it.skipIf(process.env.TEST_DATABASE_ENGINE !== 'postgresql');
const task = (id: string) => ({ c: 'tasks', op: 'upsert', id,
  d: { id, title: 'مهمة اختبار المراجعات', stationId: 'gaza', status: 'TODO', priority: 'NORMAL' } });

pgTest('binds sync notifications to the same revision interval as the committed change feed', async () => {
  const { app, db, close } = await createTestServer();
  const sql = new Client({ connectionString: process.env.POSTGRES_TEST_URL });
  const events: { revision: number; collections: string[] }[] = [];
  const capture = (revision: number, collections: string[]) => events.push({ revision, collections });
  try {
    const agent = await loginAgent(app, 'admin@akhbar.tv');
    await sql.connect();
    expect(db.postgresSchema).toMatch(/^madar_test_[a-f0-9]{12}$/);
    await sql.query(`SET search_path TO "${db.postgresSchema}"`);
    const before = db.currentRev();
    // A bulk-imported revision above the counter must not be attributed to this write.
    await sql.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
      VALUES ('guests','future-guest','{"id":"future-guest"}',0,$1,0,'fixture','fixture')`, [before + 10000]);
    changeBus.on('rev', capture);
    const reply = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
      .send({ ops:[task('sync-bounds')] }).expect(200);
    expect(reply.body.results[0].ok).toBe(true);
    const through = reply.body.rev;
    const rows = db.changesSince(before, 100, through).rows;
    const collections = [...new Set(rows.map(row => row.c))].sort();
    expect(collections).toContain('tasks');
    expect(collections).toContain('auditLogs');
    expect(collections).not.toContain('guests');
    expect(events).toEqual([{revision:through, collections}]);
    expect(db.changedCollectionsSince(before)).toContain('guests');
    expect(() => db.indexedSyncChanges(before)).toThrow('active indexed sync transaction');
    db.transaction(locked => {
      expect(locked).toBe(through);
      expect(db.indexedSyncChanges(before)).toEqual({ revision: through, collections });
      expect(db.indexedSyncChanges(through)).toEqual({ revision: through, collections: [] });
    }, { experimentalTaskSync: true });
  } finally {
    changeBus.off('rev', capture);
    await sql.end();
    close();
  }
});

pgTest('reads role order, live user and settings together and reauthorizes a pending sync inside the writer', async () => {
  const { app, db, close } = await createTestServer({ EXPERIMENTAL_ASSIGNED_TASK_SEARCH: 'true' });
  try {
    const agent = await loginAgent(app, 'admin@akhbar.tv');
    const id = db.findUserIdByEmail('admin@akhbar.tv')!;
    const settings = db.getRow('settings','singleton')!;
    const profile = db.syncAccessRows(id);
    expect(profile.user).toEqual(db.getRow('users',id)?.d);
    expect(profile.settings).toEqual(settings.d);
    expect(profile.roles).toEqual(db.listCollection('roles').map(row => row.d));
    expect(db.syncAccessRows('missing-user').user).toBeUndefined();
    const dispatch = db.dispatchBusiness.bind(db);
    const observed = vi.spyOn(db,'syncAccessRows');
    vi.spyOn(db,'dispatchBusiness').mockImplementationOnce(request => {
      db.writeRow('settings',settings.id,{ ...settings.d, moduleAccess: { tasks: { mode:'disabled' } } },settings.p,null);
      return dispatch(request);
    });
    const reply = await agent.post('/api/v1/data/sync').set('X-NRCS-Client','web')
      .send({ ops:[task('sync-revoked')] }).expect(200);
    expect(observed).toHaveBeenCalledWith(id);
    expect(reply.body.results[0]).toMatchObject({ ok:false, code:'FORBIDDEN' });
    expect(db.getRow('tasks','sync-revoked')).toBeNull();
  } finally { close(); }
});

pgTest.each([
  { change: 'password-reset', flag: 1 },
  { change: 'credential-removal', flag: null },
].flatMap(scenario => ['training', 'rollout'].map(profile => ({ ...scenario, profile }))))(
'$change after admission blocks the indexed writer in $profile', async ({ change, flag, profile }) => {
  const { db, app, close } = await createTestServer(profile === 'training'
    ? { EXPERIMENTAL_ASSIGNED_TASK_SEARCH: 'true' } : { MADAR_TASK_SEARCH_PERCENT: '100' });
  try {
    const agent = await loginAgent(app, 'admin@akhbar.tv');
    const id = db.findUserIdByEmail('admin@akhbar.tv')!;
    const credential = db.getCredentials(id)!;
    const taskId = change + '-after-admission';
    const check = () => db.transaction(() => db.syncAccessRows(id), { experimentalTaskSync: true });
    expect(check().mustChangePassword).toBe(0);
    const dispatch = db.dispatchBusiness.bind(db);
    vi.spyOn(db, 'dispatchBusiness').mockImplementationOnce(request => {
      // Keep the admitted session intact so only the credential check can reject it.
      if (change === 'credential-removal') db.deleteCredentials(id);
      else db.setPassword(id, 'admin@akhbar.tv', credential.passwordHash, true);
      return dispatch(request);
    });
    const reply = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
      .send({ ops: [task(taskId)] }).expect(200);
    expect(reply.body.results[0]).toMatchObject({ ok: false, code: 'SYNC_SESSION_CHANGED' });
    expect(db.getRow('tasks', taskId)).toBeNull();
    expect(check().mustChangePassword).toBe(flag);
    expect(db.syncAccessRows(id).mustChangePassword).toBeUndefined();
  } finally { close(); }
});

pgTest.each(['0','100'])('only batches enrolled task upserts within a mixed sync at %s percent', async percent => {
  const { db, app, close } = await createTestServer({ MADAR_TASK_SEARCH_PERCENT: percent });
  try {
    const agent = await loginAgent(app, 'admin@akhbar.tv');
    const dispatch = vi.spyOn(db, 'dispatchBusiness');
    const id = 'staged-save';
    const ops = [task(id), { c: 'news', id: 'staged-news', op: 'upsert',
      d: { id: 'staged-news', title: 'خبر الاختبار', stationId: 'gaza', status: 'DRAFT' } },
      { c: 'tasks', id, op: 'delete', baseV: 1 }];
    const result = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops }).expect(200);
    expect(result.body.results[0]).toMatchObject({ ok: true, row: { v: 1 } });
    expect(dispatch.mock.calls.map(([request]) => 'command' in request && request.experimentalTaskSync))
      .toEqual([percent === '100', false, false]);
    expect(result.body).toMatchObject({ rev: db.currentRev(), dbId: db.dbId });
  } finally { close(); }
});

pgTest('writes each task and audit row with its revision in one statement under the existing lock', async () => {
  const { db, close } = await createTestServer();
  const statements = vi.spyOn(PostgresDatabase.prototype, 'query');
  try {
    for (const c of ['tasks', 'auditLogs'] as const) {
      const id = 'atomic-' + c;
      const start = db.currentRev();
      const pilot = { experimentalTaskSync: true };
      const row = db.transaction(() => {
        statements.mockClear();
        const written = db.writeRow(c, id, { id, title: 'إنشاء' }, 1, null);
        expect(statements).toHaveBeenCalledTimes(1);
        return written;
      }, pilot);
      expect(row).toEqual(db.getRow(c, id));
      expect(row.v).toBe(1);
      const edited = db.transaction(() => db.writeRow(c, id, { id, title: 'تعديل' }, 2, 'writer'), pilot);
      expect(edited).toEqual(db.getRow(c, id));
      expect(edited.v).toBe(2);
      db.deleteRow(c, id, 'writer');
      const restored = db.transaction(() => db.writeRow(c, id, { id, title: 'إعادة' }, 3, 'writer'), pilot);
      expect(restored).toEqual(db.getRow(c, id));
      expect(restored.v).toBe(4);
      expect(() => db.transaction(() => {
        db.writeRow(c, id, { id, title: 'تراجع' }, 4, null);
        throw new Error('rollback');
      }, pilot)).toThrow('rollback');
      expect(db.currentRev()).toBe(start + 4);
      expect(db.getRow(c, id)).toEqual(restored);
      db.transaction(() => {
        statements.mockClear();
        db.writeRow(c, id, { id, title: 'المسار العادي' }, 5, null);
        expect(statements.mock.calls.some(([sql]) => sql.includes('WITH revision AS'))).toBe(false);
      });
    }
  } finally {
    statements.mockRestore();
    close();
  }
});

pgTest('keeps ordinary sync out of the search experiment even when both apps share a database and writer', async () => {
  const { db, config, app, close } = await createTestServer();
  try {
    const pilot = createApp(db, { ...config, experimentalAssignedTaskSearch: true }).app;
    const editors = [await loginAgent(app, 'admin@akhbar.tv'), await loginAgent(pilot, 'admin@akhbar.tv')];
    const access = vi.spyOn(db, 'syncAccessRows');
    const metadata = vi.spyOn(db, 'syncResponseMetadata');
    const dispatch = vi.spyOn(db, 'dispatchBusiness');
    for (const [index, enabled] of [false, true, false].entries()) {
      const id = 'isolated-' + index;
      access.mockClear();
      metadata.mockClear();
      dispatch.mockClear();
      const reply = await editors[Number(enabled)].post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
        .send({ ops: [task(id)], experimentalTaskSync: !enabled }).expect(200);
      expect(reply.body.results[0].ok).toBe(true);
      expect(reply.body.rev).toBe(db.currentRev());
      expect(reply.body.dbId).toBe(db.dbId);
      expect(access).toHaveBeenCalledTimes(Number(enabled));
      expect(metadata).toHaveBeenCalledTimes(Number(enabled));
      const [request] = dispatch.mock.calls[0];
      expect('job' in request ? undefined : !!request.experimentalTaskSync).toBe(enabled);
    }
  } finally { close(); }
});
