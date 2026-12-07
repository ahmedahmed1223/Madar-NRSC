import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, FilePlus2, Grid2X2, Maximize2, Pause, Play, Rss, Settings2, Tv, Volume2, VolumeX } from 'lucide-react';
import { MonitorPlayer } from '../components/monitorRoom/MonitorPlayer';
import { MonitorRoomSettings } from '../components/monitorRoom/MonitorRoomSettings';
import { action, control, primary, stage, surface } from '../components/monitorRoom/styles';
import { apiFetch } from '../services/http';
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
      <legend className="text-sm font-semibold">القنوات المعروضة <bdi className="tabular-nums">({ids.length}/{MONITOR_SLOTS})</bdi></legend>
      <div className="flex max-h-48 flex-wrap gap-2 overflow-auto p-1">
        {channels.map(channel => <label key={channel.id} className={action + ' has-checked:border-blue-500 has-checked:bg-blue-50 has-checked:text-blue-800 has-disabled:opacity-50'}>
          <input type="checkbox" checked={ids.includes(channel.id)} disabled={ids.length >= MONITOR_SLOTS && !ids.includes(channel.id)}
            onChange={() => select(channel.id)} />{channel.name}
        </label>)}
      </div>
    </fieldset>
  );

  return <div className="space-y-5">
    <section aria-labelledby="monitor-streams" className={surface + ' flex min-w-0 flex-col gap-3 p-3 sm:p-4'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="monitor-streams" className="flex items-center gap-2 font-bold"><Tv size={19} /> البث المباشر</h2>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="تحكم عام بالبث">
          {!narrow && <button type="button" className={action} aria-pressed={layout.compact} onClick={() => {
            setFocus('');
            setSound('');
            updateLayout({ ...layout, compact: !layout.compact });
          }}><Grid2X2 size={16} /> توفير البيانات</button>}
          <button type="button" className={action + ' min-w-11 px-2 sm:px-3'} onClick={() => setSound('')} disabled={!sound}
            title="كتم الكل" aria-label="كتم الكل"><VolumeX size={17} aria-hidden="true" /><span className="hidden sm:inline">كتم الكل</span></button>
          <button type="button" className={action + ' min-w-11 px-2 sm:px-3'} onClick={pauseAll}
            disabled={!ids.some(id => isPlaying(id) && channels.some(channel => channel.id === id && channel.format !== 'external'))}
            title="إيقاف الكل" aria-label="إيقاف الكل"><Pause size={17} aria-hidden="true" /><span className="hidden sm:inline">إيقاف الكل</span></button>
        </div>
      </div>
      {channels.length > 0 ? <>
        {(!narrow || ids.length === 0) && channelPicker}
        {single && ids.length > 1 && <label className="grid max-w-sm gap-1 text-xs font-semibold">القناة النشطة
          <select className={control} value={active} onChange={event => { setFocus(event.target.value); setSound(''); }}>
            {ids.map(id => <option key={id} value={id}>{channels.find(channel => channel.id === id)?.name}</option>)}
          </select>
        </label>}
        {focus && !narrow && !layout.compact && <button type="button" className={action} onClick={() => { setFocus(''); setSound(''); }}>
          <Grid2X2 size={17} /> العودة إلى الشبكة
        </button>}
        {ids.length === 0 && <p className="text-sm text-slate-600">اختر حتى ثلاث قنوات من القائمة لعرضها هنا.</p>}
      </> : <p className="text-sm text-slate-600">لا توجد قنوات مفعّلة لهذه المحطة.</p>}
      <div className={'grid gap-3 ' + (!single && ids.length > 1 ? 'md:grid-cols-2 xl:grid-cols-3' : '')}>
        {shown.map(id => {
          const channel = channels.find(item => item.id === id)!;
          const playable = channel.format !== 'external';
          const host = monitorSourceUrl(channel.url)?.hostname;
          return <article key={id} className={surface + ' min-w-0 overflow-hidden'}>
            <header className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1">
              <div className="min-w-0 flex-1 basis-32">
                <h3 className="font-semibold [overflow-wrap:anywhere]">{channel.name}</h3>
                {host && <bdi dir="ltr" className="block text-start text-xs text-slate-600 [overflow-wrap:anywhere]">{host}</bdi>}
              </div>
              <div className="flex shrink-0 gap-1">
                {playable && <button type="button" className={(isPlaying(id) ? action : primary) + ' min-w-11 px-2'}
                  onClick={() => togglePlay(id)} aria-label={(isPlaying(id) ? 'إيقاف ' : 'تشغيل ') + channel.name}
                  title={isPlaying(id) ? 'إيقاف البث' : 'تشغيل البث'}>
                  {isPlaying(id) ? <Pause size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
                  {single && <span>{isPlaying(id) ? 'إيقاف' : 'تشغيل'}</span>}
                </button>}
                {!single && <button type="button" className={action + ' min-w-11 px-2'} title="تركيز على القناة" aria-label={'تركيز على ' + channel.name}
                  onClick={() => { setFocus(id); setSound(''); }}><Maximize2 size={16} aria-hidden="true" /></button>}
              </div>
            </header>
            {playable ? (isPlaying(id) ? <MonitorPlayer key={id} channel={channel} muted={sound !== id}
              onStatus={playing => { if (playing) setConnectedAt(previous => ({ ...previous, [id]: new Date().toISOString() })); }} />
              : <div className={stage + ' grid place-items-center text-sm'}><div className="grid justify-items-center gap-2 text-slate-200"><Pause size={20} aria-hidden="true" />البث متوقف</div></div>)
              : <p className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">البث متاح من صفحة المصدر.</p>}
            <div className="flex flex-wrap items-center gap-2 px-3 pb-3 pt-2">
              {playable && <>
                <button type="button" className={action} aria-pressed={sound === id} disabled={!isPlaying(id)}
                  aria-label={(sound === id ? 'كتم صوت ' : 'تشغيل صوت ') + channel.name}
                  title={sound === id ? 'كتم الصوت' : 'تشغيل الصوت'}
                  onClick={() => setSound(sound === id ? '' : id)}>{sound === id ? <Volume2 size={17} /> : <VolumeX size={17} />}</button>
              </>}
              <a className={action} target="_blank" rel="noreferrer" href={channel.url}><ExternalLink size={17} /> فتح المصدر</a>
              {connectedAt[id] && <span className="basis-full text-xs text-slate-600">آخر اتصال ناجح <time dateTime={connectedAt[id]}>{clock(connectedAt[id])}</time></span>}
            </div>
          </article>;
        })}
      </div>
      {narrow && ids.length > 0 && channelPicker}
    </section>

    <section aria-labelledby="monitor-feeds" className={surface + ' space-y-4 p-3 sm:p-4'}>
      <h2 id="monitor-feeds" className="flex items-center gap-2 font-bold"><Rss size={19} /> خلاصات الأخبار</h2>
      {feeds.length === 0 ? <p className="text-sm text-slate-600">لا توجد خلاصات مفعّلة مرتبطة بهذه المحطة.</p> : <>
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <label className="grid gap-1 text-sm">البحث في الخلاصات<input className={control} type="search" value={query}
            onChange={event => { setQuery(event.target.value); setPage(0); }} /></label>
          <label className="grid gap-1 text-sm">المصدر<select className={control} value={feed} onChange={event => { setFeed(event.target.value); setPage(0); }}>
            <option value="">جميع المصادر المرتبطة</option>
            {feeds.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}
          </select></label>
        </div>
        {entries.length === 0 && <p className="text-sm text-slate-600">لا توجد مواد مطابقة.</p>}
        <ul className="divide-y divide-slate-200">
          {entries.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map(wire => <li key={wire.id} className="py-3">
            <p className="text-xs text-slate-600">{wire.sourceName} · <time dateTime={wire.publishedAt}>{clock(wire.publishedAt)}</time></p>
            <h3 className="mt-1 font-semibold break-words">{wire.title}</h3>
            {wire.summary && <p className="mt-1 line-clamp-2 text-sm break-words text-slate-600">{wire.summary}</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              {canCreateNews && <button type="button" className={action} onClick={() => onConvert(wire)}><FilePlus2 size={16} /> تحويل إلى مسودة خبر</button>}
              {wire.link && /^https?:\/\//i.test(wire.link) && <a href={wire.link} target="_blank" rel="noreferrer" className={action}><ExternalLink size={16} /> فتح الخبر</a>}
            </div>
          </li>)}
        </ul>
        {pages > 1 && <nav aria-label="صفحات الخلاصات" className="flex flex-wrap items-center gap-3 text-sm">
          <button type="button" className={action} disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>السابق</button>
          <span>الصفحة {currentPage + 1} من {pages}</span>
          <button type="button" className={action} disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>التالي</button>
        </nav>}
      </>}
    </section>
  </div>;
}

export function MonitorRoomView(props: Props) {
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
  return <section aria-labelledby="monitor-room-title" dir="rtl" className="min-w-0 space-y-3 sm:space-y-4">
    <header className="workspace-heading">
      <div className="min-w-0">
        <h1 id="monitor-room-title" className="text-xl font-bold">غرفة المراقبة</h1>
        <p className="mt-1 text-sm text-slate-600">بث القنوات وخلاصات الأخبار حسب المحطة.</p>
      </div>
      {station && <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm font-semibold text-slate-900">المحطة<select className={control} value={station.id} disabled={settings}
          onChange={event => setStationId(event.target.value)}>
          {stations?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {station.canEdit && !settings && <button type="button" className={action} onClick={() => setSettings(true)}>
          <Settings2 size={17} /> إعدادات المراقبة
        </button>}
      </div>}
    </header>
    {error ? <div role="alert" className={surface + ' space-y-2 p-4'}><p>{error}</p>
      <button type="button" className={action} onClick={() => { setError(''); setStations(undefined); setVersion(value => value + 1); }}>إعادة المحاولة</button></div>
      : !stations ? <p role="status" className={surface + ' p-4'}>جارٍ تحميل غرفة المراقبة…</p>
      : !station ? <p className={surface + ' p-4'}>لا توجد محطات متاحة ضمن نطاقك.</p>
      : settings && station.canEdit ? <div className={surface + ' p-3 sm:p-4'}><MonitorRoomSettings key={station.id} station={station}
        sources={sources} onSources={onSources} onCancel={() => setSettings(false)} onSave={config => {
          setStations(previous => previous?.map(item => item.id === station.id ? { ...item, config } : item));
          setSettings(false);
        }} /></div>
        : <MonitorWorkspace key={user.id + ':' + station.id} {...props} station={station} />}
  </section>;
}
