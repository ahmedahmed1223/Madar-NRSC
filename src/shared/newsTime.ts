import { appLocale, basisZone, validZone } from './dateFormat';
import { fromLocalInputValue, zoneOffsetMinutes } from './dates';

export type NewsClock = 'station' | 'device' | 'both';

export function newsWallInstant(value: string, zone = basisZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return '';
  const iso = fromLocalInputValue(value, zone);
  if (!iso) return '';
  // Reject a skipped local hour instead of silently moving the embargo or publication.
  const wall = Date.parse(iso) + zoneOffsetMinutes(zone, new Date(iso)) * 60_000;
  return new Date(wall).toISOString().slice(0, 16) === value ? iso : '';
}

export function newsClocks(value: string | undefined, station: string | undefined, mode: NewsClock,
  device = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const zone = validZone(station);
  const instant = value ? new Date(value) : undefined;
  const line = (name: string, timeZone: string) => {
    const label = instant && Number.isFinite(instant.getTime()) ? instant.toLocaleString(appLocale(), {
      timeZone, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'shortOffset',
    }) : '';
    return [name, '\u2066' + timeZone + '\u2069', label].filter(Boolean).join(' · ');
  };
  if (!zone || mode === 'device') return [line('الجهاز', device)];
  if (mode === 'station') return [line('المحطة', zone)];
  if (device === zone) return [line('المحطة والجهاز', zone)];
  return [line('المحطة', zone), line('الجهاز', device)];
}

export function periodLabel(hours: number) {
  const minutes = Math.round(hours * 60);
  if (minutes % 60) return minutes + ' دقيقة';
  const count = minutes / 60;
  if (count === 1) return 'ساعة واحدة';
  if (count === 2) return 'ساعتان';
  return count + (count <= 10 ? ' ساعات' : ' ساعة');
}
