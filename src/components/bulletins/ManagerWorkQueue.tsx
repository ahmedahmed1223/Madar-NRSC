import { ArrowLeft, CalendarDays, Plus, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { AR, countLabel } from '../../shared/arabicPlural';
import { evaluateBulletinReadiness } from '../../shared/bulletinReadiness';
import { matchesQuery } from '../../shared/search';
import { stationWall } from '../../shared/stationTime';
import { arabicDate, stationTimeZone, toLocalInputValue } from '../../shared/dates';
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
  const dataVersion = useLiveData(['tasks', 'news', 'media', 'users', 'bulletins', 'bulletinStories', 'settings'], 60_000);
  const [team, setTeam] = useState(false);
  const [query, setQuery] = useState('');
  const [bulletinId, setBulletinId] = useState('');
  const [filter, setFilter] = useState<(typeof filters)[number]['id']>('ALL');
  const [opening, setOpening] = useState<string | null>(null);
  const canShowTeam = RbacService.hasPermission(currentUser, 'bulletins.manage');
  const zone = stationTimeZone(apiService.getSettings().defaultTimezone);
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
      evaluateBulletinReadiness(bulletin, storiesByBulletin.get(bulletin.id) ?? [], news, media, now, zone));
    return {
      rows: managerQueue({ user: currentUser, bulletins, stories, tasks: apiService.getTasks(), readiness,
        now, teamScope: team && canShowTeam, can: permission => RbacService.hasPermission(currentUser, permission) }),
      titles: new Map(bulletins.map(bulletin => [bulletin.id, bulletin.title])),
      names: new Map(apiService.getUsers().map(user => [user.id, user.fullName])),
    };
    // The live data version invalidates the synchronous snapshots read above.
  }, [dataVersion, currentUser, team, canShowTeam, zone]);
  const choices = [...new Set(rows.map(row => row.bulletinId))];
  const currentBulletin = choices.includes(bulletinId) ? bulletinId : '';
  const matches = rows.filter(row => (!currentBulletin || currentBulletin === row.bulletinId) &&
    matchesQuery(query, row.title, titles.get(row.bulletinId), row.action, names.get(row.assigneeId || '')));
  const groups = filters.map(item => ({ ...item, rows: matches.filter(item.matches) }));
  const visible = groups.find(group => group.id === filter)?.rows ?? matches;
  const lanes = filter !== 'ALL' ? [{ title: '', items: visible }] : [
    { title: 'بانتظار قرارك', items: visible.filter(row => row.waitingApproval) },
    { title: 'تحتاج متابعة', items: visible.filter(row => !row.waitingApproval && (row.blocked || row.overdue || row.unassigned)) },
    { title: 'أعمال النشرات', items: visible.filter(row => !row.waitingApproval && !row.blocked && !row.overdue && !row.unassigned) },
  ];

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
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <label className="relative min-w-0 flex-1 sm:min-w-56">
              <span className="sr-only">بحث في مساحة عمل النشرات</span>
              <Search size={16} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-slate-500" aria-hidden />
              <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="بحث في القصص والتكليفات"
                className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white ps-9 pe-3 text-sm text-slate-900" />
            </label>
            {choices.length > 1 && <label className="min-w-0 grow sm:grow-0">
              <span className="sr-only">تصفية مساحة العمل حسب النشرة</span>
              <select className="min-h-11 w-full min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                value={currentBulletin} onChange={event => setBulletinId(event.target.value)}>
                <option value="">كل النشرات</option>
                {choices.map(id => <option key={id} value={id}>{titles.get(id)}</option>)}
              </select>
            </label>}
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
          </div>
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
          lanes.filter(lane => lane.items.length > 0).map(lane => (
          <div key={lane.title || filter} className="border-b border-slate-200 last:border-0">
            {lane.title && <h3 className="bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 sm:px-4">{lane.title}</h3>}
          <ul className="divide-y divide-slate-200">
            {lane.items.map(row => {
              const action = rowAction(row);
              const wall = row.dueDate && zone ? stationWall(Date.parse(row.dueDate), zone) : undefined;
              const due = wall ? wall.date + 'T' + wall.clock : row.dueDate ? toLocalInputValue(row.dueDate) : '';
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
                  <button type="button" disabled={opening !== null} className={secondary + ' justify-self-start sm:justify-self-end'}
                    aria-label={action.label + ': ' + row.title} onClick={() => void open(row, action.destination)}>
                    {opening === row.id ? 'جارٍ الفتح…' : action.label} <ArrowLeft size={16} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
          </div>))
        ) : (
          <div className="space-y-2 px-4 py-7">
            <h3 className="text-sm font-bold text-slate-900">{filter === 'ALL' && !query && !currentBulletin ? 'لا أعمال في هذا النطاق' : 'لا أعمال تطابق التصفية'}</h3>
            <p className="text-sm text-slate-700">
              {filter === 'ALL' && !query && !currentBulletin ? 'ستظهر هنا القصص والتكليفات عندما تصبح متاحة ضمن نطاق متابعتك.' : 'يمكنك عرض جميع الأعمال في النطاق الحالي.'}
            </p>
            {(filter !== 'ALL' || query || currentBulletin) && <button type="button" className={quiet}
              onClick={() => { setFilter('ALL'); setQuery(''); setBulletinId(''); }}>مسح الفلاتر</button>}
          </div>
        )}
      </div>
    </section>
  );
}
