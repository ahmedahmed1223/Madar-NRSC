import { generateKeyPairSync, randomBytes, verify } from 'node:crypto';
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
  let playBlocked = false;
  let onAvailability: (() => void) | undefined;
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
    res.locals.archiveSubject = claims.sub;
    next();
  });
  const projectId = '06e714d1-c499-4288-ab07-0bf00d106654';
  const project = { title: 'مشروع تجربة الربط', description: '', revision: 'original', clips: [] };
  upstream.use(express.json());
  upstream.get('/internal/v1/archive/capabilities', (_req, res) => res.json({
    storage: false, transcript: false, play: true, projects: true, projectTimeline: true,
  }));
  upstream.get('/internal/v1/archive/projects/' + projectId, (_req, res) =>
    res.json({ id: projectId, ...project, editable: true }));
  upstream.put('/internal/v1/archive/projects/' + projectId, (req, res) => {
    if (req.body.revision !== project.revision) return res.status(409).end();
    return res.json({ id: projectId, ...req.body, revision: 'updated', editable: true });
  });
  upstream.get('/internal/v1/archive/materials/:id/stream', (req, res) => {
    if (revoked) return res.status(404).json({ code: 'MEDIA_NOT_FOUND' });
    if (playBlocked) return res.status(403).json({ code: 'ARCHIVE_FORBIDDEN' });
    if (req.get('Range') !== 'bytes=0-3') return res.status(416).end();
    res.status(206).set({ 'Content-Range': 'bytes 0-3/12', 'Accept-Ranges': 'bytes' }).type('video/mp4').send(Buffer.from('clip'));
  });
  upstream.get('/internal/v1/archive/materials/:id/availability', (_req, res) => {
    onAvailability?.();
    onAvailability = undefined;
    if (playBlocked) return res.status(403).json({ code: 'ARCHIVE_FORBIDDEN' });
    return revoked && res.locals.archiveSubject === 'usr-2'
      ? res.status(404).json({ code: 'MEDIA_NOT_FOUND' }) : res.json({ canPlay: true });
  });
  upstream.get('/internal/v1/archive/materials/:id', (_req, res) => revoked && res.locals.archiveSubject === 'usr-2'
    ? res.status(404).json({ code: 'MEDIA_NOT_FOUND' })
    : res.json({ materialId: 'id:archive-fixture', title, canPlay: !playBlocked }));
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

    const caps = (await editor.get(base + '/capabilities').expect(200)).body;
    expect(caps.projectTimeline).toBe(true);
    const binding = (await editor.get(base + '/project-workspace').expect(200)).body.binding;
    const timeline = base + '/projects/' + projectId;
    await support.get(timeline + '?binding=' + binding).expect(403);
    await editor.get(timeline + '?binding=' + '0'.repeat(64)).expect(409);
    const bound = timeline + '?binding=' + binding;
    await editor.get(bound).expect(200, { id: projectId, ...project, editable: true });
    expect(subjects.at(-1)).toBe(editorRow.id);
    const input = { ...project, title: 'مراجعة المونتاج', clips: [
      { id: 'clip-fixture', mediaId: 'id:archive-fixture', label: 'لقطة', startMs: 1000, endMs: 2000 },
    ] };
    await editor.put(bound).set(browser).send(input).expect(200, {
      id: projectId, ...input, revision: 'updated', editable: true,
    });
    await editor.put(bound).set(browser).send({ ...input, revision: 'stale' }).expect(409);
    await editor.put(bound).set(browser).send({ ...input, clips: [{ ...input.clips[0], endMs: 100 }] }).expect(400);

    const legacyKey = 'media_archive:v1:news:archive-test-news';
    db.setMeta(legacyKey, JSON.stringify([{ id: 'existing-link', materialId: 'id:archive-fixture', startMs: null, endMs: null, addedBy: editorRow.id }]));
    await editor.get(path + '/existing-link').expect(200);
    const other = await listen(upstream);
    try {
      vi.stubEnv('MEDIADB_INTERNAL_BASE_URL', other.baseUrl);
      await editor.get(path + '/existing-link').expect(404);
    } finally {
      vi.stubEnv('MEDIADB_INTERNAL_BASE_URL', remote.baseUrl);
      await other.close();
    }
    await editor.get(path + '/existing-link').expect(200);
    await editor.delete(path + '/existing-link').set(browser).expect(204);

    const body = { materialId: 'id:archive-fixture', startMs: 1000, endMs: 3000 };
    const results = await Promise.all([editor, editor].map(agent => agent.post(path).set(browser).send(body)));
    expect(results.map(result => result.status).sort()).toEqual([200, 201]);
    const { id } = results[0].body;
    expect(results[1].body.id).toBe(id);
    expect(subjects.at(-1)).toBe(editorRow.id);
    await editor.get(path).expect(200, { items: [{ id, startMs: 1000, endMs: 3000, removable: true }], editable: true });
    playBlocked = true;
    await editor.get(path).expect(200, { items: [{ id, startMs: 1000, endMs: 3000, removable: true }], editable: true });
    expect((await editor.get(path + '/' + id).expect(200)).body.canPlay).toBe(false);
    await editor.get(path + '/' + id + '/stream').set('Range', 'bytes=0-3').expect(403);
    playBlocked = false;

    title = 'اللقطة بعد إعادة التسمية';
    expect((await editor.get(path + '/' + id).expect(200)).body.title).toBe(title);
    const played = await editor.get(path + '/' + id + '/stream').set('Range', 'bytes=0-3').expect(206);
    expect(played.get('Content-Range')).toBe('bytes 0-3/12');
    const focus = (await admin.post('/api/v1/work-focus').set(browser).send({
      title: 'متابعة مادة أرشيفية', startsOn: '2025-01-01', endsOn: '2099-01-01', priority: 'NORMAL',
      state: 'OPEN', categoryId: 'field', stationIds: ['gaza'], departmentIds: [],
    }).expect(201)).body;
    const focusPath = base + '/attachments/workFocus/' + focus.id;
    await editor.post(focusPath).set(browser).send(body).expect(403);
    const attachedToFocus = (await admin.post(focusPath).set(browser).send(body).expect(201)).body;
    await admin.post(focusPath).set(browser).send(body).expect(200);
    expect((await editor.get(focusPath).expect(200)).body).toMatchObject({ editable: false, items: [
      { id: attachedToFocus.id, removable: false },
    ] });
    await support.get(focusPath).expect(403);
    await editor.get(focusPath + '/' + attachedToFocus.id + '/stream').set('Range', 'bytes=0-3').expect(206);
    revoked = true;
    await editor.get(focusPath + '/' + attachedToFocus.id + '/stream').set('Range', 'bytes=0-3').expect(404);
    await editor.post(path).set(browser).send({ ...body, endMs: 4000 }).expect(404);
    await editor.get(path + '/' + id + '/stream').set('Range', 'bytes=0-3').expect(404);
    await editor.get(path).expect(200, { items: [], editable: true });
    await editor.get(focusPath).expect(200, { items: [], editable: false });
    expect(subjects.at(-1)).toBe(editorRow.id);
    await admin.get(path).expect(200, { items: [{ id, startMs: 1000, endMs: 3000, removable: true }], editable: true });
    revoked = false;
    onAvailability = () => db.writeRow('users', editorRow.id, { ...editorRow.d, stationId: 'beirut' }, editorRow.p, null);
    await editor.post(path).set(browser).send({ ...body, endMs: 4500 }).expect(403);
    db.writeRow('users', editorRow.id, { ...editorRow.d, stationId: 'gaza' }, editorRow.p, null);
    await editor.get(path).expect(200, { items: [{ id, startMs: 1000, endMs: 3000, removable: true }], editable: true });
    await editor.delete(path + '/' + id).set(browser).expect(204);
    await editor.get(path + '/' + id + '/stream').expect(404);
  } finally {
    server.close();
    vi.unstubAllEnvs();
    await remote.close();
  }
});


