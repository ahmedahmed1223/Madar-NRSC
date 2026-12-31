import { mp4Fixture } from '../uploadFixtures';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { hashPassword } from '../../src/server/auth';
import { createFullBackup, verifyBackupBundle } from '../../src/server/backupDelivery';
import { loadConfig } from '../../src/server/config';
import { NewsroomDatabase } from '../../src/server/db';
import { rehearseBackup } from '../../src/server/databaseRecovery';
import { logger } from '../../src/server/logger';
import { PostgresDatabase } from '../../src/server/postgres/driver';
import { POSTGRES_MIGRATIONS, POSTGRES_SCHEMA_VERSION } from '../../src/server/postgres/schema';
import { seedDatabase } from '../../src/server/seed';
import { DEMO_PASSWORD, loginAgent } from '../helpers';

const enabled = process.env.MADAR_POSTGRES_REHEARSAL === '1';
const clientHeaders = { 'X-NRCS-Client': 'web' };
const historicalDate = '2026-06-01T09:00:00.000Z';
const adminEmail = 'admin@akhbar.tv';
const archivedPassword = 'Madar@Recovery2026';
const newsCount = 5_000;
const taskCount = 2_000;

function legacyFixture(db: PostgresDatabase, legacyVersion: number) {
  const payloadCast = legacyVersion === 7 ? "text" : "jsonb";
  db.transaction(() => {
    db.exec(`CREATE SCHEMA "${db.schema}"`);
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const [index, migration] of POSTGRES_MIGRATIONS.slice(0, legacyVersion).entries()) {
      db.exec(migration);
      db.query('INSERT INTO schema_migrations VALUES ($1, $2)', [index + 1, historicalDate]);
    }
    db.query(`INSERT INTO entities(collection, id, data, rev, created_at, updated_at)
      SELECT 'news', 'legacy-news-' || n, json_build_object(
        'id', 'legacy-news-' || n, 'status', 'ARCHIVED', 'stationId', 'station-' || (n % 4),
        'title', CASE WHEN n = 1 THEN 'بروفة الأرشيف الميداني' ELSE 'خبر ميداني ' || n END,
        'body', repeat(md5(n::text) || ' أخبار ميدانية ', 25)
      )::${payloadCast}, n, $2, $2 FROM generate_series(1, $1::integer) n`, [newsCount, historicalDate]);
    db.query(`INSERT INTO entities(collection, id, data, rev, created_at, updated_at)
      SELECT 'tasks', 'legacy-task-' || n, json_build_object(
        'id', 'legacy-task-' || n, 'title', 'متابعة المواد الصحفية', 'status', 'COMPLETED',
        'stationId', 'station-' || (n % 4), 'assigneeId', 'usr-3',
        'deletedAt', CASE WHEN n = 1 THEN $2::text END
      )::${payloadCast}, $3::integer + n, $2, $2 FROM generate_series(1, $1::integer) n`, [taskCount, historicalDate, newsCount]);
    if (legacyVersion === 12) {
      db.exec(`INSERT INTO task_blocked_ledger(version,task_id,task_version,station_id,actor_id,occurred_at)
        VALUES (5001,'legacy-task-1',1,'station-1','usr-3','2026-06-01T09:00:00.000Z')`);
    }
    db.query("UPDATE meta SET value = $1 WHERE key = 'rev'", [String(newsCount + taskCount)]);
  })();
}

function entityBytes(db: PostgresDatabase) {
  return Number(db.query<{ bytes: string }>("SELECT pg_total_relation_size('entities')::text AS bytes").rows[0].bytes);
}

function testConfig(dataDir: string, schema: string, postgresUrl: string, backupDir?: string) {
  const config = loadConfig({ NODE_ENV: 'test', DATA_DIR: dataDir, DATABASE_ENGINE: 'postgresql', POSTGRES_URL: postgresUrl,
    POSTGRES_SCHEMA: schema, SEED_DEMO_DATA: 'true', DEMO_USER_PASSWORD: DEMO_PASSWORD,
    BACKUP_INTERVAL_HOURS: '0' });
  return { ...config, backupNasDirectory: backupDir };
}

