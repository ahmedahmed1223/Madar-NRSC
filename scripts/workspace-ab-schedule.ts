// Forty fixed pairs give each AB/BA order 20 baseline observations.
// Nearest-rank P95 is then the second-largest rather than the maximum.
export const WORKSPACE_AB_PAIRS = 40;

type Variant = 'baseline' | 'candidate';
type Phase = 'warmup' | 'measured';
type ScheduledRun<T> = { profile: T; sample: number; variant: Variant; phase: Phase };

// Both processes and Chromium get one symmetric warm-up before any measured
// fresh-context pairs. Every measured pair remains alternating AB/BA.
export function workspaceAbSchedule<T>(profiles: readonly T[], repeats: number): ScheduledRun<T>[] {
  if (!profiles.length || !Number.isInteger(repeats) || repeats < 1) throw new Error('Invalid workspace A/B schedule');
  const runs: ScheduledRun<T>[] = [
    { profile: profiles[0], sample: -1, variant: 'baseline', phase: 'warmup' },
    { profile: profiles[0], sample: -1, variant: 'candidate', phase: 'warmup' },
  ];
  for (const profile of profiles) for (let sample = 0; sample < repeats; sample++) {
    const variants: Variant[] = sample % 2 ? ['candidate','baseline'] : ['baseline','candidate'];
    for (const variant of variants) runs.push({ profile, sample, variant, phase: 'measured' });
  }
  return runs;
}
