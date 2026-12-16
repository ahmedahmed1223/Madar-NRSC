import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { request as nodeRequest } from 'node:http';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sendDueGuestTechnicalInvitations } from '../../src/server/guestTechInvitations';
import { uploadsDir } from '../../src/server/uploads';
import { stationTimeZone } from '../../src/shared/dates';
import { stepTypesOf } from '../../src/shared/productionCards';
import { stationWall } from '../../src/shared/stationTime';
import { createTestServer, listen, loginAgent } from '../helpers';
import { webmFixture } from '../uploadFixtures';
import { createHash } from 'node:crypto';
import { INTAKE_CHUNK_BYTES } from '../../src/shared/intakeChunk';

let fixture: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => { fixture = await createTestServer(); });
afterEach(() => fixture.close());

const headers = { 'X-NRCS-Client': 'web' };
const prefix = '/api/v1/external-intake';
const tokenFrom = (path: string) => path.split('#')[1];

it('resumes at the last acknowledged chunk, validates bytes and replays one receipt until expiry', async () => {
  const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
  const issued = await admin.post(prefix + '/links').set(headers).send({ kind: 'upload' }).expect(200);
  const token = tokenFrom(issued.body.data.path);
  const external = request(fixture.app);
  const first = Buffer.alloc(INTAKE_CHUNK_BYTES);
  first.write('RIFF0000WAVEfmt ');
  const last = Buffer.alloc(Math.ceil(first.length * 3 / 97), 5);
  const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
  const metadata = { token, name: 'resumed.wav', size: first.length + last.length, mime: 'audio/wav', hashes: [hash(first), hash(last)] };
  const progress = () => external.post(prefix + '/upload-progress').set(headers).send(metadata);
  const part = (index: number, data: Buffer) => external.post(prefix + '/upload-chunk').set({
    ...headers, 'X-Madar-Intake': token, 'X-Chunk-Index': String(index), 'Content-Type': 'application/octet-stream',
  }).send(data);
  const finish = () => external.post(prefix + '/upload').set({ ...headers, 'X-Madar-Intake': token, 'X-Intake-Complete': '1' });
  expect((await progress().expect(200)).body.next).toBe(0);
  await part(0, first).expect(200);
  await part(1, Buffer.alloc(last.length)).expect(409);
  expect((await progress().expect(200)).body.next).toBe(1);
  await part(1, last).expect(200);
  const receipt = (await finish().expect(201)).body.receipt;
  expect(receipt).toBeTruthy();
  expect((await finish().expect(200)).body.receipt).toBe(receipt);
  expect((await progress().expect(200)).body.receipt).toBe(receipt);
  await external.post(prefix + '/info').set(headers).send({ token }).expect(410);
  await external.post(prefix + '/upload-progress').set(headers).send({ ...metadata, name: 'second.wav' }).expect(410);
  const rows = fixture.db.listCollection('media').filter(row => row.d.title === metadata.name);
  expect(rows).toHaveLength(1);
  const upload = fixture.db.getUpload(rows[0].d.url.split('/').at(-1))!;
  expect(hash(readFileSync(join(uploadsDir(fixture.config.dataDir), upload.storedName)))).toBe(hash(Buffer.concat([first, last])));
  const key = 'external_intake:' + hash(Buffer.from(token));
  fixture.db.setMeta(key, JSON.stringify({ ...JSON.parse(fixture.db.getMeta(key)!), expiresAt: new Date(0).toISOString() }));
  await progress().expect(410);
  await finish().expect(410);
});

