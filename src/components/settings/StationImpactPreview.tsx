import { useMemo } from 'react';
import { apiService } from '../../services/api';
import { fromLocalInputValue, stationTimeZone } from '../../shared/dates';
import { rosterHours } from '../../shared/roster';
import { stationWall } from '../../shared/stationTime';
import type { Station } from '../../shared/stations';

type Values = { organizationName: string; primaryChannelName: string; defaultTimezone: string; timeBasis: boolean };

export function StationImpactPreview({ previous, next, stations }: { previous: Values; next: Values; stations: Station[] }) {
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const before = stationTimeZone(previous.defaultTimezone) || 'UTC';
  const after = stationTimeZone(next.defaultTimezone);
  const changing = before !== after || previous.timeBasis !== next.timeBasis;
  const samples = useMemo(() => {
    if (!changing) return [];
    const day = stationWall(Date.now(), before).date;
    const bulletins = apiService.getBulletins().filter(row => !row.deletedAt && row.date >= day && row.startTime)
      .sort((a,b) => (a.date + a.startTime).localeCompare(b.date + b.startTime)).slice(0, 2)
      .map(row => ({ title: row.title, local: row.date + 'T' + row.startTime }));
    const shift = apiService.getRoster(day).filter(row => !row.deletedAt && row.date >= day && rosterHours(row))
      .sort((a,b) => a.date.localeCompare(b.date))[0];
    const hours = shift && rosterHours(shift);
    return [...bulletins, ...(hours ? [{ title: 'بداية المناوبة ' + hours.label, local: shift.date + 'T' + hours.start }] : []),
      { title: 'مثال منتصف الليل', local: day + 'T00:00' }];
  }, [before, changing]);
  const name = next.organizationName.trim() || 'اسم المؤسسة';
  const channel = next.primaryChannelName.trim() || name;
  const example = (local: string, zone: string) => {
    const iso = fromLocalInputValue(local, zone);
    if (!iso) return 'وقت غير صالح';
    const wall = stationWall(Date.parse(iso), zone);
    if (wall.date + 'T' + wall.clock.slice(0,5) !== local.slice(0,16)) return 'راجع انتقال التوقيت الصيفي';
    return iso.slice(0,16).replace('T',' ') + ' UTC';
  };
  const instant = Date.now();
  return <section className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm" aria-label="معاينة قبل الحفظ">
    <h3 className="font-bold">معاينة قبل الحفظ</h3>
    <p>تقرير {name} · تنبيه من {name} · شاشة {name} / {channel}</p>
    {previous.organizationName !== next.organizationName && <p>الاسم المحفوظ حاليًا · {previous.organizationName}</p>}
    <details><summary className="cursor-pointer">المحطات ضمن هوية المؤسسة ({stations.length})</summary>
      <ul>{stations.map(row => <li key={row.id}>{name} / {row.name} · {channel}</li>)}</ul>
    </details>
    {after && <div className="flex flex-wrap gap-3 text-xs">
      {[['المحطة', after], ['الجهاز', device]].map(([label, zone]) => {
        const wall = stationWall(instant, zone);
        return <span key={label}>{label} <bdi dir="ltr">{zone} · {wall.date} {wall.clock.slice(0,5)}</bdi></span>;
      })}
    </div>}
    {changing && after && <>
      <p>تقدير توقيت المواعيد المحلية عند تغيير منطقة المحطة. لا تُعاد جدولة المواد بهذه المعاينة.</p>
      {samples.length === 1 && <p>لا توجد مواعيد قادمة متاحة للمعاينة.</p>}
      {samples.map((sample, index) => <div key={index} className="grid gap-1 sm:grid-cols-3">
        <span>{sample.title} <bdi>{sample.local.replace('T',' ')}</bdi></span>
        <span>حاليًا <bdi dir="ltr">{example(sample.local, before)}</bdi></span>
        <span>بعد التغيير <bdi dir="ltr">{example(sample.local, after)}</bdi></span>
      </div>)}
    </>}
  </section>;
}
