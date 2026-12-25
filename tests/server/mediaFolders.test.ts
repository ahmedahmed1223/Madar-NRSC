import { afterAll, beforeAll, expect, it } from 'vitest';
import type request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let owner: request.Agent;
let colleague: request.Agent;
let outsider: request.Agent;

beforeAll(async () => {
  server = await createTestServer();
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', settings.id, {
    ...settings.d,
    stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] },
      { id: 'beirut', name: 'بيروت', linkedIds: [] },
      { id: 'istanbul', name: 'إسطنبول', isMain: true },
    ],
    stationGroups: [],
  }, settings.p, null);
  for (const [id, stationId] of [['usr-7', 'gaza'], ['usr-3', 'gaza'], ['usr-6', 'beirut']]) {
    const account = server.db.getRow('users', id)!;
    server.db.writeRow('users', id, { ...account.d, stationId, customPermissions: ['media.view', 'media.upload'] }, account.p, null);
  }
  owner = await loginAgent(server.app, 'media@akhbar.tv');
  colleague = await loginAgent(server.app, 'journalist@akhbar.tv');
  outsider = await loginAgent(server.app, 'reporter@akhbar.tv');
});
afterAll(() => server.close());

const write = async (agent: request.Agent, op: Record<string, unknown>) => {
  const response = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [op] });
  return response.body.results[0];
};
const folder = (id: string, patch: Record<string, unknown> = {}) => ({
  id, ownerId: 'usr-7', stationId: 'gaza', name: 'مواد التغطية', ...patch,
});
const create = (agent: request.Agent, data: ReturnType<typeof folder>) =>
  write(agent, { c: 'mediaFolders', op: 'upsert', id: data.id, d: data });
const patchFolder = (agent: request.Agent, id: string, patch: Record<string, unknown>) => {
  const row = server.db.getRow('mediaFolders', id)!;
  return write(agent, { c: 'mediaFolders', op: 'upsert', id, baseV: row.v, d: { ...row.d, ...patch } });
};

it('enforces folder ownership, station and tree integrity on collection writes', async () => {
  expect(await create(owner, folder('folder-main'))).toMatchObject({ ok: true });
  expect(await create(owner, folder('folder-duplicate'))).toMatchObject({ ok: false });
  expect(await create(owner, folder('folder-invalid', { name: '../مواد' }))).toMatchObject({ ok: false });
  expect(await create(owner, folder('folder-foreign', { stationId: 'beirut' }))).toMatchObject({ ok: false });
  expect(await create(owner, folder('folder-child', { parentId: 'folder-main' }))).toMatchObject({ ok: true });
  expect(await patchFolder(owner, 'folder-main', { parentId: 'folder-child' })).toMatchObject({ ok: false });
  expect(await patchFolder(colleague, 'folder-main', { name: 'تعديل لا يملكه الزميل' })).toMatchObject({ ok: false });
  const main = server.db.getRow('mediaFolders', 'folder-main')!;
  expect(await write(owner, { c: 'mediaFolders', op: 'delete', id: main.id, baseV: main.v })).toMatchObject({ ok: false });
  const visible = async (agent: request.Agent) => (await agent.get('/api/v1/data')).body.collections.mediaFolders;
  expect((await visible(colleague)).map((row: { id: string }) => row.id)).toContain(main.id);
  expect((await visible(outsider)).map((row: { id: string }) => row.id)).not.toContain(main.id);
});

it('validates asset moves and protects folders that still hold media', async () => {
  const record = server.db.listCollection('media').find(row => !row.d.deletedAt && !row.d.privateMessageMedia)!;
  server.db.writeRow('media', record.id, { ...record.d, ownerId: 'usr-7' }, record.p, null);
  const move = (folderId: string | null) => {
    const row = server.db.getRow('media', record.id)!;
    return write(owner, { c: 'media', op: 'upsert', id: row.id, baseV: row.v, d: { ...row.d, folderId } });
  };
  expect(await move('folder-missing')).toMatchObject({ ok: false });
  expect(await move('folder-child')).toMatchObject({ ok: true });
  expect(server.db.getRow('media', record.id)!.d.folderId).toBe('folder-child');
  expect(await patchFolder(owner, 'folder-child', { deletedAt: new Date().toISOString() })).toMatchObject({ ok: false });
  expect(await move(null)).toMatchObject({ ok: true });
  expect(await patchFolder(owner, 'folder-child', { deletedAt: new Date().toISOString() })).toMatchObject({ ok: true });
  expect(await move('folder-child')).toMatchObject({ ok: false });
});

const trash = async (agent: request.Agent, section = 'media') => (await agent.get('/api/v1/trash').query({ section })).body.data.items;
const restore = (agent: request.Agent, collection: string, id: string, baseV: number) =>
  agent.post(`/api/v1/trash/${collection}/${id}/restore`).set('X-NRCS-Client', 'web').send({ baseV });
