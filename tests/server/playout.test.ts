import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestServer, DEMO_PASSWORD, listen, loginAgent } from '../helpers';
import type { CollectionName } from '../../src/shared/collections';
import { DropboxClient } from '../../src/server/dropbox';
import { DriveClient } from '../../src/server/gdrive';

const catalog = '/api/v1/playout/catalog';
const rundown = '/api/v1/playout/rundown';
const date = '2041-08-06';
const day = { date, kind: 'bulletin' };
const episode = { date, kind: 'episode' };
const permissions = ['media.view', 'rundown.view', 'programs.view', '!media.upload', '!onair.control'];
const approval = { approvedById: 'usr-2', approvedAt: '2026-01-02T00:00:00.000Z', status: 'APPROVED' };
let server: Awaited<ReturnType<typeof createTestServer>>;
let agent: Awaited<ReturnType<typeof loginAgent>>;
let userId: string;

function patch(c: CollectionName, id: string, attrs: object) {
  const row = server.db.getRow(c, id);
  server.db.writeRow(c, id, { id, ...row?.d, ...attrs }, row?.p ?? 0, null);
}
function story(id: string, attrs = {}) {
  patch('bulletinStories', id, { bulletinId: 'b', rank: 10, type: 'PKG', slug: '<b>تقرير</b>',
    clipMediaId: 'vt', clipSeconds: 20, script: 'سرّي', directorNotes: 'سرّي', ...approval, ...attrs });
}
function program() {
  patch('programs', 'p', { name: 'سرّي', stationId: 'gaza' });
  patch('episodes', 'e', { programId: 'p', title: 'برنامج', status: 'READY_FOR_BROADCAST',
    broadcastDate: date + 'T18:30:00Z', startTime: '18:30', rundown: [
      { id: 'intro', title: 'مقدمة', episodeId: 'e', scriptText: 'سرّي', segmentType: 'INTRO',
        mediaIds: ['pic', 'song', 'pic', 'doc'], durationSeconds: 12, videoAssetUrl: 'https://private.test/secret' },
      { id: 'url', title: 'سرّي', segmentType: 'REPORT', videoAssetUrl: 'file:///secret', durationSeconds: 10 },
      { id: 'group', title: 'سرّي', segmentType: 'GROUP', mediaIds: ['vt'] },
      { id: 'hidden', title: 'سرّي', hidden: true, mediaIds: ['vt'] },
    ] });
  patch('media', 'pic', { fileName: 'slide.png', mediaType: 'IMAGE' });
  patch('media', 'song', { originalName: 'صوت.wav', mediaType: 'AUDIO', durationSeconds: 6 });
  patch('media', 'doc', { originalName: 'سرّي.txt', mediaType: 'DOCUMENT' });
}
beforeEach(async () => {
  server = await createTestServer();
  agent = await loginAgent(server.app, 'journalist@akhbar.tv');
  userId = (await agent.get('/api/v1/auth/me')).body.user.id;
  patch('users', userId, { stationId: 'gaza', departmentId: 'news', customPermissions: permissions });
  patch('bulletins', 'b', { date, title: '<i>نشرة المساء</i>', stationId: 'gaza', startTime: '18:15', status: 'PLANNING' });
  patch('media', 'vt', { fileName: 'clip.mp4', url: '/api/v1/media/files/secret', mediaType: 'VIDEO',
    videoStatus: 'READY', durationSeconds: 32, rights: { status: 'CLEARED' } });
  story('story');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  server.close();
});

async function select(query = day) {
  const result = await agent.get(catalog).query(query).expect(200).expect('Cache-Control', /no-store/);
  const { id, version } = result.body.items[0];
  return { ...query, id, version };
}

