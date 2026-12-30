import { DurableJobs, type JobLane } from './src/server/durableJobs';
import { queueHealth, queueProblem } from './src/server/queueHealth';
import { bindReportWorker, drainReports, reportsPending, stopReportJobs } from './src/server/managementJobs';
import { DatabaseMaintenanceBusy } from './src/server/databaseMaintenance';
import { runScheduledWrites } from './src/server/scheduledBusinessWrites';
import { runAiUsageExportSchedules } from './src/server/aiUsageExportSchedule';
import { effectiveAiServiceConfig } from './src/server/aiServicePreferences';
import type { ScheduledWork } from './src/server/postgres/businessCommands';
import 'dotenv/config';
import express, { Request, Response } from 'express';
import path from 'path';
import { once } from 'node:events';
import { loadConfig } from './src/server/config';
import { logger, setLogLevel, setErrorJournal } from './src/server/logger';
import { ErrorJournal } from './src/server/errorJournal';
import { openConfiguredDatabase } from './src/server/openDatabase';
import { seedDatabase } from './src/server/seed';
import { createApp } from './src/server/app';
import { sendShiftGapNotices } from './src/server/shiftGapNotices';
import { sendDueGuestTechnicalInvitations } from './src/server/guestTechInvitations';
import { autoTranscriptionTick } from './src/server/autoMediaTranscription';
import { pollWires } from './src/server/wires';
import { deliverPending, initializeNotificationDelivery } from './src/server/delivery';
import { cleanupBackupStaging, createFullBackup } from './src/server/backupDelivery';
import { deploymentWarnings, scanDemoPasswords } from './src/server/deploymentChecks';
import { cleanupRehearsals, databaseOperationLock, DatabaseOperationBusy } from './src/server/databaseRecovery';
import { cleanupTemporaryFiles } from './src/server/tempCleanup';
import { reconcileBackupIncidents } from './src/server/backupIncidents';
import { backupStatus } from './src/server/databaseDiagnostics';
import { startBackupSchedule } from './src/server/backupSchedule';
import { changeBus } from './src/server/sync';
import { recordJob, registerJob, trackJob } from './src/server/jobs';
import { runStorageSync } from './src/server/storage';
import { pollMediaDestinations } from './src/server/mediaDestinations';

/** Periodic jobs as the administrator's overview names them. */
const JOBS = { publish: 'النشر المجدول', bulletins: 'إنشاء النشرات المجدولة', housekeeping: 'التنظيف الدوري', aiUsageRetention: 'تنظيف سجل استخدام المساعد', wires: 'جلب البرقيات', delivery: 'إرسال التنبيهات', backup: 'النسخ الاحتياطي', storage: 'نسخ الملفات إلى التخزين' };

