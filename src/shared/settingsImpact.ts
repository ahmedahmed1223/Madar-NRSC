import { normalizeProductionName } from './productionPeople';
import type { Booking } from './planning';
import { rosterEntryWindow } from './roster';
import { stationWall } from './stationTime';

export function studioImpact(id: string, name: string, rows: { name: string; id: string }[], bookings: Booking[], now = Date.now()) {
  const key = (value: string) => normalizeProductionName(value).replace(/[أإآٱ]/g, 'ا');
  return {
    similar: rows.filter(row => row.id !== id && key(row.name) === key(name)),
    upcoming: bookings.filter(row => !row.deletedAt && row.resourceId === id && row.status !== 'CANCELLED' && Date.parse(row.end) > now),
  };
}

export function feedActivity(status: { ok: boolean; checkedAt: string; lastContentAt?: string; watchingSince?: string }) {
  if (!status.ok) return 'offline';
  const last = status.lastContentAt || status.watchingSince || status.checkedAt;
  return Date.parse(status.checkedAt) - Date.parse(last) >= 24 * 3600000 ? 'silent' : 'online';
}

export function shiftDates(entry: Parameters<typeof rosterEntryWindow>[0], zone: string, device = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const interval = rosterEntryWindow(entry, zone);
  if (!interval || device === zone) return '';
  const label = (tz: string) => [interval.start, interval.end].map(instant => {
    const wall = stationWall(instant, tz);
    return wall.date + ' ' + wall.clock.slice(0, 5);
  }).join(' – ');
  const local = label(device);
  const station = label(zone);
  return station === local ? '' : `المحطة (${zone}) ${station} · الجهاز (${device}) ${local}`;
}
