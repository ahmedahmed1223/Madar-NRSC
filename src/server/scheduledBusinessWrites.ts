import { approveDueBulletinMedia } from './bulletinMediaReview';
import type { NewsroomDatabase } from './db';
import { sendDuePersonalTaskReminders } from './personalTaskReminders';
import type { ScheduledWork } from './postgres/businessCommands';
import { runRetention } from './retention';
import { createScheduledBulletins, publishDueScheduledNews } from './scheduler';
import { changeBus } from './sync';
import { runTaskScheduling } from './taskScheduling';
import { removeUnreferencedMediaUpload } from './uploads';
import { sendDueWorkReminders } from './workReminders';

export function executeScheduledWrites(db: NewsroomDatabase, request: ScheduledWork) {
  const before = db.currentRev();
  switch (request.job) {
    case 'publishNews': publishDueScheduledNews(db); break;
    case 'bulletins': createScheduledBulletins(db); break;
    case 'bulletinMedia': approveDueBulletinMedia(db); break;
    case 'workReminders':
      runTaskScheduling(db, db.dataDir);
      sendDueWorkReminders(db);
      break;
    case 'personalReminders': sendDuePersonalTaskReminders(db); break;
    case 'housekeeping': {
      const day = 24 * 60 * 60 * 1000;
      db.purgeExpiredSessions();
      runRetention(db, db.dataDir, request.retention);
      db.purgeTombstones(30 * day);
      for (const upload of db.findOrphanUploads(day)) {
        // Recheck references before removing metadata; physical deletion follows commit.
        db.transaction(() => removeUnreferencedMediaUpload(db, db.dataDir, upload.id));
      }
      break;
    }
  }
  const revision = db.currentRev();
  return { result: undefined, revision, collections: revision > before ? db.changedCollectionsSince(before) : [] };
}

export async function runScheduledWrites(db: NewsroomDatabase, request: ScheduledWork) {
  const output = db.engine === 'postgresql' ? await db.dispatchBusiness(request) : executeScheduledWrites(db, request);
  if (output.collections.length) changeBus.emit('rev', output.revision, output.collections);
}
