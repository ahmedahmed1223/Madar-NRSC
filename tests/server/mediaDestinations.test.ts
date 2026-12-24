import { mp4Fixture } from '../uploadFixtures';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { destinationBinding, pollMediaDestinations, prepareDestinationUploadFolder } from '../../src/server/mediaDestinations';

const fixture = vi.hoisted(() => ({
  files: new Map<string, { Name: string; IsDir: boolean; Size: number; ModTime: string }[]>(),
  stats: new Map<string, boolean | null>(),
  transfers: [] as string[][],
  uploaded: new Map<string, Buffer>(),
  altered: false,
  unavailable: false,
}));

vi.mock(import('node:child_process'), async original => {
  const actual = await original();
  const { readFileSync } = await import('node:fs');
  const execFile = (file: string, args: string[], options: unknown, done: (error: Error | null, stdout: string) => void) => {
    if (file !== 'rclone') return (actual.execFile as Function)(file, args, options, done);
    fixture.transfers.push(args);
    queueMicrotask(() => {
      if (fixture.unavailable) { done(new Error('transport unavailable'), ''); return; }
      if (args[0] === 'listremotes') {
        done(null, 'drive-news: drive newsroom\n' + 'drive-archive: drive archive\n' + 'dropbox-a: dropbox\n' + 'ftp-office: ftp\n' + 'private-disk: local\n');
        return;
      }
      if (args[0] === 'lsjson' && args.includes('--stat')) {
        const isDir = fixture.stats.has(args[1]) ? fixture.stats.get(args[1]) : true;
        if (isDir === null) done(new Error('directory not found'), '');
        else done(null, JSON.stringify({ IsDir: isDir }));
        return;
      }
      if (args[0] === 'copyto' && !/^[A-Za-z0-9_-]+:[^\\]/.test(args[1])) {
        const data = readFileSync(args[1]);
        if (fixture.altered) data[data.length - 1] ^= 1;
        fixture.uploaded.set(args[2], data);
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
      stdout: Readable.from([fixture.uploaded.get(args[1]) || Buffer.from('%PDF-1.7 fixture')]),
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
const item = (Name: string, Size = 3) => ({ Name, IsDir: false, Size, ModTime: '2026-12-03T12:00:00Z' });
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

it('keeps a named field destination through retry and reports the confirmed account path', async () => {
  const operator = await loginAgent(server.app, 'media@akhbar.tv');
  const owner = (await operator.get('/api/v1/auth/me')).body.user.id;
  const fieldHeaders = { ...headers, 'X-Madar-Upload-Owner': owner, 'X-Madar-Upload-Database': server.db.dbId };
  const bytes = mp4Fixture('abc');
  const plan = { name: 'field-team.mp4', mimeType: 'video/mp4', size: bytes.length,
    clientUploadId: randomUUID(), destination: { id: 'dropbox-a', folder: 'Incoming' } };
  expect((await operator.post(uploads).set(fieldHeaders).send({ ...plan, destination: { id: 'dropbox-b', folder: '' } })).status).toBe(403);
  expect((await operator.post(uploads).set(fieldHeaders).send({ ...plan, destination: { ...plan.destination, binding: 'old-binding' } })).status).toBe(409);
  const started = await operator.post(uploads).set(fieldHeaders).send(plan);
  expect(started.status).toBe(201);
  const id = started.body.data.id as string;
  const path = uploads + '/' + id;
  expect((await operator.post(uploads).set(fieldHeaders).send({ ...plan, destination: { id: 'dropbox-a', folder: 'Other' } })).status).toBe(409);
  expect((await operator.put(path).set(fieldHeaders).set('Content-Type', 'application/octet-stream')
    .set('X-Upload-Offset', '0').set('X-Upload-Sha256', createHash('sha256').update(bytes).digest('hex')).send(bytes)).status).toBe(200);
  const done = await operator.post(path + '/complete').set(fieldHeaders);
  expect(done.status).toBe(200);
  expect(done.body.data.storageLocation).toMatchObject({ provider: 'dropbox', account: 'dropbox-a', path: expect.stringContaining('Newsroom/Incoming/') });
  const retried = await operator.post(uploads).set(fieldHeaders).send(plan);
  expect(retried.body.data.completed).toEqual(done.body.data);
  const locations = await operator.get('/api/v1/storage/locations/' + id);
  expect(locations.body.data).toMatchObject({ local: false, primary: done.body.data.storageLocation });
  const storedName = done.body.data.storageLocation.path.split('/').at(-1);
  fixture.files.set('dropbox-a:Newsroom/Incoming', [item(storedName, bytes.length)]);
  const downloaded = await operator.get(done.body.data.url + '?download=1');
  expect(downloaded.status).toBe(200);
  expect(downloaded.body).toEqual(bytes);
  const other = await loginAgent(server.app, 'reporter@akhbar.tv');
  expect((await other.get(done.body.data.url)).status).toBe(404);
  await other.get(done.body.data.url + '/thumbnail').expect(404);
  // A destination with no native preview must not download an entire video to generate one.
  await operator.get(done.body.data.url + '/thumbnail').expect(204);
  const published = await operator.post('/api/v1/data/sync').set(fieldHeaders).send({ ops: [{ c: 'media', op: 'upsert', id: 'field-' + id,
    d: { id: 'field-' + id, title: 'تغطية ميدانية', mediaType: 'VIDEO', url: done.body.data.url, tags: [] } }] });
  expect(published.body.results[0]).toMatchObject({ ok: true });
});

it('retries destination finalization from the acknowledged offset and records the employee once', async () => {
  const operator = await loginAgent(server.app, 'media@akhbar.tv');
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const bytes = mp4Fixture('test');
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
  fixture.altered = true;
  try {
    await operator.post(target + '/complete').set(headers).expect(502);
  } finally { fixture.altered = false; }
  expect((await operator.get(target)).body.data.offset).toBe(bytes.length);
  const accepted = await operator.post(target + '/complete').set(headers).send({ destination: { id: 'dropbox-b', folder: 'other' } });
  expect(accepted.status).toBe(200);
  expect(accepted.body.data.url).toContain('/dropbox-a/download?folder=Incoming');
  expect(fixture.transfers.at(-1)?.[2]).toBe('dropbox-a:Newsroom/Incoming/fixture.mp4');
  expect((await operator.post(target + '/complete').set(headers)).body.data).toEqual(accepted.body.data);
  expect((await operator.get(url + '/dropbox-a/activity')).status).toBe(403);
  const audit = await admin.get(url + '/dropbox-a/activity');
  expect(audit.body.data.filter((row: { action: string; file: string }) => row.action === 'STORAGE_FILE_UPLOAD' && row.file.endsWith('/fixture.mp4'))).toEqual([
    expect.objectContaining({ employee: expect.any(String), file: 'Incoming/fixture.mp4' }),
  ]);
});

it('uses the permitted station and preserves explicit folders on a shared Drive destination', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const operator = await loginAgent(server.app, 'media@akhbar.tv');
  const config = url + '/configuration';
  const account = server.db.getRow('users', (await admin.get('/api/v1/auth/me')).body.user.id)!;
  server.db.writeRow('users', account.id, { ...account.d, stationId: undefined }, account.p, null);
  const destination = await admin.post(config).set(headers).send({
    label: 'أرشيف بتاريخ المحطة', remote: 'drive-news', stationId: '*', writable: true,
    root: 'Shared/Dated', excludedStationIds: ['main', 'gaza'],
  }).expect(201);
  const id = destination.body.data.id as string;
  const bytes = mp4Fixture('dated');
  const plan = { name: 'coverage.mp4', mimeType: 'video/mp4', size: bytes.length, registerInLibrary: 'catalog' };
  try {
    await operator.post(uploads).set(headers).send({ ...plan, destination: { id, folder: '' } }).expect(404);
    const upload = async (folder: string) => {
      const start = await admin.post(uploads).set(headers).send({ ...plan, destination: { id, folder } }).expect(201);
      const path = uploads + '/' + start.body.data.id;
      await admin.put(path).set(headers).set('Content-Type', 'application/octet-stream')
        .set('X-Upload-Offset', '0').set('X-Upload-Sha256', createHash('sha256').update(bytes).digest('hex')).send(bytes).expect(200);
      const before = fixture.transfers.length;
      const done = await admin.post(path + '/complete').set(headers).expect(200);
      return { receipt: done.body.data, transfers: fixture.transfers.slice(before) };
    };
    const automatic = await upload('');
    const automaticPath = automatic.receipt.storageLocation.path as string;
    expect(automaticPath).toMatch(/^Shared\/Dated\/beirut\/\d{4}\/\d{2}\/\d{2}\/.+-coverage\.mp4$/);
    expect(automatic.transfers[0]).toContain('--stat');
    expect(automatic.transfers.map(args => [args[0], args[0] === 'copyto' ? args[2] : args[1]])).toEqual([
      ['lsjson', 'drive-news:Shared/Dated'],
      ['mkdir', 'drive-news:' + automaticPath.slice(0, automaticPath.lastIndexOf('/'))],
      ['copyto', 'drive-news:' + automaticPath],
    ]);
    const explicit = await upload('Special');
    expect(explicit.receipt.storageLocation.path).toMatch(/^Shared\/Dated\/Special\/.+-coverage\.mp4$/);
    expect(explicit.transfers.map(args => args[0])).toEqual(['copyto']);
    // A destination upload registers the library item on the server. 8.2 also
    // stored a duplicate URL and only the display name of the uploader.
    for (const [receipt, legacy] of [[explicit.receipt, true], [automatic.receipt, false]] as const) {
      const assetId = 'media-' + receipt.id;
      const asset = server.db.getRow('media', assetId)!;
      if (legacy) {
        const old = { ...asset.d, fileUrl: asset.d.url };
        delete old.ownerName;
        server.db.writeRow('media', assetId, old, asset.p, account.id);
      } else {
        expect(asset.d).not.toHaveProperty('fileUrl');
        expect(asset.d.ownerName).toBe(account.d.fullName);
      }
      const row = server.db.getRow('media', assetId)!;
      const trash = async (changes: Record<string, unknown>) => (await admin.post('/api/v1/data/sync').set(headers)
        .send({ ops: [{ c: 'media', id: assetId, op: 'upsert', baseV: row.v,
          d: { ...row.d, ...changes, deletedAt: new Date().toISOString() } }] })).body.results[0];
      expect(await trash({ title: 'عنوان مختلف' })).toMatchObject({ ok: false });
      expect(await trash({ url: '/api/v1/media/files/other' })).toMatchObject({ ok: false });
      expect(await trash({})).toMatchObject({ ok: true });
      const removed = server.db.getRow('media', assetId)!;
      expect(removed.d.deletedAt).toBeTruthy();
      await admin.post('/api/v1/trash/media/' + assetId + '/restore').set(headers).send({ baseV: removed.v }).expect(200);
      expect(server.db.getRow('media', assetId)?.d).toMatchObject({
        url: asset.d.url, title: asset.d.title, ownerId: account.id, deletedAt: null,
      });
    }
  } finally {
    await admin.delete(config + '/' + id).set(headers).expect(200);
    server.db.writeRow('users', account.id, account.d, account.p, null);
  }
});

it('rejects a file or missing rclone root before attempting to create a dated folder', async () => {
  const destination = { ...remote('drive-news', 'gdrive', 'main', true), provider: 'gdrive' as const, root: 'Invalid' };
  const target = 'drive-news:Invalid';
  try {
    for (const [isDir, status] of [[false, 404], [null, 502]] as const) {
      fixture.stats.set(target, isDir);
      const before = fixture.transfers.length;
      await expect(prepareDestinationUploadFolder(destination, 'main/2026/12/11', server.db)).rejects.toMatchObject({ status });
      const [stat] = fixture.transfers.slice(before);
      expect(stat?.slice(0, 2)).toEqual(['lsjson', target]);
      expect(stat).toContain('--stat');
      expect(fixture.transfers).toHaveLength(before + 1);
    }
  } finally {
    fixture.stats.delete(target);
  }
});

it('refuses to redirect an automatic field upload when its operator changes stations', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const operator = await loginAgent(server.app, 'media@akhbar.tv');
  const config = url + '/configuration';
  const destination = await admin.post(config).set(headers).send({
    label: 'رفع المحطات المشترك', remote: 'drive-news', stationId: '*', writable: true, root: 'Shared/Field',
  }).expect(201);
  const id = destination.body.data.id as string;
  const owner = server.db.getRow('users', (await operator.get('/api/v1/auth/me')).body.user.id)!;
  const fieldHeaders = { ...headers, 'X-Madar-Upload-Owner': owner.id, 'X-Madar-Upload-Database': server.db.dbId };
  const bytes = mp4Fixture('station change');
  const plan = {
    name: 'station-change.mp4', mimeType: 'video/mp4', size: bytes.length,
    clientUploadId: randomUUID(), destination: { id, folder: '' },
  };
  const started = await operator.post(uploads).set(fieldHeaders).send(plan).expect(201);
  const path = uploads + '/' + started.body.data.id;
  try {
    await operator.put(path).set(fieldHeaders).set('Content-Type', 'application/octet-stream')
      .set('X-Upload-Offset', '0').set('X-Upload-Sha256', createHash('sha256').update(bytes).digest('hex')).send(bytes).expect(200);
    server.db.writeRow('users', owner.id, { ...owner.d, stationId: 'beirut' }, owner.p, null);
    const before = fixture.transfers.length;
    await operator.get(url + '/' + id).expect(200);
    await operator.post(uploads).set(fieldHeaders).send(plan).expect(409);
    await operator.get(path).set(fieldHeaders).expect(409);
    await operator.post(path + '/complete').set(fieldHeaders).expect(409);
    await operator.delete(path).set(fieldHeaders).expect(404);
    expect(fixture.transfers.slice(before).map(args => args[0])).toEqual(['lsjson']);
  } finally {
    server.db.writeRow('users', owner.id, owner.d, owner.p, null);
    await operator.delete(path).set(fieldHeaders).expect(204);
    await admin.delete(config + '/' + id).set(headers).expect(200);
  }
});

it('downloads and imports a remote file through the server and audits both employee actions', async () => {
  const operator = await loginAgent(server.app, 'media@akhbar.tv');
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const pdf = Buffer.from('%PDF-1.7 fixture');
  fixture.files.set('dropbox-b:Newsroom/Incoming', [item('from-outside.pdf', pdf.length)]);
  const direct = await operator.get(url + '/dropbox-b/download').query({ folder: 'Incoming', name: 'from-outside.pdf' });
  expect(direct.status).toBe(200);
  expect(direct.headers['content-disposition']).toContain('attachment');
  expect(direct.body).toEqual(pdf);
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
    folder: 'Incoming', enabled: true, catalog: true, kind: 'video', recipient: { type: 'department', id: 'montage' },
  })).status).toBe(200);
  await pollMediaDestinations(server.db);
  const notices = () => server.db.listCollection('notifications').filter(row => row.d.title === 'مواد جديدة في dropbox-a');
  expect(notices()).toHaveLength(0);
  fixture.files.set(folderPath, [item('old.mp4'), item('from-dropbox.mp4'), item('ignored.pdf')]);
  await pollMediaDestinations(server.db);
  await pollMediaDestinations(server.db);
  expect(server.db.listCollection('media').filter(row => row.d.originalName === 'from-dropbox.mp4')).toHaveLength(1);
  expect(server.db.listCollection('media').filter(row => row.d.originalName === 'old.mp4')).toHaveLength(0);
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
      expect.objectContaining({ id: first.body.data.id, label: 'مجلد النشرات', stationId: 'gaza', provider: 'gdrive', writable: true }),
      expect.objectContaining({ id: second.body.data.id, label: 'مجلد الأرشيف', stationId: 'gaza', provider: 'gdrive', writable: true }),
    ]));
    await operator.get(url + '/' + second.body.data.id).expect(200);
    expect(fixture.transfers.at(-1)?.slice(0, 2)).toEqual(['lsjson', 'drive-archive:News']);
  } finally {
    await admin.delete(configuration + '/' + first.body.data.id).set(headers).expect(200);
    await admin.delete(configuration + '/' + second.body.data.id).set(headers).expect(200);
  }
  await operator.get(url + '/' + second.body.data.id).expect(404);
});


