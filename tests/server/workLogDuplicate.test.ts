import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const api = '/api/v1/work-log';
const headers = { 'X-NRCS-Client': 'web' };
const grant = 'workLog.delete_duplicate';
const reason = 'سُجّل التقرير مرتين في نهاية المناوبة';

async function fixture() {
  const server = await createTestServer();
  const { db, app } = server;
  const settings = db.getRow('settings', 'singleton')!;
  const head = db.getRow('users', 'usr-3')!;
  const employee = db.getRow('users', 'usr-5')!;
  db.writeRow('settings', settings.id, { ...settings.d, departments: [
    { id: 'desk', name: 'التحرير', stationIds: ['gaza', 'beirut'], headUserId: head.id },
    { id: 'other', name: 'البرامج', stationIds: ['gaza'], headUserId: 'usr-4' },
  ] }, settings.p, null);
  for (const row of [head, employee]) {
    db.writeRow('users', row.id, { ...row.d, departmentId: 'desk', stationId: 'gaza',
      stationScopeIds: ['gaza'], customPermissions: ['tasks.view'] }, row.p, null);
  }
  const entry = (id: string, overrides = {}) => db.writeRow('workLogEntries', id, {
    id, departmentId: 'desk', stationId: 'gaza', employeeId: employee.id, employeeName: employee.d.fullName,
    status: 'pending', workDate: '2026-12-08', createdAt: '2026-12-08T10:00:00Z', templateId: 'article',
    templateSnapshot: { id: 'article', title: 'تحرير', reviewRequired: true, titleFieldId: 'subject',
      fields: [{ id: 'subject', kind: 'text', label: 'العنوان', required: true }] },
    values: { subject: 'تقرير ' + id }, ...overrides,
  }, 0, employee.id);
  const original = entry('original', { status: 'approved', workDate: '2026-12-07' });
  const target = entry('duplicate');
  const admin = await loginAgent(app, 'admin@akhbar.tv');
  const supervisor = await loginAgent(app, head.d.email);
  const staff = await loginAgent(app, employee.d.email);
  const permissions = async (...rules: string[]) => {
    const path = '/api/v1/admin/permissions';
    const { body } = await admin.get(path).expect(200);
    await admin.put(path).set(headers).send({ version: body.data.version, kind: 'user', id: head.id,
      permissions: ['tasks.view', ...rules] }).expect(200);
  };
  const stored = (id: string) => db.getRow('workLogEntries', id);
  const body = { version: target.v, originalId: original.id, originalVersion: original.v, reason };
  const candidates = (id = target.id) => supervisor.get(api + '/entries/' + id + '/duplicate-candidates');
  const remove = (id = target.id, changes = {}, user = supervisor) => user
    .post(api + '/entries/' + id + '/delete-duplicate').set(headers).send({ ...body, ...changes });
  const audit = () => db.listCollection('auditLogs').map(row => row.d)
    .filter(event => event.actionType === 'WORK_LOG_DUPLICATE_DELETED');
  return { ...server, supervisor, admin, head, staff, entry, target, original, permissions, candidates, remove, stored, audit };
}

