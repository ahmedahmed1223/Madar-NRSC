import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app';
import { createTestServer, loginAgent } from '../helpers';

const endpoint = '/api/v1/data/task-launcher-search';
const header = { 'X-NRCS-Client': 'web' };

it('keeps the typed route unchanged by default and refuses selected test reads without falling back', async () => {
  const fixture = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  const { app, db, config } = fixture;
  try {
    const actor = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: {}, stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }] }, settings.p, null);
    db.writeRow('users', actor.id, {
      ...actor.d, isActive: true, stationId: 'gaza', customPermissions: ['work.assigned_only', 'tasks.view', '!tasks.create_assign'],
    }, actor.p, null);
    const id = 'g03-route-test-only-task';
    const title = 'تجربة مسار البحث المعزول';
    db.writeRow('tasks', id, { id, title, status: 'TODO', assigneeId: actor.id }, -20, null);
    const scope = { userId: actor.id, dbId: db.dbId };
    const search = (agent: Awaited<ReturnType<typeof loginAgent>>, scopeEcho = scope) =>
      agent.post(endpoint).set(header).send({ scope: scopeEcho, query: title });
    const ordinary = await loginAgent(app, actor.d.email);
    const original = (await search(ordinary).expect(200)).body;
    expect(original.hits.map((hit: { id: string }) => hit.id)).toContain(id);

    const reader = vi.fn<() => Promise<void>>().mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('fixture-private-failure'));
    const tested = createApp(db, config, { taskLauncherTestReader: reader }).app;
    const employee = await loginAgent(tested, actor.d.email);
    const administrator = await loginAgent(tested, 'admin@akhbar.tv');
    const adminId = (await administrator.get('/api/v1/auth/me').expect(200)).body.user.id;
    await search(employee, { ...scope, dbId: 'wrong-db' }).expect(409);
    await search(administrator, { ...scope, userId: adminId }).expect(200);
    expect(reader).not.toHaveBeenCalled();

    const materialized = vi.spyOn(db, 'listCollection');
    try {
      for (let n = 0; n < 2; n++) {
        const result = await search(employee).expect(503);
        expect(result.headers['cache-control']).toBe('no-store');
        expect(result.body).toEqual({ success: false, code: 'TASK_LAUNCHER_SEARCH_UNAVAILABLE' });
      }
      expect(materialized.mock.calls.some(([collection]) => collection === 'tasks')).toBe(false);
      expect(reader).toHaveBeenCalledTimes(2);
    } finally { materialized.mockRestore(); }

    const nonTest = createApp(db, { ...config, isTest: false }, { taskLauncherTestReader: reader }).app;
    const outside = await loginAgent(nonTest, actor.d.email);
    expect((await search(outside).expect(200)).body).toEqual(original);
    expect(reader).toHaveBeenCalledTimes(2);
  } finally { fixture.close(); }
});
