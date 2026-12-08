import Database from 'better-sqlite3';
import { copyFileSync,readFileSync } from 'node:fs';
import { randomBytes,randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect,it,vi } from 'vitest';
import { NewsroomDatabase } from '../../src/server/db';
import { mutateAiVaultEnvelope,StoredSecrets } from '../../src/server/storedSecrets';
import { AI_VAULT_CREDENTIALS,AI_VAULT_REGISTRY,readAiVaultMetadata,changeAiVault } from '../../src/server/aiCredentialVault';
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
    expect(changeAiVault(f.db,admin,optIn,{action:'create',expectedVersion:created.version,provider:'custom',secret:value()})).toEqual({kind:'invalid'});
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
