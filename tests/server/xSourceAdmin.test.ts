import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';
import { X_SOURCE_CREDENTIAL } from '../../src/server/storedSecrets';
import { readXSource, xSourceConfigured, xSourceSettings, writeXSourceSettings } from '../../src/server/xSource';

const key = 'a'.repeat(64);
const original = 'synthetic-environment-token';
const replacement = 'AAAAAAAAA%2Bsynthetic-vault-token';
const env = { STORED_SECRETS_KEY: key };
const outbound = vi.fn<typeof fetch>();
let server: Awaited<ReturnType<typeof createTestServer>>;

beforeEach(async () => {
  vi.stubEnv('MADAR_X_BEARER_TOKEN', original);
  server = await createTestServer(env);
  vi.stubGlobal('fetch', outbound.mockReset());
});

afterEach(() => {
  server.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('stores no plaintext and redacts the token; vault wins and removal reverts to server configuration', async () => {
  expect(xSourceSettings(server.db)).toEqual({ source: 'environment', canSave: true, revision: null });
  expect(writeXSourceSettings(server.db, { expectedRevision: null, token: replacement })).toBe('saved');
  if (server.db.engine === 'sqlite') {
    const raw = new Database(server.db.filePath, { readonly: true, fileMustExist: true });
    try {
      const encoded = raw.prepare('SELECT value FROM meta WHERE key = ?').pluck().get(X_SOURCE_CREDENTIAL);
      expect(encoded).toMatch(/^enc:v1:/);
      expect(encoded).not.toContain(replacement);
    } finally { raw.close(); }
  }
  const settings = xSourceSettings(server.db);
  expect(settings).toMatchObject({ source: 'saved', canSave: true });
  expect(JSON.stringify(settings)).not.toContain(replacement);
  expect(xSourceConfigured(server.db)).toBe(true);
  outbound.mockResolvedValueOnce(Response.json({ data: { id: '123', username: 'wiredesk' } }))
    .mockResolvedValueOnce(Response.json({ meta: { result_count: 0 } }));
  await readXSource('https://x.com/wiredesk', server.db);
  expect(outbound.mock.calls).toHaveLength(2);
  for (const [, init] of outbound.mock.calls) expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ' + replacement);
  expect(writeXSourceSettings(server.db, { expectedRevision: null, token: 'stale-token-AAABBB' })).toBe('changed');
  expect(writeXSourceSettings(server.db, { expectedRevision: settings.revision, token: null })).toBe('saved');
  expect(xSourceSettings(server.db)).toEqual({ source: 'environment', canSave: true, revision: null });
});

it('does not allow saving without encryption', async () => {
  const unencrypted = await createTestServer({});
  try {
    expect(writeXSourceSettings(unencrypted.db, { expectedRevision: null, token: replacement })).toBe('unavailable');
    expect(unencrypted.db.getMeta(X_SOURCE_CREDENTIAL)).toBeNull();
    expect(xSourceSettings(unencrypted.db)).toMatchObject({ source: 'environment', canSave: false });
  } finally { unencrypted.close(); }
});


it('enforces admin permission for reading, mutating, and testing sources; tests only the saved credential', async () => {
  const endpoint = '/api/v1/admin/sources/x-settings';
  const header = { 'X-NRCS-Client': 'web' };
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const editor = await loginAgent(server.app, 'editor@akhbar.tv');
  await request(server.app).get(endpoint).expect(401);
  await editor.get(endpoint).expect(403);
  await editor.put(endpoint).set(header).send({ expectedRevision: null, token: replacement }).expect(403);
  await editor.post(endpoint + '/test').set(header).send({ url: 'https://x.com/wiredesk' }).expect(403);
  expect(outbound).not.toHaveBeenCalled();

  await admin.put(endpoint).send({ expectedRevision: null, token: replacement }).expect(403);
  const { body, headers } = await admin.put(endpoint).set(header).send({ expectedRevision: null, token: replacement }).expect(200);
  expect(headers['cache-control']).toBe('no-store');
  expect(body.data).toMatchObject({ source: 'saved', canSave: true });
  expect(JSON.stringify(body)).not.toContain(replacement);
  expect(outbound).not.toHaveBeenCalled();
  await admin.post(endpoint + '/test').set(header).send({ url: 'https://x.com/wiredesk', token: 'fake-override-key-123' }).expect(400);
  outbound.mockResolvedValueOnce(Response.json({ data: { id: '123', username: 'wiredesk' } }))
    .mockResolvedValueOnce(Response.json({ meta: { result_count: 0 } }));
  const test = await admin.post(endpoint + '/test').set(header).send({ url: 'https://x.com/wiredesk' }).expect(200);
  expect(test.body).toEqual({ data: { title: '@wiredesk', itemCount: 0 } });
  expect(JSON.stringify(test.body)).not.toContain(replacement);
  expect(outbound).toHaveBeenCalledTimes(2);
});
