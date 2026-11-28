import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import type { Station } from '../../src/shared/stations';

const H = { 'X-NRCS-Client': 'web' };
const stations: Station[] = [
  { id: 'gaza', name: 'غزة', isMain: true },
  { id: 'beirut', name: 'بيروت', linkedIds: [] },
  { id: 'istanbul', name: 'إسطنبول', linkedIds: [] },
  { id: 'bureau-test', name: 'مكتب التغطية', parentStationId: 'beirut' },
  { id: 'field-test', name: 'النقطة الميدانية', parentStationId: 'bureau-test', kind: 'field' },
];

it('moves a branch without changing station IDs, recomputes scoped reports, and invalidates the old projection', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const saveStations = async (next: Station[]) => {
      const row = server.db.getRow('settings', 'singleton')!;
      const response = await admin.post('/api/v1/data/sync').set(H).send({
        ops: [{ c: 'settings', op: 'upsert', id: row.id, baseV: row.v, d: { ...row.d, stations: next } }],
      });
      expect(response.status).toBe(200);
      return response.body.results[0];
    };
    expect(await saveStations(stations)).toMatchObject({ ok: true });
    const setStation = (email: string, stationId: string, role?: string) => {
      const user = server.db.getRow('users', server.db.getCredentialsByEmail(email)!.userId)!;
      server.db.writeRow('users', user.id, { ...user.d, stationId, ...(role ? { role, customRoleId: undefined } : {}) }, user.p, null);
      return user.id;
    };
    setStation('editor@akhbar.tv', 'beirut', 'STATION_MANAGER');
    setStation('journalist@akhbar.tv', 'istanbul', 'STATION_MANAGER');
    const authorId = setStation('reporter@akhbar.tv', 'field-test');
    const timestamp = new Date().toISOString();
    server.db.writeRow('news', 'station-field-news', {
      id: 'station-field-news', title: 'خبر النقطة', categoryId: 'station-field-fixture', authorId,
      status: 'PUBLISHED', createdAt: timestamp, updatedAt: timestamp,
    }, 0, null);

    const beirut = await loginAgent(server.app, 'editor@akhbar.tv');
    const istanbul = await loginAgent(server.app, 'journalist@akhbar.tv');
    const reporter = await loginAgent(server.app, 'reporter@akhbar.tv');
    const assign = async (agent: typeof beirut, id: string) => {
      const response = await agent.post('/api/v1/data/sync').set(H).send({
        ops: [{ c: 'tasks', op: 'upsert', id, d: { id, title: 'تكليف ميداني', assigneeId: authorId, priority: 'NORMAL', status: 'TODO' } }],
      });
      expect(response.status).toBe(200);
      return response.body.results[0];
    };
    const newsReport = (agent: typeof beirut, station: string) =>
      agent.get('/api/v1/reports/news').query({ category: 'station-field-fixture', station });
    const beirutBranch = await newsReport(beirut, 'subtree:beirut');
    expect(beirutBranch.status).toBe(200);
    expect(beirutBranch.body.data.byStation['field-test']).toMatchObject({ total: 1 });
    expect((await newsReport(beirut, 'field-test')).body.data.totals.total).toBe(1);
    expect((await newsReport(istanbul, 'subtree:beirut')).body.data.totals.total).toBe(0);
    expect((await reporter.get('/api/v1/auth/me')).body.user.stationId).toBe('field-test');
    expect(await assign(beirut, 'task-station-before')).toMatchObject({ ok: true });
    expect(await assign(istanbul, 'task-station-denied')).toMatchObject({ ok: false });
    expect((await reporter.post('/api/v1/admin/stations/beirut/remove').set(H).send({})).status).toBe(403);
    expect((await admin.post('/api/v1/admin/stations/beirut/remove').set(H).send({ replacementId: 'gaza' })).status).toBe(409);

    const before = (await beirut.get('/api/v1/data')).body;
    const cycle = stations.map(station => station.id === 'beirut' ? { ...station, parentStationId: 'bureau-test' } : station);
    expect(await saveStations(cycle)).toMatchObject({ ok: false });
    const moved = stations.map(station => station.id === 'bureau-test' ? { ...station, parentStationId: 'istanbul' } : station);
    expect(await saveStations(moved)).toMatchObject({ ok: true });
    const changes = await beirut.get('/api/v1/data/changes').query({ since: before.rev, access: before.access });
    expect(changes.body.reset).toBe(true);
    expect((await newsReport(beirut, 'field-test')).body.data.totals.total).toBe(0);
    expect((await newsReport(istanbul, 'subtree:istanbul')).body.data.byStation['field-test']).toMatchObject({ total: 1 });
    expect(await assign(beirut, 'task-station-old-scope')).toMatchObject({ ok: false });
    expect(await assign(istanbul, 'task-station-new-scope')).toMatchObject({ ok: true });
    expect((await reporter.get('/api/v1/auth/me')).body.user.stationId).toBe('field-test');
    expect(server.db.getRow('news', 'station-field-news')?.d.authorId).toBe(authorId);
    expect(server.db.getRow('tasks', 'task-station-before')?.d.assigneeId).toBe(authorId);
    expect(server.db.listCollection('auditLogs').map(row => row.d.details)).toContainEqual(expect.stringMatching(/تبعية.*مكتب التغطية.*بيروت.*إسطنبول/));
  } finally {
    server.close();
  }
});
