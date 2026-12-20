import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { createApp } from '../../src/server/app';
import { createFullBackup, verifyBackupBundle } from '../../src/server/backupDelivery';
import { loadConfig } from '../../src/server/config';
import { NewsroomDatabase } from '../../src/server/db';
import { privateGraphicsDirectory } from '../../src/server/graphicsCertificationArtifacts';
import { nativeFields } from '../../src/server/graphicsBuiltinCertification';
import type { OgrafTemplateDocument } from '../../src/shared/ografTemplateDocument';

const api = '/api/v1/graphics-studio/drafts';
const template: OgrafTemplateDocument = {
  name: 'شارة الضيف', schemaVersion: 1, aspectRatio: '16:9',
  layers: [{ id: 'name', kind: 'text', value: 'اسم الضيف', field: 'guest', color: '#ffffff',
    alignment: 'right', direction: 'rtl', fontSize: 32, width: 400, height: 50, x: 10, y: 20, startMs: 0, endMs: 1000 }],
};

it('keeps executable projects outside the production studio and supports explicit opt-out', () => {
  const env = { NODE_ENV: 'production', SEED_DEMO_DATA: 'false' };
  expect(loadConfig(env)).toMatchObject({ experimentalGraphicsStudioDrafts: true, graphicsUpstreamPilot: false });
  expect(loadConfig({ ...env, MADAR_GRAPHICS_STUDIO_DRAFTS: 'false' }).experimentalGraphicsStudioDrafts).toBe(false);
  expect(nativeFields({ ...template, layers: [] })).toBeNull();
  expect(nativeFields({ ...template, layers: [{ id: 'resource', kind: 'image', mediaId: 'local',
    x: 1, y: 1, width: 4, height: 4, startMs: 10, endMs: 50 }] })).toBeNull();
});

it('certifies a data-only project once, retries storage failures, requires independent approval and restores its private package', async () => {
  const server = await createTestServer({ MADAR_GRAPHICS_STUDIO_DRAFTS: 'true' });
  const exportDir = await mkdtemp(join(tmpdir(), 'madar-native-'));
  try {
    const { app } = createApp(server.db, { ...server.config, graphicsUpstreamPilot: false });
    const author = await loginAgent(app, 'admin@akhbar.tv');
    const reviewer = await loginAgent(app, 'editor@akhbar.tv');
    const owner = (await author.get('/api/v1/auth/me')).body.user.id;
    const approver = (await reviewer.get('/api/v1/auth/me')).body.user.id;
    for (const id of [owner, approver]) {
      const row = server.db.getRow('users', id)!;
      server.db.writeRow('users', id, { ...row.d, stationId: 'gaza', departmentId: 'news',
        ...(id === owner ? {} : { customPermissions: ['media.view', 'media.graphics_approve'] }) }, row.p, null);
    }
    const header = 'X-NRCS-Client';
    const draft = api + '/built-in';
    const save = (data: unknown) => author.put(draft).set(header, 'web').send({ revision: 0, source: JSON.stringify(data) });
    await save({ ...template, module: 'untrusted.js' }).expect(400);
    await save({ id: 'upstream', name: 'external', mainCompositionId: 'main', compositions: [{ id: 'main' }] }).expect(400);
    await save(template).expect(200);
    const stage = () => author.post(draft + '/certification-candidates').set(header, 'web').send({ revision: 1 });
    // A transient file-system error must not force the author to rewrite the template.
    const privateDir = join(server.dir, privateGraphicsDirectory);
    await writeFile(privateDir, 'temporary obstruction');
    const failed = (await stage().expect(201)).body;
    expect(failed.state).toBe('certification_failed');
    await unlink(privateDir);
    const { id } = failed;
    await Promise.all([stage().expect(200), stage().expect(200)]);
    expect((await stage().expect(200)).body).toMatchObject({ id, state: 'verified_evidence' });
    expect((await reviewer.get(api + '/review-queue')).body.items).toHaveLength(1);
    const review = api + '/review/' + owner + '/' + id;
    const approved = api + '/library/' + id;
    await author.get(approved + '/editorial-fields').expect(404);
    const evidence = (await reviewer.get(review).expect(200)).body;
    expect(evidence.document).toEqual(template);
    const decision = { revision: 1, packageSha256: evidence.packageSha256 };
    await author.post(review).set(header, 'web').send(decision).expect(403);
    await reviewer.post(review).set(header, 'web').send(decision).expect(200);
    await reviewer.post(review).set(header, 'web').send(decision).expect(409);
    expect((await reviewer.get(api + '/review-queue')).body.items).toHaveLength(0);
    // Returning a newer revision must not publish it or unpin the earlier approval.
    await author.put(draft).set(header, 'web').send({ revision: 1, source: JSON.stringify({ ...template, name: 'نسخة ثانية' }) }).expect(200);
    const submitNext = () => author.post(draft + '/certification-candidates').set(header, 'web').send({ revision: 2 });
    const next = (await submitNext().expect(201)).body;
    const nextReview = api + '/review/' + owner + '/' + next.id;
    const received = (await reviewer.get(nextReview).expect(200)).body;
    const nextDecision = { revision: 2, packageSha256: received.packageSha256 };
    const returned = { ...nextDecision, changeRequest: 'تعديل موضع الاسم' };
    await author.post(nextReview).set(header, 'web').send(returned).expect(403);
    await reviewer.post(nextReview).set(header, 'web').send({ ...returned, changeRequest: '   ' }).expect(400);
    await reviewer.post(nextReview).set(header, 'web').send({ ...returned, revision: 1 }).expect(409);
    await reviewer.post(nextReview).set(header, 'web').send(returned).expect(200);
    await reviewer.post(nextReview).set(header, 'web').send(nextDecision).expect(409);
    expect((await submitNext().expect(200)).body).toMatchObject({ state: 'changes_requested', changeRequest: returned.changeRequest });
    expect((await reviewer.get(api + '/review-queue')).body.items).toHaveLength(0);
    await author.get(api + '/library/' + next.id + '/editorial-fields').expect(404);
    const archive = await reviewer.get(approved + '/package').buffer(true).expect(200);
    expect(createHash('sha256').update(archive.body).digest('hex')).toBe(decision.packageSha256);
    const zip = await JSZip.loadAsync(archive.body, { checkCRC32: true });
    expect(Object.keys(zip.files).sort()).toEqual(['manifest.json', 'template.json']);
    expect(JSON.parse(await zip.file('template.json')!.async('string'))).toEqual(template);
    const backup = await createFullBackup(server.db, { backupRetention: 2, backupDirectory: exportDir });
    const cold = join(exportDir, backup.file.fileName + '.bundle');
    expect(await verifyBackupBundle(cold)).toMatchObject({ valid: true });
    const replica = new NewsroomDatabase(cold);
    try {
      const restored = createApp(replica, { ...server.config, dataDir: cold, graphicsUpstreamPilot: false });
      const actor = await loginAgent(restored.app, 'admin@akhbar.tv');
      const response = await actor.get(approved + '/editorial-fields').expect(200);
      expect(response.body).toMatchObject({ revision: 1, document: template, fields: [{ key: 'guest', required: true }] });
      expect((await actor.get(approved + '/package').buffer(true).expect(200)).body).toEqual(archive.body);
    } finally { replica.close(); }
  } finally {
    server.close();
    await rm(exportDir, { recursive: true, force: true });
  }
});
