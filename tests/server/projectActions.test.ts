import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { templateColumns } from '../../src/shared/workProjects';
import { buildAuthContext } from '../../src/server/auth';
import { personalProjectCounts } from '../../src/server/workProjects';

const url = '/api/v1/work-projects';
const create = { name: 'لوحة التغطية', goal: 'نشرة الصباح', stationId: 'gaza', ownerId: 'usr-1',
  memberIds: ['usr-3'], status: 'ACTIVE', type: 'EDITORIAL', startsOn: '2027-01-01', endsOn: '2027-01-31',
  columns: templateColumns('TECHNICAL'), idempotencyKey: randomUUID() };

async function fixture() {
  const s = await createTestServer();
  const { db, app } = s;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', { ...settings.d, stations: [
    {id:'gaza',name:'غزة',linkedIds:[]}, {id:'beirut',name:'بيروت',linkedIds:[]},
  ] }, settings.p, null);
  async function user(id: string, stationId: string, manage: boolean) {
    const record = db.getRow('users', id)!;
    db.writeRow('users', id, { ...record.d, stationId, stationScopeIds: [stationId],
      customPermissions: ['projects.view', manage ? 'projects.manage' : '!projects.manage'] }, record.p, null);
    return (await loginAgent(app, record.d.email)).set('X-NRCS-Client','web');
  }
  const member = await user('usr-3', 'gaza', false);
  const other = await user('usr-6', 'beirut', true);
  const admin = (await loginAgent(app, 'admin@akhbar.tv')).set('X-NRCS-Client','web');
  const original = (await admin.post(url).send(create).expect(201)).body;
  const path = url + '/' + original.id;
  const task = { id:'project-action-source', title:'عمل مستقل', status:'TODO', priority:'NORMAL', assigneeId:'usr-1' };
  db.writeRow('tasks', task.id, task, 0, null);
  const ref = {kind:'tasks',id:task.id};
  const { project } = (await admin.post(path+'/links').send({revision:1, ref}).expect(200)).body;
  const run = (action: string, revision: number, extras: object = {}) => admin.post(path+'/actions')
    .send({ action, revision, idempotencyKey:randomUUID(), ...extras });
  return { ...s, member, other, admin, project, path, run, task:db.getRow('tasks', task.id), ref };
}

it('duplicates settings and columns once without original links, members or task mutations', async () => {
  const f = await fixture();
  try {
    const { project, run, admin, path, db, task, ref } = f;
    const copy = {name:'نسخة بلا مهام', idempotencyKey:randomUUID()};
    const [a,b] = await Promise.all([run('duplicate', project.revision, copy),run('duplicate', project.revision, copy)]);
    expect([a.status,b.status].sort()).toEqual([200,201]);
    expect(a.body.id).toBe(b.body.id);
    expect(a.body.id).not.toBe(project.id);
    expect(a.body).toMatchObject({ name:copy.name, goal:create.goal, status:'PLANNED', columns:create.columns, memberIds:[], revision:1 });
    expect((await admin.get(url+'/'+a.body.id).expect(200)).body.tasks).toEqual([]);
    expect((await admin.get(path).expect(200)).body.project).toEqual(project);
    await run('duplicate',project.revision,{...copy,name:'تغيير'}).expect(409);
    await run('duplicate',project.revision,{...copy,memberIds:['usr-3']}).expect(400);
    await run('rename',project.revision,{name:'   '}).expect(400);
    const changes = await Promise.all(['الاسم الأول','الاسم الثاني'].map(name=>run('rename',project.revision,{name})));
    expect(changes.map(r=>r.status).sort()).toEqual([200,409]);
    expect(db.getRow('tasks',ref.id)).toEqual(task);
    expect(db.listCollection('auditLogs').filter(r=>r.d.actionType==='WORK_PROJECT_DUPLICATED')).toHaveLength(1);
  } finally { f.close(); }
});

