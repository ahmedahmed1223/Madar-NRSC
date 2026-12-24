import { mp4Fixture, sizedMp4Fixture } from '../uploadFixtures';
import fs from 'fs';
import { request as httpRequest } from 'node:http';
import { createHash, generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestServer, listen, loginAgent } from '../helpers';
import { addressInRanges, parseCidr, safeFileName, storageOf, validateStorage } from '../../src/shared/storage';
import { headerJson, dropboxPath } from '../../src/server/dropbox';
import { openStoredUpload, runStorageSync } from '../../src/server/storage';
import { runRetention } from '../../src/server/retention';
import { uploadsDir } from '../../src/server/uploads';

const H = { 'X-NRCS-Client': 'web' };
const run = promisify(execFile);

/** A small in-memory stand-in for the Dropbox and Google Drive APIs. */
function fakeCloud() {
  const dropbox = new Map<string, Buffer>();
  const dropboxFolders = new Set(['/native-dropbox']);
  const drive = new Map<string, { name: string; parents: string[]; data?: Buffer; folder?: boolean; driveId?: string }>();
  const driveWrites: { authorization: string | undefined; parent: string; name: string }[] = [];
  const sessions = new Map<string, Buffer[]>();
  let nextId = 1;
  let incorrectChecksum = false;
  const digest = (kind: string, data: Buffer) => createHash(kind).update(data).digest();
  const hashForDropbox = (data: Buffer) => {
    const blocks: Buffer[] = [];
    for (let i = 0; i < data.length; i += 4 * 1024 * 1024) blocks.push(digest('sha256', data.subarray(i, i + 4 * 1024 * 1024)));
    return digest('sha256', Buffer.concat(blocks)).toString('hex');
  };
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const serviceEmail = 'media@madar-test.iam.gserviceaccount.com';
  const app = express();
  const raw = express.raw({ type: '*/*', limit: '200mb' });
  const arg = (req: express.Request) => JSON.parse(String(req.get('dropbox-api-arg') || '{}'));
  const entry = (p: string) => ({ '.tag': 'file', id: `id:${p}`, name: path.posix.basename(p), path_display: p, size: dropbox.get(p)!.length, content_hash: incorrectChecksum ? '0'.repeat(64) : hashForDropbox(dropbox.get(p)!), server_modified: '2026-11-19T10:00:00Z' });

  app.post('/oauth2/token', express.urlencoded({ extended: false }), (req, res) => {
    if (req.body.grant_type === 'urn:ietf:params:oauth:grant-type:jwt-bearer') {
      const [header, payload, signature] = String(req.body.assertion).split('.');
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
      if (!verify('sha256', Buffer.from(header + '.' + payload), key.publicKey, Buffer.from(signature, 'base64url')) ||
          claims.iss !== serviceEmail || claims.aud !== base + '/oauth2/token' ||
          claims.scope !== 'https://www.googleapis.com/auth/drive' || claims.exp <= Math.floor(Date.now() / 1000)) {
        return res.status(400).json({ error: 'invalid_grant' });
      }
      return res.json({ access_token: 'service-token', expires_in: 3600 });
    }
    if (req.body.grant_type === 'authorization_code') {
      if (req.body.client_secret === 'incorrect-secret') return res.status(401).json({ error: 'invalid_client', error_description: 'private tenant detail' });
      if (req.body.code === 'no-offline-token') return res.json({ access_token: 'short-lived' });
      if (req.body.code === 'unavailable') return res.status(503).json({});
      if (req.body.code === 'network-interrupted') return req.socket.destroy();
      if (req.body.code !== 'good-code') return res.status(400).json({ error: 'invalid_grant' });
      return res.json({ access_token: 'at', refresh_token: 'rt', expires_in: 14400 });
    }
    if (req.body.client_secret === 'incorrect-secret') return res.status(401).json({ error: 'invalid_client' });
    if (req.body.refresh_token === 'provider-down') return res.status(503).end();
    if (['native-drive-first', 'native-drive-second', 'native-drive-renew'].includes(req.body.refresh_token)) {
      return res.json({ access_token: req.body.refresh_token, expires_in: 3600 });
    }
    if (!['rt', 'g-rt', 'existing-private-refresh-token'].includes(req.body.refresh_token)) return res.status(400).json({ error: 'invalid_grant' });
    if (req.body.scope === 'files.content.write' && req.body.client_id === 'read-only') {
      return res.status(400).json({ error: 'invalid_scope', error_description: 'private provider detail' });
    }
    res.json({ access_token: 'at', expires_in: 14400 });
  });
  app.post('/2/users/get_current_account', (_req, res) => res.json({ name: { display_name: 'غرفة الأخبار' }, email: 'desk@example.com', account_id: 'fake-dropbox-main' }));
  app.post('/2/files/upload', raw, (req, res) => {
    const a = arg(req);
    expect(a.content_hash).toBe(hashForDropbox(req.body));
    let p = a.path;
    if (a.autorename === false && dropbox.has(p)) return res.status(409).json({ error_summary: 'path/conflict/file/...' });
    for (let i = 2; dropbox.has(p); i++) p = a.path.replace(/(\.[^.]*)?$/, ` (${i})$1`);
    dropbox.set(p, req.body);
    res.json(entry(p));
  });
  app.post('/2/files/upload_session/start', raw, (req, res) => {
    expect(arg(req).content_hash).toBe(hashForDropbox(req.body));
    const id = `s${nextId++}`;
    sessions.set(id, [req.body]);
    res.json({ session_id: id });
  });
  app.post('/2/files/upload_session/append_v2', raw, (req, res) => {
    const a = arg(req);
    expect(a.content_hash).toBe(hashForDropbox(req.body));
    const parts = sessions.get(a.cursor.session_id)!;
    expect(Buffer.concat(parts).length).toBe(a.cursor.offset);
    parts.push(req.body);
    res.json(null);
  });
  app.post('/2/files/upload_session/finish', raw, (req, res) => {
    const a = arg(req);
    expect(a.content_hash).toBe(hashForDropbox(req.body));
    const parts = sessions.get(a.cursor.session_id)!;
    expect(Buffer.concat(parts).length).toBe(a.cursor.offset);
    parts.push(req.body);
    dropbox.set(a.commit.path, Buffer.concat(parts));
    res.json(entry(a.commit.path));
  });
  app.post('/2/files/get_thumbnail_v2', (req, res) => {
    const { resource, format, size } = arg(req);
    if (resource?.['.tag'] !== 'path' || format !== 'jpeg' || size !== 'w256h256' || !dropbox.has(resource.path))
      return res.status(409).json({ error_summary: 'path/not_found/' });
    res.type('image/jpeg').send(Buffer.from('ffd8ffeeffd9', 'hex'));
  });
  app.post('/2/files/download', (req, res) => {
    const data = dropbox.get(arg(req).path);
    if (!data) return res.status(409).json({ error_summary: 'path/not_found/' });
    const range = /bytes=(\d+)-(\d*)/.exec(String(req.get('range') || ''));
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Number(range[2]) : data.length - 1;
      res.status(206).set('content-range', `bytes ${start}-${end}/${data.length}`).send(data.subarray(start, end + 1));
    } else res.send(data);
  });
  app.post('/2/files/search_v2', express.json(), (req, res) => {
    const q = String(req.body.query).toLowerCase();
    res.json({ matches: [...dropbox.keys()].filter((p) => p.toLowerCase().includes(q)).map((p) => ({ metadata: { metadata: entry(p) } })) });
  });
  app.post('/2/files/list_folder', express.json(), (req, res) => {
    const dir = String(req.body.path).toLowerCase();
    if (dir === '/missing') return res.status(409).json({ error_summary: 'path/not_found/...' });
    if (dir === '/مدار-المكتبة/النشرات') return res.json({ entries: [], has_more: true, cursor: dir });
    const folders = [...dropboxFolders].filter(p => path.posix.dirname(p).toLowerCase() === dir)
      .map(p => ({ '.tag': 'folder', name: path.posix.basename(p), path_display: p, id: 'id:' + p }));
    res.json({ entries: [...folders, ...[...dropbox.keys()].filter((p) => path.posix.dirname(p).toLowerCase() === dir).map(entry)] });
  });

  app.post('/2/files/list_folder/continue', express.json(), (req, res) => {
    const entries = [...dropbox.keys()].filter(p => path.posix.dirname(p).toLowerCase() === req.body.cursor).map(entry);
    res.json({ entries, has_more: false });
  });
  app.post('/2/files/get_metadata', express.json(), (req, res) => {
    const folder = String(req.body.path);
    if (dropboxFolders.has(folder)) return res.json({ '.tag': 'folder', id: `id:${folder}`, path_display: folder });
    const key = [...dropbox.keys()].find(p => p.toLowerCase() === String(req.body.path).toLowerCase());
    if (!key) return res.status(409).json({ error_summary: 'path/not_found/...' });
    res.json(entry(key));
  });
  app.post('/2/files/create_folder_v2', express.json(), (req, res) => {
    const folder = String(req.body.path);
    if (!dropboxFolders.has(path.posix.dirname(folder))) return res.status(409).json({ error_summary: 'path/not_found/' });
    if (dropboxFolders.has(folder)) return res.status(409).json({ error_summary: 'path/conflict/folder/' });
    dropboxFolders.add(folder);
    res.json({});
  });

  // Google Drive
  app.get('/drive/v3/about', (req, res) => {
    const id = req.get('authorization') === 'Bearer native-drive-second' ? 'drive-user-two' : 'drive-user-one';
    res.json({ user: { displayName: 'أرشيف المحطة', permissionId: id } });
  });
  app.get('/drive/v3/files', (req, res) => {
    const q = String(req.query.q || '');
    const name = /name = '([^']*)'/.exec(q)?.[1];
    const parent = /'([^']*)' in parents/.exec(q)?.[1];
    const contains = /name contains '([^']*)'/.exec(q)?.[1];
    if (contains === 'service' && req.query.corpora === 'drive') {
      return res.status(403).json({ error: { message: 'Limited folder grant', errors: [{ reason: 'teamDriveMembershipRequired' }] } });
    }
    const files = [...drive.entries()]
      .filter(([, f]) => (!req.query.driveId || f.driveId === req.query.driveId) && (!name || f.name === name) && (!parent || f.parents.includes(parent)) && (!contains || f.name.includes(contains)) && (!q.includes("!= 'application/vnd.google-apps.folder'") || !f.folder))
      .map(([id, f]) => ({ id, name: f.name, size: f.data ? String(f.data.length) : undefined, parents: f.parents, driveId: f.driveId, mimeType: f.folder ? 'application/vnd.google-apps.folder' : 'video/mp4' }));
    if (contains === 'service' && !req.query.pageToken) {
      return res.json({ files: files.filter(file => file.id === 'outside-video'), nextPageToken: 'inside' });
    }
    res.json({ files: files.map(file => String(req.query.fields).includes('version') ? {
      ...file, version: digest('sha256', drive.get(file.id)?.data || Buffer.alloc(0)).toString('hex'),
    } : file) });
  });
  app.patch('/drive/v3/files/:id', express.json(), (req, res) => {
    if (req.body.trashed === true) drive.delete(req.params.id);
    res.json({});
  });
  app.post('/drive/v3/files', express.json(), (req, res) => {
    const id = `fold${nextId++}`;
    driveWrites.push({ authorization: req.get('authorization'), parent: req.body.parents[0], name: req.body.name });
    drive.set(id, { name: req.body.name, parents: req.body.parents, folder: true });
    res.json({ id });
  });
  app.get('/drive/v3/files/:id', (req, res) => {
    const f = drive.get(req.params.id);
    if (!f || (req.params.id === 'legacy-video' && req.get('authorization') === 'Bearer service-token')) {
      return res.status(404).json({ error: { message: 'File not found' } });
    }
    if (req.query.alt === 'media') return res.send(f.data);
    if (req.query.fields === 'thumbnailLink,trashed') return res.json({ thumbnailLink: 'https://untrusted.example/item' });
    res.json({ id: req.params.id, name: f.name, size: String(f.data?.length || 0), parents: f.parents, driveId: f.driveId, capabilities: { canAddChildren: !!f.folder }, mimeType: f.folder ? 'application/vnd.google-apps.folder' : 'video/mp4' });
  });
  app.post('/upload/drive/v3/files', express.json(), (req, res) => {
    expect(String(req.query.fields).split(',')).toContain('md5Checksum');
    const id = `file${nextId++}`;
    driveWrites.push({ authorization: req.get('authorization'), parent: req.body.parents[0], name: req.body.name });
    drive.set(id, { name: req.body.name, parents: req.body.parents, data: Buffer.alloc(0) });
    res.set('location', `${base}/upload/session/${id}`).json({});
  });
  app.put('/upload/session/:id', raw, (req, res) => {
    const f = drive.get(req.params.id)!;
    const [, start, end, total] = /bytes (\d+)-(\d+)\/(\d+)/.exec(String(req.get('content-range')))!.map(Number) as number[];
    expect(start).toBe(f.data!.length);
    f.data = Buffer.concat([f.data!, req.body]);
    if (end + 1 < total) return res.status(308).set('range', `bytes=0-${end}`).end();
    res.json({ id: req.params.id, name: f.name, size: String(f.data.length), md5Checksum: incorrectChecksum ? '0'.repeat(32) : digest('md5', f.data).toString('hex'), mimeType: 'video/mp4' });
  });
  let base = '';
  return { app, dropbox, dropboxFolders, drive, driveWrites, setIncorrectChecksum: (value: boolean) => { incorrectChecksum = value; }, serviceEmail, serviceJson: JSON.stringify({
    type: 'service_account', client_email: serviceEmail, private_key: key.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    token_uri: 'https://example.invalid/never-use-the-credential-file-token-url',
  }), setBase: (b: string) => (base = b) };
}

