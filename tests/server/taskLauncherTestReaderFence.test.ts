import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app';
import type { LauncherStamp } from '../../src/server/taskLauncherReadFence';
import { createTestServer, loginAgent } from '../helpers';

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

it('releases test-only hits only against a fresh actor fence and never falls back after selection', async () => {
  const fixture = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  const { db, config } = fixture;
  let entered = gate(), wait = gate();
  try {
    const user = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: {}, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
    ] }, settings.p, null);
    db.writeRow('users', user.id, { ...user.d, stationId: 'gaza', isActive: true,
      customPermissions: ['work.assigned_only', 'tasks.view', '!tasks.create_assign'] }, user.p, null);
    const query = 'بحث اختبار الجسر';
    const hit = { id: 'test-driver-result', title: query, status: 'TODO', assignee: '' } as const;
    let mode: 'healthy' | 'hold' | 'unavailable' | 'disagree' = 'healthy';
    const reader = vi.fn(async (input: { userId: string; dbId: string; sessionId: string }) => {
      if (mode === 'unavailable') return;
      const session = db.getSession(input.sessionId)!;
      const stamp: LauncherStamp = {
        schema: 'sqlite_fixture', databaseId: input.dbId, generation: db.generation,
        userId: input.userId, sessionId: input.sessionId, stationId: 'gaza',
        revision: db.getMeta('rev')!, expiresAtMs: Date.parse(session.expiresAt),
        active: true, credentialPresent: true, mustChangePassword: false,
      };
      if (mode === 'hold') { entered.release(); await wait.promise; }
      const snapshot = { kind: 'complete' as const, stamp, hits: [hit] };
      return { first: snapshot, second: mode === 'disagree' ? { ...snapshot, stamp: { ...stamp, revision: '0' } } : snapshot };
    });
    const app = createApp(db, config, { taskLauncherTestReader: reader }).app;
    const agent = await loginAgent(app, user.d.email);
    const scope = { userId: user.id, dbId: db.dbId };
    const search = () => agent.post('/api/v1/data/task-launcher-search').set('X-NRCS-Client', 'web').send({scope,query});
    const rows = vi.spyOn(db, 'listCollection');
    try {
      const ok = await search().expect(200);
      expect(ok.body).toEqual({ success: true, scope, query, hits: [hit] });
      expect(ok.headers['cache-control']).toBe('no-store');
      mode = 'unavailable';
      const unavailable = await search().expect(503);
      expect(unavailable.body).toEqual({ success: false, code: 'TASK_LAUNCHER_SEARCH_UNAVAILABLE' });
      expect(unavailable.headers['cache-control']).toBe('no-store');
      mode = 'disagree';
      expect((await search().expect(503)).body).not.toHaveProperty('hits');

      mode = 'hold';
      const stationPending = search().then(response => response);
      await entered.promise;
      const configured = db.getRow('users', user.id)!;
      db.writeRow('users', user.id, { ...configured.d, stationId: 'beirut' }, configured.p, null);
      wait.release();
      const stationDenied = await stationPending;
      expect(stationDenied.status).toBe(503);
      expect(stationDenied.body).not.toHaveProperty('hits');
      db.writeRow('users', user.id, configured.d, configured.p, null);

      entered = gate(); wait = gate();
      const timedPending = search().then(response => response);
      await entered.promise;
      const timed = await timedPending;
      const readsBeforeBusy = reader.mock.calls.length;
      expect(timed.status).toBe(503);
      expect(timed.headers['cache-control']).toBe('no-store');
      expect(timed.body).not.toHaveProperty('hits');
      await search().expect(503);
      expect(reader).toHaveBeenCalledTimes(readsBeforeBusy);
      wait.release();
      // Let the timed-out adapter drain before the next independently held read.
      await new Promise(resolve => setImmediate(resolve));

      entered = gate(); wait = gate();
      const pending = search().then(response => response);
      await entered.promise;
      db.deleteUserSessions(user.id);
      wait.release();
      const denied = await pending;
      expect(denied.status).toBe(503);
      expect(denied.body).not.toHaveProperty('hits');
      expect(rows.mock.calls.some(([collection]) => collection === 'tasks')).toBe(false);
    } finally { rows.mockRestore(); }
  } finally { wait.release(); fixture.close(); }
});
