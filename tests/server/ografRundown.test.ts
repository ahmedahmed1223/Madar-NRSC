import { createHash, randomUUID } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import * as graphics from '../../src/server/graphicsStudioDraftsRouter';
import * as artifacts from '../../src/server/graphicsCertificationArtifacts';
import { createTestServer, loginAgent } from '../helpers';
import { createApp } from '../../src/server/app';
import { readRehearsal } from '../../scripts/graphics-lab/rehearsalBundle';

const id = 'graphic-bulletin';
const path = '/api/v1/bulletins/' + id + '/ograf-rundown';
const api = '/api/v1/graphics-studio/drafts';
const header = { 'X-NRCS-Client': 'web' };
const template = { name: 'تصميم داخلي', schemaVersion: 1, aspectRatio: '16:9',
  layers: [{ id: 'name', kind: 'text', value: 'اسم الضيف', field: 'guest', color: '#ffffff',
    alignment: 'right', direction: 'rtl', fontSize: 32, width: 400, height: 50, x: 10, y: 20, startMs: 0, endMs: 1000 }] };

it('does not register the control read when Studio is disabled', async () => {
  const { app, close } = await createTestServer({ MADAR_GRAPHICS_STUDIO_DRAFTS: 'false' });
  try {
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    await admin.get(path).query({ version: 1 }).expect(404);
  } finally { close(); }
});

it('enforces bulletin/graphics read scope, active station and module boundaries before returning cues', async () => {
  const { app, db, close } = await createTestServer();
  try {
    const agent = await loginAgent(app, 'journalist@akhbar.tv');
    const user = db.getRow('users', (await agent.get('/api/v1/auth/me')).body.user.id)!;
    const enable = (customPermissions: string[], extra = {}) => db.writeRow('users', user.id, { ...user.d,
      stationId: 'gaza', departmentId: 'news', customPermissions, ...extra }, user.p, null);
    db.writeRow('bulletins', id, { id, stationId: 'gaza' }, 0, null);
    const get = () => agent.get(path).query({ version: 1 });
    await request(app).get(path).expect(401);
    enable(['!rundown.view', 'media.view']);
    await get().expect(403);
    enable(['rundown.view', '!media.view']);
    await get().expect(403);
    const permissions = ['rundown.view', 'media.view', '!onair.control', '!media.upload'];
    enable(permissions, { stationId: 'beirut' });
    await get().expect(404);
    enable(permissions);
    await get().expect(200);
    await agent.get(path).expect(400);
    await agent.get(path).query({ version: 1, stationId: 'gaza' }).expect(400);
    await agent.get(path).query({ version: 1, includeDocuments: 'true' }).expect(400);
    await agent.get(path).query({ version: 2 }).expect(409);
    const settings = db.getRow('settings', 'singleton')!;
    for (const key of ['media', 'bulletins']) {
      db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: {
        [key]: { mode: 'everyone', scopes: [{ stationId: 'gaza', mode: 'disabled' }] },
      } }, settings.p, null);
      await get().expect(403);
    }
  } finally { close(); }
});

async function fixture() {
  const { app, db, dir, config, close } = await createTestServer({ APP_URL: 'https://desk.example.test', TRUST_PROXY: 'loopback' });
  try {
    const author = await loginAgent(app, 'admin@akhbar.tv');
    const reviewer = await loginAgent(app, 'editor@akhbar.tv');
    const operator = await loginAgent(app, 'journalist@akhbar.tv');
    const who = async (agent: typeof author, customPermissions?: string[]) => {
      const user = db.getRow('users', (await agent.get('/api/v1/auth/me')).body.user.id)!;
      db.writeRow('users', user.id, { ...user.d, stationId: 'gaza', departmentId: 'news', customPermissions }, user.p, null);
      return user.id;
    };
    const owner = await who(author, ['media.view', 'media.graphics_design']);
    await who(reviewer, ['media.view', 'media.graphics_approve']);
    await who(operator, ['rundown.view', 'media.view', '!onair.control', '!media.upload', '!media.graphics_design', '!media.graphics_approve']);
    const draft = api + '/private-source';
    await author.put(draft).set(header).send({ revision: 0, source: JSON.stringify(template) }).expect(200);
    const { body: candidate } = await author.post(draft + '/certification-candidates').set(header).send({ revision: 1 }).expect(201);
    const reference = { candidateId: candidate.id, revision: 1 };
    const review = api + '/review/' + owner + '/' + candidate.id;
    const { packageSha256 } = (await reviewer.get(review).expect(200)).body;
    db.writeRow('bulletins', id, { id, title: '<b>أخبار المساء</b>', stationId: 'gaza', approvalSteps: [{ id: 'desk', kind: 'CHIEF' }] }, 0, null);
    const story = { bulletinId: id, rank: 20, type: 'READER', script: 'خاص', status: 'APPROVED',
      approvals: [{ stepId: 'desk', byId: owner, byName: 'محرر', at: new Date().toISOString() }],
      approvedById: owner, approvedAt: new Date().toISOString(), manualSeconds: 12 };
    const cue = (text: string, startMs: number) => ({ id: randomUUID(), reference, layer: 4, hidden: false,
      startMs, durationMs: 3000, values: [{ key: 'guest', text }] });
    const instances = [cue('مريم', 0), cue('أمين', 3000), { ...cue('خاص', 0), hidden: true }];
    const write = (changes = {}) => db.writeRow('bulletinStories', 'story', { ...story, id: 'story', ografInstances: instances, ...changes }, 0, null);
    write();
    for (const [key, extra] of Object.entries({ draft: { status: 'DRAFT' }, killed: { killed: true }, floated: { floated: true }, unsigned: { approvedAt: null } })) {
      db.writeRow('bulletinStories', key, { ...story, id: key, ografInstances: [cue('خاص', 0)], ...extra }, 0, null);
    }
    const get = (snapshot?: string) => operator.get(path).query({ version: 1, snapshot });
    await get().expect(409);
    await reviewer.post(review).set(header).send({ revision: 1, packageSha256 }).expect(200);
    db.writeRow('bulletinStories', 'first', { ...story, id: 'first', rank: 10, slug: '<i>تقرير</i> ميداني', approvedOgraf: reference,
      approvedOgrafUsage: { mode: 'static', values: [{ key: 'guest', text: 'ضيف' }] } }, 0, null);
    return { app, db, dir, config, close, operator, reviewer, get, candidate, reference, packageSha256, instances, write, cue };
  } catch (error) { close(); throw error; }
}