it('withholds archive search passages when access changes while MediaDB is responding', async () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  const upstream = express();
  let beforeResponse: (() => void) | undefined;
  const materialId = 'sensitive-archive-result-fixture';
  upstream.get('/internal/v1/archive/transcripts', (_req, res) => {
    beforeResponse?.();
    res.set('X-Request-Id', 'restricted-upstream-request').json({
      items: [{ materialId, title: 'عنوان أرشيفي مصطنع', state: 'ready', canPlay: true,
        matches: [{ text: 'مقطع نص مصطنع محمي', startMs: 600 }] }],
      nextCursor: null,
    });
  });
  const remote = await listen(upstream);
  vi.stubEnv('MEDIADB_INTERNAL_BASE_URL', remote.baseUrl);
  vi.stubEnv('MEDIADB_ARCHIVE_PRIVATE_KEY', pem);
  const server = await createTestServer();
  try {
    const { db } = server;
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const search = () => editor.get(base + '/transcripts?q=بحث');
    expect((await search().expect(200)).body.items[0]).toMatchObject({ materialId });

    const member = db.getRow('users', 'usr-2')!;
    beforeResponse = () => db.writeRow('users', member.id, { ...member.d, customPermissions: ['!media.view'] }, member.p, null);
    const denied = await search().expect(403);
    expect(denied.text).not.toMatch(/sensitive-archive-result|عنوان أرشيفي|مقطع نص/);
    expect(denied.headers['x-request-id']).not.toBe('restricted-upstream-request');
    db.writeRow('users', member.id, member.d, member.p, null);

    const replacement = generateKeyPairSync('rsa', { modulusLength: 2048 });
    beforeResponse = () => vi.stubEnv('MEDIADB_ARCHIVE_PRIVATE_KEY', replacement.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString());
    const stale = await search().expect(409, { code: 'ARCHIVE_SOURCE_CHANGED' });
    expect(stale.text).not.toContain(materialId);
  } finally {
    server.close();
    vi.unstubAllEnvs();
    await remote.close();
  }
});

