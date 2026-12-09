import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { stationWall } from '../../src/shared/stationTime';
import { stationTimeZone } from '../../src/shared/dates';

it('audits explicit personal summary actions only and rejects stale, cross-session, or unscoped requests', async () => {
  const server = await createTestServer();
  try {
    const employee = server.db.getRow('users', 'usr-3')!;
    const other = server.db.listCollection('users').find(row => ['ADMIN', 'SUPER_ADMIN'].includes(row.d.role))!;
    const staff = await loginAgent(server.app, employee.d.email);
    const secondSession = await loginAgent(server.app, employee.d.email);
    const supervisor = await loginAgent(server.app, other.d.email);
    const headers = { 'X-NRCS-Client': 'web' };
    const api = '/api/v1/work-log/daily-summary';
    const day = stationWall(Date.now(), stationTimeZone(server.db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC').date;
    const seed = (id: string, employeeId: string, title: string, status = 'recorded') => server.db.writeRow('workLogEntries', id, {
      id, employeeId, departmentId: 'editorial', workDate: day, createdAt: new Date().toISOString(), templateId: 'manual',
      templateSnapshot: { title, fields: [] }, values: {}, status,
    }, 0, employeeId);
    seed('own-summary-row', employee.id, 'عنوان داخلي للموظف');
    seed('other-summary-row', other.id, 'عنوان لا يحق عرضه');
    seed('pending-summary-row', employee.id, 'بانتظار الاعتماد', 'pending');
    const audit = () => server.db.listCollection('auditLogs').map(row => row.d)
      .filter(row => row.actionType?.startsWith('WORK_LOG_SUMMARY_'));
    const before = server.db.listCollection('workLogEntries').map(row => [row.id, row.v]);
    const suggestion = (await staff.get(api).expect(200)).body;
    expect(suggestion.facts.map((row: { title: string }) => row.title)).toEqual(['عنوان داخلي للموظف']);
    expect(audit()).toEqual([]);
    await supervisor.get(api).query({ employeeId: employee.id }).expect(400);
    await supervisor.post(api).set(headers).send({ token: suggestion.token, action: 'accepted' }).expect(409);
    await secondSession.post(api).set(headers).send({ token: suggestion.token, action: 'accepted' }).expect(409);
    await staff.post(api).set(headers).send({ token: suggestion.token, action: 'edited', text: 'لا تحفظوا النص إطلاقًا' }).expect(400);

    const save = (action: string) => staff.post(api).set(headers).send({ token: suggestion.token, action }).expect(200);
    expect((await save('accepted')).body).toMatchObject({ recorded: true, repeated: false });
    expect((await save('accepted')).body).toMatchObject({ recorded: true, repeated: true });
    const renewed = (await secondSession.get(api).expect(200)).body;
    expect(renewed.token).not.toBe(suggestion.token);
    const repeatedElsewhere = await secondSession.post(api).set(headers).send({ token: renewed.token, action: 'accepted' }).expect(200);
    expect(repeatedElsewhere.body).toMatchObject({ recorded: true, repeated: true });
    await save('edited');
    await save('rejected');
    expect(audit().map(row => row.actionType).sort()).toEqual(['WORK_LOG_SUMMARY_ACCEPTED', 'WORK_LOG_SUMMARY_EDITED', 'WORK_LOG_SUMMARY_REJECTED']);
    expect(audit().every(row => row.userId === employee.id && typeof row.timestamp === 'string' && row.targetEntity === 'WORK_LOG')).toBe(true);
    expect(JSON.stringify(audit())).not.toMatch(/عنوان داخلي|لا تحفظوا|own-summary-row/);
    expect(server.db.listCollection('workLogEntries').map(row => [row.id, row.v])).toEqual(before);

    seed('own-summary-row', employee.id, 'تصحيح من سجل العمل');
    await staff.post(api).set(headers).send({ token: suggestion.token, action: 'accepted' }).expect(409);
    seed('new-summary-row', employee.id, 'إنجاز جديد غيّر المصدر');
    await staff.post(api).set(headers).send({ token: suggestion.token, action: 'accepted' }).expect(409);
    const fresh = (await staff.get(api).expect(200)).body;
    expect(fresh.facts).toHaveLength(2);
    expect(fresh.token).not.toBe(suggestion.token);
  } finally { server.close(); }
});
