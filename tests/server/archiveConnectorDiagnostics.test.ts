import { generateKeyPairSync, verify } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createTestServer, listen, loginAgent } from '../helpers';

const statusPath = '/api/v1/media-archive/status';
const privateUpstreamDetail = 'private connection name and signing diagnostics';

it('separates local media access from each signed archive grant and retries without reusing another user’s grant', async () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const provider = express();
  const subjects: string[] = [];
  let status = 403;
  let beforeResponse: (() => void) | undefined;
  provider.get('/internal/v1/archive/capabilities', (req, res) => {
    const claims = req.get('Authorization')!.split('.')[1];
    const { sub } = JSON.parse(Buffer.from(claims, 'base64url').toString());
    subjects.push(sub);
    beforeResponse?.();
    if (sub === 'usr-1' || status === 200) {
      return res.json({ storage: true, transcript: false, play: sub === 'usr-1' });
    }
    res.status(status).json({ code: 'ARCHIVE_FORBIDDEN', detail: privateUpstreamDetail });
  });
  const remote = await listen(provider);
  vi.stubEnv('MEDIADB_INTERNAL_BASE_URL', remote.baseUrl);
  vi.stubEnv('MEDIADB_ARCHIVE_PRIVATE_KEY', keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
  const fixture = await createTestServer();
  try {
    const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
    const editor = await loginAgent(fixture.app, 'editor@akhbar.tv');
    const url = '/api/v1/media-archive/capabilities';
    expect((await admin.get(url).expect(200)).body).toMatchObject({ enabled: true, play: true });
    const denied = await editor.get(url + '?userId=usr-1').expect(200);
    expect(denied.body).toEqual({ enabled: false, reason: 'denied' });
    expect(denied.headers['cache-control']).toBe('private, no-store');
    expect(subjects).toEqual(['usr-1', 'usr-2']);
    for (const [code, reason] of [[401, 'invalid'], [404, 'disabled'], [429, 'rate_limited']] as const) {
      status = code;
      await editor.get(url).expect(200, { enabled: false, reason });
    }
    status = 503;
    await editor.get(url).expect(503, { code: 'ARCHIVE_UNAVAILABLE' });
    status = 200;
    expect((await editor.get(url).expect(200)).body).toMatchObject({ enabled: true, storage: true, play: false });
    await editor.get(statusPath).expect(403);
    expect(subjects.slice(1)).toEqual(Array(6).fill('usr-2'));
    const member = fixture.db.getRow('users', 'usr-2')!;
    beforeResponse = () => fixture.db.writeRow('users', member.id,
      { ...member.d, customPermissions: ['!media.view'] }, member.p, null);
    await editor.get(url).expect(403, { code: 'ARCHIVE_FORBIDDEN' });
    await editor.get(url).expect(403);
    expect(subjects).toHaveLength(8);
  } finally {
    fixture.close();
    vi.unstubAllEnvs();
    await remote.close();
  }
});

it('reports only the requesting operator’s last healthy signed check and keeps the status endpoint read-only', async () => {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const exportKey = (value: typeof key) => value.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const upstream = express();
  const signedActors: string[] = [];
  let unavailable = false;
  upstream.get('/internal/v1/archive/capabilities', (req, res) => {
    const [header, claims, signature] = (req.get('Authorization') || '').replace(/^Bearer /, '').split('.');
    if (!signature || !verify('RSA-SHA256', Buffer.from(header + '.' + claims), key.publicKey, Buffer.from(signature, 'base64url'))) {
      res.status(401).json({ error: privateUpstreamDetail });
      return;
    }
    const { sub } = JSON.parse(Buffer.from(claims, 'base64url').toString()) as { sub: string };
    signedActors.push(sub);
    if (unavailable || sub !== 'usr-1') {
      res.status(sub === 'usr-1' ? 503 : 403).json({ error: privateUpstreamDetail });
      return;
    }
    res.json({ storage: false, transcript: false, play: true, connectionName: privateUpstreamDetail });
  });
  const remote = await listen(upstream);
  vi.stubEnv('MEDIADB_INTERNAL_BASE_URL', remote.baseUrl);
  vi.stubEnv('MEDIADB_ARCHIVE_PRIVATE_KEY', exportKey(key));
  const fixture = await createTestServer();
  try {
    const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
    const editor = await loginAgent(fixture.app, 'editor@akhbar.tv');
    const details = statusPath + '?details=1';
    await request(fixture.app).get(details).expect(401);
    await editor.get(details).expect(403);
    expect(signedActors).toEqual([]);

    const operator = fixture.db.getRow('users', 'usr-2')!;
    fixture.db.writeRow('users', operator.id, { ...operator.d, customPermissions: ['system.settings', 'system.archive_manage'] }, operator.p, null);
    const rev = fixture.db.currentRev();
    const healthy = await admin.get(details).expect(200);
    expect(healthy.headers['cache-control']).toBe('private, no-store');
    expect(healthy.body).toEqual({
      state: 'ready', checkedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/), lastSuccessAt: healthy.body.checkedAt,
    });
    expect(Number.isFinite(Date.parse(healthy.body.checkedAt))).toBe(true);
    expect(healthy.text).not.toContain(remote.baseUrl);
    expect(healthy.text).not.toContain(privateUpstreamDetail);

    const denied = await editor.get(details).expect(200);
    expect(denied.body).toEqual({ state: 'denied', checkedAt: expect.any(String), lastSuccessAt: null });
    expect(signedActors).toEqual(['usr-1', 'usr-2']);
    unavailable = true;
    const failed = await admin.get(details).expect(200);
    expect(failed.body).toEqual({ state: 'unavailable', checkedAt: expect.any(String), lastSuccessAt: healthy.body.lastSuccessAt });
    expect(failed.text).not.toContain(privateUpstreamDetail);
    expect(fixture.db.currentRev()).toBe(rev);
    await admin.get(statusPath).expect(200, { state: 'unavailable' });

    const moved = fixture.db.getRow('users', 'usr-1')!;
    fixture.db.writeRow('users', moved.id, { ...moved.d, stationId: 'beirut' }, moved.p, null);
    expect((await admin.get(details).expect(200)).body).toEqual({ state: 'unavailable', checkedAt: expect.any(String), lastSuccessAt: null });
    unavailable = false;
    expect((await admin.get(details).expect(200)).body.state).toBe('ready');

    // Same operator but a rotated connection cannot reuse old success evidence.
    vi.stubEnv('MEDIADB_ARCHIVE_PRIVATE_KEY', exportKey(generateKeyPairSync('rsa', { modulusLength: 2048 })));
    const changed = await admin.get(details).expect(200);
    expect(changed.body).toEqual({ state: 'invalid', checkedAt: expect.any(String), lastSuccessAt: null });
  } finally {
    fixture.close();
    vi.unstubAllEnvs();
    await remote.close();
  }
});
