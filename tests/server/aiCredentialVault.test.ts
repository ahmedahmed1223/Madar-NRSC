import Database from 'better-sqlite3';
import { copyFileSync,readFileSync } from 'node:fs';
import { randomBytes,randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect,it,vi } from 'vitest';
import { NewsroomDatabase } from '../../src/server/db';
import { mutateAiVaultEnvelope,StoredSecrets } from '../../src/server/storedSecrets';
import { AI_VAULT_CREDENTIALS,AI_VAULT_REGISTRY,readAiVaultMetadata,changeAiVault,authorizeManagedAiModelLookup,getAiVaultPin,matchesCopilotVaultPin,dispatchVaultCopilot } from '../../src/server/aiCredentialVault';
import { createTestServer } from '../helpers';

const master = () => randomBytes(32).toString('hex');
const value = () => 'synthetic-only-' + randomUUID();
const optIn = () => true as const;
async function fixture(key?:string) {
  const server=await createTestServer({STORED_SECRETS_KEY:key??''});
  const identity=(email:string)=>{
    const user=server.db.listCollection('users').find(r=>r.d.email===email)!.d;
    const sessionId=randomUUID();
    server.db.createSession(sessionId,user.id,3600000,undefined,undefined);
    return {userId:user.id,sessionId,databaseId:server.db.dbId};
  };
  return {...server,identity};
}
function ready<T extends {kind:string}>(result:T){
  if(result.kind!=='ready') throw Error('No ready vault metadata');
  return result as Extract<T,{kind:'ready'}>;
}
function rawBackup(file:string,key:string){
  const raw=new Database(file,{readonly:true,fileMustExist:true});
  try{return raw.prepare('SELECT value FROM meta WHERE key=?').pluck().get(key) as string;}
  finally{raw.close();}
}

it('denies unencrypted writes even below the dormant admin service',async()=>{
  const f=await fixture();
  try {
    const admin=f.identity('admin@akhbar.tv');
    const version=ready(readAiVaultMetadata(f.db,admin,optIn)).version;
    expect(changeAiVault(f.db,admin,optIn,{action:'create',expectedVersion:version,provider:'openai',secret:value()})).toEqual({kind:'encryption-required'});
    expect(()=>f.db.setMeta(AI_VAULT_CREDENTIALS,value())).toThrow();
    expect(f.db.getMeta(AI_VAULT_REGISTRY)).toBeNull();
    expect(f.db.getMeta(AI_VAULT_CREDENTIALS)).toBeNull();
  } finally {f.close();}
});

it('gates writes by current authenticated actor and explicit grant and rotates/revokes only with CAS',async()=>{
  const f=await fixture(master());
  const deniedFetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('No provider requests'));
  try {
    const admin=f.identity('admin@akhbar.tv'), ordinary=f.identity('editor@akhbar.tv');
    const draft={action:'create',expectedVersion:'bad',provider:'openai',secret:value()};
    expect(changeAiVault(f.db,ordinary,optIn,draft)).toEqual({kind:'forbidden'});
    expect(changeAiVault(f.db,admin,undefined,draft)).toEqual({kind:'forbidden'});
    expect(readAiVaultMetadata(f.db,{...admin,databaseId:'another-installation'},optIn)).toEqual({kind:'forbidden'});
    const start=ready(readAiVaultMetadata(f.db,admin,optIn));
    const created=ready(changeAiVault(f.db,admin,optIn,{...draft,expectedVersion:start.version}));
    expect(created.profiles).toHaveLength(1);
    expect(f.db.getMeta(AI_VAULT_CREDENTIALS) === null).toBe(true);
    expect(f.db.lockMeta(AI_VAULT_CREDENTIALS) === null).toBe(true);
    expect(f.db.listMetadataWithPrefix('integrations.').some(row=>row.key===AI_VAULT_CREDENTIALS)).toBe(false);
    expect(()=>f.db.setMeta(AI_VAULT_CREDENTIALS,value())).toThrow();
    expect(()=>f.db.lockMeta(AI_VAULT_CREDENTIALS,value())).toThrow();
    expect(()=>f.db.pruneExpiringMetadata('integrations.',new Date().toISOString())).toThrow();
    expect(()=>f.db[mutateAiVaultEnvelope](()=>value())).toThrow('require a transaction');

    expect(changeAiVault(f.db,admin,optIn,{...draft,expectedVersion:start.version})).toEqual({kind:'stale'});
    const id=created.profiles[0].id;
    expect(changeAiVault(f.db,admin,optIn,{action:'rotate',expectedVersion:created.version,id,secret:'fake',endpoint:'https://invalid.example'})).toEqual({kind:'invalid'});
    expect(changeAiVault(f.db,admin,optIn,{action:'create',expectedVersion:created.version,provider:'unsupported-provider',secret:value()})).toEqual({kind:'invalid'});
    const second=value();
    const rotated=ready(changeAiVault(f.db,admin,optIn,{action:'rotate',id,expectedVersion:created.version,secret:second}));
    expect(rotated.profiles).toEqual([expect.objectContaining({id,provider:'openai',state:'active',revision:2})]);
    expect(JSON.stringify(rotated).includes(second)).toBe(false);
    expect(JSON.stringify(rotated).includes(draft.secret)).toBe(false);
    const deniedMeta=vi.spyOn(f.db,'getMeta');
    try {
      expect(readAiVaultMetadata(f.db,admin,optIn)).toEqual(rotated);
      expect(deniedMeta.mock.calls.some(([key])=>key===AI_VAULT_CREDENTIALS)).toBe(false);
    } finally {deniedMeta.mockRestore();}
    const revoked=ready(changeAiVault(f.db,admin,optIn,{action:'revoke',id,expectedVersion:rotated.version}));
    expect(revoked.profiles).toEqual([expect.objectContaining({id,state:'revoked',revision:3})]);
    expect(changeAiVault(f.db,admin,optIn,{action:'rotate',id,expectedVersion:revoked.version,secret:value()})).toEqual({kind:'not-found'});
    f.db.deleteSession(admin.sessionId);
    expect(readAiVaultMetadata(f.db,admin,optIn)).toEqual({kind:'forbidden'});
    const audit=JSON.stringify(f.db.listCollection('auditLogs'));
    expect(audit.includes(draft.secret)||audit.includes(second)).toBe(false);
    expect(deniedFetch).not.toHaveBeenCalled();
  }finally{deniedFetch.mockRestore();f.close();}
});

