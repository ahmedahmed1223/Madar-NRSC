import { expect, it } from 'vitest';
import { existsSync } from 'node:fs';

it('predeclares a separate warm-up AB pair, then all 20 measured fresh pairs per profile', async () => {
  expect(existsSync('scripts/workspace-ab-schedule.ts')).toBe(true);
  const { workspaceAbSchedule } = await import('../../scripts/workspace-ab-schedule');
  const profiles = [{ name: 'desktop' }, { name: 'mobile' }] as const;
  const schedule = workspaceAbSchedule(profiles, 20);
  const warmup = schedule.filter(row => row.phase === 'warmup');
  const measured = schedule.filter(row => row.phase === 'measured');
  expect(warmup).toEqual([
    { profile: profiles[0], sample: -1, variant: 'baseline', phase: 'warmup' },
    { profile: profiles[0], sample: -1, variant: 'candidate', phase: 'warmup' },
  ]);
  expect(schedule.slice(0, 2)).toEqual(warmup);
  expect(measured).toHaveLength(80);
  for (const profile of profiles) {
    const rows = measured.filter(row => row.profile === profile);
    expect(rows).toHaveLength(40);
    for (let sample = 0; sample < 20; sample++) {
      expect(rows.filter(row => row.sample === sample).map(row => row.variant))
        .toEqual(sample % 2 ? ['candidate','baseline'] : ['baseline','candidate']);
    }
  }
});
