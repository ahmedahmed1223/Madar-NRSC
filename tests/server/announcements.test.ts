import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
let server: Awaited<ReturnType<typeof createTestServer>>;
let journalist: Awaited<ReturnType<typeof loginAgent>>;
let editor: typeof journalist;
let administrator: typeof journalist;
let journalistId: string;
const post = (agent: typeof journalist, path: string, body: any = {}) => agent.post(`/api/v1/announcements${path}`).set('X-NRCS-Client', 'web').send(body);
beforeAll(async () => {
  server = await createTestServer();
  journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
  editor = await loginAgent(server.app, 'editor@akhbar.tv');
  administrator = await loginAgent(server.app, 'admin@akhbar.tv');
  journalistId = (await journalist.get('/api/v1/auth/me')).body.user.id;
});
afterAll(() => server.close());

it('denies a journalist publication and allows a delegated publisher', async () => {
  expect((await post(journalist, '/', { title: 'محاولة', body: 'نص' })).status).toBe(403);
  const user = server.db.getRow('users', journalistId)!;
  server.db.writeRow('users', journalistId, { ...user.d, customPermissions: ['announcements.publish'] }, user.p, null);
  try {
    expect((await post(journalist, '/', { title: 'تعميم مفوض', body: 'نص معتمد' })).status).toBe(200);
  } finally { server.db.writeRow('users', journalistId, user.d, user.p, null); }
});

it('makes a publication visible to all users, but only the publisher sees acknowledgement totals', async () => {
  const created = await post(administrator, '/', { title: 'تعميم عام', body: 'يصل إلى الجميع' });
  expect(created.status).toBe(200);
  const id = created.body.row.id;
  expect((await journalist.get('/api/v1/announcements')).body.rows.find((row: any) => row.id === id)?.body).toBe('يصل إلى الجميع');
  expect((await administrator.get('/api/v1/announcements')).body.rows.find((row: any) => row.id === id)).toMatchObject({ recipientCount: expect.any(Number), acknowledgedCount: 0 });
  expect((await journalist.get('/api/v1/announcements')).body.rows.find((row: any) => row.id === id)).not.toHaveProperty('recipientCount');
});

it('stamps the logged-in recipient, ignores forged user IDs, and acknowledges idempotently', async () => {
  const id = (await post(administrator, '/', { title: 'إقرار', body: 'اقرأ' })).body.row.id;
  const ack = await post(journalist, `/${id}/ack`, { userId: 'admin', userName: 'مدير النظام', acknowledgedAt: '2000-01-01T00:00:00.000Z' });
  expect(ack.status).toBe(200);
  const row = server.db.listCollection('announcementAcks').map(r => r.d).find((r: any) => r.announcementId === id);
  expect(row).toMatchObject({ userId: journalistId });
  expect(row.userName).not.toBe('مدير النظام');
  expect(row.acknowledgedAt).not.toBe('2000-01-01T00:00:00.000Z');
  const again = await post(journalist, `/${id}/ack`, {});
  expect(again.body.acknowledgedAt).toBe(ack.body.acknowledgedAt);
  expect((await editor.get('/api/v1/announcements')).body.rows.find((r: any) => r.id === id).acknowledgedAt).toBeUndefined();
});

it('keeps expired records in history but refuses their acknowledgement', async () => {
  const created = await post(administrator, '/', { title: 'منتهي', body: 'يحفظ في السجل' });
  const row = server.db.getRow('announcements', created.body.row.id)!;
  server.db.writeRow('announcements', row.id, { ...row.d, expiresAt: '2000-01-01T00:00:00.000Z' }, row.p, null);
  expect((await post(journalist, `/${row.id}/ack`)).status).toBe(404);
  expect((await journalist.get('/api/v1/announcements')).body.rows.some((r: any) => r.id === row.id)).toBe(true);
});

it('rejects generic client writes to both authoritative collections', async () => {
  const result = await journalist.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{ c: 'announcementAcks', op: 'upsert', id: 'forged', d: { id: 'forged', announcementId: 'x', userId: 'admin' } }] });
  expect(result.status).toBe(200);
  expect(result.body.results?.[0]?.ok).toBe(false);
});
