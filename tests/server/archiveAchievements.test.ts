import express from 'express';
import { generateKeyPairSync, verify } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createTestServer, listen, loginAgent } from '../helpers';

it('validates an archive achievement page, signs only the logged-in user, and distinguishes unavailable results', async () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const upstream = express();
  const from = '2026-12-01T00:00:00.000Z';
  const to = '2026-12-08T00:00:00.000Z';
  const requested = new URLSearchParams({ from, to, limit: '20', offset: '0' });
  const calls: string[] = [];
  let mode = 'normal';
  let capability: boolean | undefined = true;
  const counts = { uploaded: 1, described: 1, corrected: 0, uniqueMaterials: 1 };
  const common = { materialId: 'id:sample', title: 'مادة مَشهد', performedAt: from, folder: 'مجلد اليوم' };
  upstream.get('/internal/v1/archive/capabilities', (_req, res) => res.json({
    storage: false, transcript: false, play: true, archiveAchievements: capability,
  }));
  upstream.get('/internal/v1/archive/achievements', (req, res) => {
    const [header, payload, signature] = (req.get('Authorization') || '').replace(/^Bearer /, '').split('.');
    expect(verify('RSA-SHA256', Buffer.from([header, payload].join('.')), keys.publicKey, Buffer.from(signature, 'base64url'))).toBe(true);
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    expect(claims.aud).toBe('mediadb-archive-v1');
    calls.push(claims.sub);
    expect(req.query).toEqual(Object.fromEntries(requested));
    if (mode === 'old') return res.status(404).json({ detail: 'private source' });
    if (mode === 'denied') return res.status(403).json({ detail: 'private account' });
    if (mode === 'bad') return res.json({ items: [], counts: { ...counts, corrected: -4 }, total: 0 });
    return res.json({ items: [
      { ...common, action: 'uploaded', state: 'uploaded_only', actor: 'do-not-return' },
      { ...common, action: 'described', state: 'indexed' },
    ], counts, total: 2 });
  });
  const remote = await listen(upstream);
  vi.stubEnv('MEDIADB_INTERNAL_BASE_URL', remote.baseUrl);
  vi.stubEnv('MEDIADB_ARCHIVE_PRIVATE_KEY', keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString());
  const server = await createTestServer();
  try {
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const base = '/api/v1/media-archive';
    const path = base + '/achievements?' + requested;
    const caps = (await editor.get(base + '/capabilities').expect(200)).body;
    expect(caps.archiveAchievements).toBe(true);
    capability = false;
    expect((await editor.get(base + '/capabilities').expect(200)).body.archiveAchievements).toBe(false);
    capability = undefined;
    expect((await editor.get(base + '/capabilities').expect(200)).body).not.toHaveProperty('archiveAchievements');
    capability = true;
    await editor.get(path + '&actor=usr-1').expect(400);
    await editor.get(path + '&limit=25').expect(400);
    await editor.get(path.replace('limit=20', 'limit=1000')).expect(400);
    await editor.get(path.replace('2026-12-08', '2028-12-08')).expect(400);
    expect(calls).toEqual([]);
    const response = await editor.get(path).expect(200);
    expect(response.get('Cache-Control')).toBe('private, no-store');
    expect(calls).toEqual(['usr-2']);
    expect(response.body).toEqual({ items: [
      { ...common, action: 'uploaded', state: 'uploaded_only' },
      { ...common, action: 'described', state: 'indexed' },
    ], counts, total: 2 });
    mode = 'old';
    await editor.get(path).expect(404, { code: 'ARCHIVE_ACHIEVEMENTS_UNSUPPORTED' });
    mode = 'denied';
    await editor.get(path).expect(403, { code: 'ARCHIVE_FORBIDDEN' });
    mode = 'bad';
    await editor.get(path).expect(502, { code: 'ARCHIVE_ACHIEVEMENTS_INVALID' });
  } finally {
    server.close();
    await remote.close();
    vi.unstubAllEnvs();
  }
});
