import { useState, type ReactNode } from 'react';
import { FilterTabs } from '../components/common/FilterTabs';
import { type CgIndex, type CgModule, cgModules, useCgQuery } from '../components/cg/cgApi';
import { CgError, cgButton, cgInput, cgPanel, cgRow } from '../components/cg/CgControls';
import { CgUrgents } from '../components/cg/CgUrgents';
import { CgBulletins } from '../components/cg/CgBulletins';
import { CgTicker } from '../components/cg/CgTicker';
import { CgScreenCapture } from '../components/cg/CgScreenCapture';

type Tab = CgModule | 'local';

export function CgNewsroomView({ legacy }: { legacy?: ReactNode }) {
  const index = useCgQuery<CgIndex>('/api/v1/cg');
  const [stationId, setStationId] = useState('');
  const [section, setSection] = useState<Tab>('urgent');
  const station = index.data?.stations.find(item => item.id === stationId && item.configured)
    ?? index.data?.stations.find(item => item.configured);
  if (!station) return <div className="space-y-4">
    {index.pending && <p role="status">جارٍ تحميل إعدادات جسر الجرافيك…</p>}
    {index.error && <div className={cgPanel}><CgError error={index.error} /><button type="button" className={cgButton} onClick={() => void index.refresh()}>إعادة المحاولة</button></div>}
    {index.data && !legacy && <p className={cgPanel}>لم يُضبط جسر جرافيك لمحطة متاحة لك.</p>}
    {!index.pending && legacy}
  </div>;

  const modules = cgModules.filter(item => station.modules.includes(item.id));
  const tabs = [...modules, ...(legacy ? [{ id: 'local' as const, label: 'عاجل مدار' }] : [])];
  const active = tabs.some(item => item.id === section) ? section : tabs[0]?.id;
  const panel = { station, canEdit: Boolean(index.data?.canEdit), canAir: Boolean(index.data?.canAir && station.allowAir) };
  return <section className="min-w-0 space-y-4">
    <header className={cgRow + ' justify-between'}>
      <div><h1 className="text-xl font-bold">التحكم بالجرافيك</h1><p className="mt-1 text-sm text-slate-600">إدارة العواجل والموجز وشريط الأخبار للمحطة.</p></div>
      <label className="grid gap-1 text-sm font-semibold">المحطة
        <select className={cgInput} value={station.id} onChange={event => setStationId(event.target.value)}>
          {index.data?.stations.filter(item => item.configured).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
    </header>
    {active && active !== 'local' && <CgScreenCapture />}
    {!station.allowAir && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">أوامر البث معطّلة لهذه المحطة.</p>}
    {active && <FilterTabs<Tab> tabs={tabs} active={active} onChange={setSection} label="أقسام غرفة الأخبار" />}
    {!active && <p className={cgPanel}>لا توجد وحدات مفعّلة لهذه المحطة.</p>}
    {active === 'urgent' && <CgUrgents key={station.id} {...panel} />}
    {active === 'bulletins' && <CgBulletins key={station.id} {...panel} />}
    {active === 'ticker' && <CgTicker key={station.id} {...panel} />}
    {active === 'local' && legacy}
  </section>;
}
