import { createHash } from 'node:crypto';
import { airStories, nextApprovalStep, type BulletinStory } from '../shared/bulletins';
import { stationTimeZone } from '../shared/dates';
import { editorialDefaults } from '../shared/editorialDefaults';
import { stationWall } from '../shared/stationTime';
import { stationWallTime } from '../shared/stationWallTime';
import type { SystemSettings, User } from '../types';
import { actorContext, loadRoles } from './auth';
import type { NewsroomDatabase } from './db';
import { writeNotification } from './notifications';
import { canRead, stationBindingVisible } from './policy';

export const bulletinReminderPrefix = 'bulletin.reminder.';
const minute = 60_000;

// Evaluate live schedules instead of queuing future messages that can become obsolete.
export function sendBulletinReminders(db: NewsroomDatabase, now = Date.now()) {
  const settings: SystemSettings | undefined = db.getRow('settings', 'singleton')?.d;
  if (!settings || ![settings, ...Object.values(settings.editorialByStation ?? {})].some(s => s.bulletinReminderMinutes)) return 0;
  const zone = stationTimeZone(settings.defaultTimezone) ?? 'UTC';
  let sent = 0;
  for (const row of db.listBulletinsForDates(stationWall(now, zone).date, stationWall(now + 120 * minute, zone).date)) {
    const at = stationWallTime(row.d.date, row.d.startTime, zone);
    if (!row.d.editorId || at === null || at <= now || at > now + 120 * minute) continue;
    const sourceStation = row.d.stationId ?? db.getRow('users', row.d.editorId)?.d.stationId;
    if (at - now > editorialDefaults(settings, sourceStation).bulletinReminderMinutes * minute) continue;
    const key = bulletinReminderPrefix + createHash('sha256').update(JSON.stringify([row.id, at, row.d.editorId, row.d.stationId])).digest('hex');
    if (db.getMeta(key)) continue;
    sent += db.transaction(() => {
      if (db.lockMeta(key, '') !== '') return 0;
      db.deleteMeta(key);
      const item = db.getRow('bulletins', row.id);
      if (!item || item.v !== row.v || item.d.deletedAt || item.d.status !== 'PLANNING') return 0;
      const b = item.d;
      const current: SystemSettings | undefined = db.getRow('settings', 'singleton')?.d;
      if (!current || current.defaultTimezone !== settings.defaultTimezone) return 0;
      const user: User | undefined = db.getRow('users', b.editorId)?.d;
      if (!user || user.deletedAt || user.isActive === false || (b.stationId && user.stationId !== b.stationId)) return 0;
      const stationId = b.stationId ?? user.stationId;
      const lead = editorialDefaults(current, stationId).bulletinReminderMinutes;
      if (!lead || at - now > lead * minute) return 0;
      const auth = actorContext(db, user, 'bulletin-reminder', loadRoles(db), current);
      if (!stationBindingVisible(auth, stationId, current) || auth.moduleAllowed?.('bulletins', stationId) === false ||
          !canRead(auth, 'bulletins', b)) return 0;
      const stories = airStories(db.listBulletinStories(item.id).map(s => s.d as BulletinStory));
      const pending = stories.filter(s => s.status !== 'APPROVED' || (b.approvalSteps?.length && nextApprovalStep(b, s))).length;
      if (stories.length && !pending) return 0;
      writeNotification(db, {
        userId: user.id, category: 'bulletin', title: 'اقترب موعد النشرة · ' + b.title,
        message: b.startTime + ' · ' + (pending ? 'قصص بانتظار الاعتماد: ' + pending : 'لا توجد قصص مدرجة للبث'),
        linkUrl: '/bulletins/' + encodeURIComponent(item.id) + '#bulletin-readiness',
      }, { id: 'notif-' + createHash('sha256').update(key).digest('hex'), createdAt: new Date(now).toISOString() });
      db.setMeta(key, JSON.stringify({ expiresAt: new Date(at + 86_400_000).toISOString() }));
      return 1;
    });
  }
  return sent;
}
