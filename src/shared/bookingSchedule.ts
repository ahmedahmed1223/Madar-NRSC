import { bookingConflicts, bookingsOverlap, type Booking, type Resource } from './planning';
import { bookingDayWindow } from './bookingDay';
import { bulletinSlot, episodeSlot, episodeWindow, type AirSlot } from './schedule';
import { stationWallTime } from './stationWallTime';
import type { Episode } from '../types';
import type { Bulletin } from './bulletins';

export type BroadcastSlot = AirSlot & { stationId?: string; studioId?: string };
export type BookingWindow = Pick<Booking, 'id' | 'resourceId' | 'start' | 'end' | 'status' | 'link' | 'assigneeId' | 'deletedAt'>;
export const reporterBusy = 'المراسل مكلّف بحجز آخر خلال هذه الفترة. اختر مراسلًا أو موعدًا آخر.';
export const studioBusy = 'يتعارض حجز الاستديو مع موعد بث. اختر موعدًا آخر أو اربط الحجز بالبث المعني.';

export function broadcastSlot(show: Episode | (Bulletin & { stationId?: string }), stationOf: (id: string) => string | undefined): BroadcastSlot {
  const owner = 'date' in show ? show.editorId : show.producerId;
  return { ...('date' in show ? bulletinSlot(show) : episodeSlot(show)),
    stationId: show.stationId || (owner ? stationOf(owner) : undefined) };
}

const studioName = (name?: string) => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();

export function broadcastInterval(slot: BroadcastSlot, zone: string) {
  if (slot.deletedAt || ['CANCELLED', 'ARCHIVED', 'DONE', 'BROADCASTED'].includes(slot.status || '')) return null;
  const day = slot.broadcastDate?.slice(0, 10);
  if (!day || !slot.startTime) return null;
  const window = episodeWindow({ ...slot, broadcastDate: day });
  const start = stationWallTime(day, slot.startTime.slice(0, 5), zone);
  if (start === null || !window) return null;
  return { start, end: start + (window.end - window.start) * 60_000 };
}

export function studioSlotInterval(slot: BroadcastSlot, resource: Resource, zone: string) {
  if (resource.kind !== 'STUDIO' || resource.deletedAt ||
      (resource.stationId && slot.stationId && resource.stationId !== slot.stationId)) return null;
  if (slot.studioId ? slot.studioId !== resource.id : !slot.studioName || studioName(slot.studioName) !== studioName(resource.name)) return null;
  return broadcastInterval(slot, zone);
}

/** A linked reservation covers its own slot, never a different programme or bulletin. */
export function studioConflict(booking: BookingWindow, resource: Resource, slots: BroadcastSlot[], zone: string) {
  if (resource.id !== booking.resourceId || resource.kind !== 'STUDIO' || booking.status === 'CANCELLED' || booking.deletedAt) return;
  const start = Date.parse(booking.start);
  const end = Date.parse(booking.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) return;
  const first = new Date(start - 2 * 86_400_000).toISOString().slice(0, 10);
  const last = new Date(end + 86_400_000).toISOString().slice(0, 10);
  return slots.find(slot => {
    const date = slot.broadcastDate?.slice(0, 10);
    if (!date || date < first || date > last) return false;
    if (booking.link?.kind === slot.kind && booking.link.id === slot.refId) return false;
    const interval = studioSlotInterval(slot, resource, zone);
    return !!interval && interval.start < end && start < interval.end;
  });
}

/** Multiple units may serve one assignment. A reporter cannot cover two separate jobs at once. */
export function reporterConflict<T extends BookingWindow>(booking: BookingWindow, bookings: T[]) {
  if (!booking.assigneeId || booking.status === 'CANCELLED' || booking.deletedAt) return;
  return bookings.find(other => other.id !== booking.id && !other.deletedAt && other.status !== 'CANCELLED' &&
    other.assigneeId === booking.assigneeId && bookingsOverlap(booking, other) &&
    !(booking.link?.id && (booking.link.kind === 'episode' || booking.link.kind === 'bulletin') &&
      booking.link.kind === other.link?.kind && booking.link.id === other.link.id));
}

/** Operate only on the caller's visible, station-scoped rows. Existing data may predate conflict checks. */
export function scheduleWarnings(bookings: Booking[], resources: Resource[], slots: BroadcastSlot[],
  reporters: Map<string, string>, zone: string, now: number, dates?: string[]) {
  const byId = new Map(resources.map(resource => [resource.id, resource]));
  const first = dates?.[0];
  const last = dates?.[dates.length - 1];
  const from = first ? bookingDayWindow(first, zone).start : now;
  const until = last ? bookingDayWindow(last, zone).end : now + 86_400_000;
  const active = bookings.filter(item => {
    if (item.deletedAt || item.status === 'CANCELLED' || !byId.has(item.resourceId)) return false;
    const start = Date.parse(item.start);
    const end = Date.parse(item.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
    return end > from && start < until;
  }).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const warnings: { id: string; title: string; detail: string; start: number }[] = [];
  let prior: Booking[] = [];
  for (const booking of active) {
    prior = prior.filter(row => Date.parse(row.end) > Date.parse(booking.start));
    const resource = byId.get(booking.resourceId)!;
    const studio = studioConflict(booking, resource, slots, zone);
    const conflict = bookingConflicts(booking, prior)[0];
    const reporter = booking.assigneeId && reporters.get(booking.assigneeId);
    const other = reporter && reporterConflict(booking, prior);
    if (studio || conflict || other || resource.isActive === false) {
      const clash = studio?.title || conflict?.title || (other && other.title);
      warnings.push({ id: booking.id, title: other && !studio && !conflict ? reporter || '' : resource.name,
        detail: clash ? `${booking.title} · يتداخل مع ${clash}` : `${booking.title} · المورد خارج الخدمة`,
        start: Date.parse(booking.start) });
    }
    prior.push(booking);
  }
  return warnings;
}
