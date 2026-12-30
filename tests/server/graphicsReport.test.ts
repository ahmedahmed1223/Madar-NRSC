import express from 'express';
import supertest from 'supertest';
import { expect, it, vi } from 'vitest';
import { buildAuthContext } from '../../src/server/auth';
import { cgBridgeRouter } from '../../src/server/cgBridgeRouter';
import { recordAuditEntry } from '../../src/server/businessAudit';
import { graphicsReport } from '../../src/server/graphicsReport';
import type { ManagementDataset, ManagementQuery } from '../../src/shared/managementReports';
import { historyCsv, type CgHistoryStamp } from '../../src/shared/cgHistory';
import { managementRouter } from '../../src/server/managementRouter';
import { reportOversightRouter } from '../../src/server/reportOversight';
import { stationWall } from '../../src/shared/stationTime';
import { stationTimeZone } from '../../src/shared/dates';
import { createTestServer } from '../helpers';

const query = (): ManagementQuery => ({ source: 'graphics', stations: [], employeeStations: [], department: '', employee: '', unit: '',
  asOf: new Date().toISOString(), from: '', to: '2099-01-01', zone: 'Asia/Beirut' });
const metrics = (report: ManagementDataset) => Object.fromEntries(report.metrics.map(m => [m.id, m.value]));