let server: Awaited<ReturnType<typeof createTestServer>>;
let cloud: ReturnType<typeof fakeCloud>;
let cloudServer: { baseUrl: string; close: () => Promise<void> };
const shareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'madar-share-'));

async function saveSettings(agent: any, patch: (s: any) => any) {
  const data = await agent.get('/api/v1/data');
  const row = data.body.collections.settings[0];
  const res = await agent.post('/api/v1/data/sync').set(H).send({ ops: [{ c: 'settings', op: 'upsert', id: row.id, d: patch(row.d), baseV: row.v }] });
  expect(res.body.results[0].ok).toBe(true);
}

async function uploadToLibrary(agent: any, name: string, body: Buffer, extra: Record<string, string> = {}) {
  const up = await agent.post('/api/v1/media/upload').set(H).set(extra).set('Content-Type', 'video/mp4').set('X-File-Name', encodeURIComponent(name)).send(body);
  expect(up.status).toBe(201);
  const { id, url } = up.body.data;
  // Only files something points to are copied: attach it to a library item.
  const res = await agent.post('/api/v1/data/sync').set(H).send({ ops: [{ c: 'media', op: 'upsert', id: `med-${id}`, d: { id: `med-${id}`, fileName: name, url, mediaType: 'VIDEO', tags: [] } }] });
  expect(res.body.results[0].ok).toBe(true);
  return id as string;
}

beforeAll(async () => {
  cloud = fakeCloud();
  cloudServer = await listen(cloud.app as any);
  cloud.setBase(cloudServer.baseUrl);
  Object.assign(process.env, {
    DROPBOX_API_URL: cloudServer.baseUrl,
    DROPBOX_CONTENT_URL: cloudServer.baseUrl,
    GDRIVE_OAUTH_URL: `${cloudServer.baseUrl}/oauth2`,
    GDRIVE_API_URL: `${cloudServer.baseUrl}/drive/v3`,
    GDRIVE_UPLOAD_URL: `${cloudServer.baseUrl}/upload/drive/v3`,
  });
  server = await createTestServer({ STORAGE_SYNC_SECONDS: '0', STORED_SECRETS_KEY: '6a'.repeat(32) });
});

afterAll(async () => {
  server.close();
  await cloudServer.close();
  fs.rmSync(shareDir, { recursive: true, force: true });
  delete process.env.SHARE_DIRECTORY;
});

describe('storage helpers', () => {
  it('matches local network ranges for IPv4, mapped IPv4 and IPv6', () => {
    const ranges = ['10.0.0.0/8', '192.168.1.0/24', 'fc00::/7', '::1/128'];
    expect(addressInRanges('10.20.30.40', ranges)).toBe(true);
    expect(addressInRanges('::ffff:192.168.1.9', ranges)).toBe(true);
    expect(addressInRanges('192.168.2.9', ranges)).toBe(false);
    expect(addressInRanges('fd12:3456::1', ranges)).toBe(true);
    expect(addressInRanges('::1', ranges)).toBe(true);
    expect(addressInRanges('2001:db8::1', ranges)).toBe(false);
    expect(addressInRanges('8.8.8.8', ranges)).toBe(false);
    expect(parseCidr('300.1.1.1/8')).toBeNull();
    expect(parseCidr('10.0.0.0/33')).toBeNull();
  });

  it('keeps Arabic names and refuses names a share cannot hold', () => {
    expect(safeFileName('تقرير: غزة/الشمال?.mp4')).toBe('تقرير_ غزة_الشمال_.mp4');
    expect(safeFileName('CON')).toBe('file');
    expect(dropboxPath('/مدار/', '2026/11-19', '../x.mp4')).toBe('/مدار/2026/11-19/x.mp4');
    expect(headerJson({ path: '/مدار' })).toBe('{"path":"/\\u0645\\u062f\\u0627\\u0631"}');
  });

  it('validates storage settings', () => {
    expect(storageOf(undefined)).toMatchObject({ primaryMedia: 'local', primaryBackups: 'local' });
    expect(validateStorage({ primaryMedia: 'nas', primaryBackups: 'dropbox' })).toBeNull();
    expect(validateStorage({ primaryBackups: 'unsupported' })).toMatch(/وجهة التخزين/);
    expect(storageOf({ storage: { primaryBackups: 'none', scheduledBackups: true } })).toMatchObject({ primaryMedia: 'local', primaryBackups: 'none', scheduledBackups: false });
    expect(validateStorage({ primaryBackups: 'none', scheduledBackups: true })).toBeNull();
    expect(validateStorage({ primaryMedia: 'none' })).toMatch(/وجهة التخزين/);
    expect(validateStorage({ share: { enabled: true, displayPath: '\\\\srv\\news', localNetworks: ['nope'], copyByDefault: true } })).toMatch(/نطاق/);
    expect(validateStorage({ dropbox: { enabled: true, rootPath: '/a/../b' } })).toMatch(/Dropbox/);
    expect(validateStorage({ keepLocalCopy: false, gdrive: { enabled: true, rootName: 'مدار', rootFolderId: '' } })).toBeNull();
  });
});

