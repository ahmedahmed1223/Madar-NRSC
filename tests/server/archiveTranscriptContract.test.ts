import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { createTestServer, listen, loginAgent } from '../helpers';

it('keeps signed Arabic transcript citations exact and read-only, and honors revoked archive access', async () => {
  const path = '/api/v1/media-archive';
  const q = 'أرشيف غزة';
  const authorized = 'usr-2';
  const hidden = 'عنوان من أرشيف غير مصرح به';
  const matches = [
    { text: 'افتتاح التغطية', startMs: 0 },
    { text: 'الفقرة الميدانية الأولى', startMs: 41251 },
    { text: 'الفقرة الميدانية الثانية', startMs: 41725 },
    { text: 'فقرة غير موقّتة', startMs: null },
  ];
  const material = { materialId: 'id:arabic-fixture', title: 'التغطية الميدانية.mp4', state: 'active', canPlay: true, matches };
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const upstream = express();
  const calls: Array<{ subject: string; method: string; path: string; query: unknown }> = [];
  let allowed = true;
  let outage = false;
  let malformed = false;
  upstream.use((req, res, next) => {
    const [header, payload, signature] = (req.get('Authorization') ?? '').replace(/^Bearer /, '').split('.');
    if (!signature || !verify('RSA-SHA256', Buffer.from(header + '.' + payload), publicKey, Buffer.from(signature, 'base64url'))) {
      res.status(401).json({ code: 'BAD_SIGNATURE' });
      return;
    }
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (claims.iss !== 'madar' || claims.aud !== 'mediadb-archive-v1' || claims.exp - claims.iat !== 45) {
      res.status(401).json({ code: 'BAD_CLAIMS' });
      return;
    }
    calls.push({ subject: claims.sub, method: req.method, path: req.path, query: req.query });
    if (!allowed || claims.sub !== authorized) {
      res.status(403).json(req.path.endsWith('/transcripts')
        ? { code: 'ARCHIVE_FORBIDDEN', details: hidden, items: [material] }
        : { code: 'ARCHIVE_FORBIDDEN' });
      return;
    }
    next();
  });
  upstream.get('/internal/v1/archive/transcripts', (req, res) => {
    // Simulate trusted provider-side filtering and quote evidence, not a real search engine.
    if (outage) {
      res.status(500).json({ code: 'INTERNAL_ERROR', details: hidden, items: [material] });
      return;
    }
    res.json({
      items: req.query.q === q ? [{
        ...material,
        sourcePath: hidden,
        matches: malformed
          ? [...matches, { text: 'فقرة بتوقيت تالف', startMs: '41251' }]
          : matches.map(match => ({ ...match, debugSourcePath: hidden })),
      }] : [],
      nextCursor: null,
      diagnostics: hidden,
    });
  });
  upstream.get('/internal/v1/archive/materials/id:arabic-fixture/stream', (_req, res) => {
    res.status(206).type('video/mp4').set('Content-Range', 'bytes 0-3/4').send(Buffer.from('clip'));
  });
  const remote = await listen(upstream);
  vi.stubEnv('MEDIADB_INTERNAL_BASE_URL', remote.baseUrl);
  vi.stubEnv('MEDIADB_ARCHIVE_PRIVATE_KEY', privateKey.export({ format: 'pem', type: 'pkcs8' }).toString());
  const server = await createTestServer();
  try {
    const { db } = server;
    const support = db.getRow('users', 'usr-10')!;
    db.writeRow('users', support.id, { ...support.d, role: 'SUPPORT_SERVICES' }, support.p, null);
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const blocked = await loginAgent(server.app, support.d.email);
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const snapshots = () => (['news', 'tasks', 'episodes'] as const).map(collection =>
      db.listCollection(collection));
    const before = snapshots();
    await blocked.get(path + '/transcripts').query({ q }).expect(403);
    expect(calls).toHaveLength(0);
    await admin.get(path + '/transcripts').query({ q }).expect(403, { code: 'ARCHIVE_FORBIDDEN' });
    const count = calls.length;
    await editor.get(path + '/transcripts').query({ q, binding: 'e'.repeat(64) }).expect(409);
    expect(calls).toHaveLength(count);
    const binding = createHash('sha256').update(new URL(remote.baseUrl).origin).digest('hex');
    const response = await editor.get(path + '/transcripts')
      .query({ binding, q: q.normalize('NFD'), state: 'active', actorId: support.id, stationId: 'another-station' }).expect(200);
    expect(response.body).toEqual({ items: [{ ...material, mediaKind: 'video', contentType: 'video/mp4', canThumbnail: true }], nextCursor: null });
    expect(calls.at(-1)).toEqual({ subject: authorized, method: 'GET', path: '/internal/v1/archive/transcripts', query: { q, state: 'active' } });
    malformed = true;
    await editor.get(path + '/transcripts').query({ q })
      .expect('Cache-Control', 'private, no-store').expect(503, { code: 'ARCHIVE_UNAVAILABLE' });
    malformed = false;
    await editor.get(path + '/transcripts').query({ q: hidden }).expect(200, { items: [], nextCursor: null });
    const stream = path + '/materials/' + encodeURIComponent(material.materialId) + '/stream';
    await editor.get(stream).set('Range', 'bytes=0-3').expect(206);
    outage = true;
    await editor.get(path + '/transcripts').query({ q })
      .expect('Cache-Control', 'private, no-store').expect(503, { code: 'ARCHIVE_UNAVAILABLE' });
    allowed = false;
    await editor.get(path + '/transcripts').query({ q }).expect(403, { code: 'ARCHIVE_FORBIDDEN' });
    await editor.get(stream).set('Range', 'bytes=0-3').expect(403, { code: 'ARCHIVE_FORBIDDEN' });
    expect(calls.every(call => call.method === 'GET')).toBe(true);
    expect(snapshots()).toEqual(before);
  } finally {
    server.close();
    vi.unstubAllEnvs();
    await remote.close();
  }
});