it('isolates same-provider credentials across rotation and revocation and keeps inspection read-only',async()=>{
  const key=master(), f=await fixture(key);
  const blockedFetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('No provider requests'));
  try {
    const operator=f.identity('admin@akhbar.tv');
    const inspectOnly:NonNullable<Parameters<typeof readAiVaultMetadata>[2]>=(_actor,action)=>action==='inspect';
    const firstSecret=value(), siblingSecret=value(), replacement=value();
    const initial=ready(readAiVaultMetadata(f.db,operator,inspectOnly));
    const create={action:'create',provider:'openai',secret:firstSecret,expectedVersion:initial.version};
    expect(changeAiVault(f.db,operator,inspectOnly,create)).toEqual({kind:'forbidden'});
    const first=ready(changeAiVault(f.db,operator,optIn,create));
    const pair=ready(changeAiVault(f.db,operator,optIn,{...create,secret:siblingSecret,expectedVersion:first.version}));
    const [selected,sibling]=pair.profiles;
    expect(selected.id).not.toBe(sibling.id);
    const rotate={action:'rotate',id:selected.id,secret:replacement,expectedVersion:pair.version};
    expect(changeAiVault(f.db,operator,inspectOnly,rotate)).toEqual({kind:'forbidden'});
    expect(readAiVaultMetadata(f.db,operator,inspectOnly)).toEqual(pair);
    const rotated=ready(changeAiVault(f.db,operator,optIn,rotate));
    expect(rotated.profiles).toEqual([{...selected,revision:2,updatedAt:expect.any(String)},sibling]);

    // Read only this synthetic encrypted backup to distinguish stored key isolation from a UI projection.
    const assertStored=async (expected:Record<string,string>)=>{
      const backup=await f.db.createBackup();
      const file=join(f.db.backupsDir,backup.fileName);
      const encrypted=rawBackup(file,AI_VAULT_CREDENTIALS);
      const contents=JSON.parse(new StoredSecrets({key}).openAiVault(encrypted).value);
      for (const secret of [firstSecret,siblingSecret,replacement])
        expect(readFileSync(file).includes(secret)).toBe(false);
      expect(Object.keys(contents.secrets).sort()).toEqual(Object.keys(expected).sort());
      for (const [id,secret] of Object.entries(expected)) expect(contents.secrets[id]===secret).toBe(true);
    };
    await assertStored({[selected.id]:replacement,[sibling.id]:siblingSecret});
    const revoke={action:'revoke',id:selected.id,expectedVersion:rotated.version};
    expect(changeAiVault(f.db,operator,inspectOnly,revoke)).toEqual({kind:'forbidden'});
    const revoked=ready(changeAiVault(f.db,operator,optIn,revoke));
    expect(revoked.profiles).toEqual([{...selected,state:'revoked',revision:3,updatedAt:expect.any(String)},sibling]);
    await assertStored({[sibling.id]:siblingSecret});
    const projection=JSON.stringify([readAiVaultMetadata(f.db,operator,inspectOnly),f.db.listCollection('auditLogs')]);
    for (const secret of [firstSecret,siblingSecret,replacement]) expect(projection.includes(secret)).toBe(false);
    expect(blockedFetch).not.toHaveBeenCalled();
  } finally {blockedFetch.mockRestore();f.close();}
});

