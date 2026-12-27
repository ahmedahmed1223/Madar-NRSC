import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Agent } from 'supertest';
import { departmentsOf } from '../../src/shared/departments';
import { currentShift } from '../../src/shared/roster';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
const sync = async (agent: Agent, input: Record<string, unknown> & { id: string }, baseV?: number) => {
  const result = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
    ops: [{ c: 'requests', op: 'upsert', id: input.id, d: input, baseV }],
  });
  return result.body.results[0];
};
const member = (id: string, changes: object) => {
  const row = server.db.getRow('users', id)!;
  server.db.writeRow('users', id, { ...row.d, ...changes }, row.v, null);
};
const local = 'beirut-post-prod';
const other = 'gaza-post-prod';
const noticeUsers = (id: string) => server.db.listCollection('notifications')
  .filter(row => row.d.linkUrl === '/requests/' + id)
  .map(row => row.d.userId).sort();
const request = (id: string) => ({ id, type: 'MONTAGE', stationId: 'beirut', title: 'طلب مونتاج من الميدان' });

beforeAll(async () => {
  server = await createTestServer();
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', 'singleton', {
    ...settings.d,
    defaultTimezone: 'UTC',
    stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] }],
    departments: [
      ...departmentsOf(settings.d),
      { id: 'branch', name: 'التنفيذ', stationIds: ['beirut'] },
      { id: local, name: 'فريق المونتاج', parentId: 'branch', requestDeskId: 'montage' },
      { id: other, name: 'فريق المونتاج', stationIds: ['gaza'], workLogType: 'montage' },
    ],
  }, settings.v, null);
  member('usr-3', { stationId: 'beirut' });
  for (const id of ['usr-6', 'usr-7', 'usr-10']) member(id, { stationId: 'beirut', departmentId: local, role: 'MEDIA' });
  member('usr-2', { stationId: 'gaza', departmentId: other, role: 'MEDIA' });
  member('usr-4', { stationId: 'beirut', departmentId: local, isActive: false });
  member('usr-5', { stationId: 'beirut', departmentId: local, stationScopeIds: [] });
  member('usr-9', { stationId: 'beirut', departmentId: local, role: 'VIEWER' });
});
afterAll(() => server.close());

