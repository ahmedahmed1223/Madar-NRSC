import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { createApp } from '../../src/server/app';
import * as artifacts from '../../src/server/graphicsCertificationArtifacts';
import { runPendingGraphicsCertification } from '../../src/server/graphicsStudioDraftsRouter';
const { privateGraphicsDirectory, graphicsCandidateMetaPrefix } = artifacts;

const root = '/api/v1/graphics-studio/drafts';
const rehearsal = root + '/rehearsal/items';
const source = JSON.stringify({
  name: 'تجربة خاصة', schemaVersion: 1, aspectRatio: '16:9',
  layers: [{ id: 'name', kind: 'text', value: 'عنوان الخبر', field: 'title', color: '#ffffff',
    alignment: 'right', direction: 'rtl', fontSize: 32, width: 400, height: 50, x: 10, y: 20, startMs: 0, endMs: 1000 }],
});

it('keeps pending rehearsal private and shares only the intact frozen native approval with in-scope viewers', async () => {
  const { app, db, dir, close } = await createTestServer();
  try {
    const creator = await loginAgent(app, 'admin@akhbar.tv');
    const peer = await loginAgent(app, 'editor@akhbar.tv');
    const ownerId = (await creator.get('/api/v1/auth/me')).body.user.id;
    const peerId = (await peer.get('/api/v1/auth/me')).body.user.id;
    const updateUser = (id: string, fields: object) => {
      const row = db.getRow('users', id)!;
      db.writeRow('users', id, { ...row.d, ...fields }, row.p, null);
    };
    const scope = { stationId: 'gaza', departmentId: 'news' };
    updateUser(ownerId, scope);
    updateUser(peerId, { ...scope, customPermissions: ['news.view', 'news.create', 'media.upload', 'media.view', 'media.graphics_approve'] });
    const save = (draft: string, revision: number) =>
      creator.put(root + '/' + draft).set('X-NRCS-Client', 'web').send({ revision, source }).expect(200);
    const certify = async (draft: string) => {
      await save(draft, 0);
      const staged = await creator.post(root + '/' + draft + '/certification-candidates')
        .set('X-NRCS-Client', 'web').send({ revision: 1 }).expect(201);
      expect(staged.body.state).toBe('verified_evidence');
      return staged.body.id;
    };
    await request(app).get(rehearsal).expect(401);
    const id = await certify('private-test');
    const approved = root + '/library/' + id + '/rehearsal/';
    await peer.get(approved + '1').expect(404);
    const details = rehearsal + '/private-test/1';
    const ok = { items: [{ id, draftId: 'private-test', revision: 1, name: 'تجربة خاصة',
      fields: [{ key: 'title', label: 'عنوان الخبر', required: true, minLength: 1, maxLength: 240 }] }] };
    await creator.get(rehearsal).expect('Cache-Control', /no-store/).expect(200, ok);
    await creator.get(details).expect('Cache-Control', /no-store/).expect(200, {
      studioUrl: '', source, fields: ok.items[0].fields,
    });
    await creator.get(rehearsal + '/private-test/2').expect(404);
    await peer.get(details).query({ ownerId }).expect(404);
    await peer.get(rehearsal).query({ ownerId }).expect(200, { items: [] });
    await creator.get(root + '/library').expect(200, { items: [] });
    await creator.get(root + '/library/' + id + '/package').expect(404);
    const review = root + '/review/' + ownerId + '/' + id;
    await creator.post(review).set('X-NRCS-Client', 'web').send({ revision: 1 }).expect(403);
    for (const changed of [{ departmentId: 'other' }, { stationId: 'other' }]) {
      updateUser(ownerId, { ...scope, ...changed });
      await creator.get(rehearsal).expect(200, { items: [] });
      await creator.get(details).expect(404);
    }
    updateUser(ownerId, scope);
    await certify('stale');
    await save('stale', 1);
    const corruptId = await certify('corrupt');
    const ref = JSON.parse(db.getMeta(graphicsCandidateMetaPrefix + ownerId)!).find((c: { id: string }) => c.id === corruptId).artifactRef;
    await writeFile(join(dir, privateGraphicsDirectory, ref + '.zip'), 'broken');
    await creator.get(rehearsal).expect(200, ok);
    await creator.get(rehearsal + '/corrupt/1').expect(404);
    await creator.get(rehearsal + '/stale/1').expect(404);
    const { packageSha256 } = (await peer.get(review).expect(200)).body;
    await peer.post(review).set('X-NRCS-Client', 'web').send({ revision: 1, packageSha256 }).expect(200);
    await creator.get(rehearsal).expect(200, { items: [] });
    await creator.get(details).expect(404);
    await save('private-test', 1);
    await request(app).get(approved + '1').expect(401);
    await peer.get(approved + '2').expect(404);
    await peer.get(approved + '01').expect(404);
    updateUser(peerId, { customPermissions: ['media.view', '!media.upload', '!media.graphics_design'] });
    const preview = await peer.get(approved + '1').expect('Cache-Control', /no-store/).expect(200);
    expect(JSON.parse(preview.body.source)).toEqual(JSON.parse(source));
    expect(preview.body).toEqual({ studioUrl: '', source: expect.any(String), fields: ok.items[0].fields });
    updateUser(peerId, { stationId: 'other' });
    await peer.get(approved + '1').expect(404);
    updateUser(peerId, { ...scope, departmentId: 'other' });
    await peer.get(approved + '1').expect(404);
    updateUser(peerId, scope);
    updateUser(ownerId, { isActive: false });
    await peer.get(approved + '1').expect(404);
    updateUser(ownerId, { isActive: true });
    const archived = JSON.parse(db.getMeta(graphicsCandidateMetaPrefix + ownerId)!).find((c: { id: string }) => c.id === id);
    await writeFile(join(dir, privateGraphicsDirectory, archived.artifactRef + '.zip'), 'changed');
    await peer.get(approved + '1').expect(409);
  } finally { close(); }
});

