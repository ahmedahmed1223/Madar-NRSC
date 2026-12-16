import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const H = { 'X-NRCS-Client': 'web' };

describe('Privileged operations and scoped server routes', () => {
  let server: Awaited<ReturnType<typeof createTestServer>>;

  beforeAll(async () => {
    server = await createTestServer();
  });

  afterAll(() => server.close());

  it('P0-1: blocks non-SUPER_ADMIN with users.create/users.suspend_delete from resetting ADMIN password, 2FA, or sessions', async () => {
    // Create an ADMIN target and a non-admin operator with users.create + users.suspend_delete
    const adminRow = server.db.getRow('users', 'usr-2')!;
    const opRow = server.db.getRow('users', 'usr-3')!;
    server.db.writeRow('users', adminRow.id, { ...adminRow.d, role: 'ADMIN', customRoleId: undefined }, adminRow.p, null);
    server.db.writeRow('users', opRow.id, {
      ...opRow.d,
      role: 'EDITOR',
      customRoleId: undefined,
      customPermissions: ['users.create', 'users.suspend_delete'],
    }, opRow.p, null);
    try {
      const op = await loginAgent(server.app, opRow.d.email);
      const pwRes = await op.post(`/api/v1/users/${adminRow.id}/password`).set(H).send({ password: 'EscalatedPassword2026!' });
      expect(pwRes.status).toBe(403);

      const totpRes = await op.post(`/api/v1/users/${adminRow.id}/2fa/reset`).set(H).send({});
      expect(totpRes.status).toBe(403);

      const revokeRes = await op.post('/api/v1/admin/sessions/revoke').set(H).send({ userId: adminRow.id });
      expect(revokeRes.status).toBe(403);

      // SUPER_ADMIN can still act on ADMIN
      const superAdmin = await loginAgent(server.app, 'admin@akhbar.tv');
      expect((await superAdmin.post('/api/v1/admin/sessions/revoke').set(H).send({ userId: adminRow.id })).status).toBe(200);
    } finally {
      server.db.writeRow('users', adminRow.id, adminRow.d, adminRow.p, null);
      server.db.writeRow('users', opRow.id, opRow.d, opRow.p, null);
    }
  });

  it('P1-3: restricts announcement report, archive, and counters to the author or system.settings admin', async () => {
    const editorRow = server.db.getRow('users', 'usr-2')!;
    const journalistRow = server.db.getRow('users', 'usr-3')!;
    server.db.writeRow('users', editorRow.id, { ...editorRow.d, customPermissions: ['announcements.publish'] }, editorRow.p, null);
    server.db.writeRow('users', journalistRow.id, { ...journalistRow.d, customPermissions: ['announcements.publish'] }, journalistRow.p, null);
    try {
      const publisherA = await loginAgent(server.app, editorRow.d.email);
      const publisherB = await loginAgent(server.app, journalistRow.d.email);
      const superAdmin = await loginAgent(server.app, 'admin@akhbar.tv');

      const created = await publisherA.post('/api/v1/announcements').set(H).send({ title: 'تعميم خاص بالناشر أ', body: 'محتوى تجريبي' });
      expect(created.status).toBe(200);
      const id = created.body.row.id;

      // Publisher B (recipient, not author, no system.settings) must NOT see counters, report, or archive
      const listB = await publisherB.get('/api/v1/announcements');
      const rowB = listB.body.rows.find((r: any) => r.id === id);
      expect(rowB).toBeTruthy();
      expect(rowB.recipientCount).toBeUndefined();
      expect((await publisherB.get(`/api/v1/announcements/${id}/report`)).status).toBe(403);
      expect((await publisherB.patch(`/api/v1/announcements/${id}/archive`).set(H).send({ archived: true })).status).toBe(403);

      // Author (Publisher A) and system.settings admin CAN view report and archive
      expect((await publisherA.get(`/api/v1/announcements/${id}/report`)).status).toBe(200);
      expect((await superAdmin.get(`/api/v1/announcements/${id}/report`)).status).toBe(200);
      expect((await publisherA.patch(`/api/v1/announcements/${id}/archive`).set(H).send({ archived: true })).status).toBe(200);
    } finally {
      server.db.writeRow('users', editorRow.id, editorRow.d, editorRow.p, null);
      server.db.writeRow('users', journalistRow.id, journalistRow.d, journalistRow.p, null);
    }
  });

  it('P1-4: serves GET /api/v1/my-roster scoped strictly to the logged-in user', async () => {
    const own = server.db.getRow('users', 'usr-3')!.d;
    const colleague = server.db.getRow('users', 'usr-2')!.d;
    for (const [id, user, shift] of [['personal-roster-own', own, 'NIGHT'], ['personal-roster-colleague', colleague, 'EVENING']] as const) {
      server.db.writeRow('roster', id, {
        id, date: '2026-12-03', userId: user.id, userName: user.name, departmentId: 'newsroom', stationId: user.stationId, shift,
      }, -10, null);
    }
    const journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
    const res = await journalist.get('/api/v1/my-roster?from=2026-12-01&to=2026-12-07');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ userId: own.id, dbId: server.db.dbId, from: '2026-12-01', to: '2026-12-07' });
    expect(Number.isFinite(Date.parse(res.body.fetchedAt))).toBe(true);
    expect(res.body.shifts).toEqual(expect.arrayContaining([expect.objectContaining({
      id: 'personal-roster-own', label: 'الليلية', start: '22:00', end: '06:00', departmentLabel: expect.any(String),
    })]));
    expect(res.body.shifts.some((shift: { id: string }) => shift.id === 'personal-roster-colleague')).toBe(false);
    const range = { from: res.body.from, to: res.body.to };
    const review = (revision: string, baseline = false) => journalist.post('/api/v1/my-roster').set(H).send({ ...range, revision, baseline });
    await review(res.body.review.revision, true).expect(200);
    const row = server.db.getRow('roster', 'personal-roster-own')!;
    server.db.writeRow('roster', row.id, { ...row.d, shift: 'EVENING', isLead: true }, row.v, own.id);
    await review(res.body.review.revision).expect(409);
    const updated = await journalist.get('/api/v1/my-roster').query(range).expect(200);
    expect(updated.body.review.changes).toMatchObject([{ date: '2026-12-03', before: expect.stringContaining('22:00'), after: expect.stringContaining('14:00') }]);
    expect((await review(updated.body.review.revision).expect(200)).body.recorded).toBe(true);
    expect((await review(updated.body.review.revision).expect(200)).body.recorded).toBe(false);
    expect((await journalist.get('/api/v1/my-roster').query(range).expect(200)).body.review).toBeUndefined();
  });

  it('rechecks a previous shift lead after station access changes, without exposing stored roster names', async () => {
    const { db } = server;
    const employee = db.getRow('users', 'usr-3')!.d;
    const lead = db.getRow('users', 'usr-2')!;
    const date = '2026-12-16';
    const range = { from: date, to: date };
    const journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
    const shift = { date, shift: 'MORNING', departmentId: 'newsroom', stationId: employee.stationId };
    const oldName = 'مسؤول الوردية التجريبي';
    try {
      db.writeRow('users', lead.id, { ...lead.d, stationId: employee.stationId, fullName: oldName }, lead.p, null);
      db.writeRow('roster', 'lead-check', { ...shift, id: 'lead-check', userId: lead.id, isLead: true, userName: 'cached-label' }, 0, null);
      db.writeRow('roster', 'own-check', { ...shift, id: 'own-check', userId: employee.id }, 0, null);
      const first = await journalist.get('/api/v1/my-roster').query(range).expect(200);
      expect(first.body.shifts.find((row: { id: string }) => row.id === 'own-check')?.leadName).toBe(oldName);
      await journalist.post('/api/v1/my-roster').set(H).send({ ...range, revision: first.body.review.revision, baseline: true }).expect(200);
      for (const id of ['lead-check', 'own-check']) {
        const current = db.getRow('roster', id)!;
        db.writeRow('roster', id, { ...current.d, isLead: id === 'own-check', startTime: '07:00', endTime: '15:00' }, current.p, null);
      }
      const read = () => journalist.get('/api/v1/my-roster').query(range).expect(200);
      const updated = await read();
      expect(updated.body.review.changes[0].before).toContain(oldName);
      expect(updated.body.review.changes[0].before).toContain('06:00');
      expect(updated.body.review.changes[0].after).toContain('07:00');
      expect(updated.body.review.changes[0].after).toContain('أنت المسؤول');
      expect((await read()).body.review).toEqual(updated.body.review);
      db.writeRow('users', lead.id, { ...lead.d, stationId: 'outside-roster-scope', fullName: oldName }, lead.p, null);
      const changed = await journalist.get('/api/v1/my-roster').query(range).expect(200);
      expect(changed.body.review.changes).toHaveLength(1);
      expect(changed.text).not.toContain(oldName);
      expect(changed.text).not.toContain('cached-label');
    } finally {
      db.writeRow('users', lead.id, lead.d, lead.p, null);
      db.deleteRow('roster', 'lead-check', null);
      db.deleteRow('roster', 'own-check', null);
    }
  });

  it('P1-4: runs the read-only SQL console on a bounded snapshot', async () => {
    const readOk = await server.db.runReadOnlyQuery('SELECT count(*) AS total FROM entities', 10);
    expect(readOk.rowCount).toBe(1);
    await expect(server.db.runReadOnlyQuery('DELETE FROM entities', 10)).rejects.toThrow();
    await expect(server.db.runReadOnlyQuery('SELECT * FROM user_credentials', 10)).rejects.toThrow(/no such table/);
    const limited = await server.db.runReadOnlyQuery('SELECT id FROM entities ORDER BY id', 2);
    expect(limited).toMatchObject({ rowCount: 2, truncated: true });
  });

  it('P2-1: excludes soft-deleted tasks from CG work review', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const taskId = 'tsk-cg-deleted-test';
    server.db.writeRow('tasks', taskId, {
      id: taskId,
      title: 'مهمة جرافيك محذوفة',
      status: 'IN_REVIEW',
      assigneeId: 'usr-3',
      assigneeName: 'صحفي',
      departmentId: 'newsroom',
      cgOrigin: true,
      cgEvidence: { manual: true, area: 'urgent', date: '2026-12-01', urgentIds: ['u1'], tickerPublished: false },
      deletedAt: new Date().toISOString(),
    }, -50, null);
    const list = await admin.get('/api/v1/cg/work-review');
    expect(list.status).toBe(200);
    expect((list.body.rows || []).some((r: any) => r.id === taskId)).toBe(false);
    const approve = await admin.post(`/api/v1/cg/work-review/${taskId}/approve`).set(H).send({ version: 1 });
    expect(approve.status).toBe(404);
  });
});
