import { addDaysIso, zoneOffsetMinutes } from './dates';
import { stationWall } from './stationTime';

const MINUTE = 60_000;
const HOUR = MINUTE * 60;
const DAY = HOUR * 24;
const pad = (number: number) => String(number).padStart(2, '0');

function midnight(day: string, zone?: string) {
  if (!zone) return new Date(day + 'T00:00:00').getTime();
  const utc = Date.parse(day + 'T00:00:00Z');
  if (!Number.isFinite(utc)) return NaN;
  const offsets = new Set([-DAY, 0, DAY].map(delta => zoneOffsetMinutes(zone, new Date(utc + delta))));
  const exact = [...offsets].map(offset => utc - offset * MINUTE).filter(instant => {
    const wall = stationWall(instant, zone);
    return wall.date === day && wall.clock === '00:00:00';
  });
  if (exact.length) return Math.min(...exact);
  // Some zones start a calendar date after midnight during a clock jump.
  // Find its first actual wall-clock minute rather than placing the grid in the previous day.
  let lo = (utc - 2 * DAY) / MINUTE;
  let hi = (utc + 2 * DAY) / MINUTE;
  while (hi - lo > 1) {
    const middle = Math.floor((hi + lo) / 2);
    if (stationWall(middle * MINUTE, zone).date < day) lo = middle;
    else hi = middle;
  }
  return hi * MINUTE;
}

/** Absolute half-open bounds for a date in the same zone used for its labels. */
export function bookingDayWindow(day: string, zone?: string) {
  return { start: midnight(day, zone), end: midnight(addDaysIso(day, 1), zone) };
}

export function compareBookingStarts(a: { start: string }, b: { start: string }) {
  const first = Date.parse(a.start);
  const second = Date.parse(b.start);
  if (!Number.isFinite(first)) return Number.isFinite(second) ? 1 : 0;
  return Number.isFinite(second) ? first - second : -1;
}

export function bookingOffset(instant: number, zone?: string) {
  if (!Number.isFinite(instant)) return '';
  const offset = zone ? zoneOffsetMinutes(zone, new Date(instant)) : -new Date(instant).getTimezoneOffset();
  const abs = Math.abs(offset);
  return 'UTC' + (offset < 0 ? '−' : '+') + pad(Math.floor(abs / 60)) + ':' + pad(abs % 60);
}

/** The ruler is divided by real elapsed hours; duplicated clock labels retain their offset. */
export function bookingDaySlots({ start, end }: ReturnType<typeof bookingDayWindow>, zone?: string) {
  return Array.from({ length: Math.max(0, Math.ceil((end - start) / HOUR)) }, (_, i) => {
    const at = start + i * HOUR;
    const wall = stationWall(at, zone);
    return {
      start: at,
      clock: wall.clock.slice(0, 5),
      offset: bookingOffset(at, zone),
      hours: Math.min(end - at, HOUR) / HOUR,
    };
  });
}