it('opens approved graphics from the station catalog in the real player without a local file or manual hash', async () => {
  const { db, close, operator, reference, write, cue } = await fixture();
  const root = '/api/v1/graphics-control/ograf';
  const date = '2026-12-28';
  const selection = { kind: 'bulletin', date, id, version: 2 };
  const open = () => operator.get(root + '/playlist').query(selection);
  const read = () => open().buffer(true).parse((res, done) => {
    const bytes: Buffer[] = [];
    res.on('data', part => bytes.push(Buffer.from(part)));
    res.on('end', () => done(null, Buffer.concat(bytes)));
  }).expect('Content-Type', /application\/zip/).expect(200);
  try {
    const b = db.getRow('bulletins', id)!;
    db.writeRow('bulletins', id, { ...b.d, date, startTime: '18:20' }, 0, null);
    const list = (kind: string) => operator.get(root + '/catalog').query({ date, kind });
    expect((await list('bulletin').expect(200)).body.items).toEqual([
      { id, kind: 'bulletin', title: 'أخبار المساء', time: '18:20', version: 2 },
    ]);
    await list('other').expect(400);
    await operator.get(root + '/catalog').query({ date, kind: 'bulletin', stationId: 'beirut' }).expect(400);
    await operator.get(root + '/playlist').query({ ...selection, version: 1 }).expect(409);
    await operator.get(root + '/playlist').query({ ...selection, date: '2026-12-29' }).expect(404);
    const first = await read();
    expect(first.headers['cache-control']).toContain('no-store');
    const sha = first.headers['x-madar-package-sha256'];
    const parsed = await readRehearsal(first.body, sha);
    expect(parsed.packages.size).toBe(1);
    expect(parsed.cues.map(c => c.storyId)).toEqual(['first', 'story', 'story']);
    expect(first.body.toString()).not.toContain('خاص');
    expect((await read()).headers['x-madar-package-sha256']).toBe(sha);
    db.writeRow('programs', 'programme', { id: 'programme', stationId: 'gaza', title: 'برنامج' }, 0, null);
    db.writeRow('episodes', 'e1', { id: 'e1', programId: 'programme', title: 'حوار', status: 'READY_FOR_BROADCAST',
      broadcastDate: date, startTime: '19:00', rundown: [{ id: 'intro', title: 'تقديم', durationSeconds: 20,
        approvedOgraf: reference, approvedOgrafUsage: { reference, mode: 'static', values: [{ key: 'guest', text: 'ضيف' }] } }] }, 0, null);
    const shows = (await list('episode').expect(200)).body.items;
    expect(shows.map((s: { id: string }) => s.id)).toEqual(['e1']);
    await operator.get(root + '/playlist').query({ kind: 'episode', date, id: 'e1', version: 1 }).expect(200);
    const readFile = artifacts.readGraphicsCertificationArtifact;
    vi.spyOn(artifacts, 'readGraphicsCertificationArtifact').mockImplementationOnce(async (...args) => {
      const bytes = await readFile(...args);
      write({ ografInstances: [cue('تغيّر النص', 0)] });
      return bytes;
    });
    await open().expect(409);
    const user = db.getRow('users', (await operator.get('/api/v1/auth/me')).body.user.id)!;
    db.writeRow('users', user.id, { ...user.d, stationId: 'beirut' }, user.p, null);
    expect((await list('bulletin').expect(200)).body.items).toEqual([]);
    await open().expect(404);
  } finally { vi.restoreAllMocks(); close(); }
});