it('keeps named provider references bound to their reviewed purpose and workspace scopes', async () => {
  const f = await fixture(master());
  try {
    const admin = f.identity('admin@akhbar.tv');
    const initial = ready(readAiVaultMetadata(f.db, admin, optIn));
    const copilot = ready(changeAiVault(f.db, admin, optIn, {
      action: 'create', provider: 'openai', secret: value(), expectedVersion: initial.version, selected:true,
      name: 'مساعد غرفة الأخبار', purpose: 'copilot', scopes: ['newsroom'],
    }));
    const first = copilot.profiles[0];
    expect(first).toMatchObject({ name: 'مساعد غرفة الأخبار', purpose: 'copilot', scopes: ['newsroom'] });
    expect(getAiVaultPin(f.db, 'openai', 'copilot', 'newsroom')?.profileId).toBe(first.id);
    expect(getAiVaultPin(f.db, 'openai', 'copilot', 'programmes')).toBeUndefined();
    expect(getAiVaultPin(f.db, 'openai', 'provider-check', 'system-admin')).toBeUndefined();

    const checking = ready(changeAiVault(f.db, admin, optIn, {
      action: 'create', provider: 'openai', secret: value(), expectedVersion: copilot.version, selected:true,
      name: 'فحص اتصال OpenAI', purpose: 'provider-check', scopes: ['system-admin'],
    }));
    const second = checking.profiles[1];
    expect(getAiVaultPin(f.db, 'openai', 'provider-check', 'system-admin')?.profileId).toBe(second.id);
    expect(getAiVaultPin(f.db, 'openai', 'copilot', 'newsroom')?.profileId).toBe(first.id);
    expect(JSON.stringify(checking)).not.toMatch(/synthetic-only|apiKey|secret/i);
  } finally { f.close(); }
});

it('fences a pin when an equally revised sibling reference becomes selected',async()=>{
  const f=await fixture(master());
  try{
    const admin=f.identity('admin@akhbar.tv');
    const initial=ready(readAiVaultMetadata(f.db,admin,optIn));
    const first=ready(changeAiVault(f.db,admin,optIn,{action:'create',provider:'openai',secret:value(),name:'الأول',purpose:'copilot',scopes:['newsroom'],selected:true,
      expectedVersion:initial.version}));
    const pin=getAiVaultPin(f.db,'openai','copilot','newsroom');
    expect(pin?.profileId).toBe(first.profiles[0].id);
    const second=ready(changeAiVault(f.db,admin,optIn,{action:'create',provider:'openai',secret:value(),name:'الثاني',purpose:'copilot',scopes:['newsroom'],selected:true,
      expectedVersion:first.version}));
    expect(second.profiles.map(item=>item.revision)).toEqual([1,1]);
    expect(getAiVaultPin(f.db,'openai','copilot','newsroom')?.profileId).toBe(second.profiles[1].id);
    expect(matchesCopilotVaultPin(f.db,pin!)).toBe(false);
    const start=vi.fn(async()=>({ok:true}));
    expect(dispatchVaultCopilot(f.db,pin!,()=>undefined,start)).toMatchObject({kind:'stale'});
    expect(start).not.toHaveBeenCalled();
  }finally{f.close();}
});

