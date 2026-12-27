import request from 'supertest';
import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import type { UploadRecord } from '../../src/server/db';

const endpoint = '/api/v1/graphics-studio/drafts/design-media/';
const settings = '/api/v1/graphics-studio/settings';
const studioUrl = 'https://studio.example.org/';
const limit = 20 * 1024 * 1024;
const design = 'media.graphics_design';
const view = 'media.view';
const cleared = { status: 'CLEARED', origin: 'STATION' };

async function fixture(configured = true) {
  const server = await createTestServer({ MADAR_GRAPHICS_STUDIO_DRAFTS: 'true',
    ...(configured && { APP_URL: 'https://news.example.org', MADAR_OGRAF_STUDIO_URL: studioUrl }) });
  const { db, app } = server;
  const editor = await loginAgent(app, 'editor@akhbar.tv');
  const ownerId = (await editor.get('/api/v1/auth/me').expect(200)).body.user.id;
  function grant(...customPermissions: string[]) {
    const account = db.getRow('users', ownerId)!;
    db.writeRow('users', ownerId, { ...account.d, stationId: 'gaza', departmentId: 'news',
      stationScopeIds: ['gaza'], customPermissions }, account.p, null);
  }
  grant(view, design, '!media.upload');
  function add(id: string, changes: object = {}, upload: Partial<UploadRecord> = {}) {
    const file = 'file-' + id;
    db.insertUpload({ id: file, storedName: file + '.png', originalName: 'private-name.png',
      uploadedBy: ownerId, scope: 'media', createdAt: new Date().toISOString(),
      mimeType: 'image/png', sizeBytes: 100, ...upload });
    db.writeRow('media', id, { id, ownerId, stationId: 'gaza', mediaType: 'IMAGE',
      url: '/api/v1/media/files/' + file, rights: cleared, ...changes }, 0, null);
  }
  const get = (id: string) => editor.get(endpoint + id);
  return { ...server, editor, ownerId, grant, add, get };
}

it('rejects design media without a configured Studio origin even with both permissions', async () => {
  const f = await fixture(false);
  try {
    f.add('photo');
    await f.get('photo').expect(403);
  } finally { f.close(); }
});

it('checks both permissions and Studio policy on every request, returning only a readable upload descriptor', async () => {
  const f = await fixture();
  try {
    f.grant(view, design, 'media.upload');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/VscvDQAAAABJRU5ErkJggg==', 'base64');
    const { body: { data: file } } = await f.editor.post('/api/v1/media/upload')
      .set('X-NRCS-Client', 'web').set('X-File-Name', 'studio.png').type('image/png').send(png).expect(201);
    f.db.writeRow('media', 'asset', { id: 'asset', stationId: 'gaza', ownerId: f.ownerId,
      mediaType: 'IMAGE', fileUrl: file.url, rights: cleared }, 0, null);
    await request(f.app).get(endpoint + 'asset').expect(401);
    f.grant(view, design, '!media.upload');
    const result = await f.get('asset').expect(200);
    expect(result.body).toEqual({ id: file.id, size: png.length, mime: 'image/png' });
    expect(result.headers['cache-control']).toContain('no-store');
    const download = await f.editor.get(file.url + '?download=1').expect(200);
    expect(download.body).toEqual(png);
    const saved = f.db.getRow('media', 'asset')!;
    f.db.writeRow('media', saved.id, { ...saved.d, rights: { ...cleared, origin: 'ONE_TIME' } }, saved.p, null);
    await f.get('asset').expect(409);
    f.db.writeRow('media', saved.id, saved.d, saved.p, null);
    f.grant('!' + view, design, 'media.upload');
    await f.get('asset').expect(403);
    f.grant(view, '!' + design, 'media.upload');
    await f.get('asset').expect(403);
    f.grant(view, design, 'work.assigned_only', '!tasks.create_assign', '!cards.manage');
    await f.get('asset').expect(403);
    f.grant(view, design);
    await f.get('asset').expect(200);
    const admin = await loginAgent(f.app, 'admin@akhbar.tv');
    await admin.put(settings).set('X-NRCS-Client', 'web')
      .send({ revision: 0, enabled: false, certificationEnabled: false, studioUrl }).expect(200);
    await f.get('asset').expect(403);
  } finally { f.close(); }
});