it('a Windows device can be granted each studio reader separately and revoked even during transfer', async () => {
  const { app, db, close, reviewer, operator } = await fixture();
  const root = '/api/v1/graphics-control/devices';
  const date = '2026-12-28';
  const kind = 'bulletin';
  const headers = { Host: 'desk.example.test', 'X-Forwarded-Proto': 'https' };
  const browser = { ...headers, ...header, Origin: 'https://desk.example.test' };
  const token = createHash('sha256').update(randomUUID()).digest('hex');
  const fingerprint = createHash('sha256').update(token).digest('hex');
  const get = (route: string) => request(app).get(root + '/studio/' + route)
    .set(headers).set('Authorization', 'MadarDevice ' + token).query({ date, kind });
  try {
    const b = db.getRow('bulletins', id)!;
    db.writeRow('bulletins', id, { ...b.d, date, startTime: '15:00' }, 0, null);
    const owner = db.getRow('users', (await reviewer.get('/api/v1/auth/me')).body.user.id)!;
    db.writeRow('users', owner.id, { ...owner.d, customPermissions: ['rundown.view', 'media.view',
      'media.graphics_approve', 'rundown.presenter_teleprompter'] }, owner.p, null);
    const { device } = (await reviewer.post(root).set(browser).send({ name: 'تجربة استوديو', fingerprint, mode: 'internet' }).expect(201)).body;
    const endpoint = root + '/' + device.id;
    const access = endpoint + '/studio-access';
    const options = { revision: 1, allowOgraf: false, allowPrompter: true };
    await get('prompter/catalog').expect(403);
    await get('ograf/catalog').expect(403);
    await operator.post(access).set(browser).send(options).expect(403);
    await reviewer.post(access).set(browser).send(options).expect(200);
    expect((await get('prompter/catalog').expect(200)).body.items).toEqual([expect.objectContaining({ id })]);
    const script = await get('prompter/script').query({ id }).expect(200);
    expect(script.body.items.some((s: { id: string }) => s.id === 'story')).toBe(true);
    expect(script.text).not.toContain(token);
    await get('prompter/catalog').set('Cookie', 'test=yes').expect(403);
    await get('prompter/catalog').set('Origin', 'https://desk.example.test').expect(403);
    await get('prompter/catalog').set('Authorization', 'MadarDevice ' + fingerprint).expect(403);
    await get('prompter/sessions').expect(403);
    await get('ograf/catalog').expect(403);
    await reviewer.post(access).set(browser).send(options).expect(409);
    const grant = await reviewer.post(access).set(browser).send({ ...options, revision: 2, allowOgraf: true }).expect(200);
    expect(grant.body.device).toMatchObject({ revision: 3, allowCatalog: false, allowOgraf: true, allowPrompter: true });
    expect((await get('ograf/catalog').expect(200)).body.items).toHaveLength(1);
    await get('ograf/playlist').query({ id, version: 2 }).expect(200);
    await get('prompter/script').query({ id }).expect(200);
    await reviewer.post(access).set(browser).send({ revision: 3, allowOgraf: true, allowPrompter: false }).expect(200);
    await get('prompter/catalog').expect(403);
    await request(app).post(root + '/catalog').set(headers).send({ token, date }).expect(403);
    const readFile = artifacts.readGraphicsCertificationArtifact;
    vi.spyOn(artifacts, 'readGraphicsCertificationArtifact').mockImplementationOnce(async (...args) => {
      const bytes = await readFile(...args);
      await reviewer.post(endpoint + '/revoke').set(browser).send({ revision: 4 }).expect(200);
      return bytes;
    });
    await get('ograf/playlist').query({ id, version: 2 }).expect(401);
    await get('ograf/catalog').expect(403);
  } finally { vi.restoreAllMocks(); close(); }
});

it('shares only approved brand starters in the current department and keeps concurrent updates independent', async () => {
  const { db, close, reviewer, operator, reference } = await fixture();
  try {
    const root = api + '/brand-kit';
    const body = { revision: 0, background: '#135746', foreground: '#ffffff', accent: '#9abc67', references: [reference] };
    await operator.get(root).expect(403);
    await operator.put(root).set(header).send(body).expect(403);
    await reviewer.put(root).set(header).send({ ...body, references: [reference, reference] }).expect(400);
    await reviewer.put(root).set(header).send({ ...body, references: [{ ...reference, revision: 2 }] }).expect(409);
    const saved = await reviewer.put(root).set(header).send(body).expect(200);
    expect(saved.body).toMatchObject({ revision: 1, canManage: true, references: [reference] });
    await reviewer.put(root).set(header).send(body).expect(409);
    const user = db.getRow('users', (await operator.get('/api/v1/auth/me')).body.user.id)!;
    const designer = { ...user.d, customPermissions: ['media.view', 'media.graphics_design', '!media.graphics_approve'] };
    db.writeRow('users', user.id, designer, user.p, null);
    const get = () => operator.get(root + '/' + reference.candidateId).query({ version: 1 });
    expect((await operator.get(root).expect(200)).body).toMatchObject({ canManage: false, revision: 1, references: [reference] });
    expect((await get().expect(200)).body.layers.length).toBeGreaterThan(0);
    db.writeRow('users', user.id, { ...designer, departmentId: 'another-desk' }, user.p, null);
    expect((await operator.get(root).expect(200)).body.references).toEqual([]);
    await get().expect(409);
    db.writeRow('users', user.id, designer, user.p, null);
    await reviewer.put(root).set(header).send({ ...body, revision: 1, references: [] }).expect(200);
    await get().expect(409);
  } finally { close(); }
});