it('limits candidate summaries and every delete check to the same employee, department, station and current permission', async () => {
  const f = await fixture();
  try {
    f.entry('other-employee', { employeeId: 'usr-4' });
    f.entry('other-department', { departmentId: 'other' });
    f.entry('other-station', { stationId: 'beirut' });
    f.entry('own', { employeeId: f.head.id });
    await f.candidates().expect(404);
    await f.remove().expect(404);
    await f.permissions(grant);
    const rows = () => f.supervisor.get(api + '/rows?view=reports&entryId=' + f.target.id).expect(200);
    expect((await rows()).body.items[0].entry.canDeleteDuplicate).toBe(true);
    const { body } = await f.candidates().expect(200);
    expect(body.items).toEqual([{ id: f.original.id, version: f.original.v, status: 'approved',
      title: 'تقرير original', workDate: '2026-12-07', createdAt: f.original.d.createdAt }]);
    for (const id of ['other-department', 'other-station', 'own', 'missing']) {
      await f.candidates(id).expect(404);
      await f.remove(id).expect(404);
    }
    for (const originalId of ['other-department', 'other-station', 'other-employee', 'missing']) {
      await f.remove(f.target.id, { originalId }, f.admin).expect(404);
    }
    await f.permissions('!' + grant);
    expect((await rows()).body.items[0].entry.canDeleteDuplicate).toBe(false);
    await f.remove().expect(404);
    await f.permissions(grant, '!workLog.view');
    await f.candidates().expect(404);
    await f.remove().expect(404);
    expect(f.stored(f.target.id)).toEqual(f.target);
    expect(f.audit()).toEqual([]);
  } finally { f.close(); }
});

it('requires two distinct current versions and a reason, keeps the approved original and audits exactly once', async () => {
  const f = await fixture();
  try {
    await f.permissions(grant, '!workLog.correct', '!workLog.approve', '!workLog.return');
    await f.supervisor.delete(api + '/entries/' + f.target.id).set(headers).send({ version: f.target.v }).expect(404);
    for (const invalid of [{ reason: undefined }, { reason: '   ' }, { reason: 'اب' }, { reason: 'أ'.repeat(501) },
      { version: undefined }, { originalVersion: undefined }, { originalId: undefined }]) {
      await f.remove(f.target.id, invalid).expect(400);
    }
    await f.remove(f.target.id, { originalId: f.target.id }).expect(404);
    await f.remove(f.target.id, { version: f.target.v + 1 }).expect(409);
    await f.remove(f.target.id, { originalVersion: f.original.v + 1 }).expect(409);
    expect(f.stored(f.target.id)).toEqual(f.target);
    expect(f.audit()).toEqual([]);
    await f.remove().expect(200);
    await f.remove().expect(404);
    expect(f.stored(f.target.id)).toBeNull();
    expect(f.stored(f.original.id)).toEqual(f.original);
    const events = f.audit();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ targetEntity: 'WORK_LOG', targetId: f.target.id, userId: f.head.id });
    for (const value of [reason, f.target.id, f.original.id]) expect(events[0].details).toContain(value);
    const recorded = f.entry('recorded', { status: 'recorded', templateSnapshot: { ...f.target.d.templateSnapshot, reviewRequired: false } });
    await f.remove(recorded.id, { version: recorded.v }).expect(200);
    const personal = f.entry('personal');
    await f.staff.delete(api + '/entries/' + personal.id).set(headers).send({ version: personal.v }).expect(200);
    expect(f.stored(personal.id)).toBeNull();
    expect(f.audit()).toHaveLength(2);
  } finally { f.close(); }
});

it('rechecks the retained entry after the system administrator opens the list and before deleting anything', async () => {
  const f = await fixture();
  try {
    const account = f.db.getRow('users', 'usr-2')!;
    f.db.writeRow('users', account.id, { ...account.d, role: 'ADMIN', customPermissions: [] }, account.p, null);
    const manager = await loginAgent(f.app, account.d.email);
    const path = api + '/entries/' + f.target.id + '/duplicate-candidates';
    const { body } = await manager.get(path).expect(200);
    expect(body.items[0]).toMatchObject({ id: f.original.id, version: f.original.v });
    const revised = f.entry(f.original.id, { values: { subject: 'تصحيح عنوان المحرر' } });
    await f.remove(f.target.id, {}, manager).expect(409);
    expect(f.stored(f.target.id)).toEqual(f.target);
    expect(f.stored(revised.id)).toEqual(revised);
    expect(f.audit()).toEqual([]);
    await f.remove(f.target.id, { originalVersion: revised.v }, manager).expect(200);
    expect(f.audit()).toMatchObject([{ userId: account.id, targetId: f.target.id }]);
    expect(f.stored(revised.id)).toEqual(revised);
  } finally { f.close(); }
});

