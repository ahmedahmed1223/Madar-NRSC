import { expect, it } from 'vitest';
import { departmentsOf } from '../../src/shared/departments';
import { rosterEntryId, shiftAtClock, type RosterEntry } from '../../src/shared/roster';
import type { RosterCenterResponse } from '../../src/shared/rosterCenter';
import { createTestServer, loginAgent } from '../helpers';

it('department head can publish scoped custom shifts, excluding unrelated users, overnight leave and recurring plans; delegate only drafts', async () => {
  const server = await createTestServer();
  try {
    const db = server.db;
    const route = '/api/v1/roster-center';
    const headers = { 'X-NRCS-Client': 'web' };
    const stationId = 'gaza';
    const departmentId = 'control';
    const scope = { stationId, departmentId };
    const window = { ...scope, from: '2099-01-05', to: '2099-01-11' };
    const setting = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', setting.id, { ...setting.d, departments: departmentsOf(setting.d).map(d =>
      d.id === departmentId ? { ...d, headUserId: 'usr-3', stationIds: ['gaza','beirut'] } : d),
      stations: [{id:'gaza',name:'غزة',linkedIds:[]},{id:'beirut',name:'بيروت',linkedIds:[]}] }, setting.p, null);
    const update = (id: string, input: Record<string,unknown>) => {
      const row = db.getRow('users', id)!;
      db.writeRow('users', id, {...row.d,...input},row.p,null);
      return db.getRow('users',id)!.d;
    };
    const chief = update('usr-3', scope);
    const staff = update('usr-6', scope);
    const foreign = update('usr-2', {departmentId,stationId:'beirut'});
    const outside = update('usr-4', {departmentId:'montage',stationId,role:'REPORTER',customRoleId:undefined,customPermissions:[]});
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const head = await loginAgent(server.app, chief.email);
    const worker = await loginAgent(server.app, staff.email);
    const outsider = await loginAgent(server.app, outside.email);
    const policy = {mode:'flex',workingDays:[0,1,2,3,4,5,6],restDays:[],minCoverage:0,delegateUserIds:[staff.id]};
    await head.put(route+'/policy').set(headers).send({...scope,policy}).expect(200);
    await head.put(route+'/policy').set(headers).send({...scope,policy:{...policy,delegateUserIds:[outside.id]}}).expect(400);
    await head.get(route).query({...window,departmentId:'montage'}).expect(403);
    await head.get(route).query({...window,stationId:'beirut'}).expect(403);
    await outsider.get(route).query(window).expect(403);
    const read = async () => (await head.get(route).query(window).expect(200)).body as RosterCenterResponse;
    expect((await read()).members.map(r=>r.id).sort()).toEqual([chief.id,staff.id].sort());
    const make = (uid:string, date:string, startTime:string,endTime:string,assignmentId:string) => {
      const r: Omit<RosterEntry,'id'> = {...scope,userId:uid,date,shift:shiftAtClock(startTime),shiftLabel:'اختبار',startTime,endTime,assignmentId,userName:'غير موثوق'};
      return {...r,id:rosterEntryId(r)};
    };
    const day = window.from;
    const night = make(staff.id,day,'23:15','05:30','night');
    const other = make(chief.id,day,'23:15','05:30','group');
    await head.put(route+'/draft').set(headers).send({...window,revision:0,entries:[make(foreign.id,day,'23:15','05:30','foreign')]}).expect(400);
    await worker.put(route+'/draft').set(headers).send({...window,revision:0,entries:[make(outside.id,day,'23:15','05:30','outside')]}).expect(400);
    await worker.put(route+'/draft').set(headers).send({...window,revision:0,entries:[night,other]}).expect(200);
    expect((await worker.get(route).query(window).expect(200)).body.canManagePolicy).toBe(false);
    await worker.post(route+'/publish').set(headers).send({...window,revision:1}).expect(403);
    await worker.put(route+'/policy').set(headers).send({...scope,policy}).expect(403);
    expect(db.getRow('roster',night.id)).toBeNull();
    const leave = (await worker.post('/api/v1/roster-leaves').set(headers).send({from:'2099-01-06',to:'2099-01-06',start:'01:00',end:'02:00',type:'ANNUAL'}).expect(201)).body;
    await admin.patch('/api/v1/roster-leaves/'+leave.id).set(headers).send({action:'APPROVE'}).expect(200);
    expect((await read()).conflicts).toEqual(expect.arrayContaining([expect.objectContaining({kind:'leave',entryId:night.id})]));
    await head.post(route+'/publish').set(headers).send({...window,revision:1}).expect(409);
    expect(db.getRow('roster',other.id)).toBeNull();
    // Recurring shifts must not be silently replaced by a same-day draft.
    const recurring = {kind:'plan',id:'head-existing-plan',...scope,employeeId:staff.id,startsOn:window.from,
      intervalWeeks:1,slots:[{shiftId:'MORNING',label:'خطة متكررة',start:'06:00',end:'10:00',weekdays:[0,1,2,3,4,5,6]}]};
    db.writeRow('rosterPlans',recurring.id,recurring,-10,null);
    const exception = make(staff.id,'2099-01-07','19:00','23:00','would-suppress');
    await head.put(route+'/draft').set(headers).send({...window,revision:1,entries:[exception,other]}).expect(200);
    expect((await read()).conflicts).toEqual(expect.arrayContaining([expect.objectContaining({kind:'existing-plan',entryId:exception.id})]));
    await head.post(route+'/publish').set(headers).send({...window,revision:2}).expect(409);
    expect(db.getRow('roster',other.id)).toBeNull();
    await head.put(route+'/draft').set(headers).send({...window,revision:2,entries:[other]}).expect(200);
    await head.post(route+'/publish').set(headers).send({...window,revision:3}).expect(200);
    expect(db.getRow('roster',other.id)?.d).toMatchObject({userId:chief.id,userName:chief.fullName,stationId,departmentId});
    expect(db.getRow('roster',exception.id)).toBeNull();
    await head.put(route+'/policy').set(headers).send({...scope,policy:{...policy,delegateUserIds:[]}}).expect(200);
    await worker.get(route).query(window).expect(403);
  } finally { server.close(); }
});