it('exports only signed, ordered clips with a media ID, duration and safe display name', async () => {
  story('first', { rank: 1, slug: 'تصريح', clipSeconds: 8 });
  for (const [id, attrs] of Object.entries({
    pending: { status: 'READY' }, unsigned: { approvedById: '' }, removed: { killed: true },
    floated: { floated: true }, hidden: { hidden: true }, stale: { mediaReview: { state: 'REJECTED' } },
    other: { stationId: 'beirut' }, text: { type: 'READER' }, mixed: { clipUrl: 'https://private.test' },
    missing: { clipMediaId: 'missing' }, ai: { aiAssisted: true }, embargo: { newsId: 'embargo' },
  })) story(id, attrs);
  patch('news', 'embargo', { embargoUntil: '2099-01-01T12:00:00Z' });
  const rev = server.db.currentRev();
  const query = await select();
  const list = await agent.get(catalog).query(day).expect(200);
  expect(list.body).toEqual({ ...day, items: [
    { id: 'b', version: expect.stringMatching(/^[a-f0-9]{64}$/), title: 'نشرة المساء', time: '18:15' },
  ] });
  const result = await agent.get(rundown).query(query).expect(200).expect('Cache-Control', /no-store/);
  expect(result.body).toEqual({ ...query, title: 'نشرة المساء', items: [
    { id: 'first', reference: 'vt', title: 'تصريح', duration: 8, mediaName: 'clip.mp4', kind: 'video', downloadable: false },
    { id: 'story', reference: 'vt', title: 'تقرير', duration: 20, mediaName: 'clip.mp4', kind: 'video', downloadable: false },
  ] });
  expect(server.db.currentRev()).toBe(rev);
});

it('checks rights at the clip cue, overlapping VO but waiting for the package lead-in at edition pace', async () => {
  patch('settings', 'singleton', { defaultTimezone: 'UTC' });
  patch('bulletins', 'b', { readingWpm: 240 });
  story('first', { rank: 1, type: 'VO', script: 'كلمة '.repeat(60), clipSeconds: 20 });
  story('story', { type: 'PKG', script: 'كلمة '.repeat(20), clipSeconds: 10 });
  // VO begins immediately and runs 20 seconds including the 15-second read.
  // The next clip comes after a 5-second intro, exactly at 18:15:25 UTC.
  const expiry = (at: string) => patch('media', 'vt', { rights: { status: 'CLEARED', expiresAt: date + 'T18:15:' + at + 'Z' } });
  expiry('01');
  const first = await agent.get(rundown).query(await select()).expect(200);
  expect(first.body.items.map((item: { id: string }) => item.id)).toEqual(['first']);
  expiry('25.001');
  const selected = await select();
  const both = await agent.get(rundown).query(selected).expect(200);
  expect(both.body.items).toMatchObject([{ id: 'first', duration: 20 }, { id: 'story', duration: 10 }]);
  expiry('25');
  await agent.get(rundown).query(selected).expect(409);
  expect((await agent.get(rundown).query(await select()).expect(200)).body.items).toHaveLength(1);
  patch('bulletins', 'b', { readingWpm: 60 });
  expiry('59');
  expect((await agent.get(rundown).query(await select()).expect(200)).body.items).toHaveLength(1);
});

it('requires every sign-off and a media review bound to the current upload, including after selection', async () => {
  patch('bulletins', 'b', { approvalSteps: [{ id: 'editor', kind: 'BULLETIN_EDITOR' }, { id: 'chief', kind: 'CHIEF' }] });
  const editor = { stepId: 'editor', byId: 'usr-3', byName: 'محرر', at: approval.approvedAt };
  const chief = { ...editor, stepId: 'chief', byId: approval.approvedById, byName: 'رئيس التحرير' };
  const mediaReview = { id: 'check', state: 'APPROVED', mediaId: 'vt', uploadId: 'secret', startedAt: editor.at };
  patch('bulletinStories', 'story', { mediaReview, approvals: [editor] });
  expect((await agent.get(catalog).query(day).expect(200)).body.items).toEqual([]);
  patch('bulletinStories', 'story', { approvals: [editor, chief] });
  const selected = await select();
  await agent.get(rundown).query(selected).expect(200);
  patch('bulletinStories', 'story', { approvals: [editor] });
  await agent.get(rundown).query(selected).expect(404);
  patch('bulletinStories', 'story', { approvals: [editor, chief] });
  await agent.get(rundown).query(selected).expect(409);
  const latest = await select();
  patch('media', 'vt', { url: '/api/v1/media/files/replacement' });
  await agent.get(rundown).query(latest).expect(404);
  expect((await agent.get(catalog).query(day).expect(200)).body.items).toEqual([]);
});

it('permits an already-used one-time right only during the matching broadcast session', async () => {
  const broadcastUse = { showId: 'b', startedAt: '2041-08-06T16:15:00Z', segmentId: 'story', recordedAt: '2041-08-06T16:16:00Z' };
  patch('media', 'vt', { rights: { status: 'CLEARED', origin: 'ONE_TIME' }, broadcastUse });
  expect((await agent.get(catalog).query(day).expect(200)).body.items).toEqual([]);
  patch('onAir', 'b', { status: 'LIVE', startedAt: broadcastUse.startedAt });
  const selected = await select();
  await agent.get(rundown).query(selected).expect(200);
  patch('onAir', 'b', { status: 'ENDED' });
  await agent.get(rundown).query(selected).expect(404);
  patch('onAir', 'b', { status: 'LIVE', startedAt: '2041-08-06T17:15:00Z' });
  await agent.get(rundown).query(selected).expect(404);
});