describe('media trash', () => {
  it('hides managed files while trashed and restores the same bytes through the central trash', async () => {
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const bytes = mp4Fixture('recoverable local clip');
    const uploadId = await uploadToLibrary(editor, 'لقطة مستعادة.mp4', bytes);
    const id = `med-${uploadId}`;
    const entry = server.db.getRow('media', id)!;
    const file = `/api/v1/media/files/${uploadId}`;
    const locations = `/api/v1/storage/locations/${uploadId}`;
    const trashed = await editor.post('/api/v1/data/sync').set(H).send({ ops: [{ c: 'media', id, op: 'upsert', baseV: entry.v, d: { ...entry.d, deletedAt: '2000-01-01T00:00:00.000Z' } }] });
    expect(trashed.body.results[0].ok).toBe(true);
    const deleted = server.db.getRow('media', id)!;
    expect(Date.parse(deleted.d.deletedAt)).toBeGreaterThan(Date.now() - 5000);
    expect((await editor.get(file)).status).toBe(404);
    expect((await editor.get(locations)).status).toBe(404);
    expect((await editor.get(`/api/v1/chat/files/${uploadId}`)).status).toBe(404);
    expect(server.db.getUpload(uploadId)).not.toBeNull();
    expect(server.db.findOrphanUploads(0).map(row => row.id)).not.toContain(uploadId);

    const list = await admin.get('/api/v1/trash').query({ collection: 'media' });
    expect(list.body.data.items).toContainEqual(expect.objectContaining({ id, title: 'لقطة مستعادة.mp4' }));
    const bypass = await editor.post('/api/v1/data/sync').set(H).send({ ops: [{ c: 'media', id, op: 'upsert', baseV: deleted.v, d: { ...deleted.d, deletedAt: null } }] });
    expect(bypass.body.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    const alias = await editor.post('/api/v1/data/sync').set(H).send({ ops: [{ c: 'media', id: `${id}-alias`, op: 'upsert', d: entry.d }] });
    expect(alias.body.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });

    const restored = await editor.post(`/api/v1/trash/media/${id}/restore`).set(H).send({ baseV: deleted.v });
    expect(restored.status).toBe(200);
    expect(server.db.getRow('media', id)?.d).toMatchObject({ ...entry.d, deletedAt: null });
    const result = await editor.get(file).set('Range', 'bytes=0-10');
    expect(result.status).toBe(206);
    expect(result.headers['content-range']).toBe(`bytes 0-10/${bytes.length}`);
    expect((await editor.get(locations)).body.data.local).toBe(true);
    const inventory = () => editor.post('/api/v1/storage/copies').set(H).send({ ids: [uploadId, 'unavailable-upload'], inventory: true });
    const restoredInventory = (await inventory()).body.locations;
    expect(restoredInventory[uploadId]).toMatchObject({ local: true });
    expect(restoredInventory).not.toHaveProperty('unavailable-upload');

    const active = server.db.getRow('media', id)!;
    const deletedAgain = await editor.post('/api/v1/data/sync').set(H).send({ ops: [{ c: 'media', id, op: 'upsert', baseV: active.v, d: { ...active.d, deletedAt: new Date().toISOString() } }] });
    expect(deletedAgain.body.results[0].ok).toBe(true);
    const localFile = path.join(uploadsDir(server.config.dataDir), server.db.getUpload(uploadId)!.storedName);
    expect(fs.existsSync(localFile)).toBe(true);
    runRetention(server.db, server.config.dataDir, { trashDays: 1, notificationDays: 0, logDays: 0, auditLogDays: 0 }, Date.now() + 2 * 86_400_000);
    expect(server.db.getUpload(uploadId)).toBeNull();
    await expect.poll(() => fs.existsSync(localFile)).toBe(false);
  });

  it('keeps a retained media alias readable when a different row for its upload is permanently deleted', async () => {
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const uploadId = await uploadToLibrary(editor, 'لقطة مشتركة.mp4', mp4Fixture('shared file'));
    const id = `med-${uploadId}`;
    const row = server.db.getRow('media', id)!;
    const alias = { ...row.d, id: `${id}-alias`, url: `${row.d.url}?v=1` };
    const saved = await editor.post('/api/v1/data/sync').set(H).send({ ops: [{ c: 'media', id: alias.id, op: 'upsert', d: alias }] });
    expect(saved.body.results[0].ok).toBe(true);

    const purged = await editor.post('/api/v1/data/sync').set(H).send({ ops: [{ c: 'media', id, op: 'delete', baseV: row.v }] });
    expect(purged.body.results[0].ok).toBe(true);
    expect(server.db.getRow('media', id)).toBeNull();
    expect((await editor.get(`/api/v1/media/files/${uploadId}`)).status).toBe(200);
  });
});

describe('Dropbox', () => {
  it('verifies saved credentials, root and grants without changing Dropbox files', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const check = (agent: typeof admin, check: 'connection' | 'permissions') => agent.post('/api/v1/storage/dropbox/verify').set(H).send({ check });
    expect((await check(editor, 'connection')).status).toBe(403);
    expect((await check(admin, 'connection')).body.data).toMatchObject({ credentials: 'not_configured' });

    const creds = (appKey: string, refreshToken = 'rt') => server.db.setMeta('storage.dropbox.credentials', JSON.stringify({ creds: { appKey, appSecret: 'private-app-secret', refreshToken } }));
    const original = [...cloud.dropbox.entries()];
    try {
      // Both checks work before mirroring is enabled.
      creds('full-access');
      const connection = await check(admin, 'connection');
      expect(connection.status).toBe(200);
      expect(connection.body.data).toMatchObject({ root: '/مدار', credentials: 'verified', folder: 'verified' });
      expect((await check(admin, 'permissions')).body.data).toMatchObject({ credentials: 'verified', read: 'verified', write: 'verified' });

      creds('read-only');
      const permissions = await check(admin, 'permissions');
      expect(permissions.body.data).toMatchObject({ credentials: 'verified', read: 'verified', write: 'missing_scope' });
      expect(permissions.text).not.toContain('private provider detail');
      expect(permissions.text).not.toContain('private-app-secret');

      await saveSettings(admin, (s) => ({ ...s, storage: { dropbox: { enabled: false, rootPath: '/missing' } } }));
      expect((await check(admin, 'connection')).body.data).toMatchObject({ root: '/missing', credentials: 'verified', folder: 'folder_missing' });

      creds('full-access', 'expired');
      expect((await check(admin, 'connection')).body.data).toMatchObject({ credentials: 'invalid_credentials' });
      expect([...cloud.dropbox.entries()]).toEqual(original);
    } finally {
      server.db.setMeta('storage.dropbox.credentials', '');
      await saveSettings(admin, (s) => ({ ...s, storage: undefined }));
    }
  });

  it('reports local and remote locations only for accessible library files', async () => {
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const id = await uploadToLibrary(editor, 'نسخة الخادم.mp4', mp4Fixture('server copy'));
    const location = (id: string) => `/api/v1/storage/locations/${id}`;
    const result = await editor.get(location(id));
    expect(result.status).toBe(200);
    expect(result.body.data).toEqual({ local: true, copies: [], primary: { provider: 'local' } });
    expect((await editor.get(location('does-not-exist'))).status).toBe(404);

    const record = server.db.getUpload(id)!;
    server.db.insertUpload({ ...record, id: 'location-chat-only', scope: 'chat' });
    server.db.insertUpload({ ...record, id: 'location-unowned-legacy', scope: 'legacy', uploadedBy: 'other-user' });
    expect((await editor.get(location('location-chat-only'))).status).toBe(404);
    expect((await editor.get(location('location-unowned-legacy'))).status).toBe(404);
  });

  it('explains Dropbox code, app credential, offline grant and connectivity failures before saving', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const bad = await admin.post('/api/v1/storage/dropbox/connect').set(H).send({ appKey: 'abcde12345', appSecret: 's', code: 'wrong' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/رمز جديد/);
    const connect = (appSecret: string, code: string) => admin.post('/api/v1/storage/dropbox/connect').set(H).send({ appKey: 'abcde12345', appSecret, code });
    const wrongSecret = await connect('incorrect-secret', 'good-code').expect(400);
    expect(wrongSecret.body.error).toMatch(/App secret/);
    expect(JSON.stringify(wrongSecret.body)).not.toContain('private tenant detail');
    expect((await connect('s', 'no-offline-token').expect(400)).body.error).toMatch(/التفويض الدائم/);
    expect((await connect('s', 'unavailable').expect(503)).body.error).toMatch(/لاحقاً/);
    expect((await connect('s', 'network-interrupted').expect(503)).body.error).toMatch(/اتصال الخادم/);
    expect((await admin.get('/api/v1/storage/status')).body.data.dropbox.connected).toBe(false);
  });

  it('only saves a verified existing refresh token, preserves a working connection and never returns its secrets', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const url = '/api/v1/storage/dropbox/connect';
    const keys = { appKey: 'abcde12345', appSecret: 'workstation-secret' };
    const refreshToken = 'existing-private-refresh-token';
    await editor.post(url).set(H).send({ ...keys, refreshToken }).expect(403);
    await admin.post(url).set(H).send({ ...keys, refreshToken, code: 'good-code' }).expect(400);
    const bad = await admin.post(url).set(H).send({ ...keys, refreshToken: 'revoked' }).expect(400);
    expect(bad.body.error).toMatch(/Refresh token/);
    const wrongClient = await admin.post(url).set(H).send({ ...keys, appSecret: 'incorrect-secret', refreshToken }).expect(400);
    expect(wrongClient.body.error).toMatch(/App secret/);
    expect((await admin.get('/api/v1/storage/status')).body.data.dropbox.connected).toBe(false);
    const saved = await admin.post(url).set(H).send({ ...keys, refreshToken }).expect(200);
    expect(saved.body.data.dropbox.connected).toBe(true);
    const original = server.db.getMeta('storage.dropbox.credentials');
    await admin.post(url).set(H).send({ ...keys, refreshToken: 'provider-down' }).expect(503);
    expect(server.db.getMeta('storage.dropbox.credentials')).toBe(original);
    for (const response of [saved, await admin.get('/api/v1/storage/status'), await admin.get('/api/v1/data')]) {
      expect(response.text).not.toContain(refreshToken);
      expect(response.text).not.toContain(keys.appSecret);
    }
    await admin.post('/api/v1/storage/dropbox/disconnect').set(H).send({}).expect(200);
  });

  it('saves Dropbox authorization before the configured media folder is created', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    await saveSettings(admin, s => ({ ...s, storage: { dropbox: { enabled: false, rootPath: '/missing' } } }));
    try {
      const connected = await admin.post('/api/v1/storage/dropbox/connect').set(H).send({ appKey: 'samplekey', appSecret: 's', refreshToken: 'rt' }).expect(200);
      expect(connected.body.data.dropbox).toMatchObject({ connected: true, folderNeedsSetup: true });
      const check = await admin.post('/api/v1/storage/dropbox/verify').set(H).send({ check: 'connection' }).expect(200);
      expect(check.body.data).toMatchObject({ credentials: 'verified', folder: 'folder_missing' });
    } finally {
      await admin.post('/api/v1/storage/dropbox/disconnect').set(H).send({}).expect(200);
      await saveSettings(admin, s => ({ ...s, storage: undefined }));
    }
  });

  it('connects with a code, copies attached uploads, frees the server copy and still serves the file', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const ok = await admin.post('/api/v1/storage/dropbox/connect').set(H).send({ appKey: 'abcde12345', appSecret: 's', code: 'good-code' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.dropbox).toMatchObject({ connected: true, account: 'غرفة الأخبار' });
    // The keys never reach the synced settings.
    expect(JSON.stringify((await admin.get('/api/v1/data')).body)).not.toContain('"rt"');

    await saveSettings(admin, (s) => ({ ...s, storage: { keepLocalCopy: false, dropbox: { enabled: true, rootPath: '/مدار' } } }));
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const small = mp4Fixture('small clip');
    const big = sizedMp4Fixture(17 * 1024 * 1024 + 123, 7);
    const smallId = await uploadToLibrary(editor, 'لقطة قصيرة.mp4', small);
    const bigId = await uploadToLibrary(editor, 'تقرير طويل.mp4', big);
    // An upload nobody attached is never sent anywhere.
    await editor.post('/api/v1/media/upload').set(H).set('Content-Type', 'video/mp4').set('X-File-Name', 'orphan.mp4').send(mp4Fixture('x'));

    expect(await runStorageSync(server.db, server.config)).toBe(2);
    const paths = [...cloud.dropbox.keys()];
    expect(paths).toHaveLength(2);
    expect(paths.every((p) => /^\/مدار\/(?:[^/]+\/)?\d{4}\/\d{2}\/\d{2}\//.test(p))).toBe(true);
    expect(cloud.dropbox.get(paths.find((p) => p.includes('تقرير'))!)!.equals(big)).toBe(true);

    const copies = await editor.post('/api/v1/storage/copies').set(H).send({ ids: [smallId, bigId] });
    expect(copies.body.data[smallId][0]).toMatchObject({ target: 'dropbox', state: 'DONE' });
    // keepLocalCopy is off: the server's copy is gone, yet the file still opens (and seeks).
    await new Promise((r) => setTimeout(r, 50));
    expect(server.db.getUpload(smallId)!.localEvicted).toBe(true);
    expect((await editor.get(`/api/v1/storage/locations/${smallId}`)).body.data).toMatchObject({ local: false, copies: [{ target: 'dropbox', state: 'DONE' }] });
    const file = await editor.get(`/api/v1/media/files/${smallId}`).buffer(true).parse((res, cb) => { const parts: Buffer[] = []; res.on('data', (c: Buffer) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); });
    expect(file.status).toBe(200);
    expect(Buffer.from(file.body)).toEqual(small);
    const part = await editor.get(`/api/v1/media/files/${smallId}`).set('Range', 'bytes=0-4');
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toBe('bytes 0-4/' + small.length);
  });

  it('searches the station folder and brings a file in without copying it', async () => {
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const found = await editor.get('/api/v1/storage/dropbox/search').query({ q: 'لقطة' });
    expect(found.status).toBe(200);
    expect(found.body.data[0]).toMatchObject({ name: 'لقطة قصيرة.mp4', supported: true });
    const outside = await editor.post('/api/v1/storage/dropbox/import').set(H).send({ ref: '/other/file.mp4' });
    expect(outside.status).toBe(403);
    const imported = await editor.post('/api/v1/storage/dropbox/import').set(H).send({ ref: found.body.data[0].ref });
    expect(imported.status).toBe(201);
    expect((await editor.get(`/api/v1/storage/locations/${imported.body.data.id}`)).body.data).toMatchObject({ local: false, copies: [{ target: 'dropbox', state: 'DONE' }] });
    const file = await editor.get(imported.body.data.url);
    expect(file.status).toBe(200);
    const viewer = await loginAgent(server.app, 'trainee@akhbar.tv');
    expect((await viewer.post('/api/v1/storage/dropbox/import').set(H).send({ ref: found.body.data[0].ref })).status).toBe(403);

    const { id: uploadId, url } = imported.body.data;
    const id = `med-${uploadId}`;
    const added = await editor.post('/api/v1/data/sync').set(H).send({ ops: [{ c: 'media', id, op: 'upsert', d: { url, fileName: 'ملف خارجي.mp4', mediaType: 'VIDEO', tags: [] } }] });
    expect(added.body.results[0].ok).toBe(true);
    const record = server.db.getRow('media', id)!;
    const moved = await editor.post('/api/v1/data/sync').set(H).send({ ops: [{ c: 'media', id, op: 'upsert', baseV: record.v, d: { ...record.d, deletedAt: new Date().toISOString() } }] });
    expect(moved.body.results[0].ok).toBe(true);
    expect((await editor.get(url)).status).toBe(404);
    runRetention(server.db, server.config.dataDir, { trashDays: 1, notificationDays: 0, logDays: 0, auditLogDays: 0 }, Date.now() + 2 * 86_400_000);
    expect(server.db.getUpload(uploadId)).toBeNull();
    expect(server.db.copiesOf(uploadId)).toHaveLength(0);
    expect(cloud.dropbox.get(found.body.data[0].ref)).toEqual(mp4Fixture('small clip'));
  });
});

