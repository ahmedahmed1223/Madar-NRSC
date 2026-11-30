import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { stationWall } from '../../src/shared/stationTime';
import { stationTimeZone } from '../../src/shared/dates';

it('saves a department batch, protects its records, and reports reviewed custom fields', async () => {
  const server = await createTestServer();
  try {
    const employee = server.db.getRow('users', 'usr-3')!;
    server.db.writeRow('users', employee.id, { ...employee.d, departmentId: 'montage', stationId: 'gaza' }, employee.p, null);
    const admin = server.db.listCollection('users').find(row => ['ADMIN', 'SUPER_ADMIN'].includes(row.d.role))!;
    const staff = await loginAgent(server.app, employee.d.email);
    const manager = await loginAgent(server.app, admin.d.email);
    const headers = { 'X-NRCS-Client': 'web' };
    const api = '/api/v1/work-log';
    const form = { id: 'edit', title: 'مونتاج', reviewRequired: true,
      fields: [{ id: 'minutes', label: 'الدقائق', kind: 'number', required: true }] };
    const setup = { departmentId: 'montage', graceDays: 2, templates: [form] };
    await staff.put(api + '/configuration').set(headers).send(setup).expect(403);
    await manager.put(api + '/configuration').set(headers).send(setup).expect(200);
    const date = stationWall(Date.now(), stationTimeZone(server.db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC').date;
    await staff.post(api + '/entries').set(headers).send({
      workDate: date, entries: [{ templateId: 'edit', values: { minutes: 3 } }, { templateId: 'edit', values: {} }],
    }).expect(400);
    expect(server.db.listCollection('workLogEntries')).toHaveLength(0);
    await staff.post(api + '/entries').set(headers).send({
      workDate: date, entries: [{ templateId: 'edit', values: { minutes: 3 } }, { templateId: 'edit', values: { minutes: 5 } }],
    }).expect(201);
    const own = (await staff.get(api).expect(200)).body;
    expect(own.entries).toHaveLength(2);
    expect(own.reportEmployees).toEqual([]);
    expect(own.manageable).toEqual([]);
    expect(own.entries.every((entry: { status: string }) => entry.status === 'pending')).toBe(true);
    const reviewPath = api + '/entries/' + own.entries[0].id + '/review';
    await staff.post(reviewPath).set(headers).send({ status: 'approved' }).expect(404);
    await manager.post(reviewPath).set(headers).send({ status: 'approved' }).expect(200);
    const managerData = (await manager.get(api + '?departmentId=montage').expect(200)).body;
    expect(managerData.reportDepartments).toEqual(expect.arrayContaining([expect.objectContaining({ departmentId: 'montage' })]));
    expect(managerData.reportEmployees).toEqual(expect.arrayContaining([expect.objectContaining({ employeeId: employee.id })]));
    const { report } = managerData;
    expect(report.totals).toMatchObject({ approved: 1, pending: 1 });
    expect(report.customFields[0].numeric.sum).toBe(own.entries[0].values.minutes);
    const bootstrap = (await staff.get('/api/v1/data').expect(200)).body;
    expect(bootstrap.collections.workLogEntries ?? []).toEqual([]);
  } finally {
    server.close();
  }
});
