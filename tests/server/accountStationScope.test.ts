import { afterEach, beforeEach, expect, it } from 'vitest';
import type request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let admin: request.Agent;
let groupManager: request.Agent;
let otherManager: request.Agent;
const scope = ['aqsa', 'aqsa-news', 'aqsa-plus'];
const beyond = ['gaza', 'central-point'];
const task = (stationId: string) => ({ id: `scope-task-${stationId}`, title: stationId, description: '', status: 'TODO', priority: 'MEDIUM', stationId });

beforeEach(async () => {
  server = await createTestServer();
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', 'singleton', {
    ...settings.d,
    stations: [
      { id: 'gaza', name: 'Gaza', isMain: true, linkedIds: [] },
      { id: 'central-point', name: 'Central Point', kind: 'field', parentStationId: 'gaza' },
      { id: 'aqsa', name: 'Aqsa Net', parentStationId: 'gaza', linkedIds: ['central-point'] },
      { id: 'aqsa-news', name: 'Aqsa News', parentStationId: 'aqsa' },
      { id: 'aqsa-plus', name: 'Aqsa Plus', parentStationId: 'aqsa' },
      { id: 'other-desk', name: 'Other Desk', linkedIds: [] },
    ],
  }, settings.p, 'system');
  for (const email of ['producer@akhbar.tv', 'editor@akhbar.tv']) {
    const user = server.db.listCollection('users').find(row => row.d.email === email)!;
    const { departmentId: _departmentId, department: _department, ...profile } = user.d;
    server.db.writeRow('users', user.id, { ...profile, role: 'STATION_MANAGER', stationId: 'aqsa' }, user.p, 'system');
  }
  for (const station of [...scope, ...beyond]) {
    server.db.writeRow('tasks', task(station).id, task(station), 1, 'system');
  }
  const editor = server.db.listCollection('users').find(row => row.d.email === 'editor@akhbar.tv')!;
  for (const [id, stationId] of [['qa-news-staff', 'aqsa-news'], ['qa-plus-staff', 'aqsa-plus'],
    ['qa-main-staff', 'gaza'], ['qa-mid-staff', 'central-point'], ['qa-unassigned-staff', undefined]]) {
    server.db.writeRow('users', id!, { ...editor.d, id, email: `${id}@example.invalid`, stationId, role: 'JOURNALIST',
      departmentId: 'newsroom' }, 50, 'system');
  }
  for (const [id, ownerStationId, ownerId, stepStation] of [['scope-card-plus', 'aqsa-plus', 'qa-plus-staff', 'aqsa-plus'],
    ['scope-card-main', 'gaza', 'qa-main-staff', 'gaza'], ['scope-card-mixed', 'aqsa-plus', 'qa-plus-staff', 'gaza']]) {
    server.db.writeRow('productionCards', id, { id, ownerStationId, ownerId, status: 'OPEN', kind: 'NEWS',
      title: id, steps: [{ id: 'step-01', type: 'edit', status: 'TODO', stationId: stepStation }] }, 1, 'system');
  }
  admin = await loginAgent(server.app, 'admin@akhbar.tv');
  groupManager = await loginAgent(server.app, 'producer@akhbar.tv');
  otherManager = await loginAgent(server.app, 'editor@akhbar.tv');
});
afterEach(() => server?.close());

const snapshot = async (agent: request.Agent) => (await agent.get('/api/v1/data').expect(200)).body;
const readTasks = (data: any) => data.collections.tasks.map((row: { id: string }) => row.id)
  .filter((id: string) => id.startsWith('scope-task-')).sort();
const actor = () => server.db.listCollection('users').find(row => row.d.email === 'producer@akhbar.tv')!;
const update = async <T extends { id: string }>(agent: request.Agent, c: string, d: T, baseV?: number) =>
  (await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
    .send({ ops: [{ c, id: d.id, op: 'upsert', d, baseV }] }).expect(200)).body.results[0];

it('treats CG destinations as a separate admin-only ceiling without changing station or role rights', async () => {
  const before = (await groupManager.get('/api/v1/auth/me').expect(200)).body.permissions;
  const initial = readTasks(await snapshot(groupManager));
  const change = (agent: request.Agent, ids: string[] | null) => {
    const row = actor();
    return update(agent, 'users', { ...row.d, cgAirStationIds: ids }, row.v);
  };
  expect(await change(admin, ['other-desk'])).toMatchObject({ ok:false });
  expect(await change(admin, ['aqsa', 'aqsa'])).toMatchObject({ ok:false });
  expect(await change(admin, ['aqsa'])).toMatchObject({ ok:true });
  expect(actor().d.cgAirStationIds).toEqual(['aqsa']);
  expect(await change(groupManager, null)).toMatchObject({ ok:false, code:'FORBIDDEN' });
  expect(await change(otherManager, ['aqsa-plus'])).toMatchObject({ ok:false });
  expect(await change(admin, [])).toMatchObject({ ok:true });
  expect(actor().d.cgAirStationIds).toEqual([]);
  expect(readTasks(await snapshot(groupManager))).toEqual(initial);
  expect((await groupManager.get('/api/v1/auth/me').expect(200)).body.permissions).toEqual(before);
  expect(await change(admin, null)).toMatchObject({ ok:true });
  expect(actor().d.cgAirStationIds).toBeNull();
});