it('pairs a persistent device by fingerprint, follows only its assigned bulletin and revokes access independently', async () => {
  const { app, db, config, close, operator, reviewer, get, write, cue } = await fixture();
  const root = '/api/v1/graphics-control/devices';
  const tls = { ...header, Host: 'desk.example.test', 'X-Forwarded-Proto': 'https' };
  const browser = { ...tls, Origin: 'https://desk.example.test' };
  const token = createHash('sha256').update(randomUUID()).digest('hex');
  const fingerprint = createHash('sha256').update(token).digest('hex');
  const setup = { name: 'استوديو ١', mode: 'internet', fingerprint };
  const pull = (body = { token }) => request(app).post(root + '/sync').set(tls).send(body);
  try {
    const ownerId = (await reviewer.get('/api/v1/auth/me')).body.user.id;
    const owner = db.getRow('users', ownerId)!;
    const permissions = ['rundown.view', 'media.view', 'media.graphics_approve'];
    const account = { ...owner.d, customPermissions: permissions };
    db.writeRow('users', owner.id, account, owner.p, null);
    await operator.post(root).set(browser).send(setup).expect(403);
    await pull().expect(403);
    const { device } = (await reviewer.post(root).set(browser).send(setup).expect(201)).body;
    expect(device).toMatchObject({ ...setup, revision: 1 });
    await reviewer.post(root).set(browser).send(setup).expect(409);
    await pull({ token: fingerprint }).expect(403);
    await request(app).post(root + '/sync').set(header).send({ token }).expect(403);
    await pull().expect(409);
    const path = root + '/' + device.id;
    const { snapshot } = (await get().expect(200)).body.data;
    const link = { revision: 1, bulletinId: id, version: 1, snapshot };
    await reviewer.post(path + '/assign').set(browser).send({ ...link, version: 2 }).expect(409);
    await reviewer.post(path + '/assign').set(browser).send(link).expect(200);
    await reviewer.post(path + '/assign').set(browser).send(link).expect(409);
    await reviewer.post(path + '/revoke').set(browser).send({ revision: 1 }).expect(409);
    await pull({ token, bulletinId: 'other' } as { token: string }).expect(400);
    const now = Date.now() + 5000;
    const time = vi.spyOn(Date, 'now').mockReturnValue(now);
    const setLive = (currentSegmentId: string, status = 'LIVE') =>
      db.writeRow('onAir', id, { id, episodeId: id, currentSegmentId, status }, 0, null);
    setLive('story');
    const response = await pull().expect(200);
    expect(response.headers['x-madar-live-story']).toBe('story');
    await pull().expect(429);
    const restarted = createApp(db, config).app;
    setLive('first');
    await request(restarted).post(root + '/sync').set(tls).send({ token, snapshot })
      .expect(204).expect('X-Madar-Live-Story', 'first');
    for (const [offset, segment, status] of [[2000, 'draft', 'LIVE'], [4000, 'first', 'ENDED'],
      [6000, 'other', 'LIVE']] as const) {
      time.mockReturnValue(now + offset);
      setLive(segment, status);
      const hidden = await request(restarted).post(root + '/sync').set(tls).send({ token, snapshot }).expect(204);
      expect(hidden.headers['x-madar-live-story']).toBeUndefined();
    }
    expect(response.body).toMatchObject({ purpose: 'REHEARSAL_ONLY', bulletinId: id, snapshot });
    expect(response.headers['cache-control']).toContain('no-store');
    expect(JSON.stringify(response.body)).not.toContain(token);
    const list = (await reviewer.get(root).set(browser).expect(200)).body;
    expect(list.items[0]).toMatchObject({ revision: 2, bulletinId: id, lastSeenAt: expect.any(String) });
    expect(JSON.stringify(list)).not.toContain(token);
    expect(db.getMeta('ograf.control.devices.v1')).not.toContain(token);
    time.mockReturnValue(now + 10_000);
    const state = { mode: 'output', bulletinId: id, layers: [3], snapshot };
    await request(app).post(root + '/sync').set(tls).send({ token, snapshot, state }).expect(204);
    const live = (await reviewer.get(root).set(browser).expect(200)).body.items[0];
    expect(live).toMatchObject({ connected: true, state: { current: true, mode: 'output', layers: [3] } });
    expect(JSON.stringify(live)).not.toContain(snapshot);
    write({ rank: 1, ografInstances: [cue('تحديث محفوظ', 0)] });
    time.mockReturnValue(now + 20_000);
    const update = await request(app).post(root + '/sync').set(tls).send({ token, snapshot, state }).expect(200);
    expect(update.body.snapshot).not.toEqual(snapshot);
    expect((await reviewer.get(root).set(browser)).body.items[0].state.current).toBe(false);
    time.mockReturnValue(now + 60_000);
    expect((await reviewer.get(root).set(browser)).body.items[0].state).toBeUndefined();
    db.writeRow('users', owner.id, { ...account, stationId: 'other' }, owner.p, null);
    await pull().expect(403);
    db.writeRow('users', owner.id, { ...account, customPermissions: [...permissions, '!media.view'] }, owner.p, null);
    await pull().expect(403);
    db.writeRow('users', owner.id, account, owner.p, null);
    await reviewer.post(path + '/assign').set(browser).send({ revision: 2, bulletinId: null }).expect(200);
    await pull().expect(409);
    await reviewer.post(path + '/revoke').set(browser).send({ revision: 3 }).expect(200);
    await request(restarted).post(root + '/sync').set(tls).send({ token }).expect(403);
    await pull().expect(403);
    await reviewer.post(root).set(browser).send({ ...setup, mode: 'lan' }).expect(201);
    await request(app).post(root + '/sync').set(tls).set('X-Forwarded-For', '203.0.113.12').send({ token }).expect(403);
    await request(app).post(root + '/sync').set(tls).set('X-Forwarded-For', '192.168.1.23').send({ token }).expect(409);
  } finally { vi.restoreAllMocks(); close(); }
});