it('browses nested Dropbox folders, hides sibling roots, and respects server-only selection', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const previous = (await admin.get('/api/v1/data')).body.collections.settings[0].d.storage;
  const root = '/مدار-المكتبة';
  const nested = root + '/النشرات';
  const within = nested + '/نشرة-الصباح.mp4';
  const outside = root + '-خارجي/نشرة-الصباح.mp4';
  await admin.post('/api/v1/storage/dropbox/connect').set(H)
    .send({ appKey: 'abcde12345', appSecret: 's', code: 'good-code' }).expect(200);
  await saveSettings(admin, s => ({ ...s, storage: { ...s.storage, keepLocalCopy: true, dropbox: { enabled: false, rootPath: root } } }));
  cloud.dropbox.set(within, Buffer.from('news clip'));
  cloud.dropbox.set(outside, Buffer.from('outside configured Dropbox folder'));
  try {
    const list = await admin.get('/api/v1/storage/dropbox/list').query({ at: nested }).expect(200);
    expect(list.body.data).toMatchObject({ at: nested, items: [expect.objectContaining({ ref: within })] });
    await admin.get('/api/v1/storage/dropbox/list').query({ at: root + '-خارجي' }).expect(403);
    const search = await admin.get('/api/v1/storage/dropbox/search').query({ q: 'نشرة-الصباح' }).expect(200);
    expect(search.body.data.map((value: { ref: string }) => value.ref)).toEqual([within]);
    await admin.post('/api/v1/storage/dropbox/import').set(H).send({ ref: within }).expect(201);
    await admin.post('/api/v1/storage/dropbox/import').set(H).send({ ref: outside }).expect(403);
    await admin.post('/api/v1/storage/dropbox/import').set(H).send({ ref: nested + '/مفقود.mp4' }).expect(404);
    await saveSettings(admin, s => ({ ...s, storage: { ...s.storage, dropbox: { enabled: true, rootPath: root } } }));
    const uploadId = await uploadToLibrary(admin, 'نسخة-الخادم.mp4', mp4Fixture('server only'), { 'X-Storage-Cloud-Targets': 'none' });
    const metadata = await admin.post('/api/v1/storage/copies').set(H).send({ ids: [uploadId], inventory: true }).expect(200);
    expect(metadata.body.locations[uploadId]).toEqual({ local: true, copies: [], primary: { provider: 'local' } });
  } finally {
    cloud.dropbox.delete(within);
    cloud.dropbox.delete(outside);
    await saveSettings(admin, s => ({ ...s, storage: previous }));
  }
});

describe('Google Drive', () => {
  it('connects by signed service identity and limits the library to its configured folder', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    cloud.drive.set('legacy-video', { name: 'legacy.mp4', data: Buffer.from('historical'), parents: ['otherDrive'] });
    server.db.setMeta('storage.gdrive.credentials', JSON.stringify({ creds: { clientId: 'legacy', clientSecret: 's', refreshToken: 'g-rt' } }));
    const historical = await editor.post('/api/v1/storage/gdrive/import').set(H).send({ ref: 'legacy-video' });
    expect(historical.status).toBe(201);
    vi.stubEnv('GDRIVE_SERVICE_ACCOUNT_JSON', cloud.serviceJson);
    try {
      cloud.drive.set('folder-media', { name: 'Media', folder: true, parents: ['drive-news'], driveId: 'drive-news' });
      cloud.drive.set('folder-raw', { name: 'Raw', folder: true, parents: ['folder-media'], driveId: 'drive-news' });
      cloud.drive.set('scoped-video', { name: 'service-clip.mp4', data: Buffer.from('video'), parents: ['folder-raw'], driveId: 'drive-news' });
      cloud.drive.set('outside-video', { name: 'service-outside.mp4', data: Buffer.from('hidden'), parents: ['drive-news'], driveId: 'drive-news' });
      const checked = await admin.post('/api/v1/storage/gdrive/verify').set(H).send({ folderId: 'folder-media' });
      expect(checked.status).toBe(200);
      expect(checked.body.data).toMatchObject({ account: cloud.serviceEmail, canAddChildren: true });
      expect(checked.text).not.toMatch(/PRIVATE KEY|service-token/);
      const redirect = await admin.post('/api/v1/storage/gdrive/authorize-url').set(H).send({});
      expect(redirect.status).toBe(409);
      await saveSettings(admin, (s) => ({ ...s, storage: { gdrive: { enabled: true, rootName: 'Media', rootFolderId: 'folder-media' } } }));
      expect((await editor.get('/api/v1/storage/gdrive/list')).status).toBe(403);
      await saveSettings(admin, (s) => ({ ...s, storage: { gdrive: { ...s.storage.gdrive, serviceBrowseEnabled: true } } }));
      const found = await editor.get('/api/v1/storage/gdrive/search').query({ q: 'service' });
      expect(found.body.data.map((file: any) => file.ref)).toEqual(['scoped-video']);
      const imported = await editor.post('/api/v1/storage/gdrive/import').set(H).send({ ref: 'outside-video' });
      expect(imported.status).toBe(403);
      const inside = await editor.get('/api/v1/storage/gdrive/list').query({ at: 'folder-raw' });
      expect(inside.body.data.items.map((file: any) => file.ref)).toEqual(['scoped-video']);
      const data = mp4Fixture('service account bytes');
      const uploaded = await uploadToLibrary(editor, 'خدمة-drive.mp4', data);
      expect(await runStorageSync(server.db, server.config)).toBeGreaterThanOrEqual(1);
      const copy = server.db.copiesOf(uploaded).find(entry => entry.target === 'gdrive');
      expect(copy?.state).toBe('DONE');
      expect(cloud.drive.get(copy!.remotePath!)?.data).toEqual(data);
      const originalFile = await openStoredUpload(server.db, server.config, server.db.getUpload(historical.body.data.id)!);
      expect(originalFile?.kind).toBe('stream');
      if (originalFile?.kind === 'stream') expect(await originalFile.response.text()).toBe('historical');

    } finally {
      vi.unstubAllEnvs();
      for (const id of ['folder-media', 'folder-raw', 'scoped-video', 'outside-video', 'legacy-video']) cloud.drive.delete(id);
    }
  });

  it('uploads in resumable chunks into dated folders and serves the file back', async () => {
    server.db.setMeta('storage.gdrive.credentials', JSON.stringify({ creds: { clientId: 'x.apps.googleusercontent.com', clientSecret: 's', refreshToken: 'g-rt' }, account: 'أرشيف المحطة' }));
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    await saveSettings(admin, (s) => ({ ...s, storage: { keepLocalCopy: true, gdrive: { enabled: true, rootName: 'مدار', rootFolderId: '' } } }));
    const url = await admin.post('/api/v1/storage/gdrive/authorize-url').set(H).send({ clientId: 'x.apps.googleusercontent.com', clientSecret: 's' });
    expect(url.body.data.url).toContain('access_type=offline');
    expect(url.body.data.redirectUri).toMatch(/\/api\/v1\/storage\/gdrive\/callback$/);

    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const body = sizedMp4Fixture(9 * 1024 * 1024 + 5, 3);
    const id = await uploadToLibrary(editor, 'مقابلة.mp4', body);
    expect(await runStorageSync(server.db, server.config)).toBeGreaterThanOrEqual(1);
    const stored = [...cloud.drive.values()].find((f) => f.name === 'مقابلة.mp4')!;
    expect(stored.data!.equals(body)).toBe(true);
    const folders = [...cloud.drive.values()].filter((f) => f.folder).map((f) => f.name);
    expect(folders).toContain('مدار');
    // Drive copy recorded by id; the server keeps its own copy (keepLocalCopy on).
    expect(server.db.copiesOf(id).find((c) => c.target === 'gdrive')!.state).toBe('DONE');
    expect(server.db.getUpload(id)!.localEvicted).toBe(false);
    const found = await editor.get('/api/v1/storage/gdrive/search').query({ q: 'مقابلة' });
    expect(found.body.data[0]).toMatchObject({ name: 'مقابلة.mp4' });
  });
});