it('accepts an eligible one-time audiovisual upload into the library without a session', async () => {
  const settings = fixture.db.getRow('settings', 'singleton')!;
  fixture.db.writeRow('settings', settings.id, { ...settings.d, storage: { dropbox: { enabled: true } } }, settings.p, null);
  fixture.db.setMeta('storage.dropbox.credentials', JSON.stringify({ creds: { refreshToken: 'mock-storage-connection' } }));
  const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
  const viewer = await loginAgent(fixture.app, 'trainee@akhbar.tv');
  await viewer.post(prefix + '/links').set(headers).send({ kind: 'upload' }).expect(403);
  const created = await admin.post(prefix + '/links').set(headers).send({ kind: 'upload' }).expect(200);
  const token = tokenFrom(created.body.data.path);
  const external = request(fixture.app);
  expect((await external.post(prefix + '/info').set(headers).send({ token }).expect(200)).body.data.kind).toBe('upload');
  const submit = (type: string) => external.post(prefix + '/upload').set({
    ...headers, 'X-Madar-Intake': token, 'X-File-Name': 'original.wav', 'Content-Type': type,
  }).send(Buffer.from('RIFF0000WAVEfmt '));
  await submit('text/html').expect(415);
  await submit('audio/wav').expect(201);
  await submit('audio/wav').expect(410);
  const saved = fixture.db.listCollection('media').find(row => row.d.title === 'original.wav');
  expect(saved?.d).toMatchObject({ mediaType: 'AUDIO', ownerId: 'usr-1', tags: ['رفع خارجي'] });
  const uploadId = saved?.d.url.split('/').at(-1);
  expect(fixture.db.dueCopies('dropbox', 5).map(copy => copy.uploadId)).toContain(uploadId);
});

it('atomically limits successful guestless link issuance for each user', async () => {
  const settings = fixture.db.getRow('settings', 'singleton')!;
  fixture.db.writeRow('settings', settings.id, { ...settings.d, contributorDropLinkDailyLimit: 2 }, settings.p, null);
  const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
  const responses = await Promise.all(Array.from({ length: 3 }, () =>
    admin.post(prefix + '/links').set(headers).send({ kind: 'upload' })));
  expect(responses.map(response => response.status).sort()).toEqual([200, 200, 429]);
  expect(Number(responses.find(response => response.status === 429)?.headers['retry-after'])).toBeGreaterThan(0);
  const editor = await loginAgent(fixture.app, 'editor@akhbar.tv');
  await editor.post(prefix + '/links').set(headers).send({ kind: 'upload' }).expect(200);
});

it('uses the configured expiry while counting expired links until the daily window ends', async () => {
  const settings = fixture.db.getRow('settings', 'singleton')!;
  const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
  const create = (issuer = admin) => issuer.post(prefix + '/links').set(headers).send({ kind: 'upload' });
  const hour = 3_600_000;
  const start = Date.now();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(start);
  try {
    fixture.db.writeRow('settings', settings.id, {
      ...settings.d, contributorDropLinkDailyLimit: 1, contributorDropLinkExpiryHours: 6,
    }, settings.p, null);
    const issued = await create().expect(200);
    const token = tokenFrom(issued.body.data.path);
    expect(Date.parse(issued.body.data.expiresAt)).toBe(start + 6 * hour);
    const info = () => request(fixture.app).post(prefix + '/info').set(headers).send({ token });
    fixture.db.writeRow('settings', settings.id, {
      ...settings.d, contributorDropLinkDailyLimit: 1, contributorDropLinkExpiryHours: 1,
    }, settings.p, null);
    vi.setSystemTime(start + 2 * hour);
    await info().expect(200);
    vi.setSystemTime(start + 6 * hour);
    await info().expect(410);
    await create().expect(429);
    vi.setSystemTime(start + 24 * hour);
    const newSession = await loginAgent(fixture.app, 'admin@akhbar.tv');
    const next = await create(newSession).expect(200);
    expect(Date.parse(next.body.data.expiresAt)).toBe(start + 25 * hour);
  } finally {
    vi.useRealTimers();
  }
});

it('blocks both issuance and redemption when the media module is disabled', async () => {
  const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
  const create = () => admin.post(prefix + '/links').set(headers).send({ kind: 'upload' });
  const issued = await create().expect(200);
  const token = tokenFrom(issued.body.data.path);
  const settings = fixture.db.getRow('settings', 'singleton')!;
  fixture.db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { media: { mode: 'disabled' } } }, settings.p, null);
  await create().expect(403);
  await request(fixture.app).post(prefix + '/info').set(headers).send({ token }).expect(410);
  await request(fixture.app).post(prefix + '/upload').set({
    ...headers, 'X-Madar-Intake': token, 'X-File-Name': 'original.wav', 'Content-Type': 'audio/wav',
  }).send(Buffer.from('RIFF0000WAVEfmt ')).expect(410);
});

