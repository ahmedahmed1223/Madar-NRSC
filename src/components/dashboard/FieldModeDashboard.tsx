import { useState } from 'react';
import { CalendarClock, CheckSquare, CloudUpload, Radio, Smartphone, Zap } from 'lucide-react';
import { useUiStyle } from '../../hooks/useUiStyle';
import { stationWorkDay, stationWorkTime } from '../../shared/myWork';
import { NEWS_STATUS_LABELS } from '../../shared/newsWorkflow';
import { TASK_STATUS_LABELS, EPISODE_STATUS_LABELS } from '../../shared/labels';
import type { Bulletin } from '../../shared/bulletins';
import type { BreakingNews, EditorialTask, Episode, NewsItem } from '../../types';

interface Props {
  scope: string;
  today: string;
  zone?: string;
  tasks?: EditorialTask[];
  breaking?: BreakingNews[];
  reports?: NewsItem[];
  bulletins?: Bulletin[];
  episodes?: Episode[];
  report: boolean;
  upload: boolean;
  navigate: (path: string) => void;
  openEpisode?: (id: string) => void;
}

type Item = { key: string; title: string; detail: string; open: () => void };

/** Uses the dashboard's already scoped lists. Only the presentation preference persists. */
export function FieldModeDashboard(props: Props) {
  const { isMidone } = useUiStyle();
  const key = 'madar-field-mode:' + props.scope;
  const [active, setActive] = useState(() => {
    try { return localStorage.getItem(key) === 'on'; } catch { return false; }
  });
  const [selected, select] = useState('');
  const { report, upload, navigate, zone, today } = props;
  if (!report && !upload) return null;
  const groups: { id: string; label: string; icon: typeof Zap; items: Item[] }[] = [];
  if (active) {
    const clock = (iso?: string) => {
      if (!iso || !Number.isFinite(Date.parse(iso))) return '';
      const date = new Date(iso);
      const day = stationWorkDay(date, zone);
      return (day === today ? '' : day + ' ') + stationWorkTime(date, zone);
    };
    if (props.tasks) groups.push({ id: 'urgent', label: 'مهامي العاجلة', icon: CheckSquare,
      items: props.tasks.filter(t => ['URGENT', 'CRITICAL', 'BREAKING'].includes(t.priority))
        .sort((a, b) => (a.dueDate || '~').localeCompare(b.dueDate || '~'))
        .map(t => ({ key: t.id, title: t.title, detail: [TASK_STATUS_LABELS[t.status], clock(t.dueDate)].filter(Boolean).join(' · '),
          open: () => navigate('/tasks/' + encodeURIComponent(t.id)) })) });
    if (props.breaking || props.reports) {
      const todayOnly = (at: string) => Number.isFinite(Date.parse(at)) && stationWorkDay(new Date(at), zone) === today;
      const published = (props.breaking ?? []).filter(b => todayOnly(b.startedAt));
      const rows = [
        ...published.map(b => ({ key: 'live:' + b.id, title: b.title, detail: 'شريط مدار · ' + clock(b.startedAt),
          at: b.startedAt, open: () => navigate('/breaking') })),
        ...(props.reports ?? []).filter(n => !n.deletedAt && (n.isBreaking || n.breakingRequest) && todayOnly(n.createdAt)
          && !published.some(b => b.newsId === n.id)).map(n => ({ key: 'field:' + n.id, title: n.title,
          detail: NEWS_STATUS_LABELS[n.status] + ' · ' + clock(n.createdAt), at: n.createdAt,
          open: () => navigate('/news/' + encodeURIComponent(n.id)) })),
      ];
      groups.push({ id: 'news', label: 'عواجل اليوم', icon: Radio, items: rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) });
    }
    if (props.bulletins || props.episodes) groups.push({ id: 'air', label: 'مواعيد البث', icon: CalendarClock,
      items: [
        ...(props.bulletins ?? []).map(b => ({ key: 'bulletin:' + b.id, title: b.title, start: b.startTime,
          detail: b.startTime + ' · نشرة · ' + (b.status === 'ON_AIR' ? 'على الهواء' : b.status === 'DONE' ? 'أُذيعت' : 'قيد الإعداد'),
          open: () => navigate('/bulletins/' + encodeURIComponent(b.id)) })),
        ...(props.episodes ?? []).filter(e => !e.deletedAt).map(e => ({ key: 'episode:' + e.id, title: e.title, start: e.startTime,
          detail: [e.startTime, 'حلقة', EPISODE_STATUS_LABELS[e.status]].filter(Boolean).join(' · '),
          open: () => props.openEpisode ? props.openEpisode(e.id) : navigate('/episodes') })),
      ].sort((a, b) => (a.start || '').localeCompare(b.start || '')) });
  }
  const current = groups.find(g => g.id === selected);
  const action = isMidone
    ? 'flex min-h-16 min-w-0 items-center justify-center gap-2 rounded-xl border border-slate-200 border-s-4 border-s-blue-600 bg-white px-2 text-sm font-bold text-slate-800 shadow-2xs aria-expanded:border-blue-400 aria-expanded:bg-blue-50 aria-expanded:text-blue-900'
    : 'flex min-h-16 min-w-0 items-center justify-center gap-2 rounded-xl border border-slate-200 px-2 text-sm font-bold text-slate-800 aria-expanded:border-blue-300 aria-expanded:bg-blue-50 aria-expanded:text-blue-800';
  return <section aria-label="الميدان السريع" className="sm:hidden" data-field-active={active}>
    <button type="button" aria-pressed={active} onClick={() => {
      try { localStorage.setItem(key, active ? 'off' : 'on'); } catch { /* session only */ }
      select('');
      setActive(!active);
    }} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-bold text-blue-800 aria-pressed:bg-blue-50">
      <Smartphone size={18} aria-hidden="true" />الميدان السريع
      {active && <span className="font-normal text-slate-700">· العودة للرئيسية</span>}
    </button>
    {active && <>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {groups.map(({ id, label, icon: Icon, items }) => <button type="button" className={action} key={id}
          aria-expanded={id === selected} onClick={() => select(id === selected ? '' : id)}>
          <Icon size={18} className="shrink-0" aria-hidden="true" />{label} <span className="tabular-nums">{items.length}</span>
        </button>)}
        <button type="button" onClick={() => navigate(report ? '/news/new?breaking=1' : '/media/field-uploads')}
          className={isMidone
            ? 'flex min-h-16 items-center justify-center gap-2 rounded-xl bg-blue-600 px-2 text-sm font-bold text-white shadow-2xs hover:bg-blue-700'
            : 'flex min-h-16 items-center justify-center gap-2 rounded-xl bg-blue-700 px-2 text-sm font-bold text-white'}>
          {report ? <><Zap size={18} aria-hidden="true" />خبر سريع</> : <><CloudUpload size={18} aria-hidden="true" />رفع ميداني</>}
        </button>
      </div>
      {current && <section className="mt-4 space-y-2" aria-label={current.label}>
        <h2 className="text-sm font-bold">{current.label}</h2>
        {!current.items.length && <p role="status" className="text-sm text-slate-600">لا توجد عناصر لعرضها الآن.</p>}
        {current.items.map(item => <button type="button" key={item.key} onClick={item.open}
          className={isMidone
            ? 'block min-h-11 w-full space-y-1 rounded-xl border border-slate-200 border-s-4 border-s-blue-600 bg-white p-3 text-start shadow-2xs'
            : 'block min-h-11 w-full space-y-1 rounded-xl border border-slate-200 bg-white p-3 text-start'}>
          <bdi className="block wrap-anywhere text-sm font-bold">{item.title}</bdi>
          <span className="block text-xs tabular-nums text-slate-600">{item.detail}</span>
        </button>)}
      </section>}
    </>}
  </section>;
}
