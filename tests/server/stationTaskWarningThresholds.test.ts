import request from 'supertest';
import { expect, it } from 'vitest';
import { evaluateStationTaskWarnings } from '../../src/shared/taskReportThresholds';
import { createTestServer, loginAgent } from '../helpers';

const endpoint = '/api/v1/operational-task-warnings/';
const summary = '/api/v1/data/operational-task-summary';
const headers = { 'X-NRCS-Client': 'web' };

it('evaluates measured breaches, withholds capacity on incomplete scopes and rejects date-only cutoff inference', () => {
  const asOf = '2026-12-10T10:30:00Z';
  const tasks = [
    { status: 'TODO', dueDate: '2026-12-10T10:00:00+00:00' },
    { status: 'IN_PROGRESS', dueDate: '2026-12-09' },
    { status: 'DONE', dueDate: '2026-12-08T10:00:00Z' },
  ] as const;
  expect(evaluateStationTaskWarnings(tasks, asOf, { overdueMinutes: 30, maxOpenTasks: 1 }, true)).toEqual({
    deadline: { status: 'breached', verifiedBreaches: 1, unknownCutoffs: 1 },
    capacity: { status: 'breached', openTasks: 2 },
  });
  expect(evaluateStationTaskWarnings(tasks.slice(1), asOf, { overdueMinutes: 30, maxOpenTasks: 1 }, false)).toEqual({
    deadline: { status: 'insufficient', verifiedBreaches: 0, unknownCutoffs: 1 },
    capacity: { status: 'insufficient', openTasks: null },
  });
  expect(evaluateStationTaskWarnings([{ status: 'legacy-unknown' }], asOf, { overdueMinutes: 30, maxOpenTasks: 1 }, true)).toEqual({
    deadline: { status: 'insufficient', verifiedBreaches: 0, unknownCutoffs: 0 },
    capacity: { status: 'insufficient', openTasks: null },
  });
  expect(evaluateStationTaskWarnings(tasks, asOf, {}, true)).toMatchObject({
    deadline: { status: 'unconfigured' }, capacity: { status: 'unconfigured' },
  });
});

it('allows scoped managers to configure only their station at the current revision and reports documented indicators', async () => {
  const server = await createTestServer();
  try {
    const { db } = server;
    const primary = 'fixture-alpha';
    const other = 'fixture-beta';
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stations: [
      { id: primary, name: 'محطة تجريبية', linkedIds: [other] },
      { id: other, name: 'محطة شريكة', linkedIds: [] },
    ] }, settings.p, null);
    const manager = db.getRow('users', 'usr-4')!;
    db.writeRow('users', manager.id, { ...manager.d, role: 'STATION_MANAGER', stationId: primary }, manager.p, null);
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const operator = await loginAgent(server.app, manager.d.email);
    const reader = await loginAgent(server.app, 'editor@akhbar.tv');
    const version = db.getRow('settings', 'singleton')!.v;
    const thresholds = {
      overdueMinutes: 30, maxOpenTasks: 1,
      forecastIncomingMin: 10, forecastCompletedMin: 10, forecastActiveDaysMin: 3,
    };
    const change = { expectedVersion: version, thresholds };

    await request(server.app).put(endpoint + primary).set(headers).send(change).expect(401);
    await reader.put(endpoint + primary).set(headers).send(change).expect(403);
    await operator.put(endpoint + other).set(headers).send(change).expect(403);
    await operator.put(endpoint + primary).set(headers).send({ ...change, thresholds: { maxOpenTasks: 0 } }).expect(400);
    await operator.put(endpoint + primary).set(headers).send({ ...change, thresholds: { forecastIncomingMin: 9 } }).expect(400);
    await operator.put(endpoint + primary).set(headers).send({ ...change, thresholds: { forecastCompletedMin: 5001 } }).expect(400);
    await operator.put(endpoint + primary).set(headers).send({ ...change, thresholds: { forecastActiveDaysMin: 2 } }).expect(400);
    const saved = await operator.put(endpoint + primary).set(headers).send(change).expect(200);
    expect(saved.body.data).toMatchObject({ thresholds, version: version + 1 });
    const bootstrap = await operator.get('/api/v1/data').expect(200);
    expect(bootstrap.body.collections.settings[0].d.stations.find((row: { id: string }) => row.id === primary).taskWarnings).toBeUndefined();
    await admin.put(endpoint + primary).set(headers).send({ ...change, thresholds: {} }).expect(409);

    for (const [i, dueDate] of ['2000-01-01T10:00:00Z', '2000-01-01'].entries()) {
      const id = 'fixture-c06-' + i;
      db.writeRow('tasks', id, { id, title: id, stationId: primary, status: 'TODO', priority: 'NORMAL', dueDate }, i, null);
    }
    const otherTask = 'fixture-other-task';
    db.writeRow('tasks', otherTask, { id: otherTask, title: otherTask, stationId: other, status: 'TODO', priority: 'NORMAL', dueDate: '2000-01-01T10:00:00Z' }, 4, null);
    const before = db.listCollection('tasks');
    const report = await admin.get(summary).query({ station: primary, from: '2026-12-01', to: '2026-12-07' }).expect(200);
    expect(report.body.data.stationWarnings).toMatchObject({
      thresholds, version: version + 1, canEdit: true,
      deadline: { status: 'breached', verifiedBreaches: 1, unknownCutoffs: 1 },
      capacity: { status: 'breached', openTasks: 2 }, forecast: {
        status: 'insufficient', reason: 'closed-four-week-window-required',
        minimumSample: { incomingTasks: 10, completedTasks: 10, activeDays: 3 },
      },
    });
    expect(report.text).not.toContain(otherTask);
    expect(db.listCollection('tasks')).toEqual(before);
    const audit = db.listCollection('auditLogs').find(row => row.d.actionType === 'TASK_REPORT_THRESHOLDS_UPDATED');
    expect(audit?.d).toMatchObject({ targetId: primary, userId: manager.id });
  } finally { server.close(); }
});
