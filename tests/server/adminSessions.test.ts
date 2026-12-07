import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const endpoint = '/api/v1/admin/sessions';
const web = { 'X-NRCS-Client': 'web' };

it('requires both directory and audit permission to read session metadata', async () => {
  const server = await createTestServer();
  try {
    await request(server.app).get(endpoint).expect(401);
    const journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
    const person = server.db.getRow('users', 'usr-3')!;
    for (const permission of ['users.view', 'audit.view']) {
      server.db.writeRow('users', person.id, { ...person.d, customPermissions: [permission] }, person.p, null);
      await journalist.get(endpoint).expect(403);
    }
  } finally { server.close(); }
});

it('summarizes signed-in devices and five-minute activity while projecting an audited history', async () => {
  const server = await createTestServer();
  const now = Date.now();
  const secretSessionHash = '4bfc6d3bcd1e35c9694a0a2389c56304b1686204647da1e6c25cbef52f008de8';
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    await loginAgent(server.app, 'admin@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    await editor.post('/api/v1/auth/logout').set(web).expect(200);
    await request(server.app).post('/api/v1/auth/login').set(web).send({
      email: 'editor@akhbar.tv', password: 'deliberately-incorrect',
    }).expect(401);
    vi.setSystemTime(now - 6 * 60_000);
    server.db.createSession(secretSessionHash, 'usr-3', 20 * 60_000, '192.0.2.25', 'private-device-test');
    server.db.createSession('expired-session-test', 'usr-2', 60_000, undefined, undefined);
    vi.useRealTimers();

    const result = await admin.get(endpoint).expect(200).expect('Cache-Control', 'no-store');
    const { data } = result.body;
    expect(data).toMatchObject({ signedInCount: 2, activeNowCount: 1, deviceCount: 3, recentWithinMinutes: 5 });
    expect(data.active.items).toEqual([
      expect.objectContaining({ userId: 'usr-1', devices: 2, activeNow: true, canRevoke: true }),
      expect.objectContaining({ userId: 'usr-3', devices: 1, activeNow: false, canRevoke: true }),
    ]);
    for (const privateValue of [secretSessionHash, '192.0.2.25', 'private-device-test', 'ipAddress', 'tokenHash', 'passwordHash']) {
      expect(result.text).not.toContain(privateValue);
    }
    const recent = (await admin.get(endpoint).query({ recent: '1' }).expect(200)).body.data;
    expect(recent.active.total).toBe(1);
    expect(recent.active.items[0].userId).toBe('usr-1');

    const query = { userId: 'usr-2', historyLimit: 1 };
    const history = (await admin.get(endpoint).query(query).expect(200)).body.data.history;
    expect(history.total).toBeGreaterThanOrEqual(3);
    expect(history.items).toMatchObject([{ userId: 'usr-2', action: 'LOGIN_FAILED' }]);
    const next = (await admin.get(endpoint).query({ ...query, historyOffset: 1 }).expect(200)).body.data.history;
    expect(next.items).toMatchObject([{ userId: 'usr-2', action: 'LOGOUT' }]);
    expect(next.items[0].id).not.toBe(history.items[0].id);
    await admin.get(endpoint).query({ historyLimit: -1 }).expect(400);
  } finally {
    vi.useRealTimers();
    server.close();
  }
});

it('limits a station manager to their own station and keeps protected admin history out of scope', async () => {
  const server = await createTestServer();
  try {
    for (const [id, patch] of [
      ['usr-1', { stationId: 'gaza' }],
      ['usr-8', { stationId: 'gaza' }],
      ['usr-2', { stationId: 'gaza' }],
      ['usr-3', { role: 'GENERAL_MANAGER', stationId: 'gaza', managedStationIds: ['gaza'] }],
      ['usr-5', { stationId: 'beirut' }],
    ] as const) {
      const row = server.db.getRow('users', id)!;
      server.db.writeRow('users', id, { ...row.d, ...patch }, row.p, null);
    }
    await loginAgent(server.app, 'admin@akhbar.tv');
    await loginAgent(server.app, 'director@akhbar.tv');
    await loginAgent(server.app, 'editor@akhbar.tv');
    await loginAgent(server.app, server.db.getRow('users', 'usr-5')!.d.email);
    const manager = await loginAgent(server.app, 'journalist@akhbar.tv');
    const { data } = (await manager.get(endpoint).expect(200)).body;
    expect(data.active.items.map((row: { userId: string }) => row.userId).sort()).toEqual(['usr-2', 'usr-3']);
    expect(data.active.items.every((row: { canRevoke: boolean }) => !row.canRevoke)).toBe(true);
    expect(data.history.items.map((row: { userId: string }) => row.userId)).toEqual(['usr-3', 'usr-2']);
    const outside = (await manager.get(endpoint).query({ userId: 'usr-5' }).expect(200)).body.data;
    expect(outside.active.total).toBe(0);
    expect(outside.history.total).toBe(0);
  } finally { server.close(); }
});

