import { generateKeyPairSync, verify } from 'node:crypto';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { createTestServer, listen, loginAgent } from '../helpers';

const base = '/api/v1/media-archive';
const browser = { 'X-NRCS-Client': 'web' };

it('checks station and file permissions, keeps a unique timed attachment, and rechecks grants on playback', async () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const upstream = express();
  const subjects: string[] = [];
  let revoked = false;
  let title = 'لقطة من المحطة';
  upstream.use((req, res, next) => {
    const [header, payload, signature] = (req.get('Authorization') || '').replace(/^Bearer /, '').split('.');
    if (!signature || !verify('RSA-SHA256', Buffer.from([header, payload].join('.')), keys.publicKey, Buffer.from(signature, 'base64url'))) {
      res.status(401).json({ code: 'BAD_SIGNATURE' }); return;
    }
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (claims.iss !== 'madar' || claims.aud !== 'mediadb-archive-v1' || claims.exp - claims.iat > 60) {
      res.status(401).json({ code: 'BAD_CLAIMS' }); return;
    }
    subjects.push(claims.sub);
    next();
  });
  upstream.get('/internal/v1/archive/capabilities', (_req, res) => res.json({ play: true }));
  upstream.get('/internal/v1/archive/materials/:id/stream', (req, res) => {
    if (revoked) return res.status(404).json({ code: 'MEDIA_NOT_FOUND' });
    if (req.get('Range') !== 'bytes=0-3') return res.status(416).end();
    res.status(206).set({ 'Content-Range': 'bytes 0-3/12', 'Accept-Ranges': 'bytes' }).type('video/mp4').send(Buffer.from('clip'));
  });
  upstream.get('/internal/v1/archive/materials/:id/availability', (_req, res) =>
    revoked ? res.status(404).json({ code: 'MEDIA_NOT_FOUND' }) : res.json({ canPlay: true }));
  upstream.get('/internal/v1/archive/materials/:id', (_req, res) => revoked
    ? res.status(404).json({ code: 'MEDIA_NOT_FOUND' })
    : res.json({ materialId: 'id:archive-fixture', title, canPlay: true }));
  const remote = await listen(upstream);
  vi.stubEnv('MEDIADB_INTERNAL_BASE_URL', remote.baseUrl);
  vi.stubEnv('MEDIADB_ARCHIVE_PRIVATE_KEY', keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString().split('\n').join('\\n'));
  const server = await createTestServer();
  try {
    const { db } = server;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
    ] }, settings.p, null);
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const editorRow = db.getRow('users', 'usr-2')!;
    db.writeRow('users', editorRow.id, { ...editorRow.d, stationId: 'gaza' }, editorRow.p, null);
    const noMedia = db.getRow('users', 'usr-10')!;
    db.writeRow('users', noMedia.id, { ...noMedia.d, role: 'SUPPORT_SERVICES', stationId: 'gaza' }, noMedia.p, null);
    db.writeRow('news', 'archive-test-news', { id: 'archive-test-news', authorId: 'usr-2', stationId: 'gaza', title: 'مادة الاختبار', status: 'DRAFT' }, 0, null);
    db.writeRow('news', 'archive-test-away', { id: 'archive-test-away', authorId: 'usr-2', stationId: 'beirut', title: 'خبر محطة أخرى', status: 'DRAFT' }, 0, null);
    db.writeRow('programs', 'archive-test-program', { id: 'archive-test-program', name: 'برنامج في بيروت', stationId: 'beirut' }, 0, null);
    db.writeRow('episodes', 'archive-test-episode', { id: 'archive-test-episode', programId: 'archive-test-program',
      title: 'حلقة برنامج بيروت', status: 'DRAFT' }, 0, null);
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const support = await loginAgent(server.app, noMedia.d.email);
    const path = base + '/attachments/news/archive-test-news';

    await admin.get(base + '/status').expect(200, { state: 'ready' });
    await editor.get(base + '/status').expect(403);
    const calls = subjects.length;
    await support.get(base + '/materials/id:archive-fixture').expect(403);
    await editor.get(base + '/attachments/news/archive-test-away').expect(404);
    await editor.get(base + '/attachments/episodes/archive-test-episode').expect(404);
    await admin.get(base + '/attachments/episodes/archive-test-episode').expect(200);
    expect(subjects).toHaveLength(calls);

    const body = { materialId: 'id:archive-fixture', startMs: 1000, endMs: 3000 };
    const results = await Promise.all([editor, editor].map(agent => agent.post(path).set(browser).send(body)));
    expect(results.map(result => result.status).sort()).toEqual([200, 201]);
    const { id } = results[0].body;
    expect(results[1].body.id).toBe(id);
    expect(subjects.at(-1)).toBe(editorRow.id);
    await editor.get(path).expect(200, { items: [{ id, startMs: 1000, endMs: 3000, removable: true }], editable: true });

    title = 'اللقطة بعد إعادة التسمية';
    expect((await editor.get(path + '/' + id).expect(200)).body.title).toBe(title);
    const played = await editor.get(path + '/' + id + '/stream').set('Range', 'bytes=0-3').expect(206);
    expect(played.get('Content-Range')).toBe('bytes 0-3/12');
    revoked = true;
    await editor.post(path).set(browser).send({ ...body, endMs: 4000 }).expect(404);
    await editor.get(path + '/' + id + '/stream').set('Range', 'bytes=0-3').expect(404);
    await editor.get(path).expect(200, { items: [{ id, startMs: 1000, endMs: 3000, removable: true }], editable: true });
    await editor.delete(path + '/' + id).set(browser).expect(204);
    await editor.get(path + '/' + id + '/stream').expect(404);
  } finally {
    server.close();
    vi.unstubAllEnvs();
    await remote.close();
  }
});