it('requires a separate authorized return before removing an approved duplicate', async () => {
  const f = await fixture();
  try {
    const approved = f.entry('published', { status: 'approved' });
    const review = (overrides = {}) => f.supervisor.post(api + '/entries/' + approved.id + '/review').set(headers)
      .send({ version: approved.v, status: 'returned', reopenDuplicate: true, note: reason, ...overrides });
    const away = f.entry('away', { status: 'approved', stationId: 'beirut' });
    await f.permissions(grant, 'workLog.return');
    await f.supervisor.post(api + '/entries/' + away.id + '/review').set(headers)
      .send({ version: away.v, status: 'returned', reopenDuplicate: true, note: reason }).expect(404);
    expect(f.stored(away.id)).toEqual(away);
    await f.permissions(grant, 'workLog.return', '!workLog.view');
    await review().expect(404);
    await f.permissions(grant, '!workLog.return');
    await f.remove(approved.id, { version: approved.v }).expect(409);
    await review().expect(403);
    await f.permissions('!' + grant, 'workLog.return');
    await review().expect(403);
    await f.permissions(grant, 'workLog.return');
    await review({ reopenDuplicate: undefined }).expect(409);
    await review({ note: '  ' }).expect(400);
    await review({ values: { subject: 'تغيير غير مسموح' } }).expect(400);
    await review({ version: approved.v + 1 }).expect(409);
    expect(f.stored(approved.id)).toEqual(approved);
    await review().expect(200);
    const returned = f.stored(approved.id)!;
    expect(returned.d.status).toBe('returned');
    expect(f.audit()).toEqual([]);
    await f.remove(approved.id, { version: approved.v }).expect(409);
    await f.remove(approved.id, { version: returned.v }).expect(200);
    expect(f.stored(approved.id)).toBeNull();
    expect(f.stored(f.original.id)).toEqual(f.original);
    expect(f.audit()).toHaveLength(1);
    // Only the original and an out-of-scope record remain after both duplicates are deleted.
    await f.remove().expect(200);
    await f.supervisor.post(api + '/entries/' + f.original.id + '/review').set(headers)
      .send({ version: f.original.v, status: 'returned', reopenDuplicate: true, note: reason }).expect(409);
    expect(f.stored(f.original.id)).toEqual(f.original);
  } finally { f.close(); }
});

it('rolls back both deletion and audit on a failed audit write', async () => {
  const f = await fixture();
  try {
    await f.permissions(grant);
    const write = f.db.writeRow.bind(f.db);
    const failed = vi.spyOn(f.db, 'writeRow').mockImplementation((...args) => {
      const row = write(...args);
      if (args[0] === 'auditLogs' && row.d.actionType === 'WORK_LOG_DUPLICATE_DELETED') throw new Error('test audit interruption');
      return row;
    });
    try { await f.remove().expect(500); } finally { failed.mockRestore(); }
    expect(f.stored(f.target.id)).toEqual(f.target);
    expect(f.stored(f.original.id)).toEqual(f.original);
    expect(f.audit()).toEqual([]);
    await f.remove().expect(200);
    expect(f.audit()).toHaveLength(1);
  } finally { f.close(); }
});