it('backup and restore preserve ciphertext, reject a different master key, and invalidate pre-restore CAS and cross-install metadata',async()=>{
  const key=master(), f=await fixture(key), wrong=await fixture(master()), foreign=await fixture(key);
  try {
    const admin=f.identity('admin@akhbar.tv');
    const initial=ready(readAiVaultMetadata(f.db,admin,optIn));
    const secret=value();
    const created=ready(changeAiVault(f.db,admin,optIn,{action:'create',expectedVersion:initial.version,provider:'openai',secret}));
    const copied=await f.db.createBackup();
    const file=join(f.db.backupsDir,copied.fileName);
    const encrypted=rawBackup(file,AI_VAULT_CREDENTIALS);
    expect(encrypted.startsWith('enc:v1:')).toBe(true);
    expect(encrypted.includes(secret)||readFileSync(file).includes(secret)).toBe(false);
    expect(rawBackup(file,AI_VAULT_REGISTRY).includes(secret)).toBe(false);
    expect(()=>new StoredSecrets({key:master()}).openAiVault(encrypted)).toThrow();
    expect(()=>new StoredSecrets({key}).decodeMeta('integrations.mediaArchive.credentials',encrypted)).toThrow();
    expect(()=>new StoredSecrets({key}).decodeMeta(AI_VAULT_CREDENTIALS,encrypted)).toThrow('Reserved metadata key');
    expect(()=>new StoredSecrets({key}).openAiVault(new StoredSecrets({key}).encodeMeta('integrations.mediaArchive.credentials',value()))).toThrow();
    copyFileSync(file,join(wrong.db.backupsDir,copied.fileName));
    await expect(wrong.db.restoreBackup(copied.fileName)).rejects.toThrow();
    expect(wrong.db.getMeta(AI_VAULT_CREDENTIALS)).toBeNull();
    // Even a current-master installation must never migrate a raw/unwrapped value into the vault.
    const foreignBackup=join(foreign.db.backupsDir,copied.fileName);
    copyFileSync(file,foreignBackup);
    const raw = new Database(foreignBackup,{fileMustExist:true});
    try {raw.prepare('UPDATE meta SET value=? WHERE key=?').run(value(),AI_VAULT_CREDENTIALS);}
    finally {raw.close();}
    await expect(foreign.db.restoreBackup(copied.fileName)).rejects.toThrow();
    const beforeForeign=foreign.identity('admin@akhbar.tv');
    expect(ready(readAiVaultMetadata(foreign.db,beforeForeign,optIn)).profiles).toEqual([]);

    const id=created.profiles[0].id;
    ready(changeAiVault(f.db,admin,optIn,{action:'rotate',id,expectedVersion:created.version,secret:value()}));
    await f.db.restoreBackup(copied.fileName);
    const restoredAdmin=f.identity('admin@akhbar.tv');
    const restored=ready(readAiVaultMetadata(f.db,restoredAdmin,optIn));
    expect(restored.profiles).toEqual(created.profiles);
    expect(restored.version).not.toBe(created.version);
    expect(changeAiVault(f.db,restoredAdmin,optIn,{action:'revoke',id,expectedVersion:created.version})).toEqual({kind:'stale'});
    const fbackup=await f.db.createBackup();
    expect(rawBackup(join(f.db.backupsDir,fbackup.fileName),AI_VAULT_CREDENTIALS)).toEqual(encrypted);
    copyFileSync(file,join(foreign.db.backupsDir,copied.fileName));
    const oldDbId=foreign.db.dbId;
    await foreign.db.restoreBackup(copied.fileName);
    expect(foreign.db.dbId).toBe(oldDbId);
    const foreignAdmin=foreign.identity('admin@akhbar.tv');
    expect(readAiVaultMetadata(foreign.db,foreignAdmin,optIn)).toEqual({kind:'unavailable'});
    expect(changeAiVault(foreign.db,foreignAdmin,optIn,{action:'revoke',id,expectedVersion:created.version})).toEqual({kind:'unavailable'});
  } finally{f.close();wrong.close();foreign.close();}
});

it('uses the canonical previous master key rotation on the exact protected vault key',async()=>{
  const key=master(), next=master(), f=await fixture(key);
  let reopened:NewsroomDatabase|undefined;
  try{
    const admin=f.identity('admin@akhbar.tv');
    const current=ready(readAiVaultMetadata(f.db,admin,optIn));
    const secret=value();
    const created=ready(changeAiVault(f.db,admin,optIn,{action:'create',expectedVersion:current.version,provider:'gemini',secret}));
    const original=await f.db.createBackup('auto'), originalFile=join(f.db.backupsDir,original.fileName);
    const originalCipher=rawBackup(originalFile,AI_VAULT_CREDENTIALS);
    const engine=f.db.engine,schema=f.db.postgresSchema;
    f.db.close();
    reopened=new NewsroomDatabase(f.dir,engine==='postgresql'?{engine,schema}:undefined,
      f.config.database.postgresUrl,undefined,{key:next,previousKey:key});
    expect(readAiVaultMetadata(reopened,admin,optIn)).toEqual(created);
    const exported=await reopened.createBackup('prerestore');
    const changed=rawBackup(join(reopened.backupsDir,exported.fileName),AI_VAULT_CREDENTIALS);
    expect(changed.startsWith('enc:v1:')&&changed!==originalCipher&&!changed.includes(secret)).toBe(true);
    expect(rawBackup(originalFile,AI_VAULT_CREDENTIALS)).toBe(originalCipher);
    expect(()=>new StoredSecrets({key}).openAiVault(changed)).toThrow();
  }finally{reopened?.close();f.close();}
});

