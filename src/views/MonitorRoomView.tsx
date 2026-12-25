import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ExternalLink, FilePlus2, Grid2X2, Maximize2, Pause, Play, Rss, Settings2, Tv, Volume2, VolumeX } from 'lucide-react';
import { MonitorPlayer } from '../components/monitorRoom/MonitorPlayer';
import { MonitorRoomSettings } from '../components/monitorRoom/MonitorRoomSettings';
import { action, control, primary, stage, surface } from '../components/monitorRoom/styles';
import { SkeletonRows } from '../components/common/SkeletonRows';
import { useUiStyle } from '../hooks/useUiStyle';
import { apiFetch } from '../services/http';
import { navigateTo } from '../services/uiEvents';
import { countLabel } from '../shared/arabicPlural';
import { appLocale, zoneOptions } from '../shared/dateFormat';
import { MONITOR_SLOTS, monitorChannelIds, monitorSourceUrl, type MonitorConfig, type MonitorLayout, type MonitorStation } from '../shared/monitorRoom';
import { matchesQuery } from '../shared/search';
import type { NewsSource, User, WireItem } from '../types';

const PAGE_SIZE = 15;
const clock = (value: string) => new Date(value).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' });

function readLayout(key: string, config: MonitorConfig): MonitorLayout {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (value && Array.isArray(value.ids)) return { ids: monitorChannelIds(config, value.ids), compact: value.compact === true };
  } catch {
    // A browser may block local storage. The room still works with the station defaults.
  }
  return { ids: monitorChannelIds(config), compact: false };
}