const remove = (agent: request.Agent, id: string, baseV?: number) =>
  write(agent, { c: 'mediaFolders', op: 'delete', id, baseV });

it('deletes empty-looking folders with trashed media without destroying media or the folder, and restores in order', async () => {
  const id = 'folder-trash-media', name = 'مجلد تجريبي قابل للاستعادة';
  expect(await create(owner, folder(id, { name }))).toMatchObject({ok:true});
  const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(256, 33)]);
  const upload = await owner.post('/api/v1/media/upload').set('X-NRCS-Client','web').set('Content-Type','image/png').set('X-File-Name','qa-folder-file.png').send(bytes);
  expect(upload.status).toBe(201);
  const fileId='qa-folder-restorable-file';
  const url=upload.body.data.url;
  expect(await write(owner,{c:'media',op:'upsert',id:fileId,d:{id:fileId,title:'QA folder image',fileName:'qa-folder-file.png',url,mediaType:'IMAGE',ownerId:'usr-7',uploadedById:'usr-7',folderId:id}})).toMatchObject({ok:true});
  const original=server.db.getRow('media',fileId)!;
  expect((await owner.get(url).buffer(true)).body).toEqual(bytes);
  const media = () => server.db.getRow('media', original.id)!;
  const activeFolder = server.db.getRow('mediaFolders', id)!;
  expect(await remove(owner, id, activeFolder.v)).toMatchObject({ok:false});
  const row = media();
  expect(await write(owner, { c:'media',op:'upsert',id:row.id,baseV:row.v,d:{...row.d,deletedAt:new Date().toISOString()} })).toMatchObject({ok:true});
  const trashedAsset = media();
  expect(await remove(owner, id, activeFolder.v-1)).toMatchObject({ok:false});
  // The server must distinguish a restorable file from a live one.
  expect(await remove(owner, id, activeFolder.v)).toMatchObject({ok:true});
  const deletedFolder = server.db.getRow('mediaFolders', id)!;
  expect(deletedFolder.d.deletedAt).toEqual(expect.any(String));
  expect(deletedFolder.d).toMatchObject({id,name,ownerId:'usr-7',stationId:'gaza'});
  expect(media()).toEqual(trashedAsset);
  const bootstrap=(await colleague.get('/api/v1/data')).body.collections.mediaFolders;
  expect(bootstrap.map((r:any)=>r.id)).not.toContain(id);
  expect((await trash(owner)).find((item:any)=>item.id===id)).toMatchObject({collection:'mediaFolders',version:deletedFolder.v,retentionDays:0});
  expect((await trash(colleague)).map((item:any)=>item.id)).not.toContain(id);
  expect((await trash(outsider)).map((item:any)=>item.id)).not.toContain(id);
  expect((await restore(colleague,'mediaFolders',id,deletedFolder.v)).status).toBe(404);
  expect((await restore(outsider,'mediaFolders',id,deletedFolder.v)).status).toBe(404);
  expect(await patchFolder(owner,id,{deletedAt:null})).toMatchObject({ok:false});
  expect((await restore(owner,'media',media().id,media().v)).status).toBeGreaterThanOrEqual(400);
  expect(media()).toEqual(trashedAsset);
  expect((await restore(owner,'mediaFolders',id,deletedFolder.v-1)).status).toBe(409);
  expect((await restore(owner,'mediaFolders',id,deletedFolder.v)).status).toBe(200);
  expect(server.db.getRow('mediaFolders',id)!.d.deletedAt).toBeNull();
  expect((await restore(owner,'media',media().id,media().v)).status).toBe(200);
  expect(media().d.folderId).toBe(id);
  expect(media().d.deletedAt).toBeNull();
  expect(media().d.fileUrl).toBe(original.d.fileUrl);
  expect(media().d.url).toBe(original.d.url);
  expect(server.db.getUpload(upload.body.data.id)).not.toBeNull();
  expect((await owner.get(url).buffer(true)).body).toEqual(bytes);
});