it('lists only proven duplicate tombstones and restores the original ID once with a separate current grant', async () => {
  const f=await fixture();
  try {
    const view='workLog.view_duplicate_trash',restore='workLog.restore_duplicate';
    await f.permissions(grant);
    await f.remove().expect(200);
    const ordinary=f.entry('ordinary');
    await f.staff.delete(api+'/entries/ordinary').set(headers).send({version:ordinary.v}).expect(200);
    await f.supervisor.get(api+'/duplicate-trash').expect(403);
    await f.permissions(view);
    const items=(await f.supervisor.get(api+'/duplicate-trash').expect(200)).body.items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({id:f.target.id,status:'pending',originalId:f.original.id,canRestore:false});
    const path=api+'/entries/'+f.target.id+'/restore-duplicate';
    const input={version:items[0].version,originalVersion:items[0].originalVersion,reason:'حذف بالخطأ'};
    await f.supervisor.post(path).set(headers).send(input).expect(404);
    await f.permissions(view,restore);
    const updated=(await f.supervisor.get(api+'/duplicate-trash').expect(200)).body.items;
    expect(updated[0].canRestore).toBe(true);
    await f.supervisor.post(path).set(headers).send({...input,version:input.version+1}).expect(409);
    await f.supervisor.post(path).set(headers).send(input).expect(200);
    expect(f.stored(f.target.id)?.d).toEqual(f.target.d);
    expect(f.stored(f.target.id)?.v).toBe(input.version+1);
    expect(f.stored(f.original.id)).toEqual(f.original);
    await f.supervisor.post(path).set(headers).send(input).expect(404);
    expect((await f.supervisor.get(api+'/duplicate-trash').expect(200)).body.items).toEqual([]);
    expect(f.db.listAuditEntriesForTarget('WORK_LOG',f.target.id,20).filter(row=>row.d.actionType==='WORK_LOG_DUPLICATE_RESTORED')).toHaveLength(1);
  } finally { f.close(); }
});

it('rejects conflicts and missing deletion proof without mutating the current original or re-counting duplicates', async()=>{
  const f=await fixture();
  try{
    const view='workLog.view_duplicate_trash',restore='workLog.restore_duplicate';
    await f.permissions(grant,view,restore);
    const target=f.entry('same-source',{source:{kind:'task',id:'same'},values:{subject:'نفس الإنجاز'}});
    const original=f.entry('same-original',{source:{kind:'task',id:'same'},values:{subject:'نفس الإنجاز'}});
    await f.remove(target.id,{version:target.v,originalId:original.id,originalVersion:original.v}).expect(200);
    const row=(await f.supervisor.get(api+'/duplicate-trash').expect(200)).body.items.find((x:any)=>x.id===target.id);
    await f.supervisor.post(api+'/entries/'+target.id+'/restore-duplicate').set(headers).send({version:row.version,originalVersion:row.originalVersion,reason:'اختبار التعارض'}).expect(409);
    expect(f.stored(target.id)).toBeNull();
    expect(f.stored(original.id)).toEqual(original);
  }finally{f.close();}
});

it('refuses forged legacy provenance, a vanished or changed original, and restores atomically on audit failure',async()=>{
  const f=await fixture();
  try{
    const view='workLog.view_duplicate_trash',restore='workLog.restore_duplicate';
    await f.permissions(grant,view,restore);
    const malformed=f.entry('malformed',{templateSnapshot:{id:'article',fields:null}});
    f.db.recordHistory('workLogEntries',malformed.id,malformed.v,malformed.d,f.head.id,'QA');
    f.db.deleteRow('workLogEntries',malformed.id,f.head.id);
    await f.remove().expect(200);
    const items=(await f.supervisor.get(api+'/duplicate-trash').expect(200)).body.items;
    expect(items.map((x:any)=>x.id)).toEqual([f.target.id]);
    const input={version:items[0].version,originalVersion:items[0].originalVersion,reason:'استعادة خطأ في الحذف'};
    const route=api+'/entries/'+f.target.id+'/restore-duplicate';
    f.entry(f.original.id,{status:'approved',workDate:'2026-12-07',values:{subject:'تحديث الأصل'}});
    await f.supervisor.post(route).set(headers).send(input).expect(409);
    const current=(await f.supervisor.get(api+'/duplicate-trash').expect(200)).body.items[0];
    const latest={...input,originalVersion:current.originalVersion};
    const write=f.db.writeRow.bind(f.db);
    const interrupted=vi.spyOn(f.db,'writeRow').mockImplementation((...args)=>{
      const result=write(...args);
      if(args[0]==='auditLogs'&&result.d.actionType==='WORK_LOG_DUPLICATE_RESTORED')throw new Error('QA restore rollback');
      return result;
    });
    try{await f.supervisor.post(route).set(headers).send(latest).expect(500);}finally{interrupted.mockRestore();}
    expect(f.stored(f.target.id)).toBeNull();
    await f.permissions(view,'!'+restore);
    await f.supervisor.post(route).set(headers).send(latest).expect(404);
    await f.permissions(view,restore);
    await f.supervisor.post(route).set(headers).send(latest).expect(200);
    expect(f.stored(f.target.id)?.d.status).toBe('pending');
  }finally{f.close();}
});

