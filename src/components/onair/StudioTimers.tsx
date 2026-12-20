import { useSyncExternalStore } from 'react';
import type { apiService } from '../../services/api';
import { formatClock, isCueActive, liveTiming, type Cue, type OnAirState } from '../../shared/onair';
import { programmeSeconds, secondsUntilStart, stationWall } from '../../shared/stationTime';
import { DriftIndicator } from './DriftIndicator';
import { countdownColor, RundownGap } from './RundownGap';
import { useUiStyle } from '../../hooks/useUiStyle';

let now = Date.now();
let timer: number | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  if (timer === undefined) {
    now = Date.now();
    timer = window.setInterval(() => {
      now = Date.now();
      listeners.forEach(callback => callback());
    }, 500);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.clearInterval(timer);
      timer = undefined;
    }
  };
};
const clockSnapshot = () => now;
const useStudioTime = () => useSyncExternalStore(subscribe, clockSnapshot);

type TimerProps = {
  episode?: ReturnType<typeof apiService.getAirShows>[number];
  state?: OnAirState | null;
};

export function StudioClock({ zone }: { zone?: string }) {
  const { isClassic } = useUiStyle();
  const wall = stationWall(useStudioTime(), zone);
  if (isClassic) {
    return (
      <div className="text-left" role="timer" aria-label={`الساعة ${wall.clock}`}>
        <span className="block text-sm xl:text-lg font-bold text-slate-300 text-right">{zone ? 'الساعة (توقيت المحطة)' : 'الساعة'}</span>
        <span dir="ltr" className="block font-mono text-[clamp(2rem,10vw,3.75rem)] xl:text-8xl font-black tabular-nums leading-none text-white">{wall.clock}</span>
      </div>
    );
  }
  return (
    <div className="text-left" role="timer" aria-label={`الساعة ${wall.clock}`}>
      <span className="block text-xs sm:text-sm xl:text-base font-bold text-slate-300 text-right mb-1">{zone ? 'الساعة (توقيت المحطة)' : 'الساعة'}</span>
      <span dir="ltr" className="block font-mono text-[clamp(2rem,10vw,3rem)] sm:text-6xl xl:text-7xl font-black tracking-tight tabular-nums leading-none text-white">{wall.clock}</span>
    </div>
  );
}

export function StudioSegmentTimer({ episode, state, zone }: TimerProps & { zone?: string }) {
  const { isClassic } = useUiStyle();
  const currentTime = useStudioTime();
  const timing = liveTiming(state, episode, currentTime);
  const monoCls = isClassic ? 'font-mono ' : 'font-mono tracking-tight ';
  if (timing) {
    const remaining = timing.remaining;
    const color = countdownColor(remaining);
    return (
      <div>
        <span className="block text-lg xl:text-2xl font-bold text-slate-300">{remaining < 0 ? 'تجاوزت الفقرة وقتها بـ' : 'المتبقي للفقرة'}</span>
        <span className={`block ${monoCls}text-[clamp(2rem,11vw,11rem)] font-black tabular-nums leading-none`} style={{ color }} dir="ltr">{formatClock(Math.abs(remaining))}</span>
      </div>
    );
  }
  const untilStart = episode && !state ? secondsUntilStart(episode.broadcastDate, episode.startTime, currentTime, zone) : null;
  if (untilStart === null || untilStart <= 0 || untilStart >= 24 * 3600) return null;
  return (
    <div>
      <span className="block text-lg xl:text-2xl font-bold text-slate-300">حتى الهواء</span>
      <span className={`block ${monoCls}text-[clamp(2rem,11vw,8rem)] font-black tabular-nums leading-none`} style={{ color: countdownColor(untilStart) }} dir="ltr">{formatClock(untilStart)}</span>
    </div>
  );
}