it('limits trash to current managers, detaches indexes while trashed and restores the same records', async () => {
  const f = await fixture();
  try {
    const { admin, member, other, path, run, project, db, task, ref } = f;
    const counts = () => personalProjectCounts(db,buildAuthContext(db,db.getRow('users','usr-3')!.d,'project-count-test'));
    expect(counts()).toEqual({total:1,active:1,partial:false});
    const attempt = { action:'trash',revision:project.revision,idempotencyKey:randomUUID() };
    await member.post(path+'/actions').send(attempt).expect(403);
    await other.post(path+'/actions').send(attempt).expect(404);
    await member.get(url+'?trash=1').expect(403);
    await run('restore',project.revision).expect(404);
    const archived = (await run('archive',project.revision).expect(200)).body;
    expect(archived.status).toBe('ARCHIVED');
    await admin.delete(path+'/links').send({revision:archived.revision,ref}).expect(422);
    const key = {idempotencyKey:randomUUID()};
    const deleted = (await run('trash',archived.revision,key).expect(200)).body;
    expect(deleted.trashedAt).toBeTruthy();
    expect((await run('trash',archived.revision,key).expect(200)).body).toEqual(deleted);
    for (const agent of [admin,member,other]) {
      expect((await agent.get(url).expect(200)).body.items).toEqual([]);
      await agent.get(path).expect(404);
    }
    expect(db.listMetadataWithPrefix('work-project:v1:member:usr-3:',10)).toEqual([]);
    expect(counts()).toEqual({total:0,active:0,partial:false});
    await admin.post(url).send(create).expect(404);
    await admin.patch(path).send({revision:deleted.revision,name:'مرفوض'}).expect(404);
    await run('duplicate',deleted.revision,{name:'مرفوض'}).expect(404);
    await member.post(path+'/actions').send({...attempt,action:'restore',revision:deleted.revision}).expect(404);
    expect((await other.get(url+'?trash=1').expect(200)).body.items).toEqual([]);
    expect((await admin.get(url+'?trash=1').expect(200)).body.items).toEqual([deleted]);
    await run('restore',archived.revision).expect(409);
    const restored = (await run('restore',deleted.revision).expect(200)).body;
    expect(restored.status).toBe('ARCHIVED');
    expect((await admin.get(url+'?trash=1').expect(200)).body.items).toEqual([]);
    expect((await run('reopen',restored.revision).expect(200)).body.status).toBe('ACTIVE');
    expect((await admin.get(path).expect(200)).body.tasks).toMatchObject([{id:ref.id}]);
    expect((await member.get(url).expect(200)).body.items).toHaveLength(1);
    expect(counts()).toEqual({total:1,active:1,partial:false});
    expect(db.getRow('tasks',ref.id)).toEqual(task);
  } finally { f.close(); }
});

it('rechecks ownership and permissions on trash receipts, including the old owner after revocation', async () => {
  const f = await fixture();
  try {
    const { member, admin, db } = f;
    const permissions = (manage:boolean) => {
      const u = db.getRow('users','usr-3')!;
      db.writeRow('users',u.id,{...u.d,customPermissions:['projects.view',manage?'projects.manage':'!projects.manage']},u.p,null);
    };
    permissions(true);
    const owned = (await member.post(url).send({...create,ownerId:'usr-3',memberIds:[]}).expect(201)).body;
    const route = url+'/'+owned.id+'/actions';
    const move = {action:'trash',revision:1,idempotencyKey:randomUUID()};
    const item = (await member.post(route).send(move).expect(200)).body;
    expect((await member.get(url+'?trash=1').expect(200)).body.items).toEqual([item]);
    permissions(false);
    await member.get(url+'?trash=1').expect(403);
    await member.post(route).send(move).expect(404);
    await member.post(route).send({...move,action:'restore',revision:item.revision,idempotencyKey:randomUUID()}).expect(404);
    expect((await admin.get(url+'?trash=1').expect(200)).body.items.map(p=>p.id)).toEqual([item.id]);
  } finally { f.close(); }
});
