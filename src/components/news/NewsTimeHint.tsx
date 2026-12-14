import { useState } from 'react';
import { apiService } from '../../services/api';
import { basisZone, validZone } from '../../shared/dateFormat';
import { newsClocks, newsWallInstant, type NewsClock } from '../../shared/newsTime';

export function NewsTimeHint({ value }: { value?: string }) {
  const station = validZone(apiService.getSettings().defaultTimezone);
  const [mode, setMode] = useState<NewsClock>('both');
  const wallTime = value !== undefined && !/(Z|[+-]\d\d:\d\d)$/i.test(value);
  const instant = value && wallTime ? newsWallInstant(value) : value;
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const clocks = newsClocks(instant, station, mode, device);
  return <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-5">
    <span className="min-w-0 break-words">
      {wallTime && <span className="block font-semibold">الإدخال بتوقيت {basisZone() ? 'المحطة' : 'الجهاز'} <bdi>{basisZone() ?? device}</bdi></span>}
      {value && !instant ? <span role="alert" className="text-rose-700">هذا الوقت غير موجود في المنطقة المحددة. اختر ساعة أخرى.</span>
        : (instant || !wallTime) && clocks.map(clock => <span key={clock} className="block tabular-nums">{clock}</span>)}
    </span>
    {station && station !== device && <select aria-label="عرض التوقيت" value={mode}
      onChange={event => setMode(event.target.value as NewsClock)}
      className="min-h-9 max-w-full rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-700">
      <option value="both">التوقيتان</option><option value="station">المحطة</option><option value="device">الجهاز</option>
    </select>}
  </span>;
}
