import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { pollMediaDestinations } from '../../src/server/mediaDestinations';

const fixture = vi.hoisted(() => ({
  files: new Map<string, { Name: string; IsDir: boolean; Size: number; ModTime: string }[]>(),
  transfers: [] as string[][],
  unavailable: false,
}));

vi.mock(import('node:child_process'), async original => {
  const actual = await original();
  const execFile = (file: string, args: string[], options: unknown, done: (error: Error | null, stdout: string) => void) => {
    if (file !== 'rclone') return (actual.execFile as Function)(file, args, options, done);
    fixture.transfers.push(args);
    queueMicrotask(() => {
      if (fixture.unavailable) { done(new Error('transport unavailable'), ''); return; }
      if (args[0] === 'listremotes') {
        done(null, 'drive-news: drive newsroom\n' + 'drive-archive: drive archive\n' + 'dropbox-a: dropbox\n' + 'private-disk: local\n');
        return;
      }
      done(null, args[0] === 'lsjson' ? JSON.stringify(fixture.files.get(args[1]) || []) : '');
    });
  };
  Object.defineProperty(execFile, Symbol.for('nodejs.util.promisify.custom'), {
    value: (file: string, args: string[], options: unknown) => new Promise((resolve, reject) => {
      execFile(file, args, options, (error, stdout) => error ? reject(error) : resolve({ stdout }));
    }),
  });
  const spawn = (file: string, args: string[], options: unknown) => {
    if (file !== 'rclone') return (actual.spawn as Function)(file, args, options);
    const child = Object.assign(new EventEmitter(), {
      exitCode: null as number | null,
      kill: vi.fn(),
      stdout: Readable.from([Buffer.from('abc')]),
    });
    child.stdout.once('end', () => { child.exitCode = 0; child.emit('close', 0); });
    return child;
  };
  return { ...actual, execFile: execFile as typeof actual.execFile, spawn: spawn as typeof actual.spawn };
});

const url = '/api/v1/storage/destinations';
const uploads = '/api/v1/media/resumable';
const headers = { 'X-NRCS-Client': 'web' };
let server: Awaited<ReturnType<typeof createTestServer>>;

const remote = (id: string, provider: string, stationId: string, writable: boolean) => ({
  id, label: id, provider, stationId, writable, remote: id, root: 'Newsroom',
});
const item = (Name: string) => ({ Name, IsDir: false, Size: 3, ModTime: '2026-12-03T12:00:00Z' });
beforeAll(async () => {
  vi.stubEnv('MADAR_MEDIA_DESTINATIONS', JSON.stringify([
    remote('dropbox-a', 'dropbox', 'gaza', true), remote('dropbox-b', 'dropbox', 'gaza', false),
    remote('smb-a', 'smb', 'gaza', true), remote('drive-a', 'gdrive', 'beirut', true),
  ]));
  server = await createTestServer();
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', settings.id, { ...settings.d, stationGroups: [], stations: [
    { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] }, { id: 'main', name: 'المركز', isMain: true },
  ] }, settings.p, null);
  for (const [id, stationId] of [['usr-7', 'gaza'], ['usr-6', 'beirut']]) {
    const row = server.db.getRow('users', id)!;
    server.db.writeRow('users', id, { ...row.d, stationId, departmentId: 'montage', customPermissions: ['media.view', 'media.upload'] }, row.p, null);
  }
});
afterAll(() => { server.close(); vi.unstubAllEnvs(); });

it('lists separate accounts within a station and validates write access and folder scope', async () => {
  const operator = await loginAgent(server.app, 'media@akhbar.tv');
  const listing = await operator.get(url);
  expect(listing.body.data.map((d: { id: string }) => d.id)).toEqual(['dropbox-a', 'dropbox-b', 'smb-a']);
  expect(listing.body.data[0]).not.toHaveProperty('remote');
  expect((await operator.get(url + '/drive-a')).status).toBe(404);
  expect((await operator.get(url + '/dropbox-a').query({ folder: '../outside' })).status).toBe(400);
  expect((await operator.post(url + '/dropbox-b/entry').set(headers).send({ operation: 'mkdir', folder: '', name: 'وردية' })).status).toBe(403);
  expect((await operator.post(url + '/dropbox-a/entry').set(headers).send({ operation: 'mkdir', folder: '', name: 'وردية' })).status).toBe(200);
  expect(fixture.transfers.at(-1)?.slice(0, 2)).toEqual(['mkdir', 'dropbox-a:Newsroom/وردية']);
});

it('retries destination finalization from the acknowledged offset and records the employee once', async () => {
  const operator = await loginAgent(server.app, 'media@akhbar.tv');
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const bytes = Buffer.from('test');
  const started = await operator.post(uploads).set(headers).send({
    name: 'fixture.mp4', mimeType: 'video/mp4', size: bytes.length, destination: { id: 'dropbox-a', folder: 'Incoming' },
  });
  expect(started.status).toBe(201);
  const target = uploads + '/' + started.body.data.id;
  expect((await operator.put(target).set(headers).set('Content-Type', 'application/octet-stream')
    .set('X-Upload-Offset', '0').set('X-Upload-Sha256', createHash('sha256').update(bytes).digest('hex')).send(bytes)).status).toBe(200);
  fixture.unavailable = true;
  expect((await operator.post(target + '/complete').set(headers)).status).toBe(502);
  fixture.unavailable = false;
  expect((await operator.get(target)).body.data.offset).toBe(bytes.length);
  const accepted = await operator.post(target + '/complete').set(headers).send({ destination: { id: 'dropbox-b', folder: 'other' } });
  expect(accepted.status).toBe(200);
  expect(accepted.body.data.url).toContain('/dropbox-a/download?folder=Incoming');
  expect(fixture.transfers.at(-1)?.[2]).toBe('dropbox-a:Newsroom/Incoming/fixture.mp4');
  expect((await operator.post(target + '/complete').set(headers)).body.data).toEqual(accepted.body.data);
  expect((await operator.get(url + '/dropbox-a/activity')).status).toBe(403);
  const audit = await admin.get(url + '/dropbox-a/activity');
  expect(audit.body.data.filter((row: { action: string }) => row.action === 'STORAGE_FILE_UPLOAD')).toEqual([
    expect.objectContaining({ employee: expect.any(String), file: 'Incoming/fixture.mp4' }),
  ]);
});

