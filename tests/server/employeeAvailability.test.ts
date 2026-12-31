import { describe, expect, it, vi } from 'vitest';
import { policyKey } from '../../src/server/rosterCenterPolicy';
import { DEFAULT_ROSTER_CENTER_POLICY } from '../../src/shared/rosterCenter';
import { createTestServer, loginAgent } from '../helpers';
import { employeeStateAt } from '../../src/shared/employeeAvailability';
import { onCurrentDuty } from '../../src/server/employeeAvailability';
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
      expect(data.counts).toMatchObject({unknown:4,clear:0});
      await agent.get(endpoint+'?employee=other&section=work').expect(403);
      await agent.get(endpoint+'?coverage=1&station=ist&department=cut').expect(403);
      for(const section of ['work','timeline','achievements']){
        const details=(await agent.get(endpoint+'?employee=live&section='+section).expect(200)).body.data;
        expect(details).toMatchObject({available:false,total:0,rows:[]});
      }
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

describe('employee monitoring without expanding the roster scope',()=>{
  it('sorts the complete authorised cohort before pagination and keeps the quick counters stable',async()=>{
    const server=await fixture();
    try{
      vi.setSystemTime(now);
      const {db}=server;
      const employee=db.getRow('users','live')!.d;
      for(let i=0;i<55;i++){
        const id='employee-'+i;
        db.writeRow('users',id,{...employee,id,fullName:'أ'+i},1,null);
      }
      const id='employee-54';
      db.writeRow('users',id,{...employee,id,fullName:'يحيى'},2,null);
      for(let i=0;i<3;i++)db.writeRow('tasks','late-'+i,{id:'late-'+i,stationId:'ist',title:'خبر '+i,
        assigneeId:id,status:'BLOCKED',dueDate:'2025-01-01'},1,null);
      const agent=await loginAgent(server.app,'admin@akhbar.tv');
      const query=endpoint+'?station=ist&department=desk&search='+encodeURIComponent('محرر');
      for(const sort of ['load','late']){
        const {data}=(await agent.get(query+'&sort='+sort).expect(200)).body;
        expect(data).toMatchObject({total:59,page:1,pages:2,counts:{team:59,open:2,overdue:1,blocked:1,clear:57,unknown:0}});
        expect(data.rows[0]).toMatchObject({id,stationPath:'إسطنبول',departmentPath:'التحرير',open:3,overdue:3,blocked:3,location:'station'});
      }
      const quick=(await agent.get(query+'&quick=overdue').expect(200)).body.data;
      expect(quick).toMatchObject({total:1,counts:{team:59,current:1,open:2,overdue:1}});
      expect(quick.rows.map((r:{id:string})=>r.id)).toEqual([id]);
      const pages=vi.spyOn(db,'listCollectionPageAfter');
      const detail=(await agent.get(endpoint+'?employee='+id+'&section=work').expect(200)).body.data;
      expect(pages.mock.calls.some(([collection])=>collection==='users')).toBe(false);
      pages.mockRestore();
      expect(detail).toMatchObject({employee:{id},available:true,total:3,partial:false});
      expect(detail.rows[0]).toMatchObject({overdue:true,blocked:true,ref:{nav:'tasks'}});
      await agent.get(endpoint+'?employee=suspended&section=work').expect(403);
      await agent.get(endpoint+'?picker=1&employee='+id).expect(400);
      await agent.get(endpoint+'?coverage=1&station=ist').expect(400);
      await agent.get(endpoint+'?coverage=1&station=ist&department=desk&date=2025-02-31').expect(400);
    }finally{vi.useRealTimers();await server.close();}
  });

  it('compares overnight policy with distinct staff and rejects conflicting backups',async()=>{
    const server=await fixture();
    try{
      vi.setSystemTime(now);
      const {db}=server;
      db.setMeta(policyKey({stationId:'ist',departmentId:'desk'}),JSON.stringify({
        ...DEFAULT_ROSTER_CENTER_POLICY,minCoverage:1,minCoverageByShift:{NIGHT:2},
      }));
      db.writeRow('roster','night-copy',{...night,id:'night-copy'},1,null);
      const agent=await loginAgent(server.app,'admin@akhbar.tv');
      const query=endpoint+'?coverage=1&station=ist&department=desk';
      expect((await agent.get(query).expect(200)).body.data.date).toBe('2025-01-03');
      const read=async()=>{
        const result=await agent.get(query+'&date=2025-01-02').expect(200);
        expect(result.text).not.toContain('DO-NOT-EXPOSE');
        return result.body.data.rows.find((p:{id:string})=>p.id==='NIGHT');
      };
      expect(await read()).toMatchObject({start:Date.parse('2025-01-02T19:00:00Z'),end:Date.parse('2025-01-03T03:00:00Z'),
        minimum:2,planned:2,available:1,shortage:1,candidates:[]});
      db.writeRow('roster','evening',{...night,id:'evening',shift:'EVENING',userId:'day',endTime:'21:00',startTime:'14:00'},1,null);
      expect((await read()).candidates).toMatchObject([{id:'day',canAssign:true,canMessage:true}]);
      db.writeRow('roster','conflict',{...night,id:'conflict',userId:'day',startTime:'03:15',endTime:'04:00',date:'2025-01-03'},1,null);
      expect((await read()).candidates).toEqual([]);
    }finally{vi.useRealTimers();await server.close();}
  });
  it('returns confirmed in-scope achievements and actual employee events',async()=>{
    const server=await fixture();
    try{
      vi.setSystemTime(now);
      const {db}=server;
      const manual={workDate:'2025-01-03',employeeId:'live',stationId:'ist',departmentId:'desk',status:'approved',
        templateId:'news',templateSnapshot:{title:'تقرير',fields:[]},values:{private:'SECRET-NOTE'}};
      for(const [id,fields] of Object.entries({valid:{},outside:{stationId:'bei'},former:{departmentId:'cut'},
        deleted:{deletedAt:'2025-01-02'},pending:{status:'pending'},earlier:{workDate:'2025-01-02'}})){
        db.writeRow('workLogEntries',id,{...manual,id,...fields},1,null);
      }
      const at=new Date(now-60_000).toISOString();
      for(const [id,recordedById] of [['self','live'],['proxy','day']]){
        db.writeRow('workLogEntries',id,{...manual,id,status:'pending',createdAt:at,recordedById},1,null);
      }
      db.writeRow('tasks','timeline-task',{id:'timeline-task',title:'عنصر مجدول',stationId:'ist',departmentId:'desk',
        assigneeId:'live',status:'IN_PROGRESS',statusHistory:[
          {byId:'live',at,status:'IN_PROGRESS',reason:'SECRET-NOTE',byName:'PRIVATE-ALIAS'},
          {byId:'day',at,status:'OPEN',reason:'SECRET-NOTE'},
          {byId:'live',at:new Date(now+60_000).toISOString(),status:'DONE'}]},1,null);
      const agent=await loginAgent(server.app,'admin@akhbar.tv');
      const q=endpoint+'?employee=live&days=1&section=';
      const achievements=await agent.get(q+'achievements').expect(200);
      expect(achievements.body.data).toMatchObject({available:true,total:1,rows:[{at:'2025-01-03',title:'تقرير'}]});
      const timeline=await agent.get(q+'timeline').expect(200);
      expect(timeline.body.data.rows.filter((r:{source:string})=>r.source==='مهمة تحريرية')).toMatchObject([{at,title:'عنصر مجدول'}]);
      expect(timeline.body.data.rows.filter((r:{source:string})=>r.source==='سجل العمل')).toMatchObject([{at,title:'تقرير'}]);
      for(const response of [achievements,timeline]){
        expect(response.text).not.toContain('SECRET-NOTE');
        expect(response.text).not.toContain('PRIVATE-ALIAS');
      }
    }finally{vi.useRealTimers();await server.close();}
  });

  it('distinguishes a field point and never reconstructs ancestors outside the delegated path',async()=>{
    const server=await fixture();
    try{
      const {db}=server;
      const settings=db.getRow('settings','singleton')!;
      db.writeRow('settings','singleton',{...settings.d,stations:[...settings.d.stations,
        {id:'field',name:'المدينة',kind:'field',parentStationId:'ist'}],
        departments:[...settings.d.departments,{id:'west',name:'الغرب',parentId:'desk'}]},settings.p,null);
      const user=db.getRow('users','live')!.d;
      db.writeRow('users','field-member',{...user,id:'field-member',stationId:'field',departmentId:'west'},1,null);
      const admin=await loginAgent(server.app,'admin@akhbar.tv');
      const branch=(await admin.get(endpoint+'?location=field').expect(200)).body.data;
      expect(branch).toMatchObject({total:1,rows:[{id:'field-member',location:'field',stationPath:'إسطنبول / المدينة',
        departmentPath:'التحرير / الغرب'}]});
      expect((await admin.get(endpoint+'?location=station&station=field').expect(200)).body.data.total).toBe(0);
      const person=db.getRow('users','usr-3')!;
      db.writeRow('users',person.id,{...person.d,stationId:'bei',departmentId:'cut',role:'EDITOR',
        customPermissions:['reports.view_admin','users.view']},person.p,null);
      db.setMeta('management.oversight.v1.'+person.id,JSON.stringify({id:person.id,supervisor:person.id,
        observerDepartment:'cut',stations:['field'],departments:['west'],enabled:true,annotate:false,
        exportable:false,sources:['roster'],covered:['roster'],version:1}));
      const agent=await loginAgent(server.app,'journalist@akhbar.tv');
      const limited=await agent.get(endpoint).expect(200);
      expect(limited.body.data).toMatchObject({total:1,rows:[{id:'field-member',stationPath:'المدينة',departmentPath:'الغرب'}]});
      expect(limited.text).not.toContain('إسطنبول');
      expect(limited.text).not.toContain('التحرير');
      await agent.get(endpoint+'?employee=live&section=timeline').expect(403);
    }finally{await server.close();}
  });
  it('does not infer a deficit without a published schedule and respects specialty and date-only deadlines',async()=>{
    const server=await fixture();
    try{
      vi.setSystemTime(now);
      const {db}=server;
      db.setMeta(policyKey({stationId:'ist',departmentId:'desk'}),JSON.stringify({
        ...DEFAULT_ROSTER_CENTER_POLICY,minCoverage:3,
      }));
      const admin=await loginAgent(server.app,'admin@akhbar.tv');
      const blank=await admin.get(endpoint+'?coverage=1&station=ist&department=desk&date=2025-01-06').expect(200);
      for(const row of blank.body.data.rows)expect(row).toMatchObject({minimum:3,planned:null,available:null,shortage:null,candidates:[]});
      for(const [id,dueDate] of [['yesterday','2025-01-02'],['today','2025-01-03']]){
        db.writeRow('tasks',id,{id,stationId:'ist',departmentId:'desk',title:id,assigneeId:'day',status:'IN_PROGRESS',dueDate},1,null);
      }
      const result=await admin.get(endpoint+'?work=overdue&specialty='+encodeURIComponent('محرر')).expect(200);
      expect(result.body.data).toMatchObject({total:1,rows:[{id:'day',open:2,overdue:1}]});
    }finally{vi.useRealTimers();await server.close();}
  });
  it('paginates deduplicated employee events and rejects work from another scope',async()=>{
    const server=await fixture();
    try{
      vi.setSystemTime(now);
      const {db}=server;
      const changes=Array.from({length:23},(_,i)=>({at:new Date(now-i*60000).toISOString(),byId:'live',status:'IN_PROGRESS'}));
      const task={title:'نص خبر',stationId:'ist',departmentId:'desk',assigneeId:'live',status:'IN_PROGRESS',
        statusHistory:[...changes,changes[0]]};
      db.writeRow('tasks','updates',{...task,id:'updates'},1,null);
      db.writeRow('tasks','moved',{...task,id:'moved',stationId:'bei',title:'FORMER-STATION'},1,null);
      const agent=await loginAgent(server.app,'admin@akhbar.tv');
      const q=endpoint+'?employee=live&section=timeline';
      const first=(await agent.get(q).expect(200)).body.data;
      const last=(await agent.get(q+'&page=2').expect(200)).body.data;
      expect(first).toMatchObject({total:23,page:1,pages:2,employee:{open:2}});
      expect(last.rows).toHaveLength(3);
      expect(first.rows[0].at).toBe(changes[0].at);
      expect(last.rows.at(-1).at).toBe(changes.at(-1)?.at);
      const rows=[...first.rows,...last.rows];
      expect(new Set(rows.map(r=>r.id)).size).toBe(23);
      expect(JSON.stringify(rows)).not.toContain('FORMER-STATION');
    }finally{vi.useRealTimers();await server.close();}
  });

  it('enforces independent work-log and workload permissions, merges linked deliveries and removes access on revocation',async()=>{
    const server=await fixture();
    try{
      vi.setSystemTime(now);
      const {db}=server;
      const user=db.getRow('users','usr-3')!;
      db.writeRow('users',user.id,{...user.d,stationId:'ist',departmentId:'cut',role:'EDITOR',
        customPermissions:['reports.view_admin','users.view','workLog.view','tasks.view','workload.view_all']},user.p,null);
      const base={id:user.id,supervisor:user.id,observerDepartment:'cut',stations:['ist'],departments:['desk'],
        enabled:true,annotate:false,exportable:false,covered:['roster','workLog','tasks','production'],version:1};
      const grant=(sources:string[])=>db.setMeta('management.oversight.v1.'+user.id,JSON.stringify({...base,sources}));
      const task={id:'linked',stationId:'ist',departmentId:'desk',title:'ACTUAL-TITLE',assigneeId:'live',
        status:'COMPLETED',completedAt:new Date(now-30000).toISOString()};
      db.writeRow('tasks',task.id,task,1,null);
      const record={id:'valid-link',employeeId:'live',workDate:'2025-01-03',stationId:'ist',departmentId:'desk',status:'approved',
        templateId:'news',templateSnapshot:{title:'تقرير',fields:[]},values:{private:'PRIVATE-VALUE'},source:{kind:'task',id:'linked'}};
      db.writeRow('workLogEntries',record.id,record,1,null);
      db.writeRow('tasks','desk-task',{...task,id:'desk-task',status:'IN_PROGRESS',title:'visible'},1,null);
      const agent=await loginAgent(server.app,'journalist@akhbar.tv');
      const path=endpoint+'?employee=live&section=';
      grant(['roster','workLog']);
      const report=await agent.get(path+'achievements').expect(200);
      expect(report.body.data).toMatchObject({available:true,total:1,rows:[{title:'تقرير'}]});
      expect(report.text).not.toContain('PRIVATE-VALUE');
      expect(report.text).not.toContain('ACTUAL-TITLE');
      expect((await agent.get(path+'work').expect(200)).body.data).toMatchObject({available:false,rows:[]});
      grant(['roster','tasks']);
      expect((await agent.get(path+'achievements').expect(200)).body.data).toMatchObject({available:false,rows:[]});
      const work=(await agent.get(path+'work').expect(200)).body.data;
      expect(work).toMatchObject({available:true,total:1,rows:[{title:'visible'}]});
      grant(['tasks']);
      await agent.get(path+'work').expect(403);
    }finally{vi.useRealTimers();await server.close();}
  });

  it('uses the same confirmed current shift for the duty filter, quick filter and counter',async()=>{
    const server=await fixture();
    try{
      vi.setSystemTime(now);
      const admin=await loginAgent(server.app,'admin@akhbar.tv');
      const list=endpoint+'?station=ist&department=desk';
      const all=(await admin.get(list).expect(200)).body.data;
      expect(all.counts.current).toBe(1);
      for(const query of ['&duty=current','&quick=current','&duty=current&quick=current']){
        const data=(await admin.get(list+query).expect(200)).body.data;
        expect(data.total).toBe(all.counts.current);
        expect(data.rows.map((row:{id:string})=>row.id)).toEqual(['live']);
      }
      expect(onCurrentDuty({duty:'current',onLeave:null})).toBe(false);
      expect(onCurrentDuty({duty:'unknown',onLeave:false})).toBe(false);
    }finally{vi.useRealTimers();await server.close();}
  });
  it('tracks just the current desk owner without rewriting authorship or exposing assignments outside the cohort',async()=>{
    const server=await fixture();
    try{
      vi.setSystemTime(now);
      const {db}=server;
      const claim=(userId:string)=>({userId,userName:userId,at:new Date(now-60000).toISOString()});
      const article={stationId:'ist',departmentId:'desk',status:'IN_PROGRESS',authorId:'without'};
      const assigned={...article,deskAssignment:claim('day'),deskReceipt:claim('night-user')};
      const examples={
        author:article,assigned,receipt:{...article,deskReceipt:claim('night-user')},
        corrected:{...assigned,status:'NEEDS_REVISION',revisionFollowup:{...claim('night-user'),completedAt:new Date(now).toISOString()}},
        correcting:{...assigned,status:'NEEDS_REVISION',revisionFollowup:claim('night-user')},
        field:{...assigned,status:'UNDER_REVIEW',content:'',deskAlertCount:1},
        waiting:{...article,status:'UNDER_REVIEW'},closed:{...assigned,status:'PUBLISHED'},
        elsewhere:{...article,deskAssignment:claim('other')},otherTeam:{...article,deskAssignment:claim('cut')},
        transferred:{...assigned,stationId:'bei'},suspended:{...article,deskAssignment:claim('suspended')},
      };
      for(const [id,story] of Object.entries(examples))db.writeRow('news','desk-'+id,{...story,id:'desk-'+id,title:id},1,null);
      const admin=await loginAgent(server.app,'admin@akhbar.tv');
      const list=endpoint+'?station=ist&department=desk';
      const all=(await admin.get(list).expect(200)).body.data;
      for(const [id,expected] of Object.entries({day:['assigned','corrected','field'],'night-user':['correcting','receipt'],without:['author']})){
        expect(all.rows.find((row:{id:string})=>row.id===id).open).toBe(expected.length);
        const details=(await admin.get(list+'&employee='+id+'&section=work').expect(200)).body.data;
        expect(details.rows.map((row:{title:string})=>row.title).sort()).toEqual(expected);
      }
      expect(db.getRow('news','desk-assigned')!.d.authorId).toBe('without');
      const empty=(await admin.get(endpoint+'?employee=other&section=work').expect(200)).body.data;
      expect(empty.rows).toEqual([]);
    }finally{vi.useRealTimers();await server.close();}
  });
});