it('R-T03 routes two simulated destinations, keeps air ceilings separate, and freezes the operator affiliation', async () => {
  const fixture = await createTestServer();
  try {
    const { db } = fixture;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: ['beirut'] }, { id: 'beirut', name: 'بيروت', linkedIds: ['gaza'] },
    ] }, settings.p, null);
    const admin = db.listCollection('users').find(row => row.d.role === 'SUPER_ADMIN')!.d;
    const row = db.getRow('users', 'usr-2')!;
    const operator = { ...row.d, stationId: 'beirut', departmentId: 'newsroom', customPermissions: ['cg.view', 'cg.air', 'audit.view'] };
    db.writeRow('users', row.id, operator, row.p, null);
    for (const user of [admin, operator]) db.createSession('cg-route-' + user.id, user.id, 3600000, undefined, undefined);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const actor = req.get('X-Operator') ? db.getRow('users', row.id)!.d : admin;
      req.auth = buildAuthContext(db, actor, 'cg-route-' + actor.id);
      next();
    });
    const transport = vi.fn<typeof import('../../src/server/cgBridgeHttp').cgRequest>().mockResolvedValue({
      status: 200, contentType: 'application/json', body: Buffer.from('{"accepted":true}'),
    });
    app.use('/api/v1/cg', cgBridgeRouter(db, (...args) => recordAuditEntry(db, ...args), transport));
    app.use('/reports', managementRouter(db, () => false));
    app.use('/oversight', reportOversightRouter(db));
    const client = supertest(app);
    const base = '/api/v1/cg/';
    const common = { url: 'https://bridge.example.net', allowAir: true, modules: ['urgent'] };
    for (const [station, key] of [['gaza', 'a'], ['beirut', 'b']]) {
      await client.put(base + station + '/settings').send({ ...common, token: key.repeat(64) }).expect(200);
      await client.post(base + station + '/urgent/manual').set('X-Operator', '1')
        .send({ action: 'show', itemId: 'same', actorStationId: 'forged', operationId: 'forged' }).expect(200);
    }
    expect(transport.mock.calls.map(c => [c[1], c[2]])).toEqual([['a'.repeat(64), '/urgent/manual'], ['b'.repeat(64), '/urgent/manual']]);
    db.writeRow('users', row.id, { ...operator, cgAirStationIds: ['beirut'] }, row.p, null);
    await client.post(base + 'gaza/urgent/manual').set('X-Operator', '1').send({ action: 'show', itemId: 'same' }).expect(403);
    await client.post(base + 'unknown/urgent/manual').set('X-Operator', '1').send({ action: 'show' }).expect(403);
    db.writeRow('users', row.id, { ...operator, cgAirStationIds: [] }, row.p, null);
    await client.post(base + 'beirut/urgent/manual').set('X-Operator', '1').send({ action: 'show', itemId: 'same' }).expect(403);
    expect(transport).toHaveBeenCalledTimes(2);
    await client.get(base + 'beirut/urgent').set('X-Operator', '1').expect(200);
    db.writeRow('users', row.id, { ...operator, stationId: 'gaza', departmentId: 'presenters' }, row.p, null);
    const auth = buildAuthContext(db, admin, 'cg-route-' + admin.id);
    const report = await graphicsReport(db, auth, { ...query(), stations: ['gaza', 'beirut', 'gaza'], employeeStations: ['beirut'] });
    expect(metrics(report)).toMatchObject({ requested: 2, accepted: 2, observed: null, uniqueUrgents: 2 });
    expect(report.rows.map(r => r.station).sort()).toEqual(['بيروت', 'غزة'].sort());
    expect(report.rows.every(r => r.cells[4] === 'بيروت')).toBe(true);
    expect(JSON.stringify(report)).not.toMatch(/forged|bridge.example|a{64}|b{64}/);
    expect((await graphicsReport(db, auth, { ...query(), employeeStations: ['gaza'] })).rows).toHaveLength(0);
    expect((await graphicsReport(db, auth, { ...query(), department: 'newsroom', stations: ['gaza'] })).rows).toHaveLength(1);
    await expect(graphicsReport(db, auth, { ...query(), stations: ['undeclared'] })).rejects.toThrow();
    const id = report.rows.find(r => r.station === 'غزة')!.id;
    const history = (await client.get(base + 'gaza/history').expect(200)).body.items;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ id, actorStationName: 'بيروت', stationId: 'gaza' });
    expect(historyCsv(history, 'Asia/Beirut')[1]).toContain('بيروت');
    const payload = { source:'graphics', from:'', to:stationWall(Date.now(), stationTimeZone(settings.d.defaultTimezone) || 'UTC').date,
      stations:['gaza', 'gaza'], employeeStations:['beirut'], employee:'', department:'', group:'station', unit:'urgent', metric:'show',
      compare:false, page:1 };
    const preview = (await client.post('/reports/query').send(payload).expect(200)).body.data;
    expect(preview).toMatchObject({ matching:1, total:1, rows:[{id,station:'غزة'}] });
    const output = (await client.post('/reports/query').send({ ...payload, output:true, asOf:preview.asOf,
      fingerprint:preview.fingerprint }).expect(200)).body.data;
    expect(output.rows).toEqual(preview.rows);
    expect(output.metrics).toEqual(preview.metrics);
    const oversight: NonNullable<ManagementQuery['oversight']> = {
      id:'x', supervisor:admin.id, observerDepartment:'newsroom', version:1, sources:['graphics'], stations:['gaza'],
      enabled:true, departments:['newsroom'], exportable:false, annotate:false, active:true,
      allows: (station, department) => station === 'gaza' && department === 'newsroom',
    };
    const restricted = await graphicsReport(db, auth, { ...query(), oversight });
    expect(restricted.rows).toMatchObject([{id, actor:'عضو الفريق'}]);
    expect(JSON.stringify(restricted)).not.toContain('بيروت');
    const path = base + 'gaza/history/' + id + '/observation';
    // Derive both edges from one clock read so a tick cannot lengthen the fixture.
    const shownAt = Date.now() - 4000;
    const display = { layer: 7, shownAt: new Date(shownAt).toISOString(), hiddenAt: new Date(shownAt + 3000).toISOString() };
    await client.post(path).send({ source: 'backup', decision: 'observed', display }).expect(400);
    await client.post(path).send({ source: 'main', decision: 'observed', display: { ...display, hiddenAt: display.shownAt } }).expect(400);
    await client.post(path).send({ source: 'main', decision: 'observed', display }).expect(200);
    const observed = await graphicsReport(db, auth, query());
    expect(metrics(observed)).toMatchObject({ requested: 2, accepted: 2, observed: 1 });
    expect(observed.rows.find(r => r.id === id)?.cells.at(-1)).toBe(3);
    // A reporting assignment is a ceiling. Test both schemas via the actual read endpoints,
    // including an unrelated department and an older event without historical attribution.
    db.writeRow('users', row.id, { ...operator, stationId: 'gaza', departmentId: 'presenters',
      customPermissions: [...operator.customPermissions,'audit.view_all','users.view','reports.view_admin','reports.export'] }, row.p, null);
    for (const departmentId of ['presenters', undefined]) {
      recordAuditEntry(db, { ...admin, fullName:'خارج التفويض', departmentId, department:'', stationId:'gaza' },
        'CG_COMMAND', 'CG', 'fixture', 'SECURITY', 'synthetic', undefined,
        { stationId:'gaza', category:'send', entity:'/urgent/manual', action:'show', outcome:'accepted' });
    }
    const rule = { supervisor:row.id, stations:['gaza'], departments:['newsroom'], sources:['graphics'],
      enabled:true, observerDepartment:'presenters', exportable:false, version:0 };
    await client.post('/oversight').send(rule).expect(200);
    const delegated = (await client.get(base + 'gaza/history').set('X-Operator','1').expect(200)).body;
    expect(delegated).toMatchObject({ canExport:false, items:[{ id }] });
    expect(JSON.stringify(delegated)).not.toMatch(/خارج التفويض|بيروت/);
    const limitedReport = (await client.post('/reports/query').set('X-Operator','1')
      .send({ ...payload, employeeStations:[] }).expect(200)).body.data;
    expect(limitedReport).toMatchObject({ exportable:false, total:1, matching:1, rows:[{id}] });
    expect(JSON.stringify(limitedReport)).not.toMatch(/خارج التفويض|بيروت/);
    await client.get(base+'beirut/history').set('X-Operator','1').expect(403);
    await client.get(base+'gaza/history?output=csv').set('X-Operator','1').expect(403);
    await client.post('/reports/query').set('X-Operator','1').send({ ...payload,employeeStations:[],
      output:true, fingerprint:limitedReport.fingerprint, asOf:limitedReport.asOf }).expect(403);
    await client.post('/oversight').send({ ...rule, exportable:true, version:1 }).expect(200);
    expect((await client.get(base+'gaza/history?output=csv').set('X-Operator','1').expect(200)).body.items).toEqual(delegated.items);
    await client.post('/oversight').send({ ...rule, enabled:false, version:2 }).expect(200);
    await client.get(base+'gaza/history').set('X-Operator','1').expect(403);
    await client.post('/reports/query').set('X-Operator','1').send({ ...payload, employeeStations:[] }).expect(403);
    const index = (await client.get('/api/v1/cg').set('X-Operator','1').expect(200)).body;
    expect(index.stations.every((s:{canReadHistory:boolean;allowAir:boolean}) => !s.canReadHistory && s.allowAir)).toBe(true);
    expect(transport).toHaveBeenCalledTimes(3);
    // Transport success can still carry an explicit bridge refusal.
    transport.mockResolvedValueOnce({status: 200, contentType:'application/json', body:Buffer.from('{"accepted":false}')});
    await client.post(base + 'beirut/urgent/manual').set('X-Operator', '1').send({ action: 'show', itemId: 'denied' }).expect(200);
    expect(metrics(await graphicsReport(db, auth, query())).rejected).toBe(1);
  } finally { fixture.close(); }
});

