import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const base = '/api/v1/guests/transfer';
const headers = { 'X-NRCS-Client': 'web' };

it('reads all library pages for duplicate checks, totals and organization export', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const actorId = (await admin.get('/api/v1/auth/me')).body.user.id;
    const organization = 'مكتبة التصدير التجريبية';
    server.db.transaction(() => {
      for (let i = 1; i <= 205; i++) {
        const id = 'gst-page-' + i;
        server.db.writeRow('guests', id, { id, organization, fullName: 'ضيف ' + i }, 1000 + i, actorId);
      }
    });
    const summary = await admin.post(base + '/summary').set(headers).send({ actorId }).expect(200);
    expect(summary.body.data.organizations).toContainEqual({ name: organization, count: 205 });
    const output = await admin.post(base + '/export').set(headers)
      .send({ actorId, scope: 'organization', organization, includeContacts: false }).expect(200);
    expect(output.body.data).toHaveLength(205);
    const preview = await admin.post(base + '/preview').set(headers)
      .send({ actorId, rows: [{ row: 2, guest: { fullName: 'ضيف ٢٠٥', organization } }] }).expect(200);
    expect(preview.body.data[0].status).toBe('duplicate');
  } finally { server.close(); }
});

it('imports only confirmed new guests, catches concurrent duplicates, and limits exported contacts by scope', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const viewer = await loginAgent(server.app, 'journalist@akhbar.tv');
    const viewerId = (await viewer.get('/api/v1/auth/me')).body.user.id;
    for (const path of ['summary', 'preview', 'import', 'export']) {
      await viewer.post(base + '/' + path).set(headers).send({ actorId: viewerId }).expect(403);
    }
    const actorId = (await admin.get('/api/v1/auth/me')).body.user.id;
    const guest = { fullName: 'منى عادل', organization: 'جمعية الأفق', jobTitle: 'باحثة', specialty: 'التعليم',
      phone: '+970 555 123456', email: 'm@example.org', notes: 'صباحًا' };
    const rows = [{ row: 2, guest }, { row: 3, guest: { ...guest, fullName: 'سليم حسن', email: 's@example.org', phone: '' } }];
    const post = (path: string, data: object) => admin.post(base + '/' + path).set(headers).send({ actorId, ...data });
    const count = server.db.listCollection('guests').length;
    await post('export', { scope: 'all', includeContacts: true, actorId: 'other' }).expect(403);
    const preview = await post('preview', { rows: [...rows, { row: 4, guest }, { row: 5, guest: { ...guest, email: 'invalid' } }] }).expect(200);
    expect(preview.body.data.map((item: any) => item.status)).toEqual(['ready', 'ready', 'duplicate', 'invalid']);
    expect(server.db.listCollection('guests')).toHaveLength(count);
    await post('import', { rows: [rows[0]] }).expect(200);
    await post('import', { rows: [rows[1], rows[0]] }).expect(409);
    expect(server.db.listCollection('guests')).toHaveLength(count + 1);
    await post('import', { rows: [rows[1]] }).expect(200);
    const ids = server.db.listCollection('guests').filter(row => row.d.organization === guest.organization).map(row => row.id);
    const org = await post('export', { scope: 'organization', organization: 'جمعية الافق', includeContacts: false }).expect(200);
    expect(org.body.data).toHaveLength(2);
    expect(JSON.stringify(org.body.data)).not.toContain(guest.email);
    const one = await post('export', { scope: 'selected', ids: [ids[0]], includeContacts: true }).expect(200);
    expect(one.body.data).toHaveLength(1);
    expect(one.body.data[0]).toHaveProperty('email');
    expect(one.body.data[0]).not.toHaveProperty('appearanceHistory');
    const all = await post('export', { scope: 'all', includeContacts: false }).expect(200);
    expect(all.body.data).toHaveLength(count + 2);
    await post('export', { scope: 'selected', ids: ['unknown'], includeContacts: true }).expect(409);
    await post('import', { rows: [{ row: 1, guest: { ...guest, fullName: '' } }] }).expect(409);
    expect(JSON.stringify(server.db.listCollection('auditLogs').filter(row => row.d.actionType === 'GUEST_EXPORT'))).not.toContain(guest.email);
  } finally { server.close(); }
});
