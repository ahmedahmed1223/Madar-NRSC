import { bulletinAirProgress } from '../../shared/bulletinAirProgress';
import type { bulletinAsShow } from '../../shared/bulletins';
import type { OnAirState } from '../../shared/onair';

type FollowOptions = {
  connected: boolean;
  synchronized: boolean;
  mayEdit?: (id: string) => boolean;
  pendingApproval?: (id: string) => boolean;
};

/** Derive the display from the shared show and connection, never from reader navigation. */
export function followBulletinAir(show: ReturnType<typeof bulletinAsShow>, live: OnAirState | null,
  { connected, synchronized, mayEdit, pendingApproval }: FollowOptions) {
  if (!live && show.status !== 'ON_AIR') return undefined;
  const progress = bulletinAirProgress(show, connected && synchronized ? live : null);
  const issue = !connected ? 'الاتصال منقطع. تعذّر تأكيد موضع البث.'
    : !synchronized ? 'بانتظار مزامنة ترتيب النشرة وحالة البث.'
    : String(live?.status) === 'PAUSED' ? 'متابعة البث متوقفة مؤقتًا.'
    : !progress.current && !progress.ended ? 'تعذّر تحديد الفقرة الحالية في النشرة.' : undefined;
  const editable = new Set([...progress.upcoming].filter(id => mayEdit?.(id)));
  const nextNeedsApproval = progress.next && (progress.next.notApproved || pendingApproval?.(progress.next.id));
  return { ...progress, issue, editable, nextNeedsApproval, segments: new Map(show.rundown.map(row => [row.id, row])) };
}

export type BulletinAirFollow = ReturnType<typeof followBulletinAir>;

export function upcomingSaveIssue(follow: BulletinAirFollow, id?: string, expectedStartedAt?: string) {
  if (!expectedStartedAt) return undefined;
  if (follow?.issue) return follow.issue;
  if (follow?.startedAt !== expectedStartedAt || !id || !follow.upcoming.has(id)) {
    return 'لم تعد القصة ضمن الفقرات القادمة في هذه الجلسة. احتفظ بمسودتك وراجع ترتيب البث قبل التصحيح.';
  }
  return follow.editable.has(id) ? undefined : 'تعذّر تأكيد صلاحية التعديل أو حجز القصة.';
}

interface AirProps {
  follow: BulletinAirFollow;
  onEdit?: (id: string) => void;
}

function EditUpcoming({ follow, storyId, onEdit, label = 'تعديل قبل البث' }: AirProps & { storyId: string; label?: string }) {
  if (!onEdit || !follow?.editable.has(storyId)) return null;
  return <button type="button" onClick={() => onEdit(storyId)}
    aria-label={label + ' · ' + follow.segments.get(storyId)?.title}
    className="inline-flex min-h-11 items-center rounded-lg border border-blue-300 bg-white px-2 text-xs font-bold text-blue-800 hover:bg-blue-100 focus-visible:ring-2 sm:pointer-fine:min-h-8">
    {label}
  </button>;
}

export function BulletinAirStrip({ follow, onEdit }: AirProps) {
  if (!follow) return null;
  if (follow.issue) return <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">{follow.issue}</p>;
  if (follow.ended) return <p role="status" className="rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-800">
    انتهى البث · عدد الفقرات التي أُذيعت {follow.aired.size}
  </p>;
  const { current, next } = follow;
  return <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs">
    <div role="status" aria-label="متابعة بث النشرة" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 [overflow-wrap:anywhere]">
      <span><strong className="text-red-700">على الهواء · {follow.position} من {follow.total}</strong> {current?.title}</span>
      <span><strong className="text-blue-800">التالية</strong> {next?.title || 'لا توجد فقرة تالية'}
        {next && follow.aired.has(next.id) && ' · سبق بثها'}
        {follow.nextNeedsApproval && <b className="text-amber-800"> · بانتظار الاعتماد</b>}
      </span>
      <span className="text-slate-600">سبق بثها {follow.aired.size} · قادمة {follow.upcoming.size}</span>
    </div>
    {next && <EditUpcoming follow={follow} storyId={next.id} onEdit={onEdit} label="تعديل التالية" />}
  </div>;
}

export function storyAirLabel(follow: BulletinAirFollow, id: string) {
  if (!follow || follow.issue) return '';
  if (follow.current?.id === id) return 'على الهواء';
  if (follow.next?.id === id) return follow.aired.has(id) ? 'التالية · سبق بثها' : 'التالية';
  if (follow.aired.has(id)) return 'أُذيعت';
  if (follow.upcoming.has(id)) return 'قادمة';
  return follow.segments.has(id) ? 'لم تُذع' : '';
}

export function StoryAirBadge({ follow, storyId, onEdit }: AirProps & { storyId: string }) {
  const label = storyAirLabel(follow, storyId);
  if (!label || !follow) return null;
  const tone = follow.current?.id === storyId ? 'bg-red-700 text-white'
    : follow.next?.id === storyId ? 'bg-blue-800 text-white'
    : follow.upcoming.has(storyId) ? 'bg-blue-100 text-blue-900' : 'bg-slate-100 text-slate-700';
  return <span className="inline-flex flex-wrap items-center gap-1">
    <span className={'rounded-md px-1.5 py-0.5 text-2xs font-bold ' + tone}>{label}</span>
    <EditUpcoming follow={follow} storyId={storyId} onEdit={onEdit} />
  </span>;
}