describe('staff monitoring across organisational boundaries',()=>{
  async function organization(kind:'point'|'branch'|'oversight'){
    const server=await fixture();
    vi.setSystemTime(now);
    const {db}=server;
    const viewer=db.getRow('users','usr-3')!;
    const settings=db.getRow('settings','singleton')!;
    db.writeRow('settings','singleton',{...settings.d,stations:[
      {id:'ist',name:'المقر',isMain:true},{id:'bei',name:'المحطة الأخرى'},
      {id:'point',kind:'field',name:'نقطة المدينة',parentStationId:'ist',linkedIds:['sibling']},
      {id:'sibling',kind:'field',name:'نقطة أخرى',parentStationId:'ist',linkedIds:['point']}],
      departments:[
        {id:'cut',name:'المونتاج'},
        {id:'desk',name:'الإدارة الأم',stationIds:['ist','point','sibling'],headUserId:'usr-2'},
        {id:'unit',name:'الفرع',parentId:'desk',stationIds:['point','ist'],headUserId:kind==='branch'?viewer.id:'usr-2'},
        {id:'west',name:'الغرب',parentId:'unit',stationIds:['point']},
        {id:'office',name:'مكتب المقر',parentId:'unit',stationIds:['ist']},
        {id:'east',name:'فرع مستقل',parentId:'unit',stationIds:['point'],headUserId:'usr-2'},
      ]},settings.p,null);
    const manager=kind==='point'?{stationId:'point',departmentId:'cut',role:'STATION_MANAGER',customPermissions:['workLog.view']}:
      kind==='branch'?{stationId:'ist',departmentId:'unit',role:'EDITOR',customPermissions:['tasks.view','workLog.view','workload.view_department']}:
      {stationId:'bei',departmentId:'cut',role:'EDITOR',customPermissions:['reports.view_admin','users.view','workLog.view','tasks.view','workload.view_all']};
    db.writeRow('users',viewer.id,{...viewer.d,...manager},viewer.p,null);
    const grant=(enabled:boolean)=>db.setMeta('management.oversight.v1.'+viewer.id,JSON.stringify({
      supervisor:viewer.id,observerDepartment:'cut',departments:['west'],stations:['point'],
      sources:['roster','workLog','tasks'],covered:['roster','workLog','tasks'],enabled,version:1,
      exportable:false,annotate:false}));
    if(kind==='oversight')grant(true);
    for(const [id,stationId,departmentId] of [['point-user','point','west'],['sibling-user','sibling','desk'],
      ['office-user','ist','office'],['independent-user','point','east']]){
      const u=db.getRow('users','live')!.d;
      db.writeRow('users',id,{...u,id,fullName:id,stationId,departmentId,jobTitle:'تخصص '+id},1,null);
      db.writeRow('roster',id,{...night,id,userId:id,stationId,departmentId},1,null);
      db.writeRow('tasks',id,{id,title:'مهمة '+id,stationId,departmentId,assigneeId:id,status:'IN_PROGRESS',
        statusHistory:[{byId:id,at:new Date(now-60_000).toISOString(),status:'IN_PROGRESS'}]},1,null);
      db.writeRow('workLogEntries',id,{id,stationId,departmentId,employeeId:id,status:'approved',
        templateSnapshot:{title:'عمل '+id},workDate:'2025-01-03'},1,null);
    }
    db.setMeta(policyKey({stationId:'point',departmentId:'west'}),JSON.stringify({
      ...DEFAULT_ROSTER_CENTER_POLICY,minCoverage:2,
    }));
    const agent=await loginAgent(server.app,'journalist@akhbar.tv');
    return {agent,server,grant};
  }

  const exact='?station=point&department=west';
  const calls=[exact,exact+'&employee=point-user&section=work',exact+'&employee=point-user&section=timeline',
    exact+'&employee=point-user&section=achievements',exact+'&coverage=1&date=2025-01-02'];
  async function verifyPoint(agent:Awaited<ReturnType<typeof loginAgent>>){
    const data=[];
    for(const query of calls){
      const response=await agent.get(endpoint+query).expect(200);
      expect(response.text).not.toMatch(/(sibling|office|independent)-user/);
      data.push(response.body.data);
    }
    expect(data[0]).toMatchObject({total:1,counts:{current:1,open:1},specialties:['تخصص point-user'],
      rows:[{id:'point-user',location:'field',station:'point',department:'west',open:1}]});
    for(const section of data.slice(1,4)){
      expect(section.employee).toEqual(data[0].rows[0]);
      expect(section).toMatchObject({available:true,total:1});
      expect(section.rows[0].title).toContain('point-user');
    }
    expect(data[4].rows.find((r:{id:string})=>r.id==='NIGHT')).toMatchObject({planned:1,available:1,minimum:2,shortage:1});
  }
  it('keeps a point manager within the assigned point, excluding its parent and cooperative sibling',async()=>{
    const {server,agent}=await organization('point');
    try{
      const directory=(await agent.get(endpoint).expect(200)).body.data;
      expect(directory.stations).toEqual([{id:'point',name:'نقطة المدينة',kind:'field',path:'نقطة المدينة'}]);
      expect(directory.rows.every((r:{station:string})=>r.station==='point')).toBe(true);
      await verifyPoint(agent);
      await agent.get(endpoint+'?employee=sibling-user&section=work').expect(403);
      await agent.get(endpoint+'?station=ist&department=office&coverage=1').expect(403);
    }finally{vi.useRealTimers();await server.close();}
  });
  it('shows a branch chief only inherited teams in the selected location and excludes separately led branches',async()=>{
    const {server,agent}=await organization('branch');
    try{
      const team=await agent.get(endpoint).expect(200);
      expect(team.body.data.departments.map((d:{id:string})=>d.id)).toEqual(['unit','west','office']);
      expect(team.text).not.toMatch(/الإدارة الأم|فرع مستقل|independent-user/);
      await verifyPoint(agent);
      await agent.get(endpoint+'?employee=independent-user&section=timeline').expect(403);
      await agent.get(endpoint+'?station=point&department=east&coverage=1').expect(403);
      const fields=(await agent.get(endpoint+'?location=field').expect(200)).body.data;
      expect(fields.departments.map((d:{id:string})=>d.id)).toEqual(['unit','west']);
      expect(fields.rows).toMatchObject([{id:'point-user',departmentPath:'الفرع / الغرب'}]);
      const stations=(await agent.get(endpoint+'?location=station').expect(200)).body.data;
      expect(stations.departments.map((d:{id:string})=>d.id)).toEqual(['unit','office']);
    }finally{vi.useRealTimers();await server.close();}
  });
  it('applies a functional grant to every read and revokes all surfaces inside the same session',async()=>{
    const {agent,server,grant}=await organization('oversight');
    try{
      const list=(await agent.get(endpoint).expect(200)).body.data;
      expect(list).toMatchObject({delegated:true,stations:[{id:'point',path:'نقطة المدينة'}],departments:[{id:'west',path:'الغرب'}]});
      await verifyPoint(agent);
      await agent.get(endpoint+'?employee=independent-user&section=work').expect(403);
      await agent.get(endpoint+'?station=point&department=east&coverage=1').expect(403);
      grant(false);
      expect((await agent.get(endpoint+'?check=1').expect(200)).body.data.available).toBe(false);
      for(const query of ['',...calls,'?picker=1'])await agent.get(endpoint+query).expect(403);
    }finally{vi.useRealTimers();await server.close();}
  });
});
it('keeps a small station workload complete beyond 12,000 unrelated station records', async () => {
  const server = await fixture();
  try {
    const { db } = server;
    const stamp = new Date(now).toISOString();
    db.transaction(() => {
      for (let i = 0; i < 12001; i += 100) {
        const parameters: string[] = [];
        const placeholders = Array.from({length: Math.min(100, 12001-i)}, (_, j) => {
          const id = 'foreign-task-' + String(i+j).padStart(5, '0');
          parameters.push(id, JSON.stringify({id, stationId:'bei', title:'FOREIGN-NOISE', assigneeId:'live', status:'IN_PROGRESS'}), stamp, stamp);
          return "('tasks',?,?,-1,1,1,0,?,?)";
        });
        (db as any).db.prepare('INSERT INTO entities (collection,id,data,position,version,rev,deleted,created_at,updated_at) VALUES ' + placeholders.join(',')).run(...parameters);
      }
    });
    vi.setSystemTime(now);
    const agent = await loginAgent(server.app, 'admin@akhbar.tv');
    const response = await agent.get(endpoint+'?employee=live&section=work').expect(200);
    expect(response.body.data).toMatchObject({available:true,partial:false,total:1,rows:[{ref:{nav:'tasks',id:'live-task'}}]});
    expect(response.text).not.toContain('FOREIGN-NOISE');
    db.writeRow('tasks','historical-delivery',{id:'historical-delivery',stationId:'ist',departmentId:'desk',
      assignedToId:'live',title:'تسليم سابق',status:'COMPLETED',completedAt:stamp},1,null);
    db.writeRow('tasks','foreign-delivery',{id:'foreign-delivery',stationId:'bei',departmentId:'desk',
      assignedToId:'live',title:'FOREIGN-TRANSFER',status:'COMPLETED',completedAt:stamp},1,null);
    const achievements=await agent.get(endpoint+'?employee=live&section=achievements&days=1').expect(200);
    expect(achievements.body.data).toMatchObject({available:true,partial:false,total:1,rows:[{id:'delivery/task:historical-delivery'}]});
    expect(achievements.text).not.toContain('FOREIGN-TRANSFER');
    // A durable snapshot belongs to the original station even when its task
    // has since transferred; resolve the source policy by ID as before.
    db.writeRow('workLogCompletions','task:foreign-delivery',{id:'task:foreign-delivery',
      employeeId:'live',stationId:'ist',departmentId:'desk',title:'تسليم تاريخي',
      completedAt:stamp,source:{kind:'task',id:'foreign-delivery'}},1,null);
    const retained=await agent.get(endpoint+'?employee=live&section=achievements&days=1').expect(200);
    expect(retained.body.data).toMatchObject({available:true,partial:false,total:2});
    expect(retained.body.data.rows.map((row:{id:string})=>row.id).sort()).toEqual([
      'delivery/task:foreign-delivery','delivery/task:historical-delivery']);
  } finally { vi.useRealTimers(); await server.close(); }
}, 90_000);
