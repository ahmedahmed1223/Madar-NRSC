import { SINGLETON_ID } from '../shared/collections';
import { broadcastSlots } from './bookingSchedule';
import { studioSlotInterval } from '../shared/bookingSchedule';
import { stationTimeZone } from '../shared/dates';
import { explicitBookingInstant } from '../shared/planning';
import { stationsOf } from '../shared/stations';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { stationBindingVisible } from './policy';

const HOUR = 3_600_000;
const SCAN_LIMIT = 2_000;

/** Read-only advice, never a hold. Use strict offsets and elapsed time, including through a DST transition. */
export function bookingSuggestion(db: NewsroomDatabase, auth: AuthContext, resourceId: string, requestedStart: string, requestedEnd: string) {
  const settings = db.getRow('settings', SINGLETON_ID)?.d;
  const resource = db.getRow('resources', resourceId)?.d;
  const stationId = resource?.stationId;
  if (!(auth.can('resources.book') || auth.can('resources.manage')) || !resource || resource.deletedAt ||
      resource.isActive === false || !stationId || !stationsOf(settings).some(station => station.id === stationId) ||
      !stationBindingVisible(auth, stationId, settings) || !moduleAllowed(auth, 'planning', stationId)) {
    return { kind: 'notFound' as const };
  }
  const start = Date.parse(requestedStart);
  const end = Date.parse(requestedEnd);
  const duration = end - start;
  if (!explicitBookingInstant(requestedStart) || !explicitBookingInstant(requestedEnd) || duration <= 0 || duration > 24 * HOUR) {
    return { kind: 'invalid' as const };
  }
  const timeZone = stationTimeZone(settings?.defaultTimezone);
  if (!timeZone) return { kind: 'unknown' as const };
  const rows = db.listBookingsForResource(resourceId, SCAN_LIMIT + 1);
  if (rows.length > SCAN_LIMIT) return { kind: 'unknown' as const };
  const busy: { start: number; end: number }[] = [];
  const horizon = start + 48 * HOUR;
  if (resource.kind === 'STUDIO') {
    for (const slot of broadcastSlots(db, start, horizon, timeZone)) {
      const interval = studioSlotInterval(slot, resource, timeZone);
      if (interval && interval.start < horizon && interval.end > start) busy.push(interval);
    }
  }
  for (const { d } of rows) {
    if (d.deletedAt || d.status === 'CANCELLED') continue;
    if (!explicitBookingInstant(d.start) || !explicitBookingInstant(d.end)) return { kind: 'unknown' as const };
    const interval = { start: Date.parse(d.start), end: Date.parse(d.end) };
    if (interval.end <= interval.start) return { kind: 'unknown' as const };
    if (interval.start < horizon && interval.end > start) busy.push(interval);
  }
  if (!busy.some(interval => interval.start < end && interval.end > start)) return { kind: 'noConflict' as const };
  busy.sort((a, b) => a.start - b.start);
  let next = start;
  for (const interval of busy) {
    if (interval.end <= next) continue;
    if (interval.start >= next + duration) break;
    next = interval.end;
  }
  if (next + duration > horizon) return { kind: 'noWindow' as const };
  return { kind: 'suggested' as const, stationId, resourceId, timeZone, start: new Date(next).toISOString(), end: new Date(next + duration).toISOString() };
}
