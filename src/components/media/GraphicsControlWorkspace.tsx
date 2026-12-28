import { useId, useState } from 'react';
import { ListVideo, MonitorPlay, RefreshCw, TvMinimal } from 'lucide-react';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { BULLETIN_STATUSES } from '../../shared/bulletins';
import type { User } from '../../types';
import { OgrafControlDownloads } from '../bulletins/OgrafControlDownloads';
import { OgrafReadinessPanel } from '../bulletins/OgrafReadinessPanel';
import { OgrafCueList, useOgrafNames } from '../bulletins/OgrafRundownSummary';
import { selectOgrafStories, storyCues } from '../bulletins/ografRundownReadiness';
import { canOpenGraphicsControl } from './graphicsStudioNavigation';
import { GraphicsControlDevices } from './GraphicsControlDevices';
import { canManageGraphicsDevices } from '../../services/graphicsControlDevices';
import { Badge } from '../common/Badge';
import { action, control, surface } from '../monitorRoom/styles';

export function GraphicsControlWorkspace({ user }: { user: User }) {
  useLiveData(['bulletins', 'bulletinStories', 'roles', 'settings', 'users']);
  if (!canOpenGraphicsControl(user) || !user.stationId) {
    return <p dir="rtl" role="status">كنترول الجرافيك غير متاح ضمن صلاحياتك أو محطتك الحالية.</p>;
  }
  const scope = JSON.stringify([user.id, user.stationId, user.departmentId]);
  return <StationRundown key={scope} scope={scope} station={user.stationId} user={user} />;
}

