import { validZone } from '../../shared/dateFormat';
import { stationTimeZone, zoneOffsetMinutes } from '../../shared/dates';
import { stationWall } from '../../shared/stationTime';
import { stationWallTime } from '../../shared/stationWallTime';

const zoneLabels = new Map<string, string>();
export function guestZoneLabel(zone?: string) {
  if (zone && zoneLabels.has(zone)) return zoneLabels.get(zone)!;
  const timeZone = validZone(zone);
  if (!timeZone) return 'توقيت غير محدد';
  if (zoneLabels.has(timeZone)) return zoneLabels.get(timeZone)!;
  const name = new Intl.DateTimeFormat('ar', { timeZone, timeZoneName: 'longGeneric' })
    .formatToParts().find(part => part.type === 'timeZoneName')?.value;
  const label = name && name !== zone ? name : 'منطقة زمنية';
  zoneLabels.set(timeZone, label);
  return label;
}

export function GuestLocalTime({ show, stationZone, guestZone }: {
  show: { broadcastDate: string; startTime: string }; stationZone?: string; guestZone?: string;
}) {
  const station = stationTimeZone(stationZone);
  const guest = validZone(guestZone);
  if (!show.broadcastDate || !show.startTime) return null;
  const date = show.broadcastDate.slice(0, 10);
  const time = show.startTime.slice(0, 5);
  const instant = station && stationWallTime(date, time, station);
  const local = guest && typeof instant === 'number' ? stationWall(instant, guest) : null;
  const delta = station && guest && typeof instant === 'number'
    ? zoneOffsetMinutes(guest, new Date(instant)) - zoneOffsetMinutes(station, new Date(instant)) : 0;
  const difference = Math.abs(delta);
  return <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-700 tabular-nums">
    <span>المحطة <bdi dir="ltr">{date} · {time}</bdi></span>
    {local ? <span>الضيف <bdi dir="ltr">{local.date !== date && local.date + ' · '}{local.clock.slice(0, 5)}</bdi>
      {' · '}{guestZoneLabel(guest)}{' · '}{!delta ? 'نفس التوقيت' :
        <>{delta > 0 ? 'متقدّم' : 'متأخّر'} <bdi dir="ltr">{Math.floor(difference / 60)}:{String(difference % 60).padStart(2, '0')}</bdi> ساعة</>}</span>
      : <span>{!guest ? 'توقيت الضيف غير محدد' : 'تحقّق من توقيت المحطة'}</span>}
  </span>;
}