it('rechecks the current station scope of a deletion before view and restore',async()=>{
  const f=await fixture();
  try{
    const view='workLog.view_duplicate_trash',restore='workLog.restore_duplicate';
    await f.permissions(grant,view,restore);await f.remove().expect(200);
    const item=(await f.supervisor.get(api+'/duplicate-trash').expect(200)).body.items[0];
    await f.staff.get(api+'/duplicate-trash').expect(403);
    const head=f.db.getRow('users',f.head.id)!;
    f.db.writeRow('users',head.id,{...head.d,stationId:'beirut',stationScopeIds:['beirut']},head.p,null);
    expect((await f.supervisor.get(api+'/duplicate-trash').expect(200)).body.items).toEqual([]);
    await f.supervisor.post(api+'/entries/'+f.target.id+'/restore-duplicate').set(headers).send({
      version:item.version,originalVersion:item.originalVersion,reason:'اختبار النطاق'}).expect(404);
    expect(f.stored(f.target.id)).toBeNull();expect(f.stored(f.original.id)).toEqual(f.original);
  }finally{f.close();}
});

it('unifies ordinary and duplicate trash without assigning new delete privileges; restores exact ordinary payload only with current explicit grant',async()=>{
  const f=await fixture();
  try{
    const view='workLog.view_trash',restore='workLog.restore_trash';
    const ordinary=f.entry('ordinary-general',{status:'returned',note:'previous review',values:{subject:'ordinary exact'}});
    const byHead=f.entry('head-recorded',{recordedById:f.head.id,values:{subject:'head exact'}});
    const legacy=f.entry('legacy-ordinary');
    f.db.deleteRow('workLogEntries',legacy.id,'usr-5');
    f.db.writeRow('auditLogs','legacy-audit',{id:'legacy-audit',actionType:'WORK_LOG_DELETE',targetEntity:'WORK_LOG',targetId:legacy.id,userId:'usr-5',userName:'QA',timestamp:new Date().toISOString(),details:'حذف بند إنجاز: legacy-ordinary'},-1,'usr-5');
    await f.staff.delete(api+'/entries/'+ordinary.id).set(headers).send({version:ordinary.v}).expect(200);
    await f.permissions(grant,'workLog.correct',view);
    await f.supervisor.delete(api+'/entries/'+byHead.id).set(headers).send({version:byHead.v,reason:'حذف اختباري'}).expect(200);
    await f.remove().expect(200);
    await f.staff.get(api+'/trash').expect(403);
    const page=(await f.supervisor.get(api+'/trash?employeeId=usr-5').expect(200)).body;
    expect(page.items).toContainEqual(expect.objectContaining({id:ordinary.id,kind:'ordinary',reason:null,canRestore:false,deletedBy:'usr-5'}));
    expect(page.items).toContainEqual(expect.objectContaining({id:byHead.id,kind:'ordinary',reason:'حذف اختباري',deletedBy:f.head.id}));
    expect(page.items).toContainEqual(expect.objectContaining({id:f.target.id,kind:'duplicate'}));
    expect(page.items).toContainEqual(expect.objectContaining({id:legacy.id,kind:'ordinary',canRestore:false,reason:null}));
    expect((await f.supervisor.get(api+'/trash?kind=ordinary').expect(200)).body.items.every((r:any)=>r.kind==='ordinary')).toBe(true);
    const path=api+'/entries/'+ordinary.id+'/restore';
    const item=page.items.find((r:any)=>r.id===ordinary.id);
    const input={version:item.version,reason:'استعادة بعد الحذف'};
    await f.supervisor.post(path).set(headers).send(input).expect(404);
    await f.permissions(view,restore);
    await f.supervisor.post(api+'/entries/'+legacy.id+'/restore').set(headers).send({version:legacy.v+1,reason:'استعادة دون دليل'}).expect(404);
    await f.supervisor.post(path).set(headers).send({...input,version:input.version+1}).expect(409);
    const races=await Promise.all([1,2].map(()=>f.supervisor.post(path).set(headers).send(input)));
    expect(races.map(r=>r.status).sort()).toEqual([200,404]);
    expect(f.stored(ordinary.id)?.d).toEqual(ordinary.d);
    expect(f.stored(ordinary.id)?.v).toBe(item.version+1);
    await f.permissions(view,'!'+restore);
    const remaining=(await f.supervisor.get(api+'/trash').expect(200)).body.items.find((r:any)=>r.id===byHead.id);
    await f.supervisor.post(api+'/entries/'+byHead.id+'/restore').set(headers).send({version:remaining.version,reason:'محاولة بعد السحب'}).expect(404);
    expect(f.stored(byHead.id)).toBeNull();
  }finally{f.close();}
});