describe('primary cloud media storage', () => {
  it.each(['dropbox', 'gdrive'] as const)('commits to %s before acknowledging and reads the remote bytes', async (provider) => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const oldSettings = (await admin.get('/api/v1/data')).body.collections.settings[0].d.storage;
    const key = `storage.${provider}.credentials`;
    const oldCredentials = server.db.getMeta(key);
    const credentials = provider === 'dropbox'
      ? { appKey: 'primary-dropbox', appSecret: 's', refreshToken: 'rt' }
      : { clientId: 'primary-drive', clientSecret: 's', refreshToken: 'g-rt' };
    const bytes = mp4Fixture(provider);
    try {
      server.db.setMeta(key, JSON.stringify({ creds: credentials }));
      await saveSettings(admin, (settings) => ({ ...settings, storage: {
        primaryMedia: provider,
        keepLocalCopy: true,
        dropbox: { enabled: provider === 'dropbox', rootPath: '/primary-media' },
        gdrive: { enabled: provider === 'gdrive', rootName: 'Primary media', rootFolderId: '' },
      } }));
      const id = await uploadToLibrary(admin, 'primary-clip.mp4', bytes);
      const record = server.db.getUpload(id)!;
      expect(record.localEvicted).toBe(true);
      expect(fs.existsSync(path.join(uploadsDir(server.dir), record.storedName))).toBe(false);
      const copies = server.db.copiesOf(id);
      expect(copies).toEqual([expect.objectContaining({ target: provider, state: 'DONE', remotePath: expect.any(String) })]);
      const remotePath = copies[0].remotePath!;
      const stored = provider === 'dropbox' ? cloud.dropbox.get(remotePath) : cloud.drive.get(remotePath)?.data;
      expect(stored).toEqual(bytes);
      const served = await admin.get(`/api/v1/media/files/${id}`).expect(200);
      expect(Buffer.from(served.body)).toEqual(bytes);

      if (provider === 'dropbox') {
        const repeat = (data: Buffer) => admin.post('/api/v1/media/upload').set(H)
          .set('Content-Type', 'video/mp4').set('X-File-Name', 'primary-clip.mp4').send(data).expect(201);
        const count = cloud.dropbox.size;
        const repeated = await repeat(bytes);
        expect(repeated.body.data.id).not.toBe(id);
        expect(server.db.copiesOf(repeated.body.data.id)[0].remotePath).toBe(remotePath);
        expect(cloud.dropbox.size).toBe(count);
        const changed = mp4Fixture('another');
        expect(changed.length).toBe(bytes.length);
        const [a, b] = await Promise.all([repeat(changed), repeat(changed)]);
        expect(server.db.copiesOf(a.body.data.id)[0].remotePath).toBe(server.db.copiesOf(b.body.data.id)[0].remotePath);
        expect(cloud.dropbox.size).toBe(count + 1);
        expect(cloud.dropbox.get(remotePath)).toEqual(bytes);
        cloud.dropbox.set(remotePath, changed);
        await admin.post('/api/v1/media/upload').set(H).set('Content-Type', 'video/mp4')
          .set('X-File-Name', 'primary-clip.mp4').send(bytes).expect(503);
        expect(cloud.dropbox.get(remotePath)).toEqual(changed);
        cloud.dropbox.set(remotePath, bytes);
      }

      const localFiles = () => fs.existsSync(uploadsDir(server.dir)) ? fs.readdirSync(uploadsDir(server.dir)) : [];
      const localFilesBefore = localFiles();
      const uploadSummaryBefore = server.db.uploadsSummary();
      const staging = path.join(server.dir, 'media-storage-staging');
      const collectionBefore = (await admin.get('/api/v1/data')).body.collections.media;
      cloud.setIncorrectChecksum(true);
      await admin.post('/api/v1/media/upload').set(H)
        .set('Content-Type', 'video/mp4').set('X-File-Name', 'bad-provider-digest.mp4')
        .send(bytes).expect(503);
      expect(server.db.uploadsSummary()).toEqual(uploadSummaryBefore);
      cloud.setIncorrectChecksum(false);
      server.db.setMeta(key, JSON.stringify({ creds: { ...credentials, refreshToken: 'provider-down' } }));
      await admin.post('/api/v1/media/upload').set(H)
        .set('Content-Type', 'video/mp4').set('X-File-Name', 'unavailable-primary.mp4')
        .set('X-Storage-Cloud-Targets', 'none').send(bytes).expect(503);
      expect(localFiles()).toEqual(localFilesBefore);
      expect(server.db.uploadsSummary()).toEqual(uploadSummaryBefore);
      expect(fs.readdirSync(staging)).toEqual([]);
      expect((await admin.get('/api/v1/data')).body.collections.media).toEqual(collectionBefore);
    } finally {
      cloud.setIncorrectChecksum(false);
      server.db.setMeta(key, oldCredentials ?? '');
      await saveSettings(admin, (settings) => ({ ...settings, storage: oldSettings }));
    }
  });
});

