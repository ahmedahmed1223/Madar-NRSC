import { mp4Fixture } from '../uploadFixtures';
import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createTestServer, loginAgent } from '../helpers';

const destinationRoute = '/api/v1/storage/destinations';
const configuration = destinationRoute + '/configuration';
const mutation = { 'X-NRCS-Client': 'web' };
const first = { token: 'rb-A', access: 'access-A', namespace: '100', member: '', id: 'dbid:alpha', folder: '/Editorial' };
const second = { token: 'rb-B', access: 'access-B', namespace: '200', member: 'dbmid:bravo', id: 'dbid:bravo', folder: '/Studio' };

afterEach(() => vi.unstubAllGlobals());

it('isolates two native Dropbox accounts and uses the chosen account and team root for each destination', async () => {
  const providerRequests: Array<{ path: string; root: string; access: string; member: string; target: string }> = [];
  const deniedWriteRoots = new Set<string>();
  let memberInfoAvailable = true;
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (target: string | URL | Request, init?: RequestInit) => {
    const url = new URL(target instanceof Request ? target.url : target);
    if (!['api.dropboxapi.com', 'content.dropboxapi.com'].includes(url.hostname)) return realFetch(target, init);
    const headers = new Headers(init?.headers);
    const accounts = [first, second];
    if (url.pathname === '/oauth2/token') {
      const body = new URLSearchParams(String(init?.body));
      const account = accounts.find(entry => entry.token === body.get('refresh_token'));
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
    const path = JSON.parse(headers.get('dropbox-api-arg') || String(init?.body || '{}')).path ?? '';
    providerRequests.push({ path: url.pathname, root, access: account.access, member, target: path });
    if (!root || root !== account.namespace || member !== account.member || (path && !path.startsWith(account.folder))) {
      return Response.json({ error_summary: 'path/not_found/...' }, { status: 409 });
    }
    if (url.pathname === '/2/files/list_folder') return Response.json({ entries: [], has_more: false });
    if (url.pathname === '/2/files/get_metadata') return Response.json({ sharing_info: { read_only: deniedWriteRoots.has(account.namespace) } });
    if (url.pathname === '/2/files/create_folder_v2') return Response.json({});
    if (url.pathname === '/2/files/upload') {
      const bytes = Buffer.from(init!.body as Buffer);
      expect(bytes).toEqual(mp4Fixture('test'));
      const content_hash = createHash('sha256').update(createHash('sha256').update(bytes).digest()).digest('hex');
      return Response.json({ id: 'id:clip', name: 'clip.mp4', path_display: path, size: bytes.length, content_hash });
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

    let studioDestinationId = '';
    for (const [linked, account] of [[a, first], [b, second]] as const) {
      const draft = { label: linked.label, remote: linked.remote, root: account.folder.slice(1), stationId: '*', writable: true };
      const access = await admin.post(configuration + '/test').set(mutation).send({ ...draft, check: 'write' }).expect(200);
      expect(access.body.data).toMatchObject({ write: 'folder' });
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
      const completed = await admin.post(transfer + '/complete').set(mutation).expect(200);
      expect(completed.body.data.url).toContain(id + '/download?folder=Daily');
      expect(completed.body.data.storageLocation).toEqual({
        provider: 'dropbox', destination: linked.label, account: linked.label, path: account.folder.slice(1) + '/Daily/clip.mp4',
      });
      expect(providerRequests.at(-1)).toEqual({
        path: '/2/files/upload', target: account.folder + '/Daily/clip.mp4', root: account.namespace, access: account.access, member: account.member,
      });
    }
    deniedWriteRoots.add(second.namespace);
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