it('R-T04 classifies outcomes without adding observations to requests or assuming air from a schedule', async () => {
  const fixture = await createTestServer();
  try {
    const { db } = fixture;
    const admin = db.listCollection('users').find(row => row.d.role === 'SUPER_ADMIN')!.d;
    const auth = buildAuthContext(db, admin, 'test');
    const baseline: CgHistoryStamp = { stationId: 'gaza', entity: '/urgent/manual', action: 'show', category: 'send', outcome: 'accepted' };
    const seed = (id: string, stamp: Partial<CgHistoryStamp>, target = 'a', time = '2026-12-01T22:00:01.000Z') => {
      const review = !!stamp.observation;
      db.writeRow('auditLogs', id, { id, stationId: 'gaza', userId: admin.id, userName: 'مشغّل', actionType: review ? 'CG_OBSERVATION' : 'CG_COMMAND',
        severity: 'SECURITY', targetEntity: review ? 'CG_REVIEW' : 'CG', targetId: target, timestamp: time, cgHistory: { ...baseline, ...stamp } }, 0, null);
    };
    seed('before', {}, 'excluded', '2026-12-01T21:59:59.000Z');
    seed('first', {operationId: 'retry', outcome: 'uncertain'});
    seed('retry', {operationId: 'retry'}, 'a', '2026-12-01T22:00:02.000Z');
    seed('again', {});
    seed('unknown', { outcome: 'uncertain' }, 'gaza');
    seed('rejected', { delivery: 'local', outcome: 'rejected' }, 'gaza');
    seed('review', { observation: { decision: 'observed', source: 'recording' } }, 'unknown');
    seed('batch', { entity: '/urgent/playback', action: 'start-selected', selectedRefs: ['a','b'] });
    seed('play', { entity: '/urgent/playback', action: 'start' });
    seed('add', { entity: '/bulletins/schedule', action: 'add' });
    seed('cancel', { entity: '/bulletins/schedule', action: 'cancel' });
    seed('confirm', { entity: '/bulletins/management/confirm', action: 'confirm' });
    seed('publish', { entity: '/ticker', action: 'publish' });
    seed('edit', { entity: '/ticker', action: 'add', category: 'edit' });
    seed('pause', { entity: '/urgent/playback', action: 'pause' });
    seed('preview', { action: 'preview', category: 'preview' });
    seed('rehearsal', { action: 'rehearse' });
    seed('late', {}, 'excluded', '2026-12-02T22:00:00.000Z');
    const q = { ...query(), from: '2026-12-02', to: '2026-12-02', asOf: '2026-12-02T23:00:00.000Z' };
    const report = await graphicsReport(db, auth, q);
    expect(metrics(report)).toMatchObject({ requested: 11, accepted: 9, rejected: 1, uncertain: 1, local: 1, show: 4, play: 1,
      selected: 1, publish: 1, observed: null, addBulletin: 1, confirmBulletin: 1, cancelBulletin: 1, control: 1, edit: 1,
      preview: 1, rehearsal: 1, uniqueUrgents: 1, attempts: 15 });
    expect(report.rows).toHaveLength(14);
    expect(report.rows.find(r => r.id === 'retry')?.cells).toContain(2);
    expect(report.rows.find(r => r.id === 'batch')?.cells).toContain('a، b');
    expect(report.rows.every(r => r.cells.at(-1) === 'غير متاح')).toBe(true);
    expect((await graphicsReport(db, auth, { ...q, employeeStations: ['gaza'] })).rows).toHaveLength(0);
    expect((await graphicsReport(db, auth, { ...q, unit: 'ticker' })).rows).toHaveLength(2);
    const scoped = { ...auth, can: (permission:string) => permission !== 'audit.view_all' && auth.can(permission), user: { ...admin, id: 'other' } };
    expect((await graphicsReport(db, scoped, q)).rows).toHaveLength(0);
    await expect(graphicsReport(db, { ...auth, can: () => false }, q)).rejects.toThrow();
    const controller = new AbortController();
    const page = vi.spyOn(db, 'cgReportPage').mockImplementationOnce(filter => {
      setImmediate(() => controller.abort());
      const row = db.getRow('auditLogs', 'first')!;
      return Array.from({ length: filter.limit }, (_, i) => ({ id:'first', position:i+1, entry:row.d }));
    });
    await expect(graphicsReport(db, auth, q, controller.signal)).rejects.toMatchObject({name:'AbortError'});
    expect(page).toHaveBeenCalledTimes(1);
    page.mockRestore();
  } finally { fixture.close(); }
});
