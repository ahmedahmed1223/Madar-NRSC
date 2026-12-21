import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => { server = await createTestServer({ MADAR_GRAPHICS_STUDIO_DRAFTS: 'true' }); });
afterAll(() => server.close());

const api = '/api/v1/graphics-studio/drafts';
const draftPath = api + '/studio-test-lower-third';
const fixture = (name = 'عنوان تجريبي') => JSON.stringify({
  id: 'untitled-example',
  name,
  mainCompositionId: 'main',
  compositions: [{ id: 'main', layers: [] }],
}, null, 2) + '\n';

it('reopens exact editable bytes privately and atomically guards stale saves', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const editor = await loginAgent(server.app, 'editor@akhbar.tv');
  await request(server.app).get(api).expect(401);
  const save = (agent: typeof admin, revision: number, source: string) =>
    agent.put(draftPath).set('X-NRCS-Client', 'web').send({ revision, source });
  const source = fixture();
  await save(admin, 0, source).expect(200).expect(res => expect(res.body).toMatchObject({
    revision: 1, state: 'draft', name: 'عنوان تجريبي',
  }));
  const secondSession = await loginAgent(server.app, 'admin@akhbar.tv');
  await secondSession.get(draftPath).expect(200).expect(res => {
    expect(res.body.source).toBe(source);
    expect(res.headers['cache-control']).toContain('no-store');
  });
  await editor.get(api).expect(200, { items: [] });
  await editor.get(draftPath).expect(404);
  await save(editor, 1, fixture('نسخة ليست له')).expect(404);
  const responses = await Promise.all([
    save(admin, 1, fixture('المحاولة الأولى')),
    save(secondSession, 1, fixture('المحاولة الثانية')),
  ]);
  expect(responses.map(x => x.status).sort()).toEqual([200, 409]);
  const winner = responses.find(x => x.status === 200)!;
  await admin.get(api).expect(200).expect(res => {
    expect(res.body.items).toMatchObject([{ id: 'studio-test-lower-third', revision: 2, name: winner.body.name, state: 'draft' }]);
    expect(res.body.items[0]).not.toHaveProperty('source');
  });
});

it('refuses invalid or oversized input and does not accept client approval claims', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const id = api + '/invalid-input';
  const save = (data: object) => admin.put(id).set('X-NRCS-Client', 'web').send(data);
  for (const data of [
    { revision: 0, source: 'not a Studio document' },
    { revision: 0, source: JSON.stringify({ ...JSON.parse(fixture()), mainCompositionId: 'missing' }) },
    { revision: 0, source: 'ض'.repeat(550_000) },
    { revision: 0, source: fixture(), certified: true },
    { revision: 0, source: fixture(), state: 'approved' },
  ]) await save(data).expect(400);
  await admin.get(id).expect(404);
});

it('does not expose graphics storage when explicitly turned off', async () => {
  const disabled = await createTestServer({ MADAR_GRAPHICS_STUDIO_DRAFTS: 'false' });
  try {
    const admin = await loginAgent(disabled.app, 'admin@akhbar.tv');
    await admin.get(api).expect(404);
  } finally { disabled.close(); }
});

it('freezes the exact owner revision once for certification without approving it', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const editor = await loginAgent(server.app, 'editor@akhbar.tv');
  const path = api + '/submission-example';
  const submission = path + '/certification-candidates';
  const source = fixture('مراجعة معزولة');
  const stage = (data: object, agent = admin) =>
    agent.post(submission).set('X-NRCS-Client', 'web').send(data);
  await admin.put(path).set('X-NRCS-Client', 'web').send({ revision: 0, source }).expect(200);
  await stage({ revision: 1 }, editor).expect(404);
  await stage({ revision: 1, source: fixture('نص مزيف'), approved: true }).expect(400);
  const first = await stage({ revision: 1 }).expect(201);
  expect(first.body).toMatchObject({ draftId: 'submission-example', revision: 1, state: 'pending_certification' });
  expect(first.body).not.toHaveProperty('source');
  await stage({ revision: 1 }).expect(200, first.body);
  await admin.put(path).set('X-NRCS-Client', 'web').send({ revision: 1, source: fixture('أحدث') }).expect(200);
  await stage({ revision: 1 }).expect(409);
  const second = await stage({ revision: 2 }).expect(201);
  expect(second.body.id).not.toBe(first.body.id);
  await admin.get(submission).expect(200, { items: [second.body, first.body] });
  await editor.get(submission).expect(404);
  const owner = (await admin.get('/api/v1/auth/me').expect(200)).body.user.id;
  const snapshots = JSON.parse(server.db.getMeta('graphicsStudio.candidates.owner:' + owner)!);
  expect(snapshots[1]).toMatchObject({
    id: first.body.id,
    sha256: createHash('sha256').update(source, 'utf8').digest('hex'),
  });
  expect(snapshots[1]).not.toHaveProperty('source');
  expect(server.db.listMetadataWithPrefix('graphicsStudio.source:').some(row => row.value === source)).toBe(true);
});

