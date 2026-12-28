import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { logger } from '../../src/server/logger';
import { createTestServer, loginAgent } from '../helpers';

const path = '/api/v1/prompter/sessions';
const web = { 'X-NRCS-Client': 'web' };
const digest = '0a'.repeat(32);
const read = { 'X-Prompter-Digest': digest };
const state = { index: 0, word: 23.75, wpm: 120, playing: false, blank: false, seq: 0 };
const body = { digest, state };
let server: Awaited<ReturnType<typeof createTestServer>>;
let owner: Awaited<ReturnType<typeof loginAgent>>;
let presenter: typeof owner;

function profile(id: string, patch: object) {
  const row = server.db.getRow('users', id)!;
  server.db.writeRow('users', id, { ...row.d, ...patch }, row.p, null);
}
async function open(agent = owner) {
  const response = await agent.post(path).set(web).send(body).expect(201).expect('Cache-Control', /no-store/);
  expect(response.body).toEqual({ id: expect.stringMatching(/^[a-f0-9-]{36}$/) });
  return path + '/' + response.body.id;
}

beforeEach(async () => {
  server = await createTestServer({ RATE_LIMIT_PER_MINUTE: '600' });
  for (const id of ['usr-2', 'usr-3', 'usr-4', 'usr-5']) profile(id, { stationId: 'gaza' });
  owner = await loginAgent(server.app, 'editor@akhbar.tv');
  presenter = await loginAgent(server.app, 'presenter@akhbar.tv');
});
afterEach(() => { vi.restoreAllMocks(); server.close(); });

it('keeps position only, orders writes and binds control to the creating login', async () => {
  const anotherLogin = await loginAgent(server.app, 'editor@akhbar.tv');
  const revision = server.db.currentRev();
  const url = await open();
  const update = { ...state, index: 499, word: 500000, wpm: 240, playing: true, blank: true, seq: 2 };
  const get = () => presenter.get(url).set(read).expect(200).expect('Cache-Control', /no-store/);
  expect((await get()).body).toEqual({ state, ageMs: expect.any(Number) });
  for (const agent of [anotherLogin, presenter]) {
    await agent.get(url).set(read).expect(200);
    await agent.put(url).set(web).send({ digest, state: update }).expect(404);
    await agent.delete(url).set(web).expect(404);
  }
  await owner.put(url).set(web).send({ digest, state: update }).expect(204);
  for (const seq of [2, 1]) await owner.put(url).set(web).send({ digest, state: { ...state, seq } }).expect(409);
  expect((await get()).body).toEqual({ state: update, ageMs: expect.any(Number) });
  await owner.delete(url).set(web).expect(204);
  await presenter.get(url).set(read).expect(404);
  expect(server.db.currentRev()).toBe(revision);
});

it('requires authentication, CSRF, a private link and an exact digest without disclosing mismatches', async () => {
  const logs = vi.spyOn(logger, 'info');
  await request(server.app).post(path).set(web).send(body).expect(401);
  await owner.post(path).send(body).expect(403).expect('Cache-Control', /no-store/);
  const url = await open(presenter);
  await request(server.app).get(url).set(read).expect(401);
  await presenter.put(url).send(body).expect(403);
  await presenter.delete(url).expect(403);
  const absent = await presenter.get(path + '/' + randomUUID()).set(read).expect(404);
  for (const attempt of [
    presenter.get(url), presenter.get(url).set('X-Prompter-Digest', digest.toUpperCase()),
    presenter.put(url).set(web).send({ digest: 'b'.repeat(64), state: { ...state, seq: 1 } }),
  ]) {
    const response = await attempt.expect(404).expect('Cache-Control', /no-store/);
    expect(response.body).toEqual(absent.body);
    expect(response.text).not.toContain(digest);
  }
  expect((await presenter.get(url).set(read).expect(200)).body.state).toEqual(state);
  const requests = logs.mock.calls.filter(([name]) => name === 'request').map(([, fields]) => fields);
  expect(requests.some(fields => fields?.path === path && fields.method === 'GET' && fields.status === 200)).toBe(true);
  expect(JSON.stringify(requests)).not.toContain(url.slice(path.length + 1));
  expect(JSON.stringify(requests)).not.toContain(digest);
});

