import { describe, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const headers = { 'X-NRCS-Client': 'web' };
const base = '/api/v1/hr';
const leaves = '/api/v1/roster-leaves';
const scope = { stationId: 'gaza', departmentId: 'newsroom' };
const period = { periodFrom: '2037-01-01', periodTo: '2037-12-31' };
const type = { id: 'ANNUAL', label: 'إجازة سنوية تجريبية', unit: 'DAYS', approval: 'BOTH', allowNegative: false };
const query = { ...scope, userId: 'usr-3', typeId: 'ANNUAL', periodFrom: period.periodFrom };
const at = (from: string, to = from) => ({ from, to, type: 'ANNUAL', reason: 'PRIVATE-LEAVE-QA' });

async function fixture(env:Record<string,string>={}) {
  const server = await createTestServer(env);
  for (const [id, stationId, departmentId, customPermissions] of [
    ['usr-3', 'gaza', 'newsroom', []],
    ['usr-2', 'gaza', 'newsroom', ['roster.manage']],
    ['usr-4', 'gaza', 'production', ['hr.view', 'hr.policy_manage', 'hr.balance_manage', 'hr.approve', 'hr.profile_manage', 'hr.reports_view']],
    ['usr-6', 'beirut', 'field', ['hr.view', 'hr.policy_manage', 'hr.balance_manage', 'hr.approve', 'hr.profile_manage', 'hr.reports_view']],
  ] as const) {
    const row = server.db.getRow('users', id)!;
    server.db.writeRow('users', id, { ...row.d, stationId, departmentId, stationScopeIds: [stationId], customPermissions: [...customPermissions] }, row.p, null);
  }
  return { server, admin: await loginAgent(server.app, 'admin@akhbar.tv'),
    owner: await loginAgent(server.app, 'journalist@akhbar.tv'), manager: await loginAgent(server.app, 'editor@akhbar.tv'),
    hr: await loginAgent(server.app, 'producer@akhbar.tv'), other: await loginAgent(server.app, 'reporter@akhbar.tv') };
}

describe('HR ledger and approval using existing leave records', () => {
  it('exposes personal balances and preview only for the authenticated employee without HR privileges',async()=>{
    const {server,owner,hr,manager,other}=await fixture();
    try{
      const endpoint=leaves+'/balance',preview=leaves+'/balance/preview',day='2037-02-10';
      const read=()=>owner.get(endpoint).query({date:day}).expect(200);
      expect((await read()).body).toMatchObject({status:'NO_POLICY',rows:[]});
      await owner.get(base+'/ledger').query(query).expect(403);
      await owner.get(endpoint).query({date:day,userId:'usr-2'}).expect(400);
      await owner.post(preview).set(headers).send({...at(day),reason:undefined,userId:'usr-2'}).expect(400);
      const policy={...scope,...period,revision:0,types:[type,{id:'HOURLY',label:'ساعات',unit:'MINUTES',approval:'HR',allowNegative:true},{id:'FREE',label:'بدون خصم',unit:'NONE',approval:'MANAGER',allowNegative:false}]};
      await hr.put(base+'/policy').set(headers).send({...policy,holidays:['2037-02-14']}).expect(200);
      const unknown=(await read()).body;
      expect(unknown.rows.find((r:any)=>r.typeId==='ANNUAL')).toMatchObject({available:null,used:null,pending:0});
      expect(unknown.rows.find((r:any)=>r.typeId==='FREE')).toMatchObject({unit:'NONE',available:null,used:null});
      const check=(data:any)=>owner.post(preview).set(headers).send(data).expect(200);
      expect((await check({from:day,to:day,type:'ANNUAL'})).body.status).toBe('UNKNOWN_BALANCE');
      await hr.post(base+'/ledger').set(headers).send({...query,revision:0,operationId:'opening-personal',kind:'OPENING',amount:3}).expect(200);
      await hr.post(base+'/ledger').set(headers).send({...query,typeId:'HOURLY',revision:0,operationId:'opening-hourly',kind:'OPENING',amount:10}).expect(200);
      expect((await check({from:day,to:'2037-02-13',type:'ANNUAL'})).body).toMatchObject({status:'INSUFFICIENT',amount:4,available:3,afterRequest:-1});
      expect((await check({from:day,to:day,start:'09:00',end:'09:30',type:'HOURLY'})).body).toMatchObject({status:'NEGATIVE_ALLOWED',amount:30,unit:'MINUTES',afterRequest:-20});
      expect((await check({from:day,to:day,type:'FREE'})).body).toMatchObject({status:'NOT_DEDUCTED',amount:0,unit:'NONE'});
      expect((await check({from:'2037-02-14',to:'2037-02-14',type:'ANNUAL'})).body).toMatchObject({status:'NOT_DEDUCTED',amount:0});
      expect((await check({from:day,to:day,start:'09:00',end:'10:00',type:'ANNUAL'})).body.status).toBe('INVALID_PERIOD');
      expect((await owner.get(endpoint).query({date:'2038-01-01'}).expect(200)).body.status).toBe('NO_ACTIVE_POLICY');
      const req=(await owner.post(leaves).set(headers).send(at(day,'2037-02-11')).expect(201)).body;
      expect((await read()).body.rows[0]).toMatchObject({available:3,used:0,pending:2,estimatedAfterPending:1});
      expect((await check({from:day,to:day,type:'ANNUAL'})).body).toMatchObject({status:'OVERLAP',afterPendingAndRequest:null});
      expect((await check({from:'2037-02-12',to:'2037-02-13',type:'ANNUAL'})).body).toMatchObject({status:'PENDING_RISK',afterRequest:1,afterPendingAndRequest:-1});
      await manager.patch(leaves+'/'+req.id).set(headers).send({action:'APPROVE'}).expect(200);
      const detail=(await hr.get(base+'/requests/'+req.id).query(scope).expect(200)).body;
      await hr.patch(leaves+'/'+req.id).set(headers).send({action:'HR_APPROVE',impactRevision:detail.impactRevision}).expect(200);
      expect((await read()).body.rows[0]).toMatchObject({available:1,used:2,pending:0,estimatedAfterPending:1});
      await owner.patch(leaves+'/'+req.id).set(headers).send({action:'REQUEST_CANCEL',note:'PRIVATE-CANCEL-QA'}).expect(200);
      expect((await read()).body.rows[0]).toMatchObject({available:1,used:2,pending:0});
      await manager.patch(leaves+'/'+req.id).set(headers).send({action:'APPROVE_CANCEL'}).expect(200);
      await hr.patch(leaves+'/'+req.id).set(headers).send({action:'HR_APPROVE_CANCEL'}).expect(200);
      const final=await read();
      expect(final.headers['cache-control']).toContain('no-store');
      expect(final.body.rows[0]).toMatchObject({available:3,used:0,pending:0});
      expect(JSON.stringify(final.body)).not.toMatch(/PRIVATE-|actorId|operationId|usr-3|usr-4|hrApprovals|sourceId/);
      const elsewhere=await other.get(endpoint).query({date:day}).expect(200);expect(elsewhere.body.rows).toEqual([]);
      const ownerRow=server.db.getRow('users','usr-3')!;
      server.db.writeRow('users','usr-3',{...ownerRow.d,stationId:'beirut',departmentId:'field',stationScopeIds:['beirut']},ownerRow.p,null);
      expect((await owner.get(endpoint).query({date:day}).expect(200)).body.rows).toEqual([]);
      server.db.writeRow('users','usr-3',{...ownerRow.d,isActive:false},ownerRow.p,null);
      expect([401,403]).toContain((await owner.get(endpoint).query({date:day})).status);
    }finally{server.close();}
  });

  it('separates ledger read from HR workspace and report export from report view', async () => {
    const {server, hr, other, owner}=await fixture();
    try {
      const row=server.db.getRow('users','usr-6')!;
      server.db.writeRow('users','usr-6',{...row.d,stationId:'gaza',stationScopeIds:['gaza'],customPermissions:['hr.view','hr.reports_view']},row.p,null);
      const viewer=await loginAgent(server.app,'reporter@akhbar.tv');
      await viewer.get(base+'/ledger').query(query).expect(403);
      const reportQuery={...scope,from:'2037-03-05',to:'2037-03-05'};
      await viewer.get(base+'/report').query(reportQuery).expect(200);
      await viewer.post(base+'/report/export').set(headers).send(reportQuery).expect(403);
      await hr.post(base+'/report/export').set(headers).send(reportQuery).expect(403);
      const hrRow=server.db.getRow('users','usr-4')!;
      server.db.writeRow('users','usr-4',{...hrRow.d,customPermissions:[...hrRow.d.customPermissions,'hr.reports_export']},hrRow.p,null);
      const exporter=await loginAgent(server.app,'producer@akhbar.tv');
      await owner.post(leaves).set(headers).send(at(reportQuery.from)).expect(201);
      const exported=await exporter.post(base+'/report/export').set(headers).send(reportQuery).expect(200);
      expect(exported.headers['content-type']).toContain('text/csv');
      expect(exported.text).not.toContain('PRIVATE-LEAVE-QA');
      expect(exported.text).toContain('غير معلوم');
    } finally { server.close(); }
  });

  it('transfers a known balance between periods atomically, rejects stale or insufficient transfers and replays once', async () => {
    const {server, hr, other}=await fixture();
    try {
      const dest={...query,periodFrom:'2038-01-01'};
      await hr.put(base+'/policy').set(headers).send({...scope,...period,revision:0,types:[type]}).expect(200);
      await hr.put(base+'/policy').set(headers).send({...scope,periodFrom:dest.periodFrom,periodTo:'2038-12-31',revision:1,types:[type]}).expect(200);
      await hr.post(base+'/ledger').set(headers).send({...query,revision:0,operationId:'opening-source',kind:'OPENING',amount:7}).expect(200);
      const move={...query,toPeriodFrom:dest.periodFrom,revision:1,toRevision:1,operationId:'carryover-test',amount:3};
      await hr.post(base+'/ledger/transfer').set(headers).send(move).expect(409);
      expect((await hr.get(base+'/ledger').query(query)).body.balance).toBe(7);
      await hr.post(base+'/ledger').set(headers).send({...dest,revision:0,operationId:'opening-destination',kind:'OPENING',amount:0}).expect(200);
      await other.post(base+'/ledger/transfer').set(headers).send(move).expect(403);
      await hr.post(base+'/ledger/transfer').set(headers).send({...move,toRevision:0}).expect(409);
      await hr.post(base+'/ledger/transfer').set(headers).send({...move,amount:8}).expect(409);
      const races=await Promise.all([1,2].map(()=>hr.post(base+'/ledger/transfer').set(headers).send(move)));
      expect(races.map(r=>r.status)).toEqual([200,200]);
      await hr.post(base+'/ledger/transfer').set(headers).send({...move,amount:4}).expect(409);
      const src=(await hr.get(base+'/ledger').query(query)).body;
      const dst=(await hr.get(base+'/ledger').query(dest)).body;
      expect(src).toMatchObject({balance:4,revision:2,entries:[{kind:'OPENING'},{kind:'TRANSFER_OUT',amount:-3}]});
      expect(dst).toMatchObject({balance:3,revision:2,entries:[{kind:'OPENING'},{kind:'TRANSFER_IN',amount:3}]});
    } finally {server.close();}
  });

  it('returns date-specific configured leave options for the owner only, including no-policy dates',async()=>{
    const {server,owner,hr}=await fixture();
    try{
      await hr.put(base+'/policy').set(headers).send({...scope,...period,revision:0,types:[type]}).expect(200);
      await hr.put(base+'/policy').set(headers).send({...scope,periodFrom:'2038-01-01',periodTo:'2038-12-31',revision:1,types:[{...type,id:'HOURS',label:'ساعات',unit:'MINUTES'}]}).expect(200);
      expect((await owner.get(leaves+'/options').query({date:'2038-02-01'}).expect(200)).body.options).toEqual([{id:'HOURS',label:'ساعات',unit:'MINUTES'}]);
      expect((await owner.get(leaves+'/options').query({date:'2039-02-01'}).expect(200)).body.options).toEqual([]);
      await owner.get(leaves+'/options').query({date:'2038-02-01',userId:'usr-2'}).expect(400);
    }finally{server.close();}
  });

  it('records future affiliation transitions only on authorized canonical account updates',async()=>{
    const {server,admin,owner}=await fixture();
    try{
      const before=server.db.getRow('users','usr-3')!;
      const update={...before.d,departmentId:'production'};
      const send=(agent:any)=>agent.post('/api/v1/data/sync').set(headers).send({ops:[{c:'users',op:'upsert',id:before.id,d:update,baseV:before.v}]}).expect(200);
      const denied=await send(owner);expect(denied.body.results[0].ok).toBe(false);
      expect((await admin.get(base+'/employees').query(scope)).body.rows.find((r:any)=>r.id===before.id).affiliations).toEqual([]);
      const allowed=await send(admin);expect(allowed.body.results[0].ok).toBe(true);
      const person=(await admin.get(base+'/employees').query({...scope,departmentId:'production'})).body.rows.find((r:any)=>r.id===before.id);
      expect(person.affiliations).toEqual([expect.objectContaining({stationId:'gaza',departmentId:'newsroom',kind:'observed_before_change'}),expect.objectContaining({stationId:'gaza',departmentId:'production',kind:'effective_change'})]);
    }finally{server.close();}
  });
  it('projects canonical swap requests in the HR inbox with private notes removed and no new approval authority',async()=>{
    const {server,owner,hr,other}=await fixture();
    try{
      const date='2037-04-03',id=date+':newsroom:MORNING:usr-3';
      server.db.writeRow('roster',id,{id,date,...scope,userId:'usr-3',userName:'Synthetic',shift:'MORNING'},0,null);
      const route='/api/v1/roster-center/swaps';
      const swap=(await owner.post(route).set(headers).send({sourceEntryId:id,targetUserId:'usr-2',note:'HR-SWAP-PRIVATE'}).expect(201)).body;
      const inbox=(await hr.get(base+'/requests').query({...scope,from:date,to:date}).expect(200)).body;
      expect(inbox.swaps).toEqual([expect.objectContaining({id:swap.id,status:'PENDING',sourceUserId:'usr-3',targetUserId:'usr-2'})]);
      expect(JSON.stringify(inbox)).not.toContain('HR-SWAP-PRIVATE');
      await other.get(base+'/requests').query({...scope,from:date,to:date}).expect(403);
      await hr.patch(route+'/'+swap.id).set(headers).send({action:'APPROVE',revision:1}).expect(403);
    }finally{server.close();}
  });
  it('accepts an opt-in scheduling request for the owner shift; manager review does not change the schedule or grant HR write authority',async()=>{
    const {server,owner,manager,hr,admin,other}=await fixture();
    try{
      const date='2037-04-03',id=date+':newsroom:MORNING:usr-3';
      server.db.writeRow('roster',id,{id,date,...scope,userId:'usr-3',userName:'Synthetic',shift:'MORNING'},0,null);
      const route='/api/v1/roster-center/adjustments';
      const payload={shiftId:id,start:'07:00',end:'15:00'};
      await owner.post(route).set(headers).send(payload).expect(403);
      await admin.put('/api/v1/roster-center/policy').set(headers).send({...scope,policy:{mode:'fixed',workingDays:[0,1,2,3,4],restDays:[5,6],minCoverage:0,delegateUserIds:[],allowScheduleRequests:true,scheduleRequestApproval:'BOTH'}}).expect(200);
      const otherId=date+':newsroom:EVENING:usr-3';
      server.db.writeRow('roster',otherId,{id:otherId,date,...scope,userId:'usr-3',userName:'Synthetic',shift:'EVENING'},1,null);
      await owner.post(route).set(headers).send(payload).expect(409);
      const validPayload={...payload,end:'13:00'};
      const created=(await owner.post(route).set(headers).send(validPayload).expect(201)).body;
      await owner.post(route).set(headers).send(validPayload).expect(409);
      const query={...scope,from:date,to:date};
      expect((await hr.get(base+'/requests').query(query).expect(200)).body.adjustments).toEqual([expect.objectContaining({id:created.id,status:'PENDING'})]);
      await other.get(base+'/requests').query(query).expect(403);
      await hr.patch(route+'/'+created.id).set(headers).send({action:'HR_APPROVE',revision:1,...scope}).expect(403);
      const accepted=await manager.patch(route+'/'+created.id).set(headers).send({action:'APPROVE',revision:1,...scope}).expect(200);
      expect(accepted.body.status).toBe('PENDING');
      expect(accepted.body.nextApproval).toBe('HR');
      await manager.patch(route+'/'+created.id).set(headers).send({action:'HR_APPROVE',revision:2,...scope}).expect(403);
      const final=await hr.patch(route+'/'+created.id).set(headers).send({action:'HR_APPROVE',revision:2,...scope}).expect(200);
      expect(final.body.status).toBe('APPROVED_FOR_REVIEW');
      expect(server.db.getRow('roster',id)!.d.startTime).toBeUndefined();
      await manager.patch(route+'/'+created.id).set(headers).send({action:'APPROVE',revision:1,...scope}).expect(409);
      expect((await owner.get(route).query({from:date,to:date}).expect(200)).body.rows[0].status).toBe('APPROVED_FOR_REVIEW');
      const nextDay='2037-04-04',nextId=nextDay+':newsroom:MORNING:usr-3';
      const shift=server.db.writeRow('roster',nextId,{id:nextId,date:nextDay,...scope,userId:'usr-3',userName:'Synthetic',shift:'MORNING'},2,null);
      const stale=(await owner.post(route).set(headers).send({...validPayload,shiftId:nextId}).expect(201)).body;
      server.db.writeRow('roster',nextId,{...shift.d,notes:'changed'},shift.p,null);
      await manager.patch(route+'/'+stale.id).set(headers).send({action:'APPROVE',revision:1,...scope}).expect(409);

    }finally{server.close();}
  });
  it('requires encrypted private attachment storage and exact explicit read scope; permits pending owner revocation',async()=>{
    const plain=await fixture();
    try{
      const request=(await plain.owner.post(leaves).set(headers).send(at('2037-03-05')).expect(201)).body;
      await plain.owner.post(leaves+'/'+request.id+'/attachments').set(headers).send({mime:'application/pdf',data:Buffer.from('%PDF-1.4\nfixture\n%%EOF').toString('base64')}).expect(409);
    }finally{plain.server.close();}
    const {server,owner,hr,other}=await fixture({STORED_SECRETS_KEY:'a'.repeat(64)});
    try{
      const row=(await owner.post(leaves).set(headers).send(at('2037-03-05')).expect(201)).body;
      const route=leaves+'/'+row.id+'/attachments';
      const bytes=Buffer.from('%PDF-1.4\nPRIVATE-ATTACHMENT-QA\n%%EOF');
      await owner.post(route).set(headers).send({mime:'application/pdf',data:Buffer.from('not a pdf').toString('base64')}).expect(400);
      const created=(await owner.post(route).set(headers).send({mime:'application/pdf',data:bytes.toString('base64')}).expect(201)).body;
      expect(created).toMatchObject({mime:'application/pdf',size:bytes.length});
      const stored=server.db.listMetadataWithPrefix('hr:attachment:encrypted:v1:');
      expect(stored).toHaveLength(1);expect(stored[0].value).toMatch(/^enc:v1:/);expect(stored[0].value).not.toContain(bytes.toString('base64'));
      await hr.get(route).expect(404);
      await other.get(route+'/'+created.id).expect(404);
      const hrRow=server.db.getRow('users','usr-4')!;
      server.db.writeRow('users','usr-4',{...hrRow.d,customPermissions:[...hrRow.d.customPermissions,'hr.attachments_view']},hrRow.p,null);
      const reviewer=await loginAgent(server.app,'producer@akhbar.tv');
      const download=await reviewer.get(route+'/'+created.id).expect(200);
      expect(download.headers['cache-control']).toContain('no-store');
      expect(download.headers['content-disposition']).toContain('attachment');
      expect(download.headers['content-type']).toContain('application/pdf');
      const second=(await owner.post(route).set(headers).send({mime:'application/pdf',data:bytes.toString('base64')}).expect(201)).body;
      await owner.post(route).set(headers).send({mime:'application/pdf',data:bytes.toString('base64')}).expect(409);
      server.db.writeRow('users','usr-4',{...hrRow.d},hrRow.p,null);
      await reviewer.get(route+'/'+created.id).expect(404);
      await owner.delete(route+'/'+second.id).set(headers).expect(200);
      await owner.delete(route+'/'+created.id).set(headers).expect(200);
      await reviewer.get(route+'/'+created.id).expect(404);
    }finally{server.close();}
  });
  it('bounds two maximum-size synthetic attachments and encrypted DB footprint',async()=>{
    const {server,owner}=await fixture({STORED_SECRETS_KEY:'b'.repeat(64)});
    try{
      const row=(await owner.post(leaves).set(headers).send(at('2037-05-05')).expect(201)).body;
      const endpoint=leaves+'/'+row.id+'/attachments',size=256*1024;
      const bytes=Buffer.concat([Buffer.from('%PDF-1.4\n'),Buffer.alloc(size-14,65),Buffer.from('%%EOF')]);
      expect(bytes.length).toBe(size);
      const started=performance.now();
      for(let i=0;i<2;i++)await owner.post(endpoint).set(headers).send({mime:'application/pdf',data:bytes.toString('base64')}).expect(201);
      const raw=server.db.listMetadataWithPrefix('hr:attachment:encrypted:v1:')[0].value;
      expect(Buffer.byteLength(raw)).toBeLessThan(950000);
      expect(JSON.parse(server.db.getMeta('hr:attachment:quota:v1')!)).toEqual({count:2,bytes:size*2});
      await owner.post(endpoint).set(headers).send({mime:'application/pdf',data:Buffer.concat([bytes,Buffer.from('x')]).toString('base64')}).expect(400);
      console.info('synthetic attachment bound',{payloadBytes:size*2,ciphertextBytes:Buffer.byteLength(raw),elapsedMs:Math.round(performance.now()-started)});
    }finally{server.close();}
  });
  it('posts only configured due accrual dates to known accounts exactly once and does not infer entitlement',async()=>{
    const {server,hr,other}=await fixture();
    try{
      const periodFrom='2020-01-01',periodTo='2020-12-31',key={...query,periodFrom};
      const configured={...type,accrual:[{date:'2020-02-01',amount:2},{date:'2020-03-01',amount:3}]};
      await hr.put(base+'/policy').set(headers).send({...scope,periodFrom,periodTo,revision:0,types:[configured]}).expect(200);
      const input={...key,date:'2020-02-01',revision:0,policyVersion:1};
      await hr.post(base+'/ledger/accrual').set(headers).send(input).expect(409);
      await hr.post(base+'/ledger').set(headers).send({...key,revision:0,operationId:'initial-accrual',kind:'OPENING',amount:0}).expect(200);
      await other.post(base+'/ledger/accrual').set(headers).send({...input,revision:1}).expect(403);
      const due=(await hr.get(base+'/ledger/accrual').query(key).expect(200)).body;
      expect(due.rows).toEqual([{date:'2020-02-01',amount:2,status:'DUE'},{date:'2020-03-01',amount:3,status:'DUE'}]);
      await hr.post(base+'/ledger/accrual').set(headers).send({...input,date:'2020-02-02',revision:1}).expect(409);
      const same={...input,revision:1};
      await hr.post(base+'/ledger/accrual').set(headers).send(same).expect(200);
      await hr.post(base+'/ledger/accrual').set(headers).send(same).expect(200);
      expect((await hr.get(base+'/ledger').query(key)).body).toMatchObject({balance:2,revision:2});
      expect((await hr.get(base+'/ledger/accrual').query(key)).body.rows[0].status).toBe('POSTED');
    }finally{server.close();}
  });
  it('reuses canonical employee accounts, records explicit professional skills, rejects unrelated station reads, and projects reports without private data', async () => {
    const { server, owner, manager, hr, other,admin }=await fixture();
    const day='2037-03-05';
    try {
      const employees=(await hr.get(base+'/employees').query(scope).expect(200)).body;
      const employee=employees.rows.find((u:any)=>u.id==='usr-3');
      expect(employee).toMatchObject({id:'usr-3',stationId:'gaza',departmentId:'newsroom',skills:[],profileRevision:0});
      expect(employee.email).toBeUndefined();
      expect(employee.phone).toBeUndefined();
      expect(employees.rows.some((u:any)=>u.id==='usr-6')).toBe(false);
      await other.get(base+'/employees').query(scope).expect(403);
      await manager.put(base+'/employees/usr-3').set(headers).send({...scope,revision:0,skills:['تصوير','تحرير']}).expect(403);
      await hr.put(base+'/employees/usr-3').set(headers).send({...scope,revision:0,skills:['تصوير','تحرير']}).expect(200);
      await hr.put(base+'/employees/usr-3').set(headers).send({...scope,revision:0,skills:['مونتاج']}).expect(409);
      const canonical=server.db.getRow('users','usr-3')!.d;
      expect(canonical.skills).toBeUndefined();
      expect((await hr.get(base+'/employees').query(scope)).body.rows.find((u:any)=>u.id==='usr-3')).toMatchObject({skills:['تصوير','تحرير'],profileRevision:1});
      server.db.writeRow('roster','hr-shift-private-qa',{id:'hr-shift-private-qa',date:day,...scope,userId:'usr-3',userName:canonical.fullName,shift:'MORNING'},-1,null);
      const row=(await owner.post(leaves).set(headers).send(at(day)).expect(201)).body;
      const reportQuery={...scope,from:day,to:day};
      await admin.put('/api/v1/roster-center/policy').set(headers).send({...scope,policy:{mode:'fixed',workingDays:[0,1,2,3,4,5,6],restDays:[],minCoverage:1,delegateUserIds:[]}}).expect(200);
      const before=(await hr.get(base+'/report').query(reportQuery).expect(200)).body;
      expect(before).toMatchObject({plannedShifts:1,actualHours:null,leaves:{pending:1,approved:0}});
      expect(JSON.stringify(before)).not.toContain('PRIVATE-LEAVE-QA');
      expect(before.staffing.rotations).toContainEqual(expect.objectContaining({userId:'usr-3',shifts:1,hours:8}));
      expect(before.staffing.rotations).toContainEqual(expect.objectContaining({userId:'usr-2',shifts:null,hours:null}));
      expect(before.staffing.openPeriods).toBeGreaterThan(0);
      expect(before.staffing.reserveOffers).toEqual({pending:0,accepted:0});
      await manager.patch(leaves+'/'+row.id).set(headers).send({action:'APPROVE'}).expect(200);
      const after=(await hr.get(base+'/report').query(reportQuery).expect(200)).body;
      expect(after).toMatchObject({plannedShifts:1,actualHours:null,leaves:{pending:0,approved:1},affectedShifts:1});
      expect(JSON.stringify(after)).not.toContain('PRIVATE-LEAVE-QA');
      expect(after.coverage.find((r:any)=>r.shiftId==='MORNING')).toMatchObject({staffingStatus:'OPEN',gap:1});
      const unknown=(await hr.get(base+'/report').query({...scope,from:'2037-03-06',to:'2037-03-06'}).expect(200)).body;
      expect(unknown.staffing.unknownPeriods).toBeGreaterThan(0);
      expect(unknown.staffing.openPeriods).toBe(0);
      await other.get(base+'/report').query(reportQuery).expect(403);
    } finally { server.close(); }
  });

  it('keeps legacy absence of a policy unknown, preserves ordinary approval, and never grants HR policy writes to roster-only users', async () => {
    const { server, admin, owner, manager, hr, other } = await fixture();
    try {
      await owner.get(base + '/options').expect(403);
      await manager.put(base + '/policy').set(headers).send({ ...scope, ...period, revision: 0, types: [type] }).expect(403);
      await other.get(base + '/ledger').query(query).expect(403);
      const unconfigured = await admin.get(base + '/policy').query(scope).expect(200);
      expect(unconfigured.body.policy).toBeNull();
      const unknown = await hr.get(base + '/ledger').query(query).expect(200);
      expect(unknown.body.balance).toBeNull();
      expect(unknown.body.entries).toEqual([]);
      const row = (await owner.post(leaves).set(headers).send(at('2037-02-01')).expect(201)).body;
      expect(row.hrPolicy).toBeUndefined();
      await manager.patch(leaves + '/' + row.id).set(headers).send({ action: 'APPROVE' }).expect(200);
      expect((await owner.get(leaves).query({ from: '2037-02-01', to: '2037-02-01' })).body.rows[0].status).toBe('APPROVED');
      expect((await hr.get(base + '/ledger').query(query)).body.balance).toBeNull();
    } finally { server.close(); }
  });

  it('requires distinct manager and HR decisions, charges and reverses once, and redacts request summaries', async () => {
    const { server, owner, manager, hr, other } = await fixture();
    try {
      await hr.put(base + '/policy').set(headers).send({ ...scope, ...period, revision: 0, types: [type] }).expect(200);
      await hr.put(base + '/policy').set(headers).send({ ...scope, ...period, revision: 0, types: [type] }).expect(409);
      const row = (await owner.post(leaves).set(headers).send(at('2037-02-10', '2037-02-11')).expect(201)).body;
      expect(row.hrPolicy).toMatchObject({ version: 1, amount: 2, unit: 'DAYS', approval: 'BOTH' });
      const request = leaves + '/' + row.id;
      await other.patch(request).set(headers).send({ action: 'HR_APPROVE' }).expect(404);
      await manager.patch(request).set(headers).send({ action: 'HR_APPROVE' }).expect(404);
      await manager.patch(request).set(headers).send({ action: 'APPROVE' }).expect(200);
      expect((await owner.get(leaves).query({ from: row.from, to: row.to })).body.rows[0].status).toBe('PENDING');
      const preview=(await hr.get(base+'/requests/'+row.id).query(scope).expect(200)).body;
      await hr.patch(request).set(headers).send({ action: 'HR_APPROVE',impactRevision:preview.impactRevision }).expect(409);
      expect((await hr.get(base + '/ledger').query(query)).body.balance).toBeNull();
      const grant = { ...query, revision: 0, operationId: 'opening-2037', kind: 'OPENING', amount: 5 };
      await hr.post(base + '/ledger').set(headers).send(grant).expect(200);
      await hr.post(base + '/ledger').set(headers).send(grant).expect(200);
      await hr.post(base + '/ledger').set(headers).send({ ...grant, amount: 6 }).expect(409);
      await hr.patch(request).set(headers).send({action:'HR_APPROVE',impactRevision:'old'}).expect(409);
      const detail=await hr.get(base+'/requests/'+row.id).query(scope).expect(200);
      expect(detail.body.impactRevision).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(detail.body)).not.toContain('PRIVATE-LEAVE-QA');
      const attempts=await Promise.all([1,2].map(()=>hr.patch(request).set(headers).send({action:'HR_APPROVE',impactRevision:detail.body.impactRevision})));
      expect(attempts.map(a=>a.status).sort()).toEqual([200,409]);
      const approved=attempts.find(a=>a.status===200)!;
      expect(approved.body.status).toBe('APPROVED');
      expect(JSON.stringify(approved.body)).not.toContain('PRIVATE-LEAVE-QA');
      expect((await hr.get(base + '/ledger').query(query)).body).toMatchObject({ balance: 3, revision: 2 });
      await hr.patch(request).set(headers).send({ action: 'HR_APPROVE' }).expect(409);
      const summary = await hr.get(base + '/requests').query({ ...scope, from: row.from, to: row.to }).expect(200);
      expect(summary.body.rows[0]).toMatchObject({ id: row.id, status: 'APPROVED' });
      expect(JSON.stringify(summary.body)).not.toContain('PRIVATE-LEAVE-QA');
      await owner.patch(request).set(headers).send({ action: 'REQUEST_CANCEL', note: 'PRIVATE-CANCEL-QA' }).expect(200);
      await manager.patch(request).set(headers).send({ action: 'APPROVE_CANCEL' }).expect(200);
      expect((await hr.get(base + '/ledger').query(query)).body.balance).toBe(3);
      await hr.patch(request).set(headers).send({ action: 'HR_APPROVE_CANCEL' }).expect(200);
      await hr.patch(request).set(headers).send({ action: 'HR_APPROVE_CANCEL' }).expect(409);
      const final = (await hr.get(base + '/ledger').query(query)).body;
      expect(final.balance).toBe(5);
      expect(final.entries.map((e: any) => e.kind)).toEqual(['OPENING', 'CONSUME', 'REVERSE']);
      expect((await owner.get(leaves).query({ from: row.from, to: row.to })).body.rows[0].status).toBe('CANCELLED');
    } finally { server.close(); }
  });
});