function StationRundown({ station, scope, user }: { station: string; scope: string; user: User }) {
  const selectorId = useId();
  const [id, setId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const bulletins = apiService.getBulletins().filter(b => (b.stationId ?? b.ownerStationId) === station &&
    (b.ownerStationId == null || b.ownerStationId === station))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || (b.startTime ?? '').localeCompare(a.startTime ?? ''));
  const bulletin = bulletins.find(b => b.id === id);
  const status = BULLETIN_STATUSES.find(s => s.id === bulletin?.status)?.name;
  const ready = bulletin && dataStore.collectionContextComplete('bulletins', id);
  const stories = ready ? apiService.getBulletinStories(id) : [];
  const approved = ready ? selectOgrafStories(bulletin, stories) : [];
  const names = useOgrafNames(ready ? JSON.stringify([scope, id]) : undefined);
  const load = async (next?: string) => {
    setError('');
    if (next !== undefined) setId(next);
    if (next === '' || (next && dataStore.collectionContextComplete('bulletins', next))) return;
    setLoading(true);
    try {
      if (next) await dataStore.loadCollectionContext('bulletins', next);
      else await dataStore.loadMoreCollection('bulletins');
    } catch { setError('تعذّر تحميل النشرات. تحقّق من الاتصال وصلاحية الوصول.'); }
    finally { setLoading(false); }
  };
  const devices = canManageGraphicsDevices(user);
  const panel = surface + ' midone-work-surface min-w-0 space-y-3 p-3 sm:p-4';
  return <section dir="rtl" aria-label="كنترول جرافيك مدار" className="@container/desk min-w-0 space-y-3 text-start text-sm text-slate-900">
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <h1 className="flex items-center gap-2 text-xl font-bold sm:text-2xl">
        <MonitorPlay aria-hidden size={22} className="text-blue-700" />كنترول النشرات
      </h1>
      <Badge variant="primary">معاينة محلية خارج الهواء</Badge>
      <p className="text-xs leading-5 text-slate-600">راجع الجرافيك وسلّمه للمشغّل. لا يبدأ البث من هذه الصفحة.</p>
    </header>
    <div className={'grid min-w-0 grid-cols-1 items-start gap-3 ' + (devices ? '@min-[56rem]/desk:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]' : '')}>
      <div className="min-w-0 space-y-3">
        <div className={panel}>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 grow basis-64">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={selectorId} className="flex items-center gap-2 text-base font-bold">
                  <TvMinimal aria-hidden size={18} className="text-blue-700" />نشرات المحطة
                </label>
                {bulletin && <span id={selectorId + '-status'} className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                  <bdi dir="ltr" className="tabular-nums">{[bulletin.date, bulletin.startTime].filter(Boolean).join(' · ')}</bdi>
                  {status && <Badge>{status}</Badge>}
                </span>}
              </div>
              <select id={selectorId} aria-describedby={bulletin ? selectorId + '-status' : undefined} value={bulletin?.id ?? ''} disabled={loading} onChange={e => void load(e.target.value)}
                className={control + ' block truncate font-medium'}>
                <option value="">{bulletins.length ? 'اختر نشرة لمراجعة الجرافيك المعتمد' : 'لا توجد نشرات متاحة'}</option>
                {bulletins.map(b => <option key={b.id} value={b.id}>
                  {b.id === id ? b.title : [b.title, b.date, b.startTime, BULLETIN_STATUSES.find(s => s.id === b.status)?.name].filter(Boolean).join(' · ')}
                </option>)}
              </select>
            </div>
            {dataStore.collectionHasMore('bulletins') && <button type="button" disabled={loading} className={action}
              onClick={() => void load()}>تحميل المزيد من النشرات</button>}
          </div>
          {loading && <p role="status">جارٍ تحميل بيانات النشرات…</p>}
          {error && <p role="alert" className="text-red-700">{error}</p>}
          {bulletin && !ready && !loading && <button type="button" className={action} onClick={() => void load(id)}>
            <RefreshCw aria-hidden size={16} />إعادة تحميل النشرة
          </button>}
          {!bulletin && !error && !loading && <p className="text-sm leading-6 text-slate-600">
            {bulletins.length ? 'بعد اختيار النشرة يمكنك معاينة القصص المعتمدة وتنزيل ملف الكنترول وبرنامج ويندوز.' : 'تظهر هنا نشرات محطتك التي تملك صلاحية عرضها.'}
          </p>}
        </div>
        {bulletin && ready && <div key={id} className="min-w-0 space-y-3">
          <div className={panel}>
            <h2 className="flex items-center gap-2 text-base font-bold">
              <ListVideo aria-hidden size={18} className="text-blue-700" />ترتيب الجرافيك
            </h2>
            <OgrafReadinessPanel bulletin={bulletin} stories={stories} {...names} />
            {!!approved.length && <ol aria-label="القصص المعتمدة بجرافيك ظاهر" className="divide-y divide-slate-200 border-t border-slate-200">
              {approved.map((story, index) => {
                const cues = storyCues(story).filter(cue => !cue.hidden);
                return <li key={story.id}>
                  <details onToggle={event => { if (event.currentTarget.open) names.loadNames(); }}>
                    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-1 py-2 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-500 [&::-webkit-details-marker]:hidden">
                      <span className="min-w-7 shrink-0 rounded-md bg-slate-100 px-1 py-1 text-center text-xs font-bold tabular-nums text-slate-700">{index + 1}</span>
                      <bdi className="min-w-0 grow font-bold [overflow-wrap:anywhere]">{story.slug}</bdi>
                      <Badge variant="primary" className="shrink-0">الظهورات {cues.length}</Badge>
                    </summary>
                    <div className="rounded-lg bg-slate-50 p-2 leading-6">
                      <OgrafCueList cues={cues} names={names.names} previewScope={names.previewScope} duration={story.clipSeconds || story.manualSeconds} />
                    </div>
                  </details>
                </li>;
              })}
            </ol>}
          </div>
          <OgrafControlDownloads bulletin={bulletin} stories={stories} workspace />
        </div>}
      </div>
      <GraphicsControlDevices user={user} bulletin={ready ? bulletin : undefined} stories={stories} />
    </div>
  </section>;
}