it('downloads and imports a remote file through the server and audits both employee actions', async () => {
  const operator = await loginAgent(server.app, 'media@akhbar.tv');
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  fixture.files.set('dropbox-b:Newsroom/Incoming', [item('from-outside.pdf')]);
  const direct = await operator.get(url + '/dropbox-b/download').query({ folder: 'Incoming', name: 'from-outside.pdf' });
  expect(direct.status).toBe(200);
  expect(direct.headers['content-disposition']).toContain('attachment');
  expect(direct.body).toEqual(Buffer.from('abc'));
  const imported = await operator.post(url + '/dropbox-b/import').set(headers).send({ folder: 'Incoming', name: 'from-outside.pdf' });
  expect(imported.status).toBe(201);
  const linked = await operator.get(imported.body.data.url);
  expect(linked.status).toBe(200);
  const history = await admin.get(url + '/dropbox-b/activity');
  expect(history.body.data).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: 'STORAGE_FILE_IMPORT', file: 'Incoming/from-outside.pdf' }),
    expect.objectContaining({ action: 'STORAGE_FILE_DOWNLOAD', file: 'Incoming/from-outside.pdf' }),
  ]));
});

it('baselines a watched folder, detects outside arrivals and notifies only eligible department members once', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const folderPath = 'dropbox-a:Newsroom/Incoming';
  fixture.files.set(folderPath, [item('old.mp4')]);
  expect((await admin.put(url + '/dropbox-a/watch').set(headers).send({
    folder: 'Incoming', enabled: true, kind: 'video', recipient: { type: 'department', id: 'montage' },
  })).status).toBe(200);
  await pollMediaDestinations(server.db);
  const notices = () => server.db.listCollection('notifications').filter(row => row.d.title === 'مواد جديدة في dropbox-a');
  expect(notices()).toHaveLength(0);
  fixture.files.set(folderPath, [item('old.mp4'), item('from-dropbox.mp4'), item('ignored.pdf')]);
  await pollMediaDestinations(server.db);
  await pollMediaDestinations(server.db);
  const detections = server.db.listCollection('auditLogs').filter(row => row.d.actionType === 'STORAGE_FILE_DISCOVERED');
  expect(detections.map(row => row.d)).toEqual([
    expect.objectContaining({ details: 'Incoming/from-dropbox.mp4', userId: 'system' }),
  ]);
  expect(notices().map(row => row.d)).toEqual([
    expect.objectContaining({ userId: 'usr-7', message: expect.stringContaining('from-dropbox.mp4'), linkUrl: '/media/storage/dropbox-a/Incoming' }),
  ]);
});


it('lets system admins register two separate Drive accounts and test the configured folder', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const operator = await loginAgent(server.app, 'media@akhbar.tv');
  const configuration = url + '/configuration';
  const list = await admin.get(configuration).expect(200);
  expect(list.body.data.accounts).toEqual(expect.arrayContaining([
    { remote: 'drive-news', provider: 'gdrive' }, { remote: 'drive-archive', provider: 'gdrive' },
  ]));
  expect(list.body.data.accounts.some((account: { remote: string }) => account.remote === 'private-disk')).toBe(false);
  await operator.get(configuration).expect(403);
  const draft = { label: 'مجلد النشرات', remote: 'drive-news', stationId: 'gaza', root: 'News', writable: true };
  await admin.post(configuration + '/test').set(headers).send(draft).expect(200);
  expect(fixture.transfers.at(-1)?.slice(0, 2)).toEqual(['lsjson', 'drive-news:News']);
  await admin.post(configuration + '/test').set(headers).send({ ...draft, remote: 'private-disk' }).expect(400);
  const first = await admin.post(configuration).set(headers).send(draft).expect(201);
  const second = await admin.post(configuration).set(headers).send({ ...draft, remote: 'drive-archive', label: 'مجلد الأرشيف' }).expect(201);
  try {
    await admin.post(configuration).set(headers).send(draft).expect(409);
    const destinations = (await operator.get(url).expect(200)).body.data;
    expect(destinations).toEqual(expect.arrayContaining([
      { id: first.body.data.id, label: 'مجلد النشرات', stationId: 'gaza', provider: 'gdrive', writable: true },
      { id: second.body.data.id, label: 'مجلد الأرشيف', stationId: 'gaza', provider: 'gdrive', writable: true },
    ]));
    await operator.get(url + '/' + second.body.data.id).expect(200);
    expect(fixture.transfers.at(-1)?.slice(0, 2)).toEqual(['lsjson', 'drive-archive:News']);
  } finally {
    await admin.delete(configuration + '/' + first.body.data.id).set(headers).expect(200);
    await admin.delete(configuration + '/' + second.body.data.id).set(headers).expect(200);
  }
  await operator.get(url + '/' + second.body.data.id).expect(404);
});
