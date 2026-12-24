import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { addDaysIso, stationTimeZone } from '../../src/shared/dates';
import { departmentsOf } from '../../src/shared/departments';
import { stationWall } from '../../src/shared/stationTime';
import type { RosterPlan, RosterPlanRecord, RosterShiftType } from '../../src/shared/rosterPlans';
import { projectDatabaseRoster } from '../../src/server/rosterProjection';
import { handoverRosterMembers } from '../../src/server/shiftHandovers';

it('limits recurring roster writes by scope and preserves effective schedule history', async () => {
  const server = await createTestServer();
  const { db, app } = server;
  try {
    const settings = db.getRow('settings', 'singleton')!;
    const headId = 'usr-3';
    const departmentId = 'control';
    const stationId = 'gaza';
    const departments = departmentsOf(settings.d).map(department => department.id === departmentId
      ? { ...department, headUserId: headId } : department);
    db.writeRow('settings', settings.id, { ...settings.d, departments, stations: [
      { id: stationId, name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
    ] }, settings.p, null);
    for (const [id, department, station] of [[headId, departmentId, stationId], ['usr-5', departmentId, stationId],
      ['usr-2', departmentId, 'beirut']]) {
      const row = db.getRow('users', id)!;
      db.writeRow('users', row.id, { ...row.d, departmentId: department, stationId: station }, row.p, null);
    }
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const head = await loginAgent(app, 'journalist@akhbar.tv');
    const outsider = await loginAgent(app, 'editor@akhbar.tv');
    const save = async (agent: typeof head, record: RosterPlanRecord, baseV?: number) =>
      (await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [
        { c: 'rosterPlans', op: 'upsert', id: record.id, d: record, baseV },
      ] }).expect(200)).body.results[0];
    const remove = async (agent: typeof head, id: string, baseV: number) =>
      (await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [
        { c: 'rosterPlans', op: 'delete', id, baseV },
      ] }).expect(200)).body.results[0];
    const today = stationWall(Date.now(), stationTimeZone(settings.d.defaultTimezone) || 'UTC').date;
    const future = addDaysIso(today, 2);
    const shift: RosterShiftType = { kind: 'shift', id: 'custom-news-shift', departmentId, stationId,
      label: 'وردية مسائية خاصة', start: '15:30', end: '19:30' };
    const slot = { shiftId: shift.id, label: shift.label, start: shift.start, end: shift.end, weekdays: [0, 1, 2, 3, 4, 5, 6] };
    const plan: RosterPlan = { kind: 'plan', id: 'future-news-plan', departmentId, stationId,
      employeeId: 'usr-5', startsOn: future, intervalWeeks: 1, slots: [slot] };
    expect((await save(outsider, shift)).code).toBe('FORBIDDEN');
    expect((await save(head, shift)).ok).toBe(true);
    const manual = (userId:string,dept:string,day:string) => ({id:[day,dept,'NIGHT',userId].join(':'),date:day,departmentId:dept,userId,userName:'test',shift:'NIGHT',startTime:'22:15',endTime:'03:30',shiftLabel:'مناوبة مخصصة'});
    const saveManual=async(agent:typeof head,row:ReturnType<typeof manual>)=>(await agent.post('/api/v1/data/sync').set('X-NRCS-Client','web').send({ops:[{c:'roster',op:'upsert',id:row.id,d:row}]}).expect(200)).body.results[0];
    const manualDate=addDaysIso(today,1);
    expect((await saveManual(head,manual('usr-5',departmentId,manualDate))).ok).toBe(true);
    expect((await saveManual(head,manual('usr-2',departmentId,manualDate))).code).toBe('FORBIDDEN');
    expect((await saveManual(head,manual('usr-5','montage',manualDate))).code).toBe('FORBIDDEN');
    expect((await saveManual(outsider,manual('usr-5',departmentId,addDaysIso(manualDate,1)))).code).toBe('FORBIDDEN');
    expect(projectDatabaseRoster(db,manualDate,manualDate).find(row=>row.userId==='usr-5')).toMatchObject({startTime:'22:15',endTime:'03:30'});
    // Exercise a partial leave on the next civil day of the same custom night shift.
    const employee = await loginAgent(app, db.getRow('users', 'usr-5')!.d.email);
    const leaveDay = addDaysIso(manualDate, 1);
    const period = { from: leaveDay, to: leaveDay, start: '01:00', end: '02:00' };
    const leaveRoute = '/api/v1/roster-leaves';
    const leave = (await employee.post(leaveRoute).set('X-NRCS-Client', 'web').send({ ...period, type: 'ANNUAL', reason: 'private overnight test' }).expect(201)).body;
    const reviewed = (await head.get(leaveRoute).query({ from: leaveDay, to: leaveDay, departmentId }).expect(200)).body.rows;
    const night = manual('usr-5',departmentId,manualDate);
    expect(reviewed.find((row: any) => row.id === leave.id).affectedShifts).toEqual(expect.arrayContaining([expect.objectContaining({ id: night.id, start: '22:15', end: '03:30' })]));
    expect((await outsider.get(leaveRoute).query({ from: leaveDay, to: leaveDay, departmentId }).expect(200)).body.rows).toEqual([]);
    await outsider.patch(leaveRoute + '/' + leave.id).set('X-NRCS-Client', 'web').send({ action: 'APPROVE' }).expect(404);
    await head.patch(leaveRoute + '/' + leave.id).set('X-NRCS-Client', 'web').send({ action: 'APPROVE' }).expect(200);
    expect((await employee.get(leaveRoute).query({ from: leaveDay, to: leaveDay }).expect(200)).body.rows).toEqual(expect.arrayContaining([expect.objectContaining({ id: leave.id, status: 'APPROVED' })]));
    const availability = (await head.get(leaveRoute + '/availability').query({ from: manualDate, to: leaveDay }).expect(200)).body.rows;
    expect(availability).toContainEqual({ userId: 'usr-5', ...period });
    expect(JSON.stringify(availability)).not.toContain('private overnight test');
    expect(db.getRow('roster', night.id)!.d).toMatchObject({ userId: 'usr-5', startTime: '22:15', endTime: '03:30' });
    const hidden = (await outsider.get('/api/v1/data').expect(200)).body.collections.rosterPlans ?? [];
    expect(hidden).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: shift.id })]));
    const hiddenEdit = await save(outsider, { ...shift, stationId: 'beirut' }, 1);
    expect(hiddenEdit.code).toBe('FORBIDDEN');
    expect(hiddenEdit.current).toBeUndefined();
    expect((await save(head, { ...plan, startsOn: today })).code).toBe('FORBIDDEN');
    expect((await save(head, { ...plan, employeeId: 'usr-2' })).code).toBe('FORBIDDEN');
    expect((await save(head, { ...plan, slots: [{ ...slot, start: '15:31' }] })).code).toBe('FORBIDDEN');
    const results = await Promise.all([save(head, plan), save(admin, { ...plan, id: 'duplicate-version' })]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(results.filter(result => !result.ok)).toMatchObject([{ code: 'FORBIDDEN' }]);
    const winner = results.find(result => result.ok).row;
    expect((await remove(head, winner.id, winner.v + 1)).code).toBe('CONFLICT');
    expect((await save(head, { ...plan, id: winner.id, employeeId: undefined }, winner.v)).code).toBe('FORBIDDEN');
    expect((await save(head, { ...plan, id: winner.id, startsOn: today }, winner.v)).code).toBe('FORBIDDEN');

    const started: RosterPlan = { ...plan, id: 'started-news-plan', startsOn: addDaysIso(today, -7) };
    const published = db.writeRow('rosterPlans', started.id, started, 0, headId);
    expect((await save(admin, { ...started, startsOn: future, slots: [] }, published.v)).code).toBe('FORBIDDEN');
    expect((await remove(admin, started.id, published.v)).code).toBe('FORBIDDEN');
    expect((await save(admin, { ...started, id: 'forged-past-copy' })).code).toBe('FORBIDDEN');

    const currentShift = db.getRow('rosterPlans', shift.id)!;
    expect((await remove(head, shift.id, currentShift.v)).code).toBe('FORBIDDEN');
    expect((await save(head, { ...shift, label: 'وردية معدلة', start: '16:00', archived: true }, currentShift.v)).ok).toBe(true);
    expect((await save(head, { ...plan, id: winner.id, intervalWeeks: 2 }, winner.v)).ok).toBe(true);
    const successor = { ...plan, id: 'new-version-using-snapshot', startsOn: addDaysIso(future, 1) };
    expect((await save(head, successor)).ok).toBe(true);
    expect((await save(head, { ...successor, id: 'unavailable-shift-plan', employeeId: undefined })).code).toBe('FORBIDDEN');
    const historical = projectDatabaseRoster(db, today, today).find(entry => entry.userId === 'usr-5');
    expect(historical).toMatchObject({ generatedFrom: started.id, shiftLabel: shift.label, startTime: shift.start });
    expect(handoverRosterMembers(db, { departmentId, recipientDate: today, recipientShift: 'EVENING' } as any)).toContain('usr-5');
  } finally {
    server.close();
  }
});
