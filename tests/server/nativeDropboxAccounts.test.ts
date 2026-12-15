import { mp4Fixture } from '../uploadFixtures';
import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { createTestServer, loginAgent } from '../helpers';

const destinationRoute = '/api/v1/storage/destinations';
const configuration = destinationRoute + '/configuration';
const mutation = { 'X-NRCS-Client': 'web' };
const first = { token: 'rb-A', access: 'access-A', namespace: '100', member: '', id: 'dbid:alpha', folder: '/Editorial' };
const second = { token: 'rb-B', access: 'access-B', namespace: '200', member: 'dbmid:bravo', id: 'dbid:bravo', folder: '/Studio' };

afterEach(() => vi.unstubAllGlobals());

it('probes a root destination without writing and uploads a 68-byte image to an Arabic main station from an unassigned admin', async () => {
  const files = new Set<string>();
  const server = await createTestServer({ STORED_SECRETS_KEY: '7a'.repeat(32) });
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  expect(bytes.length).toBe(68);
  let failure: 'scope' | 'unknown' | undefined;
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (target: string | URL | Request, init?: RequestInit) => {
    const url = new URL(target instanceof Request ? target.url : target);
    if (!['api.dropboxapi.com', 'content.dropboxapi.com'].includes(url.hostname)) return realFetch(target, init);
    const headers = new Headers(init?.headers);
    if (url.pathname === '/oauth2/token') return Response.json({ access_token: 'test-token' });
    if (url.pathname === '/2/users/get_current_account') return Response.json({
      account_id: 'dbid:fixture', name: { display_name: 'Account' },
      root_info: { '.tag': 'team', root_namespace_id: '100', home_namespace_id: '101' },
    });
    expect(headers.has('dropbox-api-path-root')).toBe(false);
    expect(headers.has('dropbox-api-select-user')).toBe(false);
    const arg = headers.get('dropbox-api-arg');
    const { path } = JSON.parse(arg || String(init?.body));
    if (url.pathname === '/2/files/list_folder') return Response.json({ entries: [], has_more: false });
    if (url.pathname === '/2/files/get_metadata') {
      if (files.has(path)) return Response.json({ '.tag': 'folder' });
      return Response.json({ error_summary: 'path/...', error: { '.tag': 'path', path: { '.tag': 'not_found' } } }, { status: 409 });
    }
    if (url.pathname === '/2/files/create_folder_v2') {
      if (failure === 'scope') return new Response('Your app (ID: private-id) does not have the required scope "files.content.write".', { status: 400 });
      if (failure) return Response.json({ error_summary: 'secret-provider-message/...' }, { status: 409 });
      files.add(path);
      return Response.json({});
    }
    if (url.pathname === '/2/files/upload') {
      expect(arg).toContain('\\u');
      expect(files.has(posix.dirname(path))).toBe(true);
      expect(Buffer.from(init!.body as Buffer)).toEqual(bytes);
      files.add(path);
      const content_hash = createHash('sha256').update(createHash('sha256').update(bytes).digest()).digest('hex');
      return Response.json({ id: 'id:png', name: posix.basename(path), path_display: path, size: bytes.length, content_hash });
    }
    throw new Error('Unexpected operation ' + url.pathname);
  });
  try {
    const settings = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', settings.id, { ...settings.d,
      stations: [{ id: 'غزة', name: 'المركز', isMain: true }], stationGroups: [],
    }, settings.p, null);
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const staff = await loginAgent(server.app, 'media@akhbar.tv');
    const account = (await admin.post(configuration + '/accounts').set(mutation).send({
      label: 'Account', provider: 'dropbox', clientId: 'abcdefg', clientSecret: 'fixture', refreshToken: 'fixture',
    }).expect(201)).body.data;
    const { id } = (await admin.post(configuration).set(mutation).send({
      root: '/', stationId: '*', remote: account.remote, label: 'Root', writable: true,
    }).expect(201)).body.data;
    const api = '/api/v1/media/resumable';
    const transfer = (await admin.post(api).set(mutation).send({
      name: 'sample.png', mimeType: 'image/png', size: bytes.length, destination: { id, folder: '' }, registerInLibrary: 'catalog',
    }).expect(201)).body.data;
    const stage = api + '/' + transfer.id;
    await admin.put(stage).set(mutation).set('Content-Type', 'application/octet-stream')
      .set('X-Upload-Offset', '0').set('X-Upload-Sha256', createHash('sha256').update(bytes).digest('hex')).send(bytes).expect(200);
    failure = 'scope';
    const scope = await admin.post(stage + '/complete').set(mutation).expect(403);
    expect(scope.body.error).toContain('files.content.write');
    expect(scope.body.error).not.toContain('private-id');
    failure = 'unknown';
    const unknown = await admin.post(stage + '/complete').set(mutation).expect(409);
    expect(unknown.body.error).toContain('إنشاء مجلد');
    expect(unknown.body.error).not.toContain('secret-provider-message');
    expect(unknown.body.code).toBe('STORAGE_FOLDER_PREPARE_FAILED');
    failure = undefined;
    const probe = destinationRoute + '/' + id + '/check-write';
    await staff.post(probe).set(mutation).send({ folder: '' }).expect(403);
    await admin.post(probe).set(mutation).send({ folder: '../' }).expect(400);
    const check = (await admin.post(probe).set(mutation).send({ folder: '' }).expect(200)).body.data;
    expect(check).toMatchObject({ checked: '/', space: 'member', write: 'scope' });
    expect(check.planned).toMatch(/^\/غزة\/\d{4}\/\d{2}\/\d{2}$/);
    expect(files.size).toBe(0);
    await admin.post(stage + '/complete').set(mutation).expect(200);
    expect(files.size).toBe(5);
    expect(files.has(check.planned + '/' + transfer.id + '-sample.png')).toBe(true);
    const recheck = (await admin.post(probe).set(mutation).send({ folder: '' }).expect(200)).body.data;
    expect(recheck).toMatchObject({ checked: check.planned, write: 'folder' });
    expect(files.size).toBe(5);

    // The root may reject new folders while an existing team folder accepts them.
    const nested = async (folder: string, beforeComplete?: () => Promise<void>) => {
      const result = (await admin.post(api).set(mutation).send({
        name: 'nested.png', mimeType: 'image/png', size: bytes.length,
        destination: { id, folder, ...(folder && { organizeByDate: true }) }, registerInLibrary: 'catalog',
      }).expect(201)).body.data;
      const pending = api + '/' + result.id;
      await admin.put(pending).set(mutation).set('Content-Type', 'application/octet-stream')
        .set('X-Upload-Offset', '0').set('X-Upload-Sha256', createHash('sha256').update(bytes).digest('hex')).send(bytes).expect(200);
      await beforeComplete?.();
      return admin.post(pending + '/complete').set(mutation);
    };
    expect((await nested('مجلد مفقود')).status).toBe(404);
    expect(files.size).toBe(5);
    files.add('/للرفع');
    const preview = (await admin.post(probe).set(mutation).send({ folder: 'للرفع', organizeByDate: true }).expect(200)).body.data;
    expect(preview).toMatchObject({ checked: '/للرفع', planned: '/للرفع' + check.planned });
    expect(files.size).toBe(6);
    const saved = await nested('للرفع');
    expect(saved.status).toBe(200);
    expect(files.has(preview.planned + '/' + saved.body.data.id + '-nested.png')).toBe(true);
    const currentDay = preview.planned.slice(1);
    const todayProbe = await admin.post(probe).set(mutation).send({ folder: currentDay, organizeByDate: true }).expect(200);
    expect(todayProbe.body.data).toMatchObject({ planned: preview.planned, checked: preview.planned });
    const todayUpload = await nested(currentDay);
    expect(todayUpload.status).toBe(200);
    expect(files.has(preview.planned + '/' + todayUpload.body.data.id + '-nested.png')).toBe(true);

    const endpoint = configuration + '/' + id;
    const current = (await admin.get(configuration).expect(200)).body.data.destinations[0];
    const details = (await admin.get(destinationRoute).expect(200)).body.data[0];
    const body = { version: current.editVersion, label: current.label, writable: true, uploadBase: '/للرفع' };
    await staff.put(endpoint).set(mutation).send(body).expect(403);
    await admin.put(endpoint).set(mutation).send({ ...body, uploadBase: '../خارج' }).expect(400);
    await admin.put(endpoint).set(mutation).send({ ...body, uploadBase: 'غير موجود' }).expect(404);
    const edit = await admin.put(endpoint).set(mutation).send(body).expect(200);
    await admin.put(endpoint).set(mutation).send({ ...body, uploadBase: '' }).expect(409);
    expect((await admin.get(destinationRoute).expect(200)).body.data[0]).toMatchObject({
      binding: details.binding, root: '', uploadBase: 'للرفع',
    });
    const planned = (await admin.post(probe).set(mutation).send({ folder: '' }).expect(200)).body.data;
    expect(planned.planned).toBe(preview.planned);
    const defaultUpload = await nested('', async () => {
      // Clearing the default while the transfer is in flight must not redirect it.
      await admin.put(endpoint).set(mutation).send({ ...body, version: edit.body.data.editVersion, uploadBase: '' }).expect(200);
    });
    expect(defaultUpload.status).toBe(200);
    expect(files.has(preview.planned + '/' + defaultUpload.body.data.id + '-nested.png')).toBe(true);
    expect((await admin.post(probe).set(mutation).send({ folder: '' }).expect(200)).body.data.planned).toBe(check.planned);
  } finally { server.close(); }
});