it('streams only a selected authorized upload and audits just the complete transfer', async () => {
  program();
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const file = Buffer.from('89504e470d0a1a0a00000000', 'hex');
  const upload = await admin.post('/api/v1/media/upload').set('X-NRCS-Client', 'web').set('X-File-Name', 'slide.png')
    .type('image/png').send(file).expect(201);
  const { id, url } = upload.body.data;
  patch('media', 'pic', { url, stationId: 'gaza' });
  const query = await select(episode);
  const list = (await agent.get(rundown).query(query).expect(200)).body.items;
  expect(list[0]).toMatchObject({ downloadable: true, kind: 'image', reference: 'pic' });
  const path = '/api/v1/playout/download';
  const selection = { ...query, itemId: list[0].id, reference: 'pic' };
  const audit = () => server.db.listCollection('auditLogs').filter(row => row.d.targetId === id && row.d.actionType === 'STORAGE_FILE_DOWNLOAD');
  await request(server.app).get(path).query(selection).expect(401);
  await agent.get(path).query({ ...selection, url }).expect(400);
  await agent.get(path).query({ ...selection, reference: 'song' }).expect(404);
  await agent.get(path).query({ ...selection, itemId: list[1].id }).expect(404);
  await agent.get(path).query(selection).set('Range', 'bytes=0-5').expect(400);
  expect(audit()).toHaveLength(0);
  const host = await listen(server.app);
  try {
    const { createMadarLink } = await import('../../tools/playout/madar.mjs');
    const link = createMadarLink();
    expect(await link('login', { origin: host.baseUrl, email: 'journalist@akhbar.tv', password: DEMO_PASSWORD })).toEqual({ ok: true });
    expect(await link('catalog', episode)).toMatchObject({ ok: true, items: [{ id: 'e', version: query.version }] });
    expect(await link('rundown', query)).toMatchObject({ ok: true, items: list });
    const download = await link('download', selection);
    expect(download).toMatchObject({ ok: true, mediaType: 'image/png', size: file.length, filename: 'slide.png' });
    if ('body' in download) expect(Buffer.from(await new Response(download.body).arrayBuffer())).toEqual(file);
    expect(await link('logout')).toEqual({ ok: true });
  } finally { await host.close(); }
  expect(audit()).toHaveLength(1);
  patch('media', 'alias', { url, mediaType: 'IMAGE', stationId: 'gaza', rights: { status: 'RESTRICTED' } });
  await agent.get(path).query(selection).expect(404);
  patch('media', 'alias', { rights: { status: 'CLEARED' } });
  patch('media', 'pic', { rights: { status: 'RESTRICTED' } });
  await agent.get(path).query(selection).expect(409);
  expect(audit()).toHaveLength(1);
});

it('rejects replay after story or media changes and rechecks rights at the planned start', async () => {
  const selected = await select();
  patch('bulletinStories', 'story', { clipSeconds: 18 });
  await agent.get(rundown).query(selected).expect(409);
  const latest = await select();
  patch('media', 'vt', { originalName: 'C:\\private\\item.mp4' });
  await agent.get(rundown).query(latest).expect(409);
  const safe = await select();
  expect((await agent.get(rundown).query(safe).expect(200)).text).not.toContain('private');
  for (const change of [
    { rights: { status: 'CLEARED', expiresAt: '2041-08-06T09:00:00Z' } },
    { rights: { status: 'RESTRICTED' } }, { rights: null, videoStatus: 'RAW' },
    { videoStatus: 'READY', privateMessageMedia: { messageId: 'private' } },
    { privateMessageMedia: null, deletedAt: '2026-12-28' },
  ]) {
    patch('media', 'vt', change);
    expect((await agent.get(catalog).query(day).expect(200)).body.items).toEqual([]);
    await agent.get(rundown).query(safe).expect(404);
  }
});

