import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app';
import * as reports from '../../src/server/assistantReports';
import { NewsroomDatabase } from '../../src/server/db';
import { createTestServer, loginAgent } from '../helpers';

const adminRoute = '/api/v1/admin/ai/workspace-assistant';
const endpoint = '/api/v1/workspace-assistant';
const archive = endpoint + '/archive-source';
const web = { 'X-NRCS-Client': 'web' };
const env = { DATABASE_ENGINE: 'sqlite', WORKSPACE_ASSISTANT_ENABLED: 'true', WIRE_POLL_MINUTES: '0',
  NOTIFY_DELIVERY_SECONDS: '0', STORAGE_SYNC_SECONDS: '0', BACKUP_INTERVAL_HOURS: '0' };
type Agent = Awaited<ReturnType<typeof loginAgent>>;
const settings = async (actor: Agent) => (await actor.get(adminRoute).expect('Cache-Control', 'no-store').expect(200)).body.data;
const save = (actor: Agent, version: string, enabled: boolean) =>
  actor.put(adminRoute).set(web).send({enabled, expectedVersion:version});
const ask = (actor: Agent) => actor.post(endpoint).set(web).send({question:'كيف أسجل إنجاز؟'});

it('respects the deployment master switch and never turns on a classified endpoint', async () => {
  const fixture = await createTestServer({...env, WORKSPACE_ASSISTANT_ENABLED:'false',
    WORKSPACE_ASSISTANT_CLASSIFIED_PREVIEW_ENABLED:'true'});
  try {
    const actor = await loginAgent(fixture.app, 'admin@akhbar.tv');
    const initial = await settings(actor);
    expect(initial).toEqual({enabled:true, deploymentEnabled:false, available:false, version:expect.any(String)});
    const before = fixture.db.currentRev();
    expect((await save(actor,initial.version,true).expect(409)).body.code).toBe('WORKSPACE_ASSISTANT_DEPLOYMENT_DISABLED');
    expect(fixture.db.currentRev()).toBe(before);
    await actor.get(endpoint).expect(200,{success:true,available:false});
    await ask(actor).expect(404);
    await actor.get(archive).expect(404);
  } finally { fixture.close(); }
});

it('applies an audited preference immediately, scoped to admin, session and revision, with no provider or permission changes', async () => {
  const fixture = await createTestServer({...env,WORKSPACE_ASSISTANT_CLASSIFIED_PREVIEW_ENABLED:'true'});
  const {app,db} = fixture;
  const outside=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('no provider permitted'));
  try {
    const editor = db.getRow('users','usr-2')!;
    db.writeRow('users',editor.id,{...editor.d, customPermissions:['system.settings']},editor.p,null);
    const actor = await loginAgent(app,'admin@akhbar.tv');
    const other = await loginAgent(app,'admin@akhbar.tv');
    const employee = await loginAgent(app,editor.d.email);
    await request(app).get(adminRoute).expect(401);
    await employee.get(adminRoute).expect(403);
    const initial=await settings(actor);
    expect(initial).toEqual({enabled:true,deploymentEnabled:true,available:true,version:expect.any(String)});
    const {version}=initial;
    const users = db.listCollection('users');
    const general = db.getRow('settings','singleton');
    const audit = () => db.listCollection('auditLogs').filter(row=>row.d.actionType==='WORKSPACE_ASSISTANT_SETTINGS_UPDATED');
    await save(employee,version,false).expect(403);
    await actor.put(adminRoute).send({enabled:false,expectedVersion:version}).expect(403);
    await actor.put(adminRoute).set(web).send({enabled:'false',expectedVersion:version}).expect(400);
    await actor.put(adminRoute).set(web).send({enabled:false,expectedVersion:version,classifiedPreview:true}).expect(400);
    await save(other,version,false).expect(409);
    expect(audit()).toHaveLength(0);
    await ask(employee).expect(200);
    await employee.get(archive).expect(200,{available:true});
    const off=(await save(actor,version,false).expect(200).expect('Cache-Control','no-store')).body.data;
    expect(off).toMatchObject({enabled:false,deploymentEnabled:true,available:false});
    expect(off.version).not.toEqual(version);
    expect((await save(actor,version,true).expect(409)).body.code).toBe('WORKSPACE_ASSISTANT_SETTINGS_CHANGED');
    await employee.get(endpoint).expect(200,{success:true,available:false});
    expect((await ask(employee).expect(404)).body.code).toBe('WORKSPACE_ASSISTANT_DISABLED');
    await employee.post(endpoint).set(web).send({kind:'classified-draft-preview'}).expect(404);
    await employee.get(archive).expect(404);
    await employee.post(archive).set(web).send({}).expect(404);
    await save(actor,off.version,false).expect(200);
    expect(audit()).toHaveLength(1);
    expect(audit()[0].d).toMatchObject({userId:'usr-1',targetEntity:'settings',details:expect.stringContaining('إيقاف')});
    await save(actor,off.version,true).expect(200);
    await employee.get(endpoint).expect(200,{success:true,available:true});
    await employee.get(archive).expect(200,{available:true});
    await ask(employee).expect(200);
    expect(audit()).toHaveLength(2);
    expect(db.listCollection('users')).toEqual(users);
    expect(db.getRow('settings','singleton')).toEqual(general);
    expect(db.getMeta('integrations.aiWorkspace.localPolicy.v1')).toBeNull();
    expect(db.getMeta('ai_daily_request_budget')).toBeNull();
    expect(outside).not.toHaveBeenCalled();
  } finally { outside.mockRestore(); fixture.close(); }
});

