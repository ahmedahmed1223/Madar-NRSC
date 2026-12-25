import { guestKey, guestRoleName, questionKindName, segmentGuests, segmentQuestions } from '../shared/episodePlan';
import { airDisplayDefault, DEFAULT_AIR_TEXT_SIZE, type AirDisplayMode } from '../shared/airDisplay';
import { AirDisplayControls } from '../components/onair/AirDisplayControls';
import { AirScriptPanel } from '../components/onair/AirScriptPanel';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Maximize2, Minimize2, Radio } from 'lucide-react';
import type { User } from '../types';
import { apiService } from '../services/api';
import { useLiveData } from '../hooks/useLiveData';
import { formatClock, isCueForUser, liveTiming } from '../shared/onair';
import { PresenterInstruction, PresenterInstructionSound } from '../components/onair/PresenterInstruction';
import { arabicDate, stationTimeZone } from '../shared/dates';
import { appLocale } from '../shared/dateFormat';
import { StudioClock, StudioSegmentTimer, StudioProgrammeTimers, StudioCueBanner } from '../components/onair/StudioTimers';
import { AirSourceStatus } from '../components/onair/AirSourceStatus';
import { useAirConnection } from '../hooks/useAirConnection';
import { useAirDisplayTiming } from '../components/onair/useAirDisplayTiming';
import { displayProtocols, STUDIO_DISPLAY_PROFILES, useStudioDisplayProfile } from '../hooks/useStudioDisplayProfile';
import { useUiStyle } from '../hooks/useUiStyle';
import { navigateTo } from '../services/uiEvents';

interface StudioScreenViewProps {
  currentUser: User;
  selectedShowId: string | null;
  onSelectShow: (id: string) => void;
}

const lowerThirdsFromStory = (seg: any): string[] => (seg?.graphics || []).flatMap((g: any) => g.lines || []);

