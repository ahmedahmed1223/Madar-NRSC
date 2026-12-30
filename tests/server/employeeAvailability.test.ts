import { describe, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { employeeStateAt } from '../../src/shared/employeeAvailability';
import type { RosterEntry } from '../../src/shared/roster';

const endpoint='/api/v1/reports/availability';
const now=Date.parse('2025-01-02T21:30:00.000Z'); // 00:30 in Istanbul
const night:RosterEntry={id:'night',userId:'night-user',stationId:'ist',departmentId:'desk',
  date:'2025-01-02',shift:'NIGHT',userName:'night',notes:'DO-NOT-EXPOSE'};
const part={userId:night.userId,from:'2025-01-03',to:'2025-01-03',start:'00:00',end:'01:00'};

async function fixture(){
  const server=await createTestServer();
  const db=server.db;
  const settings=db.getRow('settings','singleton')!;
  db.writeRow('settings','singleton',{...settings.d,defaultTimezone:'Europe/Istanbul',
    stations:[{id:'ist',name:'إسطنبول'},{id:'bei',name:'بيروت'}],
    departments:[{id:'desk',name:'التحرير'},{id:'cut',name:'المونتاج'}]},settings.p,null);
  const base=db.getRow('users','usr-4')!.d;
  for(const id of ['night-user','live','day','without','cut','other','suspended']){
    db.writeRow('users',id,{...base,id,fullName:'مسؤول '+id,stationId:id==='other'?'bei':'ist',
      departmentId:id==='cut'?'cut':'desk',jobTitle:'محرر',isActive:id!=='suspended'},1,null);
  }
  for(const row of [night,{...night,id:'night2',userId:'live'},
    {...night,id:'day',userId:'day',date:'2025-01-03',shift:'MORNING'},
    {...night,id:'invalid',userId:'without',departmentId:'cut'}])db.writeRow('roster',row.id,row,1,null);
  db.setMeta('roster:leave:v1:'+Buffer.from(night.userId).toString('base64url'),JSON.stringify([
    {...part,status:'APPROVED',stationId:'ist',departmentId:'desk',reason:'DO-NOT-EXPOSE',type:'SICK'},
  ]));
  db.setMeta('roster:leave:v1:'+Buffer.from('day').toString('base64url'),JSON.stringify([
    {...part,userId:'day',start:'06:30',end:'09:00',status:'APPROVED',stationId:'ist',departmentId:'desk'},
  ]));
  db.writeRow('tasks','live-task',{id:'live-task',assigneeId:'live',title:'DO-NOT-EXPOSE',status:'IN_PROGRESS',stationId:'ist'},1,null);
  return server;
}

describe('availability keeps connectivity separate from roster and leave',()=>{
  it('handles partial leave, midnight, the exact 5-minute boundary, different zones and missing evidence',()=>{
    const test=(at:number,zone='Europe/Istanbul')=>employeeStateAt(at,zone,new Date(now-300000).toISOString(),[night],[part],false);
    expect(test(now)).toMatchObject({session:'recent',duty:'current',onLeave:true});
    expect(test(now+1)).toMatchObject({session:'idle',duty:'current',onLeave:true});
    expect(test(now,'UTC')).toMatchObject({duty:'outside',onLeave:false});
    expect(test(now+30*60_000)).toMatchObject({duty:'current',onLeave:false});
    expect(employeeStateAt(now,'UTC',undefined,[],[],false)).toMatchObject({duty:'unknown',session:'none'});
    expect(employeeStateAt(now,'UTC','invalid',[],[],true)).toMatchObject({duty:'outside',session:'unknown'});
    expect(employeeStateAt(now,'Europe/Istanbul',undefined,[night],[],true,false)).toMatchObject({duty:'unknown'});
  });

  it('counts people once across devices, isolates sensitive fields and reports leave overlap without asserting availability',async()=>{
    const server=await fixture();
    try{
      const {db}=server;
      vi.setSystemTime(now-6*60_000);
      for(const user of ['night-user','day','suspended'])db.createSession('first-'+user,user,3600000,'192.0.2.33','DO-NOT-EXPOSE');
      db.createSession('expired','without',30000,undefined,undefined);
      vi.setSystemTime(now);
      for(const user of ['night-user','live'])db.createSession('second-'+user,user,3600000,'192.0.2.33','DO-NOT-EXPOSE');
      const admin=await loginAgent(server.app,'admin@akhbar.tv');
      expect((await admin.get(endpoint+'?check=1').expect(200)).body.data.available).toBe(true);
      const response=await admin.get(endpoint+'?station=ist&department=desk').expect(200).expect('Cache-Control',/no-store/);
      const {data}=response.body;
      expect(data).toMatchObject({zone:'Europe/Istanbul',total:4,counts:{recent:2,current:1,onLeave:1,upcoming:1,overlap:1,backup:1}});
      expect(data.rows).toEqual(expect.arrayContaining([
        expect.objectContaining({id:'night-user',session:'recent',duty:'current',onLeave:true,backup:false}),
        expect.objectContaining({id:'live',session:'recent',duty:'current',open:1,backup:true}),
        expect.objectContaining({id:'day',session:'idle',duty:'outside',onLeave:false}),
        expect.objectContaining({id:'without',session:'none',duty:'unknown'}),
      ]));
      for(const text of ['suspended','DO-NOT-EXPOSE','192.0.2.33','SICK','first-','email','device'])expect(response.text).not.toContain(text);
      const available=(await admin.get(endpoint+'?duty=backup&station=ist').expect(200)).body.data;
      expect(available.rows.map((r:{id:string})=>r.id)).toEqual(['live']);
      const picker=await admin.get(endpoint+'?picker=1&station=ist').expect(200);
      expect(picker.body.data.rows).toContainEqual({id:'night-user',session:'recent',duty:'current',onLeave:true});
      expect(picker.text).not.toContain('lastSeen');
      expect(picker.text).not.toContain('name');
      await admin.get(endpoint+'?showPrivate=1').expect(400);
      await admin.get(endpoint+'?station=xxx').expect(403);
    }finally{vi.useRealTimers();await server.close();}
  });
  it('isolates assigned oversight to the selected station and department, revokes immediately and does not grant workload',async()=>{
    const server=await fixture();
    try{
      const {db}=server;
      const person=db.getRow('users','usr-3')!;
      db.writeRow('users',person.id,{...person.d,stationId:'bei',departmentId:'cut',role:'EDITOR',
        customPermissions:['reports.view_admin','users.view','!roster.manage','!workload.view','!workload.view_all','!workload.view_department']},person.p,null);
      const agent=await loginAgent(server.app,'journalist@akhbar.tv');
      expect((await agent.get(endpoint+'?check=1').expect(200)).body.data.available).toBe(false);
      await agent.get(endpoint).expect(403);
      const grant={id:person.id,supervisor:person.id,observerDepartment:'cut',stations:['ist'],departments:['desk'],
        enabled:true,annotate:false,exportable:false,sources:['roster'],covered:['roster'],version:1};
      const key='management.oversight.v1.'+person.id;
      db.setMeta(key,JSON.stringify(grant));
      const {data}=(await agent.get(endpoint).expect(200)).body;
      expect(data.total).toBe(4);
      expect(data.delegated).toBe(true);
      expect(data.rows.every((r:{department:string;station:string;open:number|null})=>r.department==='desk'&&r.station==='ist'&&r.open===null)).toBe(true);
      await agent.get(endpoint+'?department=cut').expect(403);
      await agent.get(endpoint+'?station=bei').expect(403);
      db.setMeta(key,JSON.stringify({...grant,enabled:false}));
      await agent.get(endpoint+'?picker=1').expect(403);
    } finally{await server.close();}
  });
  it('does not equate editorial permissions with HR oversight and narrows a lead to the department they manage',async()=>{
    const server=await fixture();
    try{
      const {db}=server;
      const person=db.getRow('users','usr-3')!;
      db.writeRow('users',person.id,{...person.d,stationId:'ist',departmentId:'desk',role:'EDITOR'},person.p,null);
      const agent=await loginAgent(server.app,'journalist@akhbar.tv');
      await agent.get(endpoint).expect(403);
      const settings=db.getRow('settings','singleton')!;
      db.writeRow('settings','singleton',{...settings.d,departments:[
        {id:'desk',name:'التحرير',headUserId:person.id,stationIds:['ist']},{id:'cut',name:'المونتاج'},
      ]},settings.p,null);
      const response=await agent.get(endpoint).expect(200);
      expect(response.body.data.rows.every((r:{department:string})=>r.department==='desk')).toBe(true);
      await agent.get(endpoint+'?department=cut').expect(403);
      await agent.get(endpoint+'?station=bei').expect(403);
      db.writeRow('users',person.id,{...person.d,stationId:'ist',departmentId:'cut',role:'EDITOR',customPermissions:[
        'users.view','reports.view_admin','roster.manage']},person.p,null);
      const hr=await agent.get(endpoint+'?department=cut').expect(200);
      expect(hr.body.data.rows.some((r:{id:string})=>r.id==='cut')).toBe(true);
    }finally{await server.close();}
  });
  it('limits a station manager to their own station despite reciprocal cooperation links',async()=>{
    const server=await fixture();
    try{
      const person=server.db.getRow('users','usr-3')!;
      server.db.writeRow('users',person.id,{...person.d,stationId:'ist',departmentId:'cut',role:'STATION_MANAGER'},person.p,null);
      const agent=await loginAgent(server.app,'journalist@akhbar.tv');
      const response=await agent.get(endpoint).expect(200);
      expect(response.body.data.stations.map((s:{id:string})=>s.id)).toEqual(['ist']);
      expect(response.text).not.toContain('مسؤول other');
      await agent.get(endpoint+'?station=bei').expect(403);
    }finally{await server.close();}
  });
});