it('limits a single-station destination by role and rechecks changed exclusions for existing sessions', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const employee = await loginAgent(server.app, 'media@akhbar.tv');
  const otherStation = await loginAgent(server.app, server.db.getRow('users', 'usr-6')!.d.email);
  const config = url + '/configuration';
  const draft = { label: 'رفع مخصص لغزة', remote: 'drive-news', stationId: 'gaza', writable: true, root: 'Shared/LocalOnly' };
  await admin.post(config).set(headers).send({ ...draft, excludedStationIds: ['main'] }).expect(400);
  const added = await admin.post(config).set(headers).send({ ...draft, excludedRoleIds: ['role-media'] }).expect(201);
  const id = added.body.data.id;
  const path = url + '/' + id;
  try {
    const setRoles = async (excludedRoleIds: string[]) => {
      const { editVersion: version } = (await admin.get(config)).body.data.destinations.find((item: { id: string }) => item.id === id);
      await admin.put(config + '/' + id).set(headers).send({ version, label: draft.label, writable: true, excludedRoleIds }).expect(200);
    };
    await employee.get(path).expect(404);
    await setRoles([]);
    await employee.get(path).expect(200);
    await otherStation.get(path).expect(404);
    await setRoles(['role-media']);
    await employee.get(path).expect(404);
    await employee.post(path + '/entry').set(headers).send({ operation: 'mkdir', folder: '', name: 'محاولة' }).expect(404);
  } finally {
    await admin.delete(config + '/' + id).set(headers).expect(200);
  }
});

