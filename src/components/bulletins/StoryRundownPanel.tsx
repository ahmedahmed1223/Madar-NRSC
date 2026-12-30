import { useEffect, useRef } from 'react';
import { ListOrdered } from 'lucide-react';
import { StoryAirBadge, storyAirLabel, type BulletinAirFollow } from './BulletinAirStrip';
import { airStories, bulletinStoryPresentation, mmss, storyStatusName, type BulletinStory, type BulletinTypeSettings, type bulletinTiming } from '../../shared/bulletins';

export interface StoryRundownContext {
  stories: BulletinStory[];
  follow?: BulletinAirFollow;
  /** Only the explicit pre-air shortcut pins an editing session. */
  upcomingAirStartedAt?: string;
  timing: ReturnType<typeof bulletinTiming>;
  onSelect: (story: BulletinStory) => void;
  presenterPace: (name: string) => number | undefined;
}

interface Props {
  rundown: StoryRundownContext;
  currentId: string;
  settings: BulletinTypeSettings;
  draftSeconds: number;
  disabled: boolean;
  assistantOpen: boolean;
  onSelect: (story: BulletinStory) => void;
}

/** Only the active rundown contributes to air time, even when reviewing a floated story. */
export function StoryRundownPanel({ rundown, currentId, settings, draftSeconds, disabled, assistantOpen, onSelect }: Props) {
  const { timing, stories } = rundown;
  const active = airStories(stories);
  const current = timing.rows.get(currentId);
  const total = timing.total + (current ? draftSeconds - current.duration : 0);
  const remaining = timing.planned - total;
  const approved = active.filter(row => row.status === 'APPROVED').length;
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = viewport.current;
    const item = host?.querySelector('button[aria-current=true]');
    if (!host || !item) return;
    const box = host.getBoundingClientRect();
    const target = item.getBoundingClientRect();
    if (target.top < box.top + 42 || target.bottom > box.bottom) {
      host.scrollTop += target.top - box.top - box.height / 2;
    }
  }, [currentId]);

  return <aside className={'min-w-0 self-start overflow-hidden rounded-xl border border-slate-200 top-[var(--workspace-toolbar-height,0px)] ' +
    (assistantOpen ? 'lg:@[38rem]:@max-[65rem]:col-span-2 lg:@[65rem]:sticky' : '@[46rem]:sticky')} aria-label="قصص النشرة">
    <header className="space-y-2 bg-slate-50 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-900"><ListOrdered size={16} aria-hidden />جدول النشرة</h2>
        <span className="text-slate-700">معتمد {approved} من {active.length}</span>
      </div>
      <div className="flex flex-wrap justify-between gap-2 tabular-nums">
        <span>المدة <bdi dir="ltr">{mmss(total)} / {mmss(timing.planned)}</bdi></span>
        <strong className={remaining < 0 ? 'text-rose-700' : 'text-emerald-700'}>
          {remaining < 0 ? 'تجاوز' : 'المتبقي'} <bdi dir="ltr">{mmss(Math.abs(remaining))}</bdi>
        </strong>
      </div>
      {!current && <p>هذه القصة خارج توقيت البث.</p>}
      {current && draftSeconds !== current.duration && <p>المدة تقديرية وتشمل تعديلك غير المحفوظ.</p>}
      <select aria-label="انتقل إلى قصة" className={'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-base ' + (assistantOpen ? 'lg:@[65rem]:hidden' : '@[46rem]:hidden')}
        disabled={disabled} value={currentId} onChange={event => {
          const next = active.find(row => row.id === event.target.value);
          if (next) onSelect(next);
        }}>
        {!current && <option value={currentId}>قصة خارج التوقيت</option>}
        {active.map((row, index) => <option key={row.id} value={row.id}>{index + 1}. {
          [row.slug, storyStatusName(row.status), storyAirLabel(rundown.follow, row.id)].filter(Boolean).join(' · ')
        }</option>)}
      </select>
    </header>
    <div className={'hidden max-h-[60dvh] overflow-y-auto overscroll-contain ' + (assistantOpen ? 'lg:@[65rem]:block' : '@[46rem]:block')} ref={viewport}>
      <table data-story-navigation className="w-full table-fixed text-start text-xs" aria-label="التنقل بين قصص النشرة">
        <thead className="sticky top-0 bg-slate-100 text-slate-700">
          <tr><th className="p-2 text-start">القصة والمحرر</th><th className="w-14">المدة</th><th className="w-20">الحالة</th></tr>
        </thead>
        <tbody>{active.map((row, index) => {
          const selected = row.id === currentId;
          const kind = bulletinStoryPresentation(row, settings);
          return <tr key={row.id} className={'border-t border-slate-200 ' + (selected ? 'bg-blue-50' : 'hover:bg-slate-50')}>
            <td className={'border-s-[3px] p-0 ' + (selected ? 'border-blue-700' : 'border-transparent')}>
              <button type="button" disabled={disabled} aria-current={selected} onClick={() => { if (!selected) onSelect(row); }}
                className="block min-h-11 w-full p-2 text-start focus-visible:outline-offset-[-3px] [overflow-wrap:anywhere]">
                <b className="block leading-5">{index + 1}. {row.slug}</b>
                <StoryAirBadge follow={rundown.follow} storyId={row.id} />
                <span className="text-slate-600"><bdi>{kind.code || kind.name}</bdi>{row.writerName && ' · ' + row.writerName}</span>
              </button>
            </td>
            <td className="text-center tabular-nums" dir="ltr">{mmss(selected ? draftSeconds : timing.rows.get(row.id)?.duration ?? 0)}</td>
            <td className={'text-center ' + (row.status === 'APPROVED' ? 'text-emerald-700' : row.status === 'READY' ? 'text-amber-800' : 'text-slate-700')}>{storyStatusName(row.status)}</td>
          </tr>;
        })}</tbody>
      </table>
      {!active.length && <p className="p-3 text-sm text-slate-600">لا توجد قصص في توقيت البث.</p>}
    </div>
  </aside>;
}
