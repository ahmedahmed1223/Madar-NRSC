import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DropboxClient } from '../../src/server/dropbox';

const creds = { appKey: 'demo-app', appSecret: 'demo-secret', refreshToken: 'demo-refresh' };
const memberId = 'dbmid:member-1';
const hosts = { api: 'https://api.example.invalid', content: 'https://content.example.invalid' };
const teamAccount = {
  account_id: 'dbid:member-1', name: { display_name: 'Newsroom Team' },
  root_info: { '.tag': 'team', root_namespace_id: '13', home_namespace_id: '7' },
};

function fakeDropbox(options: { active?: boolean; personal?: boolean; userInTeam?: boolean; readOnly?: boolean } = {}) {
  const requests: { path: string; headers: Headers }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const headers = new Headers(init.headers);
    requests.push({ path, headers });
    switch (path) {
      case '/oauth2/token':
        return Response.json({ access_token: 'demo-access', expires_in: 14400 });
      case '/2/team/token/get_authenticated_admin':
        return Response.json({ admin_profile: { team_member_id: memberId, status: { '.tag': 'active' } } });
      case '/2/team/members/get_info_v2':
        expect(JSON.parse(String(init.body))).toEqual({ members: [{ '.tag': 'team_member_id', team_member_id: memberId }] });
        return Response.json({ members: [{ '.tag': 'member_info', profile: { team_member_id: memberId, status: { '.tag': options.active === false ? 'suspended' : 'active' } } }] });
      case '/2/users/get_current_account':
        if (options.userInTeam) return Response.json(teamAccount);
        if (options.personal) return Response.json({ name: { display_name: 'Personal Account' } });
        if (headers.get('dropbox-api-select-user') === memberId) return Response.json(teamAccount);
        return new Response('The OAuth 2 access token you provided is for an entire Dropbox Business team. Please specify a team member using the Dropbox-API-Select-User header.', { status: 400 });
      case '/2/files/list_folder':
        return Response.json({ entries: [{ '.tag': 'file', path_display: '/News/clip.mp4' }] });
      case '/2/files/download':
        return new Response('clip');
      case '/2/files/upload': {
        const bytes = Buffer.from(init.body as Buffer);
        const content_hash = createHash('sha256').update(createHash('sha256').update(bytes).digest()).digest('hex');
        expect(JSON.parse(headers.get('dropbox-api-arg')!)).toMatchObject({ content_hash });
        return Response.json({ '.tag': 'file', path_display: '/News/clip.mp4', size: bytes.length, content_hash });
      }
      case '/2/files/get_metadata':
        return Response.json({ '.tag': 'folder', sharing_info: { read_only: !!options.readOnly } });
      default:
        throw new Error(`Unexpected Dropbox request ${path}`);
    }
  });
  return requests;
}

describe('Dropbox account selection', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses the authorizing administrator and team root on metadata and content routes in automatic mode', async () => {
    const requests = fakeDropbox();
    const client = new DropboxClient(creds, hosts);

    expect(await client.account()).toMatchObject({ name: 'Newsroom Team', teamMemberId: memberId, rootNamespaceId: '13' });
    expect(await client.list('/News')).toMatchObject([{ path: '/News/clip.mp4' }]);
    expect(await (await client.download('/News/clip.mp4', 'bytes=0-3')).text()).toBe('clip');

    expect(requests.find(({ path }) => path === '/2/team/token/get_authenticated_admin')?.headers.has('dropbox-api-select-user')).toBe(false);
    for (const { headers } of requests.filter(({ path }) => path.startsWith('/2/files/'))) {
      expect(headers.get('dropbox-api-select-user')).toBe(memberId);
      expect(headers.get('dropbox-api-path-root')).toBe('{".tag":"root","root":"13"}');
    }
    expect(requests.at(-1)?.headers.get('range')).toBe('bytes=0-3');
  });

  it('rejects a suspended explicit team member before any user file call', async () => {
    const requests = fakeDropbox({ active: false });
    const client = new DropboxClient({ ...creds, teamMemberId: memberId }, hosts);

    await expect(client.list('/News')).rejects.toMatchObject({ summary: 'invalid_team_member' });
    expect(requests.some(({ path }) => path.startsWith('/2/files/'))).toBe(false);
  });

  it('omits both team headers on files calls for a user-linked token', async () => {
    const requests = fakeDropbox({ personal: true });
    const client = new DropboxClient(creds, hosts);

    expect(await client.account()).toMatchObject({ name: 'Personal Account' });
    await client.list('/News');

    expect(requests.some(({ path }) => path.startsWith('/2/team/'))).toBe(false);
    const headers = requests.find(({ path }) => path === '/2/files/list_folder')?.headers;
    expect(headers?.has('dropbox-api-select-user')).toBe(false);
    expect(headers?.has('dropbox-api-path-root')).toBe(false);
  });

  it('uses the team root for a user-linked Team Space token without impersonation', async () => {
    const requests = fakeDropbox({ userInTeam: true });
    const client = new DropboxClient({ ...creds, useTeamSpace: true, teamRootNamespaceId: '13' }, hosts);
    const dir = await mkdtemp(join(tmpdir(), 'madar-team-space-'));
    const file = join(dir, 'fixture.mp4');
    try {
      await writeFile(file, 'test');
      await expect(client.list('/News')).resolves.toMatchObject([{ path: '/News/clip.mp4' }]);
      await expect(client.upload(file, '/News/clip.mp4', 4)).resolves.toMatchObject({ path: '/News/clip.mp4' });
      expect(requests.some(({ path }) => path.startsWith('/2/team/'))).toBe(false);
      for (const { headers } of requests.filter(({ path }) => path.startsWith('/2/files/'))) {
        expect(headers.has('dropbox-api-select-user')).toBe(false);
        expect(headers.get('dropbox-api-path-root')).toBe('{".tag":"root","root":"13"}');
      }
    } finally { await rm(dir, { recursive: true }); }
  });

  it('rejects a read-only shared folder using the selected team root', async () => {
    const requests = fakeDropbox({ userInTeam: true, readOnly: true });
    const client = new DropboxClient({ ...creds, useTeamSpace: true }, hosts);
    await expect(client.verifyFolderWriteAccess('/News', AbortSignal.timeout(1000)))
      .rejects.toMatchObject({ status: 403, summary: 'path/no_permission' });
    expect(requests.at(-1)?.headers.get('dropbox-api-path-root')).toBe('{".tag":"root","root":"13"}');
  });

});
