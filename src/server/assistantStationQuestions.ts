import { matchesQuery } from '../shared/search';
import { bulletinTiming } from '../shared/bulletins';
import { stationTimeZone } from '../shared/dates';
import { stationWall } from '../shared/stationTime';
import { episodeGuestList, guestKey } from '../shared/episodePlan';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { isUnderEmbargo } from '../shared/newsWorkflow';
import { isTaskClosed } from '../shared/taskWorkflow';
import { handoverDate } from '../shared/shiftHandovers';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import type { SyncService } from './sync';
import { stationArchiveQuotes } from './aiWorkspace/archiveCitations';
import { flagged } from './aiWorkspace/activeRecordContext';
import { episodeProgrammeAiAccess } from './episodeResearch';
import { moduleAllowed } from './moduleAccess';
import { canRead, stationBindingVisible } from './policy';

type Facts = { title: string; path: string; detail: string }[];
const validId = (id: unknown): id is string => typeof id === 'string' && id !== '.' && id !== '..' && ENTITY_ID_PATTERN.test(id);
const clean = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 160) : '';

export function deadline(iso: string | undefined, now: number, zone: string, day: string) {
  if (!iso) return;
  if (handoverDate(iso)) {
    if (iso < day) return 'overdue';
    if (iso === day) return 'today';
    return;
  }
  // Never interpret historical local timestamps in the host time zone.
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(iso)) return;
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return;
  if (timestamp < now) return 'overdue';
  if (stationWall(timestamp, zone).date === day) return 'today';
}

/** Explicit read-only operations. The client's question never supplies a station or role. */
export function assistantStationQuestion(db: NewsroomDatabase, sync: Pick<SyncService, 'collectionContext' | 'collectionPage'>,
  auth: AuthContext, question: unknown, now: number) {
  if (typeof question !== 'string' || question.length > 160) return;
  const command = question.trim().replace(/[؟?]+$/, '').replace(/\s+/g, ' ');
  if (command === 'جاهزية النظام') {
    return { kind: 'system-readiness' as const, ready: !db.maintenance.paused && db.isHealthy(), checkedAt: new Date(now).toISOString() };
  }
  const archive = /^(?:اسأل الأرشيف|اسأل الارشيف|أرشيف|ارشيف)\s+(.{2,100})$/u.exec(command)?.[1];
  const guests = /^ضيوف سابقون\s+(.{2,100})$/u.exec(command)?.[1];
  if (!archive && !guests && command !== 'عجز توقيت نشرات اليوم' && command !== 'المهام المتأخرة في المحطة') return;
  const station = auth.user.stationId;
  const settings = db.getRow('settings', 'singleton')?.d;
  const unavailable = { kind: 'unavailable' as const, intent: 'station-query' as const };
  if (!station || !stationBindingVisible(auth, station, settings)) return unavailable;
  const visible = (data: Record<string, unknown>) => !!data && !data.deletedAt && !flagged(data) &&
    !isUnderEmbargo(data as never) && (!data.stationId || data.stationId === station) &&
    (!data.ownerStationId || data.ownerStationId === station) && (!data.departmentId || data.departmentId === auth.user.departmentId);
  if (archive) {
    const result = stationArchiveQuotes(db, auth, archive);
    return result ? { kind: 'archive-quotes' as const, ...result } : unavailable;
  }
  const zone = stationTimeZone(settings?.defaultTimezone) || 'UTC';
  const day = stationWall(now, zone).date;
  const facts: Facts = [];
  if (command === 'المهام المتأخرة في المحطة') {
    if (!moduleAllowed(auth, 'tasks', station) || !auth.can('tasks.view')) return unavailable;
    const page = sync.collectionPage(auth, 'tasks', null, 200);
    if (!page) return unavailable;
    for (const { id, d, deleted } of page.rows) {
      if (deleted || !validId(id) || !visible(d) || d.stationId !== station || isTaskClosed(d.status) ||
          deadline(d.dueDate, now, zone, day) !== 'overdue') continue;
      facts.push({ title: clean(d.title), path: '/tasks/' + encodeURIComponent(id), detail: 'استحقت في ' + d.dueDate });
    }
    return { kind: 'station-overdue' as const, facts: facts.slice(0, 30), partial: page.hasMore || facts.length > 30 };
  }
  if (guests) {
    if (!auth.can('guests.view') && !auth.can('guests.manage')) return unavailable;
    const page = sync.collectionPage(auth, 'episodes', null, 200);
    if (!page) return unavailable;
    for (const { id, d } of page.rows) {
      if (!validId(id) || !visible(d) || d.status !== 'BROADCASTED' || !d.broadcastDate || d.broadcastDate > day ||
          !matchesQuery(guests, d.title, d.description, ...(Array.isArray(d.discussionTopics) ? d.discussionTopics : []))) continue;
      const access = episodeProgrammeAiAccess(db, auth, id);
      if (access?.station !== station || !access.opens('episodes') || !access.access.canRead('programs', access.program) ||
          !visible(access.program.d)) continue;
      const names = new Set<string>();
      for (const guest of episodeGuestList(d).slice(0, 30)) {
        if (!guest || !validId(guestKey(guest))) continue;
        const profile = db.getRow('guests', guestKey(guest))?.d;
        if (profile && visible(profile) && canRead(auth, 'guests', profile, (c, key) => db.getRow(c, key)?.d) &&
            clean(profile.fullName)) names.add(clean(profile.fullName));
      }
      if (names.size) facts.push({ title: clean(d.title), path: '/episodes/' + encodeURIComponent(id), detail: [...names].join('، ') });
      if (facts.length >= 10) break;
    }
    return { kind: 'previous-guests' as const, facts, partial: page.hasMore || facts.length >= 10 };
  }
  if (!moduleAllowed(auth, 'bulletins', station) || !sync.collectionPage(auth, 'bulletins', null, 1)) return unavailable;
  const rows = db.listBulletinsForDates(day, day);
  for (const row of rows.slice(0, 60)) {
    if (!validId(row.id) || !visible(row.d) || (row.d.stationId ?? row.d.ownerStationId) !== station) continue;
    const context = sync.collectionContext(auth, 'bulletins', row.id);
    if (!context || context.parent.deleted || !visible(context.parent.d) ||
        context.rows.some(entry => !entry.deleted && !entry.d?.deletedAt && !visible(entry.d))) continue;
    const timing = bulletinTiming(context.parent.d, context.rows.filter(entry => !entry.deleted && !entry.d.deletedAt).map(entry => entry.d));
    if (timing.total < timing.planned) facts.push({ title: clean(row.d.title), path: '/bulletins/' + encodeURIComponent(row.id),
      detail: 'ينقصها ' + (timing.planned - timing.total) + ' ثانية من الوقت المخطط' });
  }
  return { kind: 'bulletin-shortfalls' as const, day, facts, partial: rows.length > 60 };
}