it('shares one destination across stations while enforcing station and role exceptions on direct access', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const gaza = await loginAgent(server.app, 'media@akhbar.tv');
  const beirutRow = server.db.getRow('users', 'usr-6')!;
  const beirut = await loginAgent(server.app, beirutRow.d.email);
  const config = url + '/configuration';
  const settings = await admin.get(config).expect(200);
  expect(settings.body.data.allStations).toBe(true);
  const draft = { label: 'وسائط المحطات', remote: 'drive-news', stationId: '*', writable: false, root: 'Shared/Team' };
  const first = await admin.post(config).set(headers).send({ ...draft, excludedStationIds: ['beirut'] }).expect(201);
  const second = await admin.post(config).set(headers).send({ ...draft, root: 'Shared/Editors', excludedRoleIds: ['role-media'] }).expect(201);
  const stationPath = url + '/' + first.body.data.id;
  const rolesPath = url + '/' + second.body.data.id;
  try {
    await gaza.get(stationPath).expect(200);
    await gaza.post(stationPath + '/entry').set(headers).send({ operation: 'mkdir', folder: '', name: 'محاولة' }).expect(403);
    await beirut.get(stationPath).expect(404);
    await beirut.get(stationPath + '/download').query({ folder: '', name: 'محاولة.pdf' }).expect(404);
    await gaza.get(rolesPath).expect(404);
    await beirut.get(rolesPath).expect(200);
    await admin.post(config).set(headers).send({ ...draft, excludedRoleIds: ['unknown-role'] }).expect(400);
    await admin.post(config).set(headers).send({ ...draft, excludedStationIds: ['gaza', 'beirut', 'main'] }).expect(400);
    const roleList = (await admin.get(config).expect(200)).body.data.destinations;
    expect(roleList).toContainEqual(expect.objectContaining({ id: second.body.data.id, excludedRoleIds: ['role-media'] }));
    server.db.writeRow('users', beirutRow.id, { ...beirutRow.d, role: 'ADMIN', stationId: 'beirut' }, beirutRow.p, null);
    await beirut.post(config).set(headers).send({ ...draft, root: 'Shared/Unauthorized' }).expect(403);
    await beirut.post(config + '/accounts').set(headers).send({}).expect(403);
    await beirut.post(config + '/accounts/dropbox/members').set(headers).send({}).expect(403);
    await beirut.put(config + '/accounts/drive-news').set(headers).send({}).expect(403);
    await beirut.delete(config + '/accounts/drive-news').set(headers).expect(403);

  } finally {
    server.db.writeRow('users', beirutRow.id, beirutRow.d, beirutRow.p, null);
    await admin.delete(config + '/' + first.body.data.id).set(headers).expect(200);
    await admin.delete(config + '/' + second.body.data.id).set(headers).expect(200);
  }
});