it('keeps account recovery inside the same management scope as session visibility', async () => {
  const server = await createTestServer();
  try {
    for (const [id, patch] of [
      ['usr-3', { role: 'GENERAL_MANAGER', stationId: 'gaza', managedStationIds: ['gaza'], customPermissions: ['users.suspend_delete'] }],
      ['usr-5', { stationId: 'beirut' }],
    ] as const) {
      const row = server.db.getRow('users', id)!;
      server.db.writeRow('users', id, { ...row.d, ...patch }, row.p, null);
    }
    const manager = await loginAgent(server.app, 'journalist@akhbar.tv');
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    await manager.post(endpoint + '/revoke').set(web).send({ userId: 'usr-5' }).expect(403);
    await manager.post('/api/v1/users/usr-5/2fa/reset').set(web).expect(403);
    const protectedUser = server.db.getRow('users', 'usr-5')!;
    server.db.writeRow('users', protectedUser.id, { ...protectedUser.d, deletedAt: new Date().toISOString() }, protectedUser.p, null);
    await admin.post(endpoint + '/revoke').set(web).send({ userId: protectedUser.id }).expect(404);
    await admin.post('/api/v1/users/usr-5/2fa/reset').set(web).expect(404);
  } finally { server.close(); }
});

it('projects only the signed-in editor’s operational audit rows without network addresses', async () => {
  const server = await createTestServer();
  try {
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const entries = [
      { id: 'audit-own', userId: 'usr-2', severity: 'INFO' },
      { id: 'audit-other', userId: 'usr-3', severity: 'INFO' },
      { id: 'audit-security', userId: 'usr-2', severity: 'SECURITY' },
    ];
    for (const entry of entries) {
      server.db.writeRow('auditLogs', entry.id, { ...entry, ipAddress: '192.0.2.42', details: 'سجل تجريبي' }, -110, null);
    }
    const projected = (await editor.get('/api/v1/data').expect(200)).body.collections.auditLogs;
    expect(projected).toContainEqual(expect.objectContaining({ id: 'audit-own' }));
    expect(projected.find((row: { id: string }) => row.id === 'audit-own').d).not.toHaveProperty('ipAddress');
    expect(projected).not.toContainEqual(expect.objectContaining({ id: 'audit-other' }));
    expect(projected).not.toContainEqual(expect.objectContaining({ id: 'audit-security' }));
    const full = (await admin.get('/api/v1/data').expect(200)).body.collections.auditLogs;
    expect(full.find((row: { id: string }) => row.id === 'audit-security').d.ipAddress).toBe('192.0.2.42');
  } finally { server.close(); }
});

it('shares redacted operational station activity only with the supervisory scope', async () => {
  const { app, db, close } = await createTestServer();
  try {
    const profile = db.getRow('users', 'usr-3')!;
    db.writeRow('users', profile.id, { ...profile.d, role: 'GENERAL_MANAGER', stationId: 'gaza', managedStationIds: ['gaza'] }, profile.p, null);
    for (const [id, stationId, severity] of [
      ['audit-in-scope', 'gaza', 'INFO'], ['audit-outside-scope', 'beirut', 'INFO'], ['audit-protected', 'gaza', 'SECURITY'],
    ]) {
      db.writeRow('auditLogs', id, { id, stationId, severity, actionType: 'CREATE', targetEntity: 'TASK',
        targetId: 'private-record-id', userId: 'usr-2', userName: 'Private actor', userRole: 'EDITOR',
        details: 'private-record-title', ipAddress: '192.0.2.30' }, -1000, null);
    }
    const manager = await loginAgent(app, 'journalist@akhbar.tv');
    const projected = (await manager.get('/api/v1/data').expect(200)).body.collections.auditLogs;
    const scoped = projected.find((row: { id: string }) => row.id === 'audit-in-scope');
    expect(scoped.d).toMatchObject({ actionType: 'CREATE', stationId: 'gaza', targetEntity: 'TASK' });
    for (const detail of ['private-record-id', 'Private actor', 'private-record-title', '192.0.2.30']) {
      expect(JSON.stringify(scoped)).not.toContain(detail);
    }
    expect(projected).not.toContainEqual(expect.objectContaining({ id: 'audit-outside-scope' }));
    expect(projected).not.toContainEqual(expect.objectContaining({ id: 'audit-protected' }));
    const scopes = async (role: string, permissions: string[]) => {
      db.writeRow('users', profile.id, { ...profile.d, role, stationId: 'gaza', managedStationIds: ['gaza'], customPermissions: permissions }, profile.p, null);
      return (await manager.get('/api/v1/data').expect(200)).body.collections.auditLogs;
    };
    const revoked = await scopes('GENERAL_MANAGER', ['!audit.view_station']);
    expect(revoked).not.toContainEqual(expect.objectContaining({ id: 'audit-in-scope' }));
    const delegated = await scopes('JOURNALIST', ['audit.view', 'audit.view_station']);
    expect(delegated.find((row: { id: string }) => row.id === 'audit-in-scope')?.d.userId).toBe('');
    expect(delegated).not.toContainEqual(expect.objectContaining({ id: 'audit-outside-scope' }));
    expect(delegated).not.toContainEqual(expect.objectContaining({ id: 'audit-protected' }));
    const full = await scopes('JOURNALIST', ['audit.view', 'audit.view_all']);
    expect(full.find((row: { id: string }) => row.id === 'audit-protected')?.d.ipAddress).toBe('192.0.2.30');
  } finally { close(); }
});