it('leases the frozen revision once and records evidence without approving the draft', async () => {
  const { readVerifiedGraphicsArtifact, runPendingGraphicsCertification } = await import('../../src/server/graphicsStudioDraftsRouter');
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const path = api + '/leased-certification';
  const current = fixture('إصدار معزول');
  await admin.put(path).set('X-NRCS-Client', 'web').send({ revision: 0, source: current }).expect(200);
  const target = path + '/certification-candidates';
  const candidate = (await admin.post(target).set('X-NRCS-Client', 'web').send({ revision: 1 }).expect(201)).body;
  const owner = (await admin.get('/api/v1/auth/me').expect(200)).body.user.id;
  const run = async (job: ReturnType<typeof import('../../src/server/graphicsCertificationTransfer').prepareGraphicsCertification>) => {
    expect(job.projectBytes.toString('utf8')).toBe(current);
    const packageBytes = new Uint8Array([80, 75, 3, 4]);
    const { lease, revision, build, candidateId, sourceSha256 } = job;
    return { packageBytes, result: { lease, revision, build, candidateId, sourceSha256,
      packageSha256: createHash('sha256').update(packageBytes).digest('hex'),
      checks: { semantics: 'pass', manifest: 'pass', archive: 'pass', module: 'pass', lifecycle: 'pass' },
    }};
  };
  const execute = () => runPendingGraphicsCertification(server.db, owner, candidate.id, 'a'.repeat(40), run);
  const outcomes = await Promise.all([execute(), execute()]);
  expect(outcomes.map(x => x.status).sort()).toEqual(['not_claimed', 'verified_evidence']);
  await admin.get(target).expect(200).expect(res => {
    const item = res.body.items[0];
    expect(item.state).toBe('verified_evidence');
    expect(item).not.toHaveProperty('lease');
    expect(item).not.toHaveProperty('evidence');
    expect(item).not.toHaveProperty('artifactRef');
  });
  const verified = await readVerifiedGraphicsArtifact(server.db, owner, candidate.id);
  expect(verified?.bytes).toEqual(Buffer.from([80, 75, 3, 4]));
  expect(await readVerifiedGraphicsArtifact(server.db, 'another-owner', candidate.id)).toBeNull();
  expect(await readVerifiedGraphicsArtifact(server.db, owner, '../something')).toBeNull();
  const rows = JSON.parse(server.db.getMeta('graphicsStudio.candidates.owner:' + owner)!);
  expect(rows[0].artifactRef).toMatch(/^[0-9a-f-]{36}$/);
  const storedPath = join(server.dir, 'graphics-certification-private', rows[0].artifactRef + '.zip');
  writeFileSync(storedPath, Buffer.from([80, 75, 3, 5]));
  await expect(readVerifiedGraphicsArtifact(server.db, owner, candidate.id)).rejects.toThrow('integrity');
  await admin.get(path).expect(200).expect(res => expect(res.body.state).toBe('draft'));
  await admin.put(path).set('X-NRCS-Client', 'web').send({ revision: 1, source: fixture('مراجعة لاحقة') }).expect(200);
  const second = (await admin.post(target).set('X-NRCS-Client', 'web').send({ revision: 2 }).expect(201)).body;
  expect((await runPendingGraphicsCertification(server.db, owner, second.id, 'a'.repeat(40), async () => {
    throw new Error('isolated worker interrupted');
  })).status).toBe('certification_failed');
  await admin.get(target).expect(200).expect(res => expect(res.body.items[0].state).toBe('certification_failed'));
  await admin.put(path).set('X-NRCS-Client', 'web').send({ revision: 2, source: current }).expect(200);
  const third = (await admin.post(target).set('X-NRCS-Client', 'web').send({ revision: 3 }).expect(201)).body;
  let release: (() => void) | undefined;
  const originalTime = Date.now();
  const time = vi.spyOn(Date, 'now').mockReturnValue(originalTime);
  try {
    const previous = runPendingGraphicsCertification(server.db, owner, third.id, 'a'.repeat(40),
      job => new Promise(resolve => { release = () => { void run(job).then(resolve); }; }));
    await Promise.resolve();
    expect(release).toBeTypeOf('function');
    time.mockReturnValue(originalTime + 151_000);
    expect((await runPendingGraphicsCertification(server.db, owner, third.id, 'a'.repeat(40), run)).status)
      .toBe('verified_evidence');
    release?.();
    expect((await previous).status).toBe('lease_lost');
  } finally {
    time.mockRestore();
    release?.();
  }
});

