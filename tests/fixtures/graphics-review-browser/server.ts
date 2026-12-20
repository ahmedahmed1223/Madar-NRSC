import path from 'node:path';
import { copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, existsSync, statSync } from 'node:fs';
import { createServer } from 'vite';
import { loadConfig } from '../../../src/server/config';
import { openConfiguredDatabase } from '../../../src/server/openDatabase';
import { seedDatabase } from '../../../src/server/seed';
import { projectOgrafEditorialFields } from '../../../src/shared/ografEditorialFields';
import { createApp } from '../../../src/server/app';
import { runPendingGraphicsCertification } from '../../../src/server/graphicsStudioDraftsRouter';

async function main() {
  const config = loadConfig();
  if (process.env.E2E_GRAPHICS_STUDIO_REVIEW !== 'true' || !config.dataDir.startsWith('/tmp/madar89-host-e2e.') ||
      config.isProduction || config.host !== '127.0.0.1' || config.database.defaultEngine !== 'sqlite') throw new Error('Local disposable fixture required');
  const db = openConfiguredDatabase(config.dataDir, config.database);
  await seedDatabase(db, config);
  const receipt = JSON.parse(readFileSync(process.env.MADAR_SYNTHETIC_OGRAF_RECEIPT!, 'utf8'));
  const exact = readFileSync(process.env.MADAR_SYNTHETIC_OGRAF_SOURCE!);
  const build = process.env.MADAR_SYNTHETIC_OGRAF_BUILD!;
  const requestPath = path.join(config.dataDir, 'certify-test-request.json');
  const claimedPath = requestPath + '.claimed';
  for (const row of db.listCollection('users')) {
    const email = (row.d as { email?: string }).email;
    if (email === 'editor@akhbar.tv' || email === 'admin@akhbar.tv') {
      db.writeRow('users', row.id, { ...row.d, stationId: 'gaza', departmentId: 'qa-graphics',
        ...(email === 'editor@akhbar.tv' ? { customPermissions: ['media.graphics_approve', 'media.view'] } : {}),
      }, row.p, null);
    }
  }
  const now = new Date().toISOString();
  const bulletinId = 'graphics-qa-planning';
  db.writeRow('bulletins', bulletinId, { id: bulletinId, title: 'بروفة اعتماد الجرافيك', kind: 'NEWS', status: 'PLANNING',
    date: now.slice(0, 10), startTime: '18:00', plannedSeconds: 420, stationId: 'gaza',
    editorId: 'usr-1', anchors: [], studioName: 'معزول', createdAt: now, updatedAt: now }, 0, 'usr-1');
  const videoFixture = 'scripts/graphics-lab/fixture/video.webm';
  const uploadId = 'upl-graf-review-fixture';
  const storedName = uploadId + '.webm';
  const uploadDir = path.join(config.dataDir, 'uploads');
  mkdirSync(uploadDir, { recursive: true });
  copyFileSync(videoFixture, path.join(uploadDir, storedName));
  db.insertUpload({ id: uploadId, storedName, originalName: 'fixture.webm', mimeType: 'video/webm',
    sizeBytes: statSync(videoFixture).size, uploadedBy: 'usr-1', createdAt: now, scope: 'media' });
  const mediaId = 'graphics-qa-review-video';
  db.writeRow('media', mediaId, { id: mediaId, title: 'لقطة الجرافيك المعزولة', ownerStationId: 'gaza',
    mediaType: 'VIDEO', durationSeconds: 5, mimeType: 'video/webm', url: '/api/v1/media/files/' + uploadId }, 0, 'usr-1');
  db.writeRow('bulletinStories', 'graphics-qa-story', { id: 'graphics-qa-story', bulletinId, rank: 1000, writerId: 'usr-1',
    type: 'VO', clipMediaId: mediaId, clipSeconds: 5, slug: 'قصة تجريبية', script: 'نص تجريبي', status: 'DRAFT', createdAt: now, updatedAt: now }, 0, 'usr-1');
  const newsId = 'graphics-qa-news';
  db.writeRow('news', newsId, { id: newsId, title: 'خبر اختبار حقول القالب', shortTitle: 'خبر اختباري',
    content: 'هذا نص اصطناعي لاختبار تحرير اسم الضيف في خبر داخلي مع قالب جرافيك معتمد.',
    status: 'DRAFT', summary: '', authorId: 'usr-1', stationId: 'gaza', createdAt: now, updatedAt: now }, 0, 'usr-1');
  const programId = 'graphics-qa-programme';
  const episodeId = 'graphics-qa-episode';
  db.writeRow('programs', programId, { ...db.listCollection('programs')[0].d, id: programId, stationId: 'gaza',
    name: 'برنامج بروفة الجرافيك' }, 0, 'usr-1');
  db.writeRow('episodes', episodeId, { ...db.listCollection('episodes')[0].d, id: episodeId, programId, stationId: undefined,
    title: 'حلقة بروفة الجرافيك', status: 'IN_PREPARATION', rundown: [{ id: 'graphics-qa-segment', episodeId,
      segmentType: 'INTRO', title: 'مقدمة حلقة تجريبية', durationSeconds: 35, orderIndex: 0,
      startTimeOffset: '00:00:00', endTimeOffset: '00:00:35', scriptText: 'المقدمة التجريبية' }],
    rundownSegments: undefined }, 0, 'usr-1');
  const runFixture = async () => {
    if (!existsSync(requestPath)) return;
    renameSync(requestPath, claimedPath);
    try {
      const { ownerId, id } = JSON.parse(readFileSync(claimedPath, 'utf8'));
      const execution = await runPendingGraphicsCertification(db, ownerId, id, build, async job => {
        if (!job.projectBytes.equals(exact) || receipt.checks.join(',') !== 'project,manifest,package,module,lifecycle') {
          throw new Error('The receipt must match the exact isolated fixture');
        }
        return { packageBytes: Buffer.from(receipt.packageBase64, 'base64'), result: {
          lease: job.lease, revision: job.revision, candidateId: job.candidateId, build: job.build,
          sourceSha256: receipt.projectSha256, packageSha256: receipt.packageSha256,
          editorialFields: projectOgrafEditorialFields(receipt.manifestSchema?.schema),
          checks: { semantics: 'pass', manifest: 'pass', archive: 'pass', module: 'pass', lifecycle: 'pass' },
        } };
      });
      if (execution.status !== 'verified_evidence') throw new Error(`Fixture rejected: ${execution.status}`);
    } finally { rmSync(claimedPath); }
  };
  const { app } = createApp(db, config);
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
  const server = app.listen(config.port, config.host);
  const timer = setInterval(() => void runFixture().catch(error => {
    console.error(error);
    process.exit(1);
  }), 200);
  process.on('SIGTERM', () => {
    clearInterval(timer);
    server.close();
    void vite.close().finally(() => { db.close(); process.exit(0); });
  });
}
void main().catch(error => { console.error(error); process.exit(1); });
