import express from 'express';
import supertest from 'supertest';
import { expect, it, vi } from 'vitest';
import { cgCommandAccess } from '../../src/server/cgBridgeContract';
import { cgOperatorLabel, cgOrigin } from '../../src/server/cgBridgeHttp';
import { recordCgWork } from '../../src/server/cgWorkLog';
import { cgBridgeRouter } from '../../src/server/cgBridgeRouter';
import { buildAuthContext, requireAuth, SESSION_COOKIE, sessionIdFromToken, sessionMiddleware } from '../../src/server/auth';
import { createTestServer, loginAgent } from '../helpers';

it('classifies sensitive commands from the bridge contract and accepts only public HTTPS origins', () => {
  expect(cgCommandAccess('POST', '/ticker', { action: 'replace' })).toBe('air');
  for (const route of ['/urgent', '/bulletins/editor', '/ticker', '/bulletins/photo-row/insert']) {
    expect(cgCommandAccess('POST', route, { action: 'insert' })).toBe('edit');
  }
  expect(cgCommandAccess('POST', '/ticker/sets', { action: 'replace' })).toBe('edit');
  expect(cgCommandAccess('POST', '/ticker/sheet', { action: 'apply', target: 'air' })).toBe('air');
  expect(cgCommandAccess('POST', '/urgent/layers/20/exit-timer', { action: 'applyExit' })).toBe('air');
  expect(cgCommandAccess('GET', '/urgent/on-air', {})).toBe('read');
  expect(cgCommandAccess('POST', '/urgent/layers/20/text', { action: 'inspect' })).toBe('edit');
  expect(cgCommandAccess('POST', '/urgent/layers/20/text', { action: 'apply' })).toBe('air');
  expect(cgCommandAccess('POST', '/urgent/layers/20/removal', { action: 'apply', operation: 'exit' })).toBe('air');
  expect(cgCommandAccess('POST', '/urgent/layers/20/removal', { action: 'apply', operation: 'stop' })).toBeUndefined();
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

it('labels the Madar operator in Telegram notices without exceeding the bridge name limit', () => {
  expect(cgOperatorLabel('  سلمى\n\u200fحمد  ')).toBe('سلمى حمد · مدار');
  expect(cgOperatorLabel(' \n ')).toBeUndefined();
  expect(cgOperatorLabel(undefined)).toBeUndefined();
  const max = 100 - ' · مدار'.length;
  expect(cgOperatorLabel('س'.repeat(110))).toHaveLength(100);
  const prefix = 'س'.repeat(max - 1);
  expect(cgOperatorLabel(prefix + '📺')).toBe(prefix + ' · مدار');
});

it('keeps tokens server-side, gates playout, audits writes and documents confirmed work once', async () => {
  const fixture = await createTestServer();
  try {
    const token = 'a'.repeat(64);
    const base = '/api/v1/cg/gaza';
    const actor = fixture.db.listCollection('users').find(row => row.d.role === 'SUPER_ADMIN')!.d;
    const employee = fixture.db.listCollection('users').find(row => row.d.role === 'JOURNALIST')!.d;
    const transport = vi.fn<typeof import('../../src/server/cgBridgeHttp').cgRequest>().mockResolvedValue({
      status: 200, contentType: 'application/json', body: Buffer.from('{"id":"cg-3","name":"موجز","sceneConfirmed":true}'),
    });
    const audit = vi.fn();
    const app = express();
    app.use(express.json());
    for (const user of [actor, employee]) fixture.db.createSession('cg-test-' + user.id, user.id, 3600000, undefined, undefined);
    app.use((req, _res, next) => {
      const user = req.get('X-Employee') ? employee : actor;
      req.auth = buildAuthContext(fixture.db, user, 'cg-test-' + user.id);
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
    const proposed = { ...config, url: 'https://trial.example.net' };
    await client.post(base + '/test-proposed').send({ ...proposed, token: undefined }).expect(400);
    expect(transport).not.toHaveBeenCalled();
    transport.mockRejectedValueOnce(new Error('offline'));
    await client.post(base + '/test-proposed').send({ ...proposed, token: 'b'.repeat(64) }).expect(502);
    expect(transport.mock.calls[0].slice(0, 5)).toEqual([proposed.url, 'b'.repeat(64), '/urgent', '', undefined]);
    await client.post(base + '/test').expect(200);
    expect(transport.mock.calls[1].slice(0, 5)).toEqual(['https://bridge.example.net', token, '/urgent', '', undefined]);
    transport.mockClear();
    await client.post(base + '/bulletins/editor').send({ action: 'create', name: 'موجز' }).expect(200);
    await client.post(base + '/bulletins/editor').send({ action: 'add', id: 'cg-3' }).expect(200);
    await client.post(base + '/bulletins/editor').send({ action: 'update', id: 'cg-3' }).expect(200);
    await client.post(base + '/ticker').send({ action: 'publish', revision: 'r' }).expect(200);
    await client.post(base + '/urgent/manual').set('X-Newsroom-Operator-Name', 'forged')
      .send({ action: 'show', itemId: 'a', review: 'r' }).expect(200);
    expect(transport.mock.calls.at(-1)?.[7]).toMatchObject({ operatorDisplayName: actor.fullName + ' · مدار' });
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
    await client.get(base + '/urgent/manual').set('X-Newsroom-Operator-Name', 'forged').expect(200);
    expect(transport.mock.calls.at(-1)?.[7]).not.toHaveProperty('operatorDisplayName');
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
    app.use(express.json());
    for (const user of [manager, employee]) fixture.db.createSession('cg-review-test-' + user.id, user.id, 3600000, undefined, undefined);
    app.use((req, _res, next) => {
      const user = req.get('X-Employee') ? employee : manager;
      req.auth = buildAuthContext(fixture.db, user, 'cg-review-test-' + user.id);
      next();
    });
    app.use('/api/v1/cg', cgBridgeRouter(fixture.db, vi.fn()));
    const client = supertest(app);
    const list = await client.get('/api/v1/cg/work-review').expect(200);
    expect(list.body.rows).toEqual([expect.objectContaining({ date: '2026-11-30', urgentCount: 2 })]);
    const approval = '/api/v1/cg/work-review/' + list.body.rows[0].id + '/approve';
    const approvalInput = { version: list.body.rows[0].version };
    await client.post(approval).set('X-Employee', '1').send(approvalInput).expect(404);
    await client.post(approval).send(approvalInput).expect(200);
    await client.post(approval).send(approvalInput).expect(409);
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

it('uses linked station identities and isolates capture files and uncertain air commands', async () => {
  const fixture = await createTestServer();
  try {
    const token = 'b'.repeat(64);
    const base = '/api/v1/cg/gaza';
    const actor = fixture.db.listCollection('users').find(row => row.d.role === 'SUPER_ADMIN')!.d;
    const other = { ...actor, id: 'operator-2' };
    const captureId = 'befc01ac42304baca04ef83ad9114c84';
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);
    const reply = (body: unknown, status = 200) => ({
      status, contentType: 'application/json', body: Buffer.from(JSON.stringify(body)),
    });
    const transport = vi.fn(async (_origin: string, _token: string, route: string, _query: string,
      _body?: Buffer, _type?: string, _expiresAt?: number, options?: { subject?: string; method?: string }) => {
      if (route === '/identity') return reply({ subject: options?.subject, username: 'editor', permissions: { capture: true } });
      if (route === '/output/captures') return reply({ id: captureId, state: 'pending' });
      if (route === '/output/captures/' + captureId + '/file') {
        return options?.subject === 'madar:' + actor.id
          ? { status: 200, contentType: 'image/jpeg', body: jpeg }
          : reply({ code: 'capture_not_found' }, 404);
      }
      return reply({ ok: true });
    });
    const audit = vi.fn();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const auth = buildAuthContext(fixture.db, req.get('X-Other') ? other : actor, 'cg-test');
      if (req.get('X-No-Capture')) {
        const can = auth.can;
        auth.can = (...args: Parameters<typeof can>) => args[0] !== 'cg.capture' && can(...args);
      }
      req.auth = auth;
      next();
    });
    app.use('/api/v1/cg', cgBridgeRouter(fixture.db, audit, transport));
    const client = supertest(app);
    const config = { url: 'https://bridge.example.net', token, allowAir: true, modules: ['urgent'], captureEnabled: true };
    await client.put(base + '/settings').send(config).expect(200);
    await client.get(base + '/identity').expect(409);
    const service = await client.post(base + '/output/captures').expect(200);
    expect(service.body).toMatchObject({ id: captureId, captureReceipt: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(transport.mock.calls.at(-1)?.[7]).toEqual({ subject: undefined, method: 'POST' });
    const serviceStatus = base + '/output/captures/' + captureId;
    await client.get(serviceStatus).expect(404);
    await client.get(serviceStatus + '/file').set('X-Other', 'yes').set('X-NRCS-Capture', service.body.captureReceipt).expect(404);
    expect(transport).toHaveBeenCalledTimes(1);
    transport.mockResolvedValueOnce(reply({ id: captureId, state: 'ready' }));
    await client.get(serviceStatus).set('X-NRCS-Capture', service.body.captureReceipt).expect(200);
    transport.mockResolvedValueOnce({ status: 200, contentType: 'image/jpeg', body: jpeg });
    await client.get(serviceStatus + '/file').set('X-NRCS-Capture', service.body.captureReceipt).expect(200);
    await client.put(base + '/settings').send({ ...config, captureEnabled: false }).expect(200);
    await client.post(base + '/output/captures').expect(403);

    const saved = await client.put(base + '/settings').send({ ...config, identityMode: 'linked' }).expect(200);
    expect(saved.body).toMatchObject({ identityMode: 'linked', captureEnabled: true });
    const index = await client.get('/api/v1/cg').expect(200);
    expect(index.body).toMatchObject({ canCapture: true, externalSubject: 'madar:' + actor.id });
    expect(index.body.stations).toContainEqual(expect.objectContaining({ id: 'gaza', identityMode: 'linked', captureEnabled: true }));
    const identity = await client.get(base + '/identity').set('X-Newsroom-Subject', 'spoof').expect(200);
    expect(identity.body.subject).toBe(index.body.externalSubject);
    transport.mockResolvedValueOnce(reply({}, 401));
    const deniedIdentity = await client.get(base + '/identity').expect(424);
    expect(deniedIdentity.body.code).toBe('cg_identity_unavailable');
    transport.mockResolvedValueOnce(reply({ subject: null, username: 'service-account' }));
    await client.get(base + '/identity').expect(424);
    await client.post(base + '/test').expect(200);
    expect(transport.mock.calls.at(-1)).toEqual(expect.arrayContaining(['/identity', expect.objectContaining({ subject: index.body.externalSubject })]));

    await client.post(base + '/output/captures').set('X-No-Capture', 'yes').expect(403);
    await client.post('/api/v1/cg/unassigned/output/captures').expect(403);
    await client.get(base + '/output/captures/bad/file').expect(404);
    const creation = await client.post(base + '/output/captures').send({ kind: 'video' }).expect(200);
    expect(creation.body.id).toBe(captureId);
    expect(transport.mock.calls.at(-1)?.slice(3)).toEqual(['', undefined, undefined, undefined,
      { subject: index.body.externalSubject, method: 'POST' }]);
    await client.get(base + '/output/captures/' + captureId).expect(200);
    transport.mockResolvedValueOnce(reply({ code: 'capture_no_source' }, 503));
    const unavailable = await client.post(base + '/output/captures').expect(502);
    expect(unavailable.body).toMatchObject({ code: 'capture_no_source', error: expect.stringContaining('مصدر') });
    expect(unavailable.body.outcome).toBeUndefined();
    await client.get(base + '/output/captures/' + captureId + '/file').set('X-Other', 'yes').expect(404);
    const file = await client.get(base + '/output/captures/' + captureId + '/file').expect(200).expect('Content-Type', 'image/jpeg');
    expect(file.body).toEqual(jpeg);
    transport.mockResolvedValueOnce({ status: 200, contentType: 'image/jpeg', body: Buffer.from('<html>') });
    await client.get(base + '/output/captures/' + captureId + '/file').expect(502);

    const command = { action: 'apply', operation: 'exit', review: 'private-review-token' };
    transport.mockRejectedValueOnce(new Error('timeout'));
    await client.post(base + '/urgent/layers/7/removal').set('X-Command-Expires-At', '1').send(command).expect(502);
    expect(transport.mock.calls.at(-1)?.[6]).toBeGreaterThan(Date.now());
    await client.get(base + '/urgent/on-air').set('X-Other', 'yes').expect(200);
    await client.post(base + '/urgent/layers/7/removal').send(command).expect(409);
    await client.get(base + '/urgent/on-air').expect(200);
    transport.mockResolvedValueOnce(reply({ code: 'layer_removal_stale' }, 409));
    const conflict = await client.post(base + '/urgent/layers/7/removal').send(command).expect(409);
    expect(conflict.body.code).toBe('layer_removal_stale');
    expect(JSON.stringify(audit.mock.calls)).not.toMatch(new RegExp(token + '|private-review-token'));
  } finally {
    fixture.close();
  }
});

it('coalesces only opted-in urgent monitoring and bypasses old reads for writes, checks and uncertain sends', async () => {
  const fixture = await createTestServer();
  try {
    const { db } = fixture;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
    ] }, settings.p, null);
    const admin = db.listCollection('users').find(row => row.d.role === 'SUPER_ADMIN')!.d;
    const viewer = { ...db.getRow('users', 'usr-2')!.d, stationId: 'gaza', customPermissions: ['cg.view'] };
    const ok = (data: object) => ({ status: 200, contentType: 'application/json', body: Buffer.from(JSON.stringify(data)) });
    const transport = vi.fn<typeof import('../../src/server/cgBridgeHttp').cgRequest>();
    let sequence = 0;
    transport.mockImplementation(async () => ok({ sequence: ++sequence }));
    const app = express();
    let seen = 0;
    app.use(express.json(), (req, _res, next) => {
      seen++;
      req.auth = buildAuthContext(db, req.get('X-Viewer') ? viewer : admin, req.get('X-Session') || 'cg-test');
      if (req.get('X-Denied')) req.auth.can = () => false;
      next();
    });
    app.use('/api/v1/cg', cgBridgeRouter(db, vi.fn(), transport));
    const client = supertest(app);
    const base = '/api/v1/cg/gaza';
    const config = { url: 'https://bridge.example.net', token: 'c'.repeat(64), allowAir: true, modules: ['urgent'] };
    await client.put(base + '/settings').send(config).expect(200);
    await client.put('/api/v1/cg/beirut/settings').send(config).expect(200);
    const poll = (path = '/urgent/on-air') => client.get(base + path).set('X-Madar-Monitor', 'urgent');
    const first = await poll().expect(200).expect('Cache-Control', 'no-store');
    await poll().set('X-Viewer', '1').expect(200, first.body);
    await poll().set('X-Denied', '1').expect(403);
    expect(transport).toHaveBeenCalledTimes(1);
    await client.get('/api/v1/cg/beirut/urgent/on-air').set('X-Madar-Monitor', 'urgent').expect(200, { sequence: 2 });
    await client.get(base + '/urgent/on-air').expect(200, { sequence: 3 });
    await poll('/urgent?page=0').expect(200, { sequence: 4 });
    await poll('/urgent?page=0').expect(200, { sequence: 4 });
    await poll('/urgent?page=0&search=test').expect(200, { sequence: 5 });
    await client.post(base + '/urgent').set('X-Madar-Monitor', 'urgent').send({ action: 'update' }).expect(200);
    await poll('/urgent?page=0').expect(200, { sequence: 7 });
    await poll().expect(200, { sequence: 8 });

    // A monitoring read from before a timed-out command cannot clear the uncertainty guard.
    transport.mockRejectedValueOnce(new Error('timeout'));
    const hide = () => client.post(base + '/urgent/manual').send({ action: 'hide', review: 'r' });
    await hide().expect(502);
    transport.mockResolvedValueOnce({ status: 429, contentType: 'text/plain', body: Buffer.alloc(0) });
    const busy = await poll().expect(429);
    expect(busy.body).toMatchObject({ code: 'cg_busy', error: expect.stringContaining('مشغول') });
    await hide().expect(409);
    await poll().expect(200, { sequence: 9 });
    await hide().expect(200);
    await poll().expect(200, { sequence: 11 });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1001);
    try { await poll().expect(200, { sequence: 12 }); }
    finally { clock.mockRestore(); }
    const changed = { ...config, token: 'd'.repeat(64), url: 'https://other.example.net' };
    await client.put(base + '/settings').send(changed).expect(200);
    transport.mockResolvedValueOnce({ status: 429, contentType: 'text/plain', body: Buffer.alloc(0) });
    await poll().expect(429);
    await poll().expect(200, { sequence: 13 });
    expect(transport.mock.calls.at(-1)?.slice(0, 2)).toEqual([changed.url, changed.token]);

    // Manual reviews and linked accounts are shared only in flight within the very same session.
    for (const path of ['/urgent/manual', '/urgent/playback', '/urgent/on-air']) {
      if (path === '/urgent/on-air') await client.put(base + '/settings').send({ ...config, identityMode: 'linked' }).expect(200);
      const expected = seen + 4;
      const baseline = transport.mock.calls.length;
      let release!: () => void;
      const hold = new Promise<void>(resolve => { release = resolve; });
      const waitForClients = async () => {
        const identity = ++sequence;
        await hold;
        return ok({ identity });
      };
      transport.mockImplementation(waitForClients);
      const results = Promise.all([poll(path), poll(path), poll(path).set('X-Viewer', '1'), poll(path).set('X-Session', 'another')]);
      try { await vi.waitFor(() => expect(seen).toBe(expected), { timeout: 5000 }); }
      finally { release(); }
      const [a, b, viewerReply, otherSession] = await results;
      expect(transport.mock.calls.length - baseline).toBe(3);
      expect(a.body.identity).toEqual(b.body.identity);
      expect(new Set([a.body.identity, viewerReply.body.identity, otherSession.body.identity]).size).toBe(3);
      const next = await poll(path).expect(200);
      expect(next.body.identity).not.toEqual(a.body.identity);
    }
  } finally { fixture.close(); }
});

it('routes urgent text correction through the same linked operator and only records explicit air acceptance', async () => {
  const fixture = await createTestServer();
  try {
    const { db } = fixture;
    const admin = db.listCollection('users').find(row => row.d.role === 'SUPER_ADMIN')!.d;
    const operator = { ...db.getRow('users', 'usr-2')!.d, stationId: 'gaza', customPermissions: ['cg.edit', 'cg.air'] };
    let actor = admin;
    const reply = (status: number, data?: object) => ({
      status, contentType: data ? 'application/json' : '', body: Buffer.from(data ? JSON.stringify(data) : ''),
    });
    const transport = vi.fn<typeof import('../../src/server/cgBridgeHttp').cgRequest>();
    const audit = vi.fn();
    const app = express();
    app.use(express.json(), (req, _res, next) => {
      req.auth = buildAuthContext(db, actor, 'cg-text-test');
      next();
    });
    app.use('/api/v1/cg', cgBridgeRouter(db, audit, transport));
    const client = supertest(app);
    const station = '/api/v1/cg/gaza';
    const route = '/urgent/layers/7/text';
    const path = station + route;
    const token = 'b'.repeat(64);
    await client.put(station + '/settings').send({
      url: 'https://bridge.example.net', token, allowAir: true, modules: ['urgent'], identityMode: 'linked',
    }).expect(200);
    actor = operator;
    const subject = 'madar:' + operator.id;
    const values = { Headline: 'افتتاح معرض الكتاب في غزة', Caption: '' };
    const plan = { layer: 7, templateKey: 'urgent', fields: [
      { name: 'Headline', label: 'الخبر', required: true, maxLength: 200, lastKnownValue: 'خبر سابق' },
      { name: 'Caption', label: 'المصدر', required: false, maxLength: null, lastKnownValue: 'الوكالة' },
    ] };
    const preview = { ...plan, review: 'fixture-air-text-review', changes: plan.fields.map(({ name, label }) =>
      ({ name, label, value: values[name as keyof typeof values] })) };
    const apply = { action: 'apply', review: preview.review, values };
    transport.mockResolvedValueOnce(reply(200, { plan }));
    await client.post(path).send({ action: 'inspect' }).expect(200, { plan });
    transport.mockResolvedValueOnce(reply(200, { plan: preview }));
    await client.post(path).send({ action: 'preview', values }).expect(200, { plan: preview });
    actor = { ...operator, customPermissions: ['cg.edit', '!cg.air'] };
    await client.post(path).send(apply).expect(403);
    actor = operator;
    expect(transport).toHaveBeenCalledTimes(2);
    transport.mockResolvedValueOnce(reply(200, { accepted: true }));
    const before = Date.now();
    await client.post(path).set('X-Command-Expires-At', '1').set('X-Newsroom-Subject', 'other')
      .send(apply).expect(200, { accepted: true });
    const calls = transport.mock.calls;
    expect(calls.map(args => args[2])).toEqual([route, route, route]);
    expect(calls.map(args => JSON.parse(args[4]!.toString()))).toEqual([{ action: 'inspect' }, { action: 'preview', values }, apply]);
    expect(calls.map(args => args[7]?.subject)).toEqual([subject, subject, subject]);
    expect(calls[0][6]).toBeUndefined();
    expect(calls[1][6]).toBeUndefined();
    expect(calls[2][6]).toBeGreaterThanOrEqual(before + 10_000);
    expect(calls[2][6]).toBeLessThanOrEqual(Date.now() + 10_000);
    expect(calls[2][7]?.operatorDisplayName).toBe(cgOperatorLabel(operator.fullName));
    expect(audit.mock.calls.at(-1)?.[7]).toMatchObject({ action: 'apply', category: 'send', outcome: 'accepted' });
    for (const response of [reply(204), reply(200, { accepted: null }), reply(200, { accepted: false })]) {
      transport.mockResolvedValueOnce(response);
      const result = await client.post(path).send(apply).expect(502);
      expect(result.body.outcome).toBe('uncertain');
      expect(audit.mock.calls.at(-1)?.[7].outcome).toBe('uncertain');
      await client.post(path).send(apply).expect(409);
      transport.mockResolvedValueOnce(reply(200, { tracked: null }));
      await client.get(station + '/urgent/on-air').expect(200);
    }
    const sent = calls.length;
    await client.post(path).send({ action: 'apply', values }).expect(400);
    await client.post(path).send({ action: 'preview', values: {} }).expect(400);
    await client.post(path).send({ ...apply, values: { Headline: 7 } }).expect(400);
    expect(calls).toHaveLength(sent);
    for (const [status, code, phrase] of [
      [400, 'live_text_required', 'إلزامي'], [400, 'live_text_too_long', 'الطول'],
      [409, 'live_text_conflict', 'عزل'], [409, 'live_text_busy', 'مشغولة'],
      [409, 'live_text_stale', 'تغيّر'], [409, 'live_text_refused', 'رفض'],
      [403, 'integration_key_scope', 'صلاحية'],
    ] as const) {
      transport.mockResolvedValueOnce(reply(status, { error: code }));
      const result = await client.post(path).send(apply).expect(status);
      expect(result.body).toMatchObject({ code, error: expect.stringContaining(phrase) });
    }
    expect(JSON.stringify(audit.mock.calls)).not.toMatch(new RegExp([token, preview.review, values.Headline].join('|')));
  } finally { fixture.close(); }
});

it('keeps the Cinegy exit timer refusal code from its ErrorResponse payload', async () => {
  const fixture = await createTestServer();
  try {
    const actor = fixture.db.listCollection('users').find(row => row.d.role === 'SUPER_ADMIN')!.d;
    const reply = (status: number, error: string) => ({
      status, contentType: 'application/json', body: Buffer.from(JSON.stringify({ error, message: 'Bridge internals' })),
    });
    const transport = vi.fn().mockResolvedValueOnce(reply(409, 'live_timer_exit_capped'))
      .mockResolvedValueOnce(reply(403, 'integration_key_scope'))
      .mockResolvedValueOnce({ status: 404, contentType: 'text/plain', body: Buffer.from('Not Found') })
      .mockResolvedValueOnce(reply(503, 'live_timer_save_failed'));
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = buildAuthContext(fixture.db, actor, 'cg-timer-test');
      next();
    });
    const audit = vi.fn();
    app.use('/api/v1/cg', cgBridgeRouter(fixture.db, audit, transport));
    const client = supertest(app);
    const station = '/api/v1/cg/gaza';
    await client.put(station + '/settings').send({
      url: 'https://bridge.example.net', token: 'a'.repeat(64), allowAir: true, modules: ['urgent'],
    }).expect(200);
    const timer = station + '/urgent/layers/7/exit-timer';
    const cap = await client.post(timer).send({ action: 'previewExit', seconds: 15 }).expect(409);
    expect(cap.body).toMatchObject({ code: 'live_timer_exit_capped' });
    expect(cap.body.error).toContain('موعد الإخفاء');
    const forbidden = await client.post(timer).send({ action: 'inspectExit' }).expect(403);
    expect(forbidden.body).toMatchObject({ code: 'integration_key_scope' });
    const missing = await client.post(timer).send({ action: 'inspectExit' }).expect(404);
    expect(missing.body).toMatchObject({ code: 'cg_exit_timer_unavailable' });
    const write = await client.post(timer).send({ action: 'applyExit', seconds: 15, review: 'review-test' }).expect(502);
    expect(write.body).toMatchObject({ code: 'live_timer_save_failed', outcome: 'uncertain' });
    expect(JSON.stringify(audit.mock.calls)).not.toContain('review-test');
  } finally { fixture.close(); }
});