it('recommends scoped upload defaults without expanding access or changing destination paths', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const gaza = await loginAgent(server.app, 'media@akhbar.tv');
  const beirutRow = server.db.getRow('users', 'usr-6')!;
  const beirut = await loginAgent(server.app, beirutRow.d.email);
  const settings = server.db.getRow('settings', 'singleton')!;
  const config = url + '/configuration';
  const field = { label: 'وارد المحطة', remote: 'drive-news', stationId: 'gaza', root: 'Incoming', writable: true };
  const targets: string[] = [];
  async function add(body: object) {
    const result = await admin.post(config).set(headers).send({ ...field, ...body }).expect(201);
    const id: string = result.body.data.id;
    targets.push(id);
    return id;
  }
  const list = async () => (await gaza.get(url).expect(200)).body.data;
  server.db.writeRow('settings', settings.id, { ...settings.d, departments: [
    { id: 'montage', name: 'المونتاج' },
    { id: 'beirut-desk', name: 'إنتاج بيروت', stationIds: ['beirut'] },
    { id: 'beirut-stage', parentId: 'beirut-desk', name: 'استديو بيروت' },
  ] }, settings.p, null);
  try {
    await admin.post(config).set(headers).send({ ...field, stationId: '*', uploadDefault: 'station' }).expect(400);
    await admin.post(config).set(headers).send({ ...field, writable: false, uploadDefault: 'station' }).expect(400);
    await admin.post(config).set(headers).send({ ...field, uploadDefault: 'department', uploadDepartmentId: 'beirut-stage' }).expect(400);
    const station = await add({ uploadDefault: 'station' });
    const department = await add({ label: 'مونتاج المحطة', root: 'Montage', uploadDefault: 'department', uploadDepartmentId: 'montage' });
    const alternate = await add({ label: 'المواد الجديدة', root: 'Next' });
    const route = config + '/' + alternate + '/upload-default';
    const before = await list();
    expect(before).toContainEqual(expect.objectContaining({ id: station, recommended: 'station' }));
    expect(before).toContainEqual(expect.objectContaining({ id: department, recommended: 'department' }));
    expect((await beirut.get(url).expect(200)).body.data).not.toContainEqual(expect.objectContaining({ id: department }));
    await gaza.put(route).set(headers).send({ uploadDefault: 'station' }).expect(403);
    await admin.put(route).set(headers).send({ uploadDefault: 'station' }).expect(200);
    const after = await list();
    expect(after.filter((item: { recommended?: string }) => item.recommended === 'station')).toEqual([
      expect.objectContaining({ id: alternate, root: 'Next', binding: before.find((item: { id: string }) => item.id === alternate).binding }),
    ]);
    await admin.put(route).set(headers).send({ uploadDefault: null }).expect(200);
    expect((await list()).find((item: { id: string }) => item.id === alternate)).not.toHaveProperty('recommended');
    const archived = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', archived.id, { ...archived.d, departments: [{ id: 'montage', name: 'المونتاج', archived: true }] }, archived.p, null);
    expect((await list()).find((item: { id: string }) => item.id === department)).not.toHaveProperty('recommended');
  } finally {
    for (const id of targets) await admin.delete(config + '/' + id).set(headers).expect(200);
    server.db.writeRow('settings', settings.id, settings.d, settings.p, null);
  }
});