/** Big, glanceable display for the studio floor and presenters. */
export const StudioScreenView: React.FC<StudioScreenViewProps> = ({ currentUser, selectedShowId, onSelectShow }) => {
  const { isClassic, isMidone } = useUiStyle();
  useLiveData(['onAir', 'episodes', 'bulletins', 'bulletinStories', 'cues', 'requests', 'settings']);
  const connected = useAirConnection();
  const [isFullscreen, setIsFullscreen] = useState(false);
  const profile = useStudioDisplayProfile(currentUser.id);
  const [displayOverride, setDisplayOverride] = useState<{ scope: string; mode: AirDisplayMode | null }>(
    () => ({ scope: profile.presentationKey, mode: null }),
  );
  const samePresentationScope = displayOverride.scope === profile.presentationKey;
  if (!samePresentationScope) setDisplayOverride({ scope: profile.presentationKey, mode: null });
  const defaultMode = airDisplayDefault(apiService.getSettings(), 'studio');
  const displayMode = (profile.id ? profile.preferences.mode : samePresentationScope ? displayOverride.mode : null) ?? defaultMode;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.();
    else void ref.current?.requestFullscreen?.();
  };

  const shows = apiService.getAirShows();
  const liveStates = apiService.getOnAirStates().filter((s) => s.status === 'LIVE');
  const [studio, setStudio] = useState('');
  const studioOf = (show: typeof shows[number]) => ('studioName' in show && typeof show.studioName === 'string' && show.studioName.trim()) || 'استديو غير محدد';
  const studios = [...new Set(shows.filter(show => !show.deletedAt).map(studioOf))].sort();
  const available = shows.filter(show => !show.deletedAt && (!studio || studioOf(show) === studio)
    && (show.status !== 'BROADCASTED' || show.id === selectedShowId || liveStates.some(state => state.episodeId === show.id)));
  const { episode } = useAirDisplayTiming(available.find(show => show.id === selectedShowId));
  const effectiveId = episode?.id ?? '';
  const liveShows = available.filter(show => liveStates.some(state => state.episodeId === show.id));
  const anotherShowLive = liveShows.length === 1 && liveShows[0].id !== effectiveId;
  const studioPicker = <select aria-label="الاستديو" className={isMidone
    ? 'min-h-11 max-w-full rounded-xl border border-slate-700 bg-air-card px-3 text-sm text-slate-100'
    : 'min-h-11 max-w-full rounded-xl border border-slate-300 bg-white px-3 text-sm'}
    value={studio} onChange={event => {
      setStudio(event.target.value);
      if (episode && event.target.value && studioOf(episode) !== event.target.value) onSelectShow('');
    }}>
    <option value="">كل الاستديوهات</option>
    {studios.map(name => <option key={name} value={name}>{name}</option>)}
  </select>;
  const state = effectiveId ? apiService.getOnAir(effectiveId) : null;
  const timing = liveTiming(state, episode);
  const seg = timing?.current;
  const guests = seg ? segmentGuests(seg) : [];
  const guestNames = new Set(guests.map((g) => ((episode?.guests || []) as any[]).find((x) => guestKey(x) === g.guestId)?.cgName || g.guestName));
  const lowerThirds = seg
    ? apiService
        .getRequests()
        .filter(
          (r) =>
            r.type === 'GRAPHICS' &&
            r.status !== 'CANCELLED' &&
            r.status !== 'REJECTED' &&
            // Segment graphics, plus the guests' name straps requested for the episode.
            (r.link?.segmentId === seg.id || (r.link?.episodeId === effectiveId && !r.link?.segmentId && guestNames.has(r.lines?.[0] || '')))
        )
        .flatMap((r) => r.lines || [])
        // Bulletin stories carry their own graphics.
        .concat(lowerThirdsFromStory(seg))
        .filter((line, i, arr) => arr.indexOf(line) === i)
    : [];
  const questions = seg && episode ? segmentQuestions(episode, seg)
    .filter((q: any) => !q.isAsked && (!q.aiAssisted || episode.aiReview)).slice(0, 4) : [];
  const cues = apiService
    .getCues()
    .filter((c) => !c.expiresAt && (!c.episodeId || c.episodeId === effectiveId))
    .filter((c) => c.targetDepartmentIds.length === 0 || ['studio', 'presenters'].some((d) => c.targetDepartmentIds.includes(d)) || isCueForUser(c, currentUser))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const stationZone = stationTimeZone(apiService.getSettings()?.defaultTimezone);
  const live = state?.status === 'LIVE';
  const nextSegment = timing?.next ?? (!live && state?.status !== 'ENDED' ? episode?.rundown?.[0] : undefined);
  const fullTitle = episode ? `${studioOf(episode)} · ${episode.programName} — ${episode.title}` : 'اختر الاستديو والعرض لمتابعة البث';
  const capabilities = profile.preferences.device;
  const devicePanel = profile.id && <details className="rounded-xl border border-slate-200 bg-white px-3 text-sm">
    <summary className="cursor-pointer py-3 font-semibold">قدرات شاشة العرض · {STUDIO_DISPLAY_PROFILES.find(item => item.id === profile.id)?.name}</summary>
    <p>يُحفظ الفحص لهذا الملف على المتصفح الحالي.</p>
    {capabilities && <p role="status">دقة الشاشة <bdi>{capabilities.width} × {capabilities.height}</bdi> ·
      {capabilities.fullscreen ? 'يدعم ملء الشاشة' : 'ملء الشاشة غير متاح'} · {new Date(capabilities.at).toLocaleString(appLocale())}</p>}
    <button type="button" className="min-h-11 font-semibold text-blue-700" onClick={() => profile.update({ device: {
      width: window.screen.width, height: window.screen.height, fullscreen: document.fullscreenEnabled === true, at: Date.now(),
    } })}>تسجيل قدرات هذه الشاشة</button>
    <p>سجّل نتيجة تجربة ميدانية منفصلة لكل بروتوكول. هذا السجل محلي ولا يفتح اتصالًا أو يفعّل الإرسال.</p>
    <ul className="mb-3 grid gap-2 sm:grid-cols-2">{displayProtocols.map(protocol => {
      const check = capabilities?.results?.[protocol];
      return <li key={protocol} className="rounded-lg border p-2">
        <bdi>{protocol}</bdi> · {check ? (check.result === 'passed' ? 'اجتاز التجربة المحلية · غير مفعّل' : 'فشل الاختبار · غير مفعّل') : 'غير مفعّل، بانتظار اختبار الجهاز'}
        {check && <time className="block">{new Date(check.at).toLocaleString(appLocale())}</time>}
        {capabilities && <select aria-label={'نتيجة اختبار ' + protocol} className="min-h-11 block border rounded-lg" value={check?.result || ''} onChange={e => {
          const result = e.target.value;
          const results = { ...capabilities.results };
          if (result === 'passed' || result === 'failed') results[protocol] = { result, at: Date.now() };
          else delete results[protocol];
          profile.update({ device: { ...capabilities, results } });
        }}><option value="">لم يُختبر</option><option value="passed">اجتاز اختبار العرض</option><option value="failed">فشل اختبار العرض</option></select>}
      </li>;
    })}</ul>
  </details>;

  if (isClassic) {
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2 sm:items-center">
          <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:flex-1">
            {studioPicker}
            <select value={effectiveId} onChange={(e) => onSelectShow(e.target.value)} aria-label="الحلقة" title={fullTitle} className="min-h-11 w-full sm:w-96 min-w-0 max-w-full truncate px-3 py-2 border border-slate-200 rounded-xl text-xs bg-white">
              <option value="">اختر العرض</option>
              {available
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {liveStates.some((l) => l.episodeId === e.id) ? '● ' : ''}
                    {studioOf(e)} · {e.programName} — {e.title}{e.broadcastDate ? ` (${arabicDate(e.broadcastDate)}${e.startTime ? ` ${e.startTime}` : ''})` : ''}
                  </option>
                ))}
            </select>
            {anotherShowLive && (
              <button
                type="button"
                onClick={() => onSelectShow(liveShows[0].id)}
                className="min-h-11 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold"
              >
                <Radio className="w-4 h-4" aria-hidden="true" />
                متابعة البث المباشر
              </button>
            )}
          </div>
          <label className="grid min-w-0 max-w-full flex-1 gap-1 text-xs font-semibold sm:flex sm:flex-none sm:items-center sm:gap-2 sm:text-sm">
            ملف عرض هذه النافذة
            <select value={profile.id} disabled={!profile.available} onChange={event => profile.select(event.target.value)}
              className="min-h-11 w-full min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-3 text-base focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-50 sm:w-auto sm:text-sm">
              <option value="">بلا ملف · عرض مؤقت</option>
              {STUDIO_DISPLAY_PROFILES.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <button type="button" onClick={toggleFullscreen} className="min-h-11 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white text-blue-700 text-xs font-bold">
            {isFullscreen ? <Minimize2 className="w-4 h-4" aria-hidden="true" /> : <Maximize2 className="w-4 h-4" aria-hidden="true" />}
            {isFullscreen ? 'خروج من ملء الشاشة' : 'ملء الشاشة'}
          </button>
        </div>

        {devicePanel}
        {profile.warning && <p role="status" className="text-sm text-amber-800">تعذّر حفظ إعداد العرض على الجهاز؛ قد يبقى التغيير لهذه النافذة فقط.</p>}
        <div ref={ref} data-testid="studio-wall" className="theme-fixed bg-black text-white rounded-2xl min-h-[70vh] p-6 sm:p-10 flex flex-col gap-6 overflow-auto">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <AirSourceStatus connected={connected} />
              <AirDisplayControls mode={displayMode} onChange={mode => {
                if (profile.id) profile.update({ mode });
                else setDisplayOverride({ scope: profile.presentationKey, mode });
              }} />
              {profile.id && (profile.preferences.mode ? (
                <button type="button" onClick={() => profile.update({ mode: undefined })}
                  className="min-h-11 rounded-lg border border-slate-600 px-3 text-sm font-semibold text-white hover:bg-slate-800">
                  اتباع وضع العرض الافتراضي
                </button>
              ) : <span className="text-sm text-slate-300">يتبع وضع العرض الافتراضي</span>)}
              <PresenterInstructionSound user={currentUser} />
            </div>
            {isFullscreen && (
              <button type="button" onClick={toggleFullscreen} className="min-h-11 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-600 bg-slate-900 text-white text-xs font-bold hover:bg-slate-800">
                <Minimize2 className="w-4 h-4" aria-hidden="true" />
                خروج من ملء الشاشة
              </button>
            )}
          </div>
          <PresenterInstruction user={currentUser} showId={effectiveId} studio />
          <StudioCueBanner cues={cues} />

          {/* Top line: what is on, whether it is on air, and the station's wall clock. */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-col items-start gap-2 min-w-0 sm:flex-row sm:items-center sm:gap-4">
              <span className={`shrink-0 px-4 py-2 rounded-xl text-xl xl:text-3xl font-bold ${live ? 'bg-red-600 text-white' : 'bg-slate-700 text-white'}`}>{live ? 'على الهواء' : state?.status === 'ENDED' ? 'انتهى البث' : 'خارج الهواء'}</span>
              <span className="min-w-0 text-xl sm:text-2xl xl:text-3xl font-bold text-slate-100 break-words">{fullTitle || 'لا يوجد بث'}</span>
            </div>
            <StudioClock zone={stationZone} />
          </div>

          <div className="flex-1 grid grid-cols-1 xl:grid-cols-3 gap-6 items-stretch">
            {/* The current segment and its time left */}
            <section aria-label="الفقرة الحالية" className="xl:col-span-2 flex min-w-0 flex-col items-center justify-center text-center gap-4 rounded-3xl border-2 border-slate-700 p-4 sm:p-6">
              <h1 dir="auto" className="no-strap w-full wrap-anywhere text-3xl sm:text-6xl xl:text-7xl font-bold leading-tight">{seg?.title || (state?.status === 'ENDED' ? 'انتهى البث' : 'بانتظار بدء البث')}</h1>
              <StudioSegmentTimer episode={episode} state={state} zone={stationZone} />
              {live && state?.segmentStartedAt && <p className="text-sm text-slate-300">بداية الفقرة بتوقيت المحطة <time dateTime={state.segmentStartedAt} dir="auto">
                {new Date(state.segmentStartedAt).toLocaleTimeString(appLocale(), { timeZone: stationZone, timeStyle: 'medium' })}
              </time></p>}
              {guests.length > 0 && (
                <p className="text-2xl xl:text-3xl text-slate-100">
                  {guests.map((g) => `${g.guestName}${g.role === 'MAIN' ? '' : ` (${guestRoleName(g.role)})`}`).join('، ')}
                </p>
              )}
              {lowerThirds.length > 0 && (
                <div className="space-y-1">
                  {lowerThirds.map((l, i) => (
                    <p key={i} className="text-xl xl:text-2xl text-sky-300 font-bold">▸ {l}</p>
                  ))}
                </div>
              )}
            </section>

            <StudioProgrammeTimers episode={episode} state={state} />
          </div>

          {displayMode === 'TEXT' && state?.status !== 'ENDED' && <AirScriptPanel key={profile.presentationKey} segmentId={seg?.id || episode?.rundown?.[0]?.id} script={seg ? seg.scriptText : episode?.rundown?.[0]?.scriptText} live={state?.status === 'LIVE'}
            {...(profile.id ? { fontSize: profile.preferences.fontSize ?? DEFAULT_AIR_TEXT_SIZE,
              onFontSizeChange: fontSize => profile.update({ fontSize }) } : {})} />}
          {questions.length > 0 && (
            <div className="border-t-2 border-slate-700 pt-4 space-y-2" aria-label="أسئلة الفقرة">
              {questions.map((q: any) => (
                <p key={q.id} className="text-xl sm:text-2xl xl:text-3xl text-slate-100 leading-relaxed">
                  <span className={`text-base xl:text-xl font-bold ml-2 ${q.kind === 'BACKUP' ? 'text-slate-300' : 'text-amber-300'}`}>{questionKindName(q.kind)}</span>
                  {q.questionText}
                </p>
              ))}
            </div>
          )}
          {nextSegment && (
            <div className="border-t-2 border-slate-700 pt-4 text-2xl xl:text-4xl text-slate-200 flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <span className="font-bold">{timing ? 'الفقرة التالية:' : 'الفقرة الأولى:'}</span>
              <strong className="min-w-0 break-words text-white font-bold">{nextSegment.title}</strong>
              <span className="tabular-nums text-slate-300" dir="ltr">{formatClock(nextSegment.durationSeconds || 0)}</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className={isMidone
        ? 'midone-studio-controls theme-fixed rounded-2xl border border-slate-800/90 bg-air-panel text-slate-100 p-3 shadow-md flex flex-wrap items-end justify-between gap-3 sm:items-center'
        : 'rounded-2xl border border-slate-200/90 bg-white p-3 shadow-2xs flex flex-wrap items-end justify-between gap-3 sm:items-center'}>
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:flex-1">
          {isMidone && (
            <button
              type="button"
              onClick={() => navigateTo.emit('/')}
              className="min-h-11 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-700 bg-air-card hover:bg-slate-800 text-slate-100 text-xs font-bold transition-colors whitespace-nowrap"
            >
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
              العودة إلى النظام
            </button>
          )}
          {studioPicker}
          <select value={effectiveId} onChange={(e) => onSelectShow(e.target.value)} aria-label="الحلقة" title={fullTitle} className={isMidone
            ? 'min-h-11 w-full sm:w-96 min-w-0 max-w-full truncate px-3 py-2 border border-slate-700 rounded-xl text-xs font-semibold bg-air-card text-slate-100'
            : 'min-h-11 w-full sm:w-96 min-w-0 max-w-full truncate px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold bg-white'}>
            <option value="">اختر العرض</option>
            {available
              .map((e) => (
                <option key={e.id} value={e.id}>
                  {liveStates.some((l) => l.episodeId === e.id) ? '● ' : ''}
                  {studioOf(e)} · {e.programName} — {e.title}{e.broadcastDate ? ` (${arabicDate(e.broadcastDate)}${e.startTime ? ` ${e.startTime}` : ''})` : ''}
                </option>
              ))}
          </select>
          {anotherShowLive && (
            <button
              type="button"
              onClick={() => onSelectShow(liveShows[0].id)}
              className="min-h-11 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold shadow-2xs"
            >
              <Radio className="w-4 h-4" aria-hidden="true" />
              متابعة البث المباشر
            </button>
          )}
        </div>
        <label className={isMidone
          ? 'grid min-w-0 max-w-full flex-1 gap-1 text-xs font-semibold text-slate-200 sm:flex sm:flex-none sm:items-center sm:gap-2 sm:text-sm'
          : 'grid min-w-0 max-w-full flex-1 gap-1 text-xs font-semibold text-slate-700 sm:flex sm:flex-none sm:items-center sm:gap-2 sm:text-sm'}>
          ملف عرض هذه النافذة
          <select value={profile.id} disabled={!profile.available} onChange={event => profile.select(event.target.value)}
            className={isMidone
              ? 'min-h-11 w-full min-w-0 max-w-full rounded-xl border border-slate-700 bg-air-card text-slate-100 px-3 text-base focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-50 sm:w-auto sm:text-sm'
              : 'min-h-11 w-full min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-3 text-base focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-50 sm:w-auto sm:text-sm'}>
            <option value="">بلا ملف · عرض مؤقت</option>
            {STUDIO_DISPLAY_PROFILES.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <button type="button" onClick={toggleFullscreen} className={isMidone
          ? 'min-h-11 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-700 bg-air-card hover:bg-slate-800 text-slate-100 text-xs font-bold transition-colors'
          : 'min-h-11 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-blue-700 text-xs font-bold transition-colors'}>
          {isFullscreen ? <Minimize2 className="w-4 h-4" aria-hidden="true" /> : <Maximize2 className="w-4 h-4" aria-hidden="true" />}
          {isFullscreen ? 'خروج من ملء الشاشة' : 'ملء الشاشة'}
        </button>
      </div>

      {devicePanel}
      {profile.warning && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">تعذّر حفظ إعداد العرض على الجهاز؛ قد يبقى التغيير لهذه النافذة فقط.</p>}
      <div ref={ref} data-testid="studio-wall" className="theme-fixed bg-air-void text-white rounded-2xl border border-slate-800/90 min-h-[70vh] p-5 sm:p-8 flex flex-col gap-6 overflow-auto shadow-md">
        <div className="rounded-2xl border border-slate-800/90 bg-air-panel px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <AirSourceStatus connected={connected} tone="dark" />
            <PresenterInstructionSound user={currentUser} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <AirDisplayControls mode={displayMode} onChange={mode => {
              if (profile.id) profile.update({ mode });
              else setDisplayOverride({ scope: profile.presentationKey, mode });
            }} />
            {profile.id && (profile.preferences.mode ? (
              <button type="button" onClick={() => profile.update({ mode: undefined })}
                className="min-h-11 rounded-xl border border-slate-600 px-3 text-sm font-semibold text-white hover:bg-slate-800">
                اتباع وضع العرض الافتراضي
              </button>
            ) : <span className="text-xs text-slate-300 px-2">يتبع وضع العرض الافتراضي</span>)}
            {isFullscreen && (
              <button type="button" onClick={toggleFullscreen} className="min-h-11 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-600 bg-slate-900 text-white text-xs font-bold hover:bg-slate-800">
                <Minimize2 className="w-4 h-4" aria-hidden="true" />
                خروج من ملء الشاشة
              </button>
            )}
          </div>
        </div>
        <PresenterInstruction user={currentUser} showId={effectiveId} studio />
        <StudioCueBanner cues={cues} />

        {/* Top line: what is on, whether it is on air, and the station's wall clock. */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-col items-start gap-2 min-w-0 sm:flex-row sm:items-center sm:gap-4">
            <span className={`shrink-0 inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xl xl:text-3xl font-bold ${live ? 'bg-red-600 text-white' : 'bg-air-card border border-slate-700 text-slate-100'}`}>
              {live && <span className="inline-block h-2.5 w-2.5 rounded-full bg-white animate-pulse" aria-hidden="true" />}
              {live ? 'على الهواء' : state?.status === 'ENDED' ? 'انتهى البث' : 'خارج الهواء'}
            </span>
            <span className="min-w-0 text-xl sm:text-2xl xl:text-3xl font-bold text-slate-100 break-words">{fullTitle || 'لا يوجد بث'}</span>
          </div>
          <StudioClock zone={stationZone} />
        </div>

        <div className="flex-1 grid grid-cols-1 xl:grid-cols-3 gap-6 items-stretch">
          {/* The current segment and its time left */}
          <section aria-label="الفقرة الحالية" className="xl:col-span-2 flex min-w-0 flex-col items-center justify-center text-center gap-4 rounded-3xl border border-slate-800 bg-air-panel p-6 sm:p-10">
            <h1 dir="auto" className="no-strap w-full wrap-anywhere text-3xl sm:text-6xl xl:text-7xl font-bold leading-tight">{seg?.title || (state?.status === 'ENDED' ? 'انتهى البث' : 'بانتظار بدء البث')}</h1>
            <StudioSegmentTimer episode={episode} state={state} zone={stationZone} />
            {live && state?.segmentStartedAt && <p className="text-sm text-slate-300">بداية الفقرة بتوقيت المحطة <time dateTime={state.segmentStartedAt} dir="auto">
              {new Date(state.segmentStartedAt).toLocaleTimeString(appLocale(), { timeZone: stationZone, timeStyle: 'medium' })}
            </time></p>}
            {guests.length > 0 && (
              <p className="text-2xl xl:text-3xl text-slate-100">
                {guests.map((g) => `${g.guestName}${g.role === 'MAIN' ? '' : ` (${guestRoleName(g.role)})`}`).join('، ')}
              </p>
            )}
            {lowerThirds.length > 0 && (
              <div className="space-y-1">
                {lowerThirds.map((l, i) => (
                  <p key={i} className="text-xl xl:text-2xl text-sky-300 font-bold">▸ {l}</p>
                ))}
              </div>
            )}
          </section>

          <StudioProgrammeTimers episode={episode} state={state} />
        </div>

        {displayMode === 'TEXT' && state?.status !== 'ENDED' && <AirScriptPanel key={profile.presentationKey} segmentId={seg?.id || episode?.rundown?.[0]?.id} script={seg ? seg.scriptText : episode?.rundown?.[0]?.scriptText} live={state?.status === 'LIVE'}
          {...(profile.id ? { fontSize: profile.preferences.fontSize ?? DEFAULT_AIR_TEXT_SIZE,
            onFontSizeChange: fontSize => profile.update({ fontSize }) } : {})} />}
        {questions.length > 0 && (
          <div className="rounded-2xl border border-slate-800/90 bg-air-panel px-5 py-4 space-y-2" aria-label="أسئلة الفقرة">
            {questions.map((q: any) => (
              <p key={q.id} className="text-xl sm:text-2xl xl:text-3xl text-slate-100 leading-relaxed">
                <span className={`text-base xl:text-xl font-bold ml-2 ${q.kind === 'BACKUP' ? 'text-slate-300' : 'text-amber-300'}`}>{questionKindName(q.kind)}</span>
                {q.questionText}
              </p>
            ))}
          </div>
        )}
        {nextSegment && (
          <div className="rounded-2xl border border-slate-800/90 bg-air-panel px-5 py-4 text-2xl xl:text-4xl text-slate-200 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span className="font-bold">{timing ? 'الفقرة التالية:' : 'الفقرة الأولى:'}</span>
            <strong className="min-w-0 break-words text-white font-bold">{nextSegment.title}</strong>
            <span className="font-mono tabular-nums text-slate-300" dir="ltr">{formatClock(nextSegment.durationSeconds || 0)}</span>
          </div>
        )}
      </div>
    </div>
  );
};