it('stores the result on the ticket’s confirmed online guest and prevents replay', async () => {
  const id = 'ep-101';
  const episode = fixture.db.getRow('episodes', id)!;
  fixture.db.writeRow('episodes', id, { ...episode.d, status: 'PREPARING', guests: [{
    guestId: 'gst-1', guestName: 'ضيف الاختبار', bookingStatus: 'CONFIRMED', arrivalStatus: 'CONFIRMED',
    connectionType: 'ZOOM_SKYPE', segmentTopic: 'ملف البرنامج',
  }] }, episode.p, null);
  const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
  const settings = fixture.db.getRow('settings', 'singleton')!;
  fixture.db.writeRow('settings', settings.id, { ...settings.d, contributorDropLinkDailyLimit: 0 }, settings.p, null);
  await admin.post(prefix + '/links').set(headers).send({ kind: 'upload' }).expect(403);
  await admin.post(prefix + '/links').set(headers).send({ kind: 'guest', episodeId: id }).expect(404);
  const issued = await admin.post(prefix + '/links').set(headers).send({ kind: 'guest', guestId: 'gst-1', episodeId: id }).expect(200);
  const token = tokenFrom(issued.body.data.path);
  const external = request(fixture.app);
  const probe = Buffer.alloc(65536);
  const measured = await external.post(prefix + '/speed').set({
    ...headers, 'X-Madar-Intake': token, 'Content-Type': 'application/octet-stream',
  }).send(probe).expect(200);
  expect(measured.body.bytes).toBe(probe.byteLength);
  const submit = (uploadMbps: unknown) => external.post(prefix + '/guest-result').set(headers).send({
    token, camera: true, microphone: true, light: true, uploadMbps,
  });
  fixture.db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { programmes: { mode: 'disabled' } } }, settings.p, null);
  await external.post(prefix + '/info').set(headers).send({ token }).expect(410);
  await submit(4).expect(410);
  expect(fixture.db.getRow('episodes', id)?.d.guests[0].technicalCheckStatus).toBeUndefined();
  fixture.db.writeRow('settings', settings.id, settings.d, settings.p, null);
  await submit(-1).expect(400);
  expect((await submit(4).expect(200)).body.ready).toBe(true);
  await submit(4).expect(410);
  expect(fixture.db.getRow('episodes', id)?.d.guests[0].technicalCheckStatus).toBe('PASSED');
});

it('sends one direct test-check invitation for a confirmed bulletin guest and stores a failed check', async () => {
  const db = fixture.db;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { programmes: { mode: 'disabled' } } }, settings.p, null);
  for (const episode of db.listCollection('episodes')) {
    db.writeRow('episodes', episode.id, { ...episode.d, status: 'CANCELLED' }, episode.p, null);
  }
  const bulletin = db.getRow('bulletins', 'bul-demo-main')!;
  const now = Date.now();
  const zone = stationTimeZone(db.getRow('settings', 'singleton')?.d?.defaultTimezone);
  const scheduled = stationWall(now + 20 * 60_000, zone);
  db.writeRow('bulletins', bulletin.id, { ...bulletin.d, date: scheduled.date, startTime: scheduled.clock.slice(0, 5), status: 'DRAFT', editorId: 'usr-1' }, bulletin.p, null);
  db.writeRow('bulletinStories', 'guest-intake-story', { bulletinId: bulletin.id, id: 'guest-intake-story', type: 'LIVE',
    remoteGuest: { guestId: 'gst-1', confirmed: true } }, 0, null);
  const config = { ...fixture.config, autoGuestTechnicalEmail: true, appUrl: 'https://madar.example.org',
    mail: { host: 'unused', port: 587, secure: false, user: undefined, pass: undefined, from: 'test@example.org' } };
  const messages: string[] = [];
  const deliver = async (_config: unknown, _address: string, content: { text: string }) => { messages.push(content.text); };
  expect(await sendDueGuestTechnicalInvitations(db, config, now, deliver)).toBe(1);
  expect(await sendDueGuestTechnicalInvitations(db, config, now + 60_000, deliver)).toBe(0);
  expect(messages).toHaveLength(1);
  const match = messages[0].match(/https:\/\/madar\.example\.org\/intake#([A-Za-z0-9_-]+)/);
  expect(match).toBeTruthy();
  const checked = await request(fixture.app).post(prefix + '/guest-result').set(headers).send({
    token: match![1], camera: true, microphone: false, light: true, uploadMbps: 4,
  }).expect(200);
  expect(checked.body.ready).toBe(false);
  expect(db.getRow('bulletinStories', 'guest-intake-story')?.d.remoteGuest.check.status).toBe('FAILED');
});