export function StudioProgrammeTimers({ episode, state }: TimerProps) {
  const { isClassic } = useUiStyle();
  const timing = liveTiming(state, episode, useStudioTime());
  const showLength = Math.round(programmeSeconds(episode));
  const gap = <RundownGap episode={episode} planned={showLength} state={state} timing={timing} />;
  const remaining = timing && showLength > 0 ? showLength - timing.onAirSeconds : null;
  const overrun = remaining !== null && remaining < 0;
  if (isClassic) {
    return (
      <section aria-label="توقيت البرنامج" className="flex flex-col gap-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-4">
          <div className="rounded-3xl border-2 border-slate-700 p-5">
            <span className="block text-lg xl:text-2xl font-bold text-slate-300">المنقضي من البرنامج</span>
            <span className="block font-mono text-3xl sm:text-5xl xl:text-7xl font-black tabular-nums text-white" dir="ltr">{timing ? formatClock(timing.onAirSeconds) : '--:--'}</span>
          </div>
          <div className="rounded-3xl border-2 border-slate-700 p-5">
            <span className="block text-lg xl:text-2xl font-bold text-slate-300">{overrun ? 'تجاوز البرنامج مدته بـ' : 'المتبقي للبرنامج'}</span>
            <span className="block font-mono text-3xl sm:text-5xl xl:text-7xl font-black tabular-nums text-white" style={{ color: remaining === null ? undefined : countdownColor(remaining) }} dir="ltr">
              {remaining !== null ? formatClock(Math.abs(remaining)) : showLength ? formatClock(showLength) : '--:--'}
            </span>
          </div>
        </div>
        {gap}
        {timing && state?.status === 'LIVE' ? (
          <DriftIndicator drift={timing.drift} size="wall" className="w-full" />
        ) : (
          <div className="rounded-2xl border-2 border-dashed border-slate-700 px-6 py-5 text-center text-lg xl:text-2xl font-semibold text-slate-400">التقدم والتأخر يظهران مع بدء البث</div>
        )}
      </section>
    );
  }
  return (
    <section aria-label="توقيت البرنامج" className="flex flex-col gap-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-4">
        <div className="rounded-3xl border border-slate-800 bg-air-panel p-5 sm:p-6">
          <span className="block text-sm sm:text-base xl:text-xl font-bold text-slate-300 mb-2">المنقضي من البرنامج</span>
          <span className="block font-mono text-4xl sm:text-5xl xl:text-6xl font-black tabular-nums text-white" dir="ltr">{timing ? formatClock(timing.onAirSeconds) : '--:--'}</span>
        </div>
        <div className="rounded-3xl border border-slate-800 bg-air-panel p-5 sm:p-6">
          <span className="block text-sm sm:text-base xl:text-xl font-bold text-slate-300 mb-2">{overrun ? 'تجاوز البرنامج مدته بـ' : 'المتبقي للبرنامج'}</span>
          <span className="block font-mono text-4xl sm:text-5xl xl:text-6xl font-black tabular-nums text-white" style={{ color: remaining === null ? undefined : countdownColor(remaining) }} dir="ltr">
            {remaining !== null ? formatClock(Math.abs(remaining)) : showLength ? formatClock(showLength) : '--:--'}
          </span>
        </div>
      </div>
      {gap}
      {timing && state?.status === 'LIVE' ? (
        <DriftIndicator drift={timing.drift} size="wall" className="w-full" />
      ) : (
        <div className="rounded-2xl border border-dashed border-slate-700/90 bg-air-shell px-6 py-5 text-center text-base xl:text-xl font-semibold text-slate-300">التقدم والتأخر يظهران مع بدء البث</div>
      )}
    </section>
  );
}

export function StudioCueBanner({ cues }: { cues: Cue[] }) {
  const currentTime = useStudioTime();
  const cue = cues.find(candidate => isCueActive(candidate, currentTime));
  if (!cue) return null;
  return (
    <div className={`rounded-2xl px-6 py-4 text-center text-2xl sm:text-4xl xl:text-5xl font-black ${cue.level === 'urgent' ? 'bg-red-600 motion-safe:animate-pulse' : cue.level === 'standby' ? 'bg-amber-400 text-black' : 'bg-sky-600'}`} role="alert">
      {cue.message}
    </div>
  );
}