it('lets only opted-in devices select verified local-day bulletins and episodes without changing the assignment', async () => {
  const { app, db, close, operator, reviewer, get, cue, reference } = await fixture();
  const root = '/api/v1/graphics-control/devices';
  const tls = { ...header, Host: 'desk.example.test', 'X-Forwarded-Proto': 'https' };
  const browser = { ...tls, Origin: 'https://desk.example.test' };
  const token = createHash('sha256').update(randomUUID()).digest('hex');
  const fingerprint = createHash('sha256').update(token).digest('hex');
  const date = '2026-10-25'; // repeated local hour in Europe/Berlin
  const selector = { date, kind: 'episode', id: 'episode-1' };
  const call = (path: string, input: object) => request(app).post(root + '/' + path).set(tls).send({ token, ...input });
  const select = (args = {}) => call('select', { ...selector, version: 1, ...args });
  try {
    const owner = db.getRow('users', (await reviewer.get('/api/v1/auth/me')).body.user.id)!;
    const permissions = ['rundown.view', 'media.view', 'media.graphics_approve', 'programs.view', '!onair.control'];
    const account = { ...owner.d, customPermissions: permissions };
    db.writeRow('users', owner.id, account, owner.p, null);
    const settings = db.getRow('settings', 'singleton')!;
    const config = { ...settings.d, defaultTimezone: 'Europe/Berlin' };
    db.writeRow('settings', settings.id, config, settings.p, null);
    const bulletin = db.getRow('bulletins', id)!;
    const { data: approved } = (await get().expect(200)).body;
    const { device } = (await reviewer.post(root).set(browser).send({ name: 'استوديو ٢', mode: 'internet', fingerprint }).expect(201)).body;
    const path = root + '/' + device.id;
    expect(device.allowCatalog).toBe(false);
    await reviewer.post(path + '/assign').set(browser).send({ revision: 1, bulletinId: id, version: 1, snapshot: approved.snapshot }).expect(200);
    db.writeRow('bulletins', id, { ...bulletin.d, date, startTime: '23:59' }, 0, null);
    db.writeRow('programs', 'programme', { id: 'programme', stationId: 'gaza', title: 'برنامج' }, 0, null);
    const episode = { id: selector.id, programId: 'programme', title: '<b>حوار</b>', status: 'READY_FOR_BROADCAST',
      broadcastDate: date, startTime: '02:30:00', rundown: [
        { id: 'intro', title: 'تقديم', durationSeconds: 20, approvedOgraf: reference, scriptText: 'PRIVATE SCRIPT',
          approvedOgrafUsage: { reference, mode: 'static', values: [{ key: 'guest', text: 'ضيف الحلقة' }] } },
        { id: 'guest', title: 'حوار', durationSeconds: 30, ografInstances: [
          cue('سؤال', 0), { ...cue('HIDDEN', 0), hidden: true }] },
      ] };
    db.writeRow('episodes', selector.id, episode, 0, null);
    for (const [extra, change] of Object.entries({ draft: { status: 'IN_PREPARATION' }, foreign: { stationId: 'other' },
      past: { broadcastDate: '2026-10-24' }, mismatch: { ownerStationId: 'beirut' }, missing: { programId: 'deleted' } })) {
      db.writeRow('episodes', extra, { ...episode, id: extra, title: 'PRIVATE', ...change }, 0, null);
    }
    await call('catalog', { date }).expect(403);
    await select().expect(403);
    await call('sync', { selector }).expect(403);
    await operator.post(path + '/catalog-access').set(browser).send({ revision: 2, allowCatalog: true }).expect(403);
    const toggle = (revision: number, allowCatalog: boolean) =>
      reviewer.post(path + '/catalog-access').set(browser).send({ revision, allowCatalog });
    await toggle(1, true).expect(409);
    const enabled = await toggle(2, true).expect(200);
    expect(enabled.body.device).toMatchObject({ allowCatalog: true, revision: 3, bulletinId: id });
    await call('catalog', { date: '2026-02-30' }).expect(400);
    await call('catalog', { date, station: 'other' }).expect(400);
    await request(app).post(root + '/catalog').set(browser).send({ date, token }).expect(403);
    await call('catalog', { date, token: fingerprint }).expect(403);
    const catalog = await call('catalog', { date }).expect(200);
    expect(catalog.headers['cache-control']).toContain('no-store');
    expect(catalog.body).toEqual({ date, timeZone: 'Europe/Berlin', items: [
      { kind: 'episode', id: selector.id, title: 'حوار', time: '02:30', version: 1 },
      { kind: 'bulletin', id, title: 'أخبار المساء', time: '23:59', version: 2 },
    ] });
    await select({ version: 2 }).expect(409);
    await select({ date: '2026-10-24' }).expect(409);
    await select({ status: 'ON_AIR' }).expect(400);
    for (const invalid of ['draft', 'foreign', 'past', 'mismatch', 'missing']) await select({ id: invalid }).expect(409);
    const bulletinShow = await select({ kind: 'bulletin', id, version: 2 }).expect(200);
    expect(bulletinShow.body).toMatchObject({ bulletinId: id, purpose: 'REHEARSAL_ONLY' });
    const episodeShow = (await select().expect(200)).body;
    expect(episodeShow).toMatchObject({ purpose: 'REHEARSAL_ONLY', bulletinId: 'episode:episode-1', bulletinTitle: 'حوار',
      designs: [{ document: template }], rundown: [{ storyId: 'intro', cues: [{ id: 'primary', values: [{ text: 'ضيف الحلقة' }] }] },
        { storyId: 'guest', cues: [{ layer: 4, startMs: 0, durationMs: 3000 }] }] });
    expect(JSON.stringify(episodeShow)).not.toMatch(/PRIVATE|HIDDEN|artifactRef|sourceSha256/);
    expect(db.getRow('onAir', selector.id)).toBeNull();
    expect(db.getRow('episodes', selector.id)?.v).toBe(1);
    const now = Date.now();
    const time = vi.spyOn(Date, 'now').mockReturnValue(now);
    await call('sync', { selector, snapshot: episodeShow.snapshot,
      state: { mode: 'preview', bulletinId: episodeShow.bulletinId, snapshot: episodeShow.snapshot, layers: [4] } }).expect(204);
    const active = (await reviewer.get(root).set(browser).expect(200)).body.items[0];
    expect(active).toMatchObject({ bulletinId: id, revision: 3, state: { mode: 'preview', layers: [4], current: true, fromCatalog: true } });
    time.mockReturnValue(now + 3000);
    await call('sync', { snapshot: bulletinShow.body.snapshot }).expect(204);
    db.writeRow('episodes', selector.id, { ...episode, title: 'حوار جديد' }, 0, null);
    time.mockReturnValue(now + 6000);
    await call('sync', { selector, snapshot: episodeShow.snapshot }).expect(200)
      .expect(res => expect(res.body.bulletinTitle).toBe('حوار جديد'));
    db.writeRow('settings', settings.id, { ...config, moduleAccess: {
      programmes: { mode: 'everyone', scopes: [{ stationId: 'gaza', mode: 'disabled' }] },
    } }, settings.p, null);
    time.mockReturnValue(now + 9000);
    await call('sync', { selector }).expect(409);
    db.writeRow('settings', settings.id, config, settings.p, null);
    db.writeRow('users', owner.id, { ...account, customPermissions: [...permissions, '!programs.view', '!programs.manage'] }, owner.p, null);
    await call('catalog', { date }).expect(200).expect(res => expect(res.body.items).toEqual([catalog.body.items[1]]));
    db.writeRow('users', owner.id, account, owner.p, null);
    const load = artifacts.readGraphicsCertificationArtifact;
    vi.spyOn(artifacts, 'readGraphicsCertificationArtifact').mockImplementationOnce(async (...args) => {
      const bytes = await load(...args);
      db.writeRow('users', owner.id, { ...account, departmentId: 'another-desk' }, owner.p, null);
      return bytes;
    });
    await select({ version: 2 }).expect(403);
    db.writeRow('users', owner.id, account, owner.p, null);
    await toggle(3, false).expect(200);
    await call('sync', { selector }).expect(403);
    await call('catalog', { date }).expect(403);
    await call('sync', { snapshot: bulletinShow.body.snapshot }).expect(204);
  } finally { vi.restoreAllMocks(); close(); }
});

