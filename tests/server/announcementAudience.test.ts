import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
const headers = { 'X-NRCS-Client': 'web' };

it('targets station recipients across list, sync, events and reports, and records display/open/ack separately', async () => {
  const server = await createTestServer();
  try {
    const settings = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', settings.id, { ...settings.d, stations: [{ id: 'target-a', name: 'A', isMain: true }, { id: 'target-b', name: 'B' }] }, settings.p, null);
    for (const [id, stationId] of [['usr-2', 'target-a'], ['usr-3', 'target-b']]) {
      const user = server.db.getRow('users', id)!;
      server.db.writeRow('users', id, { ...user.d, stationId }, user.p, null);
    }
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const included = await loginAgent(server.app, 'editor@akhbar.tv');
    const excluded = await loginAgent(server.app, 'journalist@akhbar.tv');
    const published = await admin.post('/api/v1/announcements').set(headers).send({ title: 'Station only', body: 'Targeted body', audience: { kind: 'stations', ids: ['target-a'] } });
    expect(published.status).toBe(200);
    const id = published.body.row.id;
    expect((await included.get('/api/v1/announcements')).body.rows.some((row: any) => row.id === id)).toBe(true);
    expect((await excluded.get('/api/v1/announcements')).body.rows.some((row: any) => row.id === id)).toBe(false);
    expect((await excluded.get('/api/v1/data')).body.collections.announcements.some((row: any) => row.id === id)).toBe(false);
    expect((await excluded.post(`/api/v1/announcements/${id}/view`).set(headers).send({ userId: 'usr-2' })).status).toBe(404);
    await included.post(`/api/v1/announcements/${id}/view`).set(headers).send({ userId: 'usr-3' });
    let report = await admin.get(`/api/v1/announcements/${id}/report`);
    expect(report.body.data).toMatchObject({ displayed: 1, opened: 0, acknowledged: 0 });
    await included.post(`/api/v1/announcements/${id}/open`).set(headers).send({});
    report = await admin.get(`/api/v1/announcements/${id}/report`);
    expect(report.body.data).toMatchObject({ displayed: 1, opened: 1, acknowledged: 0 });
    await included.post(`/api/v1/announcements/${id}/ack`).set(headers).send({});
    report = await admin.get(`/api/v1/announcements/${id}/report`);
    expect(report.body.data).toMatchObject({ displayed: 1, opened: 1, acknowledged: 1 });
    expect(report.body.data.recipients.find((row: any) => row.userId === 'usr-2')).toMatchObject({ displayedAt: expect.any(String), openedAt: expect.any(String), acknowledgedAt: expect.any(String) });
    expect((await included.get(`/api/v1/announcements/${id}/report`)).status).toBe(403);
  } finally { server.close(); }
});

it('rejects unknown audience identifiers and sanitizes rich HTML while retaining text, images and safe links', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    expect((await admin.post('/api/v1/announcements').set(headers).send({ title: 'Invalid', body: 'Text', audience: { kind: 'departments', ids: ['does-not-exist'] } })).status).toBe(400);
    const published = await admin.post('/api/v1/announcements').set(headers).send({ title: 'Rich', body: 'Rich text', bodyHtml: '<p><strong>أهلاً</strong><img src="https://example.com/image.jpg" onerror="alert(1)"><a href="javascript:alert(1)">bad link</a></p><script>BAD_SCRIPT</script>' });
    expect(published.status).toBe(200);
    expect(published.body.row.bodyHtml).toContain('<strong>أهلاً</strong>');
    expect(published.body.row.bodyHtml).toContain('https://example.com/image.jpg');
    expect(published.body.row.bodyHtml).not.toMatch(/onerror|javascript:|BAD_SCRIPT|<script/i);
  } finally { server.close(); }
});