it.runIf(Boolean(process.env.MADAR_SYNTHETIC_OGRAF_RECEIPT))(
  'consumes the isolated upstream receipt for a frozen candidate in the actual database', async () => {
    const fixtureServer = await createTestServer({ MADAR_GRAPHICS_STUDIO_DRAFTS: 'true' });
    try {
      const { readVerifiedGraphicsArtifact, runPendingGraphicsCertification } = await import('../../src/server/graphicsStudioDraftsRouter');
      const receipt = JSON.parse(readFileSync(process.env.MADAR_SYNTHETIC_OGRAF_RECEIPT!, 'utf8'));
      const { projectOgrafEditorialFields } = await import('../../src/shared/ografEditorialFields');
      const editorialFields = receipt.manifestSchema === undefined ? undefined : projectOgrafEditorialFields(receipt.manifestSchema.schema);
      const source = readFileSync(process.env.MADAR_SYNTHETIC_OGRAF_SOURCE!, 'utf8');
      const build = process.env.MADAR_SYNTHETIC_OGRAF_BUILD!;
      const admin = await loginAgent(fixtureServer.app, 'admin@akhbar.tv');
      const reviewer = await loginAgent(fixtureServer.app, 'editor@akhbar.tv');
      const reviewerId = (await reviewer.get('/api/v1/auth/me').expect(200)).body.user.id;
      for (const [id, permissions] of [['usr-1', undefined], [reviewerId, ['media.view', 'media.graphics_approve']]] as const) {
        const row = fixtureServer.db.getRow('users', id)!;
        fixtureServer.db.writeRow('users', id, { ...row.d, stationId: 'gaza', departmentId: 'qa-cold-graphics',
          ...(permissions ? { customPermissions: permissions } : {}) }, row.p, null);
      }
      const path = api + '/real-isolated-certificate';
      const target = path + '/certification-candidates';
      await admin.put(path).set('X-NRCS-Client', 'web').send({ revision: 0, source }).expect(200);
      const candidate = (await admin.post(target).set('X-NRCS-Client', 'web').send({ revision: 1 }).expect(201)).body;
      const owner = (await admin.get('/api/v1/auth/me').expect(200)).body.user.id;
      const execution = await runPendingGraphicsCertification(fixtureServer.db, owner, candidate.id, build, async job => {
        expect(job.projectBytes).toEqual(Buffer.from(source));
        const { lease, revision, candidateId } = job;
        expect(receipt.checks).toEqual(['project', 'manifest', 'package', 'module', 'lifecycle']);
        const packageBytes = Buffer.from(receipt.packageBase64, 'base64');
        expect(packageBytes.length).toBe(receipt.packageBytes);
        return { packageBytes, result: { lease, revision, build, candidateId,
          sourceSha256: receipt.projectSha256, packageSha256: receipt.packageSha256,
          ...(editorialFields === undefined ? {} : { editorialFields }),
          checks: { semantics: 'pass', manifest: 'pass', archive: 'pass', module: 'pass', lifecycle: 'pass' },
        }};
      });
      expect(execution.status).toBe('verified_evidence');
      await admin.get(path).expect(200).expect(res => expect(res.body.state).toBe('draft'));
      const stored = JSON.parse(fixtureServer.db.getMeta('graphicsStudio.candidates.owner:' + owner)!);
      const verified = await readVerifiedGraphicsArtifact(fixtureServer.db, owner, candidate.id);
      expect(verified?.bytes).toEqual(Buffer.from(receipt.packageBase64, 'base64'));
      expect(stored[0].evidence.packageSha256).toBe(receipt.packageSha256);
      expect(verified?.evidence.editorialFields).toEqual(editorialFields);
      await reviewer.post(api + '/review/' + owner + '/' + candidate.id).set('X-NRCS-Client', 'web')
        .send({ revision: 1, packageSha256: receipt.packageSha256 }).expect(200);
      const newsId = 'graf-cold-news';
      if (editorialFields?.some(field => field.key === 'guest')) {
        const write = await admin.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{
          c: 'news', id: newsId, op: 'upsert', d: { id: newsId, authorId: owner, status: 'DRAFT',
            title: 'خبر استعادة القالب', content: 'محتوى معزول للتجربة', stationId: 'gaza',
            approvedOgrafUsage: { mode: 'static', reference: { candidateId: candidate.id, revision: 1 },
              values: [{ key: 'guest', text: 'أمينة خليل' }] } },
        }] }).expect(200);
        expect(write.body.results[0]).toMatchObject({ ok: true });
      }
      const { rehearseBackup } = await import('../../src/server/databaseRecovery');
      const { createFullBackup, verifyBackupBundle } = await import('../../src/server/backupDelivery');
      const { NewsroomDatabase } = await import('../../src/server/db');
      const { createApp } = await import('../../src/server/app');
      const { loadConfig } = await import('../../src/server/config');
      const external = await fs.mkdtemp(join(tmpdir(), 'madar89-export-'));
      const cold = await fs.mkdtemp(join(tmpdir(), 'madar89-cold-restore-'));
      const negative = await fs.mkdtemp(join(tmpdir(), 'madar89-cold-missing-'));
      const ref = stored[0].artifactRef;
      const artifact = 'graphics-certification-private/' + ref + '.zip';
      try {
        const backup = await createFullBackup(fixtureServer.db, { backupRetention: 2, backupDirectory: external });
        const exported = join(external, backup.file.fileName + '.bundle');
        expect(await verifyBackupBundle(exported)).toMatchObject({ valid: true });
        await fs.cp(exported, cold, { recursive: true });
        await fs.cp(exported, negative, { recursive: true });
        await fs.unlink(join(negative, artifact));
        expect(await verifyBackupBundle(negative)).toMatchObject({ valid: false, reason: 'Missing bundled file', tamperedPath: artifact });
        const manifestPath = join(negative, 'manifest.json');
        const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
        manifest.files = manifest.files.filter((item: { path: string }) => item.path !== artifact);
        await fs.writeFile(manifestPath, JSON.stringify(manifest));
        expect(await verifyBackupBundle(negative)).toMatchObject({ valid: false, reason: 'Bundle does not match its private graphics inventory' });

        const config = loadConfig({ DATA_DIR: cold, NODE_ENV: 'test', SEED_DEMO_DATA: 'false', MADAR_GRAPHICS_STUDIO_DRAFTS: 'true',
          SESSION_SECRET: 'disposable-graphics-cold-recovery-test-secret' });
        const replica = new NewsroomDatabase(cold);
        try {
          if (editorialFields?.some(field => field.key === 'guest')) {
            expect(replica.getRow('news', newsId)?.d.approvedOgrafUsage).toMatchObject({
              reference: { candidateId: candidate.id, revision: 1 }, values: [{ key: 'guest', text: 'أمينة خليل' }],
            });
          }
          const { app } = createApp(replica, config);
          const actor = await loginAgent(app, 'admin@akhbar.tv');
          const path = api + '/library/' + candidate.id;
          await actor.get(path + '/editorial-fields').expect(200).expect(res => {
            expect(res.body).toMatchObject({ revision: 1, fields: editorialFields ?? null });
          });
          await request(app).get(path + '/poster/1').expect(401);
          await actor.get(path + '/poster/2').expect(404);
          const poster = await actor.get(path + '/poster/1').buffer(true).expect('Content-Type', /image\/png/).expect(200);
          expect(poster.headers['cache-control']).toContain('no-store');
          expect(poster.headers['x-content-type-options']).toBe('nosniff');
          expect(createHash('sha256').update(poster.body).digest('hex')).toBe(receipt.preview.sha256);
          const archive = await actor.get(path + '/package').buffer(true).expect(200);
          expect(createHash('sha256').update(archive.body).digest('hex')).toBe(receipt.packageSha256);
          await fs.unlink(join(cold, artifact));
          await actor.get(path + '/package').expect(409);
          await actor.get(path + '/poster/1').expect(409);
        } finally { replica.close(); }

        const settings = fixtureServer.db.getRow('settings', 'singleton')!;
        fixtureServer.db.writeRow('settings', settings.id, { ...settings.d,
          storage: { ...settings.d.storage, primaryBackups: 'nas' } }, settings.p, null);
        const nas = await createFullBackup(fixtureServer.db, { backupRetention: 2, backupNasDirectory: external });
        expect(nas.target).toBe('nas');
        expect(await rehearseBackup(fixtureServer.db, nas.file.fileName, join(external, 'scratch')))
          .toMatchObject({ mediaVerified: true });
        await fs.unlink(join(nas.bundle, artifact));
        await expect(rehearseBackup(fixtureServer.db, nas.file.fileName, join(external, 'scratch')))
          .rejects.toThrow('Missing bundled file');
      } finally {
        await Promise.all([external, cold, negative].map(dir => fs.rm(dir, { recursive: true, force: true })));
      }
    } finally { fixtureServer.close(); }
  },
);

it('requires the isolated external receipt and intact archive even for an exempt administrator', async () => {
  const { runPendingGraphicsCertification, canAttachApprovedOgraf } = await import('../../src/server/graphicsStudioDraftsRouter');
  const { buildAuthContext } = await import('../../src/server/auth');
  const { app, db, dir, close } = await createTestServer({ MADAR_GRAPHICS_STUDIO_DRAFTS: 'true' });
  try {
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const owner = (await admin.get('/api/v1/auth/me')).body.user.id;
    const row = db.getRow('users', owner)!;
    const author = { ...row.d, stationId: 'gaza', departmentId: 'news' };
    db.writeRow('users', owner, author, row.p, null);
    const header = 'X-NRCS-Client';
    await admin.put('/api/v1/graphics-studio/settings').set(header, 'web')
      .send({ revision: 0, requireIndependentReview: false }).expect(200);
    const draft = api + '/personal-external';
    await admin.put(draft).set(header, 'web').send({ revision: 0, source: fixture() }).expect(200);
    const { id } = (await admin.post(draft + '/certification-candidates').set(header, 'web').send({ revision: 1 }).expect(201)).body;
    const review = api + '/review/' + owner + '/' + id;
    const packageBytes = Buffer.from([80, 75, 3, 4, 55]);
    const packageSha256 = createHash('sha256').update(packageBytes).digest('hex');
    const approve = () => admin.post(review).set(header, 'web').send({ revision: 1, packageSha256 });
    await admin.get(review).expect(409);
    await approve().expect(409);
    await runPendingGraphicsCertification(db, owner, id, 'a'.repeat(40), async job => ({
      packageBytes,
      result: { lease: job.lease, revision: job.revision, build: job.build, candidateId: job.candidateId,
        sourceSha256: job.sourceSha256, packageSha256,
        checks: { semantics: 'pass', manifest: 'pass', archive: 'pass', module: 'pass', lifecycle: 'pass' } },
    }));
    expect((await admin.get(review).expect(200)).body.packageSha256).toBe(packageSha256);
    const [candidate] = JSON.parse(db.getMeta('graphicsStudio.candidates.owner:' + owner)!);
    const file = join(dir, 'graphics-certification-private', candidate.artifactRef + '.zip');
    await fs.writeFile(file, Buffer.from([80, 75, 3, 4, 56]));
    await admin.get(review + '/package').expect(409);
    await approve().expect(409);
    await admin.get(api + '/library').expect(200, { items: [] });
    await fs.writeFile(file, packageBytes);
    await approve().expect(200);
    const ref = { candidateId: id, revision: 1 };
    const actor = buildAuthContext(db, author, 'test');
    expect(canAttachApprovedOgraf(db, actor, ref, { stationId: 'gaza' })).toBe(true);
    expect(canAttachApprovedOgraf(db, actor, ref, { stationId: 'other' })).toBe(false);
  } finally { close(); }
});