it('requires a default-off, exact per-use grant before handing the current profile pin to a synthetic port',async()=>{
  const f=await fixture(master());
  const port=vi.fn((_pin:Parameters<Parameters<typeof authorizeManagedAiModelLookup>[4]>[0])=>true as const);
  const noNetwork=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('No provider requests'));
  try {
    const admin=f.identity('admin@akhbar.tv'), editor=f.identity('editor@akhbar.tv');
    const initial=ready(readAiVaultMetadata(f.db,admin,optIn));
    const create={action:'create',provider:'openai',secret:value(),expectedVersion:initial.version};
    const first=ready(changeAiVault(f.db,admin,optIn,create));
    const [profile]=first.profiles;
    const pair=ready(changeAiVault(f.db,admin,optIn,{...create,expectedVersion:first.version,secret:value()}));
    const input={databaseId:admin.databaseId,actorId:editor.userId,profileId:profile.id,
      credentialRevision:profile.revision,operation:'model-lookup',model:'fixture-model'} as const;
    const authorizeUse:NonNullable<NonNullable<Parameters<typeof authorizeManagedAiModelLookup>[3]>['authorizeUse']>=
      (actor,pin)=>actor.user.id===editor.userId &&
      pin.databaseId===input.databaseId && pin.profileId===input.profileId &&
      pin.operation===input.operation && pin.model===input.model;
    const policy={enabled:true,authorizeUse};
    expect(authorizeManagedAiModelLookup(f.db,editor,input,undefined,port)).toEqual({kind:'disabled'});
    expect(authorizeManagedAiModelLookup(f.db,editor,input,{...policy,enabled:false},port)).toEqual({kind:'disabled'});
    expect(authorizeManagedAiModelLookup(f.db,editor,input,{enabled:true},port)).toEqual({kind:'forbidden'});
    expect(authorizeManagedAiModelLookup(f.db,admin,{...input,actorId:admin.userId},policy,port)).toEqual({kind:'forbidden'});
    expect(authorizeManagedAiModelLookup(f.db,editor,{...input,actorId:admin.userId},policy,port)).toEqual({kind:'forbidden'});
    expect(authorizeManagedAiModelLookup(f.db,editor,{...input,databaseId:'other-installation'},policy,port)).toEqual({kind:'forbidden'});
    expect(authorizeManagedAiModelLookup(f.db,editor,{...input,model:'other-model'},policy,port)).toEqual({kind:'forbidden'});
    expect(authorizeManagedAiModelLookup(f.db,editor,{...input,profileId:pair.profiles[1].id},policy,port)).toEqual({kind:'forbidden'});
    expect(authorizeManagedAiModelLookup(f.db,editor,{...input,operation:'generate'},policy,port)).toEqual({kind:'forbidden'});
    expect(authorizeManagedAiModelLookup(f.db,editor,{...input,credentialRevision:99},policy,port)).toEqual({kind:'stale'});
    expect(port).not.toHaveBeenCalled();
    expect(authorizeManagedAiModelLookup(f.db,editor,input,policy,port)).toEqual({kind:'accepted'});
    expect(port).toHaveBeenCalledExactlyOnceWith({...input,provider:'openai'});
    expect(Object.isFrozen(port.mock.calls[0][0])).toBe(true);
    const rotated=ready(changeAiVault(f.db,admin,optIn,{action:'rotate',id:profile.id,secret:value(),expectedVersion:pair.version}));
    expect(authorizeManagedAiModelLookup(f.db,editor,input,policy,port)).toEqual({kind:'stale'});
    const newPin={...input,credentialRevision:2};
    ready(changeAiVault(f.db,admin,optIn,{action:'revoke',id:profile.id,expectedVersion:rotated.version}));
    expect(authorizeManagedAiModelLookup(f.db,editor,newPin,policy,port)).toEqual({kind:'stale'});
    f.db.deleteSession(editor.sessionId);
    expect(authorizeManagedAiModelLookup(f.db,editor,input,policy,port)).toEqual({kind:'forbidden'});
    expect(port).toHaveBeenCalledTimes(1);
    expect(noNetwork).not.toHaveBeenCalled();
  } finally {noNetwork.mockRestore();f.close();}
});
