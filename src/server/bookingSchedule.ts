import { broadcastSlot, reporterBusy, reporterConflict, studioBusy, studioConflict, studioSlotInterval } from '../shared/bookingSchedule';
import { stationTimeZone } from '../shared/dates';
import { stationWall } from '../shared/stationTime';
import type { Booking, Resource } from '../shared/planning';
import type { NewsroomDatabase } from './db';

const zoneOf = (db: NewsroomDatabase) => stationTimeZone(db.getRow('settings', 'singleton')?.d.defaultTimezone) ?? 'UTC';
const stationOf = (db: NewsroomDatabase) => (id: string) => db.getRow('users', id)?.d.stationId;

export function broadcastSlots(db: NewsroomDatabase, start: number, end: number, zone: string) {
  // Include the previous day so a slot running past midnight still blocks the studio.
  const first = stationWall(start - 25 * 3600_000, zone).date;
  const last = stationWall(end, zone).date;
  const lookup = stationOf(db);
  return (['episodes', 'bulletins'] as const).flatMap(collection =>
    db.listBroadcastDates(collection, first, last).map(row => broadcastSlot(row.d, lookup)));
}

export function bookingScheduleConflict(db: NewsroomDatabase, booking: Booking, resource: Resource) {
  if (booking.deletedAt || booking.status === 'CANCELLED') return;
  if (booking.assigneeId && db.getRow('users', booking.assigneeId)?.d.role === 'REPORTER' &&
      reporterConflict(booking, db.listBookingConflicts(booking, booking.assigneeId).map(row => row.d))) return reporterBusy;
  if (resource.kind !== 'STUDIO') return;
  const zone = zoneOf(db);
  const slots = broadcastSlots(db, Date.parse(booking.start), Date.parse(booking.end), zone);
  // Never reveal the title or owner of a programme in an inaccessible station.
  if (studioConflict(booking, resource, slots, zone)) return studioBusy;
}

/** Check the inverse write too. Editing unrelated episode text must not block an existing show. */
export function showBookingConflict(db: NewsroomDatabase, before: any, after: any, resources: () => Resource[]) {
  if (!after.studioName && !after.studioId) return;
  if (before && ['deletedAt', 'studioName', 'studioId', 'date', 'broadcastDate', 'startTime', 'endTime',
      'durationMinutes', 'plannedSeconds', 'stationId', 'producerId', 'editorId'].every(key => before[key] === after[key]) &&
      !['CANCELLED', 'ARCHIVED', 'DONE', 'BROADCASTED'].includes(before.status)) return;
  const slot = broadcastSlot(after, stationOf(db));
  const zone = zoneOf(db);
  for (const resource of resources()) {
    const interval = studioSlotInterval(slot, resource, zone);
    if (!interval) continue;
    const bookings = db.listBookingConflicts({ id: '', resourceId: resource.id,
      start: new Date(interval.start).toISOString(), end: new Date(interval.end).toISOString() });
    if (bookings.some(row => studioConflict(row.d, resource, [slot], zone))) {
      return 'الاستديو محجوز لعمل آخر في موعد البث. غيّر الموعد أو اختر استديو آخر.';
    }
  }
}