describe('request routing to a local execution desk', () => {
  it('routes the old built-in id to all three eligible local colleagues, and routes a named request to only its recipient', async () => {
    const sender = await loginAgent(server.app, 'journalist@akhbar.tv');
    const handler = await loginAgent(server.app, 'media@akhbar.tv');
    const colleague = await loginAgent(server.app, 'reporter@akhbar.tv');
    const queue = request('local-queue');
    expect(await sync(sender, { ...queue, departmentId: 'montage' })).toMatchObject({ ok: true });
    expect(server.db.getRow('requests', queue.id)?.d.departmentId).toBe(local);
    expect(noticeUsers(queue.id)).toEqual(['usr-10', 'usr-6', 'usr-7']);
    const trainee = await loginAgent(server.app, 'trainee@akhbar.tv');
    expect((await trainee.get('/api/v1/data')).body.collections.requests.some((entry: { id: string }) => entry.id === queue.id)).toBe(false);
    const queued = server.db.getRow('requests', queue.id)!;
    expect((await sync(trainee, { ...queued.d, status: 'ACCEPTED' }, queued.v)).ok).toBe(false);
    const direct = request('local-direct');
    expect(await sync(sender, { ...direct, departmentId: local, addressedToId: 'usr-7' })).toMatchObject({ ok: true });
    expect(noticeUsers(direct.id)).toEqual(['usr-7']);
    const row = server.db.getRow('requests', direct.id)!;
    const ids = (await colleague.get('/api/v1/data')).body.collections.requests.map((entry: { id: string }) => entry.id);
    expect(ids).toContain(queue.id);
    expect(ids).not.toContain(direct.id);
    expect((await sync(colleague, { ...row.d, status: 'ACCEPTED' }, row.v)).ok).toBe(false);
    expect((await sync(handler, { ...row.d, status: 'ACCEPTED' }, row.v)).ok).toBe(true);
    expect(server.db.getRow('requests', direct.id)?.d).toMatchObject({ departmentId: local, assigneeId: 'usr-7' });
  });
  it('denies forged, inactive, restricted, and out-of-scope destinations without notifications', async () => {
    const sender = await loginAgent(server.app, 'journalist@akhbar.tv');
    const denied = [
      { departmentId: other },
      { departmentId: local, addressedToId: 'usr-2' },
      { departmentId: local, addressedToId: 'usr-4' },
      { departmentId: local, addressedToId: 'usr-5' },
      { departmentId: local, addressedToId: 'usr-9' },
      { stationId: 'gaza', departmentId: other, addressedToId: 'usr-2' },
    ];
    for (const [i, patch] of denied.entries()) {
      const bad = { ...request('bad-destination-' + i), ...patch };
      expect((await sync(sender, bad)).ok).toBe(false);
      expect(server.db.getRow('requests', bad.id)).toBeNull();
      expect(noticeUsers(bad.id)).toHaveLength(0);
    }
  });
  it('falls back when the scheduled account lacks access, and prefers eligible on-duty staff', async () => {
    const sender = await loginAgent(server.app, 'journalist@akhbar.tv');
    const schedule = (userId: string) => {
      const id = 'shift-' + userId;
      server.db.writeRow('roster', id, { id, userId, userName: userId, departmentId: local, ...currentShift(new Date(), 'UTC') }, 0, null);
    };
    schedule('usr-9');
    expect((await sync(sender, request('stale-duty'))).ok).toBe(true);
    expect(noticeUsers('stale-duty')).toEqual(['usr-10', 'usr-6', 'usr-7']);
    schedule('usr-7');
    expect((await sync(sender, request('actual-duty'))).ok).toBe(true);
    expect(noticeUsers('actual-duty')).toEqual(['usr-7']);
  });
  it('keeps an unaddressed request inside the execution station while allowing explicit multi-station supervision', async () => {
    const settings = server.db.getRow('settings', 'singleton')!;
    const changed = ['usr-2', 'usr-7', 'usr-8'].map(id => server.db.getRow('users', id)!);
    try {
      server.db.writeRow('settings', 'singleton', { ...settings.d, stations: [
        { id: 'gaza', name: 'غزة', linkedIds: ['beirut'] }, { id: 'beirut', name: 'بيروت', linkedIds: ['gaza'] },
      ] }, settings.v, null);
      member('usr-2', { stationId: 'gaza', departmentId: 'audio', role: 'MEDIA' });
      member('usr-7', { stationId: 'beirut', departmentId: 'audio', role: 'MEDIA' });
      member('usr-8', { stationId: 'gaza', managedStationIds: ['beirut'], role: 'GENERAL_MANAGER' });
      const sender = await loginAgent(server.app, 'journalist@akhbar.tv');
      const away = await loginAgent(server.app, 'editor@akhbar.tv');
      const localUser = await loginAgent(server.app, 'media@akhbar.tv');
      const supervisor = await loginAgent(server.app, 'director@akhbar.tv');
      const queue = { ...request('shared-desk-local-queue'), type: 'AUDIO' };
      expect(await sync(sender, queue)).toMatchObject({ ok: true });
      expect(noticeUsers(queue.id)).toEqual(['usr-7']);
      const visible = async (agent: Agent) => (await agent.get('/api/v1/data')).body.collections.requests
        .some((row: { id: string }) => row.id === queue.id);
      expect(await visible(away)).toBe(false);
      expect(await visible(localUser)).toBe(true);
      expect(await visible(supervisor)).toBe(true);
      const before = server.db.getRow('requests', queue.id)!;
      const accept = { ...before.d, status: 'ACCEPTED' };
      expect((await sync(away, accept, before.v)).ok).toBe(false);
      expect(server.db.getRow('requests', queue.id)?.v).toBe(before.v);
      expect((await sync(localUser, accept, before.v)).ok).toBe(true);
      expect(server.db.getRow('requests', queue.id)?.d.assigneeId).toBe('usr-7');
    } finally {
      for (const row of changed) server.db.writeRow('users', row.id, row.d, server.db.getRow('users', row.id)!.v, null);
      server.db.writeRow('settings', 'singleton', settings.d, server.db.getRow('settings', 'singleton')!.v, null);
    }
  });
});