it('requires a separate same-station reviewer and the inspected exact package', async () => {
  const { runPendingGraphicsCertification } = await import('../../src/server/graphicsStudioDraftsRouter');
  const author = await loginAgent(server.app, 'admin@akhbar.tv');
  const reviewer = await loginAgent(server.app, 'editor@akhbar.tv');
  const authorId = (await author.get('/api/v1/auth/me').expect(200)).body.user.id;
  const reviewerId = (await reviewer.get('/api/v1/auth/me').expect(200)).body.user.id;
  const editUser = (id: string, fields: Record<string, unknown>) => {
    const row = server.db.getRow('users', id)!;
    server.db.writeRow('users', id, { ...row.d, ...fields }, row.p, null);
  };
  editUser(authorId, { stationId: 'gaza', departmentId: 'qa-graphics' });
  editUser(reviewerId, { stationId: 'gaza', departmentId: 'qa-graphics' });
  const path = api + '/approval-example';
  await author.put(path).set('X-NRCS-Client', 'web').send({ revision: 0, source: fixture() }).expect(200);
  const { id } = (await author.post(path + '/certification-candidates')
    .set('X-NRCS-Client', 'web').send({ revision: 1 }).expect(201)).body;
  const review = api + '/review/' + authorId + '/' + id;
  const fieldsUrl = api + '/library/' + id + '/editorial-fields';
  const editorialFields = [{ key: 'guest', label: 'اسم الضيف', minLength: 1, maxLength: 60, required: true }];
  const approve = (agent: typeof reviewer, packageSha256: string) =>
    agent.post(review).set('X-NRCS-Client', 'web').send({ revision: 1, packageSha256 });
  const packageBytes = Buffer.from([80, 75, 3, 4, 55]);
  const packageSha256 = createHash('sha256').update(packageBytes).digest('hex');
  await approve(reviewer, packageSha256).expect(403);
  await reviewer.get(api + '/review-queue').expect(403);
  await approve(author, packageSha256).expect(403);
  editUser(reviewerId, { customPermissions: ['media.graphics_approve'], stationId: 'other-bureau' });
  await approve(reviewer, packageSha256).expect(404);
  editUser(reviewerId, { stationId: 'gaza' });
  await approve(reviewer, packageSha256).expect(409);
  await reviewer.get(api + '/review-queue').expect(200, { items: [] });
  await reviewer.get(api + '/library').expect(200, { items: [] });
  await runPendingGraphicsCertification(server.db, authorId, id, 'a'.repeat(40), async job => ({
    packageBytes,
    result: { lease: job.lease, revision: job.revision, build: job.build, candidateId: job.candidateId,
      sourceSha256: job.sourceSha256, packageSha256, editorialFields,
      checks: { semantics: 'pass', manifest: 'pass', archive: 'pass', module: 'pass', lifecycle: 'pass' },
    },
  }));
  await reviewer.get(api + '/library').expect(200, { items: [] });
  await reviewer.get(api + '/review-queue').expect(200).expect(res => {
    expect(res.body.items).toMatchObject([{ id, ownerId: authorId, revision: 1, name: 'عنوان تجريبي' }]);
    expect(res.body.items[0]).not.toHaveProperty('source');
    expect(res.body.items[0]).not.toHaveProperty('artifactRef');
  });
  await author.get(api + '/review-queue').expect(200, { items: [] });
  await reviewer.get(review).expect(200).expect(res => expect(res.body.packageSha256).toBe(packageSha256));
  await reviewer.get(api + '/library/' + id + '/package').expect(404);
  await reviewer.get(fieldsUrl).expect(404);
  await reviewer.get(api + '/library/' + id + '/poster/1').expect(404);
  await reviewer.get(review + '/package').expect(200).expect('Content-Disposition', /attachment/);
  await approve(reviewer, '4'.repeat(64)).expect(409);
  await approve(reviewer, packageSha256).expect(200).expect(res => {
    expect(res.body).toMatchObject({ revision: 1, state: 'approved', reviewedBy: reviewerId });
    expect(res.body.reviewedByName).toBeTruthy();
  });
  await approve(reviewer, packageSha256).expect(409);
  await reviewer.get(api + '/review-queue').expect(200, { items: [] });
  const library = api + '/library';
  await author.get(fieldsUrl).expect(200, { revision: 1, fields: editorialFields });
  await author.get(library).expect(200).expect(res => {
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({ id, revision: 1, name: 'عنوان تجريبي' });
    expect(res.body.items[0]).not.toHaveProperty('artifactRef');
    expect(res.body.items[0]).not.toHaveProperty('source');
  });
  await author.get(library + '/' + id + '/package').expect(200).expect(res => {
    expect(res.body).toEqual(packageBytes);
  });
  await author.put(path).set('X-NRCS-Client', 'web').send({ revision: 1, source: fixture('نسخة جديدة') }).expect(200);
  await author.get(library).expect(200).expect(res => expect(res.body.items[0].revision).toBe(1));
  editUser(reviewerId, { stationId: 'other-bureau' });
  await reviewer.get(library).expect(200, { items: [] });
  await reviewer.get(library + '/' + id + '/package').expect(404);
  await reviewer.get(fieldsUrl).expect(404);
  await reviewer.get(api + '/library/' + id + '/poster/1').expect(404);
  await author.get(fieldsUrl).expect(200, { revision: 1, fields: editorialFields });
  await author.get(path).expect(200).expect(res => expect(res.body.state).toBe('draft'));
});

