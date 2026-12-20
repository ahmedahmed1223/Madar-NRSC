import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Maximize, Minimize, Pause, Play, RefreshCw } from 'lucide-react';
import { dataStore } from '../services/dataStore';
import { useLiveData } from '../hooks/useLiveData';
import { useAirConnection } from '../hooks/useAirConnection';
import { AirSourceStatus } from '../components/onair/AirSourceStatus';
import { apiService } from '../services/api';
import { appLocale, zoneOptions } from '../shared/dateFormat';
import { stationTimeZone } from '../shared/dates';
import { wallboardCycle } from '../shared/newsWorkflow';
import { formatClock, liveTiming } from '../shared/onair';
import { secondsUntilStart } from '../shared/stationTime';
import { isTaskClosed } from '../shared/taskWorkflow';
import { mmss } from '../shared/bulletins';
import { useUiStyle } from '../hooks/useUiStyle';

export function WallboardView() {
  const { isClassic } = useUiStyle();
  const revision = useLiveData(['onAir', 'episodes', 'bulletins', 'bulletinStories', 'news', 'tasks', 'productionCards', 'settings'], 15_000);
  const connected = useAirConnection();
  const [currentTime, clock] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => clock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const latest = useMemo(() => ({
    shows: apiService.getAirShows(),
    sessions: apiService.getOnAirStates(),
    news: apiService.getNews(),
    tasks: apiService.getTasks(),
    cards: apiService.getCards(),
    zone: stationTimeZone(apiService.getSettings().defaultTimezone),
  }), [revision]);
  // Pause this display only. The shared store keeps receiving the latest data.
  const access = useLiveData(['users', 'settings']);
  const [snapshot, setSnapshot] = useState<{ data: typeof latest; at: number; access: number }>();
  const paused = snapshot?.access === access ? snapshot : undefined;
  const data = paused?.data ?? latest;
  const now = paused?.at ?? currentTime;
  const controls = <BoardControls paused={!!paused} onToggle={() =>
    setSnapshot(paused ? undefined : { data: latest, at: currentTime, access })}
    onRefresh={async () => {
      if (!(await dataStore.verifySync())?.current) throw new Error('لم يؤكد الخادم التحديث');
      setSnapshot(undefined);
      clock(Date.now());
    }} />;
  // Remember when the server link was last healthy, so a frozen screen says so instead of looking live.
  const lastLive = useRef(Date.now());
  if (connected && !paused) lastLive.current = now;
  const stale = !connected;
  const updatedLabel = new Date(lastLive.current).toLocaleTimeString(appLocale(), { ...zoneOptions(), timeStyle: 'short' });
  const live = data.sessions.filter(session => session.status === 'LIVE');
  const liveIds = new Set(live.map(session => session.episodeId));
  const liveShows = live.map(session => {
    const show = data.shows.find(item => item.id === session.episodeId);
    const timing = liveTiming(session, show, now);
    return { session, show, timing };
  });
  const next = data.shows.flatMap(show => {
    const remaining = secondsUntilStart(show.broadcastDate, show.startTime, now, data.zone);
    return !show.deletedAt && !liveIds.has(show.id) && !['CANCELLED', 'ARCHIVED', 'BROADCASTED'].includes(show.status) && remaining !== null && remaining >= 0
      ? [{ show, remaining }] : [];
  }).sort((a, b) => a.remaining - b.remaining).slice(0, 3);
  const { activeBreaking, breaking } = wallboardCycle(data.news, now);
  const lateTasks = data.tasks.filter(task => !isTaskClosed(task.status) && Date.parse(task.dueDate || '') < now);
  const lateCards = data.cards.filter(card => card.status === 'OPEN' && Date.parse(card.dueAt || card.airAt || '') < now);
  const liveReports = live.flatMap(session => {
    const show = data.shows.find(item => item.id === session.episodeId);
    const segment = show?.rundown?.find(entry => entry.id === session.currentSegmentId);
    return segment?.report?.reporterName ? [{ id: session.id, name: segment.report.reporterName, title: segment.title }] : [];
  });

  if (isClassic) {
    return (
      <main dir="rtl" className="theme-fixed min-h-dvh bg-slate-950 px-[max(1rem,3vw)] py-[max(1rem,3vh)] text-slate-100">
        {controls}
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-5">
          <h1 className="no-strap text-2xl font-bold md:text-4xl">شاشة غرفة الأخبار</h1>
          <time dir="ltr" aria-live="off" className="min-w-[11ch] text-end font-mono text-3xl tabular-nums sm:text-5xl">{new Date(now).toLocaleTimeString(appLocale(), { ...zoneOptions(), timeStyle: 'medium' })}</time>
        </header>
        <div className="mt-4">
          {paused ? <PausedLabel /> : <AirSourceStatus connected={connected} />}
          {stale && <p role="status" className="mt-2 text-sm font-semibold text-amber-300">آخر تحديث مؤكد للبيانات: <bdi dir="ltr">{updatedLabel}</bdi> — قد تكون المعروضات متأخرة</p>}
        </div>
        {liveShows.length > 0 && (
          <section aria-label="على الهواء الآن" className="mt-5 rounded-2xl border border-red-500/60 bg-red-950/40 p-4 sm:p-5">
            <div className="flex items-center gap-2 text-red-300">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse" aria-hidden="true" />
              <h2 className="text-lg font-bold md:text-xl">على الهواء الآن</h2>
            </div>
            <ul className="mt-3 divide-y divide-red-900/60">
              {liveShows.map(({ session, show, timing }) => (
                <li key={session.id} className="flex flex-wrap items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <strong className="block text-xl font-bold text-white md:text-2xl">{show?.title || session.episodeTitle}</strong>
                    {timing?.current && <span className="mt-1 block text-sm text-slate-200 md:text-base">الفقرة الحالية: {timing.current.title}</span>}
                  </div>
                  {timing && (
                    <bdi dir="ltr" aria-live="off" className={`font-mono text-3xl font-bold tabular-nums md:text-4xl ${timing.remaining < 0 ? 'text-red-400' : timing.remaining <= 30 ? 'text-amber-300' : 'text-emerald-300'}`}>
                      {formatClock(timing.remaining)}
                    </bdi>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className="mt-6 grid gap-6 lg:grid-cols-[1.2fr_1fr]">
          <section className="min-w-0 border-slate-800 lg:border-e lg:pe-6">
            <h2 className="text-lg font-semibold text-slate-300 md:text-2xl">البث القادم</h2>
            {!next.length ? <p className="mt-4 text-slate-300">لا بث مجدول في دفتر البث.</p> : (
              <ol className="mt-3 divide-y divide-slate-800">{next.map(({ show, remaining }) => (
                <li key={show.id} className="flex flex-wrap items-center justify-between gap-4 py-4">
                  <strong className="min-w-0 [overflow-wrap:anywhere] text-lg md:text-2xl">{show.title}</strong>
                  <bdi className="font-mono text-3xl tabular-nums text-sky-300" aria-live="off">{mmss(remaining)}</bdi>
                </li>
              ))}</ol>
            )}
          </section>
          <section className="min-w-0">
            <h2 className="text-lg font-semibold text-rose-300 md:text-2xl">العاجل · {activeBreaking.length}</h2>
            {!breaking.length ? <p className="mt-4 text-slate-300">لا عواجل نشطة.</p> : <ul className="mt-3 space-y-3">
              {breaking.map(item => <li key={item.id} className="border-s-2 border-rose-400 ps-3 [overflow-wrap:anywhere] text-lg">{item.title}</li>)}
            </ul>}
          </section>
          <section className="border-t border-slate-800 pt-4">
            <h2 className="text-lg font-semibold text-slate-300 md:text-2xl">المراسلون على الهواء</h2>
            {!liveReports.length ? <p className="mt-3 text-slate-300">لا مداخلات ميدانية مسجّلة الآن.</p> : <ul className="mt-3 space-y-2">
              {liveReports.map(report => <li key={report.id} className="text-lg"><strong className="text-emerald-300">{report.name}</strong> · {report.title}</li>)}
            </ul>}
          </section>
          <section className="border-t border-slate-800 pt-4">
            <h2 className="text-lg font-semibold text-slate-300 md:text-2xl">المواعيد المتأخرة</h2>
            <dl className="mt-3 flex flex-wrap gap-6 text-lg">
              <div><dt>المهام</dt><dd className="text-3xl font-bold text-amber-300">{lateTasks.length}</dd></div>
              <div><dt>التكليفات</dt><dd className="text-3xl font-bold text-amber-300">{lateCards.length}</dd></div>
            </dl>
          </section>
        </div>
      </main>
    );
  }

  return (
    <main dir="rtl" className="theme-fixed min-h-dvh bg-air-base px-[max(1rem,3vw)] py-[max(1rem,3vh)] text-slate-100 flex flex-col gap-5">
      {controls}
      <header className="rounded-2xl border border-slate-800/90 bg-air-panel px-4 py-4 sm:px-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-cyan-400 animate-pulse" aria-hidden="true" />
            <h1 className="no-strap text-xl font-bold text-white sm:text-2xl md:text-3xl [overflow-wrap:anywhere]">شاشة غرفة الأخبار</h1>
          </div>
          {paused ? <PausedLabel /> : <AirSourceStatus connected={connected} tone="dark" />}
          {stale && <p role="status" className="text-sm font-semibold text-amber-300">آخر تحديث مؤكد للبيانات: <bdi dir="ltr">{updatedLabel}</bdi> — قد تكون المعروضات متأخرة</p>}
        </div>
        <time dir="ltr" aria-live="off" className="min-w-[11ch] text-end font-mono text-2xl font-bold tracking-tight tabular-nums text-white sm:text-4xl md:text-5xl">
          {new Date(now).toLocaleTimeString(appLocale(), { ...zoneOptions(), timeStyle: 'medium' })}
        </time>
      </header>

      {liveShows.length > 0 && (
        <section aria-label="على الهواء الآن" className="rounded-2xl border border-red-500/70 bg-red-950/45 p-5 sm:p-6">
          <div className="flex items-center gap-2 text-red-300">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse" aria-hidden="true" />
            <h2 className="text-lg font-bold md:text-xl">على الهواء الآن</h2>
          </div>
          <ul className="mt-3 divide-y divide-red-900/60">
            {liveShows.map(({ session, show, timing }) => (
              <li key={session.id} className="flex flex-wrap items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <strong className="block text-xl font-bold text-white md:text-2xl [overflow-wrap:anywhere]">{show?.title || session.episodeTitle}</strong>
                  {timing?.current && <span className="mt-1 block text-sm text-slate-200 md:text-base [overflow-wrap:anywhere]">الفقرة الحالية: {timing.current.title}</span>}
                </div>
                {timing && (
                  <bdi dir="ltr" aria-live="off" className={`font-mono text-3xl font-bold tabular-nums md:text-4xl ${timing.remaining < 0 ? 'text-red-400' : timing.remaining <= 30 ? 'text-amber-300' : 'text-emerald-300'}`}>
                    {formatClock(timing.remaining)}
                  </bdi>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid flex-1 gap-5 lg:grid-cols-[1.2fr_1fr]">
        <section className="rounded-2xl border border-slate-800/90 bg-air-panel p-5 sm:p-6 flex flex-col min-w-0">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-cyan-400" aria-hidden="true" />
              <h2 className="text-lg font-bold text-slate-100 md:text-2xl">البث القادم</h2>
            </div>
            <span dir="ltr" className="inline-flex h-7 min-w-7 items-center justify-center rounded-full border border-slate-700/80 bg-air-card px-2.5 font-mono text-xs font-bold tabular-nums text-sky-300">
              {next.length}
            </span>
          </div>
          {!next.length ? (
            <div className="mt-4 flex-1 grid place-items-center rounded-xl border border-slate-800/80 bg-air-card/80 p-6 text-center text-slate-300">
              لا بث مجدول في دفتر البث.
            </div>
          ) : (
            <ol className="mt-4 space-y-3">
              {next.map(({ show, remaining }) => (
                <li key={show.id} className="rounded-xl border border-slate-800/80 bg-air-card px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                  <strong className="min-w-0 flex-1 [overflow-wrap:anywhere] text-base font-bold text-white md:text-xl">{show.title}</strong>
                  <bdi dir="ltr" className="font-mono text-2xl sm:text-3xl font-bold tabular-nums text-sky-300" aria-live="off">{mmss(remaining)}</bdi>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="rounded-2xl border border-slate-800/90 border-t-2 border-t-red-500/80 bg-air-panel p-5 sm:p-6 flex flex-col min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-red-500" aria-hidden="true" />
            <h2 className="text-lg font-bold text-rose-300 md:text-2xl">العاجل · {activeBreaking.length}</h2>
          </div>
          {!breaking.length ? (
            <div className="mt-4 flex-1 grid place-items-center rounded-xl border border-slate-800/80 bg-air-card/80 p-6 text-center text-slate-300">
              لا عواجل نشطة.
            </div>
          ) : (
            <ul className="mt-4 space-y-3">
              {breaking.map(item => (
                <li key={item.id} className="rounded-xl border border-red-900/60 bg-air-card ring-1 ring-red-500/40 px-4 py-3 [overflow-wrap:anywhere] text-base font-semibold text-white md:text-lg">
                  {item.title}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-2xl border border-slate-800/90 bg-air-panel p-5 sm:p-6 flex flex-col min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
            <h2 className="text-lg font-bold text-slate-100 md:text-2xl">المراسلون على الهواء</h2>
          </div>
          {!liveReports.length ? (
            <div className="mt-4 flex-1 grid place-items-center rounded-xl border border-slate-800/80 bg-air-card/80 p-6 text-center text-slate-300">
              لا مداخلات ميدانية مسجّلة الآن.
            </div>
          ) : (
            <ul className="mt-4 space-y-3">
              {liveReports.map(report => (
                <li key={report.id} className="rounded-xl border border-emerald-900/50 bg-air-card px-4 py-3 text-base md:text-lg [overflow-wrap:anywhere]">
                  <strong className="text-emerald-300">{report.name}</strong>
                  <span className="text-slate-300"> · {report.title}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-2xl border border-slate-800/90 bg-air-panel p-5 sm:p-6 flex flex-col min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-amber-400" aria-hidden="true" />
            <h2 className="text-lg font-bold text-slate-100 md:text-2xl">المواعيد المتأخرة</h2>
          </div>
          <dl className="mt-4 grid flex-1 grid-cols-2 gap-3 sm:gap-4">
            <div className="rounded-xl border border-slate-800/80 bg-air-card p-3 sm:p-5 flex flex-col items-center justify-center text-center gap-2 min-w-0">
              <dt className="text-sm sm:text-base font-semibold text-slate-300">المهام</dt>
              <dd dir="ltr" className={`font-mono text-3xl sm:text-4xl md:text-5xl font-black tabular-nums ${lateTasks.length > 0 ? 'text-amber-300' : 'text-emerald-300'}`}>
                {lateTasks.length}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-800/80 bg-air-card p-3 sm:p-5 flex flex-col items-center justify-center text-center gap-2 min-w-0">
              <dt className="text-sm sm:text-base font-semibold text-slate-300">التكليفات</dt>
              <dd dir="ltr" className={`font-mono text-3xl sm:text-4xl md:text-5xl font-black tabular-nums ${lateCards.length > 0 ? 'text-amber-300' : 'text-emerald-300'}`}>
                {lateCards.length}
              </dd>
            </div>
          </dl>
        </section>
      </div>
    </main>
  );
}

function PausedLabel() {
  return <p role="status" className="rounded-lg bg-amber-300 px-3 py-1.5 text-sm font-bold text-black">
    العرض متوقف مؤقتًا · المواعيد والعدّادات ثابتة حتى الاستئناف
  </p>;
}

function BoardControls({ paused, onToggle, onRefresh }: { paused: boolean; onToggle: () => void; onRefresh: () => Promise<void> }) {
  const [visible, setVisible] = useState(false);
  const [full, setFull] = useState(!!document.fullscreenElement);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const container = useRef<HTMLElement>(null);
  const home = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    let timer: number;
    let frame: number;
    const show = () => {
      setVisible(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!container.current?.querySelector(':focus-visible')) {
          setVisible(false);
          setError('');
        }
      }, 4500);
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' && event.key !== 'Escape') return;
      if (event.key === 'Tab' && !container.current?.contains(document.activeElement)) {
        event.preventDefault();
        frame = window.requestAnimationFrame(() => home.current?.focus());
      }
      if (event.key === 'Escape' && document.activeElement instanceof HTMLElement) document.activeElement.blur();
      show();
    };
    const change = () => { setFull(!!document.fullscreenElement); show(); };
    window.addEventListener('pointermove', show, { passive: true });
    window.addEventListener('pointerdown', show, { passive: true });
    window.addEventListener('keydown', keyboard);
    document.addEventListener('fullscreenchange', change);
    return () => {
      window.clearTimeout(timer);
      window.cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', show);
      window.removeEventListener('pointerdown', show);
      window.removeEventListener('keydown', keyboard);
      document.removeEventListener('fullscreenchange', change);
    };
  }, []);
  if (!visible) return null;
  const toggleFull = async () => {
    setError('');
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { setError('تعذر تغيير وضع ملء الشاشة في هذا المتصفح.'); }
  };
  const refresh = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await onRefresh(); }
    catch { setError('تعذر تحديث البيانات. تحقّق من الاتصال.'); }
    finally { setBusy(false); }
  };
  const action = 'inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-2 text-sm font-bold hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-cyan-300';
  return <nav ref={container} aria-label="أدوات شاشة غرفة الأخبار"
    className="fixed inset-x-2 bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 mx-auto flex w-fit max-w-[calc(100%-1rem)] flex-wrap items-center justify-center gap-1 rounded-2xl border border-slate-600 bg-slate-900 p-1.5 text-white shadow-xl">
    <a ref={home} href="/" className={action}><ArrowRight className="size-4" aria-hidden />العودة إلى النظام</a>
    <button type="button" className={action} onClick={toggleFull} aria-label={full ? 'مغادرة ملء الشاشة' : 'ملء الشاشة'}>
      {full ? <Minimize aria-hidden className="size-5" /> : <Maximize aria-hidden className="size-5" />}
      <span className="hidden sm:inline">{full ? 'مغادرة ملء الشاشة' : 'ملء الشاشة'}</span>
    </button>
    <button type="button" className={action} onClick={onToggle} disabled={busy} aria-label={paused ? 'استئناف التحديث' : 'إيقاف التحديث مؤقتًا'}>
      {paused ? <Play aria-hidden className="size-5" /> : <Pause aria-hidden className="size-5" />}
      <span className="hidden sm:inline">{paused ? 'استئناف التحديث' : 'إيقاف التحديث مؤقتًا'}</span>
    </button>
    <button type="button" className={action} onClick={refresh} aria-label="تحديث البيانات الآن" disabled={busy}>
      <RefreshCw aria-hidden className={'size-5' + (busy ? ' motion-safe:animate-spin' : '')} />
      <span className="hidden sm:inline">تحديث البيانات الآن</span>
    </button>
    {error && <span role="alert" className="basis-full px-2 text-center text-sm text-amber-300">{error}</span>}
  </nav>;
}