it('attaches a single external work file to the exact task version without media access', async () => {
  const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
  const task = { id: 'tsk-drop', title: 'External evidence', status: 'TODO', priority: 'NORMAL', assigneeId: 'usr-3', creatorId: 'usr-1' };
  fixture.db.writeRow('tasks', task.id, task, 0, 'usr-1');
  const settings = fixture.db.getRow('settings', 'singleton')!;
  fixture.db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { media: { mode: 'disabled' } } }, settings.p, null);
  const create = () => admin.post(prefix + '/links').set(headers).send({ kind: 'work', targetCollection: 'tasks', targetId: task.id });
  const issued = await create().expect(200);
  const token = tokenFrom(issued.body.data.path);
  const external = request(fixture.app);
  await external.post(prefix + '/info').set(headers).send({ token }).expect(200);
  const submit = () => external.post(prefix + '/upload').set({ ...headers, 'X-Madar-Intake': token, 'X-File-Name': 'evidence.pdf', 'Content-Type': 'application/pdf' }).send(Buffer.from('%PDF-1.4 evidence'));
  await submit().expect(201);
  await submit().expect(410);
  const stored = fixture.db.getRow('tasks', task.id)!;
  expect(stored.d.deliverables).toHaveLength(1);
  expect(stored.d.deliverables[0]).toMatchObject({ name: 'evidence.pdf', mimeType: 'application/pdf', addedById: 'usr-1' });
  expect(fixture.db.listCollection('media').some(row => row.d.fileName === 'evidence.pdf')).toBe(false);
  await admin.get(stored.d.deliverables[0].url).expect(200);
  const second = await create().expect(200);
  fixture.db.writeRow('tasks', task.id, { ...stored.d, title: 'Changed' }, stored.p, 'usr-1');
  await external.post(prefix + '/info').set(headers).send({ token: tokenFrom(second.body.data.path) }).expect(410);
  const viewer = await loginAgent(fixture.app, 'trainee@akhbar.tv');
  await viewer.post(prefix + '/links').set(headers).send({ kind: 'work', targetCollection: 'tasks', targetId: task.id }).expect(403);
});


it('shares quotas across work and library links, and rechecks issuer permissions before accepting a file', async () => {
  const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
  fixture.db.writeRow('tasks', 'tsk-revoke', { id: 'tsk-revoke', title: 'Revoke intake', status: 'TODO', priority: 'NORMAL', assigneeId: 'usr-3', creatorId: 'usr-1' }, 0, 'usr-1');
  const settings = fixture.db.getRow('settings', 'singleton')!;
  fixture.db.writeRow('settings', settings.id, { ...settings.d, contributorDropLinkDailyLimit: 1 }, settings.p, null);
  const issued = await admin.post(prefix + '/links').set(headers).send({ kind: 'work', targetCollection: 'tasks', targetId: 'tsk-revoke' }).expect(200);
  await admin.post(prefix + '/links').set(headers).send({ kind: 'upload' }).expect(429);
  const token = tokenFrom(issued.body.data.path);
  const issuer = fixture.db.getRow('users', 'usr-1')!;
  fixture.db.writeRow('users', issuer.id, { ...issuer.d, isActive: false }, issuer.p, null);
  const external = request(fixture.app);
  await external.post(prefix + '/info').set(headers).send({ token }).expect(410);
  await external.post(prefix + '/upload').set({ ...headers, 'X-Madar-Intake': token, 'X-File-Name': 'revoked.txt', 'Content-Type': 'text/plain' }).send(Buffer.from('must not attach')).expect(410);
  expect(fixture.db.getRow('tasks', 'tsk-revoke')!.d.deliverables).toBeUndefined();
});

