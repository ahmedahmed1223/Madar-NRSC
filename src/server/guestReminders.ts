import { createHash } from 'node:crypto';
import { stationTimeZone } from '../shared/dates';
import { bookingStatusOf, guestKey } from '../shared/episodePlan';
import { stationWall } from '../shared/stationTime';
import { stationWallTime } from '../shared/stationWallTime';
import type { SystemSettings, User } from '../types';
import { actorContext, loadRoles } from './auth';
import type { NewsroomDatabase } from './db';
import { writeNotification } from './notifications';
import { canRead, stationBindingVisible } from './policy';

export const guestReminderPrefix = 'guest.reminder.';

/** Resolve the live slot and booking each time. No private guest details leave the newsroom. */
export function sendGuestReminders(db: NewsroomDatabase, now = Date.now()) {
  const zone = stationTimeZone(db.getRow('settings', 'singleton')?.d.defaultTimezone);
  if (!zone) return 0;
  const until = now + 30 * 60_000;
  let sent = 0;
  for (const row of db.listBroadcastDates('episodes', stationWall(now, zone).date, stationWall(until, zone).date)) {
    const episode = row.d;
    if (episode.deletedAt || !Array.isArray(episode.guests) || !episode.guests.length ||
        ['ON_AIR', 'BROADCASTED', 'ARCHIVED', 'CANCELLED'].includes(episode.status)) continue;
    const at = stationWallTime(episode.broadcastDate.slice(0, 10), episode.startTime, zone);
    if (at === null || at <= now || at > until) continue;
    for (const guest of episode.guests) {
      if (!guestKey(guest) || bookingStatusOf(guest) !== 'CONFIRMED') continue;
      const recipient = guest.contactOwnerId || episode.producerId;
      if (!recipient) continue;
      const digest = createHash('sha256').update(JSON.stringify([row.id, guestKey(guest), at, recipient])).digest('hex');
      const key = guestReminderPrefix + digest;
      if (db.getMeta(key)) continue;
      sent += db.transaction(() => {
        if (db.lockMeta(key, '') !== '') return 0;
        db.deleteMeta(key);
        const current: SystemSettings | undefined = db.getRow('settings', 'singleton')?.d;
        if (!current || stationTimeZone(current.defaultTimezone) !== zone || db.getRow('episodes', row.id)?.v !== row.v) return 0;
        const user: User | undefined = db.getRow('users', recipient)?.d;
        if (!user || user.isActive === false || user.deletedAt) return 0;
        const stationId = episode.stationId || (episode.producerId && db.getRow('users', episode.producerId)?.d.stationId);
        const auth = actorContext(db, user, 'guest-reminder', loadRoles(db), current);
        if (!stationBindingVisible(auth, stationId, current) || auth.moduleAllowed?.('programmes', stationId) === false ||
            !canRead(auth, 'episodes', episode, (c, id) => db.getRow(c, id)?.d)) return 0;
        writeNotification(db, {
          userId: user.id, category: 'assignment-reminder', inAppOnly: true,
          title: 'اقترب موعد الضيف · ' + episode.title,
          message: `${episode.startTime} بتوقيت المحطة · راجع جاهزية ${guest.guestName || guest.fullName || 'الضيف'} للظهور.`,
          linkUrl: '/episodes/' + encodeURIComponent(row.id),
        }, { id: 'notif-guest-' + digest, createdAt: new Date(now).toISOString() });
        db.setMeta(key, JSON.stringify({ expiresAt: new Date(at + 86_400_000).toISOString() }));
        return 1;
      });
    }
  }
  return sent;
}