it('isolates two native Dropbox accounts and uses the chosen account and team root for each destination', async () => {
  const providerRequests: Array<{ path: string; root: string; access: string; member: string; target: string }> = [];
  const deniedWriteRoots = new Set<string>();
  let memberInfoAvailable = true;
  const folders = new Set([first.folder, second.folder]);
  const tokenScopeProbes: string[] = [];
  let missingContentRead = false;
  let writeDenial = '';
  let empty = false;
  let loseCreateReply: { path: string; persisted: boolean } | undefined;
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (target: string | URL | Request, init?: RequestInit) => {
    const url = new URL(target instanceof Request ? target.url : target);
    if (!['api.dropboxapi.com', 'content.dropboxapi.com'].includes(url.hostname)) return realFetch(target, init);
    const headers = new Headers(init?.headers);
    const accounts = [first, second];
    if (url.pathname === '/oauth2/token') {
      const body = new URLSearchParams(String(init?.body));
      const account = accounts.find(entry => entry.token === body.get('refresh_token'));
      const scope = body.get('scope');
      if (scope) tokenScopeProbes.push(account?.id + ':' + scope);
      if (account && scope) return Response.json({ error: 'invalid_scope' }, { status: 400 });
      return account ? Response.json({ access_token: account.access, scope: body.get('scope') ?? undefined })
        : Response.json({ error: 'invalid_grant' }, { status: 400 });
    }
    const account = accounts.find(entry => 'Bearer ' + entry.access === headers.get('authorization'));
    if (!account) return Response.json({}, { status: 401 });
    const member = headers.get('dropbox-api-select-user') || '';
    const profile = { team_member_id: second.member, status: { '.tag': 'active' }, name: { display_name: 'Bravo' } };
    if (url.pathname === '/2/team/members/list_v2') {
      return account === second ? Response.json({ members: [{ profile }], has_more: false })
        : Response.json({ error_summary: 'missing_scope/...' }, { status: 403 });
    }
    if (url.pathname === '/2/team/members/get_info_v2') {
      return memberInfoAvailable ? Response.json({ members: [{ profile }] })
        : Response.json({ error_summary: 'missing_scope/...' }, { status: 403 });
    }
    if (url.pathname === '/2/users/get_current_account') {
      const root = { '.tag': 'team', root_namespace_id: account.namespace };
      return member === account.member ? Response.json({ name: { display_name: account.id }, account_id: account.id, team_member_id: member, root_info: root })
        : Response.json({ error_summary: 'missing_select_user/...' }, { status: 400 });
    }
    const root = JSON.parse(headers.get('dropbox-api-path-root') || '{}').root ?? '';
    const body = JSON.parse(headers.get('dropbox-api-arg') || String(init?.body || '{}'));
    const path = body.path ?? body.commit_info?.path ?? '';
    providerRequests.push({ path: url.pathname, root, access: account.access, member, target: path });
    if (writeDenial && ['/2/files/create_folder_v2', '/2/files/upload'].includes(url.pathname)) {
      return Response.json({ error_summary: writeDenial + '/...', error: { required_scope: 'files.content.write' } },
        { status: writeDenial === 'missing_scope' ? 401 : 409 });
    }
    if (!root || root !== account.namespace || member !== account.member || (path && !path.startsWith(account.folder))) {
      return Response.json({ error_summary: 'path/not_found/...' }, { status: 409 });
    }
    if (url.pathname === '/2/files/list_folder') {
      if (path && !folders.has(path)) return Response.json({ error_summary: 'path/not_found/...' }, { status: 409 });
      const entries = !empty && path === account.folder
        ? [{ '.tag': 'file', id: 'id:proof', name: 'candidate.mp4', size: 50, path_display: path + '/candidate.mp4',
          sharing_info: { read_only: deniedWriteRoots.has(account.namespace) } }] : [];
      return Response.json({ entries, has_more: false });
    }
    if (url.pathname === '/2/files/get_metadata') {
      if (path === account.folder + '/candidate.mp4') return Response.json({ '.tag': 'file' });
      if (!folders.has(path)) return Response.json({ error_summary: 'path/not_found/...' }, { status: 409 });
      return Response.json({ '.tag': 'folder', sharing_info: { read_only: deniedWriteRoots.has(account.namespace) } });
    }
    if (url.pathname === '/2/files/get_temporary_upload_link') return Response.json({ link: 'https://dropbox.test/not-exposed' });
    if (url.pathname === '/2/files/download') {
      expect(headers.get('range')).toBe('bytes=0-0');
      return missingContentRead
        ? Response.json({ error_summary: 'missing_scope/...' }, { status: 403 })
        : new Response('a', { status: 206 });
    }
    if (url.pathname === '/2/files/create_folder_v2') {
      if (loseCreateReply?.path === path) {
        if (loseCreateReply.persisted) folders.add(path);
        loseCreateReply = undefined;
        throw new TypeError('simulated Dropbox connection loss');
      }
      if (folders.has(path)) return Response.json({ error_summary: 'path/conflict/folder/...' }, { status: 409 });
      folders.add(path);
      return Response.json({});
    }
    if (url.pathname === '/2/files/upload') {
      if (!folders.has(posix.dirname(path))) return Response.json({ error_summary: 'path/not_found/...' }, { status: 409 });
      const bytes = Buffer.from(init!.body as Buffer);
      expect(bytes).toEqual(mp4Fixture('test'));
      const content_hash = createHash('sha256').update(createHash('sha256').update(bytes).digest()).digest('hex');
      return Response.json({ id: 'id:clip', name: posix.basename(path), path_display: path, size: bytes.length, content_hash });
    }
    return Response.json({}, { status: 404 });
  });

  const server = await createTestServer({ STORED_SECRETS_KEY: '6a'.repeat(32) });
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const employee = await loginAgent(server.app, 'media@akhbar.tv');
    const accountApi = configuration + '/accounts';
    const sample = { provider: 'dropbox', clientId: 'abcdefg', clientSecret: 'example-secret' };
    await employee.post(accountApi + '/dropbox/members').set(mutation).send({ ...sample, refreshToken: second.token }).expect(403);
    const memberList = await admin.post(accountApi + '/dropbox/members').set(mutation).send({ ...sample, refreshToken: second.token }).expect(200);
    expect(memberList.body.data.members).toEqual([{ id: second.member, name: 'Bravo' }]);
    const a = (await admin.post(accountApi).set(mutation).send({
      ...sample, label: 'News Dropbox', dropboxMode: 'team-space', refreshToken: first.token,
    }).expect(201)).body.data;
    const b = (await admin.post(accountApi).set(mutation).send({
      ...sample, label: 'Studio Dropbox', dropboxMode: 'member', dropboxMemberId: second.member, refreshToken: second.token,
    }).expect(201)).body.data;
    expect(a).toMatchObject({ provider: 'dropbox', accountName: first.id, dropboxMode: 'team-space', dropboxTeamSpace: true });
    expect(b).toMatchObject({ provider: 'dropbox', accountName: second.id, dropboxMode: 'member', dropboxMemberId: second.member, dropboxTeamSpace: true });
    expect(a.remote).not.toBe(b.remote);
    const accountList = await admin.get(configuration).expect(200);
    expect(JSON.stringify(accountList.body.data.accounts)).not.toContain('example-secret');
    expect(JSON.stringify(accountList.body.data.accounts)).not.toContain(second.token);
    await admin.post(accountApi + '/dropbox/members').set(mutation).send({ remote: b.remote }).expect(200);

    const settings = (await admin.get('/api/v1/data')).body.collections.settings[0];
    const change = await admin.post('/api/v1/data/sync').set(mutation).send({ ops: [{
      c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v,
      d: { ...settings.d, storage: { dropbox: { enabled: false, rootPath: first.folder } } },
    }] }).expect(200);
    expect(change.body.results[0]).toMatchObject({ ok: true });
    server.db.setMeta('storage.dropbox.credentials', JSON.stringify({
      creds: { appKey: sample.clientId, appSecret: sample.clientSecret, refreshToken: first.token, useTeamSpace: true },
    }));
    await employee.post(configuration + '/dropbox-service-root').set(mutation).send({ remote: a.remote }).expect(403);
    const inherited = await admin.post(configuration + '/dropbox-service-root').set(mutation).send({ remote: a.remote }).expect(200);
    expect(inherited.body.data).toEqual({ root: first.folder });
    await admin.post(configuration + '/dropbox-service-root').set(mutation).send({ remote: b.remote }).expect(409);
    const draftForA = { label: 'مسار الفريق', remote: a.remote, stationId: '*', writable: true };
    const testRoot = (root: string) => admin.post(configuration + '/test').set(mutation).send({ ...draftForA, root });
    for (const root of ['/Editorial', 'Editorial']) {
      const checked = await testRoot(root).expect(200);
      expect(checked.body.data).toMatchObject({ accountType: 'team', read: 'content' });
    }
    expect((await testRoot('/').expect(200)).body.data).toMatchObject({ accountType: 'team', read: 'listing' });
    await testRoot('/Editorial/../Studio').expect(400);
    missingContentRead = true;
    await testRoot('/Editorial').expect(403);
    missingContentRead = false;
    empty = true;
    expect((await testRoot('/Editorial').expect(200)).body.data).toMatchObject({ read: 'listing' });
    empty = false;

    const fresh = { ...draftForA, root: '/Editorial/News/Tonight', createMissingRoot: true };
    const createdPaths = () => providerRequests.filter(r => r.path.endsWith('/create_folder_v2')).map(r => r.target);
    await admin.post(configuration + '/test').set(mutation).send(fresh).expect(404);
    expect(createdPaths()).toEqual([]);
    await admin.post(configuration).set(mutation).send({ ...fresh, writable: false }).expect(400);
    expect(createdPaths()).toEqual([]);
    await admin.post(configuration).set(mutation).send({ ...fresh, root: '/Editorial/candidate.mp4/child' }).expect(409);
    expect(createdPaths()).toEqual([]);
    await admin.post(configuration).set(mutation).send(fresh).expect(201);
    expect(createdPaths()).toEqual(['/Editorial/News', '/Editorial/News/Tonight']);
    await admin.post(configuration).set(mutation).send({ ...fresh, root: 'Editorial/News/Tonight' }).expect(409);
    expect(createdPaths().length).toBe(2);
    // A timeout can occur before Dropbox creates the child or after it commits.
    // The app must not register a destination until it can list the final path.
    for (const persisted of [false, true]) {
      const parent = '/Editorial/Recovery-' + (persisted ? 'after' : 'before');
      const child = parent + '/Madar';
      const draft = { ...fresh, label: 'استئناف الوجهة', root: child };
      const callsBefore = createdPaths().length;
      const matchingDestinations = async () => {
        const config = await admin.get(configuration).expect(200);
        return config.body.data.destinations.filter((item: { root: string }) => item.root === child.slice(1));
      };
      loseCreateReply = { path: child, persisted };
      await admin.post(configuration).set(mutation).send(draft).expect(502);
      expect(await matchingDestinations()).toEqual([]);
      expect(folders.has(parent)).toBe(true);
      expect(folders.has(child)).toBe(persisted);
      const retry = await admin.post(configuration).set(mutation).send({ ...draft, root: child.slice(1) }).expect(201);
      expect(await matchingDestinations()).toEqual([expect.objectContaining({ id: retry.body.data.id })]);
      await admin.get(destinationRoute + '/' + retry.body.data.id).expect(200);
      await admin.post(configuration).set(mutation).send(draft).expect(409);
      expect(createdPaths().slice(callsBefore)).toEqual(persisted ? [parent, child] : [parent, child, child]);
    }
    expect(tokenScopeProbes).toEqual([]);
    let studioDestinationId = '';
    const teamRoot = (await admin.post(configuration).set(mutation)
      .send({ label: 'Team root', remote: b.remote, root: '', stationId: '*', writable: true }).expect(201)).body.data;
    for (const [error, detail] of [['path/no_write_permission', 'مجلد'], ['path/no_permission', 'عضو'], ['path/access_restricted', 'سياسة'],
      ['missing_scope', 'files.content.write']]) {
      writeDenial = error;
      const refusal = await admin.post(destinationRoute + '/' + teamRoot.id + '/entry').set(mutation)
        .send({ operation: 'mkdir', folder: '', name: 'Daily' }).expect(403);
      expect(refusal.body.error).toContain(detail);
      expect(refusal.body.error).toContain('Dropbox');
      if (error.startsWith('path/')) expect(refusal.body.code).toBe('STORAGE_FOLDER_WRITE_DENIED');
      else expect(refusal.body.code).not.toBe('STORAGE_FOLDER_WRITE_DENIED');
    }
    writeDenial = '';
    for (const [linked, account] of [[a, first], [b, second]] as const) {
      const draft = { label: linked.label, remote: linked.remote, root: account.folder.slice(1), stationId: '*', writable: true };
      const access = await admin.post(configuration + '/test').set(mutation).send({ ...draft, check: 'write' }).expect(200);
      expect(access.body.data).toMatchObject({ write: 'folder', accountType: 'team' });
      expect(JSON.stringify(access.body.data)).not.toContain('not-exposed');
      const { id } = (await admin.post(configuration).set(mutation).send(draft).expect(201)).body.data;
      if (account === second) studioDestinationId = id;
      await admin.get(destinationRoute + '/' + id).expect(200);
      await admin.post(destinationRoute + '/' + id + '/entry').set(mutation).send({ operation: 'mkdir', folder: '', name: 'Daily' }).expect(200);
      expect(providerRequests.at(-1)).toEqual({
        path: '/2/files/create_folder_v2', target: account.folder + '/Daily', root: account.namespace, access: account.access, member: account.member,
      });
      const bytes = mp4Fixture('test');
      const resumable = '/api/v1/media/resumable';
      const upload = await admin.post(resumable).set(mutation).send({
        name: 'clip.mp4', mimeType: 'video/mp4', size: bytes.length, destination: { id, folder: 'Daily' },
      }).expect(201);
      const transfer = resumable + '/' + upload.body.data.id;
      await admin.put(transfer).set(mutation).set('Content-Type', 'application/octet-stream')
        .set('X-Upload-Offset', '0').set('X-Upload-Sha256', createHash('sha256').update(bytes).digest('hex')).send(bytes).expect(200);
      for (const reason of ['path/no_write_permission', 'path/no_permission', 'path/access_restricted']) {
        writeDenial = reason;
        const refusal = await admin.post(transfer + '/complete').set(mutation).expect(403);
        expect(refusal.body.error).toContain('Dropbox');
        expect(refusal.body.code).toBe('STORAGE_FOLDER_WRITE_DENIED');
      }
      writeDenial = '';
      const completed = await admin.post(transfer + '/complete').set(mutation).expect(200);
      expect(completed.body.data.url).toContain(id + '/download?folder=Daily');
      expect(completed.body.data.storageLocation).toEqual({
        provider: 'dropbox', destination: linked.label, account: linked.label, path: account.folder.slice(1) + '/Daily/clip.mp4',
      });
      expect(providerRequests.at(-1)).toEqual({
        path: '/2/files/upload', target: account.folder + '/Daily/clip.mp4', root: account.namespace, access: account.access, member: account.member,
      });

      const catalog = (await admin.post(resumable).set(mutation).send({
        name: 'dated-team.mp4', mimeType: 'video/mp4', size: bytes.length,
        destination: { id, folder: '' }, registerInLibrary: 'catalog',
      }).expect(201)).body.data;
      const pending = resumable + '/' + catalog.id;
      await admin.put(pending).set(mutation).set('Content-Type', 'application/octet-stream')
        .set('X-Upload-Offset', '0').set('X-Upload-Sha256', createHash('sha256').update(bytes).digest('hex')).send(bytes).expect(200);
      const expectedName = catalog.id + '-dated-team.mp4';
      const previousCount = providerRequests.length;
      const dated = (await admin.post(pending + '/complete').set(mutation).expect(200)).body.data;
      const confirmed = '/' + dated.storageLocation.path;
      expect(confirmed).toMatch(new RegExp(`^${account.folder}/[^/]+/\\d{4}/\\d{2}/\\d{2}/${expectedName}$`));
      const folderChain = confirmed.slice(account.folder.length + 1).split('/').slice(0, -1);
      const expectedTargets = folderChain.map((_, i) => `${account.folder}/${folderChain.slice(0, i + 1).join('/')}`);
      expect(providerRequests.slice(previousCount).filter(request => request.path === '/2/files/create_folder_v2')).toEqual(
        expectedTargets.map(target => ({ path: '/2/files/create_folder_v2', target, root: account.namespace, access: account.access, member: account.member })),
      );
      expect(providerRequests.at(-1)).toEqual({
        path: '/2/files/upload', target: confirmed, root: account.namespace, access: account.access, member: account.member,
      });
    }
    deniedWriteRoots.add(second.namespace);
    const restrictedFolder = (await admin.get(destinationRoute + '/' + studioDestinationId).expect(200)).body.data;
    expect(restrictedFolder.entries[0]).toMatchObject({ name: 'candidate.mp4', readOnly: true });
    const readOnlyDraft = { label: b.label, remote: b.remote, root: second.folder.slice(1), stationId: '*', writable: true };
    await admin.post(configuration + '/test').set(mutation).send(readOnlyDraft).expect(200);
    await admin.post(configuration + '/test').set(mutation).send({ ...readOnlyDraft, check: 'write' }).expect(403);
    await admin.put(accountApi + '/' + a.remote).set(mutation).send({ provider: 'dropbox', label: a.label, dropboxMode: 'automatic' }).expect(409);
    const renamed = await admin.put(accountApi + '/' + a.remote).set(mutation).send({ provider: 'dropbox', label: 'Newsroom' }).expect(200);
    expect(renamed.body.data).toMatchObject({ label: 'Newsroom', dropboxMode: 'team-space' });

    const accountKey = 'storage.destinations.accounts';
    const legacyAccounts = JSON.parse(server.db.getMeta(accountKey)!);
    legacyAccounts.find((account: { remote: string }) => account.remote === b.remote).dropboxMode = undefined;
    server.db.setMeta(accountKey, JSON.stringify(legacyAccounts));
    memberInfoAvailable = false;
    const updatedList = await admin.get(configuration).expect(200);
    expect(updatedList.body.data.accounts).toContainEqual(expect.objectContaining({ remote: b.remote, dropboxMode: 'automatic' }));
    await admin.get(destinationRoute + '/' + studioDestinationId).expect(200);
    expect(providerRequests.at(-1)).toMatchObject({ root: second.namespace, member: second.member, access: second.access });
  } finally {
    server.close();
  }
});

