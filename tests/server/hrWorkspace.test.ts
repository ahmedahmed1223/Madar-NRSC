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

async function fixture() {
  const server = await createTestServer();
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
  it('reuses canonical employee accounts, records explicit professional skills, rejects unrelated station reads, and projects reports without private data', async () => {
    const { server, owner, manager, hr, other }=await fixture();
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
      const before=(await hr.get(base+'/report').query(reportQuery).expect(200)).body;
      expect(before).toMatchObject({plannedShifts:1,actualHours:null,leaves:{pending:1,approved:0}});
      expect(JSON.stringify(before)).not.toContain('PRIVATE-LEAVE-QA');
      await manager.patch(leaves+'/'+row.id).set(headers).send({action:'APPROVE'}).expect(200);
      const after=(await hr.get(base+'/report').query(reportQuery).expect(200)).body;
      expect(after).toMatchObject({plannedShifts:1,actualHours:null,leaves:{pending:0,approved:1},affectedShifts:1});
      expect(JSON.stringify(after)).not.toContain('PRIVATE-LEAVE-QA');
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
      const approved = await hr.patch(request).set(headers).send({ action: 'HR_APPROVE',impactRevision:detail.body.impactRevision }).expect(200);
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