it('rejects script, titles, identifiers and out-of-bounds fields on create and update', async () => {
  const url = await open();
  for (const invalid of [
    { ...body, title: 'خبر' }, { ...body, digest: 'not-a-digest' }, { ...body, digest: 'g'.repeat(64) },
    ...[{ script: 'نص' }, { storyId: 'P02' }, { seq: -1 }, { seq: 1.5 }, { seq: 2 ** 54 },
      { index: -1 }, { index: 500 }, { index: 1.1 }, { word: -0.1 }, { word: 500000.01 },
      { wpm: 59 }, { wpm: 200.5 }, { wpm: 241 }, { playing: 1 }, { blank: 'false' }]
      .map(patch => ({ digest, state: { ...state, seq: 1, ...patch } })),
  ]) {
    await owner.post(path).set(web).send(invalid).expect(400);
    await owner.put(url).set(web).send(invalid).expect(400);
  }
  await owner.post(path).set(web).send({ ...body, script: 'a'.repeat(2048) }).expect(413);
  await owner.post(path).query({ title: 'خبر' }).set(web).send(body).expect(400);
  expect((await presenter.get(url).set(read).expect(200)).body.state).toEqual(state);
});

it('checks effective permissions, actual station and owner access again on every read', async () => {
  const writer = await loginAgent(server.app, 'journalist@akhbar.tv');
  const producer = await loginAgent(server.app, 'producer@akhbar.tv');
  const url = await open();
  await writer.post(path).set(web).send(body).expect(403);
  await producer.get(url).set(read).expect(404);
  profile('usr-5', { stationId: 'beirut' });
  await presenter.get(url).set(read).expect(404);
  profile('usr-5', { stationId: undefined });
  await presenter.post(path).set(web).send(body).expect(403);
  profile('usr-5', { stationId: 'gaza', stationScopeIds: ['beirut'] });
  await presenter.get(url).set(read).expect(403);
  profile('usr-5', { stationScopeIds: undefined, customPermissions: ['!rundown.presenter_teleprompter'] });
  await presenter.get(url).set(read).expect(403);
  profile('usr-5', { customPermissions: [] });
  await presenter.get(url).set(read).expect(200);
  profile('usr-2', { stationId: 'beirut' });
  await presenter.get(url).set(read).expect(404);
  await owner.put(url).set(web).send({ digest, state: { ...state, seq: 1 } }).expect(404);
});

it('respects module restrictions and stops sharing after logout', async () => {
  const settings = server.db.getRow('settings', 'singleton')!;
  const disabled = { mode: 'disabled' };
  server.db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: {
    bulletins: disabled, programmes: disabled,
  } }, settings.p, null);
  await owner.post(path).set(web).send(body).expect(403);
  server.db.writeRow('settings', settings.id, settings.d, settings.p, null);
  const url = await open();
  await owner.post('/api/v1/auth/logout').set(web).send({}).expect(200);
  await presenter.get(url).set(read).expect(404);
});

it('bounds concurrent sessions and expires after 15 seconds without an accepted heartbeat', async () => {
  const time = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(time);
  const url = await open();
  for (let i = 0; i < 3; i++) await open();
  await owner.post(path).set(web).send(body).expect(429);
  clock.mockReturnValue(time + 12000);
  await owner.put(url).set(web).send({ digest, state: { ...state, seq: 1, word: 0, wpm: 60 } }).expect(204);
  clock.mockReturnValue(time + 26000);
  expect((await presenter.get(url).set(read).expect(200)).body.ageMs).toBe(14000);
  await owner.put(url).set(web).send(body).expect(409);
  clock.mockReturnValue(time + 27001);
  await presenter.get(url).set(read).expect(404);
  await owner.put(url).set(web).send({ digest, state: { ...state, seq: 2 } }).expect(404);
  await open();
});

it('allows one minute of shared-account updates and reads under the normal 600-request limit', async () => {
  const reader = await loginAgent(server.app, 'editor@akhbar.tv');
  const url = await open();
  const start = Date.now();
  const now = vi.spyOn(Date, 'now');
  for (let seq = 1; seq <= 60; seq++) {
    now.mockReturnValue(start + (seq - 1) * 1000);
    const next = { ...state, word: seq * 2.5, playing: true, seq };
    await owner.put(url).set(web).send({ digest, state: next }).expect(204);
    now.mockReturnValue(start + (seq - 1) * 1000 + 200);
    const response = await reader.get(url).set(read).expect(200).expect('RateLimit-Limit', '600');
    expect(response.body).toEqual({ state: next, ageMs: 200 });
  }
});
