import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { User } from '../../src/types';
import { createTestServer, loginAgent } from '../helpers';
import { readPersonalWorkspaceMemory } from '../../src/server/aiWorkspace/memory';

const base = '/api/v1/ai-workspace/memory';
const headers = { 'X-NRCS-Client': 'web' };
let server: Awaited<ReturnType<typeof createTestServer>>;
let owner: request.Agent;
let other: request.Agent;
let ownerId = '';
let otherId = '';
let ownerSession = '';
let otherSession = '';
const client = (userId: string) => ({
  get: (path: string) => (userId === otherId ? other : owner).get(path),
  post: (path: string) => (userId === otherId ? other : owner).post(path),
  patch: (path: string) => (userId === otherId ? other : owner).patch(path),
  delete: (path: string) => (userId === otherId ? other : owner).delete(path),
});

const allow = (mode: 'everyone' | 'disabled') => {
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', 'singleton', {
    ...settings.d, moduleAccess: { ...settings.d.moduleAccess, aiWorkspace: { mode } },
  }, settings.p, null);
};

beforeAll(async () => {
  server = await createTestServer();
  const user = (email: string) => server.db.listCollection('users').find(row => row.d.email === email)!.d as User;
  ownerId = user('editor@akhbar.tv').id; otherId = user('producer@akhbar.tv').id;
  owner = await loginAgent(server.app, 'editor@akhbar.tv');
  other = await loginAgent(server.app, 'producer@akhbar.tv');
});
afterAll(() => server?.close());

it('stores explicit personal memory locally and supports edit, disable, and remove with CAS', async () => {
  allow('everyone');
  const version = (await client(ownerId).get(base)).body.data.version as number;
  const input = { version, requestId: randomUUID(), title: 'أسلوب العناوين', text: 'استخدم لغة واضحة وتجنب الجزم عند غياب مصدر.' };
  const created = await client(ownerId).post(base).set(headers).send(input).expect(201);
  expect(created.body.data).toMatchObject({ version: 1, items: [{ title: input.title, text: input.text, enabled: true }] });
  const item = created.body.data.items[0];
  expect((await client(ownerId).get(base)).body.data).toEqual(created.body.data);
  expect((await client(otherId).get(base)).body.data.items).toEqual([]);
  expect(server.db.transaction(() => readPersonalWorkspaceMemory(server.db, ownerId, true)).items).toEqual([item]);

  const edited = await client(ownerId).patch(`${base}/${item.id}`).set(headers).send({ version: version + 1, title: 'النبرة التحريرية', enabled: false }).expect(200);
  expect(edited.body.data).toMatchObject({ version: version + 2, items: [{ id: item.id, title: 'النبرة التحريرية', text: input.text, enabled: false }] });
  expect(server.db.transaction(() => readPersonalWorkspaceMemory(server.db, ownerId, true))).toMatchObject({ version: version + 2, items: [] });
  expect((await client(ownerId).patch(`${base}/${item.id}`).set(headers).send({ version: version + 1, text: 'تعديل قديم' })).status).toBe(409);
  expect((await client(ownerId).get(base)).body.data).toEqual(edited.body.data);

  const removed = await client(ownerId).delete(`${base}/${item.id}`).set(headers).send({ version: version + 2 }).expect(200);
  expect(removed.body.data).toEqual({ version: version + 3, items: [] });
  expect((await client(otherId).get(base)).text).not.toContain(input.text);
});

it('replays the same create request safely and rejects a changed replay', async () => {
  allow('everyone');
  const version = (await client(ownerId).get(base)).body.data.version as number;
  const input = { version, requestId: randomUUID(), title: 'ملاحظة', text: 'نص محلي' };
  const first = await client(ownerId).post(base).set(headers).send(input).expect(201);
  const replay = await client(ownerId).post(base).set(headers).send(input).expect(201);
  expect(replay.body.data).toEqual(first.body.data);
  expect((await client(ownerId).post(base).set(headers).send({ ...input, text: 'نص مختلف' })).status).toBe(409);
});

it('requires current module access and keeps the personal memory bound to the account', async () => {
  allow('disabled');
  expect((await client(ownerId).get(base)).status).toBe(403);
  allow('everyone');
  const version = (await client(ownerId).get(base)).body.data.version as number;
  const created = await client(ownerId).post(base).set(headers).send({ version, requestId: randomUUID(), title: 'نطاق المحطة', text: 'خاص' }).expect(201);
  const user = server.db.getRow('users', ownerId)!.d as User;
  const row = server.db.getRow('users', user.id)!;
  try {
    server.db.writeRow('users', row.id, { ...row.d, stationId: 'different-station' }, row.p, null);
    expect((await client(ownerId).get(base)).body.data.items).toEqual(created.body.data.items);
  } finally { server.db.writeRow('users', row.id, row.d, row.p, null); }
  expect((await client(otherId).get(base)).body.data.items).toEqual([]);
});