it('reads approved episodes through their own programme and explicit media attachments only', async () => {
  program();
  const query = await select(episode);
  const { body, text } = await agent.get(rundown).query(query).expect(200);
  expect(body.items).toEqual([
    expect.objectContaining({ title: 'مقدمة', reference: 'pic', kind: 'image', duration: 12, mediaName: 'slide.png' }),
    expect.objectContaining({ title: 'مقدمة', reference: 'song', kind: 'audio', duration: 6, mediaName: 'صوت.wav' }),
  ]);
  expect(text).not.toMatch(/secret|سرّي|private|:\/\//);
  expect(body.items[0].id).not.toBe(body.items[1].id);
  patch('episodes', 'e', { status: 'DRAFT' });
  await agent.get(rundown).query(query).expect(404);
  patch('episodes', 'e', { status: 'ON_AIR' });
  patch('programs', 'p', { stationId: 'beirut' });
  expect((await agent.get(catalog).query(episode).expect(200)).body.items).toEqual([]);
});

it('rechecks account, module, record and folder scope for every GET', async () => {
  const query = await select();
  await request(server.app).get(catalog).query(day).expect(401);
  await agent.get(catalog).query({ ...day, stationId: 'gaza' }).expect(400);
  await agent.get(catalog).query({ ...day, date: '2026-02-30' }).expect(400);
  await agent.get(rundown).query({ ...day, id: 'b' }).expect(400);
  for (const permission of ['!media.view', '!rundown.view']) {
    patch('users', userId, { customPermissions: [...permissions.filter(p => p !== permission.slice(1)), permission] });
    await agent.get(catalog).query(day).expect(403);
    await agent.get(rundown).query(query).expect(403);
  }
  patch('users', userId, { customPermissions: permissions });
  patch('mediaFolders', 'f', { stationId: 'beirut' });
  patch('media', 'vt', { folderId: 'f' });
  await agent.get(rundown).query(query).expect(404);
  patch('media', 'vt', { folderId: null });
  patch('bulletins', 'b', { stationId: 'beirut' });
  await agent.get(rundown).query(query).expect(404);
  for (const name of ['media', 'bulletins']) {
    patch('settings', 'singleton', { moduleAccess: {
      [name]: { mode: 'everyone', scopes: [{ stationId: 'gaza', mode: 'disabled' }] },
    } });
    await agent.get(catalog).query(day).expect(403);
  }
});

it.each(['dropbox', 'gdrive'] as const)('serves the stored %s copy through Madar without exposing remote paths or tokens', async target => {
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('no external traffic'); }));
  for (const key of ['DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'GDRIVE_CLIENT_ID',
    'GDRIVE_CLIENT_SECRET', 'GDRIVE_REFRESH_TOKEN']) vi.stubEnv(key, 'synthetic-only');
  vi.stubEnv('GDRIVE_SERVICE_ACCOUNT_JSON', '');
  const provider = target === 'dropbox' ? DropboxClient : DriveClient;
  const remote = vi.spyOn(provider.prototype, 'download').mockImplementation(async () => new Response('test'));
  const file = { id: 'registered', storedName: 'local.mp4', originalName: 'test.mp4', mimeType: 'video/mp4',
    sizeBytes: 4, uploadedBy: userId, createdAt: new Date().toISOString(), localEvicted: true };
  server.db.insertUpload(file);
  server.db.queueCopy(file.id, target, 'DONE', 'private-server-ref');
  patch('media', 'vt', { url: '/api/v1/media/files/' + file.id, stationId: 'gaza' });
  const query = await select();
  const endpoint = '/api/v1/playout/download';
  const params = { ...query, reference: 'vt', itemId: 'story' };
  await agent.get(endpoint).query({ ...params, url: 'https://example.invalid/' }).expect(400);
  expect(remote).not.toHaveBeenCalled();
  const result = await agent.get(endpoint).query(params).expect(200).expect('Content-Type', /video\/mp4/);
  expect(remote).toHaveBeenCalledWith('private-server-ref', undefined);
  expect(JSON.stringify(result.headers)).not.toMatch(/synthetic-only|private-server-ref/);
  expect(result.headers['x-madar-media-size']).toBe('4');
  expect(server.db.listCollection('auditLogs').filter(row => row.d.actionType === 'STORAGE_FILE_DOWNLOAD' &&
    row.d.targetId === file.id)).toHaveLength(1);
  patch('media', 'vt', { departmentId: 'other' });
  await agent.get(endpoint).query(params).expect(404);
  patch('media', 'vt', { departmentId: 'news', stationId: 'beirut' });
  await agent.get(endpoint).query(params).expect(404);
  patch('media', 'vt', { stationId: 'gaza' });
  await agent.get(endpoint).query(params).expect(409);
  patch('users', userId, { customPermissions: ['!media.view', 'rundown.view'] });
  await agent.get(endpoint).query(params).expect(403);
  expect(remote).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});
