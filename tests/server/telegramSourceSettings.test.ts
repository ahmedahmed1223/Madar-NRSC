import { randomBytes } from 'node:crypto';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { TELEGRAM_SOURCE_CREDENTIAL } from '../../src/server/storedSecrets';
import { readTelegramSources } from '../../src/server/telegramSource';

const endpoint = '/api/v1/admin/sources/telegram-bot';
const saved = '12345:synthetic-credential', fallback = '67890:legacy-fixture';
let server: Awaited<ReturnType<typeof createTestServer>>;
let admin: Awaited<ReturnType<typeof loginAgent>>;
const outbound = vi.fn<typeof fetch>();
let webhook: string;
beforeEach(async () => {
  vi.stubEnv('MADAR_SOURCE_TELEGRAM_BOT_TOKEN', fallback);
  server = await createTestServer({STORED_SECRETS_KEY: randomBytes(32).toString('hex')});
  admin = await loginAgent(server.app, 'admin@akhbar.tv');
  webhook = '';
  vi.stubGlobal('fetch', outbound.mockReset().mockImplementation(async (input) => {
    const url = new URL(String(input));
    const match = url.pathname.match(/^\/bot(\d+):[\w-]+\/(getMe|getUpdates|getWebhookInfo|getChat|getChatMember)$/);
    if (url.origin !== 'https://api.telegram.org' || !match) throw new Error('unexpected request');
    const result = match[2] === 'getMe' ? {is_bot: true, username: 'desk_test_bot', id: Number(match[1])} :
      match[2] === 'getWebhookInfo' ? {url: webhook} : match[2] === 'getChat' ?
        {type:'channel', username:'newsdesk', id:-100555} : match[2] === 'getChatMember' ? {status:'member'} : [];
    return Response.json({ok:true,result});
  }));
});
afterEach(() => { server.close(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
it('requires an administrator and does not contact Telegram on invalid input', async () => {
  const editor = await loginAgent(server.app, 'journalist@akhbar.tv');
  expect((await editor.get(endpoint)).status).toBe(403);
  expect((await editor.put(endpoint).set('X-NRCS-Client','web').send({token:saved,revision:null})).status).toBe(403);
  expect((await admin.put(endpoint).set('X-NRCS-Client','web').send({token:'bad/url',revision:null})).status).toBe(400);
  expect(outbound).not.toHaveBeenCalled();
});
it('stores ciphertext, reads the saved bot in polling and preview, and restores fallback on removal', async () => {
  expect((await admin.get(endpoint)).body.data).toMatchObject({source:'server',serverFallback:true,canSave:true,revision:null});
  const res = await admin.put(endpoint).set('X-NRCS-Client','web').send({token:saved,revision:null});
  expect(res.status).toBe(200);
  const {revision} = res.body.data;
  expect(revision).toBeTruthy();
  expect(res.body.data.source).toBe('settings');
  expect(res.text).not.toContain(saved);
  expect(outbound.mock.calls.map(c => String(c[0]).split('/').pop())).toEqual(['getMe','getWebhookInfo']);
  if (server.db.engine === 'sqlite') {
    const raw = new Database(path.join(server.dir,'newsroom.sqlite'), {readonly:true});
    try {
      const row = raw.prepare('SELECT value FROM meta WHERE key = ?').pluck().get(TELEGRAM_SOURCE_CREDENTIAL);
      expect(row).toMatch(/^enc:v1:/); expect(row).not.toContain(saved);
    } finally {raw.close();}
  }
  const url = 'https://t.me/newsdesk';
  const profile = await admin.post('/api/v1/wires/test').set('X-NRCS-Client','web').send({url,mode:'telegram'});
  expect(profile.status).toBe(200);
  await readTelegramSources([url],server.db);
  expect(outbound.mock.calls.every(c => String(c[0]).includes('/bot'+saved+'/'))).toBe(true);
  const who = await admin.post(endpoint + '/test').set('X-NRCS-Client','web').send({});
  expect(who.body.data).toEqual({username:'desk_test_bot'}); expect(who.text).not.toContain(saved);
  expect((await admin.delete(endpoint).set('X-NRCS-Client','web').send({revision:null})).status).toBe(409);
  expect((await admin.delete(endpoint).set('X-NRCS-Client','web').send({revision})).body.data.source).toBe('server');
  await readTelegramSources([url],server.db);
  expect(String(outbound.mock.lastCall?.[0])).toContain('/bot'+fallback+'/getUpdates');
});
it('does not change or disclose an existing webhook, nor publish/consume updates on validation', async () => {
  webhook = 'https://host.invalid/private-secret';
  const res = await admin.put(endpoint).set('X-NRCS-Client','web').send({token:saved,revision:null});
  expect(res.status).toBe(422); expect(res.text).toContain('Webhook');
  expect(res.text).not.toContain(webhook); expect(res.text).not.toContain(saved);
  expect((await admin.get(endpoint)).body.data.source).toBe('server');
  expect(outbound.mock.calls.map(c => String(c[0]).split('/').pop())).toEqual(['getMe','getWebhookInfo']);
});
it('keeps fallback available without a vault but refuses to persist a plaintext token', async () => {
  server.close(); server = await createTestServer();
  admin = await loginAgent(server.app, 'admin@akhbar.tv');
  expect((await admin.get(endpoint)).body.data).toMatchObject({source:'server',canSave:false});
  expect((await admin.put(endpoint).set('X-NRCS-Client','web').send({token:saved,revision:null})).status).toBe(409);
  expect(() => server.db.setMeta(TELEGRAM_SOURCE_CREDENTIAL,saved)).toThrow(/STORED_SECRETS_KEY/);
  expect(outbound).not.toHaveBeenCalled();
});
it('rejects a failed replacement and retains the last working configuration', async () => {
  const initial = await admin.put(endpoint).set('X-NRCS-Client','web').send({token:saved,revision:null});
  expect(initial.status).toBe(200);
  const revision = initial.body.data.revision;
  const rejected = '77777:replacement-secret';
  outbound.mockRejectedValueOnce(new Error('failure in https://api.telegram.org/bot'+rejected+'/getMe'));
  const attempted = await admin.put(endpoint).set('X-NRCS-Client','web').send({token:rejected,revision});
  expect(attempted.status).toBe(422); expect(attempted.text).not.toContain(rejected);
  expect((await admin.get(endpoint)).body.data.revision).toBe(revision);
  await readTelegramSources(['https://t.me/newsdesk'],server.db);
  expect(String(outbound.mock.lastCall?.[0])).toContain('/bot'+saved+'/getUpdates');
});