it('preserves the personal account scope check and reports a real missing grant', async () => {
  const scopes: string[] = [];
  let missingRead = false;
  const originalFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== 'api.dropboxapi.com') return originalFetch(input, init);
    const headers = new Headers(init?.headers);
    expect(headers.get('dropbox-api-select-user')).toBeNull();
    expect(headers.get('dropbox-api-path-root')).toBeNull();
    if (url.pathname === '/oauth2/token') {
      const scope = new URLSearchParams(String(init?.body)).get('scope');
      if (scope) scopes.push(scope);
      return missingRead && scope === 'files.content.read'
        ? Response.json({ error: 'invalid_scope' }, { status: 400 })
        : Response.json({ access_token: 'personal-grant', ...(scope && { scope }) });
    }
    if (url.pathname === '/2/users/get_current_account') {
      return Response.json({ account_id: 'dbid:personal', name: { display_name: 'Personal' } });
    }
    if (url.pathname === '/2/files/list_folder') return Response.json({ entries: [], has_more: false });
    throw new Error('Unexpected personal Dropbox operation ' + url.pathname);
  });
  const server = await createTestServer({ STORED_SECRETS_KEY: '6b'.repeat(32) });
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const linked = await admin.post(configuration + '/accounts').set(mutation).send({
      label: 'Personal', provider: 'dropbox', clientId: 'abcdefg', clientSecret: 'fixture', refreshToken: 'personal',
    }).expect(201);
    const data = { root: '/', label: 'Personal root', stationId: '*', writable: true, remote: linked.body.data.remote };
    const check = (mode: 'read' | 'write') => admin.post(configuration + '/test').set(mutation).send({ ...data, check: mode });
    expect((await check('read').expect(200)).body.data).toMatchObject({ accountType: 'personal', read: 'folder' });
    expect((await check('write').expect(200)).body.data).toMatchObject({ accountType: 'personal', write: 'scope' });
    missingRead = true;
    const failed = await check('read').expect(400);
    expect(failed.body.error).toContain('files.content.read');
    expect(scopes).toEqual(['files.content.read', 'files.content.write', 'files.content.read']);
  } finally {
    server.close();
  }
});
