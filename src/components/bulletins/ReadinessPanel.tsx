import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { AR, countLabel } from '../../shared/arabicPlural';
import { mmss, type BulletinStory, type bulletinTiming } from '../../shared/bulletins';
import { RUNDOWN_TOLERANCE_SECONDS, timingDelta, type ReadinessIssue } from '../../shared/bulletinReadiness';
import type { User } from '../../types';
import type { Station } from '../../shared/stations';

const KIND = {
  blocker: { label: 'مانع', text: 'text-rose-700', chip: 'border-rose-300 bg-rose-50' },
  warning: { label: 'تنبيه', text: 'text-amber-800', chip: 'border-amber-300 bg-amber-50' },
} as const;

/**
 * One row per story: what blocks it or needs attention, with the person responsible beside it
 * (not at the far edge of the screen). Stories with blockers come first, because only blockers
 * stop the bulletin going to air.
 */
export function ReadinessPanel({ issues, stories, users, stations, onOpen, airStoryCount, timing }: {
  issues: ReadinessIssue[];
  stories: BulletinStory[];
  users: User[];
  stations: Station[];
  onOpen?: (story: BulletinStory, issue: ReadinessIssue) => void;
  airStoryCount: number;
  timing: ReturnType<typeof bulletinTiming>;
}) {
  const delta = timingDelta(timing.overUnder, RUNDOWN_TOLERANCE_SECONDS);
  const warnTiming = airStoryCount > 0 && timing.planned > 0 && delta.state !== 'ON_TIME';
  const blockers = issues.filter(i => i.severity === 'blocker');
  const warnings = issues.length - blockers.length;
  const byStory = new Map<string, ReadinessIssue[]>();
  for (const issue of issues) byStory.set(issue.storyId, [...(byStory.get(issue.storyId) || []), issue]);
  const groups = [...byStory.entries()]
    .map(([storyId, list]) => ({
      storyId,
      story: stories.find(s => s.id === storyId),
      // Blockers before warnings inside a story.
      list: [...list.filter(i => i.severity === 'blocker'), ...list.filter(i => i.severity !== 'blocker')],
    }))
    .sort((a, b) => Number(b.list.some(i => i.severity === 'blocker')) - Number(a.list.some(i => i.severity === 'blocker')));
  const ownerLabel = (id?: string) => {
    const owner = users.find(user => user.id === id);
    const station = stations.find(item => item.id === owner?.stationId);
    return owner ? [owner.fullName, station?.name].filter(Boolean).join(' · ') : 'غير مسند';
  };

  const first = groups[0];
  const firstStory = first?.story;
  const ready = airStoryCount > 0 && blockers.length === 0;
  const renderGroup = ({ storyId, story, list }: typeof groups[number]) => {
    return <li key={storyId} className="py-2">
      <p className="break-words text-sm font-bold text-slate-900">{story?.slug || 'قصة غير متاحة'}</p>
      <ul className="mt-1 space-y-1">
        {list.map(issue => (
          <li key={issue.code} className={`rounded-lg border px-2 py-1.5 ${KIND[issue.severity].chip}`}>
            <p className={`break-words text-xs font-semibold ${KIND[issue.severity].text}`}>{KIND[issue.severity].label} · {issue.message}</p>
            <p className="mt-1 text-xs text-slate-700">المسؤول {ownerLabel(issue.responsibleId)}</p>
            {story && onOpen && <button type="button" onClick={() => onOpen(story, issue)}
              aria-label={`معالجة ${issue.message}: ${story.slug}`} className="min-h-11 text-xs font-bold text-blue-700 hover:underline">فتح موضع المتابعة</button>}
          </li>
        ))}
      </ul>
    </li>;
  };

  return <section id="bulletin-readiness" tabIndex={-1} aria-label="جاهزية النشرة"
    className="min-w-0 space-y-1 rounded-xl border border-slate-200 bg-white p-3 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-600">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <h2 className="font-bold flex gap-2 items-center">{ready ? <CheckCircle2 aria-hidden className="w-4 h-4 shrink-0 text-emerald-700" /> : <AlertTriangle aria-hidden className="w-4 h-4 shrink-0 text-rose-700" />}جاهزية النشرة</h2>
      <span className="text-xs font-semibold text-slate-700">
        مدة القصص <bdi>{mmss(timing.total)}</bdi> من <bdi>{mmss(timing.planned)}</bdi>
        {airStoryCount > 0 && timing.planned > 0 && !warnTiming && ' · في الوقت'}
      </span>
    </div>
    <p className={`text-sm font-semibold ${ready ? 'text-emerald-700' : 'text-rose-700'}`}>{!airStoryCount ? 'لا توجد قصص مدرجة للبث' : ready ? 'لا موانع مسجلة' : countLabel(blockers.length, AR.blocker)}{warnings > 0 && <span className="text-amber-800"> · {countLabel(warnings, AR.warning)}</span>}</p>
    {first && <div className="flex min-w-0 flex-wrap items-center gap-x-3">
      <p className="min-w-0 break-words text-xs text-slate-700"><strong>{firstStory?.slug || 'قصة غير متاحة'}</strong> · {first.list[0].message}</p>
      <p className="basis-full break-words text-xs text-slate-700">المسؤول {ownerLabel(first.list[0].responsibleId)}</p>
      {firstStory && onOpen && <button type="button" onClick={() => onOpen(firstStory, first.list[0])}
        aria-label={`فتح قصة النشرة: ${firstStory.slug}`} className="min-h-11 shrink-0 px-2 text-xs font-bold text-blue-700 hover:underline">فتح القصة</button>}
    </div>}
    {warnTiming && <p role="status" className="flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-sm font-bold text-amber-900">
      <AlertTriangle aria-hidden className="size-4 shrink-0" />
      تنبيه التوقيت · {delta.text} عن المخطط
    </p>}
    {groups.length > 0 && <details>
      <summary className="min-h-11 py-2.5 cursor-pointer text-sm font-semibold text-blue-700">تفاصيل الموانع والتنبيهات</summary>
      <ul className="divide-y divide-slate-200">{groups.map(renderGroup)}</ul>
    </details>}
  </section>;
}