it.skipIf(!enabled).each([7, 12])('rehearses PostgreSQL schema %i upgrade and disaster recovery with an external media bundle', async legacyVersion => {
  const postgresUrl = process.env.POSTGRES_TEST_URL;
  if (!postgresUrl) throw new Error('Use a disposable PostgreSQL database via POSTGRES_TEST_URL');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'madar-rehearsal-'));
  const sourceSchema = 'madar_upgrade_' + randomBytes(6).toString('hex');
  const targetSchema = 'madar_recovery_' + randomBytes(6).toString('hex');
  const external = path.join(root, 'external');
  const sourceDir = path.join(root, 'source');
  const targetDir = path.join(root, 'target');
  let source: NewsroomDatabase | undefined;
  let target: NewsroomDatabase | undefined;
  const inspector = new PostgresDatabase(postgresUrl, { schema: sourceSchema, acquireAppLock: false });
  try {
    expect(inspector.query("SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') AS installed").rows[0],
      'Install pg_trgm in the disposable PostgreSQL instance before running the rehearsal').toEqual({ installed: true });
    const postgresVersion = inspector.query<{ server_version: string }>('SHOW server_version').rows[0].server_version;
    legacyFixture(inspector, legacyVersion);
    expect(inspector.query('SELECT max(version) AS version FROM schema_migrations').rows[0]).toEqual({ version: legacyVersion });
    expect(inspector.query("SELECT to_regclass('push_digest_queue') IS NULL AS missing").rows[0]).toEqual({ missing: true });
    expect(inspector.query("SELECT pg_typeof(data)::text AS type FROM entities LIMIT 1").rows[0]).toEqual({ type: legacyVersion === 7 ? 'text' : 'jsonb' });
    const preUpgradeBytes = entityBytes(inspector);
    const startMigration = performance.now();
    source = new NewsroomDatabase(sourceDir, { engine: 'postgresql', schema: sourceSchema }, postgresUrl);
    const migrationMs = Math.round(performance.now() - startMigration);
    const postUpgradeBytes = entityBytes(inspector);
    expect(inspector.query('SELECT max(version) AS version FROM schema_migrations').rows[0]).toEqual({ version: POSTGRES_SCHEMA_VERSION });
    expect(inspector.query("SELECT pg_typeof(data)::text AS type FROM entities LIMIT 1").rows[0]).toEqual({ type: 'jsonb' });
    expect(inspector.query("SELECT deleted_at, rev::text FROM entities WHERE id='legacy-task-1'").rows[0])
      .toEqual({ deleted_at: historicalDate, rev: String(newsCount + 1) });
    expect(Number(inspector.query<{ count: string }>('SELECT count(*)::text FROM entities').rows[0].count)).toBe(newsCount + taskCount);
    expect(inspector.query("SELECT to_regclass('idx_news_archive_terms') IS NOT NULL AS indexed").rows[0]).toEqual({ indexed: true });
    // Immediately after both legacy upgrades, exercise the exact production
    // scoped predicates on the converted JSONB table, before seeding.
    const stationTasks = source.listCollection('tasks').filter(row=>row.d.stationId==='station-1');
    expect(stationTasks).toHaveLength(taskCount/4);
    expect(source.listCollection('tasks',{stationId:'station-1'})).toEqual(stationTasks);
    const first = source.listCollectionPageAfter('tasks',null,400,{candidateStations:['station-1']});
    const last = first.at(-1)!;
    const second = source.listCollectionPageAfter('tasks',{position:last.p,id:last.id},400,{candidateStations:['station-1']});
    expect([...first,...second]).toEqual(stationTasks);
    // This field is deliberately absent from the legacy task fixtures.
    expect(source.listCollection('tasks',{employeeId:'usr-3'})).toEqual([]);
    expect(source.listCollectionPageAfter('tasks',null,400,{employeeId:'usr-3'})).toEqual([]);
    await fs.mkdir(external);
    const sourceConfig = testConfig(sourceDir, sourceSchema, postgresUrl, external);
    await seedDatabase(source, sourceConfig);
    const settings = source.getRow('settings', 'singleton')!;
    source.writeRow('settings', settings.id, { ...settings.d, organizationName: 'مؤسسة البروفة المعزولة',
      storage: { ...settings.d.storage, primaryBackups: 'nas' } }, settings.p, null);

    source.setPassword('usr-1', adminEmail, await hashPassword(archivedPassword), false);
    const admin = await loginAgent(createApp(source, sourceConfig).app, adminEmail, archivedPassword);
    const attachment = mp4Fixture(randomBytes(16 * 1024 * 1024));
    const uploaded = await admin.post('/api/v1/media/upload').set(clientHeaders).type('video/mp4')
      .set('X-File-Name', 'rehearsal.mp4').send(attachment).expect(201);
    const { id, url } = uploaded.body.data;
    const storedName = source.getUpload(id)!.storedName;
    const attachmentSha256 = createHash('sha256').update(attachment).digest('hex');
    const recoveryPoint = new Date().toISOString();
    source.writeRow('news', 'rehearsal-newest', { id: 'rehearsal-newest', title: 'علامة استعادة ميدانية', status: 'ARCHIVED',
      content: 'اختبار البحث بعد استرجاع النسخة الكاملة', createdAt: recoveryPoint, updatedAt: recoveryPoint }, 0, null);
    source.deferQuietPush('usr-3', 'known-deferred-notice', '2099-06-01T09:00:00.000Z');
    expect(source.pendingQuietPushUsers(recoveryPoint)).toEqual(['usr-3']);
    const startBackup = performance.now();
    const backup = await createFullBackup(source, sourceConfig);
    const backupMs = Math.round(performance.now() - startBackup);
    expect(backup).toMatchObject({ target: 'nas', uploads: 1, filesKeptElsewhere: 0 });
    expect(await rehearseBackup(source, backup.file.fileName, path.join(sourceDir, 'rehearsals')))
      .toMatchObject({ compatible: true, mediaVerified: true });
    const externalNamespace = path.join(external, '.madar-backups');
    const [bundleName] = await fs.readdir(externalNamespace);
    expect(bundleName).toContain(backup.file.fileName);
    const bundlePath = path.join(externalNamespace, bundleName);
    source.close();
    source = undefined;

    // The recovery machine starts with neither the original dataset, local files nor backup catalog.
    const startRestore = performance.now();
    expect(await verifyBackupBundle(bundlePath)).toMatchObject({ valid: true, filesChecked: 2 });
    target = new NewsroomDatabase(targetDir, { engine: 'postgresql', schema: targetSchema }, postgresUrl);
    const targetConfig = testConfig(targetDir, targetSchema, postgresUrl);
    await seedDatabase(target, targetConfig);
    expect(target.getRow('news', 'rehearsal-newest')).toBeNull();
    expect(target.getUpload(id)).toBeNull();
    await fs.copyFile(path.join(bundlePath, 'newsroom.sqlite'), path.join(target.backupsDir, backup.file.fileName));
    await fs.cp(path.join(bundlePath, 'uploads'), path.join(targetDir, 'uploads'), { recursive: true });
    const app = createApp(target, targetConfig).app;
    const recoveringAdmin = await loginAgent(app, adminEmail);
    const consent = await recoveringAdmin.post('/api/v1/db/confirm-operation').set(clientHeaders)
      .send({ action: 'restore', fileName: backup.file.fileName, password: DEMO_PASSWORD }).expect(200);
    await recoveringAdmin.post('/api/v1/db/backups/restore').set(clientHeaders)
      .send({ fileName: backup.file.fileName, localAirEnded: true, confirmationToken: consent.body.data.token }).expect(200);
    const restoredAdmin = await loginAgent(app, adminEmail, archivedPassword);
    expect(target.pendingQuietPushUsers(recoveryPoint)).toEqual([]);
    const recoveryInspector = new PostgresDatabase(postgresUrl, { schema: targetSchema, acquireAppLock: false });
    try {
      expect(recoveryInspector.query("SELECT max(version) AS version FROM schema_migrations").rows[0]).toEqual({ version: POSTGRES_SCHEMA_VERSION });
      expect(recoveryInspector.query('SELECT task_id FROM task_blocked_ledger').rows)
        .toEqual(legacyVersion === 12 ? [{ task_id: 'legacy-task-1' }] : []);
    } finally { recoveryInspector.close(); }
    expect(target.getRow('settings', 'singleton')?.d.organizationName).toBe('مؤسسة البروفة المعزولة');
    expect(target.getRow('news', 'rehearsal-newest')?.d.updatedAt).toBe(recoveryPoint);
    expect((await target.searchNewsArchiveAsync(new Date(Date.now() + 1_000).toISOString(), 'الأرشيف الميداني', 5, 0)).items)
      .toContainEqual(expect.objectContaining({ id: 'legacy-news-1' }));
    expect(target.getUpload(id)).toMatchObject({ storedName, sizeBytes: attachment.length });
    expect(createHash('sha256').update(await fs.readFile(path.join(targetDir, 'uploads', storedName))).digest('hex')).toBe(attachmentSha256);
    await restoredAdmin.get(url).set('Range', 'bytes=0-63').expect(206).expect('Content-Range', `bytes 0-63/${attachment.length}`);
    const restoreMs = Math.round(performance.now() - startRestore);

    logger.info('PostgreSQL recovery rehearsal', { postgresVersion, newsCount, taskCount, stations: 4,
      migrationMs, preUpgradeBytes, postUpgradeBytes, backupMs, restoreMs, snapshotBytes: backup.file.sizeBytes,
      attachmentBytes: attachment.length, filesVerified: 2, newestRecoveredWriteAt: recoveryPoint,
      backupLagMs: Date.parse(backup.file.createdAt) - Date.parse(recoveryPoint), peakProcessRssKiB: process.resourceUsage().maxRSS });
  } finally {
    target?.close();
    source?.close();
    inspector.exec(`DROP SCHEMA IF EXISTS "${targetSchema}" CASCADE; DROP SCHEMA IF EXISTS "${sourceSchema}" CASCADE`);
    inspector.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}, 120_000);