it('attaches external card files as protected deliverables and enforces the attachment limit', async () => {
  const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
  const stepType = stepTypesOf(fixture.db.getRow('settings', 'singleton')?.d)[0].id;
  const card = { id: 'crd-drop', title: 'Card intake', kind: 'OPERATIONS', status: 'OPEN', priority: 'NORMAL', ownerId: 'usr-1', steps: [{ id: 'stp-drop', title: 'Prepare', type: stepType, status: 'TODO', assigneeId: 'usr-3', complexity: 1 }] };
  fixture.db.writeRow('productionCards', card.id, card, 0, 'usr-1');
  const issued = await admin.post(prefix + '/links').set(headers).send({ kind: 'work', targetCollection: 'productionCards', targetId: card.id }).expect(200);
  const external = request(fixture.app);
  await external.post(prefix + '/upload').set({ ...headers, 'X-Madar-Intake': tokenFrom(issued.body.data.path), 'X-File-Name': 'voice.webm', 'Content-Type': 'audio/webm' }).send(webmFixture).expect(201);
  const saved = fixture.db.getRow('productionCards', card.id)!;
  expect(saved.d.deliverables[0]).toMatchObject({ mimeType: 'audio/webm', uploadedById: 'usr-1' });
  await external.get(saved.d.deliverables[0].url).expect(401);
  fixture.db.writeRow('productionCards', card.id, { ...saved.d, deliverables: Array.from({ length: 20 }, (_, index) => ({ id: `dlv-limit-${index}`, kind: 'link', name: 'Reference', url: 'https://example.com' })) }, saved.p, null);
  await admin.post(prefix + '/links').set(headers).send({ kind: 'work', targetCollection: 'productionCards', targetId: card.id }).expect(403);
});

it('commits one external file and one audit receipt for a concurrent work-ticket retry', async () => {
  const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
  const id = 'tsk-intake-concurrent';
  fixture.db.writeRow('tasks', id, {
    id, title: 'مهمة ميدانية تجريبية', status: 'TODO', priority: 'NORMAL', assigneeId: 'usr-3', creatorId: 'usr-1',
  }, 0, 'usr-1');
  const issuance = await admin.post(prefix + '/links').set(headers).send({
    kind: 'work', targetCollection: 'tasks', targetId: id,
  }).expect(200);
  const token = tokenFrom(issuance.body.data.path);
  const external = request(fixture.app);
  const send = () => external.post(prefix + '/upload').set({
    ...headers, 'X-Madar-Intake': token, 'X-File-Name': 'field.txt', 'Content-Type': 'text/plain',
  }).send(Buffer.from('Synthetic newsroom evidence.'));
  const results = await Promise.all([send(), send()]);
  expect(results.map(result => result.status).sort()).toEqual([201, 410]);
  expect(results.find(result => result.status === 201)?.body).toEqual({ success: true });
  expect(results.find(result => result.status === 410)?.body).not.toHaveProperty('data');
  const saved = fixture.db.getRow('tasks', id)!;
  expect(saved.d.deliverables).toHaveLength(1);
  expect(saved.d.deliverables[0].name).toBe('field.txt');
  const file = fixture.db.getWorkUpload(saved.d.deliverables[0].uploadId)!;
  expect(fixture.db.listWorkUploadsBefore('9999-01-01T00:00:00.000Z').map(row => row.id)).toEqual([file.id]);
  expect(readdirSync(uploadsDir(fixture.dir))).toEqual([file.storedName]);
  expect(readFileSync(join(uploadsDir(fixture.dir), file.storedName), 'utf8')).toBe('Synthetic newsroom evidence.');
  expect(fixture.db.listCollection('auditLogs').filter(row =>
    row.d.actionType === 'INTAKE_UPLOAD_RECEIVED' && row.d.targetId === id)).toHaveLength(1);
  await send().expect(410);
  await external.get(saved.d.deliverables[0].url).set('X-Madar-Intake', token).expect(401);
  expect(fixture.db.getRow('tasks', id)?.v).toBe(saved.v);
});

