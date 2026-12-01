import express from 'express';
import supertest from 'supertest';
import { expect, it, vi } from 'vitest';
import { cgCommandAccess } from '../../src/server/cgBridgeContract';
import { cgOrigin } from '../../src/server/cgBridgeHttp';
import { recordCgWork } from '../../src/server/cgWorkLog';
import { cgBridgeRouter } from '../../src/server/cgBridgeRouter';
import { buildAuthContext } from '../../src/server/auth';
import { createTestServer } from '../helpers';

it('classifies sensitive commands from the bridge contract and accepts only public HTTPS origins', () => {
  expect(cgCommandAccess('POST', '/ticker', { action: 'replace' })).toBe('air');
  expect(cgCommandAccess('POST', '/ticker/sets', { action: 'replace' })).toBe('edit');
  expect(cgCommandAccess('POST', '/ticker/sheet', { action: 'apply', target: 'air' })).toBe('air');
  expect(cgCommandAccess('POST', '/urgent/layers/20/exit-timer', { action: 'applyExit' })).toBe('air');
  expect(cgCommandAccess('POST', '/ticker', { action: 'unknown' })).toBeUndefined();
  expect(cgCommandAccess('GET', '/bulletins/123/playback', {})).toBe('read');
  for (const url of ['http://example.org', 'https://127.0.0.1', 'https://[::1]', 'https://bridge.example.net/path', 'https://user@host.example.net']) {
    expect(cgOrigin(url)).toBeUndefined();
  }
  expect(cgOrigin('https://bridge.example.net/')).toBe('https://bridge.example.net');
  expect(cgOrigin('https://bridge.example.net/api/integrations/newsroom/v1')).toBe('https://bridge.example.net');
  expect(cgOrigin('https://bridge.example.net/api/integrations/newsroom/v1/')).toBe('https://bridge.example.net');
  expect(cgOrigin('https://bridge.example.net/api/integrations/newsroom/v1/urgent')).toBeUndefined();
  expect(cgOrigin('https://bridge.example.net/api/integrations/newsroom/v1?token=example')).toBeUndefined();
  expect(cgOrigin('https://127.0.0.1/api/integrations/newsroom/v1')).toBeUndefined();
});

it('keeps tokens server-side, gates playout, audits writes and documents confirmed work once', async () => {
  const fixture = await createTestServer();
  try {
    const token = 'a'.repeat(64);
    const base = '/api/v1/cg/gaza';
    const actor = fixture.db.listCollection('users').find(row => row.d.role === 'SUPER_ADMIN')!.d;
    const employee = fixture.db.listCollection('users').find(row => row.d.role === 'JOURNALIST')!.d;
    const transport = vi.fn(async (_origin: string, _token: string, _route: string, _query: string,
      _body?: Buffer, _type?: string, _expiresAt?: number) => ({
      status: 200, contentType: 'application/json', body: Buffer.from('{"id":"cg-3","name":"موجز","sceneConfirmed":true}'),
    }));
    const audit = vi.fn();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = buildAuthContext(fixture.db, req.get('X-Employee') ? employee : actor, 'cg-test');
      next();
    });
    app.use('/api/v1/cg', cgBridgeRouter(fixture.db, audit, transport));
    const client = supertest(app);
    const config = { url: 'https://bridge.example.net/api/integrations/newsroom/v1', token, allowAir: false, modules: ['urgent', 'bulletins', 'ticker'] };
    await client.put(base + '/settings').set('X-Employee', '1').send(config).expect(403);
    const saved = await client.put(base + '/settings').send(config).expect(200);
    expect(saved.body).toMatchObject({ url: 'https://bridge.example.net', hasToken: true, allowAir: false });
    const { token: _token, ...keepKey } = config;
    await client.put(base + '/settings').send({ ...keepKey }).expect(200);
    await client.put(base + '/settings').send({ ...keepKey, url: 'https://different.example.net/api/integrations/newsroom/v1' }).expect(400);
    expect(JSON.stringify(saved.body)).not.toContain(token);
    await client.post(base + '/urgent/manual').send({ action: 'show', itemId: 'a' }).expect(403);
    expect(transport).not.toHaveBeenCalled();

    await client.put(base + '/settings').send({ ...config, allowAir: true }).expect(200);
    await client.post(base + '/bulletins/editor').send({ action: 'create', name: 'موجز' }).expect(200);
    await client.post(base + '/bulletins/editor').send({ action: 'add', id: 'cg-3' }).expect(200);
    await client.post(base + '/bulletins/editor').send({ action: 'update', id: 'cg-3' }).expect(200);
    await client.post(base + '/ticker').send({ action: 'publish', revision: 'r' }).expect(200);
    await client.post(base + '/urgent/manual').send({ action: 'show', itemId: 'a', review: 'r' }).expect(200);
    const expiresAt = transport.mock.calls.at(-1)?.[6] ?? 0;
    expect(expiresAt - Date.now()).toBeGreaterThan(0);
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(15_000);
    expect(fixture.db.listCollection('workLogCompletions').map(row => row.d.source.kind).sort()).toEqual(['cgBulletin', 'cgDaily', 'cgDaily']);
    expect(fixture.db.listCollection('tasks').filter(row => row.d.cgOrigin)).toHaveLength(3);
    expect(audit).toHaveBeenCalled();
    await client.post(base + '/bulletins/photo?id=cg-3&field=Photo&revision=2')
      .set('Content-Type', 'application/octet-stream').send(Buffer.from([1, 2, 3])).expect(200);
    expect(transport.mock.calls.at(-1)?.[3]).toBe('id=cg-3&field=Photo&revision=2');
    expect(transport.mock.calls.at(-1)?.[4]).toEqual(Buffer.from([1, 2, 3]));

    transport.mockResolvedValueOnce({ status: 401, contentType: 'application/json', body: Buffer.from('{"code":"unauthorized"}') });
    await client.get(base + '/ticker').expect(424);

    transport.mockRejectedValueOnce(new Error('timeout'));
    const timedOut = await client.post(base + '/urgent/manual').send({ action: 'hide', review: 'r' }).expect(502);
    expect(timedOut.body.outcome).toBe('uncertain');
    await client.post(base + '/urgent/manual').send({ action: 'hide', review: 'r' }).expect(409);
    await client.get(base + '/urgent/manual').expect(200);
    await client.post(base + '/urgent/manual').send({ action: 'hide', review: 'r' }).expect(200);
  } finally {
    fixture.close();
  }
});