async function main() {
  const config = loadConfig();
  setLogLevel(config.logLevel);
  const evidenceLocalScorer = config.experimentalEvidenceReplay && !config.isProduction
    ? (await import('./tools/localEvidenceScorer')).configuredEvidenceScorer(config)
    : undefined;
  const journal = await ErrorJournal.open(path.join(config.dataDir, 'error-journal'));
  setErrorJournal(journal);

  const db = openConfiguredDatabase(config.dataDir, config.database);
  await cleanupRehearsals(path.join(config.dataDir, 'rehearsals'));
  await cleanupBackupStaging(db, config).catch(() => logger.warn('local backup staging cleanup failed'));
  const cleanedTemp = cleanupTemporaryFiles(config.dataDir, { uploadPartsMaxAgeMs: 0 });
  if (cleanedTemp.total > 0) logger.info('startup temp files cleanup', { ...cleanedTemp });
  await seedDatabase(db, config);
  logger.info('database ready', { engine: db.engine, rev: db.currentRev() });
  if (process.env.K_SERVICE) {
    // Runtime state, uploads, and backups need a persistent volume with both engines.
    logger.warn('running on Cloud Run: use one active instance and keep DATA_DIR on a persistent volume', {
      dataDir: config.dataDir,
      dbId: db.dbId,
    });
  }

  const { app } = createApp(db, config, { evidenceLocalScorer });

  if (!config.isProduction) {
    // Loaded lazily so production images do not need Vite.
    const { createServer } = await import('vite');
    const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use((req, res, next) => {
      if (/\.(?:map|cjs)$/i.test(req.path)) {
        res.sendStatus(404);
        return;
      }
      next();
    });
    app.use(
      express.static(distPath, {
        index: false,
        extensions: false,
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'index.html'), { dotfiles: 'allow' });
    });
  }

  // Housekeeping: expired sessions, old tombstones, scheduled backups.
  const timers: NodeJS.Timeout[] = [];
  let stopBackupSchedule: (() => void) | undefined;
  const backgroundJobs = new Map<string, Promise<unknown>>();
  let shuttingDown = false;
  const backgroundJob = (name: string, work: () => Promise<unknown>) => () => {
    if (shuttingDown || db.maintenance.paused) return Promise.resolve();
    const active = backgroundJobs.get(name);
    if (active) return active;
    const pending = db.maintenance.background(work).finally(() => backgroundJobs.delete(name));
    backgroundJobs.set(name, pending);
    return pending;
  };
  let durableJobs: DurableJobs | undefined;
  let queueMonitor: ReturnType<typeof queueHealth> | undefined;
  if (config.backgroundJobQueue === 'bullmq' && db.postgresSchema && config.database.postgresUrl) {
    queueMonitor = queueHealth();
    const jobs = new DurableJobs(config.database.postgresUrl, db.postgresSchema, queueMonitor.failure, queueMonitor.success);
    try {
      await jobs.initialize();
      durableJobs = jobs;
    } catch (error) {
      queueMonitor.failure(error, 'startup', 'producer');
      await jobs.close();
      logger.warn('BullMQ producer did not start; periodic work uses the local scheduler');
    }
  }
  const periodicJob = (key: string, name: string, work: () => Promise<unknown>, lane: JobLane = 'services') => {
    const run = backgroundJob(name, () => trackJob(name, work));
    durableJobs?.register(key, async () => {
      if (shuttingDown || db.maintenance.paused || db.postgresWriterLost) {
        throw new DatabaseMaintenanceBusy('Scheduled writes are paused');
      }
      await run();
    }, lane);
    return () => {
      if (shuttingDown || db.maintenance.paused || db.postgresWriterLost) return Promise.resolve();
      const start = performance.now();
      const queue = durableJobs;
      const pending = queue ? queue.enqueue(key) : run();
      return pending.catch(error => {
        // Local execution is recorded by trackJob. Enqueue failures have no handler run to record.
        const diagnostic = queue ? queueProblem(error) : undefined;
        if (diagnostic) recordJob(name, true, diagnostic.fault);
        logger.warn('periodic job not completed', { job:key, lane, stage:queue?'producer':'local',
          elapsedMs: Math.round(performance.now()-start), ...diagnostic });
      });
    };
  };
  registerJob(JOBS.publish, 0.5);
  registerJob(JOBS.bulletins, 10);
  registerJob(JOBS.housekeeping, 60);
  const reportJob = 'تجهيز تقارير الإدارة';
  registerJob(reportJob);
  const runReports = periodicJob('management-report-drain', reportJob, () => drainReports(db), 'services');
  bindReportWorker(db, runReports);
  // Retry a lost wake-up or a batch queued while the previous batch was still running.
  timers.push(setInterval(() => { if (reportsPending(db)) void runReports(); }, 10_000));
  if (config.deliverySeconds > 0) initializeNotificationDelivery(db);
  const checkBackupIncidents = backgroundJob('backup-incidents', async () => {
    try {
      const before = db.currentRev();
      await reconcileBackupIncidents(db, backupStatus(db, config.backupIntervalHours));
      const after = db.currentRev();
      if (after !== before) changeBus.emit('rev', after);
    } catch { logger.warn('backup incident notifications unavailable'); }
  });
  timers.push(setInterval(checkBackupIncidents, 60000));
  await checkBackupIncidents();
  const scheduleWrites = (name: string, request: ScheduledWork) =>
    periodicJob(request.job, name, () => runScheduledWrites(db, request), request.job === 'housekeeping' ? 'services' : 'newsroom');
  const housekeeping = scheduleWrites(JOBS.housekeeping, {
    job: 'housekeeping', retention: { ...config.retention, wireDays: config.wires.retentionDays },
  });
  timers.push(setInterval(housekeeping, 60 * 60 * 1000));
  if (config.aiWorkspaceRetentionEnabled) {
    const name = 'الاحتفاظ بمحادثات المساعد';
    registerJob(name, 5);
    const expire = periodicJob('ai-conversation-retention', name, () =>
      runScheduledWrites(db, { job: 'aiConversationRetention', now: Date.now() }));
    timers.push(setInterval(expire, 5 * 60_000));
  }
  {
    registerJob(JOBS.aiUsageRetention, 60);
    const retention = periodicJob('ai-usage-retention', JOBS.aiUsageRetention, () =>
      runScheduledWrites(db, { job: 'aiUsageRetention', retentionDays: config.aiUsageRetentionDays,
        now: Date.now(), batchSize: 250 }));
    timers.push(setInterval(retention, 60 * 60 * 1000));
    timers.push(setTimeout(retention, 5_000).unref());
  }
  {
    const name = 'تنبيهات ميزانية الذكاء الاصطناعي';
    registerJob(name, 5);
    const budgetAlerts = periodicJob('ai-budget-alerts', name, () => runScheduledWrites(db, { job: 'aiBudgetAlerts', now: Date.now() }));
    timers.push(setInterval(budgetAlerts, 5 * 60_000));
    timers.push(setTimeout(budgetAlerts, 5_000).unref());
  }
  {
    const name = 'تصدير تقارير المساعد المجدولة';
    registerJob(name, 5);
    const exportEnabled = () => effectiveAiServiceConfig(db, config).config.aiAdminUsageReportEnabled;
    const exportUsage = periodicJob('ai-usage-export', name, async () => exportEnabled() ? runAiUsageExportSchedules(db, Date.now(), exportEnabled) : 0);
    timers.push(setInterval(exportUsage, 5 * 60_000));
    timers.push(setTimeout(exportUsage, 5_000).unref());
  }
  // Agency wire feeds.
  if (config.wires.pollMinutes > 0) {
    registerJob(JOBS.wires, config.wires.pollMinutes);
    const poll = periodicJob('agency-feeds', JOBS.wires, () => pollWires(db, config.wires));
    timers.push(setInterval(poll, config.wires.pollMinutes * 60 * 1000));
    timers.push(setTimeout(poll, 5_000).unref());
  }
  // Library files to Dropbox / Google Drive / the shared folder.
  if (config.storageSyncSeconds > 0) {
    registerJob(JOBS.storage, config.storageSyncSeconds / 60);
    const copy = periodicJob('storage-sync', JOBS.storage, () => runStorageSync(db, config));
    timers.push(setInterval(copy, config.storageSyncSeconds * 1000));
  }
  if (process.env.MADAR_MEDIA_DESTINATIONS) {
    const mediaPolling = 'متابعة مجلدات الوسائط';
    registerJob(mediaPolling, 1);
    const poll = periodicJob('media-folders', mediaPolling, async () => {
      const previous = db.currentRev();
      await pollMediaDestinations(db);
      if (db.currentRev() !== previous) changeBus.emit('rev', db.currentRev());
    });
    timers.push(setInterval(poll, 60_000));
  }
  const publish = scheduleWrites(JOBS.publish, { job: 'publishNews' });
  const reminderJob = 'تذكيرات المهام الشخصية';
  const workReminderJob = 'تذكيرات التكليفات والمهام';
  registerJob(reminderJob, 0.5);
  registerJob(workReminderJob, 0.5);
  const remind = scheduleWrites(reminderJob, { job: 'personalReminders' });
  const remindWork = scheduleWrites(workReminderJob, { job: 'workReminders' });
  for (const job of [publish, remind, remindWork]) {
    timers.push(setInterval(job, 30_000));
    void job();
  }
  const shiftGapJob = 'رصد نواقص مناوبات البث';
  registerJob(shiftGapJob, 5);
  const checkShiftGaps = () => {
    if (db.maintenance.paused) return;
    try {
      sendShiftGapNotices(db);
      recordJob(shiftGapJob);
    } catch (error) {
      recordJob(shiftGapJob, error);
      logger.error('shift gap checks failed', { error: String(error) });
    }
  };
  timers.push(setInterval(checkShiftGaps, 5 * 60_000));
  checkShiftGaps();
  if (config.autoGuestTechnicalEmail && config.mail && config.appUrl) {
    const guestJob = 'الفحص التقني قبل البث';
    registerJob(guestJob, 1);
    const invite = backgroundJob(guestJob, async () => {
      try { await trackJob(guestJob, () => sendDueGuestTechnicalInvitations(db, config)); }
      catch (error) { logger.error('guest technical invitations failed', { error: String(error) }); }
    });
    timers.push(setInterval(invite, 60_000));
    void invite();
  }
  const transcription = new AbortController();
  if (config.mediaTranscriptionAuto && config.mediaTranscription) {
    const name = 'التفريغ التلقائي للوسائط';
    registerJob(name, 0.25);
    const tick = autoTranscriptionTick(db, config, () => changeBus.emit('rev', db.currentRev()));
    const transcribe = periodicJob('media-transcription', name, () => tick(transcription.signal));
    timers.push(setInterval(transcribe, 15_000));
    void transcribe();
  }
  const scheduleBulletins = scheduleWrites(JOBS.bulletins, { job: 'bulletins' });
  timers.push(setInterval(scheduleBulletins, 10 * 60 * 1000));
  void scheduleBulletins();

  const mediaReviewJob = 'اعتماد وسائط النشرات';
  registerJob(mediaReviewJob, 1 / 6);
  const updateMediaPreviews = scheduleWrites(mediaReviewJob, { job: 'bulletinMedia' });
  timers.push(setInterval(updateMediaPreviews, 10_000));
  void updateMediaPreviews();

  // E-mail and phone/desktop push for new notifications (per-colleague preferences).
  if (config.deliverySeconds > 0) {
    registerJob(JOBS.delivery, config.deliverySeconds / 60);
    const deliver = periodicJob('notification-delivery', JOBS.delivery, async () => {
      const revision = db.currentRev();
      const result = await deliverPending(db, config);
      if (db.currentRev() !== revision) changeBus.emit('rev', db.currentRev());
      return result;
    });
    timers.push(setInterval(deliver, config.deliverySeconds * 1000));
    deliver();
  }

  if (config.backupIntervalHours > 0) {
    registerJob(JOBS.backup, config.backupIntervalHours * 60);
    const backup = backgroundJob(JOBS.backup, async () => {
      try {
        await databaseOperationLock(db).run(async () => {
        // Same full bundle as «نسخة احتياطية كاملة الآن» (database + uploads + SHA-256 manifest).
        const result = await createFullBackup(db, config, 'auto');
        recordJob(JOBS.backup);
        logger.info('complete backup created and delivered', { file: result.file.fileName, bundle: result.bundle, uploads: result.uploads });
        });
      } catch (err) {
        if (err instanceof DatabaseOperationBusy) return;
        recordJob(JOBS.backup, err);
        logger.error('complete backup failed', { error: String(err) });
      } finally { await checkBackupIncidents(); }
    });
    // Schedule against the last complete delivery, so frequent restarts cannot keep resetting the interval.
    stopBackupSchedule = startBackupSchedule(() => db.maintenance.paused
      ? { intervalHours: 0, lastDelivery: null, lastAttempt: null }
      : backupStatus(db, config.backupIntervalHours, config), backup);
  }

  // Deployment settings that put production at risk: loud in the log, and listed in «مراقبة النظام».
  const warnDeployment = () => deploymentWarnings(db, config).forEach((w) => (w.level === 'error' ? logger.error : logger.warn)(`DEPLOYMENT WARNING: ${w.log}`));
  void backgroundJob('scan-demo-passwords', () => scanDemoPasswords(db, config).then(warnDeployment)
    .catch((err) => logger.warn('demo password check failed', { error: String(err) })))();

  if (durableJobs) {
    try {
      await durableJobs.start();
      logger.info('BullMQ PostgreSQL workers started');
    } catch (error) {
      queueMonitor?.failure(error, 'startup', 'worker');
      await durableJobs.close();
      durableJobs = undefined;
      logger.warn('BullMQ worker did not start; periodic work uses the local scheduler');
    }
  }

  // Express 5 forwards a bind error to its optional listen callback. Await
  // Node's actual listening event instead; once rejects on error and main's
  // startup handler reports EADDRINUSE rather than advertising a false ready.
  const server = app.listen(config.port, config.host);
  await once(server, 'listening');
  logger.info('server listening', { url: 'http://localhost:' + config.port, env: config.isProduction ? 'production' : 'development' });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  const shutdown = (signal: string, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.locals.beginShutdown();
    stopReportJobs(db);
    logger.info('shutting down', { signal });
    stopBackupSchedule?.();
    timers.forEach(clearInterval);
    transcription.abort();
    const queueStopped = durableJobs?.close();
    const force = setTimeout(() => {
      logger.warn('forcing shutdown after timeout', { graceSeconds: config.shutdownGraceMs / 1000, activeJobs: [...backgroundJobs.keys()] });
      db.close();
      process.exit(1);
    }, config.shutdownGraceMs);
    force.unref();
    server.close(async () => {
      await Promise.allSettled([...backgroundJobs.values(), db.maintenance.waitForIdle(), queueStopped]);
      await journal.close();
      db.close();
      logger.info('shutdown complete');
      process.exit(exitCode);
    });
    // Long-lived SSE connections would otherwise keep server.close() waiting.
    server.closeIdleConnections?.();
    // In-flight uploads and writes may finish until the final shutdown deadline.
  };
  if (db.engine === 'postgresql') {
    const writerWatch = setInterval(() => {
      if (!shuttingDown && !db.maintenance.paused && db.postgresWriterLost) {
        // The last write may have committed. Let the supervisor restart the
        // process and reacquire its writer lease without replaying that write.
        logger.error('PostgreSQL writer lost; restarting under the service supervisor');
        shutdown('POSTGRES_WRITER_LOST', 1);
      }
    }, 5000);
    writerWatch.unref();
    timers.push(writerWatch);
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => logger.error('unhandled rejection', { reason: String(reason) }));
}

main().catch((err) => {
  logger.error('failed to start server', { error: String(err?.stack || err) });
  process.exit(1);
});