it('exposes FTP destinations and keeps library links intact during file explorer operations', async () => {
  const original = process.env.MADAR_MEDIA_DESTINATIONS!;
  const ftp = remote('ftp-office', 'ftp', 'gaza', true);
  const stationAlias = { ...ftp, id: 'ftp-beirut', stationId: 'beirut' };
  const folderAlias = { ...ftp, id: 'ftp-nested', stationId: 'beirut', root: 'Newsroom/Folder' };
  process.env.MADAR_MEDIA_DESTINATIONS = JSON.stringify([...JSON.parse(original), ftp, stationAlias, folderAlias]);
  const source = 'ftp-office:Newsroom';
  fixture.files.set(source, [item('clip.mp4'), { ...item('Folder'), IsDir: true }]);
  fixture.files.set(source + '/Folder', [{ ...item('Nested'), IsDir: true }]);
  fixture.files.set(source + '/Folder/Nested', []);
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const employee = await loginAgent(server.app, 'media@akhbar.tv');
  const post = (agent: typeof admin, operation: string, name: string, extra: object = {}) =>
    agent.post(url + '/ftp-office/entry').set(headers).send({ operation, folder: '', name, ...extra });
  const key = 'storage.upload.destination.ftp-test-clip';
  const profile = server.db.getRow('users', 'usr-7')!;
  server.db.writeRow('users', profile.id, { ...profile.d,
    customPermissions: ['media.view', 'media.upload', '!media.delete'] }, profile.p, null);
  try {
    const configuration = await admin.get(url + '/configuration').expect(200);
    expect(JSON.stringify(configuration.body)).toContain('ftp-office');
    expect((await employee.get(url).expect(200)).body.data).toContainEqual(expect.objectContaining({ id: 'ftp-office', provider: 'ftp' }));
    await post(employee, 'copy-file', 'clip.mp4', { nextFolder: 'Folder' }).expect(403);
    await post(admin, 'copy-file', 'clip.mp4', { nextFolder: 'Folder' }).expect(200);
    expect(fixture.transfers.at(-1)?.slice(0, 4)).toEqual(['copyto', source + '/clip.mp4', source + '/Folder/clip.mp4', '--immutable']);
    await post(admin, 'move-folder', 'Folder', { nextFolder: 'Folder/Nested' }).expect(400);
    await post(admin, 'delete-folder', 'Folder').expect(400);
    const reference = { id: 'ftp-office', binding: destinationBinding({ ...ftp, provider: 'ftp' }), folder: '', name: 'clip.mp4' };
    server.db.setMeta(key, JSON.stringify(reference));
    await post(admin, 'delete-file', 'clip.mp4').expect(409);
    await admin.post(url + '/ftp-beirut/entry').set(headers).send({ operation: 'delete-file', folder: '', name: 'clip.mp4' }).expect(409);
    await admin.post(url + '/ftp-beirut/entry').set(headers).send({ operation: 'rename-file', folder: '', name: 'clip.mp4', nextName: 'new.mp4' }).expect(409);
    await post(admin, 'move-file', 'clip.mp4', { nextFolder: 'Folder' }).expect(200);
    expect(JSON.parse(server.db.getMeta(key)!)).toEqual({ ...reference, folder: 'Folder' });
    await admin.post(url + '/ftp-nested/entry').set(headers).send({ operation: 'delete-file', folder: '', name: 'clip.mp4' }).expect(409);
    await post(admin, 'rename-folder', 'Folder', { nextName: 'Moved' }).expect(200);
    expect(JSON.parse(server.db.getMeta(key)!)).toEqual({ ...reference, folder: 'Moved' });
  } finally {
    process.env.MADAR_MEDIA_DESTINATIONS = original;
    server.db.writeRow('users', profile.id, profile.d, profile.p, null);
  }
});