it('denies private, missing, off-station, trashed and unrelated uploads without exposing file names', async () => {
  const f = await fixture();
  try {
    f.add('message', { privateMessageMedia: { messageId: 'private', uploadId: 'file-message' } });
    f.add('chat', {}, { scope: 'chat' });
    f.add('legacy', {}, { scope: 'legacy' });
    f.add('foreign', { stationId: 'beirut' });
    f.add('wrong-owner-station', { ownerStationId: 'beirut' });
    f.add('only-owner-station', { stationId: undefined, ownerStationId: 'beirut' });
    f.add('trashed', { trashedAt: new Date().toISOString() });
    f.add('deleted', { deletedAt: new Date().toISOString() });
    f.add('bad-type', {}, { mimeType: 'application/pdf' });
    f.add('video-as-image', {}, { mimeType: 'video/mp4' });
    f.add('external', { url: 'https://media.example.org/external.png' });
    f.add('absent-file', { url: '/api/v1/media/files/missing' });
    const unknown = await f.get('unknown').expect(404);
    for (const id of ['message', 'chat', 'legacy', 'foreign', 'wrong-owner-station', 'only-owner-station', 'trashed', 'deleted',
      'bad-type', 'video-as-image', 'external', 'absent-file']) {
      const result = await f.get(id);
      expect.soft(result.status, id).toBe(404);
      if (result.status === 404) expect(result.body, id).toEqual(unknown.body);
    }
  } finally { f.close(); }
});

it('rejects unclear, restricted, expiring and one-time rights before any broadcast use', async () => {
  const f = await fixture();
  try {
    for (const [index, rights] of [
      { status: 'RESTRICTED' }, { status: 'UNKNOWN' }, { status: 'CLEARED', origin: 'ONE_TIME' },
      { ...cleared, expiresAt: '2000-01-01T00:00:00Z' }, { ...cleared, expiresAt: '2099-01-01T00:00:00Z' },
    ].entries()) {
      const id = 'rights-' + index;
      f.add(id, { rights });
      const result = await f.get(id).expect(409);
      expect(result.body).toEqual({ error: expect.any(String) });
    }
  } finally { f.close(); }
});

it('cannot reuse a restricted upload through a second library entry pointing to the same file', async () => {
  const f = await fixture();
  try {
    f.add('copy');
    await f.get('copy').expect(200);
    for (const rights of [{ status: 'RESTRICTED' }, { ...cleared, origin: 'ONE_TIME' },
      { ...cleared, expiresAt: '2099-01-01T00:00:00Z' }]) {
      f.db.writeRow('media', 'original', { id: 'original', ownerId: f.ownerId, stationId: 'gaza',
        mediaType: 'IMAGE', fileUrl: '/api/v1/media/files/file-copy', rights }, 0, null);
      await f.get('copy').expect(409);
    }
  } finally { f.close(); }
});

it('resolves a missing station from the media owner or upload and fails closed if none is known', async () => {
  const f = await fixture();
  try {
    const foreign = f.db.getRow('users', 'usr-5')!;
    f.db.writeRow('users', foreign.id, { ...foreign.d, stationId: 'beirut' }, foreign.p, null);
    f.add('local-owner', { stationId: undefined });
    f.add('local-uploader', { stationId: undefined, ownerId: undefined });
    f.add('foreign-owner', { stationId: undefined, ownerId: foreign.id });
    f.add('foreign-library-uploader', { stationId: undefined, ownerId: undefined, uploadedById: foreign.id });
    f.add('foreign-uploader', { stationId: undefined, ownerId: undefined }, { uploadedBy: foreign.id });
    f.add('unknown-uploader', { stationId: undefined, ownerId: undefined }, { uploadedBy: 'missing-account' });
    await f.get('local-owner').expect(200);
    await f.get('local-uploader').expect(200);
    await f.get('foreign-owner').expect(404);
    await f.get('foreign-library-uploader').expect(404);
    await f.get('foreign-uploader').expect(404);
    await f.get('unknown-uploader').expect(404);
  } finally { f.close(); }
});

it('uses the stored size and MIME, permitting 20 MiB exactly and refusing empty or oversized media', async () => {
  const f = await fixture();
  try {
    f.add('video', { mediaType: 'VIDEO', sizeBytes: 1 }, { mimeType: 'video/mp4', sizeBytes: limit });
    expect((await f.get('video').expect(200)).body).toEqual({ id: 'file-video', size: limit, mime: 'video/mp4' });
    f.add('photo', {}, { sizeBytes: 10 * 1024 * 1024 });
    f.add('large-photo', {}, { sizeBytes: 10 * 1024 * 1024 + 1 });
    await f.get('photo').expect(200);
    await f.get('large-photo').expect(413);
    f.add('oversize', { sizeBytes: 1 }, { sizeBytes: limit + 1 });
    f.add('empty', {}, { sizeBytes: 0 });
    await f.get('oversize').expect(413);
    await f.get('empty').expect(413);
  } finally { f.close(); }
});