it('limits only the chosen manager’s live session; unset accounts keep identical reach', async () => {
  const initial = await snapshot(groupManager);
  const initialPermissions = (await groupManager.get('/api/v1/auth/me').expect(200)).body.permissions;
  const allTasks = [...scope, ...beyond].map(station => task(station).id).sort();
  expect(readTasks(initial)).toEqual(allTasks);
  expect(readTasks(await snapshot(otherManager))).toEqual(allTasks);
  const row = actor();
  expect(await update(admin, 'users', { ...row.d, stationScopeIds: scope }, row.v)).toMatchObject({ok: true});
  const changes = await groupManager.get('/api/v1/data/changes').query({ since: initial.rev, access: initial.access }).expect(200);
  expect(changes.body.reset).toBe(true);
  expect(readTasks(await snapshot(groupManager))).toEqual(scope.map(station => task(station).id).sort());
  expect(readTasks(await snapshot(otherManager))).toEqual(allTasks);
  expect((await groupManager.get('/api/v1/auth/me').expect(200)).body.permissions).toEqual(initialPermissions);
  expect(await update(groupManager, 'tasks', { ...task('gaza'), id: 'blocked-management-scope' })).toMatchObject({ok: false, code: 'FORBIDDEN'});
  const allowed = await update(groupManager, 'tasks', { ...task('aqsa-plus'), id: 'allowed-management-scope' });
  expect(allowed.ok, allowed.message).toBe(true);
});

it('rejects scope widening and non-admin edits; reverting to inheritance requires an administrator', async () => {
  let row = actor();
  expect(await update(admin, 'users', { ...row.d, stationScopeIds: scope }, row.v)).toMatchObject({ok: true});
  row = actor();
  expect(await update(admin, 'users', { ...row.d, stationScopeIds: [...scope, 'other-desk'] }, row.v)).toMatchObject({ok: false});
  expect(await update(groupManager, 'users', { ...row.d, stationScopeIds: null }, row.v)).toMatchObject({ok: false, code: 'FORBIDDEN'});
  row = actor();
  expect(await update(admin, 'users', { ...row.d, stationScopeIds: null }, row.v)).toMatchObject({ok: true});
  expect(readTasks(await snapshot(groupManager))).toContain(task('gaza').id);
});


it('filters colleague directory and assignments, excludes mixed cards and denies an out-of-scope report', async () => {
  const row = actor();
  expect(await update(admin, 'users', { ...row.d, stationScopeIds: scope }, row.v)).toMatchObject({ok: true});
  const data = (await snapshot(groupManager)).collections;
  const staff = data.users.map((user: { id: string }) => user.id).filter((id: string) => id.endsWith('-staff')).sort();
  expect(staff).toEqual(['qa-news-staff', 'qa-plus-staff']);
  const cards = data.productionCards.map((card: { id: string }) => card.id).filter((id: string) => id.startsWith('scope-card-'));
  expect(cards).toEqual(['scope-card-plus']);
  const merge = await groupManager.get('/api/v1/cards/scope-card-plus/consolidate').expect(200);
  expect(merge.body.data.candidates).toEqual([]);
  await groupManager.get('/api/v1/cards/scope-card-mixed/consolidate').expect(404);
  const report = (station: string) => groupManager.get('/api/v1/data/operational-task-summary').query({station, from: '2026-12-19', to: '2026-12-19'});
  await report('aqsa-plus').expect(200);
  await report('gaza').expect(404);
  await report('central-point').expect(404);
  await groupManager.get('/api/v1/work-log/recipients/qa-plus-staff').expect(200);
  await groupManager.get('/api/v1/work-log/recipients/qa-main-staff').expect(404);
  await groupManager.get('/api/v1/work-log/recipients/qa-unassigned-staff').expect(404);


  const ownedTask = { ...task('aqsa-news'), id: 'scope-assigned', assigneeId: 'qa-news-staff' };
  expect(await update(groupManager, 'tasks', ownedTask)).toMatchObject({ok: true});
  for (const recipient of ['qa-unassigned-staff', 'qa-main-staff', 'qa-mid-staff']) {
    expect(await update(groupManager, 'tasks', { ...ownedTask, id: `try-${recipient}`, assigneeId: recipient })).toMatchObject({ok: false, code: 'FORBIDDEN'});
  }
  const old = await snapshot(groupManager);
  const moved = server.db.getRow('tasks', ownedTask.id)!;
  expect(await update(admin, 'tasks', { ...moved.d, stationId: 'gaza', assigneeId: 'qa-main-staff' }, moved.v)).toMatchObject({ok: true});
  const changes = await groupManager.get('/api/v1/data/changes').query({ since: old.rev, access: old.access }).expect(200);
  expect(changes.body.reset).toBe(true);
  expect((await snapshot(groupManager)).collections.tasks.some((task: {id: string}) => task.id === ownedTask.id)).toBe(false);
});
