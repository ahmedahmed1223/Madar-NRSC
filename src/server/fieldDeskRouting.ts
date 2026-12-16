import { createHash } from 'node:crypto';
import { addDaysIso, stationTimeZone } from '../shared/dates';
import { departmentIdOf, departmentsOf } from '../shared/departments';
import { editorialDefaults } from '../shared/editorialDefaults';
import { canAssignDesk, canReceiveDesk } from '../shared/newsWorkflow';
import { onDutyAt } from '../shared/roster';
import { stationWall } from '../shared/stationTime';
import type { NewsItem, SystemSettings, User } from '../types';
import { actorContext, loadRoles } from './auth';
import type { NewsroomDatabase } from './db';
import { writeNotification } from './notifications';
import { canRead, stationBindingVisible } from './policy';
import { databaseRosterWindow } from './rosterProjection';

const prefix = 'news.pendingDesk.';
const keyFor = (id: string) => prefix + createHash('sha256').update(id).digest('hex');
type Stage = { target: string; role: 'backup' | 'chief'; due: number };
type Pending = { id: string; station?: string; at: string; stages: Stage[] };
const minute = 60_000;

function eligible(db: NewsroomDatabase, item: NewsItem, settings: SystemSettings | undefined,
  user: User | undefined, escalation?: Stage['role'], roles = loadRoles(db)): user is User {
  if (!user || user.id === item.authorId || user.isActive === false || user.deletedAt ||
    (item.stationId && user.stationId !== item.stationId)) return false;
  const auth = actorContext(db, user, 'desk-routing', roles, settings);
  return auth.can(escalation === 'chief' ? 'news.approve' : 'news.breaking_push') && canRead(auth, 'news', item) &&
    stationBindingVisible(auth, item.stationId, settings) && auth.moduleAllowed?.('news', item.stationId) !== false &&
    (canReceiveDesk(auth.can, user.id, item) ||
      (!!escalation && !!item.deskAssignment && auth.can('news.view') && canAssignDesk(auth.can, item)));
}

function stagesFor(item: NewsItem, settings: SystemSettings | undefined): Stage[] {
  const plan = editorialDefaults(settings, item.stationId);
  const start = Date.parse(item.breakingRequest!.at);
  const interval = item.priority === 'URGENT' ? minute : 2 * minute;
  const stages: Stage[] = [];
  if (plan.deskBackupId) stages.push({ target: plan.deskBackupId, role: 'backup', due: start + plan.deskBackupMinutes * interval });
  if (plan.deskChiefId) stages.push({ target: plan.deskChiefId, role: 'chief', due: start + plan.deskChiefMinutes * interval });
  return stages;
}

/** Enqueued only with the original news write. No full news or roster scan during idle scheduler ticks. */
export function routeFieldDesk(db: NewsroomDatabase, item: NewsItem, settings: SystemSettings | undefined) {
  const plan = editorialDefaults(settings, item.stationId);
  const roles = loadRoles(db);
  const candidates = db.listCollection('users').map(row => row.d as User)
    .filter(user => eligible(db, item, settings, user, undefined, roles));
  let recipients = candidates;
  if (plan.deskDutyPolicy !== 'all' && candidates.length) {
    const now = Date.parse(item.breakingRequest!.at);
    const zone = stationTimeZone(settings?.defaultTimezone) ?? 'UTC';
    const today = stationWall(now, zone).date;
    const users = new Map(candidates.map(user => [user.id, user]));
    const window = databaseRosterWindow(db, addDaysIso(today, -1), today, candidates);
    const departments = departmentsOf(settings);
    const roster = window.entries.filter(entry => {
      const user = users.get(entry.userId);
      return user && departmentIdOf(user, departments) === entry.departmentId && (!entry.stationId || entry.stationId === user.stationId);
    });
    const active = new Set(onDutyAt(roster, now, undefined, zone).map(entry => entry.userId));
    if (plan.deskDutyPolicy === 'required' || active.size || roster.some(entry => entry.date === today) || window.scheduledOnEndDate().size) {
      recipients = candidates.filter(user => active.has(user.id));
    }
  }
  const notified = new Set(recipients.map(user => user.id));
  const stages = stagesFor(item, settings).filter(s => !notified.has(s.target) && s.target !== item.authorId);
  if (stages.length) {
    const pending: Pending = { id: item.id, station: item.stationId, at: item.breakingRequest!.at, stages };
    db.setMeta(keyFor(item.id), JSON.stringify(pending));
  }
  return notified;
}

export function cancelDeskEscalations(db: NewsroomDatabase, item: NewsItem) {
  if (item.breakingRequest) db.deleteMeta(keyFor(item.id));
}

/** Lock, recheck and consume each stage with its notification, including across worker restarts. */
export function sendDueDeskEscalations(db: NewsroomDatabase, now = Date.now()): number {
  let count = 0;
  for (const { key, value } of db.listMetadataWithPrefix(prefix)) {
    const pending: Pending = JSON.parse(value);
    if (!pending.stages.some(stage => stage.due <= now)) continue;
    count += db.transaction(() => {
      if (db.lockMeta(key) !== value) return 0;
      const item = db.getRow('news', pending.id)?.d as NewsItem | undefined;
      db.deleteMeta(key);
      if (!item || item.deletedAt || item.deskReceipt || item.status !== 'UNDER_REVIEW' ||
          item.stationId !== pending.station || item.breakingRequest?.at !== pending.at ||
          now > pending.stages.at(-1)!.due + 120 * minute) return 0;
      const settings = db.getRow('settings', 'singleton')?.d;
      const plan = stagesFor(item, settings);
      const remaining = pending.stages.filter(stage => plan.some(current =>
        current.role === stage.role && current.target === stage.target && current.due === stage.due));
      const later = remaining.filter(stage => stage.due > now);
      if (later.length) db.setMeta(key, JSON.stringify({ ...pending, stages: later }));
      let sent = 0;
      for (const stage of remaining) {
        if (stage.due > now) continue;
        const recipient = db.getRow('users', stage.target)?.d;
        const chief = stage.role === 'chief';
        if (!eligible(db, item, settings, recipient, stage.role)) continue;
        writeNotification(db, {
          userId: recipient.id, category: 'news', urgent: true, senderId: item.authorId,
          title: chief ? 'تصعيد لرئيس التحرير · عاجل بانتظار الاستلام' : 'تنبيه المحرر البديل · عاجل بانتظار الاستلام',
          message: item.title, linkUrl: '/news/' + encodeURIComponent(item.id),
        });
        sent++;
      }
      return sent;
    });
  }
  return count;
}