it('retains deleted folder trees, rejects name and parent conflicts, and never permits folder purge', async () => {
  const p='folder-trash-parent', child='folder-trash-nested';
  expect(await create(owner, folder(p,{name:'أب تجريبي'}))).toMatchObject({ok:true});
  expect(await create(owner, folder(child,{parentId:p,name:'فرع تجريبي'}))).toMatchObject({ok:true});
  expect(await patchFolder(owner,child,{name:'تغيير مخفي',deletedAt:new Date().toISOString()})).toMatchObject({ok:false});
  expect(await remove(owner,p,server.db.getRow('mediaFolders',p)!.v)).toMatchObject({ok:false});
  expect(await remove(owner,child,server.db.getRow('mediaFolders',child)!.v)).toMatchObject({ok:true});
  expect(await remove(owner,p,server.db.getRow('mediaFolders',p)!.v)).toMatchObject({ok:true});
  const cp=server.db.getRow('mediaFolders',child)!, pp=server.db.getRow('mediaFolders',p)!;
  expect(cp.d.parentId).toBe(p);
  expect((await trash(owner)).map((i:any)=>i.id)).toEqual(expect.arrayContaining([p,child]));
  expect((await restore(owner,'mediaFolders',child,cp.v)).status).toBeGreaterThanOrEqual(400);
  expect(await create(owner,folder('folder-trash-name-conflict',{name:'أب تجريبي'}))).toMatchObject({ok:true});
  expect((await restore(owner,'mediaFolders',p,pp.v)).status).toBeGreaterThanOrEqual(400);
  const admin=await loginAgent(server.app,'admin@akhbar.tv');
  const purge=await admin.post(`/api/v1/trash/mediaFolders/${p}/purge`).set('X-NRCS-Client','web').send({baseV:pp.v,confirmed:true});
  expect(purge.status).toBeGreaterThanOrEqual(400);
  expect(server.db.getRow('mediaFolders',p)).toEqual(pp);
  expect(await remove(owner,'folder-trash-name-conflict',server.db.getRow('mediaFolders','folder-trash-name-conflict')!.v)).toMatchObject({ok:true});
  expect((await restore(owner,'mediaFolders',p,pp.v)).status).toBe(200);
  expect((await restore(owner,'mediaFolders',child,cp.v)).status).toBe(200);
  expect(server.db.getRow('mediaFolders',child)!.d.parentId).toBe(p);
});

it('rejects guessed folder IDs without returning hidden record data', async () => {
  const id='qa-hidden-folder';
  expect(await create(owner,folder(id,{name:'مجلد خاص بالنطاق'}))).toMatchObject({ok:true});
  const active=server.db.getRow('mediaFolders',id)!;
  const denied=await remove(outsider,id,active.v);
  expect(denied.ok).toBe(false);
  expect(denied).not.toHaveProperty('current');
  expect(await remove(owner,id,active.v)).toMatchObject({ok:true});
  const deleted=server.db.getRow('mediaFolders',id)!;
  for(const actor of [colleague,outsider]) {
    const guessed=await remove(actor,id,deleted.v);
    expect(guessed.ok).toBe(false);
    expect(guessed).not.toHaveProperty('current');
  }
});

it('concurrent restore and deletion cannot leave active media in a deleted folder', async () => {
  const id='qa-folder-concurrent-restore', assetId='qa-media-concurrent-restore';
  expect(await create(owner,folder(id,{name:'تزامن الاستعادة'}))).toMatchObject({ok:true});
  const item = { id:assetId,title:'QA',fileName:'qa.png',url:'/avatar.svg',mediaType:'IMAGE',ownerId:'usr-7',uploadedById:'usr-7',folderId:id };
  expect(await write(owner,{c:'media',id:assetId,op:'upsert',d:item})).toMatchObject({ok:true});
  const active=server.db.getRow('media',assetId)!;
  expect(await write(owner,{c:'media',id:assetId,op:'upsert',baseV:active.v,d:{...active.d,deletedAt:new Date().toISOString()}})).toMatchObject({ok:true});
  const folderVersion=server.db.getRow('mediaFolders',id)!.v, fileVersion=server.db.getRow('media',assetId)!.v;
  const [removed, restored] = await Promise.all([remove(owner,id,folderVersion), restore(owner,'media',assetId,fileVersion)]);
  expect(Number(removed.ok)+Number(restored.status===200)).toBe(1);
  expect(!!server.db.getRow('mediaFolders',id)?.d.deletedAt).toBe(!!server.db.getRow('media',assetId)?.d.deletedAt);
  expect(server.db.getRow('media',assetId)?.d.folderId).toBe(id);
});

it('concurrent assignment and folder deletion cannot create an active orphan reference', async () => {
  const id='qa-folder-concurrent-assignment', assetId='qa-media-concurrent-assignment';
  expect(await create(owner,folder(id,{name:'تزامن الإضافة'}))).toMatchObject({ok:true});
  const item={id:assetId,title:'QA',fileName:'qa.png',url:'/avatar.svg',mediaType:'IMAGE',ownerId:'usr-7',uploadedById:'usr-7',folderId:id};
  const version=server.db.getRow('mediaFolders',id)!.v;
  const [removed, assigned]=await Promise.all([remove(owner,id,version),write(owner,{c:'media',op:'upsert',id:assetId,d:item})]);
  expect(Number(removed.ok)+Number(assigned.ok)).toBe(1);
  const actualFolder=server.db.getRow('mediaFolders',id)!;
  const actualMedia=server.db.getRow('media',assetId);
  if (removed.ok) {expect(actualFolder.d.deletedAt).toEqual(expect.any(String));expect(actualMedia).toBeNull();}
  else {expect(actualFolder.d.deletedAt).toBeFalsy();expect(actualMedia?.d.folderId).toBe(id);}
});
