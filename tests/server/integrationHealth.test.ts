import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { healthSnapshot, observeStorage, recordOutcome } from '../../src/server/integrationHealth';
import { destinationTarget, storeMediaDestinations } from '../../src/server/mediaDestinations';
import { pollWires } from '../../src/server/wires';
import { supportSummary, type AdminOverview } from '../../src/shared/adminOverview';

const headers = { 'X-NRCS-Client': 'web' };

it('reports repeated RSS failures then recovery without logging URLs, responses or credentials in health reports', async () => {
  const server = await createTestServer();
  let code = 200;
  const remote = createServer((_req, res) => {
    res.writeHead(code, { 'Content-Type': 'application/rss+xml' });
    res.end(code === 200 ? '<rss><channel><title>مصدر</title><item><title>خبر</title></item></channel></rss>' : 'PrivateErrorText');
  });
  try {
    await new Promise<void>(resolve => remote.listen(0, '127.0.0.1', resolve));
    const feedUrl = 'http://127.0.0.1:' + (remote.address() as AddressInfo).port + '/?key=FakePrivateValue';
    const { db, app } = server;
    db.writeRow('sources', 'test-feed', { id: 'test-feed', name: 'خلاصة تجريبية', feedUrl, feedEnabled: true }, 1, null);
    const poll = () => pollWires(db, { pollMinutes: 5, retentionDays: 3, allowPrivateHosts: true });
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const overview = async (): Promise<AdminOverview> => (await admin.get('/api/v1/admin/overview').expect(200)).body.data;
    await poll();
    code = 403;
    const denied = await poll();
    expect(denied.find(row => row.sourceId === 'test-feed')?.message).toContain('403');
    code = 503;
    await Promise.all([poll(), poll()]);
    const report = await overview();
    const row = report.integrations!.find(r => r.label === 'خلاصة تجريبية');
    expect(row).toMatchObject({ lastFailureCode: 503, failures: 2, lastSuccessAt: expect.any(String), lastFailureAt: expect.any(String) });
    expect(report.alerts.some(alert => alert.text.includes('تعطّل متكرر'))).toBe(true);
    const status = await admin.get('/api/v1/wires/status').expect(200);
    expect(JSON.stringify([status.body, report.integrations, supportSummary(report), db.listMetadataWithPrefix('integration.outcome:')]))
      .not.toMatch(/FakePrivateValue|PrivateErrorText|feedUrl|http:\/\//);
    code = 200;
    await poll();
    const recovered = await overview();
    expect(recovered.integrations!.find(r => r.kind === 'feed' && r.label === row!.label))
      .toMatchObject({ failures: 0, lastFailureAt: row!.lastFailureAt });
    expect(recovered.alerts.some(alert => alert.text.includes('تعطّل متكرر'))).toBe(false);
  } finally { remote.close(); server.close(); }
});

it('isolates read and write evidence, rebinds on root changes and strips provider details', async () => {
  const server = await createTestServer({ BACKUP_INTERVAL_HOURS: '6' });
  try {
    const { db, app } = server;
    const destination = { id: 'fixture', remote: 'privateRemote', provider: 'gdrive' as const, root: 'privateRoot',
      label: 'الأرشيف', writable: true, stationId: '*' };
    storeMediaDestinations(db, () => [destination]);
    const target = destinationTarget(destination, 'write');
    const error = Object.assign(new Error('FakeCredential'), { status: 403 });
    for (let i = 0; i < 2; i++) await expect(observeStorage(db, target, async () => { throw error; })).rejects.toBe(error);
    await observeStorage(db, destinationTarget(destination, 'read'), async () => []);
    expect(healthSnapshot(db)(destinationTarget({ ...destination, root: 'newRoot' }, 'write'), destination.label).failures).toBe(0);
    const now = new Date().toISOString();
    db.setMeta('backup_last_delivery', JSON.stringify({ status: 'ok', at: now }));
    db.setMeta('backup_last_attempt', JSON.stringify({ status: 'failed', at: now }));
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const report: AdminOverview = (await admin.get('/api/v1/admin/overview').expect(200)).body.data;
    expect(report.alerts.map(a => a.level + ' ' + a.text)).toContainEqual(expect.stringMatching(/^error .*النسخ الاحتياطي/));
    expect(report.integrations).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'write', label: 'Google Drive · الأرشيف', failures: 2, lastFailureCode: 403 }),
      expect.objectContaining({ kind: 'read', label: 'Google Drive · الأرشيف', failures: 0 }),
    ]));
    expect(JSON.stringify(report.integrations)).not.toMatch(/privateRemote|privateRoot|FakeCredential/);
    expect(supportSummary(report)).not.toContain(destination.label);
    recordOutcome(db, target, true);
    expect(healthSnapshot(db)(target, 'https://example.invalid/?token=FakeCredential').label).toBe('اسم محجوب');
  } finally { server.close(); }
});

it('only accepts playback observations from current, in-scope station operators', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const reader = await loginAgent(server.app, 'journalist@akhbar.tv');
    const { id, config } = (await admin.get('/api/v1/monitor-room').expect(200)).body.data[0];
    const channelId = crypto.randomUUID();
    const path = '/api/v1/monitor-room/' + id;
    const channel = { id: channelId, name: 'قناة تجريبية', enabled: true, feedIds: [], format: 'hls',
      url: 'https://fixture.example.com/index.m3u8?signature=PrivateInput' };
    await admin.put(path).set(headers).send({ ...config, channels: [channel] }).expect(200);
    const body = { channelId, revision: config.revision + 1, playing: false };
    await reader.post(path + '/playback').set(headers).send(body).expect(403);
    await admin.post(path + '/playback').set(headers).send({ ...body, revision: 0 }).expect(409);
    await admin.post(path + '/playback').set(headers).send({ ...body, url: channel.url }).expect(400);
    await admin.post(path + '/playback').set(headers).send(body).expect(204);
    const report: AdminOverview = (await admin.get('/api/v1/admin/overview').expect(200)).body.data;
    expect(report.integrations!.find(r => r.kind === 'iptv')?.failures).toBe(1);
    expect(JSON.stringify(report.integrations)).not.toMatch(/PrivateInput|fixture\.example/);
  } finally { server.close(); }
});
