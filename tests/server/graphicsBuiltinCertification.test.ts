import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { createApp } from '../../src/server/app';
import { createFullBackup, verifyBackupBundle } from '../../src/server/backupDelivery';
import { loadConfig } from '../../src/server/config';
import { NewsroomDatabase } from '../../src/server/db';
import * as artifacts from '../../src/server/graphicsCertificationArtifacts';
import { nativeFields } from '../../src/server/graphicsBuiltinCertification';
import type { OgrafTemplateDocument } from '../../src/shared/ografTemplateDocument';

const api = '/api/v1/graphics-studio/drafts';
const template: OgrafTemplateDocument = {
  name: 'شارة الضيف', schemaVersion: 1, aspectRatio: '16:9',
  layers: [{ id: 'name', kind: 'text', value: 'اسم الضيف', field: 'guest', color: '#ffffff',
    alignment: 'right', direction: 'rtl', fontSize: 32, width: 400, height: 50, x: 10, y: 20, startMs: 0, endMs: 1000 }],
};

it('allows a scoped admin to approve only a verified personal revision under current policy', async () => {
  const { app, db, config, close } = await createTestServer();
  const exportDir = await mkdtemp(join(tmpdir(), 'madar-self-approved-'));
  try {
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const owner = (await admin.get('/api/v1/auth/me')).body.user.id;
    const scope = { stationId: 'gaza', departmentId: 'news' };
    const identity = (role: string, permissions: string[], changes = {}) => {
      const row = db.getRow('users', owner)!;
      db.writeRow('users', owner, { ...row.d, ...scope, role, customPermissions: permissions, ...changes }, row.p, null);
    };
    const permissions = ['media.view', 'media.upload', 'media.graphics_approve', 'system.settings'];
    identity('ADMIN', permissions);
    const header = 'X-NRCS-Client';
    const policy = (revision: number, requireIndependentReview: boolean) =>
      admin.put('/api/v1/graphics-studio/settings').set(header, 'web').send({ revision, requireIndependentReview }).expect(200);
    const draft = api + '/personal';
    await admin.put(draft).set(header, 'web').send({ revision: 0, source: JSON.stringify(template) }).expect(200);
    const { id } = (await admin.post(draft + '/certification-candidates').set(header, 'web').send({ revision: 1 }).expect(201)).body;
    const review = api + '/review/' + owner + '/' + id;
    const queue = api + '/review-queue';
    await admin.get(queue).expect(200, { items: [] });
    await admin.get(review).expect(403);
    await admin.get(review + '/package').expect(403);
    await policy(0, false);
    expect((await admin.get(queue).expect(200)).body).toMatchObject({ canSelfApprove: true, items: [{ id, ownerId: owner }] });
    const inspected = (await admin.get(review).expect(200)).body;
    expect(inspected.document).toEqual(template);
    const bytes = (await admin.get(review + '/package').buffer(true).expect(200)).body;
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(inspected.packageSha256);
    const approve = (extra = {}) => admin.post(review).set(header, 'web').send({ revision: 1, packageSha256: inspected.packageSha256, ...extra });
    await approve({ changeRequest: 'طلب تعديل لنفسي' }).expect(403);
    await approve({ packageSha256: '0'.repeat(64) }).expect(409);
    identity('EDITOR', permissions);
    await admin.get(queue).expect(200, { items: [] });
    await admin.get(review).expect(403);
    await admin.get(review + '/package').expect(403);
    await approve().expect(403);
    identity('ADMIN', ['!media.graphics_approve']);
    await admin.get(queue).expect(403);
    await approve().expect(403);
    identity('ADMIN', permissions, { departmentId: 'other' });
    expect((await admin.get(queue).expect(200)).body.items).toEqual([]);
    await approve().expect(404);
    identity('ADMIN', permissions);
    // A policy change after the file read must win before the write commits.
    const read = artifacts.readGraphicsCertificationArtifact;
    vi.spyOn(artifacts, 'readGraphicsCertificationArtifact').mockImplementationOnce(async (...args) => {
      const archive = await read(...args);
      await policy(1, true);
      return archive;
    });
    await approve().expect(403);
    await admin.get(api + '/library').expect(200, { items: [] });
    await policy(2, false);
    expect((await approve().expect(200)).body).toMatchObject({ state: 'approved', reviewedBy: owner, selfApproved: true });
    await approve().expect(409);
    await policy(3, true);
    await admin.get(queue).expect(200, { items: [] });
    expect((await admin.get(api + '/library').expect(200)).body.items).toMatchObject([{ id, selfApproved: true }]);
    expect((await admin.get(api + '/library/' + id + '/editorial-fields').expect(200)).body.document).toEqual(template);
    expect((await admin.get(api + '/library/' + id + '/package').buffer(true).expect(200)).body).toEqual(bytes);
    const logs = db.listCollection('auditLogs').filter(r => r.d.actionType === 'GRAPHICS_STUDIO_SELF_APPROVED');
    expect(logs.map(r => r.d)).toMatchObject([{ userId: owner, targetId: id }]);
    expect(JSON.stringify(logs)).not.toContain(template.name);
    const backup = await createFullBackup(db, { backupRetention: 2, backupDirectory: exportDir });
    const cold = join(exportDir, backup.file.fileName + '.bundle');
    expect(await verifyBackupBundle(cold)).toMatchObject({ valid: true });
    const replica = new NewsroomDatabase(cold);
    try {
      const restored = createApp(replica, { ...config, dataDir: cold });
      const actor = await loginAgent(restored.app, 'admin@akhbar.tv');
      const approved = api + '/library/' + id;
      expect((await actor.get(approved + '/editorial-fields').expect(200)).body.document).toEqual(template);
      const rehearsal = (await actor.get(approved + '/rehearsal/1').expect(200)).body;
      expect(JSON.parse(rehearsal.source)).toEqual(template);
      expect(rehearsal).toMatchObject({ studioUrl: '', fields: [{ key: 'guest' }] });
      expect((await actor.get(approved + '/package').buffer(true).expect(200)).body).toEqual(bytes);
    } finally { replica.close(); }
  } finally {
    vi.restoreAllMocks();
    close();
    await rm(exportDir, { recursive: true, force: true });
  }
});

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
    const privateDir = join(server.dir, artifacts.privateGraphicsDirectory);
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
