import { commitAiUsageExport, pruneAiUsageExportFiles } from './aiUsageExportSchedule';
import { AI_COPILOT_REQUEST_PREFIX } from './aiBudget';
import { purgeIdleConversations } from './aiWorkspace/retention';
import { AI_BUDGET_NOTIFICATION_RECEIPT_PREFIX, writeAiBudgetNotifications } from './aiFinOps';
import { lockSavedAiFinOpsAlertPolicy, lockSavedAiUsageRetentionPolicy } from './aiServicePreferences';
import { approveDueBulletinMedia } from './bulletinMediaReview';
import type { NewsroomDatabase } from './db';
import { EPISODE_QUESTION_IMPORT_PREFIX } from './episodeQuestionImport';
import { sendDuePersonalTaskReminders } from './personalTaskReminders';
import type { ScheduledWork } from './postgres/businessCommands';
import { runRetention } from './retention';
import { sendDueReceiptEscalations } from './receiptEscalation';
import { sendDueDeskEscalations } from './fieldDeskRouting';
import { sendBulletinReminders, bulletinReminderPrefix } from './bulletinReminders';
import { sendGuestReminders, guestReminderPrefix } from './guestReminders';
import { createScheduledBulletins, publishDueScheduledNews } from './scheduler';
import { changeBus } from './sync';
import { SYNC_RECEIPT_PREFIX } from './syncReceipts';
import { runTaskScheduling } from './taskScheduling';
import { drainFollowRules } from './followRules';
import { taskAutomationReceiptPrefix } from './taskAutomationRuntimeWorker';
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
      const beforeFollow = db.currentRev();
      drainFollowRules(db);
      if (db.engine === 'sqlite' && db.currentRev() !== beforeFollow) changeBus.emit('rev', db.currentRev());
      sendDueWorkReminders(db);
      const beforeEscalation = db.currentRev();
      sendDueReceiptEscalations(db);
      sendDueDeskEscalations(db);
      sendBulletinReminders(db);
      sendGuestReminders(db);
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
        db.pruneExpiringMetadata(AI_BUDGET_NOTIFICATION_RECEIPT_PREFIX, now);
        db.pruneExpiringMetadata(EPISODE_QUESTION_IMPORT_PREFIX, now);
        db.pruneExpiringMetadata(taskAutomationReceiptPrefix, now);
        db.pruneExpiringMetadata(bulletinReminderPrefix, now);
        db.pruneExpiringMetadata(guestReminderPrefix, now);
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
    case 'aiBudgetAlerts': {
      result = db.transaction(() => {
        const saved = lockSavedAiFinOpsAlertPolicy(db);
        return saved ? writeAiBudgetNotifications(db, saved.policy, saved.budgets, request.now) : 0;
      });
      break;
    }
    case 'aiConversationRetention': {
      result = purgeIdleConversations(db, request.now);
      break;
    }
    case 'aiUsageRetention': {
      result = db.transaction(() => {
        const days = lockSavedAiUsageRetentionPolicy(db, request.retentionDays);
        if (days === 0) return { skipped: 'disabled' };
        const retention = db.pruneAiUsageAttempts(days, request.now, request.batchSize ?? 250);
        pruneAiUsageExportFiles(db, retention.coverageFloor);
        return retention;
      });
      break;
    }
  }
  const revision = db.currentRev();
  return { result, revision, collections: revision > before ? db.changedCollectionsSince(before, revision) : [] };
}

export async function runScheduledWrites(db: NewsroomDatabase, request: ScheduledWork) {
  const output = db.engine === 'postgresql' ? await db.dispatchBusiness(request) : executeScheduledWrites(db, request);
  // Most SQLite helpers publish their own revisions. These jobs publish here after commit.
  if (output.collections.length && (db.engine === 'postgresql' || request.job === 'bulletinMedia' || request.job === 'aiBudgetAlerts' || request.job === 'aiConversationRetention')) {
    changeBus.emit('rev', output.revision, output.collections);
  }
  return output.result;
}