it('persists across server and database reopen, stays independent of other databases and of classified preview', async () => {
  const fixture = await createTestServer(env);
  const second = await createTestServer(env);
  let reopened:NewsroomDatabase|undefined;
  try {
    const admin = await loginAgent(fixture.app,'admin@akhbar.tv');
    const initial=await settings(admin);
    const off=(await save(admin,initial.version,false).expect(200)).body.data;
    fixture.db.close();
    reopened=new NewsroomDatabase(fixture.dir,undefined,undefined,undefined,fixture.config.database.storedSecrets);
    const fresh=await loginAgent(createApp(reopened,fixture.config).app,'admin@akhbar.tv');
    const after=await settings(fresh);
    expect(after).toMatchObject({enabled:false,deploymentEnabled:true,available:false});
    await ask(fresh).expect(404);
    await save(fresh,off.version,true).expect(409);
    await save(fresh,after.version,true).expect(200);
    await ask(fresh).expect(200);
    await fresh.get(archive).expect(404);
    await fresh.post(endpoint).set(web).send({kind:'classified-draft-preview',draftId:'synthetic',expectedRevision:1}).expect(404);
    const isolated=await loginAgent(second.app,'admin@akhbar.tv');
    await save(isolated,initial.version,false).expect(409);
    await isolated.get(endpoint).expect(200,{success:true,available:true});
  } finally { reopened?.close(); second.close(); fixture.close(); }
});

it('withholds a slow report even when the assistant is disabled and enabled again during its read', async () => {
  const fixture=await createTestServer(env);
  const held=vi.spyOn(reports,'assistantAsyncReport');
  try {
    const actor=await loginAgent(fixture.app,'admin@akhbar.tv');
    const {version}=await settings(actor);
    held.mockImplementationOnce(async()=>{
      const off=(await save(actor,version,false).expect(200)).body.data;
      await save(actor,off.version,true).expect(200);
      return {kind:'assistant-report',state:'complete',source:{title:'private-report'}} as never;
    });
    const reply=await actor.post(endpoint).set({...web,'X-NRCS-Assistant-Actor':'usr-1','X-NRCS-Assistant-Database':fixture.db.dbId})
      .send({question:'تقرير نشاط المستخدمين اليوم'}).expect(404);
    expect(held).toHaveBeenCalledTimes(1);
    expect(reply.text).not.toContain('private-report');
  } finally { held.mockRestore(); fixture.close(); }
});

it('rolls back on audit failure and rejects a previously authorized admin after a role change', async () => {
  const fixture = await createTestServer(env);
  const {app, db} = fixture;
  try {
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const snapshot = await settings(admin);
    const before = db.currentRev();
    const write = db.writeRow.bind(db);
    const audit = vi.spyOn(db, 'writeRow').mockImplementation((...args) => {
      if (args[0] === 'auditLogs') throw new Error('private-audit-diagnostic');
      return write(...args);
    });
    try {
      const failure = await save(admin, snapshot.version, false).expect(503);
      expect(failure.text).not.toContain('private-audit-diagnostic');
      expect(db.currentRev()).toBe(before);
      expect(await settings(admin)).toEqual(snapshot);
      await admin.get(endpoint).expect(200, {success:true,available:true});
    } finally { audit.mockRestore(); }
    const row = db.getRow('users','usr-1')!;
    db.writeRow('users',row.id,{...row.d,role:'EDITOR',customPermissions:['system.settings']},row.p,null);
    await save(admin, snapshot.version, false).expect(403);
    await admin.get(adminRoute).expect(403);
    await admin.get(endpoint).expect(200, {success:true,available:true});
  } finally { fixture.close(); }
});

it('does not mistake an unreadable stored preference for an enabled default', async () => {
  const fixture = await createTestServer(env);
  try {
    const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
    const {version} = await settings(admin);
    fixture.db.setMeta('integrations.aiWorkspace.assistant.v1','private-invalid-policy');
    await admin.get(endpoint).expect(200,{success:true,available:false});
    await ask(admin).expect(404);
    const denied = await admin.get(adminRoute).expect(503);
    expect(denied.text).not.toContain('private-invalid-policy');
    await save(admin,version,true).expect(503);
    expect(fixture.db.getMeta('integrations.aiWorkspace.assistant.v1')).toBe('private-invalid-policy');
  } finally { fixture.close(); }
});
