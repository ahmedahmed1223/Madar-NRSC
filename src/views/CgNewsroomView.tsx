import { useState, type ReactNode } from 'react';
import { FilterTabs } from '../components/common/FilterTabs';
import { type CgConnection, type CgIndex, type CgModule, cgModules, useCgQuery } from '../components/cg/cgApi';
import { CgError, cgButton, cgInput, cgPanel, cgRow } from '../components/cg/CgControls';
import { CgUrgents } from '../components/cg/CgUrgents';
import { CgBulletins } from '../components/cg/CgBulletins';
import { CgTicker } from '../components/cg/CgTicker';
import { navigateTo } from '../services/uiEvents';
import { CgBroadcastCaptureLink } from '../components/cg/CgScreenCapture';

type Tab = CgModule | 'local';

export function CgNewsroomView({ legacy }: { legacy?: ReactNode }) {
  const index = useCgQuery<CgIndex>('/api/v1/cg');
  const [stationId, setStationId] = useState('');
  const [section, setSection] = useState<Tab>('urgent');
  const [connection, setConnection] = useState<CgConnection>();
  const station = index.data?.stations.find(item => item.id === stationId && item.configured)
    ?? index.data?.stations.find(item => item.configured);
  if (!station) return <section className="space-y-4">
    {!legacy && <header><h1 className="text-xl font-bold">التحكم بالجرافيك</h1><p className="mt-1 text-sm text-slate-600">إدارة العواجل والموجز وشريط الأخبار للمحطة.</p></header>}
    {index.pending && <p role="status">جارٍ تحميل إعدادات جسر الجرافيك…</p>}
    {index.error && <div className={cgPanel}><CgError error={index.error} /><button type="button" className={cgButton} onClick={() => void index.refresh()}>إعادة المحاولة</button></div>}
    {index.data && !legacy && (
      <div className={cgPanel + ' flex flex-wrap items-center justify-between gap-3'}>
        <p>لم يُضبط جسر جرافيك لمحطة متاحة لك.</p>
        {index.data.canConfigure && (
          <button type="button" className={cgButton} onClick={() => navigateTo.emit('/cg-settings')}>
            ضبط جسر الجرافيك
          </button>
        )}
      </div>
    )}
    {!index.pending && legacy}
  </section>;

  const modules = cgModules.filter(item => station.modules.includes(item.id));
  const tabs = [...modules, ...(legacy ? [{ id: 'local' as const, label: 'عاجل مدار' }] : [])];
  const active = tabs.some(item => item.id === section) ? section : tabs[0]?.id;
  const status = active && connection?.url.startsWith('/api/v1/cg/' + encodeURIComponent(station.id) + '/' + active)
    ? connection : undefined;
  const panel = { station, canEdit: Boolean(index.data?.canEdit), canAir: Boolean(index.data?.canAir && station.allowAir), onConnection: setConnection };
  return <section className="min-w-0 space-y-4">
    <header className={cgRow + ' justify-between'}>
      <div><h1 className="text-xl font-bold">التحكم بالجرافيك</h1><p className="mt-1 text-sm text-slate-600">إدارة العواجل والموجز وشريط الأخبار للمحطة.</p></div>
      <label className="grid gap-1 text-sm font-semibold">المحطة
        <select className={cgInput} value={station.id} onChange={event => { setConnection(undefined); setStationId(event.target.value); }}>
          {index.data?.stations.filter(item => item.configured).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
    </header>
    {active && active !== 'local' && <div className={cgRow + ' justify-between border-y border-slate-200 py-2 text-sm'}>
      <div className={status?.error ? 'text-amber-900' : 'text-slate-700'}>
        <span role="status">{status?.error ? 'تعذّر تحديث الاتصال بالجسر' : status?.checkedAt ? 'الاتصال بالجسر متاح' : 'جارٍ التحقق من الاتصال بالجسر…'}</span>
        {status?.checkedAt && <> · آخر قراءة <time dateTime={new Date(status.checkedAt).toISOString()}>
          {new Date(status.checkedAt).toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
        </time></>}
      </div>
      {active !== 'urgent' && station.bridgeLiveUrl && <CgBroadcastCaptureLink bridgeLiveUrl={station.bridgeLiveUrl} />}
    </div>}
    {!station.allowAir && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">أوامر البث معطّلة لهذه المحطة.</p>}
    {active && <FilterTabs<Tab> tabs={tabs} active={active} onChange={setSection} label="أقسام غرفة الأخبار" />}
    {!active && <p className={cgPanel}>لا توجد وحدات مفعّلة لهذه المحطة.</p>}
    {active === 'urgent' && <CgUrgents key={station.id} {...panel} />}
    {active === 'bulletins' && <CgBulletins key={station.id} {...panel} />}
    {active === 'ticker' && <CgTicker key={station.id} {...panel} />}
    {active === 'local' && legacy}
  </section>;
}