it('rechecks linked editor and operator permissions between preview and confirmation', async () => {
  const fixture = await createTestServer();
  try {
    const { db } = fixture;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stations: [
      { id: 'gaza', name: 'محطة التدريب', linkedIds: [] }, { id: 'beirut', name: 'محطة أخرى', linkedIds: [] },
    ] }, settings.p, null);
    const administrator = db.listCollection('users').find(row => row.d.role === 'SUPER_ADMIN')!;
    const editor = db.getRow('users', 'usr-2')!;
    const operator = db.getRow('users', 'usr-10')!;
    const editGrants = ['cg.view', 'cg.edit'];
    const setGrants = (row: typeof operator, customPermissions: string[], stationId = 'gaza') =>
      db.writeRow('users', row.id, { ...row.d, role: 'JOURNALIST', stationId, customPermissions }, row.p, null);
    setGrants(editor, [...editGrants, '!cg.air']);
    setGrants(operator, [...editGrants, 'cg.air']);
    const cookies = [administrator, editor, operator].map(row => {
      const token = 'fictional-session-' + row.id;
      db.createSession(sessionIdFromToken(token), row.id, 3600000, undefined, undefined);
      return SESSION_COOKIE + '=' + token;
    });
    const [adminCookie, editCookie, operatorCookie] = cookies;
    const accepted = (payload: object) => ({ status: 200, contentType: 'application/json', body: Buffer.from(JSON.stringify(payload)) });
    const transport = vi.fn<typeof import('../../src/server/cgBridgeHttp').cgRequest>().mockResolvedValue(accepted({ ok: true }));
    const audit = vi.fn();
    const app = express();
    app.use(express.json(), sessionMiddleware(db, fixture.config));
    app.use('/api/v1/cg', requireAuth, cgBridgeRouter(db, audit, transport));
    const client = supertest(app);
    const base = '/api/v1/cg/gaza';
    const token = '9'.repeat(64);
    await client.put(base + '/settings').set('Cookie', adminCookie).send({
      url: 'https://bridge.example.net', token, allowAir: true, modules: ['urgent'], identityMode: 'linked',
    }).expect(200);
    await client.post(base + '/urgent').set('Cookie', editCookie).send({ action: 'update', id: 'example', revision: '1' }).expect(200);
    expect(transport.mock.calls.at(-1)?.[7]).toEqual({ subject: 'madar:' + editor.id });
    const command = { action: 'apply', operation: 'hide', review: 'fixture-review' };
    const path = base + '/urgent/layers/7/removal';
    await client.post(path).set('Cookie', editCookie).send(command).expect(403);
    await client.post(path.replace('/gaza/', '/beirut/')).set('Cookie', operatorCookie).send(command).expect(403);
    expect(transport).toHaveBeenCalledTimes(1);

    transport.mockResolvedValueOnce(accepted({ review: command.review }));
    await client.post(path).set('Cookie', operatorCookie).send({ action: 'preview', operation: 'hide' }).expect(200);
    expect(transport.mock.calls.at(-1)?.slice(6)).toEqual([undefined, { subject: 'madar:' + operator.id }]);
    setGrants(operator, [...editGrants, '!cg.air']);
    await client.post(path).set('Cookie', operatorCookie).send(command).expect(403);
    expect(transport).toHaveBeenCalledTimes(2);

    setGrants(operator, [...editGrants, 'cg.air']);
    transport.mockResolvedValueOnce(accepted({ review: 'fresh-fixture-review' }));
    await client.post(path).set('Cookie', operatorCookie).send({ action: 'preview', operation: 'hide' }).expect(200);
    await client.post(path).set('Cookie', operatorCookie).send({ ...command, review: 'fresh-fixture-review' }).expect(200);
    const call = transport.mock.calls.at(-1)!;
    expect(call[7]).toEqual({ subject: 'madar:' + operator.id, operatorDisplayName: operator.d.fullName + ' · مدار' });
    expect(call[6]).toBeGreaterThan(Date.now());
    expect(JSON.parse(call[4]!.toString())).toMatchObject({ review: 'fresh-fixture-review', operation: 'hide' });
    const [actor, event, , target, , , , stamp] = audit.mock.calls.at(-1)!;
    expect(actor.id).toBe(operator.id);
    expect([event, target]).toEqual(['CG_COMMAND', '7']);
    expect(stamp).toMatchObject({ stationId: 'gaza', action: 'apply', category: 'send', outcome: 'accepted' });
    expect(JSON.stringify(audit.mock.calls)).not.toMatch(new RegExp(token + '|fixture-review'));
  } finally {
    fixture.close();
  }
});


