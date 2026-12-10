import { generateKeyPairSync, verify } from 'node:crypto';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { createTestServer, listen, loginAgent } from '../helpers';

const path = '/api/v1/workspace-assistant/archive-source';
const materialId = 'id:synthetic-archive-citation';

it('verifies the selected archive attachment and discards it if permissions or the link change', async () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const partner = express();
  const subjects: string[] = [];
  let denied = false;
  let whileReading: (() => void) | undefined;
  partner.get('/internal/v1/archive/materials/:id', (req, res) => {
    const [header, payload, signature] = (req.get('authorization') ?? '').replace(/^Bearer /, '').split('.');
    if (!signature || !verify('RSA-SHA256', Buffer.from([header, payload].join('.')), keys.publicKey, Buffer.from(signature, 'base64url'))) {
      res.status(401).end();
      return;
    }
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    expect(claims).toMatchObject({ iss: 'madar', aud: 'mediadb-archive-v1' });
    expect(req.params.id).toBe(materialId);
    subjects.push(claims.sub);
    const hook = whileReading;
    whileReading = undefined;
    hook?.();
    if (denied) { res.status(403).json({ body: 'private-partner-denial' }); return; }
    res.json({
      materialId, durationMs: 6000, canPlay: false, title: 'private-partner-title',
      transcript: 'Synthetic source text is inert metadata fixture', url: 'https://private-fixture.invalid/',
    });
  });
  const remote = await listen(partner);
  vi.stubEnv('MEDIADB_INTERNAL_BASE_URL', remote.baseUrl);
  vi.stubEnv('MEDIADB_ARCHIVE_PRIVATE_KEY', keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString());
  const server = await createTestServer({
    WORKSPACE_ASSISTANT_ENABLED: 'true', WORKSPACE_ASSISTANT_CLASSIFIED_PREVIEW_ENABLED: 'true',
    OPENAI_API_KEY: 'synthetic-provider-must-not-be-used',
  });
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const outbound = vi.spyOn(globalThis, 'fetch');
  outbound.mockImplementation((input, init) => {
    if (new URL(String(input)).origin !== remote.baseUrl) throw new Error('Unexpected request outside the owned archive fixture');
    return nativeFetch(input, init);
  });
  try {
    const { db } = server;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', 'singleton', { ...settings.d, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
    ] }, settings.p, null);
    const beforeEditor = db.getRow('users', 'usr-2')!;
    const away = db.getRow('users', 'usr-3')!;
    const editor = { ...beforeEditor.d, stationId: 'gaza' };
    db.writeRow('users', beforeEditor.id, editor, beforeEditor.p, null);
    db.writeRow('users', away.id, { ...away.d, stationId: 'beirut' }, away.p, null);
    const actor = await loginAgent(server.app, editor.email);
    const outOfStation = await loginAgent(server.app, away.d.email);
    const parentId = 'synthetic-linked-episode';
    const programId = 'synthetic-programme';
    const attachmentId = 'synthetic-selected-clip';
    db.writeRow('programs', programId, { id: programId, stationId: 'gaza', name: 'private-programme-title' }, 0, null);
    db.writeRow('episodes', parentId, { id: parentId, programId, title: 'private-episode-title', status: 'PLANNING' }, 0, null);
    const key = 'media_archive:v1:episodes:' + parentId;
    const attachment = { id: attachmentId, materialId, startMs: 0, endMs: 2400, origin: remote.baseUrl };
    db.setMeta(key, JSON.stringify([attachment]));
    const body = { target: 'episodes', targetId: parentId, attachmentId };
    const headers = { 'X-NRCS-Client': 'web', 'X-NRCS-Assistant-Actor': beforeEditor.id, 'X-NRCS-Assistant-Database': db.dbId };
    const preview = (value = body) => actor.post(path).set(headers).send(value);
    const missing = await preview({ ...body, attachmentId: 'guessed-attachment' }).expect(404);
    await preview({ ...body, materialId } as typeof body).expect(400);
    expect((await outOfStation.post(path).set({ ...headers, 'X-NRCS-Assistant-Actor': away.id }).send(body).expect(404)).body)
      .toEqual(missing.body);
    expect(subjects).toEqual([]);

    const before = db.currentRev();
    const verified = await preview().expect(200).expect('Cache-Control', 'no-store');
    expect(verified.body.data).toMatchObject({
      kind: 'protected-archive-source', classification: 'local-only',
      source: { target: 'episodes', targetId: parentId, attachmentId, path: '/episodes/' + parentId, startMs: 0, endMs: 2400 },
    });
    expect(verified.body.data.suggestions).toHaveLength(1);
    expect(verified.text).not.toMatch(/private-|Synthetic source|id:synthetic-/);
    expect(subjects).toEqual([beforeEditor.id]);
    expect(db.currentRev()).toBe(before);

    denied = true;
    expect((await preview().expect(404)).body).toEqual(missing.body);
    denied = false;

    whileReading = () => db.setMeta(key, JSON.stringify([{ ...attachment, endMs: 2500 }]));
    expect((await preview().expect(404)).body).toEqual(missing.body);
    db.setMeta(key, JSON.stringify([attachment]));

    whileReading = () => db.writeRow('users', beforeEditor.id, { ...editor, customPermissions: ['!media.view'] }, beforeEditor.p, null);
    expect((await preview().expect(404)).body).toEqual(missing.body);
    const priorCalls = subjects.length;
    await preview().expect(404);
    expect(subjects).toHaveLength(priorCalls);
    expect(db.getMeta('ai_daily_request_budget')).toBeNull();
  } finally {
    outbound.mockRestore();
    server.close();
    vi.unstubAllEnvs();
    await remote.close();
  }
});

it('offers archive source selection only when the workspace and classified preview flags are enabled', async () => {
  const server = await createTestServer({ WORKSPACE_ASSISTANT_ENABLED: 'true' });
  try {
    const operator = await loginAgent(server.app, 'admin@akhbar.tv');
    await operator.get(path).expect(404);
    await operator.post(path).set('X-NRCS-Client', 'web').send({}).expect(404);
  } finally { server.close(); }
});