describe('read-only media library folders', () => {
  type Root = { id: string; binding: string; label: string; provider: string; path: string };
  const base = '/api/v1/storage/library';
  const list = (actor: Awaited<ReturnType<typeof loginAgent>>, root: Root, ...parts: string[]) =>
    actor.get(base + '/files').query({ root: root.id, binding: root.binding, segments: JSON.stringify(parts) });
  const share = { enabled: true, displayPath: '\\\\fileserver\\news', localNetworks: ['127.0.0.0/8'], copyByDefault: false };
  const fixture = () => createTestServer({ STORAGE_SYNC_SECONDS: '0', STORED_SECRETS_KEY: '6a'.repeat(32) });

  it('lists Dropbox children for the viewer station, hides managed copies and refuses expired folder selections', async () => {
    const env = await fixture();
    const root = '/مدار-المكتبة';
    const folder = root + '/النشرات';
    const external = folder + '/جديد.mp4';
    const copied = folder + '/Clip.mp4';
    try {
      const admin = await loginAgent(env.app, 'admin@akhbar.tv');
      const upload = await uploadToLibrary(admin, 'Clip.mp4', mp4Fixture('stored'));
      const config = env.db.getRow('settings', 'singleton')!;
      env.db.writeRow('settings', 'singleton', { ...config.d,
        stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] }],
        storage: { primaryMedia: 'dropbox', dropbox: { enabled: false, rootPath: root } },
      }, config.p, null);
      const actor = env.db.listCollection('users').find(row => row.d.email === 'trainee@akhbar.tv')!;
      env.db.writeRow('users', actor.id, { ...actor.d, stationId: 'gaza' }, actor.p, null);
      const viewer = await loginAgent(env.app, actor.d.email);
      env.db.setMeta('storage.dropbox.credentials', JSON.stringify({ creds: { appKey: 'primary-dropbox', appSecret: 's', refreshToken: 'rt' } }));
      cloud.dropboxFolders.add(folder);
      cloud.dropboxFolders.add(root + '/beirut');
      cloud.dropbox.set(copied, mp4Fixture('stored'));
      cloud.dropbox.set(external, mp4Fixture('external'));
      env.db.queueCopy(upload, 'dropbox', 'DONE', copied.toLowerCase());
      const before = env.db.uploadsSummary();
      const roots = await viewer.get(base + '/roots').expect(200);
      expect(roots.headers['cache-control']).toContain('no-store');
      expect(roots.body.data).toEqual([{ id: 'dropbox', label: 'Dropbox', provider: 'dropbox', path: root, binding: expect.any(String) }]);
      const target: Root = roots.body.data[0];
      const top = await list(viewer, target).expect(200);
      expect(top.body.data.items).toMatchObject([{ name: 'النشرات', isFolder: true }]);
      const items = await list(viewer, target, 'النشرات').expect(200);
      expect(items.body.data).toMatchObject({ hasMore: false, items: [{ name: 'جديد.mp4', path: 'النشرات/جديد.mp4', supported: true }] });
      expect(items.text).not.toContain(root);
      const file = items.body.data.items[0];
      expect(file).toMatchObject({ thumbnail: true, downloadable: true });
      expect(items.body.data.today[0]).toBe('gaza');
      const link = { root: target.id, segments: JSON.stringify(['النشرات']), ref: file.ref };
      const image = await viewer.get(base + '/thumbnail').query(link).expect(200);
      expect(image.headers['content-type']).toContain('image/jpeg');
      expect(image.body).toEqual(Buffer.from('ffd8ffeeffd9', 'hex'));
      const download = await viewer.get(base + '/download').query(link).expect(200);
      expect(download.body).toEqual(cloud.dropbox.get(external));
      // Authorized colleagues can use the same internal URL despite different
      // station scopes. The URL cannot extend a recipient's own station scope.
      expect((await admin.get(base + '/download').query(link).expect(200)).body).toEqual(download.body);
      const restricted = root + '/beirut/editor.mp4';
      cloud.dropbox.set(restricted, mp4Fixture('local-only'));
      const adminRoot = (await admin.get(base + '/roots').expect(200)).body.data[0];
      const local = (await list(admin, adminRoot, 'beirut').expect(200)).body.data.items[0];
      const restrictedURL = { root: target.id, segments: '["beirut"]', ref: local.ref };
      await admin.get(base + '/download').query(restrictedURL).expect(200);
      await viewer.get(base + '/download').query(restrictedURL).expect(403);
      await viewer.get(base + '/thumbnail').query(restrictedURL).expect(403);
      expect(download.headers['cache-control']).toContain('no-store');
      expect(download.headers['content-disposition']).toContain('attachment');
      await viewer.get(base + '/download').query({ ...link, ref: copied }).expect(404);
      await viewer.get(base + '/thumbnail').query({ ...link, segments: '["beirut"]' }).expect(403);
      await viewer.get(base + '/download').query({ ...link, segments: '[".."]' }).expect(400);
      cloud.dropbox.set(external, mp4Fixture('changed-size'));
      await viewer.get(base + '/download').query(link).expect(404);
      cloud.dropbox.set(external, mp4Fixture('external'));
      expect(env.db.uploadsSummary()).toEqual(before);
      await list(viewer, target, 'beirut').expect(403);
      await list(viewer, target, 'بيروت').expect(403);
      await list(viewer, target, '..', 'other').expect(400);
      await list(viewer, target, 'a/b').expect(400);
      await list(viewer, target, 'a\\b').expect(400);
      await list(viewer, { ...target, binding: '' }).expect(404);
      await saveSettings(admin, s => ({ ...s, storage: { dropbox: { enabled: true, rootPath: '/مكان-جديد' } } }));
      await list(viewer, target, 'النشرات').expect(404);
      await viewer.get(base + '/download').query(link).expect(404);
      const changed = await viewer.get(base + '/roots').expect(200);
      expect(changed.body.data[0].binding).not.toEqual(target.binding);
    } finally {
      cloud.dropboxFolders.delete(folder);
      cloud.dropboxFolders.delete(root + '/beirut');
      cloud.dropbox.delete(root + '/beirut/editor.mp4');
      cloud.dropbox.delete(copied);
      cloud.dropbox.delete(external);
      env.close();
    }
  });

  it('requires Drive service browsing even for primary storage and never creates missing folders', async () => {
    const env = await fixture();
    vi.stubEnv('GDRIVE_SERVICE_ACCOUNT_JSON', cloud.serviceJson);
    try {
      const admin = await loginAgent(env.app, 'admin@akhbar.tv');
      const editor = await loginAgent(env.app, 'editor@akhbar.tv');
      const upload = await uploadToLibrary(admin, 'مسجل.mp4', mp4Fixture('stored'));
      cloud.drive.set('library-root', { name: 'الملفات', folder: true, parents: ['drive-news'], driveId: 'drive-news' });
      cloud.drive.set('library-day', { name: 'اليوم', folder: true, parents: ['library-root'], driveId: 'drive-news' });
      cloud.drive.set('library-managed', { name: 'مسجل.mp4', data: mp4Fixture('stored'), parents: ['library-day'] });
      cloud.drive.set('library-fresh', { name: 'لقطة.mp4', data: mp4Fixture('new'), parents: ['library-day'] });
      cloud.drive.set('library-unrelated', { name: 'خارجي.mp4', data: mp4Fixture('hidden'), parents: ['drive-news'] });
      env.db.queueCopy(upload, 'gdrive', 'DONE', 'library-managed');
      const policy = (serviceBrowseEnabled: boolean) => saveSettings(admin, s => ({ ...s, storage: { primaryMedia: 'gdrive',
        gdrive: { enabled: true, rootName: 'الملفات', rootFolderId: 'library-root', serviceBrowseEnabled } } }));
      await policy(false);
      expect((await editor.get(base + '/roots').expect(200)).body.data).toEqual([]);
      await policy(true);
      const roots = await editor.get(base + '/roots').expect(200);
      expect(roots.body.data).toMatchObject([{ provider: 'gdrive' }]);
      const target: Root = roots.body.data[0];
      const initial = cloud.driveWrites.length;
      const page = await list(editor, target, 'اليوم').expect(200);
      expect(page.body.data.items).toMatchObject([{ name: 'لقطة.mp4', isFolder: false }]);
      expect(page.text).not.toMatch(/library-fresh|service-token|PRIVATE KEY/);
      const link = { root: target.id, segments: JSON.stringify(['اليوم']), ref: page.body.data.items[0].ref };
      expect((await editor.get(base + '/download').query(link).expect(200)).body).toEqual(cloud.drive.get('library-fresh')!.data);
      await editor.get(base + '/thumbnail').query(link).expect(404);
      await editor.get(base + '/download').query({ ...link, ref: 'library-unrelated' }).expect(404);
      await list(editor, target, 'غدًا').expect(404);
      expect(cloud.driveWrites).toHaveLength(initial);
      await policy(false);
      await list(editor, target, 'اليوم').expect(404);
      await editor.get(base + '/download').query(link).expect(404);
    } finally {
      for (const key of ['library-root', 'library-day', 'library-managed', 'library-fresh', 'library-unrelated']) cloud.drive.delete(key);
      vi.unstubAllEnvs();
      env.close();
    }
  });

  it.each(['mounted', 'bridge'])('shows only direct, unmanaged children on the %s share', async mode => {
    const env = await fixture();
    const mount = path.join(shareDir, 'library-' + mode);
    const dir = 'تغطية_100%';
    const files = [dir + '/مكتبة.mp4', dir + '/خارجي.mp4', dir + '/نشرات/الظهر.mp4', 'تغطيةX100/آخر.mp4'];
    try {
      const admin = await loginAgent(env.app, 'admin@akhbar.tv');
      const upload = await uploadToLibrary(admin, 'مكتبة.mp4', mp4Fixture('stored'));
      if (mode === 'mounted') {
        vi.stubEnv('SHARE_DIRECTORY', mount);
        for (const item of [...files, dir + '/unfinished.part']) {
          fs.mkdirSync(path.dirname(path.join(mount, item)), { recursive: true });
          fs.writeFileSync(path.join(mount, item), 'abc');
        }
      } else {
        vi.stubEnv('SHARE_DIRECTORY', '');
        env.db.setMeta('storage.bridge.tokenHash', 'library-test');
        env.db.indexShareFiles(files.map(p => ({ path: p, name: path.posix.basename(p), sizeBytes: 3 })), new Date().toISOString(), true);
      }
      await saveSettings(admin, s => ({ ...s, storage: { share } }));
      env.db.queueCopy(upload, 'share', 'DONE', files[0]);
      const roots = await admin.get(base + '/roots').expect(200);
      expect(roots.body.data).toMatchObject([{ provider: 'share' }]);
      expect(roots.text).not.toContain('fileserver');
      const target: Root = roots.body.data[0];
      const page = await list(admin, target, dir).expect(200);
      expect(page.body.data.items).toHaveLength(2);
      expect(page.body.data.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'نشرات', isFolder: true }),
        expect.objectContaining({ name: 'خارجي.mp4', isFolder: false, size: 3 }),
      ]));
      const nested = await list(admin, target, dir, 'نشرات').expect(200);
      expect(nested.body.data.items).toMatchObject([{ name: 'الظهر.mp4', path: dir + '/نشرات/الظهر.mp4' }]);
      await list(admin, target, '..').expect(400);
    } finally {
      vi.unstubAllEnvs();
      env.close();
    }
  });
});

describe('shared folder', () => {
  it('copies a local colleague\'s upload when asked, directly into a mounted share', async () => {
    process.env.SHARE_DIRECTORY = shareDir;
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    await saveSettings(admin, (s) => ({ ...s, storage: { keepLocalCopy: true, share: { enabled: true, displayPath: '\\\\fileserver\\news', localNetworks: ['127.0.0.0/8', '::1/128'], copyByDefault: true } } }));
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const status = await editor.get('/api/v1/storage/status');
    expect(status.body.data.isLocal).toBe(true);
    expect(status.body.data.share.mode).toBe('direct');
    const asked = await uploadToLibrary(editor, 'صورة.mp4', mp4Fixture('to share'), { 'X-Storage-Share': '1' });
    const notAsked = await uploadToLibrary(editor, 'أخرى.mp4', mp4Fixture('server only'));
    await runStorageSync(server.db, server.config);
    const copy = server.db.copiesOf(asked).find((c) => c.target === 'share')!;
    expect(copy.state).toBe('DONE');
    expect(fs.readFileSync(path.join(shareDir, copy.remotePath!))).toEqual(mp4Fixture('to share'));
    expect(server.db.copiesOf(notAsked).find((c) => c.target === 'share')).toBeUndefined();
    delete process.env.SHARE_DIRECTORY;
  });

  it('works through «جسر مدار»: copies, indexing, search and fetching a file for someone online', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    expect((await admin.post('/api/v1/bridge/heartbeat').set(H).set('Authorization', 'Bearer nope').send({})).status).toBe(401);
    const token = (await admin.post('/api/v1/storage/bridge/token').set(H).send({})).body.data.token as string;
    expect(token).toMatch(/^mdb_/);

    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const id = await uploadToLibrary(editor, 'عبر الجسر.mp4', mp4Fixture('via bridge'), { 'X-Storage-Share': '1' });
    await admin.post('/api/v1/bridge/heartbeat').set(H).set('Authorization', 'Bearer ' + token).send({ writeOk: false }).expect(200);
    const beforeRetry = (await admin.get('/api/v1/storage/status')).body.data.share;
    expect(beforeRetry).toMatchObject({ bridgeOnline: true, writeProbe: { ok: false } });
    expect(beforeRetry.lastReceipt).toBeUndefined();
    fs.mkdirSync(path.join(shareDir, 'أرشيف'), { recursive: true });
    fs.writeFileSync(path.join(shareDir, 'أرشيف', 'مؤتمر صحفي.mp4'), mp4Fixture('archive clip'));

    const live = await listen(server.app);
    try {
      const bridge = path.resolve('bridge/madar-bridge.mjs');
      const env = { ...process.env, MADAR_URL: live.baseUrl, MADAR_BRIDGE_TOKEN: token, SHARE_PATH: shareDir };
      const bridgeRun = await run(process.execPath, [bridge, '--once'], { env });
      const copy = server.db.copiesOf(id).find((c) => c.target === 'share')!;
      expect(copy.state, bridgeRun.stdout).toBe('DONE');
      expect(fs.readFileSync(path.join(shareDir, copy.remotePath!))).toEqual(mp4Fixture('via bridge'));
      expect((await editor.get('/api/v1/storage/status')).body.data.share).toMatchObject({ mode: 'bridge', bridgeOnline: true });
      const share = (await admin.get('/api/v1/storage/status')).body.data.share;
      expect(share).toMatchObject({ writeProbe: { ok: true }, lastReceipt: { uploadId: id } });
      expect(fs.readdirSync(shareDir).some(file => file.endsWith('.madar-part'))).toBe(false);
      await admin.post('/api/v1/bridge/heartbeat').set(H).set('Authorization', 'Bearer ' + token).send({ writeOk: false }).expect(200);
      await admin.post('/api/v1/bridge/copies/' + id).set(H).set('Authorization', 'Bearer ' + token)
        .send({ ok: true, path: 'duplicated.mp4' }).expect(200);
      expect((await admin.get('/api/v1/storage/status')).body.data.share)
        .toMatchObject({ bridgeOnline: true, writeProbe: { ok: false }, lastReceipt: share.lastReceipt });
      expect(server.db.copiesOf(id).find(c => c.target === 'share')?.remotePath).toBe(copy.remotePath);

      const found = await editor.get('/api/v1/storage/share/search').query({ q: 'مؤتمر' });
      expect(found.body.data).toHaveLength(1);
      const imported = await editor.post('/api/v1/storage/share/import').set(H).send({ ref: found.body.data[0].ref });
      const location = `/api/v1/storage/locations/${imported.body.data.id}`;
      expect((await editor.get(location)).body.data).toMatchObject({ local: false, copies: [{ target: 'share', state: 'DONE' }] });
      expect(imported.status).toBe(201);
      // Not on the server yet: the bridge is asked for it and the browser told to retry.
      const first = await editor.get(imported.body.data.url);
      expect(first.status).toBe(503);
      expect(first.body.code).toBe('SHARE_FETCHING');
      await run(process.execPath, [bridge, '--once', '--index-minutes=0'], { env });
      const second = await editor.get(imported.body.data.url);
      expect(second.status).toBe(200);
      expect((await editor.get(location)).body.data).toMatchObject({ local: true, copies: [{ target: 'share', state: 'DONE' }] });
      expect(Buffer.from(second.body)).toEqual(mp4Fixture('archive clip'));
    } finally {
      await live.close();
    }
  }, 30_000);
});


