import { formatClock, type LiveTiming, type OnAirState } from '../../shared/onair';

export const countdownColor = (seconds: number) => seconds < 0 ? '#e7000b' : seconds <= 60 ? '#e17100' : '#009966';

/** Drift is time lost against the running order, not against the show's reserved slot. */
export function projectedGap(segments: readonly { durationSeconds?: number }[], planned: number, timing?: LiveTiming | null, status?: OnAirState['status']) {
  const total = segments.reduce((sum, segment) => sum + (Number.isFinite(segment.durationSeconds) ? Math.max(0, segment.durationSeconds ?? 0) : 0), 0);
  if (timing && status === 'ENDED') return timing.onAirSeconds - planned;
  return total - planned + (timing?.drift ?? 0);
}

export function RundownGap({ episode, timing, state, planned }: {
  episode?: { rundown?: { durationSeconds?: number }[] }; timing?: LiveTiming | null; state?: OnAirState | null; planned: number;
}) {
  if (!episode?.rundown?.length || !(planned > 0)) return null;
  const gap = Math.round(projectedGap(episode.rundown, planned, timing, state?.status));
  if (!Number.isFinite(gap)) return null;
  return <span className="inline-flex flex-wrap items-center gap-x-2 text-sm font-bold tabular-nums">
    <span>{state?.status === 'ENDED' ? 'الفرق الفعلي' : 'فرق المدة المتوقع'}</span>
    <bdi dir="ltr" className={'inline-block min-w-[9ch] text-center font-mono text-base ' +
      (gap > 0 ? 'text-red-300' : gap < 0 ? 'text-amber-300' : 'text-emerald-300')}>
      {gap > 0 ? '+' : ''}{formatClock(gap)}
    </bdi>
  </span>;
}
