import { useState, type ReactNode } from 'react';
import { Tv } from 'lucide-react';
import { appLocale, zoneOptions } from '../shared/dateFormat';
import { FilterTabs } from '../components/common/FilterTabs';
import { bridgePath, type CgConnection, type CgIdentity, type CgIndex, type CgModule, cgModules, useCgQuery } from '../components/cg/cgApi';
import { CgDestinationContext, CgError, cgButton, cgInput, cgPanel, cgRow } from '../components/cg/CgControls';
import { CgUrgents } from '../components/cg/CgUrgents';
import { CgBulletins } from '../components/cg/CgBulletins';
import { CgTicker } from '../components/cg/CgTicker';
import { navigateTo } from '../services/uiEvents';
import { CgBroadcastCapture } from '../components/cg/CgScreenCapture';
import { CgOperationHistory } from '../components/cg/CgOperationHistory';
import { apiService } from '../services/api';
import { RbacService } from '../services/rbacService';
import { useUiStyle } from '../hooks/useUiStyle';
import { GRAPHICS_STUDIO_NAV, graphicsStudioNavigation } from '../components/media/graphicsStudioNavigation';

type Tab = CgModule | 'local' | 'history';

export function CgNewsroomView({ legacy }: { legacy?: ReactNode }) {
  const { isClassic, isMidone } = useUiStyle();
  const index = useCgQuery<CgIndex>('/api/v1/cg');
  const operator = apiService.getCurrentUser();
  const [stationId, setStationId] = useState(() => operator.stationId ?? '');
  const [section, setSection] = useState<Tab>('urgent');
  const [connection, setConnection] = useState<CgConnection>();
  const configured = index.data?.stations.filter(item => item.configured) ?? [];
  const station = configured.find(item => item.id === stationId) ??
    (configured.length === 1 || !index.data?.canAir ? configured[0] : undefined);
  const linked = station?.identityMode === 'linked';
  const identity = useCgQuery<CgIdentity>(station && linked ? bridgePath(station.id, '/identity') : null, 20_000);
  const remote = identity.error ? undefined : identity.data;
  if (!station && configured.length > 1) return <section className={cgPanel}>
    <h1 className="text-xl font-bold">إدارة الجرافيك</h1>
    <label className="grid max-w-md gap-2 text-sm font-semibold">اختر محطة البث
      <select className={cgInput} value="" onChange={event => setStationId(event.target.value)}>
        <option disabled value="">حدّد المحطة لفتح أدوات الجرافيك</option>
        {configured.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </label>
    {legacy}
  </section>;
  if (!station) return <section className="min-w-0 space-y-3 sm:space-y-4">
    {!legacy && <header><h1 className="text-xl font-bold text-slate-900">إدارة الجرافيك</h1><p className="mt-1 text-xs sm:text-sm text-slate-600">إدارة العواجل والموجز وشريط الأخبار للمحطة.</p></header>}
    {index.pending && <p role="status" className="text-xs font-semibold text-slate-600">جارٍ تحميل إعدادات جسر الجرافيك…</p>}
    {index.error && <div className={isClassic ? cgPanel : 'min-w-0 space-y-3 rounded-2xl border border-rose-200 bg-white p-4 shadow-2xs'}><CgError error={index.error} /><button type="button" className={isClassic ? cgButton : 'min-h-11 rounded-xl border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-bold text-slate-700 shadow-2xs hover:bg-slate-50'} onClick={() => void index.refresh()}>إعادة المحاولة</button></div>}
    {index.data && (!legacy || index.data.canConfigure) && (
      <div className={isClassic
        ? cgPanel + ' flex flex-wrap items-center justify-between gap-3'
        : 'flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-2xl border border-amber-200/90 bg-amber-50/70 px-3 sm:px-4 py-2.5 text-xs shadow-2xs'}>
        <p className={isClassic ? '' : 'inline-flex items-center gap-2 font-semibold text-amber-950'}>
          {!isClassic && <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-amber-500" />}
          لم يُضبط جسر جرافيك لمحطة متاحة لك.
        </p>
        {index.data.canConfigure && (
          <button type="button"
            className={isClassic ? cgButton + ' max-sm:w-full' : 'max-sm:w-full min-h-11 sm:min-h-9 rounded-xl border border-amber-300 bg-white px-3.5 text-xs font-bold text-amber-900 shadow-2xs transition-colors hover:bg-amber-100/60'}
            onClick={() => navigateTo.emit('/settings/cg')}>
            ضبط جسر الجرافيك
          </button>
        )}
      </div>
    )}
    {!index.pending && legacy}
  </section>;

  const modules = cgModules.filter(item => station.modules.includes(item.id) &&
    (!linked || ['read', 'edit', 'air'].includes(remote?.permissions?.[item.id] ?? 'none')));
  const tabs = [...modules, ...(legacy ? [{ id: 'local' as const, label: 'عاجل مدار', secondary: modules.length > 0 }] : []),
    ...(station.canReadHistory ? [{ id: 'history' as const, label: 'سجل الجرافيك', secondary: modules.length > 0 }] : [])];
  const active = tabs.some(item => item.id === section) ? section : tabs[0]?.id;
  const status = active && connection?.url.startsWith('/api/v1/cg/' + encodeURIComponent(station.id) + '/' + active)
    ? connection : undefined;
  const scope = active && active !== 'local' && active !== 'history' ? remote?.permissions?.[active] : undefined;
  const canEdit = !!index.data?.canEdit && (!linked || scope === 'edit' || scope === 'air');
  const canAir = !!index.data?.canAir && station.allowAir && (!linked || scope === 'air' && remote?.airEnabled === true);
  const canCapture = !!index.data?.canCapture && !!station.captureEnabled &&
    (!linked || remote?.permissions?.capture === true);
  const panel = { station, canEdit, canAir, onConnection: setConnection };
  const canMonitor = RbacService.canOpenScreen(operator, 'monitor-room');
  const studio = isMidone && graphicsStudioNavigation(operator);
  const selectCls = isMidone
    ? 'min-w-0 max-sm:flex-1 min-h-11 sm:min-h-10 sm:max-w-56 rounded-xl border border-slate-700 bg-air-card ps-3 pe-8 text-sm font-semibold text-slate-100 shadow-2xs focus:outline-hidden focus:ring-2 focus:ring-blue-500'
    : isClassic ? cgInput + ' sm:max-w-48' : 'min-w-0 max-sm:flex-1 min-h-11 sm:min-h-10 sm:max-w-56 rounded-xl border border-slate-200 bg-white ps-3 pe-8 text-sm font-semibold text-slate-900 shadow-2xs focus:outline-hidden focus:ring-2 focus:ring-blue-500';
  const btnCls = isMidone
    ? 'min-h-11 sm:min-h-9 rounded-xl border border-slate-700 bg-air-card px-3 py-1.5 text-xs font-bold text-slate-100 transition-colors hover:bg-slate-800 disabled:opacity-50'
    : isClassic ? cgButton : 'min-h-11 sm:min-h-9 rounded-xl border border-slate-200/90 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 shadow-2xs transition-colors hover:bg-slate-50 disabled:opacity-50';
  return <section className="@container min-w-0 space-y-4">
    <header className={isMidone
      ? 'midone-studio-controls theme-fixed space-y-3 rounded-2xl border border-slate-800 bg-air-panel px-4 py-3 text-slate-100 shadow-md'
      : 'space-y-3'}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div>
          <h1 className={isMidone ? 'no-strap text-xl sm:text-2xl font-bold text-white' : 'text-xl sm:text-2xl font-bold text-slate-900'}>إدارة الجرافيك</h1>
          {!isClassic && <p className={isMidone ? 'mt-0.5 text-xs text-slate-300' : 'mt-0.5 text-xs text-slate-600'}>إدارة الأخبار العاجلة، شريط الأخبار، وموجز الجرافيك على الهواء.</p>}
        </div>
        <label className={isMidone
          ? 'flex min-w-0 max-w-full max-sm:w-full items-center gap-2 text-xs font-semibold text-slate-200'
          : 'flex min-w-0 max-w-full max-sm:w-full items-center gap-2 text-xs font-semibold text-slate-700'}>
          <span className="shrink-0">{index.data?.canAir ? 'محطة البث' : 'المحطة'}</span>
          <select aria-label="المحطة" className={selectCls} value={station.id} onChange={event => { setConnection(undefined); setStationId(event.target.value); }}>
            {configured.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
      </div>
      <div className={isMidone
        ? 'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2'
        : isClassic
        ? 'flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1'
        : 'flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200/90 bg-white px-3.5 py-2.5 shadow-2xs'}>
        <div className={isMidone
          ? 'flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-200'
          : 'flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-700'}>
          {active && active !== 'local' && active !== 'history' && <span role="status" className="inline-flex items-center gap-1.5 font-semibold">
            <span aria-hidden="true" className={'size-2 shrink-0 rounded-full ' + (status?.error ? 'bg-amber-600' : status?.checkedAt ? 'bg-emerald-600' : 'bg-slate-400')} />
            {status?.error ? 'تعذّر تحديث الاتصال بالجسر' : status?.checkedAt ? 'الاتصال بالجسر متاح' : 'جارٍ التحقق من الاتصال بالجسر…'}
          </span>}
          {status?.checkedAt && <span>آخر قراءة <time className="font-mono tabular-nums" dateTime={new Date(status.checkedAt).toISOString()}>
            <bdi>{new Date(status.checkedAt).toLocaleTimeString(appLocale(), { ...zoneOptions(), timeStyle: 'medium' })}</bdi>
          </time></span>}
          {linked && remote?.username && <span className="min-w-0 [overflow-wrap:anywhere]">مشغّل الجسر <bdi className="font-semibold">{remote.username}</bdi></span>}
          {linked && identity.pending && <span role="status">جارٍ التحقق من صلاحيات مشغّل الجسر…</span>}
        </div>
        <div className={cgRow}>
          {studio && <button type="button" className={btnCls + ' inline-flex items-center gap-1.5 whitespace-normal'}
            onClick={() => navigateTo.emit('/' + GRAPHICS_STUDIO_NAV)}>
            استوديو القوالب (OGraf)
          </button>}
          {canMonitor && <button type="button" className={btnCls + ' inline-flex items-center gap-1.5 whitespace-normal'}
            aria-label="فتح مراقبة المحطة" onClick={() => navigateTo.emit('/monitor-room/' + encodeURIComponent(station.id))}>
            <Tv size={16} aria-hidden="true" /><span><span className="hidden sm:inline">فتح </span>مراقبة المحطة</span>
          </button>}
          <CgBroadcastCapture key={operator.id + ':' + station.id} stationId={station.id} stationName={station.name} canCapture={canCapture} iconOnly />
          {index.data?.canCapture && station.captureEnabled === false && index.data.canConfigure &&
            <button type="button" className={btnCls} onClick={() => navigateTo.emit('/settings/cg')}>إعداد التقاط البث</button>}
        </div>
      </div>
    </header>
    {linked && identity.error && <div className="space-y-2 rounded-2xl border border-amber-200 bg-amber-50 p-3">
      <CgError error={identity.error} />
      {index.data?.externalSubject && <p className="text-sm text-slate-700">معرّف حسابك لربطه لدى مسؤول الجسر <code dir="ltr" className="select-all break-all font-mono">{index.data.externalSubject}</code></p>}
      <div className={cgRow}>
        <button type="button" className={btnCls} onClick={() => void identity.refresh()}>إعادة التحقق من حساب الجسر</button>
        {index.data?.canConfigure && <button type="button" className={btnCls} onClick={() => navigateTo.emit('/settings/cg')}>إعدادات الجسر</button>}
      </div>
    </div>}
    {(!station.allowAir || linked && remote?.airEnabled === false) && <p className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">أوامر البث معطّلة لهذه المحطة.</p>}
    {active && <FilterTabs<Tab> tabs={tabs} active={active} onChange={setSection} label="أقسام غرفة الأخبار" visibleOnMobile
      className="max-sm:[&_[role=tablist]]:w-full max-sm:[&_[role=presentation]]:w-full
        max-sm:[&_[role=presentation]]:border-s-0 max-sm:[&_[role=presentation]]:ps-0 max-sm:[&_[role=presentation]]:ms-0
        max-sm:[&_[role=tab]]:grow max-sm:[&_[role=tab]]:justify-center" />}
    {!active && !identity.pending && !identity.error && <p className={cgPanel}>لا توجد وحدات متاحة لحسابك في هذه المحطة.</p>}
    <CgDestinationContext.Provider value={station.name}>
    {active === 'urgent' && <CgUrgents key={station.id} linked={linked} {...panel} />}
    {active === 'bulletins' && <CgBulletins key={station.id} {...panel} />}
    {active === 'ticker' && <CgTicker key={station.id} {...panel} />}
    </CgDestinationContext.Provider>
    {active === 'history' && <CgOperationHistory key={station.id} stationId={station.id} stationName={station.name} />}
    {active === 'local' && legacy}
  </section>;
}