it('edits a saved destination without changing its binding, default or folder watches', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const config = url + '/configuration';
  const created = await admin.post(config).set(headers).send({
    label: 'قديم', stationId: 'main', remote: 'dropbox-a', root: 'EditFixture', writable: true, uploadDefault: 'station',
  }).expect(201);
  const id = created.body.data.id;
  const destination = url + '/' + id;
  const saved = async () => (await admin.get(config).expect(200)).body.data.destinations.find((row: { id: string }) => row.id === id);
  const listing = async () => (await admin.get(url).expect(200)).body.data.find((row: { id: string }) => row.id === id);
  const submit = (body: object) => admin.put(config + '/' + id).set(headers).send(body);
  try {
    await admin.put(destination + '/watch').set(headers).send({ enabled: true, folder: '' }).expect(200);
    const current = await saved();
    const binding = (await listing()).binding;
    const before = fixture.transfers.length;
    await submit({ label: 'من دون نسخة', writable: true }).expect(400);
    const updated = await submit({ version: current.editVersion, label: 'اسم العرض الجديد', writable: true }).expect(200);
    const version = updated.body.data.editVersion;
    expect(version).not.toBe(current.editVersion);
    await submit({ version: current.editVersion, label: 'تعديل قديم', writable: true }).expect(409);
    await submit({ version, label: 'مسار جديد', writable: true, root: 'DifferentFolder' }).expect(400);
    await submit({ version, label: 'استثناء غير مناسب', writable: true, excludedStationIds: ['gaza'] }).expect(400);
    expect(fixture.transfers).toHaveLength(before);
    expect(await saved()).toMatchObject({ id, label: 'اسم العرض الجديد', uploadDefault: 'station', editVersion: version });
    await submit({ version, label: 'للقراءة', writable: false }).expect(200);
    expect(await saved()).not.toHaveProperty('uploadDefault');
    expect(await listing()).toMatchObject({ id, label: 'للقراءة', binding, writable: false });
    const opened = await admin.get(destination).expect(200);
    expect(opened.body.data.watches).toHaveLength(1);
    const audit = await admin.get(destination + '/activity').expect(200);
    const events = audit.body.data.filter((event: { action: string }) => event.action === 'STORAGE_DESTINATION_UPDATED');
    const adminName = server.db.listCollection('users').find(row => row.d.email === 'admin@akhbar.tv')!.d.fullName;
    expect(events).toHaveLength(2);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ employee: adminName, file: 'اسم العرض' }),
      expect.objectContaining({ employee: adminName, file: 'اسم العرض، تحويل إلى القراءة فقط، إلغاء التعيين الافتراضي للرفع' }),
    ]));
  } finally {
    await admin.delete(config + '/' + id).set(headers).expect(200);
  }
});