it('requires distinct confirmed urgents and allows only a scoped manager to approve manual credit', async () => {
  const fixture = await createTestServer();
  try {
    const actor = fixture.db.listCollection('users').find(row => row.d.role === 'JOURNALIST')!.d;
    const employee = { ...actor, departmentId: 'montage', stationId: 'gaza' };
    const manager = fixture.db.listCollection('users').find(row => row.d.role === 'SUPER_ADMIN')!.d;
    const automatic = { mode: 'automatic' as const, urgentThreshold: 5, tickerCounts: false };
    const day = new Date('2026-11-29T12:00:00Z');
    const show = (id: string, confirmed = true) => recordCgWork(fixture.db, employee, 'gaza', '/urgent/manual',
      'show', { itemId: id }, { sceneConfirmed: confirmed }, day, automatic);
    show('not-confirmed', false);
    show('one');
    show('one');
    for (const id of ['two', 'three', 'four']) show(id);
    expect(fixture.db.listCollection('workLogCompletions')).toHaveLength(0);
    expect(fixture.db.listCollection('tasks').find(row => row.d.cgOrigin)?.d.cgEvidence.urgentIds).toHaveLength(4);
    show('five');
    show('six');
    expect(fixture.db.listCollection('workLogCompletions')).toHaveLength(1);

    recordCgWork(fixture.db, employee, 'gaza', '/urgent/manual', 'show',
      { itemId: 'manual' }, { sceneConfirmed: true }, new Date('2026-11-30T12:00:00Z'), { ...automatic, mode: 'manual' });
    recordCgWork(fixture.db, employee, 'gaza', '/urgent/manual', 'show',
      { itemId: 'same-day-second' }, { sceneConfirmed: true }, new Date('2026-11-30T13:00:00Z'), { ...automatic, urgentThreshold: 1 });
    expect(fixture.db.listCollection('workLogCompletions')).toHaveLength(1);
    const reviewNotices = () => fixture.db.listCollection('notifications').map(row => row.d).filter(item =>
      item.userId === actor.id && item.linkUrl === '/work-log');
    expect(reviewNotices()).toEqual([expect.objectContaining({ title: 'إنجازك بانتظار اعتماد القسم' })]);
    const app = express();
    app.use((req, _res, next) => {
      req.auth = buildAuthContext(fixture.db, req.get('X-Employee') ? employee : manager, 'cg-review-test');
      next();
    });
    app.use('/api/v1/cg', cgBridgeRouter(fixture.db, vi.fn()));
    const client = supertest(app);
    const list = await client.get('/api/v1/cg/work-review').expect(200);
    expect(list.body.rows).toEqual([expect.objectContaining({ date: '2026-11-30', urgentCount: 2 })]);
    const approval = '/api/v1/cg/work-review/' + list.body.rows[0].id + '/approve';
    await client.post(approval).set('X-Employee', '1').expect(404);
    await client.post(approval).expect(200);
    await client.post(approval).expect(200);
    expect(reviewNotices()).toHaveLength(2);
    expect(reviewNotices()).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'اعتُمد إنجازك' })]));
    expect(fixture.db.listCollection('workLogCompletions').find(row => row.d.workDate === '2026-11-30')?.d.reviewStatus).toBe('approved');
    expect(fixture.db.listCollection('workLogCompletions').map(row => row.d.workDate).sort()).toEqual(['2026-11-29', '2026-11-30']);
  } finally {
    fixture.close();
  }
});

it('credits a ticker edit once per day and each prepared bulletin once per day', async () => {
  const fixture = await createTestServer();
  try {
    const actor = fixture.db.listCollection('users').find(row => row.d.role === 'JOURNALIST')!.d;
    const now = new Date('2026-11-29T12:00:00Z');
    const next = new Date('2026-11-30T12:00:00Z');
    const bulletin = (id: string, date: Date) => recordCgWork(fixture.db, actor, 'gaza', '/bulletins/editor',
      'update', { id }, { id, name: id }, date);
    recordCgWork(fixture.db, actor, 'gaza', '/ticker', 'start', {}, {}, now);
    expect(fixture.db.listCollection('workLogCompletions')).toHaveLength(0);
    recordCgWork(fixture.db, actor, 'gaza', '/ticker', 'update', {}, {}, now);
    recordCgWork(fixture.db, actor, 'gaza', '/ticker', 'publish', {}, {}, now);
    bulletin('morning', now);
    bulletin('morning', now);
    bulletin('evening', now);
    bulletin('morning', next);
    const logged = fixture.db.listCollection('workLogCompletions').map(row => row.d);
    expect(logged.filter(row => row.source.kind === 'cgDaily')).toHaveLength(1);
    expect(logged.filter(row => row.source.kind === 'cgBulletin').map(row => row.workDate).sort()).toEqual([
      '2026-11-29', '2026-11-29', '2026-11-30',
    ]);
  } finally {
    fixture.close();
  }
});
