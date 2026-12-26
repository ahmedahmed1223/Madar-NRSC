import { useState } from 'react';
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

export function GraphicsControlWorkspace({ user }: { user: User }) {
  useLiveData(['bulletins', 'bulletinStories', 'roles', 'settings', 'users']);
  if (!canOpenGraphicsControl(user) || !user.stationId) {
    return <p dir="rtl" role="status">كنترول الجرافيك غير متاح ضمن صلاحياتك أو محطتك الحالية.</p>;
  }
  const scope = JSON.stringify([user.id, user.stationId, user.departmentId]);
  return <StationRundown key={scope} scope={scope} station={user.stationId} user={user} />;
}

function StationRundown({ station, scope, user }: { station: string; scope: string; user: User }) {
  const [id, setId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const bulletins = apiService.getBulletins().filter(b => (b.stationId ?? b.ownerStationId) === station &&
    (b.ownerStationId == null || b.ownerStationId === station))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || (b.startTime ?? '').localeCompare(a.startTime ?? ''));
  const bulletin = bulletins.find(b => b.id === id);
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
  const button = 'min-h-11 rounded-lg border border-slate-300 px-3 font-bold text-blue-800 dark:border-slate-600 dark:text-blue-300';
  return <section dir="rtl" aria-label="كنترول جرافيك مدار" className="min-w-0 space-y-4 text-start text-sm text-slate-800 dark:text-slate-100">
    <header>
      <h1 className="text-lg font-bold">كنترول النشرات</h1>
      <p className="mt-1 text-slate-600 dark:text-slate-300">اختر نشرة لتنزيل المشغّل ومراجعة ترتيب الجرافيك وتسليمه للبروفة. لا يبدأ البث من هذه الصفحة.</p>
    </header>
    <div className="flex flex-wrap items-end gap-3">
      <label className="min-w-0 grow basis-64 font-bold">نشرات المحطة
        <select value={bulletin?.id ?? ''} disabled={loading} onChange={e => void load(e.target.value)}
          className="mt-1 block min-h-11 w-full truncate rounded-lg border border-slate-300 bg-white px-2 dark:border-slate-600 dark:bg-slate-900">
          <option value="">{bulletins.length ? 'اختر نشرة لمراجعة الجرافيك المعتمد' : 'لا توجد نشرات متاحة'}</option>
          {bulletins.map(b => <option key={b.id} value={b.id}>{b.title} · {b.date} · {b.startTime} · {BULLETIN_STATUSES.find(s => s.id === b.status)?.name}</option>)}
        </select>
      </label>
      {dataStore.collectionHasMore('bulletins') && <button type="button" disabled={loading} className={button}
        onClick={() => void load()}>تحميل المزيد من النشرات</button>}
    </div>
    {loading && <p role="status">جارٍ تحميل بيانات النشرات…</p>}
    {error && <p role="alert" className="text-rose-700 dark:text-rose-300">{error}</p>}
    {bulletin && !ready && !loading && <button type="button" className={button} onClick={() => void load(id)}>إعادة تحميل النشرة</button>}
    <GraphicsControlDevices user={user} bulletin={ready ? bulletin : undefined} stories={stories} />
    {bulletin && ready && <div key={id} className="min-w-0 space-y-3">
      <OgrafControlDownloads bulletin={bulletin} stories={stories} />
      <OgrafReadinessPanel bulletin={bulletin} stories={stories} {...names} />
      {!!approved.length && <ol aria-label="القصص المعتمدة بجرافيك ظاهر" className="divide-y divide-slate-200 dark:divide-slate-700">
        {approved.map((story, index) => <li key={story.id}>
          <details className="py-2" onToggle={event => { if (event.currentTarget.open) names.loadNames(); }}>
            <summary className="cursor-pointer py-2 font-bold [overflow-wrap:anywhere]">{index + 1} · <bdi>{story.slug}</bdi></summary>
            <OgrafCueList cues={storyCues(story).filter(cue => !cue.hidden)} names={names.names} previewScope={names.previewScope}
              duration={story.clipSeconds || story.manualSeconds} />
          </details>
        </li>)}
      </ol>}
    </div>}
  </section>;
}