it('restricts edit scope and validates shared destination exclusions without disconnecting', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const gaza = await loginAgent(server.app, 'media@akhbar.tv');
  const config = url + '/configuration';
  const shared = await admin.post(config).set(headers).send({
    label: 'مشتركة', stationId: '*', remote: 'dropbox-a', root: 'SharedEditFixture', writable: false, excludedStationIds: ['gaza'],
  }).expect(201);
  const id = shared.body.data.id;
  const endpoint = config + '/' + id;
  const row = async (rowId: string) => (await admin.get(config).expect(200)).body.data.destinations.find((d: { id: string }) => d.id === rowId);
  const staff = server.db.getRow('users', 'usr-6')!;
  const beirut = await loginAgent(server.app, staff.d.email);
  try {
    const version = (await row(id)).editVersion;
    expect(await row('dropbox-a')).not.toHaveProperty('editVersion');
    await admin.put(config + '/dropbox-a').set(headers).send({ version, label: 'تغيير إعداد الخادم', writable: true }).expect(404);
    await gaza.put(endpoint).set(headers).send({ version, label: 'دون صلاحية', writable: true }).expect(403);
    server.db.writeRow('users', staff.id, { ...staff.d, role: 'ADMIN', stationId: 'beirut' }, staff.p, null);
    await beirut.put(endpoint).set(headers).send({ version, label: 'خارج النطاق', writable: true }).expect(404);
    const draft = { version, label: 'مشتركة محدثة', writable: false };
    await admin.put(endpoint).set(headers).send({ ...draft, excludedRoleIds: ['unknown-role'] }).expect(400);
    await admin.put(endpoint).set(headers).send({ ...draft, excludedStationIds: ['gaza', 'beirut', 'main'] }).expect(400);
    const changed = await admin.put(endpoint).set(headers).send(draft).expect(200);
    await gaza.get(url + '/' + id).expect(404);
    await admin.put(endpoint).set(headers).send({
      ...draft, version: changed.body.data.editVersion, excludedStationIds: [], excludedRoleIds: [],
    }).expect(200);
    await gaza.get(url + '/' + id).expect(200);
    const currentVersion = (await row(id)).editVersion;
    const races = await Promise.all(['الخيار الأول', 'الخيار الثاني'].map(label =>
      admin.put(endpoint).set(headers).send({ version: currentVersion, label, writable: false })));
    expect(races.map(result => result.status).sort()).toEqual([200, 409]);
    expect((await row(id)).editVersion).toBe(races.find(result => result.status === 200)?.body.data.editVersion);
  } finally {
    server.db.writeRow('users', staff.id, staff.d, staff.p, null);
    await admin.delete(endpoint).set(headers).expect(200);
  }
});