it('pins only a currently approved in-scope Studio revision to a bulletin story', async () => {
  const { runPendingGraphicsCertification } = await import('../../src/server/graphicsStudioDraftsRouter');
  const author = await loginAgent(server.app, 'admin@akhbar.tv');
  const reviewer = await loginAgent(server.app, 'editor@akhbar.tv');
  const authorId = (await author.get('/api/v1/auth/me').expect(200)).body.user.id;
  const reviewerId = (await reviewer.get('/api/v1/auth/me').expect(200)).body.user.id;
  for (const [id, customPermissions] of [[authorId, undefined], [reviewerId, ['media.view', 'media.graphics_approve']]] as const) {
    const row = server.db.getRow('users', id)!;
    server.db.writeRow('users', id, { ...row.d, stationId: 'gaza', departmentId: 'qa-pin',
      ...(customPermissions ? { customPermissions } : {}) }, row.p, null);
  }
  const bulletinId = 'graf-pin-bulletin';
  const storyId = 'graf-pin-story';
  const header = 'X-NRCS-Client';
  const bulletin = server.db.listCollection('bulletins')[0].d;
  server.db.writeRow('bulletins', bulletinId, { ...bulletin, id: bulletinId, editorId: authorId, stationId: 'gaza', status: 'PLANNING' }, 0, authorId);
  const data = { id: storyId, bulletinId, type: 'READER', slug: 'تجربة تثبيت الجرافيك', script: 'نص عربي للاختبار', rank: 1000, status: 'DRAFT', writerId: authorId };
  server.db.writeRow('bulletinStories', storyId, data, 0, authorId);
  const current = () => server.db.getRow('bulletinStories', storyId)!;
  const save = async (graphics: unknown, patch: Record<string, unknown> = {}, actor = author) => {
    const base = current();
    const res = await actor.post('/api/v1/data/sync').set(header, 'web').send({
      ops: [{ c: 'bulletinStories', id: storyId, op: 'upsert', baseV: base.v,
        d: { ...base.d, ...patch, approvedOgraf: graphics } }],
    }).expect(200);
    return res.body.results[0];
  };
  const draft = api + '/story-pin-qa';
  await author.put(draft).set(header, 'web').send({ revision: 0, source: fixture('قالب ثابت النشرة') }).expect(200);
  const { id } = (await author.post(draft + '/certification-candidates').set(header, 'web').send({ revision: 1 }).expect(201)).body;
  const ref = { candidateId: id, revision: 1 };
  expect(await save(ref)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(current().d.approvedOgraf).toBeUndefined();
  const packageBytes = Buffer.from([80, 75, 3, 4, 55]);
  const packageSha256 = createHash('sha256').update(packageBytes).digest('hex');
  const reviewPath = api + '/review/' + authorId + '/' + id;
  expect((await runPendingGraphicsCertification(server.db, authorId, id, 'a'.repeat(40), async job => ({
    packageBytes, result: { lease: job.lease, revision: job.revision, build: job.build, candidateId: job.candidateId,
      sourceSha256: job.sourceSha256, packageSha256,
      editorialFields: [{ key: 'guest', label: 'اسم الضيف', minLength: 1, maxLength: 25, required: true }],
      checks: { semantics: 'pass', manifest: 'pass', archive: 'pass', module: 'pass', lifecycle: 'pass' } },
  }))).status).toBe('verified_evidence');
  expect(await save(ref)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  await reviewer.post(reviewPath).set(header, 'web').send({ revision: 1, packageSha256 }).expect(200);
  expect(await save({ ...ref, revision: 2 }, { killed: true })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(await save({ ...ref, revision: 2 })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(await save({ ...ref, url: 'https://example.invalid/' })).toMatchObject({ ok: false, code: 'INVALID' });
  const beforeParent = server.db.getRow('bulletins', bulletinId)!;
  const copies = [1,2].map(layer => ({ id: randomUUID(), reference: ref, layer, hidden: false,
    values: [{ key: 'guest', text: 'اسم الضيف ' + layer }] }));
  expect(await save(null, { ografInstances: copies })).toMatchObject({ ok: true });
  expect(current().d.ografInstances).toEqual(copies);
  expect(await save(null, { ografInstances: copies.map(item => ({...item, reference: {...ref, revision: 99}})) }))
    .toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(await save(null, { ografInstances: [] })).toMatchObject({ ok: true });
  server.db.writeRow('bulletins', bulletinId, { ...beforeParent.d, stationId: 'other-bureau' }, beforeParent.p, null);
  expect(await save(null, { ografInstances: copies })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(await save(ref)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  server.db.writeRow('bulletins', bulletinId, { ...beforeParent.d, status: 'ON_AIR' }, beforeParent.p, null);
  const beforeAirEdit = current();
  const refusedOnAir = await save(ref);
  expect(refusedOnAir.ok).toBe(false);
  expect(['INVALID', 'FORBIDDEN']).toContain(refusedOnAir.code);
  expect(current()).toEqual(beforeAirEdit);
  server.db.writeRow('bulletins', bulletinId, beforeParent.d, beforeParent.p, null);
  expect(await save(ref)).toMatchObject({ ok: true });
  expect(current().d.approvedOgraf).toEqual(ref);
  expect(current().d.ografCue).toBeUndefined();
  await author.put(draft).set(header, 'web').send({ revision: 1, source: fixture('مسودة أحدث') }).expect(200);
  expect(await save(ref, { script: 'تم تحديث النص لا القالب' })).toMatchObject({ ok: true });
  expect(current().d.approvedOgraf).toEqual(ref);
  const beforeEmpty = current();
  expect(await save(ref, { status: 'READY' })).toMatchObject({ ok: false, code: 'INVALID' });
  expect(await save(ref, { approvedOgrafUsage: null, status: 'READY' })).toMatchObject({ ok: false, code: 'INVALID' });
  expect(current()).toEqual(beforeEmpty);
  const designer = server.db.getRow('users', authorId)!;
  server.db.writeRow('users', authorId, { ...designer.d, departmentId: 'transferred' }, designer.p, null);
  expect(await save(ref, { status: 'READY' })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(current()).toEqual(beforeEmpty);
  server.db.writeRow('users', authorId, designer.d, designer.p, null);
  const desk = server.db.getRow('users', reviewerId)!;
  server.db.writeRow('users', reviewerId, { ...desk.d, customPermissions: ['bulletins.edit', '!media.view'] }, desk.p, null);
  expect(await save(ref, { status: 'READY' }, reviewer)).toMatchObject({ ok: false, code: 'INVALID' });
  expect(current()).toEqual(beforeEmpty);
  const values = [{ key: 'guest', text: 'ريم سالم' }];
  const usage = { mode: 'static', values };
  expect(await save(null, { approvedOgrafUsage: usage })).toMatchObject({ ok: false, code: 'INVALID' });
  const beforeInvalid = current();
  for (const invalid of [
    { ...usage, values: [{ key: 'unknown', text: 'جديد' }] },
    { ...usage, values: [...values, ...values] },
    { ...usage, values: [{ key: 'guest', text: 'سطر\nجديد' }] },
    { ...usage, values: [{ key: 'guest', text: 'ا'.repeat(26) }] },
    { ...usage, url: 'https://example.invalid' },
    { ...usage, mode: 'timed', uploadId: 'missing', inMs: 200, outMs: 500 },
  ]) expect(await save(ref, { approvedOgrafUsage: invalid })).toMatchObject({ ok: false, code: 'INVALID' });
  expect(current()).toEqual(beforeInvalid);
  expect(await save(ref, { approvedOgrafUsage: { ...usage, values: [] } })).toMatchObject({ ok: true });
  expect(await save(ref, { status: 'READY' })).toMatchObject({ ok: false, code: 'INVALID' });
  expect(await save(ref, { approvedOgrafUsage: usage })).toMatchObject({ ok: true });
  expect(current().d.approvedOgrafUsage).toEqual(usage);
  expect(await save(ref, { status: 'READY' }, reviewer)).toMatchObject({ ok: true });
  expect(current().d.status).toBe('READY');
  const pinned = current();
  server.db.writeRow('bulletinStories', storyId, { ...pinned.d, status: 'APPROVED', approvals: [] }, pinned.p, null);
  expect(await save(ref, { approvedOgrafUsage: { ...usage, values: [{ key: 'guest', text: 'ضيف آخر' }] } })).toMatchObject({ ok: true });
  expect(current().d.status).toBe('READY');
  expect(current().d.approvals).toEqual([]);
  const replacement = await author.post('/api/v1/media/upload').set(header, 'web').set('Content-Type', 'video/webm')
    .set('X-File-Name', 'm89-usage.webm').send(readFileSync('scripts/graphics-lab/fixture/video.webm')).expect(201);
  const videoUrl = replacement.body.data.url;
  const uploadId = videoUrl.split('/').at(-1);
  const videoId = 'm89-usage-fixture';
  server.db.writeRow('media', videoId, { id: videoId, title: 'فيديو تجريبي', mediaType: 'VIDEO', durationSeconds: 5,
    url: videoUrl, ownerStationId: 'gaza' }, 0, authorId);
  const clip = { type: 'VO', clipMediaId: videoId, clipSeconds: 5, status: 'DRAFT' };
  const timed = { mode: 'timed', values, uploadId, inMs: 700, outMs: 3200 };
  expect(await save(ref, { ...clip, approvedOgrafUsage: timed })).toMatchObject({ ok: true });
  expect(current().d.approvedOgrafUsage).toEqual(timed);
  const beforeOverrun = current();
  expect(await save(ref, { clipSeconds: 9, approvedOgrafUsage: { ...timed, outMs: 5500 } })).toMatchObject({ ok: false, code: 'INVALID' });
  expect(await save(ref, { clipSeconds: 2 })).toMatchObject({ ok: false, code: 'INVALID' });
  expect(await save(ref, { approvedOgrafUsage: { ...timed, uploadId: 'different-upload' } })).toMatchObject({ ok: false, code: 'INVALID' });
  expect(current()).toEqual(beforeOverrun);
  expect(await save(null, { approvedOgrafUsage: null })).toMatchObject({ ok: true });
  expect(current().d.approvedOgrafUsage).toBeNull();
});

it('pins approved Studio graphics to an episode segment only during preparation in its programme station', async () => {
  const { runPendingGraphicsCertification } = await import('../../src/server/graphicsStudioDraftsRouter');
  const author = await loginAgent(server.app, 'admin@akhbar.tv');
  const reviewer = await loginAgent(server.app, 'editor@akhbar.tv');
  const authorId = (await author.get('/api/v1/auth/me').expect(200)).body.user.id;
  const reviewerId = (await reviewer.get('/api/v1/auth/me').expect(200)).body.user.id;
  for (const [id, customPermissions] of [[authorId, undefined], [reviewerId, ['media.view', 'media.graphics_approve']]] as const) {
    const row = server.db.getRow('users', id)!;
    server.db.writeRow('users', id, { ...row.d, stationId: 'gaza', departmentId: 'qa-episode-pin',
      ...(customPermissions ? { customPermissions } : {}) }, row.p, null);
  }
  const id = 'graphics-pin-episode';
  const programId = 'graphics-pin-programme';
  const now = new Date().toISOString();
  const sourceProgram = server.db.listCollection('programs')[0].d;
  const sourceEpisode = server.db.listCollection('episodes')[0].d;
  server.db.writeRow('programs', programId, { ...sourceProgram, id: programId, stationId: 'gaza' }, 0, authorId);
  const segment = { id: 'graphics-pin-segment', episodeId: id, title: 'فقرة تجريبية', orderIndex: 0,
    segmentType: 'INTRO', durationSeconds: 10, startTimeOffset: '00:00:00', endTimeOffset: '00:00:10', scriptText: 'نص عربي' };
  server.db.writeRow('episodes', id, { ...sourceEpisode, id, programId, stationId: undefined, ownerStationId: undefined,
    status: 'IN_PREPARATION', rundown: [segment], rundownSegments: undefined, updatedAt: now }, 0, authorId);
  const current = () => server.db.getRow('episodes', id)!;
  const header = 'X-NRCS-Client';
  const save = async (item: unknown, body: Record<string, unknown> = {}, key = 'rundown', use?: unknown, actor = author) => {
    const before = current();
    const res = await actor.post('/api/v1/data/sync').set(header, 'web').send({
      ops: [{ c: 'episodes', id, op: 'upsert', baseV: before.v,
        d: { ...before.d, ...body, [key]: [{ ...segment, approvedOgraf: item, ...(use === undefined ? {} : { approvedOgrafUsage: use }) }] } }],
    }).expect(200);
    return res.body.results[0];
  };
  const draft = api + '/episode-graphics-pin-qa';
  await author.put(draft).set(header, 'web').send({ revision: 0, source: fixture('فقرة برنامج') }).expect(200);
  const c = (await author.post(draft + '/certification-candidates').set(header, 'web').send({ revision: 1 }).expect(201)).body;
  const ref = { candidateId: c.id, revision: 1 };
  expect(await save(ref)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(await save(ref, {}, 'rundownSegments')).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  const packageBytes = Buffer.from([80, 75, 3, 4, 55]);
  const packageSha256 = createHash('sha256').update(packageBytes).digest('hex');
  expect((await runPendingGraphicsCertification(server.db, authorId, c.id, 'a'.repeat(40), async job => ({
    packageBytes, result: { lease: job.lease, revision: job.revision, build: job.build, candidateId: job.candidateId,
      sourceSha256: job.sourceSha256, packageSha256,
      editorialFields: [{ key: 'guest', label: 'اسم الضيف', minLength: 1, maxLength: 32, required: true }],
      checks: { semantics: 'pass', manifest: 'pass', archive: 'pass', module: 'pass', lifecycle: 'pass' } },
  }))).status).toBe('verified_evidence');
  await reviewer.post(api + '/review/' + authorId + '/' + c.id).set(header, 'web').send({ revision: 1, packageSha256 }).expect(200);
  expect(await save({ ...ref, revision: 2 })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  const prog = server.db.getRow('programs', programId)!;
  server.db.writeRow('programs', programId, { ...prog.d, stationId: 'other-bureau' }, prog.p, null);
  expect(await save(ref)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  server.db.writeRow('programs', programId, { ...prog.d, stationId: undefined, ownerStationId: undefined }, prog.p, null);
  expect(await save(ref, { stationId: 'gaza' })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  server.db.writeRow('programs', programId, prog.d, prog.p, null);
  const setInstances = async (items: unknown[]) => {
    const prev = current();
    const res = await author.post('/api/v1/data/sync').set(header, 'web').send({
      ops: [{ c: 'episodes', id, op: 'upsert', baseV: prev.v, d: { ...prev.d, rundown: [{ ...segment, ografInstances: items }] } }],
    }).expect(200);
    return res.body.results[0];
  };
  const appearances = [1,2].map(layer => ({ id: randomUUID(), reference: ref, layer, hidden: false, values: [] }));
  expect(await setInstances(appearances)).toMatchObject({ ok: true });
  expect(current().d.rundown[0].ografInstances).toEqual(appearances);
  expect(await setInstances([appearances[1], appearances[1]])).toMatchObject({ ok: false, code: 'INVALID' });
  expect(await setInstances([])).toMatchObject({ ok: true });
  expect(await save(ref)).toMatchObject({ ok: true });
  expect(current().d.rundown[0].approvedOgraf).toEqual(ref);
  await author.put(draft).set(header, 'web').send({ revision: 1, source: fixture('نسخة غير معتمدة') }).expect(200);
  expect(await save(ref, { description: 'وصف معدّل' })).toMatchObject({ ok: true });
  expect(current().d.rundown[0].approvedOgraf).toEqual(ref);
  const beforeUsage = current();
  expect(await save(ref, {}, 'rundown', { mode: 'static', values: [{ key: 'notDeclared', text: 'خاطئ' }] }))
    .toMatchObject({ ok: false, code: 'INVALID' });
  expect(await save(ref, {}, 'rundown', { mode: 'timed', values: [], uploadId: 'not-a-programme-video', inMs: 0, outMs: 1000 }))
    .toMatchObject({ ok: false, code: 'INVALID' });
  expect(await save(ref, { status: 'READY_FOR_BROADCAST' })).toMatchObject({ ok: false, code: 'INVALID' });
  expect(current()).toEqual(beforeUsage);
  const usage = { mode: 'static', values: [{ key: 'guest', text: 'سلمى خليل' }], reference: ref };
  expect(await save(ref, {}, 'rundown', usage)).toMatchObject({ ok: true });
  expect(await save(ref, { description: 'محرر قديم' })).toMatchObject({ ok: true });
  expect(current().d.rundown[0].approvedOgrafUsage).toEqual(usage);
  const second = (await author.post(draft + '/certification-candidates').set(header, 'web').send({ revision: 2 }).expect(201)).body;
  const secondRef = { candidateId: second.id, revision: 2 };
  expect((await runPendingGraphicsCertification(server.db, authorId, second.id, 'a'.repeat(40), async job => ({
    packageBytes, result: { lease: job.lease, revision: job.revision, build: job.build, candidateId: job.candidateId,
      sourceSha256: job.sourceSha256, packageSha256,
      editorialFields: [{ key: 'guest', label: 'اسم الضيف', minLength: 1, maxLength: 32, required: true }],
      checks: { semantics: 'pass', manifest: 'pass', archive: 'pass', module: 'pass', lifecycle: 'pass' } },
  }))).status).toBe('verified_evidence');
  await reviewer.post(api + '/review/' + authorId + '/' + second.id).set(header, 'web').send({ revision: 2, packageSha256 }).expect(200);
  const priorVersion = current();
  expect(await save(secondRef, {}, 'rundown', usage)).toMatchObject({ ok: false, code: 'INVALID' });
  expect(current()).toEqual(priorVersion);
  const secondUsage = { ...usage, reference: secondRef };
  expect(await save(secondRef, {}, 'rundown', secondUsage)).toMatchObject({ ok: true });
  expect(current().d.rundown[0].approvedOgrafUsage).toEqual(secondUsage);
  const producer = server.db.getRow('users', reviewerId)!;
  server.db.writeRow('users', reviewerId, { ...producer.d, customPermissions: ['episodes.view', 'episodes.edit', '!media.view'] }, producer.p, null);
  await reviewer.get(api + '/library').expect(403);
  const preHandoff = current();
  expect(await save(secondRef, {}, 'rundown', { ...secondUsage, values: [{ key: 'guest', text: 'اسم آخر' }] }, reviewer))
    .toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(current()).toEqual(preHandoff);
  const producerWithoutMedia = server.db.getRow('users', reviewerId)!;
  server.db.writeRow('users', reviewerId, { ...producerWithoutMedia.d, departmentId: 'other-department' }, producer.p, null);
  expect((await save(secondRef, { status: 'READY_FOR_BROADCAST' }, 'rundown', undefined, reviewer)).ok).toBe(false);
  expect(current()).toEqual(preHandoff);
  server.db.writeRow('users', reviewerId, producerWithoutMedia.d, producer.p, null);
  const handedOff = await save(secondRef, { status: 'READY_FOR_BROADCAST' }, 'rundown', undefined, reviewer);
  expect(handedOff.ok, handedOff.message).toBe(true);
  expect(current().d.rundown[0].approvedOgrafUsage).toEqual(secondUsage);
  expect(current().d.status).toBe('READY_FOR_BROADCAST');
  expect(await save(secondRef, {}, 'rundown', null)).toMatchObject({ ok: false, code: 'INVALID' });
  const result = await save(null);
  expect(result.ok).toBe(false);
  expect(current().d.rundown[0].approvedOgraf).toEqual(secondRef);

  const newsId = 'graphics-editorial-news';
  const news = { id: newsId, title: 'خبر تجربة الجرافيك', shortTitle: 'تجربة الجرافيك', authorId, stationId: 'gaza',
    content: 'نص خبر اصطناعي للتجربة.', summary: 'موجز تجريبي.', status: 'DRAFT', createdAt: now, updatedAt: now };
  server.db.writeRow('news', newsId, news, 0, authorId);
  const newsRow = () => server.db.getRow('news', newsId)!;
  const saveNews = async (data: Record<string, unknown>, omitGraphics = false, actor = author) => {
    const beforeNews = newsRow();
    const copy = { ...beforeNews.d, ...data };
    if (omitGraphics) delete copy.approvedOgrafUsage;
    const res = await actor.post('/api/v1/data/sync').set(header, 'web').send({
      ops: [{ c: 'news', id: newsId, op: 'upsert', baseV: beforeNews.v, d: copy }],
    }).expect(200);
    return res.body.results[0];
  };
  const baseline = newsRow();
  const newNews = async (id: string, fields: Record<string, unknown>) => {
    const response = await author.post('/api/v1/data/sync').set(header, 'web').send({
      ops: [{ c: 'news', id, op: 'upsert', d: { ...news, id, stationId: undefined,
        content: 'هذا نص تجريبي مكتمل لإرسال الخبر مع جرافيك معتمد إلى مكتب المراجعة مباشرة.', ...fields } }],
    }).expect(200);
    return response.body.results[0];
  };
  expect(await newNews('new-review-missing', { status: 'UNDER_REVIEW', approvedOgrafUsage: { ...secondUsage, values: [] } }))
    .toMatchObject({ ok: false, code: 'INVALID' });
  expect(await newNews('new-review-ok', { status: 'UNDER_REVIEW', approvedOgrafUsage: secondUsage }))
    .toMatchObject({ ok: true });
  expect(await newNews('new-draft-no-pin', {})).toMatchObject({ ok: true });
  expect(server.db.getRow('news', 'new-draft-no-pin')?.d.stationId).toBe('gaza');
  const legacyId = 'legacy-draft-no-pin';
  server.db.writeRow('news', legacyId, { ...news, id: legacyId, stationId: undefined }, 0, authorId);
  const attachLegacy = async (stationId?: string) => {
    const row = server.db.getRow('news', legacyId)!;
    const response = await author.post('/api/v1/data/sync').set(header, 'web').send({
      ops: [{ c: 'news', id: legacyId, op: 'upsert', baseV: row.v,
        d: { ...row.d, stationId, approvedOgrafUsage: secondUsage } }],
    }).expect(200);
    return response.body.results[0];
  };
  expect(await attachLegacy()).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(await attachLegacy('other-bureau')).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(await attachLegacy('gaza')).toMatchObject({ ok: true });
  expect(server.db.getRow('news', legacyId)?.d).toMatchObject({ stationId: 'gaza', approvedOgrafUsage: secondUsage });
  expect(await saveNews({ approvedOgrafUsage: { ...secondUsage, values: [{ key: 'unknown', text: 'قيمة' }] } }))
    .toMatchObject({ ok: false, code: 'INVALID' });
  expect(await saveNews({ approvedOgrafUsage: secondUsage, stationId: 'other-bureau' }))
    .toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(newsRow()).toEqual(baseline);
  const guestCues = [1,2].map(layer => ({ id: randomUUID(), reference: secondUsage.reference, layer, hidden: false,
    values: [{ key: 'guest', text: 'ضيف ' + layer }] }));
  expect(await saveNews({ ografInstances: guestCues })).toMatchObject({ ok: true });
  expect(await saveNews({ ografInstances: undefined })).toMatchObject({ ok: true });
  expect(newsRow().d.ografInstances).toEqual(guestCues);
  expect(await saveNews({ ografInstances: [], approvedOgrafUsage: { ...secondUsage, values: [] } })).toMatchObject({ ok: true });
  expect(await saveNews({ status: 'UNDER_REVIEW' })).toMatchObject({ ok: false, code: 'INVALID' });
  expect(await saveNews({ approvedOgrafUsage: secondUsage })).toMatchObject({ ok: true });
  expect(await saveNews({ content: 'نص معدل من محرر متوافق لاختبار حفظ اسم الضيف مع بقاء العنوان والمصدر في النسخة نفسها.' }, true)).toMatchObject({ ok: true });
  expect(newsRow().d.approvedOgrafUsage).toEqual(secondUsage);
  const submitted = await saveNews({ status: 'UNDER_REVIEW' });
  expect(submitted.ok, submitted.message).toBe(true);
  expect(await saveNews({ approvedOgrafUsage: { ...secondUsage, values: [{ key: 'guest', text: 'اسم جديد' }] } }))
    .toMatchObject({ ok: false, code: 'INVALID' });
  const desk = server.db.getRow('users', reviewerId)!;
  server.db.writeRow('users', reviewerId, { ...desk.d,
    customPermissions: ['news.view', 'news.approve', '!media.view'] }, desk.p, null);
  await reviewer.get(api + '/library').expect(403);
  const reviewedNews = newsRow();
  expect((await saveNews({ status: 'APPROVED', content: 'مادة غير مراجعة' }, true, reviewer)).ok).toBe(false);
  expect((await saveNews({ status: 'APPROVED', approvedOgrafUsage: null }, false, reviewer)).ok).toBe(false);
  const deskScoped = server.db.getRow('users', reviewerId)!;
  server.db.writeRow('users', reviewerId, { ...deskScoped.d, departmentId: 'other-department' }, desk.p, null);
  expect((await saveNews({ status: 'APPROVED' }, true, reviewer)).ok).toBe(false);
  expect(newsRow()).toEqual(reviewedNews);
  server.db.writeRow('users', reviewerId, deskScoped.d, desk.p, null);
  const approvedByDesk = await saveNews({ status: 'APPROVED' }, true, reviewer);
  expect(approvedByDesk.ok, approvedByDesk.message).toBe(true);
  expect(newsRow().d.status).toBe('APPROVED');
  await reviewer.get(api + '/library').expect(403);
  expect(newsRow().d.approvedOgrafUsage).toEqual(secondUsage);
});