it('connects two native Drive accounts and Dropbox, transfers bytes and guards credential rotation', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const editor = await loginAgent(server.app, 'editor@akhbar.tv');
  const route = '/api/v1/storage/destinations';
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', settings.id, {
    ...settings.d, defaultTimezone: 'UTC', stations: [{ id: 'main', name: 'المركز', isMain: true, linkedIds: [] }],
  }, settings.p, null);
  for (const id of ['native-folder-a', 'native-folder-b']) cloud.drive.set(id, { name: id, parents: [], folder: true });
  const drive = { label: 'تحرير', provider: 'gdrive', clientId: 'fixture-client', clientSecret: 'fixture-secret' };
  const save = (data: object) => admin.post(route + '/configuration/accounts').set(H).send(data);
  const first = await save({ ...drive, refreshToken: 'native-drive-first', folderId: 'native-folder-a' });
  const second = await save({ ...drive, label: 'أرشيف', refreshToken: 'native-drive-second', folderId: 'native-folder-b' });
  const dropbox = await save({ ...drive, label: 'مونتاج', provider: 'dropbox', refreshToken: 'rt' });
  expect([first.status, second.status, dropbox.status]).toEqual([201, 201, 201]);
  const config = await admin.get(route + '/configuration');
  expect(config.body.data.accounts.filter((account: any) => account.native)).toHaveLength(3);
  expect(config.text).not.toMatch(/fixture-secret|native-drive-first|refreshToken/);
  expect((await editor.get(route + '/configuration')).status).toBe(403);
  const raw = (server.db as any).db.prepare('SELECT value FROM meta WHERE key = ?').get('storage.destinations.accounts').value;
  expect(raw).toMatch(/^enc:v1:/);
  async function destination(remote: string, label: string, root = '') {
    const result = await admin.post(route + '/configuration').set(H).send({ remote, label, root, stationId: 'main', writable: true });
    expect(result.status, result.text).toBe(201);
    return result.body.data.id;
  }
  const firstDestination = await destination(first.body.data.remote, 'تحرير');
  const repairTarget = (await admin.post(route + '/configuration').set(H).send({
    remote: first.body.data.remote, label: 'مساحة المونتاج', root: 'Desk/Today', stationId: 'main', writable: true, createMissingRoot: true,
  }).expect(201)).body.data.id;
  const initialFolder = [...cloud.drive.entries()].find(([, folder]) => folder.name === 'Today')!;
  cloud.drive.delete(initialFolder[0]);
  await admin.get(route + '/' + repairTarget).expect(404);
  await editor.post(route + '/' + repairTarget + '/repair-root').set(H).send({}).expect(403);
  await Promise.all(Array.from({ length: 2 }, () =>
    admin.post(route + '/' + repairTarget + '/repair-root').set(H).send({}).expect(200)));
  await admin.get(route + '/' + repairTarget).expect(200);
  const restoredFolders = [...cloud.drive.entries()].filter(([, folder]) => folder.name === 'Today');
  expect(restoredFolders).toHaveLength(1);
  const restored = restoredFolders[0];
  expect(restored[0]).not.toBe(initialFolder[0]);
  expect(restored[1].parents).toEqual(initialFolder[1].parents);
  const secondDestination = await destination(second.body.data.remote, 'أرشيف');
  const dropboxDestination = await destination(dropbox.body.data.remote, 'مونتاج', 'native-dropbox');
  const bytes = mp4Fixture('test bytes');
  let dropboxDay: string[] = [];
  for (const id of [firstDestination, dropboxDestination]) {
    const started = await admin.post('/api/v1/media/resumable').set(H).send({
      name: 'native.mp4', mimeType: 'video/mp4', size: bytes.length, destination: { id, folder: '' }, ...(id === dropboxDestination && { registerInLibrary: 'catalog' }),
    });
    expect(started.status, started.text).toBe(201);
    const upload = '/api/v1/media/resumable/' + started.body.data.id;
    expect((await admin.put(upload).set(H).set('Content-Type', 'application/octet-stream')
      .set('X-Upload-Offset', '0').set('X-Upload-Sha256', createHash('sha256').update(bytes).digest('hex')).send(bytes)).status).toBe(200);
    const complete = await admin.post(upload + '/complete').set(H);
    expect(complete.status, complete.text).toBe(200);
    if (id === dropboxDestination) {
      dropboxDay = complete.body.data.storageLocation.path.split('/').filter(Boolean).slice(1, -1);
      expect(complete.body.data.storageLocation.path).toMatch(/native-dropbox\/main\/\d{4}\/\d{2}\/\d{2}\//);
      await admin.post(upload + '/complete').set(H).expect(200);
      expect(server.db.listCollection('media').filter(row => row.d.url === complete.body.data.url)).toHaveLength(1);
    }
    const downloaded = await admin.get(complete.body.data.url).buffer(true);
    expect(downloaded.status).toBe(200);
    expect(downloaded.body).toEqual(bytes);
  }
  expect(JSON.stringify((await admin.get(route + '/' + secondDestination)).body)).not.toContain('native.mp4');

  const uploads = '/api/v1/media/resumable';
  const { user } = (await admin.get('/api/v1/auth/me')).body;
  const field = { ...H, 'X-Madar-Upload-Owner': user.id, 'X-Madar-Upload-Database': server.db.dbId };
  const midnight = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  const startTime = midnight - 30_000;
  const datePath = new Date(startTime).toISOString().slice(0, 10).replaceAll('-', '/');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(startTime);
  try {
    const firstPlan = { name: 'before-midnight.mp4', mimeType: 'video/mp4', size: bytes.length,
      destination: { id: repairTarget, folder: '' }, clientUploadId: randomUUID() };
    const started = (await admin.post(uploads).set(field).send(firstPlan).expect(201)).body.data;
    const chunk = (id: string, headers: Record<string, string>) => admin.put(`${uploads}/${id}`).set(headers)
      .set('Content-Type', 'application/octet-stream').set('X-Upload-Offset', '0')
      .set('X-Upload-Sha256', createHash('sha256').update(bytes).digest('hex')).send(bytes).expect(200);
    const finish = (id: string, headers: Record<string, string>) => admin.post(`${uploads}/${id}/complete`).set(headers).expect(200);
    await chunk(started.id, field);
    clock.mockReturnValue(midnight + 30_000);
    expect((await admin.post(uploads).set(field).send(firstPlan).expect(200)).body.data).toMatchObject({ id: started.id, offset: bytes.length });
    const firstWrite = await finish(started.id, field);
    const firstName = `${started.id}-before-midnight.mp4`;
    expect(firstWrite.body.data.storageLocation).toMatchObject({ provider: 'gdrive', account: 'تحرير',
      path: `Desk/Today/main/${datePath}/${firstName}` });
    expect((await admin.post(uploads).set(field).send(firstPlan).expect(200)).body.data.completed).toEqual(firstWrite.body.data);

    clock.mockReturnValue(startTime);
    const catalogPlan = { name: 'second-native.mp4', mimeType: 'video/mp4', size: bytes.length,
      destination: { id: secondDestination, folder: '' }, registerInLibrary: 'catalog' };
    const catalog = (await admin.post(uploads).set(H).send(catalogPlan).expect(201)).body.data;
    const sameFolder = (await admin.post(uploads).set(H).send({ ...catalogPlan, name: 'concurrent-native.mp4' }).expect(201)).body.data;
    await chunk(catalog.id, H);
    await chunk(sameFolder.id, H);
    const otherWrites = await Promise.all([finish(catalog.id, H), finish(sameFolder.id, H)]);
    for (const [index, reply] of otherWrites.entries()) {
      const file = [catalog, sameFolder][index];
      const name = `${file.id}-${index ? 'concurrent-native.mp4' : 'second-native.mp4'}`;
      expect(reply.body.data.storageLocation).toMatchObject({ provider: 'gdrive', account: 'أرشيف', path: `main/${datePath}/${name}` });
    }
    const under = (root: string, path: string) => path.split('/').reduce((parent, name) => {
      expect(parent).toBeTruthy();
      const matches = [...cloud.drive].filter(([, entry]) => entry.folder && entry.name === name && entry.parents[0] === parent);
      expect(matches).toHaveLength(1);
      return matches[0][0];
    }, root);
    const firstParent = under(restored[0], `main/${datePath}`);
    const secondParent = under('native-folder-b', `main/${datePath}`);
    expect(cloud.driveWrites).toContainEqual({ authorization: 'Bearer native-drive-first', parent: firstParent, name: firstName });
    expect(cloud.driveWrites.filter(write => write.parent === secondParent && write.name.endsWith('.mp4'))).toHaveLength(2);
    expect(cloud.driveWrites.filter(write => write.parent === secondParent).every(write => write.authorization === 'Bearer native-drive-second')).toBe(true);

    // Existing external files live next to the verified uploads in each provider.
    // A picker rooted in Desk/Today must not expose the account's parent folder.
    const library = '/api/v1/storage/library';
    type LibraryTarget = { id: string; binding: string; path: string };
    const targets: LibraryTarget[] = (await editor.get(library + '/roots').expect(200)).body.data;
    const find = (id: string) => targets.find(target => target.id === 'destination-' + id)!;
    const desk = find(repairTarget);
    const archive = find(secondDestination);
    const edit = find(dropboxDestination);
    expect(desk.path).toBe('Desk/Today');
    expect(edit.path).toBe('native-dropbox');
    const files = (target: LibraryTarget, segments: string[]) =>
      editor.get(library + '/files').query({ root: target.id, binding: target.binding, segments: JSON.stringify(segments) });
    cloud.drive.set('library-first', { name: 'من-التحرير.mp4', parents: [firstParent], data: bytes });
    cloud.drive.set('library-second', { name: 'من-الأرشيف.mp4', parents: [secondParent], data: bytes });
    cloud.drive.set('library-outside', { name: 'خارج-القسم.mp4', parents: ['native-folder-a'], data: bytes });
    cloud.dropbox.set('/native-dropbox/' + dropboxDay.join('/') + '/من-المونتاج.mp4', bytes);
    cloud.dropbox.set('/خارج-المونتاج.mp4', bytes);
    const day = ['main', ...datePath.split('/')];
    const mediaCount = server.db.listCollection('media').length;
    expect((await files(desk, []).expect(200)).body.data.items).toMatchObject([{ name: 'main', isFolder: true }]);
    const external = (await files(desk, day).expect(200)).body.data;
    expect(external.items).toMatchObject([{ name: 'من-التحرير.mp4', downloadable: true }]);
    expect(external.today).toEqual(day);
    const download = { root: desk.id, segments: JSON.stringify(day), ref: external.items[0].ref };
    expect((await editor.get(library + '/download').query(download).expect(200)).body).toEqual(bytes);
    await editor.get(library + '/download').query({ ...download, root: archive.id }).expect(404);
    expect((await files(archive, day).expect(200)).body.data.items).toMatchObject([{ name: 'من-الأرشيف.mp4' }]);
    expect((await files(edit, []).expect(200)).text).not.toContain('خارج-المونتاج');
    expect((await files(edit, dropboxDay).expect(200)).body.data.items).toMatchObject([{ name: 'من-المونتاج.mp4' }]);
    await files({ ...desk, binding: archive.binding }, day).expect(404);
    expect(server.db.listCollection('media')).toHaveLength(mediaCount);

    // The same explicit library folder is either the final location or the base
    // of the current station's day. Re-selecting that day must never nest it.
    cloud.drive.set('native-project', { name: 'التقارير', parents: ['native-folder-b'], folder: true });
    const inFolder = (folder: string, organizeByDate: boolean) => admin.post(uploads).set(H).send({
      ...catalogPlan, registerInLibrary: true, destination: { id: secondDestination, folder, organizeByDate },
    });
    const sendTo = async (folder: string, organizeByDate: boolean, expected: string) => {
      const item = (await inFolder(folder, organizeByDate).expect(201)).body.data;
      await chunk(item.id, H);
      const saved = await finish(item.id, H);
      expect(saved.body.data.storageLocation.path).toBe(`${expected}/${item.id}-second-native.mp4`);
      expect(cloud.driveWrites.at(-1)).toMatchObject({
        authorization: 'Bearer native-drive-second', parent: under('native-folder-b', expected),
      });
    };
    const today = `التقارير/main/${datePath}`;
    await sendTo('التقارير', false, 'التقارير');
    await sendTo('التقارير', true, today);
    await sendTo(today, true, today);
    clock.mockReturnValue(midnight + 30_000);
    const unchanged = cloud.driveWrites.length;
    const refused = await inFolder(today, true).expect(409);
    expect(refused.body.code).toBe('UPLOAD_FOLDER_INVALID');
    expect(cloud.driveWrites).toHaveLength(unchanged);
    await sendTo(today, false, today);
    clock.mockReturnValue(startTime);

    const previousFolderCount = cloud.driveWrites.length;
    const rejected = (await admin.post(uploads).set(H).send({ ...catalogPlan, destination: { id: repairTarget, folder: '' } }).expect(201)).body.data;
    await chunk(rejected.id, H);
    const originalRoot = cloud.drive.get(restored[0])!;
    cloud.drive.delete(restored[0]);
    try {
      await admin.post(`${uploads}/${rejected.id}/complete`).set(H).expect(404);
      expect(cloud.driveWrites).toHaveLength(previousFolderCount);
    } finally { cloud.drive.set(restored[0], originalRoot); }
    await admin.delete(`${uploads}/${rejected.id}`).set(H).expect(204);
  } finally { clock.mockRestore(); }

  const accountRoute = route + '/configuration/accounts/' + first.body.data.remote;
  const renamed = await admin.put(accountRoute).set(H).send({ provider: 'gdrive', label: 'تحرير رئيسي' }).expect(200);
  expect(renamed.body.data).toMatchObject({ remote: first.body.data.remote, folderId: 'native-folder-a', label: 'تحرير رئيسي' });
  expect((await admin.put(accountRoute).set(H).send({ provider: 'gdrive', label: 'تحرير رئيسي', refreshToken: 'native-drive-second' })).status).toBe(409);
  expect((await admin.put(accountRoute).set(H).send({ provider: 'gdrive', label: 'تحرير رئيسي', refreshToken: 'native-drive-renew' })).status).toBe(200);
  expect((await admin.get(route + '/' + firstDestination)).text).toContain('native.mp4');
  expect((await admin.delete(accountRoute).set(H)).status).toBe(409);

  for (let index = 0; index < 1002; index++) {
    cloud.drive.set('crowded-' + index, { name: 'clip-' + index + '.mp4', parents: ['native-folder-a'], folder: false });
  }
  cloud.drive.set('native-folder-child', { name: 'داخل المجلد', parents: ['native-folder-a'], folder: true });
  const busyFolderDownload = await admin.get(route + '/' + firstDestination + '/download')
    .query({ folder: '', name: 'native.mp4' }).buffer(true);
  expect(busyFolderDownload.status).toBe(200);
  expect(busyFolderDownload.body).toEqual(bytes);
  expect((await admin.get(route + '/' + firstDestination).query({ folder: 'داخل المجلد' })).status).toBe(200);
  expect((await admin.post(route + '/' + firstDestination + '/entry').set(H)
    .send({ operation: 'remove-empty-folder', name: 'داخل المجلد', folder: '' })).status).toBe(400);
  expect(cloud.drive.has('native-folder-child')).toBe(true);
  const folderAction = (extra: object) => admin.post(route + '/' + firstDestination + '/entry').set(H)
    .send({ operation: 'delete-folder', name: 'داخل المجلد', folder: '', ...extra });
  cloud.drive.set('review-nested', { name: 'فرعي', parents: ['native-folder-child'], folder: true });
  cloud.drive.set('review-a', { name: 'أ.mp4', parents: ['review-nested'], data: Buffer.from('first') });
  await folderAction({}).expect(409);
  const plan = (await folderAction({ preview: true }).expect(200)).body.data;
  expect(plan).toMatchObject({ folders: 1, files: 1, bytes: 5 });
  cloud.drive.set('review-b', { name: 'ب.mp4', parents: ['review-nested'], data: Buffer.from('extra') });
  await folderAction(plan).expect(409);
  expect(cloud.drive.has('native-folder-child')).toBe(true);
  const secondPlan = (await folderAction({ preview: true }).expect(200)).body.data;
  cloud.drive.set('review-a', { name: 'أ.mp4', parents: ['review-nested'], data: Buffer.from('other') });
  await folderAction(secondPlan).expect(409);
  expect(cloud.drive.has('native-folder-child')).toBe(true);
  cloud.drive.set('unknown-size', { name: 'ناقص', parents: ['review-nested'] });
  await folderAction({ preview: true }).expect(409);
  cloud.drive.delete('unknown-size');
  const finalPlan = (await folderAction({ preview: true }).expect(200)).body.data;
  await folderAction(finalPlan).expect(200);
  expect(cloud.drive.has('native-folder-child')).toBe(false);
});