it('saves a signing key from settings without exposing it and connects without a restart', async () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privatePem = keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  const upstream = express();
  let fallbackPage = false;
  upstream.get('/internal/v1/archive/capabilities', (req, res) => {
    if (fallbackPage) return res.type('html').send('<html>fixture proxy sign-in</html>');
    const [header, payload, signature] = (req.get('Authorization') || '').slice(7).split('.');
    const valid = signature && verify('RSA-SHA256', Buffer.from(header + '.' + payload), keys.publicKey, Buffer.from(signature, 'base64url'));
    res.status(valid ? 200 : 401).json({ storage: false, transcript: false, play: !!valid });
  });
  const remote = await listen(upstream);
  vi.stubEnv('MEDIADB_INTERNAL_BASE_URL', '');
  vi.stubEnv('MEDIADB_ARCHIVE_PRIVATE_KEY', '');
  vi.stubEnv('MEDIADB_INTERNAL_ALLOWED_ORIGINS', remote.baseUrl);
  const encryptionKey = randomBytes(32).toString('hex');
  const server = await createTestServer({ STORED_SECRETS_KEY: encryptionKey });
  const insecure = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const insecureAdmin = await loginAgent(insecure.app, 'admin@akhbar.tv');
    const endpoint = base + '/settings';
    const save = { origin: remote.baseUrl, privateKey: privatePem };
    await admin.get(base + '/capabilities').expect(200, { enabled: false });
    await editor.get(endpoint).expect(403);
    await editor.put(endpoint).set(browser).send(save).expect(403);
    const operator = server.db.getRow('users', 'usr-2')!;
    const grant = (codes: string[]) => server.db.writeRow('users', operator.id, { ...operator.d, customPermissions: codes }, operator.p, null);
    grant(['system.settings']);
    await editor.get(endpoint).expect(403);
    await editor.get('/api/v1/storage/destinations/configuration').expect(403);
    grant(['system.settings', 'system.archive_manage', 'system.storage_destinations_manage']);
    await editor.get(endpoint).expect(200);
    await editor.get('/api/v1/storage/destinations/configuration').expect(200);
    grant(['system.settings']);
    await editor.get(endpoint).expect(403);
    await admin.put(endpoint).send(save).expect(403);
    await insecureAdmin.put(endpoint).set(browser).send(save).expect(409, { code: 'ARCHIVE_ENCRYPTION_REQUIRED' });
    await admin.put(endpoint).set(browser).send({ ...save, origin: remote.baseUrl + '/other' })
      .expect(400, { code: 'ARCHIVE_ORIGIN_NOT_ALLOWED' });
    await admin.put(endpoint).set(browser).send({ ...save, privateKey: 'missing-key' }).expect(400, { code: 'ARCHIVE_KEY_INVALID' });
    const response = await admin.put(endpoint).set(browser).send(save).expect(200);
    expect(response.body).toMatchObject({ origin: remote.baseUrl, source: 'database', hasKey: true,
      publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() });
    expect(response.body).not.toHaveProperty('privateKey');
    expect(response.text).not.toContain('BEGIN PRIVATE KEY');
    expect((await admin.get(endpoint).expect(200)).text).not.toContain('BEGIN PRIVATE KEY');
    await admin.get(base + '/status').expect(200, { state: 'ready' });
    const capability = await editor.get(base + '/capabilities').expect(200);
    expect(capability.body).toEqual({ enabled: true, storage: false, transcript: false, play: true,
      binding: expect.stringMatching(/^[a-f0-9]{64}$/) });
    await admin.put(endpoint).set(browser).send({ origin: remote.baseUrl }).expect(200);
    await admin.get(base + '/status').expect(200, { state: 'ready' });
    fallbackPage = true;
    await admin.get(base + '/status').expect(200, { state: 'unavailable' });
    await editor.get(base + '/capabilities').expect(503);
    vi.stubEnv('MEDIADB_INTERNAL_ALLOWED_ORIGINS', '');
    await admin.get(base + '/status').expect(200, { state: 'invalid' });
  } finally {
    server.close();
    insecure.close();
    vi.unstubAllEnvs();
    await remote.close();
  }
});