it('blocks overlapping stored primary cues before handing them to the player', async () => {
  const { close, get, write, cue, reference } = await fixture();
  try {
    write({ approvedOgraf: reference, approvedOgrafUsage: { mode: 'timed', uploadId: 'video', inMs: 0, outMs: 5000,
      values: [{ key: 'guest', text: 'ضيف' }] }, ografInstances: [{ ...cue('ضيف آخر', 1000), layer: 0 }] });
    for (const query of [{}, { includeDocuments: 1 }]) {
      await get().query(query).expect(409).expect(res => expect(res.body.error).toContain('القالب الأساسي على الطبقة 0'));
    }
  } finally { close(); }
});

it('respects the Windows player limit of 256 distinct designs', async () => {
  const { db, close, get, cue } = await fixture();
  const mock = vi.spyOn(graphics, 'approvedRundownDesign');
  try {
    await get().expect(200);
    mock.mockReturnValue(mock.mock.results[0].value);
    const source = db.getRow('bulletinStories', 'story')!.d;
    // The fixture already has one design, shared by both original stories.
    for (let i = 0; i < 7; i++) {
      const key = 'extra-' + i;
      const count = i < 5 ? 50 : i === 5 ? 5 : 1;
      const items = Array.from({ length: count }, (_, layer) => ({ ...cue('ضيف', 0), layer,
        reference: { candidateId: randomUUID(), revision: 1 } }));
      db.writeRow('bulletinStories', key, { ...source, id: key, ografInstances: items }, 0, null);
      if (i === 5) expect((await get().expect(200)).body.data.designs).toHaveLength(256);
    }
    await get().expect(413).expect(res => expect(res.body.error).toContain('256'));
  } finally { mock.mockRestore(); close(); }
});

it('hands off 50 approved stories and 200 independent cues without duplicating the shared design', async () => {
  const { db, close, get, cue } = await fixture();
  try {
    const source = db.getRow('bulletinStories', 'story')!.d;
    for (let i = 0; i < 50; i++) {
      const key = i === 0 ? 'first' : i === 1 ? 'story' : 'run-' + i;
      const items = [0,1,2,3].map(n => cue('ضيف ' + i + '/' + n, n * 3000));
      db.writeRow('bulletinStories', key, { ...source, id: key, rank: i + 1, ografInstances: items }, 0, null);
    }
    const { data } = (await get().query({ includeDocuments: 1 }).expect(200)).body;
    expect(data.rundown).toHaveLength(50);
    expect(data.designs).toHaveLength(1);
    const ids = data.rundown.flatMap((s: { cues: { id: string }[] }) => s.cues.map(c => c.id));
    expect(ids).toHaveLength(200);
    expect(new Set(ids).size).toBe(200);
    expect(data.rundown[49].cues[3].values[0].text).toBe('ضيف 49/3');
    expect((await get(data.snapshot).expect(200)).body.data.snapshot).toBe(data.snapshot);
  } finally { close(); }
});