function useNarrowRoom() {
  const query = '(max-width: 767px)';
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setNarrow(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return narrow;
}

interface Props {
  user: User;
  initialStationId?: string | null;
  wires: WireItem[];
  sources: NewsSource[];
  canCreateNews: boolean;
  onConvert: (wire: WireItem) => void;
  onSources?: () => void;
}

function MonitorWorkspace({ station, user, wires, sources, canCreateNews, onConvert }: Props & { station: MonitorStation }) {
  const { isClassic } = useUiStyle();
  const { config } = station;
  const key = 'madar.monitor-room.' + user.id + '.' + station.id;
  const [layout, setLayout] = useState(() => readLayout(key, config));
  const ids = monitorChannelIds(config, layout.ids);
  const [focus, setFocus] = useState('');
  const [sound, setSound] = useState('');
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [connectedAt, setConnectedAt] = useState<Record<string, string>>({});
  const [feed, setFeed] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const narrow = useNarrowRoom();
  const channels = config.channels.filter(channel => channel.enabled);
  const active = focus && ids.includes(focus) ? focus : ids[0];
  const single = narrow || layout.compact || !!focus;
  const shown = single ? (active ? [active] : []) : ids;
  const isPlaying = (id: string) => enabled[id] ?? config.autoplay;

  const surfaceCls = isClassic ? surface : 'rounded-2xl border border-slate-200/90 bg-white text-slate-900 shadow-2xs';
  const inputCls = isClassic ? control : 'min-h-11 sm:min-h-10 min-w-0 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-sm text-slate-900 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500';
  const selectCls = isClassic ? control : 'min-h-11 sm:min-h-10 min-w-0 w-full rounded-xl border border-slate-200 bg-slate-50/70 ps-3 pe-8 py-2 text-sm text-slate-900 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500';
  const actionCls = isClassic
    ? action
    : 'min-h-11 sm:min-h-9 rounded-xl inline-flex items-center justify-center gap-2 border border-slate-200/90 bg-white px-3 py-1.5 text-xs sm:text-sm font-semibold text-slate-700 shadow-2xs transition-colors hover:bg-slate-50 aria-pressed:border-blue-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-800 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500';
  const primaryCls = isClassic
    ? primary
    : 'min-h-11 sm:min-h-9 rounded-xl inline-flex items-center justify-center gap-2 bg-blue-600 px-4 py-1.5 text-xs sm:text-sm font-semibold text-white shadow-2xs transition-colors hover:bg-blue-700 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500';

  function updateLayout(value: MonitorLayout) {
    setLayout(value);
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Session-only layout. */ }
  }
  function select(id: string) {
    if (!ids.includes(id)) {
      if (ids.length < MONITOR_SLOTS) updateLayout({ ...layout, ids: [...ids, id] });
      return;
    }
    updateLayout({ ...layout, ids: ids.filter(value => value !== id) });
    if (focus === id) setFocus('');
    if (sound === id) setSound('');
  }
  function pauseAll() {
    setEnabled(Object.fromEntries(ids.map(id => [id, false])));
    setSound('');
  }
  function togglePlay(id: string) {
    setEnabled(previous => ({ ...previous, [id]: !isPlaying(id) }));
    if (isPlaying(id) && sound === id) setSound('');
  }

  const feeds = useMemo(() => {
    const allowed = new Set([...config.feedIds, ...config.channels.filter(channel => channel.enabled).flatMap(channel => channel.feedIds)]);
    return sources.filter(source => source.feedEnabled && allowed.has(source.id));
  }, [config, sources]);
  const entries = useMemo(() => {
    const allowed = new Set(feeds.map(source => source.id));
    return wires.filter(wire => !wire.deletedAt && allowed.has(wire.sourceId) && (!feed || wire.sourceId === feed) &&
      matchesQuery(query, wire.title, wire.summary, wire.sourceName))
      .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  }, [feeds, wires, feed, query]);
  const pages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages - 1);

  const channelPicker = (
    <fieldset className={narrow && ids.length > 0 ? 'min-w-0 border-t border-slate-200 pt-2' : 'min-w-0'}>
      <legend className={isClassic ? 'text-sm font-semibold' : 'text-xs font-bold text-slate-700 mb-1.5'}>
        القنوات المعروضة <bdi className="font-mono tabular-nums">({ids.length}/{MONITOR_SLOTS})</bdi>
      </legend>
      <div className="flex max-h-48 flex-wrap gap-2 overflow-auto p-1">
        {channels.map(channel => <label key={channel.id} className={isClassic
          ? action + ' has-checked:border-blue-500 has-checked:bg-blue-50 has-checked:text-blue-800 has-disabled:opacity-50'
          : 'inline-flex min-h-11 sm:min-h-9 cursor-pointer items-center gap-2 rounded-full border border-slate-200/90 bg-slate-50/70 px-3 py-1 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 has-checked:border-blue-500 has-checked:bg-blue-50 has-checked:text-blue-800 has-disabled:opacity-50'}>
          <input type="checkbox" checked={ids.includes(channel.id)} disabled={ids.length >= MONITOR_SLOTS && !ids.includes(channel.id)}
            onChange={() => select(channel.id)} className="accent-blue-600" />{channel.name}
        </label>)}
      </div>
    </fieldset>
  );

  return <div className="space-y-5">
    <section aria-labelledby="monitor-streams" className={surfaceCls + ' flex min-w-0 flex-col gap-3.5 p-3.5 sm:p-5'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          {!isClassic && <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700" aria-hidden="true"><Tv size={18} /></span>}
          <h2 id="monitor-streams" className="flex items-center gap-2 font-bold text-slate-900">
            {isClassic && <Tv size={19} />} البث المباشر
          </h2>
          {!isClassic && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/80 bg-emerald-50 px-2.5 py-0.5 text-2xs font-bold text-emerald-800">
              {countLabel(ids.length, { zero: 'لا قنوات نشطة', one: 'قناة واحدة نشطة', two: 'قناتان نشطتان', few: 'قنوات نشطة', many: 'قناة نشطة' })}
            </span>
          )}
        </div>
        <div className={isClassic
          ? 'flex flex-wrap items-center gap-1.5'
          : 'flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200/90 bg-slate-50/80 p-1'} role="group" aria-label="تحكم عام بالبث">
          {!narrow && <button type="button" className={actionCls} aria-pressed={layout.compact} onClick={() => {
            setFocus('');
            setSound('');
            updateLayout({ ...layout, compact: !layout.compact });
          }}><Grid2X2 size={16} /> توفير البيانات</button>}
          <button type="button" className={actionCls + ' min-w-11 px-2 sm:px-3'} onClick={() => setSound('')} disabled={!sound}
            title="كتم الكل" aria-label="كتم الكل"><VolumeX size={17} aria-hidden="true" /><span className="hidden sm:inline">كتم الكل</span></button>
          <button type="button" className={actionCls + ' min-w-11 px-2 sm:px-3'} onClick={pauseAll}
            disabled={!ids.some(id => isPlaying(id) && channels.some(channel => channel.id === id && channel.format !== 'external'))}
            title="إيقاف الكل" aria-label="إيقاف الكل"><Pause size={17} aria-hidden="true" /><span className="hidden sm:inline">إيقاف الكل</span></button>
        </div>
      </div>
      {channels.length > 0 ? <>
        {(!narrow || ids.length === 0) && channelPicker}
        {single && ids.length > 1 && <label className="grid max-w-sm gap-1 text-xs font-semibold">القناة النشطة
          <select className={selectCls} value={active} onChange={event => { setFocus(event.target.value); setSound(''); }}>
            {ids.map(id => <option key={id} value={id}>{channels.find(channel => channel.id === id)?.name}</option>)}
          </select>
        </label>}
        {focus && !narrow && !layout.compact && <button type="button" className={actionCls + ' self-start'} onClick={() => { setFocus(''); setSound(''); }}>
          <Grid2X2 size={17} /> العودة إلى الشبكة
        </button>}
        {ids.length === 0 && <p className="text-sm text-slate-600">اختر حتى ثلاث قنوات من القائمة لعرضها هنا.</p>}
      </> : <p className="text-sm text-slate-600">لا توجد قنوات مفعّلة لهذه المحطة.</p>}
      <div className={'grid gap-3.5 ' + (!single && ids.length > 1 ? 'md:grid-cols-2 xl:grid-cols-3' : '')}>
        {shown.map(id => {
          const channel = channels.find(item => item.id === id)!;
          const playable = channel.format !== 'external';
          const playingNow = playable && isPlaying(id);
          const host = monitorSourceUrl(channel.url)?.hostname;
          return <article key={id} className={surfaceCls + ' min-w-0 overflow-hidden'}>
            <header className={isClassic
              ? 'flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1'
              : 'flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-3.5 py-2'}>
              <div className="min-w-0 flex-1 basis-32">
                <h3 className="flex items-center gap-1.5 font-semibold text-slate-900 [overflow-wrap:anywhere]">
                  {!isClassic && <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${playingNow ? 'bg-red-600' : 'bg-slate-400'}`} />}
                  <span>{channel.name}</span>
                </h3>
                {host && <bdi dir="ltr" className="block text-start font-mono text-2xs text-slate-600 [overflow-wrap:anywhere]">{host}</bdi>}
              </div>
              <div className="flex shrink-0 gap-1">
                {playable && <button type="button" className={(isPlaying(id) ? actionCls : primaryCls) + ' min-w-11 px-2.5'}
                  onClick={() => togglePlay(id)} aria-label={(isPlaying(id) ? 'إيقاف ' : 'تشغيل ') + channel.name}
                  title={isPlaying(id) ? 'إيقاف البث' : 'تشغيل البث'}>
                  {isPlaying(id) ? <Pause size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
                  {single && <span>{isPlaying(id) ? 'إيقاف' : 'تشغيل'}</span>}
                </button>}
                {!single && <button type="button" className={actionCls + ' min-w-11 px-2'} title="تركيز على القناة" aria-label={'تركيز على ' + channel.name}
                  onClick={() => { setFocus(id); setSound(''); }}><Maximize2 size={16} aria-hidden="true" /></button>}
              </div>
            </header>
            {playable ? (isPlaying(id) ? <MonitorPlayer key={id} channel={channel} muted={sound !== id}
              onPlayback={station.canEdit ? playing => {
                void apiFetch('/api/v1/monitor-room/' + encodeURIComponent(station.id) + '/playback', {
                  method: 'POST', json: { revision: station.config.revision, channelId: id, playing },
                }).catch(() => undefined);
              } : undefined}
              onStatus={playing => { if (playing) setConnectedAt(previous => ({ ...previous, [id]: new Date().toISOString() })); }} />
              : <div className={stage + ' grid place-items-center text-sm'}><div className="grid justify-items-center gap-2 text-slate-200"><Pause size={20} aria-hidden="true" />البث متوقف</div></div>)
              : <p className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">البث متاح من صفحة المصدر.</p>}
            <div className="flex flex-wrap items-center gap-2 px-3.5 pb-3 pt-2.5">
              {playable && <>
                <button type="button" className={actionCls} aria-pressed={sound === id} disabled={!isPlaying(id)}
                  aria-label={(sound === id ? 'كتم صوت ' : 'تشغيل صوت ') + channel.name}
                  title={sound === id ? 'كتم الصوت' : 'تشغيل الصوت'}
                  onClick={() => setSound(sound === id ? '' : id)}>{sound === id ? <Volume2 size={17} /> : <VolumeX size={17} />}</button>
              </>}
              <a className={actionCls} target="_blank" rel="noreferrer" href={channel.url}><ExternalLink size={17} /> فتح المصدر</a>
              {connectedAt[id] && <span className="basis-full text-xs text-slate-600">آخر اتصال ناجح <time className="font-mono tabular-nums" dateTime={connectedAt[id]}>{clock(connectedAt[id])}</time></span>}
            </div>
          </article>;
        })}
      </div>
      {narrow && ids.length > 0 && channelPicker}
    </section>

    <section aria-labelledby="monitor-feeds" className={surfaceCls + ' space-y-4 p-3.5 sm:p-5'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          {!isClassic && <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700" aria-hidden="true"><Rss size={18} /></span>}
          <h2 id="monitor-feeds" className="flex items-center gap-2 font-bold text-slate-900">
            {isClassic && <Rss size={19} />} خلاصات الأخبار
          </h2>
        </div>
        {!isClassic && feeds.length > 0 && (
          <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-mono text-2xs font-bold tabular-nums text-slate-700">
            {entries.length}
          </span>
        )}
      </div>
      {feeds.length === 0 ? <p className="text-sm text-slate-600">لا توجد خلاصات مفعّلة مرتبطة بهذه المحطة.</p> : <>
        <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <label className="grid gap-1 text-xs font-semibold text-slate-700">البحث في الخلاصات<input className={inputCls} type="search" value={query}
            onChange={event => { setQuery(event.target.value); setPage(0); }} placeholder="بحث بالعنوان أو المصدر..." /></label>
          <label className="grid gap-1 text-xs font-semibold text-slate-700">المصدر<select className={selectCls} value={feed} onChange={event => { setFeed(event.target.value); setPage(0); }}>
            <option value="">جميع المصادر المرتبطة</option>
            {feeds.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}
          </select></label>
        </div>
        {entries.length === 0 && <p className="text-sm text-slate-600">لا توجد مواد مطابقة.</p>}
        <ul className={isClassic ? 'divide-y divide-slate-200' : 'divide-y divide-slate-100'}>
          {entries.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map(wire => <li key={wire.id} className="py-3.5">
            <div className="flex flex-wrap items-center gap-2 text-2xs text-slate-600">
              <span className={isClassic ? '' : 'rounded-md bg-blue-50 px-2 py-0.5 font-bold text-blue-800'}>{wire.sourceName}</span>
              <time className="font-mono tabular-nums text-slate-500" dateTime={wire.publishedAt}>{clock(wire.publishedAt)}</time>
            </div>
            <h3 className="mt-1.5 font-bold text-slate-900 break-words">{wire.title}</h3>
            {wire.summary && <p className="mt-1 line-clamp-2 text-sm break-words text-slate-600">{wire.summary}</p>}
            <div className="mt-2.5 flex flex-wrap gap-2">
              {canCreateNews && <button type="button" className={isClassic ? action : 'min-h-11 sm:min-h-9 rounded-xl inline-flex items-center justify-center gap-2 border border-blue-200 bg-blue-50/70 px-3.5 py-1.5 text-xs font-bold text-blue-800 transition-colors hover:bg-blue-100'} onClick={() => onConvert(wire)}><FilePlus2 size={16} /> تحويل إلى مسودة خبر</button>}
              {wire.link && /^https?:\/\//i.test(wire.link) && <a href={wire.link} target="_blank" rel="noreferrer" className={actionCls}><ExternalLink size={16} /> فتح الخبر</a>}
            </div>
          </li>)}
        </ul>
        {pages > 1 && <nav aria-label="صفحات الخلاصات" className="flex flex-wrap items-center gap-3 pt-1 text-sm">
          <button type="button" className={actionCls} disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>السابق</button>
          <span className="font-mono text-xs tabular-nums text-slate-600">الصفحة {currentPage + 1} من {pages}</span>
          <button type="button" className={actionCls} disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>التالي</button>
        </nav>}
      </>}
    </section>
  </div>;
}

export function MonitorRoomView(props: Props) {
  const { isClassic, isMidone } = useUiStyle();
  const { user, sources, onSources } = props;
  const [stations, setStations] = useState<MonitorStation[]>();
  const [stationId, setStationId] = useState(props.initialStationId ?? user.stationId ?? '');
  const [settings, setSettings] = useState(false);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    const abort = new AbortController();
    apiFetch<{ data: MonitorStation[] }>('/api/v1/monitor-room', { signal: abort.signal })
      .then(payload => { if (!abort.signal.aborted) setStations(payload.data); })
      .catch(failure => { if (!abort.signal.aborted) setError(failure.message || 'تعذّر تحميل غرفة المراقبة'); });
    return () => abort.abort();
  }, [user.id, version]);

  const station = stations?.find(item => item.id === stationId) ?? stations?.[0];
  const surfaceCls = isClassic ? surface : 'rounded-2xl border border-slate-200/90 bg-white text-slate-900 shadow-2xs';
  const selectCls = isMidone
    ? 'min-h-11 sm:min-h-10 min-w-0 w-full rounded-xl border border-slate-700 bg-air-card ps-3 pe-8 py-1.5 text-sm font-semibold text-slate-100 shadow-2xs focus:outline-hidden focus:ring-2 focus:ring-blue-500'
    : isClassic ? control : 'min-h-11 sm:min-h-10 min-w-0 w-full rounded-xl border border-slate-200 bg-white ps-3 pe-8 py-1.5 text-sm font-semibold text-slate-900 shadow-2xs focus:outline-hidden focus:ring-2 focus:ring-blue-500';
  const actionCls = isClassic
    ? action
    : 'min-h-11 sm:min-h-10 rounded-xl inline-flex items-center justify-center gap-2 border border-slate-200/90 bg-white px-3.5 py-1.5 text-xs sm:text-sm font-bold text-slate-700 shadow-2xs transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500';
  const headerActionCls = isMidone
    ? 'min-h-11 sm:min-h-10 rounded-xl inline-flex items-center justify-center gap-2 border border-slate-700 bg-air-card px-3.5 py-1.5 text-xs sm:text-sm font-bold text-slate-100 transition-colors hover:bg-slate-800 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500'
    : actionCls;

  return <section aria-labelledby="monitor-room-title" dir="rtl" className="min-w-0 space-y-4">
    <header className={isMidone
      ? 'midone-studio-controls theme-fixed workspace-heading flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800/90 bg-air-panel px-4 py-3 text-slate-100 shadow-md'
      : 'workspace-heading flex flex-wrap items-end justify-between gap-3'}>
      <div className={isMidone ? "min-w-0 flex flex-wrap items-center gap-3" : "min-w-0"}>
        {isMidone && (
          <button
            type="button"
            onClick={() => navigateTo.emit('/')}
            className={headerActionCls}
          >
            <ArrowRight size={16} aria-hidden="true" />
            العودة إلى النظام
          </button>
        )}
        <div className="min-w-0">
          <h1 id="monitor-room-title" className={isMidone ? 'no-strap text-xl sm:text-2xl font-bold text-white' : 'text-xl sm:text-2xl font-bold text-slate-900'}>غرفة المراقبة</h1>
          <p className={isMidone ? 'mt-0.5 text-xs sm:text-sm text-slate-300' : 'mt-1 text-xs sm:text-sm text-slate-600'}>بث القنوات وخلاصات الأخبار حسب المحطة.</p>
        </div>
      </div>
      {station && <div className="flex flex-wrap items-end sm:items-center gap-2">
        <label className={isMidone ? 'flex items-center gap-2 text-xs font-semibold text-slate-200' : isClassic ? 'grid gap-1 text-sm font-semibold text-slate-900' : 'flex items-center gap-2 text-xs font-semibold text-slate-700'}>
          <span className="shrink-0">المحطة</span>
          <select className={selectCls} value={station.id} disabled={settings}
            onChange={event => setStationId(event.target.value)}>
            {stations?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        {station.canEdit && !settings && <button type="button" className={headerActionCls} onClick={() => setSettings(true)}>
          <Settings2 size={17} /> إعدادات المراقبة
        </button>}
      </div>}
    </header>
    {error ? <div role="alert" className={surfaceCls + ' space-y-2 p-4'}><p>{error}</p>
      <button type="button" className={actionCls} onClick={() => { setError(''); setStations(undefined); setVersion(value => value + 1); }}>إعادة المحاولة</button></div>
      : !stations ? <SkeletonRows label="جارٍ تحميل غرفة المراقبة…" rows={3} className={surfaceCls + ' p-4'} />
      : !station ? <p className={surfaceCls + ' p-4'}>لا توجد محطات متاحة ضمن نطاقك.</p>
      : settings && station.canEdit ? <div className={surfaceCls + ' p-3.5 sm:p-5'}><MonitorRoomSettings key={station.id} station={station}
        sources={sources} onSources={onSources} onCancel={() => setSettings(false)} onSave={config => {
          setStations(previous => previous?.map(item => item.id === station.id ? { ...item, config } : item));
          setSettings(false);
        }} /></div>
        : <MonitorWorkspace key={user.id + ':' + station.id} {...props} station={station} />}
  </section>;
}
