import { ArrowLeft, CalendarDays, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { AR, countLabel } from '../../shared/arabicPlural';
import { evaluateBulletinReadiness } from '../../shared/bulletinReadiness';
import { arabicDate, toLocalInputValue } from '../../shared/dates';
import { type ManagerQueueRow, managerQueue } from '../../shared/editorialQueue';
import type { User } from '../../types';

export type WorkspaceDestination = { kind: 'story'; storyId: string } | { kind: 'readiness' };

interface Props {
  currentUser: User;
  onOpen: (id: string, destination?: WorkspaceDestination) => Promise<void>;
  onShowSchedule: () => void;
  onCreate?: () => void;
}

const filters = [
  { id: 'ALL', label: 'الكل', matches: () => true },
  { id: 'APPROVAL', label: 'بانتظار اعتمادي', matches: (row: ManagerQueueRow) => row.waitingApproval },
  { id: 'BLOCKED', label: 'نواقص الجاهزية والعوائق', matches: (row: ManagerQueueRow) => row.blocked },
  { id: 'OVERDUE', label: 'متأخر', matches: (row: ManagerQueueRow) => row.overdue },
  { id: 'UNASSIGNED', label: 'إسناد ناقص', matches: (row: ManagerQueueRow) => row.unassigned },
] as const;

const button = 'inline-flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const secondary = button + ' border border-slate-300 bg-white text-slate-800 hover:bg-slate-50';
const primary = button + ' bg-blue-600 text-white hover:bg-blue-700';
const quiet = button + ' text-blue-700 hover:bg-blue-50 disabled:opacity-50';

function rowAction(row: ManagerQueueRow): { label: string; destination?: WorkspaceDestination } {
  if (row.storyId && row.waitingApproval) return { label: 'فتح للمراجعة', destination: { kind: 'story', storyId: row.storyId } };
  if (row.storyId && row.blocked) return { label: 'عرض النواقص', destination: { kind: 'readiness' } };
  if (row.storyId) return { label: 'فتح القصة', destination: { kind: 'story', storyId: row.storyId } };
  return { label: 'فتح الرانداون' };
}

function WorkTime({ value }: { value: string }) {
  return <time dateTime={value}>{arabicDate(value.slice(0, 10))} <bdi className="font-mono">{value.slice(11, 16)}</bdi></time>;
}

export function ManagerWorkQueue({ currentUser, onOpen, onShowSchedule, onCreate }: Props) {
  const dataVersion = useLiveData(['tasks', 'news', 'media', 'users', 'bulletins', 'bulletinStories'], 60_000);
  const [team, setTeam] = useState(false);
  const [filter, setFilter] = useState<(typeof filters)[number]['id']>('ALL');
  const [opening, setOpening] = useState<string | null>(null);
  const canShowTeam = RbacService.hasPermission(currentUser, 'bulletins.manage');
  const { rows, titles, names } = useMemo(() => {
    const bulletins = apiService.getBulletins();
    const stories = apiService.getBulletinStories();
    const storiesByBulletin = new Map<string, typeof stories>();
    for (const story of stories) {
      const group = storiesByBulletin.get(story.bulletinId);
      if (group) group.push(story);
      else storiesByBulletin.set(story.bulletinId, [story]);
    }
    const news = apiService.getNews();
    const media = apiService.getMedia();
    const now = new Date();
    const readiness = bulletins.flatMap(bulletin =>
      evaluateBulletinReadiness(bulletin, storiesByBulletin.get(bulletin.id) ?? [], news, media, now));
    return {
      rows: managerQueue({ user: currentUser, bulletins, stories, tasks: apiService.getTasks(), readiness,
        now, teamScope: team && canShowTeam, can: permission => RbacService.hasPermission(currentUser, permission) }),
      titles: new Map(bulletins.map(bulletin => [bulletin.id, bulletin.title])),
      names: new Map(apiService.getUsers().map(user => [user.id, user.fullName])),
    };
    // The live data version invalidates the synchronous snapshots read above.
  }, [dataVersion, currentUser, team, canShowTeam]);
  const groups = filters.map(item => ({ ...item, rows: rows.filter(item.matches) }));
  const visible = groups.find(group => group.id === filter)?.rows ?? rows;

  async function open(row: ManagerQueueRow, destination?: WorkspaceDestination) {
    if (opening) return;
    setOpening(row.id);
    try {
      await onOpen(row.bulletinId, destination);
    } finally {
      setOpening(null);
    }
  }

  return (
    <section aria-label="مساحة عمل مدير النشرة" className="min-w-0 space-y-4">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b border-slate-200 pb-4">
        <div className="max-w-prose space-y-1">
          <h2 className="text-lg font-bold text-slate-900">متابعة إعداد النشرات</h2>
          <p className="text-sm leading-relaxed text-slate-700">
            تابع القصص والتكليفات قبل البث. راجع القصص التي تنتظر اعتمادك، وتحقق من نواقص الجاهزية ومهل التسليم.
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap gap-2">
          {onCreate && <button className={primary} type="button" onClick={onCreate}>
            <Plus size={17} aria-hidden="true" /> نشرة جديدة
          </button>}
          <button className={secondary} type="button" onClick={onShowSchedule}>
            <CalendarDays size={16} aria-hidden="true" /> عرض جدول النشرات
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="space-y-3 border-b border-slate-200 bg-slate-50 p-3 sm:px-4">
          {canShowTeam && (
            <div role="group" aria-label="نطاق متابعة النشرات" className="inline-flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
              {[{ label: 'عملي', team: false }, { label: 'عمل الفريق', team: true }].map(scope => (
                <button key={scope.label} type="button" aria-pressed={team === scope.team}
                  onClick={() => setTeam(scope.team)}
                  className={button + (team === scope.team ? ' bg-white text-blue-800' : ' text-slate-700 hover:bg-white')}>
                  {scope.label}
                </button>
              ))}
            </div>
          )}
          <div role="group" aria-label="تصفية أعمال النشرات" className="flex flex-wrap gap-1.5">
            {groups.map(group => (
              <button key={group.id} type="button" aria-pressed={filter === group.id} onClick={() => setFilter(group.id)}
                className={button + (filter === group.id
                  ? ' border border-blue-300 bg-blue-50 text-blue-800'
                  : ' border border-slate-300 bg-white text-slate-700 hover:bg-slate-100')}>
                {group.label} <span className="font-mono text-2xs">{group.rows.length}</span>
              </button>
            ))}
          </div>
          <p role="status" className="text-xs text-slate-700">{countLabel(visible.length, { ...AR.item, zero: 'لا مواد مطابقة' })}</p>
        </div>

        {visible.length ? (
          <ul className="divide-y divide-slate-200">
            {visible.map(row => {
              const action = rowAction(row);
              const due = row.dueDate ? toLocalInputValue(row.dueDate) : '';
              const owner = row.assigneeId ? names.get(row.assigneeId) : undefined;
              return (
                <li key={row.id} className="grid min-w-0 gap-y-2 px-3 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-x-5 sm:px-4">
                  <div className="min-w-0 space-y-1">
                    <h3 className="break-words text-sm font-bold text-slate-900">{row.title}</h3>
                    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-slate-700">
                      <span className="break-words">{titles.get(row.bulletinId)}</span>
                      <span>البث <WorkTime value={row.airAt} /></span>
                    </p>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-700">
                      <span className="break-words">{row.action}{owner && ' · ' + owner}</span>
                      {due && <span>التسليم <WorkTime value={due} /></span>}
                      {row.blocked && <span className="rounded bg-rose-50 px-1.5 text-rose-800">{row.storyId ? 'نواقص الجاهزية' : 'تكليف متوقف'}</span>}
                      {row.overdue && <span className="rounded bg-amber-50 px-1.5 text-amber-800">متأخر</span>}
                      {row.unassigned && <span className="rounded bg-slate-100 px-1.5 text-slate-800">إسناد ناقص</span>}
                    </div>
                  </div>
                  <button type="button" disabled={opening !== null} className={quiet + ' justify-self-start'}
                    aria-label={action.label + ': ' + row.title} onClick={() => void open(row, action.destination)}>
                    {opening === row.id ? 'جارٍ الفتح…' : action.label} <ArrowLeft size={16} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="space-y-2 px-4 py-7">
            <h3 className="text-sm font-bold text-slate-900">{filter === 'ALL' ? 'لا أعمال في هذا النطاق' : 'لا أعمال تطابق التصفية'}</h3>
            <p className="text-sm text-slate-700">
              {filter === 'ALL' ? 'ستظهر هنا القصص والتكليفات عندما تصبح متاحة ضمن نطاق متابعتك.' : 'يمكنك عرض جميع الأعمال في النطاق الحالي.'}
            </p>
            {filter !== 'ALL' && <button type="button" className={quiet} onClick={() => setFilter('ALL')}>عرض كل الأعمال</button>}
          </div>
        )}
      </div>
    </section>
  );
}
