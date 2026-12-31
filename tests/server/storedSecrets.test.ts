import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NewsroomDatabase } from '../../src/server/db';

const key = randomBytes(32).toString('hex');
const rotatedKey = randomBytes(32).toString('hex');
const metaKey = 'storage.dropbox.credentials';
const credential = JSON.stringify({ creds: { refreshToken: 'existing-test-value' } });

describe('stored secrets', () => {
  let dataDir: string;
  beforeEach(() => { dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nrcs-secrets-test-')); });
  afterEach(() => { fs.rmSync(dataDir, { recursive: true, force: true }); });

  function rawValue() {
    const raw = new Database(path.join(dataDir, 'newsroom.sqlite'), { readonly: true, fileMustExist: true });
    try { return raw.prepare('SELECT value FROM meta WHERE key = ?').pluck().get(metaKey); }
    finally { raw.close(); }
  }

  it('migrates existing values in place and can rotate the key without losing them', () => {
    const initial = new NewsroomDatabase(dataDir);
    initial.setMeta(metaKey, credential);
    initial.close();
    expect(rawValue()).toEqual(credential);

    const locked = new NewsroomDatabase(dataDir, undefined, undefined, undefined, { key });
    try {
      expect(locked.getMeta(metaKey)).toEqual(credential);
      expect(rawValue()).toMatch(/^enc:v1:/);
    } finally { locked.close(); }
    expect(() => new NewsroomDatabase(dataDir)).toThrow(/STORED_SECRETS_KEY/);
    const encoded = rawValue();

    const rotated = new NewsroomDatabase(dataDir, undefined, undefined, undefined, { key: rotatedKey, previousKey: key });
    try {
      expect(rotated.getMeta(metaKey)).toEqual(credential);
      expect(rawValue()).not.toEqual(encoded);
    } finally { rotated.close(); }
    const reopened = new NewsroomDatabase(dataDir, undefined, undefined, undefined, { key: rotatedKey });
    try { expect(reopened.getMeta(metaKey)).toEqual(credential); }
    finally { reopened.close(); }
  });

  it('allows reading and removing legacy credentials but blocks new unencrypted secrets in production', () => {
    const initial = new NewsroomDatabase(dataDir);
    initial.setMeta(metaKey, credential);
    initial.close();
    const database = new NewsroomDatabase(dataDir, undefined, undefined, undefined, { requireEncryptionForWrites: true });
    try {
      expect(database.getMeta(metaKey)).toBe(credential);
      expect(() => database.setMeta(metaKey, 'replacement')).toThrow(/STORED_SECRETS_KEY/);
      expect(() => database.setTotp('authenticator-user', 'JBSWY3DPEHPK3PXP', true)).toThrow(/STORED_SECRETS_KEY/);
      expect(database.getMeta(metaKey)).toBe(credential);
      database.setMeta(metaKey, '');
      expect(database.getMeta(metaKey)).toBe('');
    } finally { database.close(); }
  });

  it('keeps the Archive integration credential encrypted on disk', () => {
    const database = new NewsroomDatabase(dataDir, undefined, undefined, undefined, { key });
    const archiveKey = 'integrations.mediaArchive.credentials';
    const raw = new Database(path.join(dataDir, 'newsroom.sqlite'), { readonly: true, fileMustExist: true });
    try {
      database.setMeta(archiveKey, credential);
      expect(database.getMeta(archiveKey)).toEqual(credential);
      const stored = raw.prepare('SELECT value FROM meta WHERE key = ?').pluck().get(archiveKey);
      expect(stored).toMatch(/^enc:v1:/);
      expect(stored).not.toContain('existing-test-value');
    } finally { raw.close(); database.close(); }
  });

  it('rotates and restores encrypted HR envelopes without exposing raw backup data',async()=>{
    const attachmentKey='hr:attachment:encrypted:v1:synthetic-test';
    const content=JSON.stringify([{id:'fixture',data:'SYNTHETIC-HR-ATTACHMENT'}]);
    const initial=new NewsroomDatabase(dataDir,undefined,undefined,undefined,{key});
    let backup:string;
    try{
      initial.setMeta(attachmentKey,initial.sealHrAttachment(attachmentKey,content));
      expect(initial.getMeta(attachmentKey)).toMatch(/^enc:v1:/);
      expect(initial.getMeta(attachmentKey)).not.toContain('SYNTHETIC-HR-ATTACHMENT');
      backup=(await initial.createBackup()).fileName;
    }finally{initial.close();}
    const rotated=new NewsroomDatabase(dataDir,undefined,undefined,undefined,{key:rotatedKey,previousKey:key});
    try{
      expect(rotated.openHrAttachment(attachmentKey,rotated.getMeta(attachmentKey)!)).toBe(content);
      rotated.deleteMeta(attachmentKey);
      await rotated.restoreBackup(backup);
      expect(rotated.openHrAttachment(attachmentKey,rotated.getMeta(attachmentKey)!)).toBe(content);
    }finally{rotated.close();}
    const reopened=new NewsroomDatabase(dataDir,undefined,undefined,undefined,{key:rotatedKey});
    try{expect(reopened.openHrAttachment(attachmentKey,reopened.getMeta(attachmentKey)!)).toBe(content);}
    finally{reopened.close();}
  });
  it('restores an encrypted authenticator secret with the previous key and protects it with the active key', async () => {
    const id = 'restore-test-user';
    const secret = 'JBSWY3DPEHPK3PXP';
    const initial = new NewsroomDatabase(dataDir, undefined, undefined, undefined, { key });
    let backup: string;
    try {
      initial.setPassword(id, 'restore@example.org', 'fixture-hash', false);
      initial.setTotp(id, secret, true);
      backup = (await initial.createBackup()).fileName;
    } finally { initial.close(); }

    const rotated = new NewsroomDatabase(dataDir, undefined, undefined, undefined, { key: rotatedKey, previousKey: key });
    try {
      rotated.setTotp(id, null, false);
      await rotated.restoreBackup(backup);
      expect(rotated.getCredentials(id)).toMatchObject({ totpEnabled: true, totpSecret: secret });
    } finally { rotated.close(); }

    const reopened = new NewsroomDatabase(dataDir, undefined, undefined, undefined, { key: rotatedKey });
    try { expect(reopened.getCredentials(id)?.totpSecret).toEqual(secret); }
    finally { reopened.close(); }
  });
});
