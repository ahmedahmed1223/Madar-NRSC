import { describe, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const route = '/api/v1/roster-leaves';
const headers = { 'X-NRCS-Client': 'web' };
const day = { from: '2027-01-05', to: '2027-01-05', type: 'ANNUAL', reason: 'private-example' };

describe('Roster leave requests', () => {
  it('guards identity, scoped review, conflicts and withdrawal; preserves the roster', async () => {
    const server = await createTestServer();
    try {
      const owner = await loginAgent(server.app, 'journalist@akhbar.tv');
      const admin = await loginAgent(server.app, 'admin@akhbar.tv');
      const employee = server.db.getRow('users', 'usr-3')!.d;
      const otherRow = server.db.getRow('users', 'usr-2')!;
      server.db.writeRow('users', otherRow.id, { ...otherRow.d, role: 'JOURNALIST', customRoleId: undefined, customPermissions: ['!roster.manage'], departmentId: 'montage' }, otherRow.p, null);
      const other = await loginAgent(server.app, otherRow.d.email);
      server.db.writeRow('roster', 'leave-night-fixture', { id: 'leave-night-fixture', date: '2027-01-04', departmentId: employee.departmentId || 'newsroom', stationId: employee.stationId, userId: employee.id, userName: employee.fullName, shift: 'NIGHT' }, -10, null);

      const created = await owner.post(route).set(headers).send(day).expect(201);
      const id = created.body.id;
      expect(created.body).toMatchObject({ status: 'PENDING', userId: employee.id });
      expect((await owner.get(route).query({ from: day.from, to: day.to }).expect(200)).body.rows[0].reason).toBe(day.reason);
      const hidden = await other.get(route).query({ from: day.from, to: day.to, departmentId: employee.departmentId || 'newsroom' }).expect(200);
      expect(hidden.body.rows).toEqual([]);
      await other.patch(route + '/' + id).set(headers).send({ action: 'APPROVE', userId: employee.id }).expect(404);
      await owner.patch(route + '/' + id).set(headers).send({ action: 'APPROVE' }).expect(403);
      await owner.post(route).set(headers).send(day).expect(409);
      const managerRows = await admin.get(route).query({ from: day.from, to: day.to, departmentId: employee.departmentId || 'newsroom' }).expect(200);
      expect(managerRows.body.rows.find((row: any) => row.id === id).affectedShifts.map((shift: any) => shift.id)).toContain('leave-night-fixture');
      await admin.patch(route + '/' + id).set(headers).send({ action: 'APPROVE' }).expect(200);
      expect(server.db.getRow('roster', 'leave-night-fixture')!.d.deletedAt).toBeUndefined();
      expect((await owner.get(route).query({ from: day.from, to: day.to }).expect(200)).body.rows[0].status).toBe('APPROVED');
      const visible = await admin.get(route+'/availability').query({from:'2027-01-04',to:'2027-01-05'}).expect(200);
      expect(visible.body.rows).toEqual([{userId:employee.id,from:day.from,to:day.to}]);
      expect((await other.get(route+'/availability').query({from:'2027-01-04',to:'2027-01-05'}).expect(200)).body.rows).toEqual([]);
      expect(JSON.stringify(visible.body)).not.toContain(day.reason);
      await owner.get(route).query({from:'2027-01-01',to:'2027-03-03'}).expect(200);
      await owner.post(route).set(headers).send({...day,to:'2027-03-01'}).expect(400);
      await owner.patch(route + '/' + id).set(headers).send({ action: 'WITHDRAW' }).expect(409);
      await owner.post(route).set(headers).send({ ...day, from: '2027-01-06', to: '2027-01-06', start: '13:00', end: '14:00' }).expect(201);
      const list = await owner.get(route).query({ from: day.from, to: '2027-01-06' }).expect(200);
      const partial = list.body.rows.find((r: any) => r.status === 'PENDING');
      await owner.patch(route + '/' + partial.id).set(headers).send({ action: 'WITHDRAW' }).expect(200);
      expect((await owner.get(route).query({ from: day.from, to: '2027-01-06' }).expect(200)).body.rows.find((r: any) => r.id === partial.id).status).toBe('WITHDRAWN');
    } finally { server.close(); }
  });
});