it('exports only approved visible cues, checks native pins, deduplicates packages and refuses stale snapshots', async () => {
  const { db, dir, close, operator, reviewer, get, candidate, reference, packageSha256, instances, write, cue } = await fixture();
  try {
    const response = await get().expect(200);
    expect(response.headers['cache-control']).toContain('no-store');
    const data = response.body.data;
    expect(data.rundown.map((item: { storyId: string }) => item.storyId)).toEqual(['first', 'story']);
    expect(data.rundown[0].cues[0]).toMatchObject({ id: 'primary', reference, values: [{ key: 'guest', text: 'ضيف' }] });
    expect(data.rundown[1].cues).toEqual(instances.slice(0, 2).map(({ hidden: _, ...item }) => item));
    expect(JSON.stringify(data)).not.toMatch(/خاص|private-source|تصميم داخلي|artifactRef|approvedById/);
    expect(data.designs).toEqual([{ ...reference, packageSha256, format: 'madar-template-v1',
      packagePath: api + '/library/' + candidate.id + '/package?revision=1' }]);
    const bytes = (await operator.get(data.designs[0].packagePath).buffer(true).expect(200)).body;
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(packageSha256);
    const portable = () => get(data.snapshot).query({ includeDocuments: 1 });
    const embedded = (await portable().expect(200)).body.data;
    expect(embedded.snapshot).toEqual(data.snapshot);
    expect(embedded.bulletinTitle).toBe('أخبار المساء');
    expect(embedded.rundown.map((item: { slug: string }) => item.slug)).toEqual(['تقرير ميداني', 'story']);
    expect(embedded.designs).toEqual([{ ...data.designs[0], document: template }]);
    expect(JSON.stringify(embedded)).not.toMatch(/private-source|artifactRef|sourceSha256/);
    await get(data.snapshot).expect(200);
    const resolve = graphics.approvedRundownDesign;
    const mock = vi.spyOn(graphics, 'approvedRundownDesign');
    try {
      // Simulate other library formats and a large set of distinct approved documents
      // without starting a worker or writing large projects to the test database.
      mock.mockImplementationOnce((...args) => ({ ...resolve(...args)!, format: 'ograf', document: null }));
      await portable().expect(409).expect(res => expect(res.body.error).toContain('قالبًا خارجيًا'));
      mock.mockImplementation((store, actor, _, target) => {
        const design = resolve(store, actor, reference, target, true)!;
        return { ...design, document: { ...design.document!, layers: Array.from({ length: 3 }, (_, index) => ({
          kind: 'logo' as const, id: 'logo' + index, png: 'A'.repeat(320000),
          x: 0, y: 0, width: 100, height: 100, startMs: 0, endMs: 1000,
        })) } };
      });
      write({ ografInstances: Array.from({ length: 14 }, (_, index) => ({ ...cue('مريم', 0),
        layer: index, reference: { candidateId: randomUUID(), revision: 1 } })) });
      await get().query({ includeDocuments: 1 }).expect(413);
    } finally { mock.mockRestore(); }
    write({ ografInstances: [cue('فاطمة', 0)] });
    await get(data.snapshot).expect(409);
    await portable().expect(409);
    await get().expect(200);
    for (const patch of [{ values: [] }, { reference: { ...reference, revision: 2 } }, { startMs: 11000 }]) {
      write({ ografInstances: [{ ...instances[0], ...patch }] });
      await get().expect(409);
    }
    write();
    const folder = join(dir, 'graphics-certification-private');
    const [file] = await readdir(folder);
    await writeFile(join(folder, file), 'invalid');
    await get().query({ includeDocuments: 1 }).expect(409);
    await reviewer.post(api + '/library/' + candidate.id + '/manage').set(header).send({ action: 'archive', revision: 1 }).expect(200);
    await get().expect(409);
  } finally { close(); }
});