it('preserves ordinary ownership and manager delete rules, blocks conflict and moved-member restoration, and denies new rights by default',async()=>{
  const f=await fixture();
  try{
    const view='workLog.view_trash',restore='workLog.restore_trash';
    const manager=f.db.getRow('users','usr-2')!;
    f.db.writeRow('users',manager.id,{...manager.d,role:'STATION_MANAGER',stationId:'gaza',stationScopeIds:['gaza'],departmentId:'desk',
      customPermissions:['tasks.view','workLog.correct',view,restore]},manager.p,null);
    const managerAgent=await loginAgent(f.app,manager.d.email);
    const record=f.entry('manager-owned',{recordedById:manager.id,source:{kind:'task',id:'task-manager'}});
    await managerAgent.delete(api+'/entries/'+record.id).set(headers).send({version:record.v}).expect(200);
    const peer=f.entry('manager-conflict',{source:{kind:'task',id:'task-manager'}});
    let deleted=(await managerAgent.get(api+'/trash?kind=ordinary&stationId=gaza&departmentId=desk').expect(200)).body.items.find((r:any)=>r.id===record.id);
    expect(deleted.canRestore).toBe(true);
    await managerAgent.post(api+'/entries/'+record.id+'/restore').set(headers).send({version:deleted.version,reason:'اختبار التعارض'}).expect(409);
    expect(f.stored(peer.id)).not.toBeNull();
    await f.staff.delete(api+'/entries/'+peer.id).set(headers).send({version:peer.v}).expect(200);
    const owner=f.db.getRow('users','usr-5')!;
    f.db.writeRow('users',owner.id,{...owner.d,customPermissions:['tasks.view',view,restore]},owner.p,null);
    const ownerAgent=await loginAgent(f.app,owner.d.email);
    deleted=(await ownerAgent.get(api+'/trash').expect(200)).body.items.find((r:any)=>r.id===record.id);
    expect(deleted.canRestore).toBe(true);
    f.db.writeRow('users',owner.id,{...owner.d,stationId:'beirut',stationScopeIds:['beirut'],customPermissions:['tasks.view',view,restore]},owner.p,null);
    expect((await ownerAgent.get(api+'/trash').expect(200)).body.items).toEqual([]);
    await managerAgent.post(api+'/entries/'+record.id+'/restore').set(headers).send({version:deleted.version,reason:'ممنوع بعد الانتقال'}).expect(404);
    expect(f.stored(record.id)).toBeNull();
  }finally{f.close();}
});
