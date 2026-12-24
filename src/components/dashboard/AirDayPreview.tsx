import { Radio } from 'lucide-react';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { AR, countLabel } from '../../shared/arabicPlural';
import type { Bulletin } from '../../shared/bulletins';
import { evaluateBulletinReadiness } from '../../shared/bulletinReadiness';
import type { BreakingNews } from '../../types';

export function AirDayPreview({ bulletins, breaking, onOpen, onNavigate }: {
  bulletins?: Bulletin[]; breaking?: BreakingNews[]; onOpen?: (id: string) => void; onNavigate: (view: string) => void;
}) {
  useLiveData(['bulletinStories', 'onAir', 'media', 'news']);
  const stories = bulletins?.length ? apiService.getBulletinStories() : [];
  const media = bulletins?.length ? apiService.getMedia() : [];
  const news = bulletins?.length ? apiService.getNews() : [];
  const zone = apiService.getSettings().defaultTimezone;
  const upcoming = bulletins?.filter(item => item.status !== 'DONE')
    .sort((a, b) => Number(b.status === 'ON_AIR') - Number(a.status === 'ON_AIR') || a.startTime.localeCompare(b.startTime));
  return <>
    {upcoming && <section aria-label="نشرات اليوم" className="midone-panel midone-dashboard-air-preview rounded-xl border border-slate-200 bg-white px-4 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-bold text-slate-900"><Radio aria-hidden className="size-4 text-blue-700" />نشرات اليوم</h2>
        <button type="button" onClick={() => onNavigate('bulletins')} className="min-h-11 text-xs font-bold text-blue-700 hover:underline">كل النشرات</button>
      </div>
      {!upcoming.length && <p className="pb-3 text-sm text-slate-600">لا نشرات متبقية اليوم.</p>}
      {upcoming.slice(0, 5).map(item => {
        const blockers = evaluateBulletinReadiness(item, stories.filter(story => story.bulletinId === item.id), news, media, new Date(), zone)
          .filter(issue => issue.severity === 'blocker').length;
        return <button type="button" key={item.id} onClick={() => onOpen ? onOpen(item.id) : onNavigate('bulletins')}
          className="midone-dashboard-air-row flex min-h-12 w-full flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-200 py-2 text-start text-sm hover:bg-slate-50">
          <bdi dir="ltr" className="font-mono tabular-nums">{item.startTime}</bdi>
          <strong className="min-w-0 flex-1 wrap-anywhere">{item.title}</strong>
          {item.status === 'ON_AIR' && <span className="text-xs font-bold text-red-700">على الهواء</span>}
          <span className={'text-xs font-bold ' + (blockers ? 'text-amber-800' : 'text-emerald-800')}>
            {blockers ? countLabel(blockers, AR.blocker) : 'بلا موانع'}
          </span>
        </button>;
      })}
    </section>}
    {breaking && <section aria-label="العواجل النشطة" className="midone-panel midone-dashboard-air-preview rounded-xl border border-slate-200 bg-white px-4 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold text-slate-900">العواجل النشطة</h2>
        <button type="button" onClick={() => onNavigate('breaking')} className="min-h-11 text-xs font-bold text-blue-700 hover:underline">فتح العواجل</button>
      </div>
      {!breaking.length ? <p className="pb-3 text-sm text-slate-600">لا عواجل نشطة الآن.</p> :
        <ul className="divide-y divide-slate-200">{breaking.slice(0, 5).map(item =>
          <li className="py-2 text-sm font-semibold text-slate-900 wrap-anywhere" key={item.id}>{item.title}</li>)}</ul>}
    </section>}
  </>;
}