it.each(['changed', 'expired'] as const)('discards an in-flight work upload when its ticket is %s before the body finishes', async (condition) => {
  const { app, db, dir } = fixture;
  const admin = await loginAgent(app, 'admin@akhbar.tv');
  const external = request(app);
  const id = 'tsk-intake-in-flight';
  const title = 'عنوان عمل خاص تجريبي';
  db.writeRow('tasks', id, {
    id, title, status: 'TODO', priority: 'NORMAL', assigneeId: 'usr-3', creatorId: 'usr-1', stationId: 'gaza',
  }, 0, 'usr-1');
  const issued = await admin.post(prefix + '/links').set(headers).send({
    kind: 'work', targetCollection: 'tasks', targetId: id,
  }).expect(200);
  const token = tokenFrom(issued.body.data.path);
  const info = await external.post(prefix + '/info').set(headers).send({ token }).expect(200);
  expect(Object.keys(info.body.data).sort()).toEqual(['expiresAt', 'kind', 'maxUpload']);
  expect(JSON.stringify(info.body)).not.toContain(title);
  await external.get('/api/v1/data/collections/tasks').set({ ...headers, 'X-Madar-Intake': token }).expect(401);
  const origin = await listen(app);
  const first = Buffer.from('Synthetic first part. ');
  const last = Buffer.from('Synthetic final part.');
  const target = new URL(prefix + '/upload', origin.baseUrl);
  const uploads = uploadsDir(dir);
  const files = () => existsSync(uploads) ? readdirSync(uploads) : [];
  const upload = nodeRequest(target, { method: 'POST', headers: {
    ...headers, 'X-Madar-Intake': token, 'X-File-Name': 'record.txt', 'Content-Type': 'text/plain',
    'Content-Length': first.length + last.length,
  } });
  upload.setTimeout(4_000, () => upload.destroy(new Error('Synthetic upload socket timed out')));
  const result = new Promise<{ status?: number; raw?: string; error?: Error }>((resolve) => {
    upload.on('error', (error) => resolve({ error }));
    upload.on('response', (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (part) => { raw += part; });
      res.on('end', () => resolve({ status: res.statusCode, raw }));
      res.on('error', (error) => resolve({ error }));
    });
  });
  try {
    upload.write(first);
    await expect.poll(() => files().some(name => name.endsWith('.part') &&
      statSync(join(uploads, name), { throwIfNoEntry: false })?.size === first.length)).toBe(true);
    expect(db.listWorkUploadsBefore('9999-01-01T00:00:00.000Z')).toEqual([]);
    const previous = db.getRow('tasks', id)!;
    if (condition === 'changed') {
      const change = await admin.post('/api/v1/data/sync').set(headers).send({
        ops: [{ c: 'tasks', op: 'upsert', id, baseV: previous.v, d: { ...previous.d, title: 'تعديل أثناء استقبال الملف' } }],
      }).expect(200);
      expect(change.body.results[0].ok).toBe(true);
    } else {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(issued.body.data.expiresAt));
    }
    const afterChange = db.getRow('tasks', id)!;
    const unavailable = await external.post(prefix + '/info').set(headers).send({ token }).expect(410);
    expect(unavailable.body).not.toHaveProperty('data');
    upload.end(last);
    const reply = await result;
    expect(reply).not.toHaveProperty('error');
    expect(reply.status).toBe(410);
    expect(JSON.parse(reply.raw!)).toEqual(unavailable.body);
    expect(JSON.stringify(unavailable.body)).not.toContain(id);
    await external.get('/api/v1/data/collections/tasks').set({ ...headers, 'X-Madar-Intake': token }).expect(401);
    expect(db.getRow('tasks', id)).toEqual(afterChange);
    expect(afterChange.d.deliverables ?? []).toHaveLength(0);
    expect(db.listWorkUploadsBefore('9999-01-01T00:00:00.000Z')).toEqual([]);
    expect(files()).toEqual([]);
    expect(db.listCollection('auditLogs').filter(row => row.d.actionType === 'INTAKE_UPLOAD_RECEIVED' && row.d.targetId === id)).toEqual([]);
  } finally {
    vi.useRealTimers();
    upload.destroy();
    await origin.close();
  }
});