it('lets the department head edit graphics task details and preserves them when bridge evidence arrives', async () => {
  const { db, app, close } = await createTestServer();
  try {
    const headers = { 'X-NRCS-Client': 'web' };
    const settings = db.getRow('settings', 'singleton')!;
    const manager = db.listCollection('users').find(row => row.d.email === 'journalist@akhbar.tv')!;
    const employee = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
    const outsider = db.listCollection('users').find(row => row.d.email === 'producer@akhbar.tv')!;
    const desks = [
      { id: 'graphics-test', name: 'الجرافيك', headUserId: manager.id, stationIds: ['gaza'] },
      { id: 'graphics-other', name: 'قسم آخر', headUserId: outsider.id, stationIds: ['gaza'] },
    ];
    db.writeRow('settings', settings.id, { ...settings.d, departments: desks }, settings.p, null);
    for (const [user, departmentId] of [[employee, desks[0].id], [manager, desks[0].id], [outsider, desks[1].id]] as const) {
      db.writeRow('users', user.id, { ...user.d, departmentId, stationId: 'gaza' }, user.p, null);
    }
    const [head, operator, unrelated] = await Promise.all([manager, employee, outsider].map(row => loginAgent(app, row.d.email)));
    const user = db.getRow('users', employee.id)!.d;
    const day = new Date('2026-11-30T12:00:00Z');
    const show = (itemId: string) => recordCgWork(db, user, 'gaza', '/urgent/manual', 'show', { itemId },
      { sceneConfirmed: true }, day, { mode: 'manual', urgentThreshold: 2, tickerCounts: true });
    show('first');
    const generated = db.listCollection('tasks').find(row => row.d.cgOrigin)!;
    const lockId = 'tasks:' + generated.id;
    const lock = { c: 'editLocks', id: lockId, op: 'upsert', d: { id: lockId, collection: 'tasks', entityId: generated.id, explicit: true } };
    const sync = async (agent: typeof head, op: object) => (await agent.post('/api/v1/data/sync').set(headers).send({ ops: [op] }).expect(200)).body.results[0];
    expect((await sync(unrelated, lock)).ok).toBe(false);
    expect(await sync(head, lock)).toMatchObject({ ok: true });
    const update = (agent: typeof head, data: object, row = generated) =>
      sync(agent, { c: 'tasks', id: row.id, op: 'upsert', baseV: row.v, d: { ...row.d, ...data } });

    expect((await update(operator, { title: 'تعديل غير مخوّل' })).ok).toBe(false);
    expect((await update(head, { status: 'COMPLETED' })).ok).toBe(false);
    expect((await update(head, { cgEvidence: { ...generated.d.cgEvidence, urgentIds: [] } })).ok).toBe(false);
    const saved = await update(head, { title: 'متابعة الشريط المرئي', description: 'وصف المشرف', priority: 'HIGH' });
    expect(saved.ok, saved.message).toBe(true);
    show('second');
    const updated = db.getRow('tasks', generated.id)!;
    expect(updated.d).toMatchObject({ title: 'متابعة الشريط المرئي', description: 'وصف المشرف', priority: 'HIGH',
      assigneeId: employee.id, departmentId: desks[0].id, status: 'IN_REVIEW', cgEvidence: { urgentIds: ['first', 'second'] },
      editHistory: [expect.objectContaining({ fields: ['title', 'description', 'priority'], byId: manager.id })],
    });
    await operator.post('/api/v1/cg/work-review/' + generated.id + '/approve').set(headers).send({ version: updated.v }).expect(404);
    await head.post('/api/v1/cg/work-review/' + generated.id + '/approve').set(headers).send({ version: updated.v }).expect(200);
    expect(db.listCollection('workLogCompletions').map(row => row.d)).toContainEqual(expect.objectContaining({
      employeeId: employee.id, title: updated.d.title, reviewStatus: 'approved',
    }));
    const completed = db.getRow('tasks', generated.id)!;
    const reopen = '/api/v1/cg/work-review/' + generated.id + '/reopen';
    await unrelated.post(reopen).set(headers).send({ version: completed.v, reason: 'سبب' }).expect(404);
    await head.post(reopen).set(headers).send({ version: updated.v, reason: 'نسخة قديمة' }).expect(409);
    await head.post(reopen).set(headers).send({ version: completed.v, reason: ' ' }).expect(400);
    await head.post(reopen).set(headers).send({ version: completed.v, reason: 'مراجعة احتساب العاجل' }).expect(200);
    const reopened = db.getRow('tasks', generated.id)!;
    expect(reopened.d).toMatchObject({ status: 'IN_REVIEW', cgEvidence: completed.d.cgEvidence,
      statusHistory: expect.arrayContaining([expect.objectContaining({ reason: 'مراجعة احتساب العاجل', byId: manager.id })]),
    });
    expect(reopened.d.completedAt).toBeUndefined();
    const activeCompletions = () => db.listCollection('workLogCompletions').filter(row => row.d.source?.id === generated.id);
    expect(activeCompletions()).toHaveLength(0);
    show('third');
    expect(db.getRow('tasks', generated.id)!.d).toMatchObject({ status: 'IN_REVIEW',
      cgEvidence: { urgentIds: ['first', 'second', 'third'] },
    });
    const approval = '/api/v1/cg/work-review/' + generated.id + '/approve';
    await head.post(approval).set(headers).send({}).expect(400);
    await head.post(approval).set(headers).send({ version: updated.v }).expect(409);
    await head.post(approval).set(headers).send({ version: reopened.v }).expect(409);
    await head.post(approval).set(headers).send({ version: db.getRow('tasks', generated.id)!.v }).expect(200);
    expect(activeCompletions()).toHaveLength(1);
  } finally { await close(); }
});