it('rejects an over-limit chunked bridge transfer and allows a clean retry', async () => {
  const fixture = await createTestServer();
  const live = await listen(fixture.app);
  try {
    const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
    const { body } = await admin.post('/api/v1/storage/bridge/token').set(H).send({}).expect(200);
    const id = 'bridge-size-regression';
    const file = mp4Fixture('bridged');
    fixture.config.mediaMaxUploadBytes = 128;
    fixture.db.insertUpload({
      id, storedName: id + '.mp4', originalName: id + '.mp4', mimeType: 'video/mp4', sizeBytes: file.length,
      uploadedBy: 'usr-1', createdAt: new Date().toISOString(), scope: 'media', localEvicted: true,
    });
    fixture.db.setUploadEvicted(id, true);
    const transfer = (chunks: Buffer[]) => new Promise<number>((resolve, reject) => {
      const connection = httpRequest(`${live.baseUrl}/api/v1/bridge/fetches/${id}`, {
        method: 'PUT', headers: { ...H, authorization: `Bearer ${body.data.token}`, 'content-type': 'application/octet-stream', 'transfer-encoding': 'chunked' },
      }, response => {
        response.resume();
        response.once('end', () => resolve(response.statusCode!));
      });
      connection.once('error', reject);
      for (const chunk of chunks) connection.write(chunk);
      connection.end();
    });
    expect(await transfer([file, Buffer.alloc(512), Buffer.alloc(128)])).toBe(413);
    expect(fs.readdirSync(uploadsDir(fixture.dir))).toEqual([]);
    expect(fixture.db.getUpload(id)?.localEvicted).toBe(true);
    expect(await transfer([file])).toBe(200);
    expect(fs.readFileSync(path.join(uploadsDir(fixture.dir), id + '.mp4'))).toEqual(file);
  } finally {
    await live.close();
    fixture.close();
  }
});
