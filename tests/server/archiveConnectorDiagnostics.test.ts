import { generateKeyPairSync, verify } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createTestServer, listen, loginAgent } from '../helpers';

const statusPath = '/api/v1/media-archive/status';
const privateUpstreamDetail = 'private connection name and signing diagnostics';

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