it('keeps authorized archive media usable across metadata, thumbnails and byte ranges', async () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const upstream = express();
  const requests: { method: string; path: string; range?: string; encoding?: string }[] = [];
  upstream.use((req, _res, next) => {
    requests.push({ method: req.method, path: req.path, range: req.get('Range'), encoding: req.get('Accept-Encoding') });
    next();
  });
  const api = '/internal/v1/archive';
  const material = { materialId: 'id:still', title: 'غزة.jpg', contentType: 'image', canPlay: false };
  upstream.get(api + '/materials', (req, res) => res.json({
    items: [
      material,
      { materialId: 'id:legacy', title: 'تقرير اليوم', canPlay: true },
      { materialId: 'id:typed', title: 'صوت المراسل', mediaKind: 'audio', canPlay: true },
      { materialId: 'id:unknown', title: 'مادة قديمة', canPlay: false },
    ],
    total: 4, nextCursor: null, query: req.query.q,
  }));
  upstream.get(api + '/materials/:id', (_req, res) => res.json(material));
  upstream.get(api + '/facets', (_req, res) => res.json({
    categories: ['legacy', { id: 'current', label: 'الأخبار' }], tags: ['غزة'], types: ['image'],
  }));
  upstream.get(api + '/storage/news/entries', (_req, res) => res.json({
    items: [
      { id: 'id:track', kind: 'file', name: 'صوت.MP3', relativePath: 'صوت.MP3', material: null },
      { id: 'id:still', kind: 'file', name: 'غزة.jpg', relativePath: 'غزة.jpg', material },
      { id: 'id:folder', kind: 'folder', name: 'رحلة.mp4', relativePath: 'رحلة.mp4', material: null },
    ],
    nextCursor: 'opaque', coverage: 'provider_index',
  }));
  upstream.get(api + '/materials/:id/thumbnail', (req, res) => {
    if (req.params.id === 'id:bad') return res.type('html').send('<html>gateway fallback</html>');
    return res.type('image/jpeg').set('Cache-Control', 'public, max-age=3600').send(Buffer.from([255, 216, 255, 217]));
  });
  upstream.get(api + '/storage/files/:id/thumbnail', (_req, res) =>
    res.type('image/jpeg').send(Buffer.from([255, 216, 255, 217])));
  upstream.get(api + '/storage/files/:id/stream', (req, res) => {
    res.set('Accept-Ranges', 'bytes');
    if (req.get('Range') === 'bytes=99-') return res.status(416).set('Content-Range', 'bytes */6').end();
    return res.status(req.get('Range') ? 206 : 200).set(req.get('Range') ? { 'Content-Range': 'bytes 0-2/6' } : {})
      .type('audio/mpeg').send(Buffer.from(req.get('Range') ? 'mp3' : 'mp3mp3'));
  });
  const remote = await listen(upstream);
  vi.stubEnv('MEDIADB_INTERNAL_BASE_URL', remote.baseUrl);
  vi.stubEnv('MEDIADB_ARCHIVE_PRIVATE_KEY', keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString());
  const server = await createTestServer();
  try {
    const viewer = await loginAgent(server.app, 'editor@akhbar.tv');
    const items = await viewer.get(base + '/materials').query({ q: 'غزة الا\u0654قصى' }).expect(200);
    expect(items.body).toMatchObject({
      items: [
        { materialId: 'id:still', mediaKind: 'image', contentType: 'image/jpeg', canPlay: false, canThumbnail: true },
        { materialId: 'id:legacy', mediaKind: 'other', canPlay: true, canThumbnail: true },
        { materialId: 'id:typed', mediaKind: 'audio', canPlay: true, canThumbnail: false },
        { materialId: 'id:unknown', mediaKind: 'other', canPlay: false },
      ],
      query: 'غزة الأقصى',
    });
    expect(items.body.items[3]).not.toHaveProperty('canThumbnail');
    const detail = await viewer.get(base + '/materials/id%3Astill').expect(200);
    expect(detail.body).toMatchObject({ mediaKind: 'image', contentType: 'image/jpeg', canPlay: false });
    await viewer.get(base + '/facets').expect(200, {
      categories: [{ id: 'legacy', label: 'legacy' }, { id: 'current', label: 'الأخبار' }], tags: ['غزة'], types: ['image'],
    });
    const storage = await viewer.get(base + '/storage/news/entries').expect(200);
    expect(storage.body).toMatchObject({
      items: [
        { mediaKind: 'audio', contentType: 'audio/mpeg', canPlay: true, canThumbnail: false },
        { mediaKind: 'image', contentType: 'image/jpeg', canPlay: false, canThumbnail: true, material: { mediaKind: 'image', canPlay: false } },
        { id: 'id:folder', kind: 'folder' },
      ],
      nextCursor: 'opaque', coverage: 'provider_index',
    });
    expect(storage.body.items[2]).not.toHaveProperty('canPlay');
    for (const path of ['/materials/id%3Astill/thumbnail', '/storage/files/id%3Astill/thumbnail']) {
      await viewer.get(base + path).set('Range', 'bytes=0-1').expect(200)
        .expect('Content-Type', 'image/jpeg').expect('Cache-Control', 'private, no-store')
        .expect('X-Content-Type-Options', 'nosniff');
      expect(requests.at(-1)).toMatchObject({ method: 'GET', encoding: 'identity' });
      expect(requests.at(-1)?.range).toBeUndefined();
    }
    await viewer.get(base + '/materials/id%3Abad/thumbnail').expect(502, { code: 'ARCHIVE_MEDIA_INVALID' });
    const audio = base + '/storage/files/id%3Atrack/stream';
    await viewer.head(audio).expect(200).expect('Content-Type', 'audio/mpeg').expect('Content-Length', '6');
    expect(requests.at(-1)?.method).toBe('HEAD');
    await viewer.get(audio).set('Range', 'bytes=0-2').expect(206)
      .expect('Content-Type', 'audio/mpeg').expect('Content-Range', 'bytes 0-2/6').expect('Accept-Ranges', 'bytes');
    expect(requests.at(-1)).toMatchObject({ method: 'GET', range: 'bytes=0-2', encoding: 'identity' });
    await viewer.get(audio).set('Range', 'bytes=99-').expect(416).expect('Content-Range', 'bytes */6');
  } finally {
    server.close();
    vi.unstubAllEnvs();
    await remote.close();
  }
});
