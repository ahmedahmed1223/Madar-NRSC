import { commitAiUsageExport, pruneAiUsageExportFiles } from './aiUsageExportSchedule';
import { AI_COPILOT_REQUEST_PREFIX } from './aiBudget';
import { approveDueBulletinMedia } from './bulletinMediaReview';
import type { NewsroomDatabase } from './db';
import { EPISODE_QUESTION_IMPORT_PREFIX } from './episodeQuestionImport';
import { sendDuePersonalTaskReminders } from './personalTaskReminders';
import type { ScheduledWork } from './postgres/businessCommands';
import { runRetention } from './retention';
import { sendDueReceiptEscalations } from './receiptEscalation';
import { createScheduledBulletins, publishDueScheduledNews } from './scheduler';
import { changeBus } from './sync';
import { SYNC_RECEIPT_PREFIX } from './syncReceipts';
import { runTaskScheduling } from './taskScheduling';
import { removeUpload } from './uploads';
import { sendDueWorkReminders } from './workReminders';

export function executeScheduledWrites(db: NewsroomDatabase, request: ScheduledWork) {
  const before = db.currentRev();
  let result: unknown;
  switch (request.job) {
    case 'publishNews': publishDueScheduledNews(db); break;
    case 'bulletins': createScheduledBulletins(db); break;
    case 'bulletinMedia': approveDueBulletinMedia(db); break;
    case 'workReminders': {
      runTaskScheduling(db, db.dataDir);
      sendDueWorkReminders(db);
      const beforeEscalation = db.currentRev();
      sendDueReceiptEscalations(db);
      if (db.engine === 'sqlite' && db.currentRev() !== beforeEscalation) changeBus.emit('rev', db.currentRev());
      break;
    }
    case 'personalReminders': sendDuePersonalTaskReminders(db); break;
    case 'housekeeping': {
      const day = 24 * 60 * 60 * 1000;
      db.purgeExpiredSessions();
      runRetention(db, db.dataDir, request.retention);
      db.purgeTombstones(30 * day);
      db.transaction(() => {
        const now = new Date().toISOString();
        db.pruneExpiringMetadata(AI_COPILOT_REQUEST_PREFIX, now);
        db.pruneExpiringMetadata(EPISODE_QUESTION_IMPORT_PREFIX, now);
        if (db.engine === 'postgresql') db.pruneExpiringMetadata(SYNC_RECEIPT_PREFIX, now);
      });
      // Attachments may be sent while housekeeping runs. Select and remove each batch under the same lock.
      const batchSize = 250;
      for (let remaining = 1000; remaining > 0; remaining -= batchSize) {
        const count = db.transaction(() => {
          const orphans = db.findOrphanUploads(day, batchSize);
          for (const upload of orphans) removeUpload(db, db.dataDir, upload.id);
          return orphans.length;
        });
        if (count < batchSize) break;
      }
      break;
    }
    case 'aiUsageExport': {
      result = commitAiUsageExport(db, request.input);
      break;
    }
    case 'aiUsageRetention': {
      result = db.transaction(() => {
        const retention = db.pruneAiUsageAttempts(request.retentionDays, request.now, request.batchSize ?? 250);
        pruneAiUsageExportFiles(db, retention.coverageFloor);
        return retention;
      });
      break;
    }
  }
  const revision = db.currentRev();
  return { result, revision, collections: revision > before ? db.changedCollectionsSince(before) : [] };
}

export async function runScheduledWrites(db: NewsroomDatabase, request: ScheduledWork) {
  const output = db.engine === 'postgresql' ? await db.dispatchBusiness(request) : executeScheduledWrites(db, request);
  // The SQLite helpers publish locally after commit, except for bulletin media review.
  if (output.collections.length && (db.engine === 'postgresql' || request.job === 'bulletinMedia')) {
    changeBus.emit('rev', output.revision, output.collections);
  }
  return output.result;
}