it('keeps external approved project bytes private and rechecks studio settings and access after verification', async () => {
  const { app, db, config, close } = await createTestServer();
  try {
    const owner = await loginAgent(app, 'admin@akhbar.tv');
    const peer = await loginAgent(app, 'editor@akhbar.tv');
    const ownerId = (await owner.get('/api/v1/auth/me')).body.user.id;
    const peerId = (await peer.get('/api/v1/auth/me')).body.user.id;
    const update = (id: string, fields: object) => {
      const row = db.getRow('users', id)!;
      db.writeRow('users', id, { ...row.d, stationId: 'gaza', departmentId: 'news', ...fields }, row.p, null);
    };
    const permissions = ['media.view', 'media.upload', 'system.settings'];
    update(ownerId, { role: 'ADMIN', customPermissions: permissions });
    update(peerId, { customPermissions: [...permissions, 'media.graphics_approve'] });
    const project = JSON.stringify({ id: 'personal', name: 'نسخة معتمدة', mainCompositionId: 'main',
      compositions: [{ id: 'main' }], privateNote: 'private-layout' });
    const draft = root + '/external';
    const header = 'X-NRCS-Client';
    await owner.put(draft).set(header, 'web').send({ revision: 0, source: project }).expect(200);
    const { id } = (await owner.post(draft + '/certification-candidates').set(header, 'web').send({ revision: 1 }).expect(201)).body;
    const packageBytes = Buffer.from([80, 75, 3, 4, 55]);
    const packageSha256 = createHash('sha256').update(packageBytes).digest('hex');
    await runPendingGraphicsCertification(db, ownerId, id, 'a'.repeat(40), async job => ({
      packageBytes,
      result: { lease: job.lease, revision: job.revision, build: job.build, candidateId: job.candidateId,
        sourceSha256: job.sourceSha256, packageSha256, editorialFields: [],
        checks: { semantics: 'pass', manifest: 'pass', archive: 'pass', module: 'pass', lifecycle: 'pass' } },
    }));
    await peer.post(root + '/review/' + ownerId + '/' + id).set(header, 'web').send({ revision: 1, packageSha256 }).expect(200);
    await owner.put(draft).set(header, 'web').send({ revision: 1, source: project.replace('private-layout', 'new-layout') }).expect(200);
    const url = root + '/library/' + id + '/rehearsal/1';
    const unavailable = await owner.get(url).expect(403);
    expect(unavailable.body).toMatchObject({ fallback: 'poster' });
    expect(unavailable.text).not.toContain('private-layout');
    const studioUrl = 'https://studio.example.org/';
    const enabled = createApp(db, { ...config, graphicsStudioUrl: studioUrl });
    const viewer = await loginAgent(enabled.app, 'editor@akhbar.tv');
    const admin = await loginAgent(enabled.app, 'admin@akhbar.tv');
    const denied = await viewer.get(url).query({ ownerId }).expect(403);
    expect(denied.body).toMatchObject({ fallback: 'poster', code: 'OGRAF_REHEARSAL_POSTER_ONLY' });
    expect(denied.text).not.toContain('private-layout');
    await admin.get(url).expect(200, { studioUrl, source: project, fields: [] });
    const read = artifacts.readGraphicsCertificationArtifact;
    const spy = vi.spyOn(artifacts, 'readGraphicsCertificationArtifact');
    spy.mockImplementationOnce(async (...args) => {
      const bytes = await read(...args);
      update(ownerId, { customPermissions: ['media.view', 'media.upload', '!media.graphics_design', 'system.settings'] });
      return bytes;
    });
    await admin.get(url).expect(403);
    update(ownerId, { customPermissions: permissions });
    spy.mockImplementationOnce(async (...args) => {
      const bytes = await read(...args);
      await admin.put('/api/v1/graphics-studio/settings').set(header, 'web').send({
        studioUrl, revision: 0, enabled: false, certificationEnabled: false,
      }).expect(200);
      return bytes;
    });
    const disabled = await admin.get(url).expect(403);
    expect(disabled.body).toMatchObject({ fallback: 'poster' });
    expect(disabled.text).not.toContain('private-layout');
  } finally { vi.restoreAllMocks(); close(); }
});