it('binds a one-use grant to the issuer, HTTPS origin and approved snapshot, even under parallel redemption', async () => {
  const { app, db, close, operator, get, write, cue } = await fixture();
  const tls = { ...header, Host: 'desk.example.test', 'X-Forwarded-Proto': 'https' };
  const origin = 'https://desk.example.test';
  const issue = '/api/v1/bulletins/' + id + '/ograf-handoff';
  const endpoint = '/api/v1/graphics-control/redeem';
  const redeem = (token: string) => request(app).post(endpoint).set(tls).send({ token });
  const mint = async () => {
    const { data } = (await get().expect(200)).body;
    const response = await operator.post(issue).set(tls).set('Origin', origin)
      .send({ version: 1, snapshot: data.snapshot }).expect(201);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.body.token).toMatch(/^[a-f0-9]{64}$/);
    expect(Date.parse(response.body.expiresAt) - Date.now()).toBeLessThanOrEqual(90_000);
    return response.body.token as string;
  };
  try {
    await request(app).post(issue).set(tls).send({}).expect(401);
    await operator.post(issue).set(tls).set('Origin', 'https://unrelated.example.test').send({}).expect(403);
    await operator.post(issue).set(tls).set('Origin', origin).set('X-Forwarded-Proto', 'http').send({}).expect(403);
    await operator.post(issue).set(tls).set('Origin', origin).send({ version: 1, snapshot: '0'.repeat(64) }).expect(409);
    await redeem('bad').expect(400);
    await redeem('9'.repeat(64)).expect(410);
    const replaced = await mint();
    const token = await mint();
    await redeem(replaced).expect(410);
    await request(app).post(endpoint).set(tls).set('Host', 'other.example.test').send({ token }).expect(403);
    await request(app).post(endpoint).set(tls).send({ token, bulletinId: id }).expect(400);
    const responses = await Promise.all([redeem(token), redeem(token)]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 410]);
    const result = responses.find(r => r.status === 200)!;
    expect(result.headers['x-madar-graphics-session']).toBeUndefined();
    expect(result.headers['cache-control']).toContain('no-store');
    expect(result.body).toEqual((await get().query({ includeDocuments: 1 }).expect(200)).body.data);
    await redeem(token).expect(410);
    const old = await mint();
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 91_000);
    try { await redeem(old).expect(410); } finally { now.mockRestore(); }
    const stale = await mint();
    write({ ografInstances: [cue('تغيّر بعد التسليم', 0)] });
    await redeem(stale).expect(409);
    await redeem(stale).expect(410);
    const revoked = await mint();
    const user = db.getRow('users', (await operator.get('/api/v1/auth/me')).body.user.id)!;
    db.writeRow('users', user.id, { ...user.d, customPermissions: ['!media.view'] }, user.p, null);
    await redeem(revoked).expect(403);
    db.writeRow('users', user.id, user.d, user.p, null);
    await redeem(revoked).expect(410);
    const loggedOut = await mint();
    await operator.post('/api/v1/auth/logout').set(header).send({}).expect(200);
    await redeem(loggedOut).expect(410);
  } finally { close(); }
});

it('follows approved revisions only, isolates stations and disconnects from either end without granting air control', async () => {
  const { app, db, close, operator, get, write, cue } = await fixture();
  const tls = { ...header, Host: 'desk.example.test', 'X-Forwarded-Proto': 'https' };
  const browser = { ...tls, Origin: 'https://desk.example.test' };
  const path = '/api/v1/graphics-control/';
  const connect = async () => {
    const { data } = (await get().expect(200)).body;
    const code = await operator.post('/api/v1/bulletins/' + id + '/ograf-handoff').set(browser)
      .send({ version: 1, snapshot: data.snapshot, follow: true }).expect(201);
    const reply = await request(app).post(path + 'redeem').set(tls).send({ token: code.body.token }).expect(200);
    const token = reply.headers['x-madar-graphics-session'] as string;
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(token).not.toEqual(code.body.token);
    expect(reply.body.purpose).toBe('REHEARSAL_ONLY');
    expect(JSON.stringify(reply.body)).not.toContain(token);
    return { token, snapshot: reply.body.snapshot };
  };
  const poll = (body: object) => request(app).post(path + 'follow').set(tls).send(body);
  try {
    const one = await connect();
    await poll({ ...one, bulletinId: 'other' }).expect(400);
    await poll(one).expect(204);
    await poll(one).expect(429);
    const two = await connect();
    await poll(one).expect(410);
    write({ rank: 1, ografInstances: [cue('نسخة معدلة', 0)] });
    const res = await poll(two).expect(200);
    expect(res.body.rundown.map((s: {storyId: string}) => s.storyId)).toEqual(['story','first']);
    expect(res.body.rundown[0].cues[0].values[0].text).toBe('نسخة معدلة');
    expect(res.body.snapshot).not.toEqual(two.snapshot);
    await request(app).post(path + 'disconnect').set(tls).send({ token: two.token }).expect(204);
    await poll(two).expect(410);
    const three = await connect();
    await operator.post('/api/v1/bulletins/' + id + '/ograf-disconnect').set(browser).send({}).expect(200, { revoked: 1 });
    await poll(three).expect(410);
    const four = await connect();
    const user = db.getRow('users', (await operator.get('/api/v1/auth/me')).body.user.id)!;
    db.writeRow('users', user.id, { ...user.d, stationId: 'other' }, user.p, null);
    await poll(four).expect(410);
    db.writeRow('users', user.id, user.d, user.p, null);
    const five = await connect();
    db.writeRow('users', user.id, { ...user.d, customPermissions: ['!media.view'] }, user.p, null);
    await poll(five).expect(403);
    db.writeRow('users', user.id, user.d, user.p, null);
    await poll(five).expect(410);
    const six = await connect();
    const time = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 4 * 3600_000 + 1);
    try { await poll(six).expect(410); } finally { time.mockRestore(); }
    const seven = await connect();
    write({ status: 'DRAFT' });
    const remaining = await poll(seven).expect(200);
    expect(remaining.body.rundown.map((s: {storyId:string}) => s.storyId)).toEqual(['first']);
    const last = await connect();
    const first = db.getRow('bulletinStories','first')!;
    db.writeRow('bulletinStories', 'first', { ...first.d, killed: true }, first.p, null);
    await poll(last).expect(409);
    await operator.post('/api/v1/auth/logout').set(header).send({}).expect(200);
    await poll(last).expect(410);
  } finally { close(); }
});
