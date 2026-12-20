import path from 'node:path';
import { readFileSync, renameSync, rmSync, existsSync } from 'node:fs';
import { createServer } from 'vite';
import { loadConfig } from '../../../src/server/config';
import { openConfiguredDatabase } from '../../../src/server/openDatabase';
import { seedDatabase } from '../../../src/server/seed';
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
